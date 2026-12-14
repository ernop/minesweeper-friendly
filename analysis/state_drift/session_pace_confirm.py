"""The confirming test frozen in reference/live-session-pace-2026-12-14.md:
on traced Intermediate wins that ended at or after
confirmation_count.SESSION_PACE_CUTOFF_MS, does adding the same-size session
pace to time left's pace+form+board+remaining lower the MAE?

- Candidate wins: traced Intermediate Standard wins with a recorded UTC
  offset (so session_pace.pace_terms gives them a term) that ended at or
  after the cutoff. A win's play day is its session's first finished
  game's.
- Endpoint: the first play day D by whose end there are at least
  INTERMEDIATE_WINS_NEEDED candidate wins over at least
  INTERMEDIATE_PLAY_DAYS_NEEDED play days; the extract must hold a Standard
  game from a later play day.
  This is checked before any pace term or checkpoint is computed, and every
  game from a play day after D is then dropped.
- Confirming wins: the candidate wins up to D. Training wins: the same kind
  of wins that ended before the earliest start of any confirming win.
- Base: time_left's pace+form+board+remaining on log time left at
  time_left.key_checkpoints, fitted once with time_left.fit_grouped on the
  training wins. With session pace: the base plus session_pace's "session,
  same size" term. Neither is refitted on confirming wins.
- Score: MAE over every checkpoint of the confirming wins; the change is
  with-session-pace minus base with a 95% interval from 2,000 play-day
  resamples (session_pace.day_changes, seed 20261222). Confirmed only if the
  interval's upper end is below 0.
- Once only: the code must match the revision on the spec's "Frozen code"
  line; the output and a local manifest of the scored wins' finish times
  are never overwritten.

Usage (from analysis/mentation_eval):
  .venv/bin/python ../state_drift/session_pace_confirm.py data data/session-pace-confirm.json
"""
from __future__ import annotations

import argparse
import hashlib
import json
import pathlib
import re
import subprocess
import sys
from datetime import datetime, timezone

import numpy as np

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import session_pace as sp  # noqa: E402

st, tl, drift = sp.st, sp.tl, sp.drift
import confirmation_count as cc  # noqa: E402

REPO = HERE.parent.parent
SPEC = REPO / "reference" / "live-session-pace-2026-12-14.md"
PINNED = ("analysis/state_drift/session_pace_confirm.py", "analysis/state_drift/session_pace.py",
          "analysis/state_drift/drift.py", "analysis/solve_time/time_left.py", "analysis/solve_time/solve_time.py",
          "analysis/solve_time/confirmation_count.py")
KEY = cc.INTERMEDIATE
TERM = "session, same size"
SEED = 20261222
MANIFEST = "session-pace-confirm-manifest.json"
BASE, WITH = "base", "with session pace"


def session_days(history: dict, sessions: dict) -> dict[tuple[str, int], str]:
    """Per (mode, endedAt) finished game: the play day of its session's first
    finished game, for sessions whose first game has a recorded UTC offset."""
    first = {s["session"]: game for game, s in sessions.items() if s["index"] == 0}
    record = {(mode, r["endedAt"]): r for mode, recs in history.items() for r in recs}
    day = {sid: drift.play_day(record[g]) for sid, g in first.items() if "utcOffsetMin" in record[g]}
    return {game: day[s["session"]] for game, s in sessions.items() if s["session"] in day}


def endpoint(win_days: list[str], standard_days: list[str], wins_needed: int, days_needed: int) -> str:
    """The first play day by whose end ``win_days`` (one per candidate win)
    hold ``wins_needed`` wins over ``days_needed`` days; raises unless one
    exists and a later day is in ``standard_days``."""
    days, counts = np.unique(np.array(win_days, dtype=object), return_counts=True)
    reached = np.flatnonzero((np.cumsum(counts) >= wins_needed) & (np.arange(1, len(days) + 1) >= days_needed))
    if len(reached) == 0:
        raise ValueError(f"{len(win_days)} candidate wins over {len(days)} play days; "
                         f"the frozen spec needs {wins_needed} over {days_needed}")
    end = str(days[reached[0]])
    if not any(d > end for d in standard_days):
        raise ValueError(f"the endpoint play day {end} is not complete: the extract holds no Standard game from a later day")
    return end


def split(started: np.ndarray, ended: np.ndarray, cutoff_ms: int) -> tuple[np.ndarray, np.ndarray]:
    """Per game: training wins (ended before the earliest confirming start)
    and confirming wins (ended at or after the cutoff)."""
    confirming = ended >= cutoff_ms
    if not confirming.any():
        raise ValueError("no confirming win")
    training = ended < started[confirming].min()
    st.check_chronological(started, ended, [(np.flatnonzero(training), np.flatnonzero(confirming))],
                           f"{KEY} session pace confirmation")
    return training, confirming


def is_confirmed(change: dict) -> bool:
    return bool(change["ci95"][1] < 0)


