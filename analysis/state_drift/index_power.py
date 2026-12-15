"""Sample size for the frozen confirmation of the shrunken first-game index
(reference/live-index-2026-12-15.md), from the exploratory held-out
sessions of reference/index-targets-2026-12-14.md.

Exploratory, on the 2026-12-11 extract only (the games index_targets.py
used). Per held-out session with one first game (index_targets.py's
outer folds, signals, and sessions, unchanged) it takes each target's
squared error under own and under ridge at each penalty in PENALTIES,
for the three confirming targets (move surprise, detour share, no-op
share). The contrast is the confirmation's: the mean over the three
targets of ridge's sum of squared errors minus own's, as % of own's.

- Reproduction: each target's change must equal index_targets.py's
  snapshot (analysis/state_drift/index-targets-2026-12-14.json) at
  penalties 30 and 100.
- Power: for each number of sessions N in SESSION_COUNTS, SIMULATIONS
  simulated confirmations, each drawing the held-out play days with
  replacement, whole days at a time, until it holds at least N sessions
  over at least index_confirm.FINISH_DAYS_NEEDED days (the endpoint's
  rule, with a drawn day standing for a finish day), then taking the confirmation's 95% interval from POWER_BOOTSTRAP
  resamples of its drawn days. Power is the share of simulations whose interval lies
  entirely below 0. The exploratory gain was picked after seeing the
  ridge path, so it is optimistic: power is also given for half the
  gain with the same noise (EFFECT_SCALES): each target's mean per-session
  gain is halved by adding half of it back to every session's ridge
  squared error, so the session-to-session spread of the difference is
  unchanged. (Scaling each session's difference instead would shrink the
  spread with the gain and leave the power unchanged.)
- Pace: the qualifying sessions (at least 1 + 3 games carrying all five
  signals) per week over the extract's last WEEKS weeks.

Usage (from analysis/mentation_eval):
  .venv/bin/python ../state_drift/index_power.py data data/index-power.json
"""
from __future__ import annotations

import argparse
import json
import pathlib
import sys
from datetime import date, timedelta

import numpy as np

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import index_confirm as ic  # noqa: E402
import index_targets as it  # noqa: E402
import internal_state as ist  # noqa: E402
import replay_index as ri  # noqa: E402

dr, ev = ist.dr, ist.ev
SEED = 20261230
TARGETS = ic.TARGETS
PENALTIES = (30.0, ic.PENALTY)
SESSION_COUNTS = (40, 60, 80, 100, 120, 160, 200, 250)
EFFECT_SCALES = (1.0, 0.5)
SIMULATIONS = 400
BOOTSTRAP = 2000
# Fewer resamples inside each simulated confirmation keep the run short; the share they estimate is the same.
POWER_BOOTSTRAP = 1000
WEEKS = 8
SNAPSHOT = HERE / "index-targets-2026-12-14.json"


def upper_bound(own_days: np.ndarray, new_days: np.ndarray, rng: np.random.Generator, bootstrap: int) -> float:
    """The upper end of the confirmation's interval (index_confirm.changes) for these per-day sums."""
    draws = rng.integers(0, len(own_days), size=(bootstrap, len(own_days)))
    return ic.changes(own_days, new_days, draws, ic.LEVEL)["mean"]["interval"][1]


def power(own_days: np.ndarray, new_days: np.ndarray, sessions_per_day: np.ndarray, n_sessions: int,
          rng: np.random.Generator) -> dict:
    """Share of simulated confirmations of at least ``n_sessions`` sessions
    over at least FINISH_DAYS_NEEDED days whose 95% interval lies below 0,
    and the mean number of days drawn."""
    hits, n_days = 0, []
    for _ in range(SIMULATIONS):
        picks = []
        total = 0
        while total < n_sessions or len(picks) < ic.FINISH_DAYS_NEEDED:
            d = int(rng.integers(0, len(own_days)))
            picks.append(d)
            total += int(sessions_per_day[d])
        hits += upper_bound(own_days[picks], new_days[picks], rng, POWER_BOOTSTRAP) < 0
        n_days.append(len(picks))
    return {"power": hits / SIMULATIONS, "meanDays": float(np.mean(n_days))}


def held_out(games: list[dict], signals: dict) -> dict:
    """Per held-out session with one first game: day, own and ridge squared
    errors per target, and per outer fold its training sessions."""
    cols = [it.TARGETS.index(t) for t in TARGETS]
    days, sq_own, sq_ridge, train_sessions = [], [], {p: [] for p in PENALTIES}, []
    for outer in range(ist.CROSS_FOLDS):
        s = it.outer_samples(games, signals, outer, 1)
        tr, te = s["train"], s["test"]
        own = np.column_stack([ri.ols_predict(it.own_column(tr, t)[:, None], tr["y"][:, t],
                                              it.own_column(te, t)[:, None])[0] for t in cols])
        sq_own.append((te["y"][:, cols] - own) ** 2)
        for p in PENALTIES:
            pred = np.column_stack([it.ridge_fit_predict(it.ridge_columns(tr, t), tr["y"][:, t],
                                                         it.ridge_columns(te, t), p) for t in cols])
            sq_ridge[p].append((te["y"][:, cols] - pred) ** 2)
        days.append(te["day"])
        train_sessions.append(int(len(tr["y"])))
    return {"days": np.concatenate(days), "own": np.concatenate(sq_own),
            "ridge": {p: np.concatenate(v) for p, v in sq_ridge.items()}, "trainSessions": train_sessions}


