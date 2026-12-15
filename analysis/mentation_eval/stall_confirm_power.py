"""Power of the stall-fit next-move confirmation
(reference/live-stall-next-move-2026-12-15.md), estimated before freezing
it from the exploratory study's held-out games (evaluate.py's latest fifth
of each size, the 2026-12-11 extract) and their stalled moves at 2 s
(stall_next_move.py). Each simulated confirmation draws finish days
(stall_confirm's: UTC-8, turning at 04:00) with replacement from the
held-out finish days, each with all its held-out Intermediate and Expert
games and their stalled moves (days with none included), until the
endpoint rule holds: at least ``games`` games over at least ``days`` days.
Its stalled moves are then scored as stall_confirm.py does: inconclusive
on fewer than MIN_SCORED_DAYS days with a stalled move, otherwise confirmed
if the two-sided 97.5% finish-day interval lies below 0. Power is the
share of SIMULATIONS runs confirmed. "half" shifts every move's change so
the mean change is half the observed one, keeping its spread. Also
reports the play volume of each of the extract's last ten weeks, for the
time to the endpoint. Planning only: it reads games already used.

Usage (from analysis/mentation_eval, after the stall_next_move.py inputs):
  .venv/bin/python stall_confirm_power.py data data/stall-confirm-power.json
"""
from __future__ import annotations

import argparse
import gzip
import json
import pathlib

import numpy as np

import evaluate as ev
import stall_confirm as sc
import stall_next_move as sn

ENDPOINTS = ((sc.GAMES_NEEDED, sc.FINISH_DAYS_NEEDED), (800, 30), (1200, 40))
SIMULATIONS = 400
MAX_DRAWS = 2000
SEED = 20261221
WEEK_MS = 7 * 86_400_000
WEEKS = 10
CONTRASTS = {"M2 - M0": ("M2", "M0"), "M2 - M1": ("M2", "M1"), "M1 - M0": ("M1", "M0")}


def simulate(games: np.ndarray, moves: np.ndarray, sums: np.ndarray, games_needed: int, days_needed: int,
             rng: np.random.Generator) -> dict:
    """Over SIMULATIONS runs that each draw days until the endpoint rule
    holds: the share confirmed and inconclusive, and the median scored days
    and stalled moves at the endpoint. Arrays are per held-out finish day."""
    tail = 100 * (1 - sc.INTERVAL_LEVEL) / 2
    confirmed = inconclusive = 0
    scored_days, scored_moves = [], []
    for _ in range(SIMULATIONS):
        seq = rng.integers(0, len(games), MAX_DRAWS)
        reached = np.flatnonzero((np.cumsum(games[seq]) >= games_needed) & (np.arange(1, MAX_DRAWS + 1) >= days_needed))
        if len(reached) == 0:
            raise RuntimeError(f"{MAX_DRAWS} drawn days do not reach {games_needed} games over {days_needed} days")
        pick = seq[:reached[0] + 1]
        pick = pick[moves[pick] > 0]
        scored_days.append(len(pick))
        scored_moves.append(int(moves[pick].sum()))
        if len(pick) < sc.MIN_SCORED_DAYS:
            inconclusive += 1
            continue
        draws = rng.integers(0, len(pick), size=(sc.BOOTSTRAP, len(pick)))
        confirmed += np.percentile(sums[pick][draws].sum(axis=1) / moves[pick][draws].sum(axis=1), 100 - tail) < 0
    return {"confirmed": confirmed / SIMULATIONS, "inconclusive": inconclusive / SIMULATIONS,
            "medianScoredDays": float(np.median(scored_days)), "medianStalledMoves": float(np.median(scored_moves))}


def weekly_volume(data_dir: pathlib.Path) -> list[dict]:
    """Games and finish days in each of the WEEKS seven-day windows ending
    at the extract's last Intermediate or Expert game, newest first."""
    with gzip.open(data_dir / "stall-cursor.jsonl.gz", "rt") as f:
        ended = np.array([json.loads(line)["endedAt"] for line in f], dtype=np.int64)
    last = int(ended.max())
    out = []
    for w in range(WEEKS):
        sel = (ended > last - (w + 1) * WEEK_MS) & (ended <= last - w * WEEK_MS)
        out.append({"weeksBack": w, "games": int(sel.sum()),
                    "finishDays": len({sc.tsc.finish_day(int(e)) for e in ended[sel]})})
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("data_dir", type=pathlib.Path)
    parser.add_argument("out_json", type=pathlib.Path)
    args = parser.parse_args()
    history = json.loads((args.data_dir / "history.json").read_text())
    per_key, _ = sn.prepare(args.data_dir, history)
    nll, move_days, game_days = {m: [] for m in sn.MODELS}, [], []
    for k in per_key.values():
        rows = k["rows"]
        w = {m: sn.fit(k["train"][sc.T_MS], sn.model_columns(m)) for m in sn.MODELS}
        d = k["test"][sc.T_MS]
        for m in sn.MODELS:
            nll[m].append(sn.score(d, sn.model_columns(m), w[m])[0])
        move_days += [sc.tsc.finish_day(int(rows.game[i])) for i in d["rows"]]
        game_days += [sc.tsc.finish_day(int(g)) for g in np.unique(rows.game[ev.split_games(rows)])]
    nll = {m: np.concatenate(v) for m, v in nll.items()}
    days, games = np.unique(np.array(game_days, dtype=object), return_counts=True)
    pos = {day: i for i, day in enumerate(days)}
    move_idx = np.array([pos[day] for day in move_days])  # raises if a stalled move's day has no held-out game
    moves = np.bincount(move_idx, minlength=len(days))
    rng = np.random.default_rng(SEED)
    out = {"simulations": SIMULATIONS, "bootstrap": sc.BOOTSTRAP, "level": sc.INTERVAL_LEVEL, "seed": SEED,
           "minScoredDays": sc.MIN_SCORED_DAYS, "heldOutGames": int(games.sum()), "heldOutFinishDays": int(len(days)),
           "finishDaysWithStalledMoves": int((moves > 0).sum()), "stalledMoves": int(moves.sum()),
           "stalledMovesPerDay": sorted(int(n) for n in moves[moves > 0]), "power": {}}
    for name, (a, b) in CONTRASTS.items():
        diff = nll[a] - nll[b]
        for label, shifted in (("observed", diff), ("half", diff - 0.5 * diff.mean())):
            sums = np.bincount(move_idx, weights=shifted, minlength=len(days))
            out["power"][f"{name} {label}"] = {"meanChange": float(shifted.mean()), "byEndpoint": {
                f"{g} games over {n} days": simulate(games, moves, sums, g, n, rng) for g, n in ENDPOINTS}}
    out["weeklyVolume"] = weekly_volume(args.data_dir)
    sc.oj.publish(args.out_json, json.dumps(out, indent=1) + "\n")
    for name, p in out["power"].items():
        print(f"{name} (mean {p['meanChange']:+.3f}):",
              "; ".join(f"{e}: {r['confirmed']:.2f} ({r['inconclusive']:.2f} inconclusive)" for e, r in p["byEndpoint"].items()))


if __name__ == "__main__":
    main()
