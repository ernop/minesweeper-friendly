"""Power of the stall-fit next-move confirmation
(reference/live-stall-next-move-2026-12-15.md), estimated before freezing
it from the exploratory study's held-out stalled moves at 2 s
(stall_next_move.py on the 2026-12-11 extract): for each contrast and
number of finish days D, the share of SIMULATIONS simulated confirmations
whose two-sided 97.5% finish-day interval (stall_confirm's) lies below 0.
Each simulated confirmation draws D of the observed play days with
replacement, each with all its moves. "half" shifts every move's change so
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

import stall_confirm as sc
import stall_next_move as sn

DAYS = (10, 15, 20, 25, 30, 40)
SIMULATIONS = 400
SEED = 20261221
WEEK_MS = 7 * 86_400_000
WEEKS = 10
CONTRASTS = {"M2 - M0": ("M2", "M0"), "M2 - M1": ("M2", "M1"), "M1 - M0": ("M1", "M0")}


def day_sums(days: np.ndarray, diff: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Per play day: the summed change and the number of moves."""
    uniq, inv = np.unique(days, return_inverse=True)
    return np.bincount(inv, weights=diff, minlength=len(uniq)), np.bincount(inv, minlength=len(uniq))


def power(sums: np.ndarray, counts: np.ndarray, n_days: int, rng: np.random.Generator) -> float:
    """Share of simulated confirmations over ``n_days`` drawn days whose
    interval (BOOTSTRAP day resamples at INTERVAL_LEVEL) lies below 0."""
    tail = 100 * (1 - sc.INTERVAL_LEVEL) / 2
    hits = 0
    for _ in range(SIMULATIONS):
        pick = rng.integers(0, len(sums), n_days)
        s, k = sums[pick], counts[pick]
        draws = rng.integers(0, n_days, size=(sc.BOOTSTRAP, n_days))
        hits += np.percentile(s[draws].sum(axis=1) / k[draws].sum(axis=1), 100 - tail) < 0
    return hits / SIMULATIONS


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
    nll, days = {m: [] for m in sn.MODELS}, []
    for k in per_key.values():
        w = {m: sn.fit(k["train"][sc.T_MS], sn.model_columns(m)) for m in sn.MODELS}
        d = k["test"][sc.T_MS]
        for m in sn.MODELS:
            nll[m].append(sn.score(d, sn.model_columns(m), w[m])[0])
        days += [k["day"][int(k["rows"].game[i])] for i in d["rows"]]
    days = np.array(days, dtype=object)
    nll = {m: np.concatenate(v) for m, v in nll.items()}
    rng = np.random.default_rng(SEED)
    out = {"simulations": SIMULATIONS, "bootstrap": sc.BOOTSTRAP, "level": sc.INTERVAL_LEVEL, "seed": SEED,
           "moves": int(len(days)), "playDays": int(len(np.unique(days))),
           "movesPerDay": sorted(int(n) for n in day_sums(days, np.zeros(len(days)))[1]), "power": {}}
    for name, (a, b) in CONTRASTS.items():
        diff = nll[a] - nll[b]
        for label, shifted in (("observed", diff), ("half", diff - 0.5 * diff.mean())):
            sums, counts = day_sums(days, shifted)
            out["power"][f"{name} {label}"] = {"meanChange": float(shifted.mean()),
                                               "byDays": {str(n): power(sums, counts, n, rng) for n in DAYS}}
    out["weeklyVolume"] = weekly_volume(args.data_dir)
    sc.oj.publish(args.out_json, json.dumps(out, indent=1) + "\n")
    for name, p in out["power"].items():
        print(f"{name} (mean {p['meanChange']:+.3f}):", " ".join(f"D={d}:{v:.2f}" for d, v in p["byDays"].items()))


if __name__ == "__main__":
    main()