def check_reproduction(changes: dict[float, list[float]]) -> None:
    """Raises unless each target's change equals index_targets.py's snapshot."""
    snap = json.loads(SNAPSHOT.read_text())["byPrefix"]["1"]["ridgePathVsOwn"]
    for p, values in changes.items():
        for t, v in zip(TARGETS, values):
            want = snap[str(p)]["byTarget"][t]["change"]
            if not np.isclose(v, want, rtol=0, atol=1e-9):
                raise ValueError(f"penalty {p} {t}: {v} here, {want} in {SNAPSHOT.name}")


def weekly_sessions(games: list[dict], signals: dict) -> list[dict]:
    """Qualifying sessions (1 + MIN_REST games carrying all five signals) per
    week, by the play day of the session's first such game, over the last WEEKS weeks
    (0 is the week ending on the extract's last play day)."""
    carrying: dict[int, list[str]] = {}
    for g in games:
        y = signals[g["key"]][frozenset({g["fold"]})].get(g["endedAt"], {}) | g["record"]
        if all(f in y for f in it.FEATURES):
            carrying.setdefault(g["session"], []).append(g["day"])
    first_days = sorted(d[0] for d in carrying.values() if len(d) >= 1 + it.MIN_REST)
    last = date.fromisoformat(max(g["day"] for g in games))
    out = []
    for w in range(WEEKS, 0, -1):
        lo, hi = last - timedelta(days=7 * w - 1), last - timedelta(days=7 * (w - 1))
        out.append({"weeksBeforeLastDay": w - 1, "sessions": sum(lo.isoformat() <= d <= hi.isoformat() for d in first_days)})
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("data_dir", type=pathlib.Path)
    parser.add_argument("out_json", type=pathlib.Path)
    args = parser.parse_args()
    history = json.loads((args.data_dir / "history.json").read_text())
    sessions = dr.session_table(history, json.loads((args.data_dir / "play-spans.json").read_text()))
    day_of = {(key, int(r["endedAt"])): dr.play_day(r) for key in ist.KEYS for r in history[key] if "utcOffsetMin" in r}
    day_fold = ist.contiguous_day_folds(list(day_of.values()))
    games = ri.game_table(history, sessions, day_of, day_fold)
    rows_by_key = ev.load(args.data_dir)
    signals = {}
    for key in ist.KEYS:
        k_day = {ended: d for (k, ended), d in day_of.items() if k == key}
        signals[key] = ri.nested_signals(rows_by_key[key], k_day, day_fold)
        del rows_by_key[key]
    h = held_out(games, signals)
    check_reproduction({p: [100.0 * (h["ridge"][p][:, t].sum() - h["own"][:, t].sum()) / h["own"][:, t].sum()
                            for t in range(len(TARGETS))] for p in PENALTIES})
    rng = np.random.default_rng(SEED)
    uniq, own_days = ic.day_sums(h["days"], h["own"])
    sessions_per_day = np.unique(h["days"], return_counts=True)[1]
    report = {"definitions": {"targets": list(TARGETS), "penalties": list(PENALTIES), "prefixGames": 1,
                              "sessionCounts": list(SESSION_COUNTS), "effectScales": list(EFFECT_SCALES),
                              "simulations": SIMULATIONS, "bootstrap": BOOTSTRAP, "powerBootstrap": POWER_BOOTSTRAP, "seed": SEED,
                              "interval": "95%, play-day resamples", "minimumDays": ic.FINISH_DAYS_NEEDED, "source": "index_targets.py held-out sessions, n=1"},
              "heldOutSessions": int(len(h["days"])), "heldOutPlayDays": int(len(uniq)),
              "trainSessionsByOuterFold": h["trainSessions"],
              "weeklyQualifyingSessions": weekly_sessions(games, signals), "byPenalty": {}}
    for p in PENALTIES:
        _, ridge_days = ic.day_sums(h["days"], h["ridge"][p])
        draws = rng.integers(0, len(uniq), size=(BOOTSTRAP, len(uniq)))
        c = ic.changes(own_days, ridge_days, draws, ic.LEVEL)
        entry = {"meanChange": c["mean"]["change"], "ci95": c["mean"]["interval"],
                 "byTarget": dict(zip(TARGETS, c["byTarget"])), "power": {}}
        gain_per_session = (own_days.sum(axis=0) - ridge_days.sum(axis=0)) / len(h["days"])
        for scale in EFFECT_SCALES:
            new_days = ridge_days + (1 - scale) * sessions_per_day[:, None] * gain_per_session[None, :]
            entry["power"][str(scale)] = {str(n): power(own_days, new_days, sessions_per_day, n, rng)
                                          for n in SESSION_COUNTS}
        report["byPenalty"][str(p)] = entry
    args.out_json.write_text(json.dumps(report, indent=1) + "\n")
    print(f"{report['heldOutSessions']} held-out sessions over {report['heldOutPlayDays']} days; "
          f"training sessions per fold {h['trainSessions']}")
    print("weekly qualifying sessions:", [w["sessions"] for w in report["weeklyQualifyingSessions"]])
    for p, e in report["byPenalty"].items():
        print(f"penalty {p}: mean change {e['meanChange']:+.1f}% [{e['ci95'][0]:+.1f}, {e['ci95'][1]:+.1f}]")
        for scale, byn in e["power"].items():
            print(f"   effect x{scale}: " + ", ".join(f"{n}: {v['power']:.2f} ({v['meanDays']:.0f} d)"
                                                    for n, v in byn.items()))


if __name__ == "__main__":
    main()
