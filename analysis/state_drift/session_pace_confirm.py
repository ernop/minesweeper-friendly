"""The confirming test frozen in reference/live-session-pace-2026-12-14.md:
on traced Intermediate wins that ended at or after
confirmation_count.SESSION_PACE_CUTOFF_MS, does adding the same-size session
pace to time left's pace+form+board+remaining lower the MAE?

- Candidate wins: Intermediate Standard wins with a recorded UTC offset
  (so session_pace.pace_terms gives them a term) that ended at or after the
  cutoff and whose trace the extract's own inventory (extract.json) lists.
- Endpoint: the first finish day D (drift.play_day_at, at the fixed
  ENDPOINT_UTC_OFFSET_MIN) by whose end there are at least
  INTERMEDIATE_WINS_NEEDED candidate wins over at least
  INTERMEDIATE_PLAY_DAYS_NEEDED finish days; T is the end of D at that
  offset, so no later win moves it. The confirming wins are the candidate
  wins that ended before T.
- Inputs end before T: sessions, pace terms, and recent form use only
  records that ended before T and play spans whose recorded end is before
  T, so nothing that finishes later changes them. The extract must be
  closed: taken after T, in one read transaction, nothing skipped as
  pending; solve-progress.jsonl and solve-boards.jsonl must hold exactly
  the traced Intermediate Standard wins of its inventory. All this is
  checked before any pace term or checkpoint is computed.
- Training wins: the same kind of wins that ended before the earliest
  start of any confirming win.
- Base: time_left's pace+form+board+remaining on log time left at
  time_left.key_checkpoints, fitted once with time_left.fit_grouped on the
  training wins. With session pace: the base plus session_pace's "session,
  same size" term. Neither is refitted on confirming wins.
- Score: MAE over every checkpoint of the confirming wins; the change is
  with-session-pace minus base with a 95% interval from 2,000 resamples of
  session play days (drift.session_days; session_pace.day_changes, seed
  20261222). Confirmed only if the interval's upper end is below 0.
- Once only: the code must match the SHA-256 list in the spec's "Frozen
  code" section; the one output file (result, revision, and the scored
  wins' finish times under "manifest") is published atomically and never
  overwritten. The committed snapshot is that file without "manifest".

Usage (from analysis/mentation_eval):
  .venv/bin/python ../state_drift/session_pace_confirm.py data data/session-pace-confirm.json
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile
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
BASE, WITH = "base", "with session pace"


def endpoint(win_days: list[str], wins_needed: int, days_needed: int) -> str:
    """The first finish day by whose end ``win_days`` (one per candidate win)
    hold ``wins_needed`` wins over ``days_needed`` days; raises if none does."""
    days, counts = np.unique(np.array(win_days, dtype=object), return_counts=True)
    reached = np.flatnonzero((np.cumsum(counts) >= wins_needed) & (np.arange(1, len(days) + 1) >= days_needed))
    if len(reached) == 0:
        raise ValueError(f"{len(win_days)} candidate wins over {len(days)} finish days; "
                         f"the frozen spec needs {wins_needed} over {days_needed}")
    return str(days[reached[0]])


def finish_day(ended_ms: int) -> str:
    return drift.play_day_at(ended_ms, cc.ENDPOINT_UTC_OFFSET_MIN)


def end_time(end_day: str) -> int:
    """T: the end of ``end_day`` at the fixed endpoint offset."""
    return drift.play_day_end_ms(end_day, cc.ENDPOINT_UTC_OFFSET_MIN)


def traced_wins(extract: dict) -> set[int]:
    """Finish times of the extract's traced Intermediate Standard wins."""
    return {ended for mode, ended, outcome in extract["traces"] if mode == KEY and outcome == "win"}


def check_derived(name: str, rows: list[dict], traced: set[int]) -> None:
    """Raises unless a derived file holds exactly the extract's traced Intermediate Standard wins."""
    have = {row["endedAt"] for row in rows if row["key"] == KEY}
    if have != traced:
        raise ValueError(f"{name} holds {len(have - traced)} wins the extract does not trace and lacks "
                         f"{len(traced - have)} it does: rebuild it from this extract")


def before(history: dict, spans: list[dict], t_ms: int) -> tuple[dict, list[dict]]:
    """Records of games that ended before ``t_ms``, and play spans whose recorded end is before it."""
    return ({mode: [r for r in recs if r["endedAt"] < t_ms] for mode, recs in history.items()},
            [span for span in spans if span["endedAt"] is not None and span["endedAt"] < t_ms])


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


def file_sha256(rel: str) -> str:
    return hashlib.sha256((REPO / rel).read_bytes()).hexdigest()


def check_frozen(spec_text: str) -> dict[str, str]:
    """The SHA-256 of each pinned file as the spec's "Frozen code" list
    gives it; raises unless the list names exactly PINNED and every file on
    disk matches."""
    listed = dict(re.findall(r"^- `([^`]+)` `([0-9a-f]{64})`$", spec_text, flags=re.M))
    if set(listed) != set(PINNED):
        raise ValueError(f"{SPEC.name} pins {sorted(listed)}, not {sorted(PINNED)}")
    changed = [rel for rel, digest in listed.items() if file_sha256(rel) != digest]
    if changed:
        raise ValueError(f"pinned code differs from {SPEC.name}: {changed}")
    return listed