def confirm(c: tl.Checkpoints, term: np.ndarray, day: np.ndarray, cutoff_ms: int, rng: np.random.Generator) -> dict:
    """``term`` and ``day`` are per game of ``c``."""
    training, confirming = split(c.started, c.ended, cutoff_ms)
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
            "standardizedCoefficient": coef, "confirmed": is_confirmed(change),
            "trainingEndedAt": [int(e) for e in c.ended[training]],
            "confirmingEndedAt": [int(e) for e in c.ended[confirming]]}


def frozen_revision() -> str:
    """The revision on the spec's "Frozen code" line; raises if any pinned
    file differs from it, committed or not."""
    m = re.search(r"^Frozen code: `([0-9a-f]{7,40})`", SPEC.read_text(), flags=re.M)
    if m is None:
        raise ValueError(f"{SPEC.name} names no frozen code revision")
    rev = m.group(1)
    diff = subprocess.run(["git", "-C", str(REPO), "diff", "--name-only", rev, "--", *PINNED],
                          capture_output=True, text=True, check=True).stdout.split()
    if diff:
        raise ValueError(f"pinned code differs from the frozen revision {rev}: {diff}")
    return rev


def write_once(path: pathlib.Path, text: str) -> None:
    with path.open("x") as f:
        f.write(text)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("data_dir", type=pathlib.Path)
    parser.add_argument("out_json", type=pathlib.Path)
    args = parser.parse_args()
    frozen = frozen_revision()
    for path in (args.out_json, args.data_dir / MANIFEST):
        if path.exists():
            raise FileExistsError(f"{path} exists: the confirmation runs once")
    history = json.loads((args.data_dir / "history.json").read_text())
    sessions = drift.session_table(history, json.loads((args.data_dir / "play-spans.json").read_text()))
    day_of = session_days(history, sessions)

    # Only candidate wins' play days are read before the endpoint is complete.
    progress_all = [json.loads(line) for line in (args.data_dir / "solve-progress.jsonl").read_text().splitlines()]
    traced = {g["endedAt"] for g in progress_all if g["key"] == KEY}
    candidates = [r["endedAt"] for r in history[KEY] if r["outcome"] == "win" and r["endedAt"] >= cc.SESSION_PACE_CUTOFF_MS
                  and r["endedAt"] in traced and "utcOffsetMin" in r]
    end = endpoint([day_of[(KEY, e)] for e in candidates], [d for (m, _), d in day_of.items() if m in st.KEYS],
                   cc.INTERMEDIATE_WINS_NEEDED, cc.INTERMEDIATE_PLAY_DAYS_NEEDED)
    history = {mode: [r for r in recs if day_of.get((mode, r["endedAt"]), end) <= end] for mode, recs in history.items()}

    terms, _ = sp.pace_terms(history, sessions)
    boards = {b["endedAt"]: b for b in map(json.loads, (args.data_dir / "solve-boards.jsonl").read_text().splitlines())}
    kept = {r["endedAt"] for r in history[KEY] if r["outcome"] == "win"}
    progress = [g for g in progress_all if g["key"] == KEY and g["endedAt"] in kept and (KEY, g["endedAt"]) in terms]
    c = tl.key_checkpoints(progress, boards, [r for r in history[KEY] if r["outcome"] == "win"])
    term = np.array([terms[(KEY, g["endedAt"])][sp.TERMS.index(TERM)] for g in c.games])
    day = np.array([day_of[(KEY, g["endedAt"])] for g in c.games])
    result = confirm(c, term, day, cc.SESSION_PACE_CUTOFF_MS, np.random.default_rng(SEED))

    manifest = json.dumps({"training": result.pop("trainingEndedAt"), "confirming": result.pop("confirmingEndedAt")}) + "\n"
    write_once(args.data_dir / MANIFEST, manifest)
    revision = subprocess.run(["git", "-C", str(REPO), "rev-parse", "HEAD"], capture_output=True, text=True,
                              check=True).stdout.strip()
    report = {"spec": "reference/live-session-pace-2026-12-14.md", "frozenCode": frozen, "revision": revision,
              "cutoff": datetime.fromtimestamp(cc.SESSION_PACE_CUTOFF_MS / 1000, timezone.utc).isoformat(), "winsNeeded": cc.INTERMEDIATE_WINS_NEEDED,
              "playDaysNeeded": cc.INTERMEDIATE_PLAY_DAYS_NEEDED, "endpointPlayDay": end, "term": TERM,
              "timeLeftModel": sp.TIME_LEFT_MODEL, "bootstrap": sp.BOOTSTRAP, "seed": SEED,
              "manifestSha256": hashlib.sha256(manifest.encode()).hexdigest()} | result
    write_once(args.out_json, json.dumps(report, indent=1) + "\n")
    ch = report["change"]
    print(f"{report['confirmingWins']} confirming wins ({report['confirmingCheckpoints']} checkpoints, "
          f"{report['confirmingPlayDays']} play days, through {end}), {report['trainingWins']} training wins; "
          f"MAE {report['maeMs'][BASE]:.0f} -> {report['maeMs'][WITH]:.0f} ms, change {ch['maeChangeMs']:+.1f} ms "
          f"[{ch['ci95'][0]:+.1f}, {ch['ci95'][1]:+.1f}]; confirmed: {report['confirmed']}")


if __name__ == "__main__":
    main()
