# Confirmation spec: same-size session pace for Intermediate time left (frozen 2026-12-14)

[session-pace-2026-12-13.md](session-pace-2026-12-13.md) found one
candidate among 84 contrasts: adding the shrunk mean pace of the session's
earlier Intermediate wins to time left's `pace+form+board+remaining` lowered
held-out MAE by `-200 ms [-385, -99]` (base 2,773 ms). With that many
contrasts read, it is a hypothesis. This file fixes the confirming test on
games played after it. It was committed before any confirming game existed;
nothing below may change once one has been scored.

Amended 2026-12-14 before the 08:00 UTC cutoff, so before any confirming
game existed, after Codex audit 418: a minimum number of play days, a fixed
endpoint, session play days as the resampling unit, a once-only run, and
pinned code. Amended again before the cutoff after Codex audit 425: the
extract must be closed (no board in play, nothing pending), the output is
published atomically, and the counter uses session play days.

## Games

- **Candidate wins:** traced Intermediate (16x16, 40 mines) Standard wins
  that ended at or after **2026-12-14 08:00 UTC** (00:00 PST) and have a
  recorded UTC offset.
- **Play day of a win:** the play day (`drift.play_day`, turning at 04:00
  local) of the first finished game of its session, so no session spans
  two play days.
- **Endpoint:** the first play day D by whose end there are at least
  **165** candidate wins (the size of the study's held-out Intermediate set)
  over at least **12** play days (the days that set spanned). The
  confirming wins are every candidate win whose play day is D or earlier;
  later wins are never used. D is complete only on a closed extract: it
  holds a Standard game from a play day after D, it skipped no record or
  trace still awaiting evaluation, and no board was in play when it was
  taken (an unfinished play span seen within 70 s of the extraction time,
  `PLAY_SPAN_LIVE_MS`). A board finishing later could otherwise join a
  session and change the play days. On a closed extract the test scores the
  same wins whenever it is run.
- **Training wins:** every traced Intermediate Standard win with a recorded
  UTC offset that ended before the earliest start of any confirming win, so
  no training game overlaps a confirming one.

## Models

The code is pinned at the revision on this file's "Frozen code" line
below: `analysis/state_drift/session_pace_confirm.py` and what it imports
(`session_pace.py`, `drift.py`, `analysis/solve_time/time_left.py`,
`solve_time.py`, `confirmation_count.py`). The script raises if any of them
differs from that revision.

- **Base:** time left's `pace+form+board+remaining` (`time_left.GROUPS`),
  on the log of the time left at `time_left.key_checkpoints` checkpoints.
  It is fitted once on the training wins with `time_left.fit_grouped`, with
  recent form counting only wins finished before each game started.
- **With session pace:** the base plus one column, the "session, same size"
  term of `session_pace.pace_terms`: sum / (n + 5) over the paces of the
  same session's Intermediate wins finished by the game's start. A win's pace
  is log(ms per 3BV) minus its recent form. The fit is the same.
- Both predict every checkpoint of every confirming win with their training
  fit; they are not refitted on confirming wins. A confirming win counts for
  later confirming wins' session and form terms, as it would live.

## Test

- **Score:** the MAE of the time left over all checkpoints of the confirming
  wins. The change is with-session-pace minus base, in ms, with a 95%
  interval from 2,000 resamples of the confirming wins' play days, as
  defined above (`session_pace.day_changes`, random seed 20261222).
- **Confirmed** if the interval lies entirely below 0. Otherwise the gain is
  not confirmed and the term stays out of the model.
- Also reported, descriptive only: both MAEs, the change as a share of the
  base MAE, and the numbers of confirming wins, checkpoints, and play days.
- Only this contrast is tested; no other size, term, or model is.

## Running it once

- Until the endpoint is complete, the only facts read from games after the
  cutoff are the number of candidate wins and their play days
  (`confirmation_count.py` prints nothing else about them). The script
  checks the endpoint before it computes any pace term or checkpoint.
- The script writes one output file in the gitignored `data/` directory and
  never overwrites it. The file holds the result, the repository revision,
  and the finish times of the training and confirming wins. It is
  published atomically (written under a temporary name, then linked to its
  final name, which fails if that exists), so an interrupted run leaves no
  output and can be rerun. The committed snapshot is that file without the
  finish times; only aggregates are committed.

Tracked in [BACKLOG.md](../BACKLOG.md) and `STATUS.md`.

Frozen code: `f5c7dc1`