def check_closed(extract: dict, t_ms: int) -> None:
    """Raises unless the extract was taken after ``t_ms`` in one read
    transaction and skipped nothing as pending."""
    if not extract["oneReadTransaction"]:
        raise ValueError("the extract was not read in one transaction: extract again")
    if extract["extractedAtMs"] <= t_ms:
        raise ValueError(f"the extract was taken at {extract['extractedAtMs']}, not after the endpoint's end {t_ms}: "
                         "extract again later")
    if any(extract["skippedPending"].values()):
        raise ValueError(f"the extract skipped {extract['skippedPending']} as pending: open the game page so they "
                         "finish evaluating, then extract again")


def publish(path: pathlib.Path, text: str) -> None:
    """Write ``path`` whole or not at all through a temporary file created
    for this call alone; raises FileExistsError if ``path`` exists."""
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w") as f:
            f.write(text)
        os.link(tmp, path)
    finally:
        os.unlink(tmp)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("data_dir", type=pathlib.Path)
    parser.add_argument("out_json", type=pathlib.Path)
    args = parser.parse_args()
    frozen = check_frozen(SPEC.read_text())
    if args.out_json.exists():
        raise FileExistsError(f"{args.out_json} exists: the confirmation runs once")
    extract = json.loads((args.data_dir / "extract.json").read_text())
    history = json.loads((args.data_dir / "history.json").read_text())

    # Only candidate wins' finish times are read before the endpoint is set and the extract checked.
    traced = traced_wins(extract)
    candidates = [r for r in history[KEY] if r["outcome"] == "win" and r["endedAt"] >= cc.SESSION_PACE_CUTOFF_MS
                  and r["endedAt"] in traced and "utcOffsetMin" in r]
    end = endpoint([finish_day(r["endedAt"]) for r in candidates], cc.INTERMEDIATE_WINS_NEEDED,
                   cc.INTERMEDIATE_PLAY_DAYS_NEEDED)
    t_ms = end_time(end)
    check_closed(extract, t_ms)
    progress_all = [json.loads(line) for line in (args.data_dir / "solve-progress.jsonl").read_text().splitlines()]
    boards_all = [json.loads(line) for line in (args.data_dir / "solve-boards.jsonl").read_text().splitlines()]
    check_derived("solve-progress.jsonl", progress_all, traced)
    check_derived("solve-boards.jsonl", boards_all, traced)
    history, spans = before(history, json.loads((args.data_dir / "play-spans.json").read_text()), t_ms)
    sessions = drift.session_table(history, spans)
    day_of = drift.session_days(history, sessions)

    terms, _ = sp.pace_terms(history, sessions)
    boards = {b["endedAt"]: b for b in boards_all}
    kept = {r["endedAt"] for r in history[KEY] if r["outcome"] == "win"}
    progress = [g for g in progress_all if g["key"] == KEY and g["endedAt"] in kept and (KEY, g["endedAt"]) in terms]
    c = tl.key_checkpoints(progress, boards, [r for r in history[KEY] if r["outcome"] == "win"])
    term = np.array([terms[(KEY, g["endedAt"])][sp.TERMS.index(TERM)] for g in c.games])
    day = np.array([day_of[(KEY, g["endedAt"])] for g in c.games])
    result = confirm(c, term, day, cc.SESSION_PACE_CUTOFF_MS, np.random.default_rng(SEED))
    cohort = sum(r["endedAt"] < t_ms for r in candidates)
    if result["confirmingWins"] != cohort or cohort < cc.INTERMEDIATE_WINS_NEEDED:
        raise ValueError(f"{result['confirmingWins']} wins scored, but {cohort} candidate wins ended before T")

    manifest = {"training": result.pop("trainingEndedAt"), "confirming": result.pop("confirmingEndedAt")}
    revision = subprocess.run(["git", "-C", str(REPO), "rev-parse", "HEAD"], capture_output=True, text=True,
                              check=True).stdout.strip()
    report = {"spec": "reference/live-session-pace-2026-12-14.md", "frozenCode": frozen, "revision": revision,
              "cutoff": datetime.fromtimestamp(cc.SESSION_PACE_CUTOFF_MS / 1000, timezone.utc).isoformat(),
              "winsNeeded": cc.INTERMEDIATE_WINS_NEEDED,
              "finishDaysNeeded": cc.INTERMEDIATE_PLAY_DAYS_NEEDED, "endpointFinishDay": end,
              "endTime": datetime.fromtimestamp(t_ms / 1000, timezone.utc).isoformat(), "term": TERM,
              "timeLeftModel": sp.TIME_LEFT_MODEL, "bootstrap": sp.BOOTSTRAP, "seed": SEED} | result
    publish(args.out_json, json.dumps(report | {"manifest": manifest}, indent=1) + "\n")
    ch = report["change"]
    print(f"{report['confirmingWins']} confirming wins ({report['confirmingCheckpoints']} checkpoints, "
          f"{report['confirmingPlayDays']} play days, through {end}), {report['trainingWins']} training wins; "
          f"MAE {report['maeMs'][BASE]:.0f} -> {report['maeMs'][WITH]:.0f} ms, change {ch['maeChangeMs']:+.1f} ms "
          f"[{ch['ci95'][0]:+.1f}, {ch['ci95'][1]:+.1f}]; confirmed: {report['confirmed']}")


if __name__ == "__main__":
    main()
