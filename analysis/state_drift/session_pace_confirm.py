"""The confirming test frozen in reference/live-session-pace-2026-12-14.md:
on traced Intermediate wins that ended at or after
confirmation_count.SESSION_PACE_CUTOFF_MS, does adding the same-size session
pace to time left's pace+form+board+remaining lower the MAE?

- Confirming wins: traced Intermediate Standard wins with a recorded UTC
  offset (so session_pace.pace_terms gives them a term) that ended at or
  after the cutoff; the script raises with fewer than
  confirmation_count.INTERMEDIATE_WINS_NEEDED.
- Training wins: the same kind of wins that ended before the earliest
  start of any confirming win.
- Base: time_left's pace+form+board+remaining on log time left at
  time_left.key_checkpoints, fitted once with time_left.fit_grouped on the
  training wins. With session pace: the base plus session_pace's "session,
  same size" term. Neither is refitted on confirming wins.
- Score: MAE over every checkpoint of the confirming wins; the change is
  with-session-pace minus base with a 95% interval from 2,000 play-day
  resamples (session_pace.day_changes, seed 20261222). Confirmed only if the
  interval lies entirely below 0.

Usage (from analysis/mentation_eval):
  .venv/bin/python ../state_drift/session_pace_confirm.py data data/session-pace-confirm.json
"""
from __future__ import annotations

import argparse
import json
import pathlib
import sys

import numpy as np

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import session_pace as sp  # noqa: E402

st, tl, drift = sp.st, sp.tl, sp.drift
import confirmation_count as cc  # noqa: E402

KEY = cc.INTERMEDIATE
TERM = "session, same size"
SEED = 20261222
BASE, WITH = "base", "with session pace"


def split(started: np.ndarray, ended: np.ndarray, cutoff_ms: int, needed: int) -> tuple[np.ndarray, np.ndarray]:
    """Per game: training wins (ended before the earliest confirming start)
    and confirming wins (ended at or after the cutoff)."""
    confirming = ended >= cutoff_ms
    if confirming.sum() < needed:
        raise ValueError(f"{int(confirming.sum())} confirming wins; the frozen spec needs {needed}")
    training = ended < started[confirming].min()
    st.check_chronological(started, ended, [(np.flatnonzero(training), np.flatnonzero(confirming))],
                           f"{KEY} session pace confirmation")
    return training, confirming


def confirm(c: tl.Checkpoints, term: np.ndarray, day: np.ndarray, cutoff_ms: int, needed: int,
            rng: np.random.Generator) -> dict:
    """``term`` and ``day`` are per game of ``c``."""
    training, confirming = split(c.started, c.ended, cutoff_ms, needed)
    tr, te = training[c.game_of], confirming[c.game_of]
    base = np.column_stack([c.groups[g] for g in tl.GROUPS[sp.TIME_LEFT_MODEL]])
    y = np.log(c.left)
    errors, coef = {}, None
    for name, xx in ((BASE, base), (WITH, np.column_stack([base, term[c.game_of]]))):
        model = tl.fit_grouped(xx[tr], y[tr], c.game_of[tr])
        errors[name] = np.abs(np.exp(tl.predict(model, xx[tr], xx[te])) - c.left[te])
        if name == WITH:
            coef = float(model["beta"][-1])
    change = sp.day_changes(errors, day[c.game_of[te]], rng, ((WITH, BASE),))[f"{WITH} minus {BASE}"]
    mae = {k: float(e.mean()) for k, e in errors.items()}
    return {"trainingWins": int(training.sum()), "confirmingWins": int(confirming.sum()),
            "confirmingCheckpoints": int(te.sum()), "confirmingPlayDays": int(len(np.unique(day[confirming]))),
            "maeMs": mae, "change": change, "changeShareOfBase": change["maeChangeMs"] / mae[BASE],
            "standardizedCoefficient": coef, "confirmed": bool(change["ci95"][1] < 0)}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("data_dir", type=pathlib.Path)
    parser.add_argument("out_json", type=pathlib.Path)
    args = parser.parse_args()
    history = json.loads((args.data_dir / "history.json").read_text())
    sessions = drift.session_table(history, json.loads((args.data_dir / "play-spans.json").read_text()))
    terms, _ = sp.pace_terms(history, sessions)
    boards = {b["endedAt"]: b for b in map(json.loads, (args.data_dir / "solve-boards.jsonl").read_text().splitlines())}
    progress = [json.loads(line) for line in (args.data_dir / "solve-progress.jsonl").read_text().splitlines()]
    wins = [r for r in history[KEY] if r["outcome"] == "win"]
    c = tl.key_checkpoints([g for g in progress if g["key"] == KEY and (KEY, g["endedAt"]) in terms], boards, wins)
    record = {r["endedAt"]: r for r in history[KEY]}
    term = np.array([terms[(KEY, g["endedAt"])][sp.TERMS.index(TERM)] for g in c.games])
    day = np.array([drift.play_day(record[g["endedAt"]]) for g in c.games])
    report = {"spec": "reference/live-session-pace-2026-12-14.md", "cutoffMs": cc.SESSION_PACE_CUTOFF_MS,
              "winsNeeded": cc.INTERMEDIATE_WINS_NEEDED, "term": TERM, "timeLeftModel": sp.TIME_LEFT_MODEL,
              "bootstrap": sp.BOOTSTRAP, "seed": SEED}
    report |= confirm(c, term, day, cc.SESSION_PACE_CUTOFF_MS, cc.INTERMEDIATE_WINS_NEEDED, np.random.default_rng(SEED))
    args.out_json.write_text(json.dumps(report, indent=1) + "\n")
    ch = report["change"]
    print(f"{report['confirmingWins']} confirming wins ({report['confirmingCheckpoints']} checkpoints, "
          f"{report['confirmingPlayDays']} play days), {report['trainingWins']} training wins; "
          f"MAE {report['maeMs'][BASE]:.0f} -> {report['maeMs'][WITH]:.0f} ms, change {ch['maeChangeMs']:+.1f} ms "
          f"[{ch['ci95'][0]:+.1f}, {ch['ci95'][1]:+.1f}]; confirmed: {report['confirmed']}")


if __name__ == "__main__":
    main()
