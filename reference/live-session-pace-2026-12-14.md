# Confirmation spec: same-size session pace for Intermediate time left (frozen 2026-12-14)

[session-pace-2026-12-13.md](session-pace-2026-12-13.md) found one
candidate among 84 contrasts: adding the shrunk mean pace of the session's
earlier Intermediate wins to time left's `pace+form+board+remaining` lowered
held-out MAE by `-200 ms [-385, -99]` (base 2,773 ms). With that many
contrasts read, it is a hypothesis. This file fixes the confirming test on
games played after it. It was committed before any confirming game existed;
nothing below may change once one has been scored.

## Games

- **Confirming wins:** traced Intermediate (16x16, 40 mines) Standard wins
  that ended at or after **2026-12-14 08:00 UTC** (00:00 PST) and have a
  recorded UTC offset.
- **When to run:** once there are at least **165** confirming wins, the size
  of the study's held-out Intermediate set. The test runs once, on every
  confirming win in the extract it is run on.
- **Training wins:** every traced Intermediate Standard win with a recorded
  UTC offset that ended before the earliest start of any confirming win, so
  no training game overlaps a confirming one.

## Models

The code is `analysis/solve_time/time_left.py` and
`analysis/state_drift/session_pace.py` at the commit that adds this file.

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
  interval from 2,000 resamples of the confirming wins' play days
  (`session_pace.day_changes`, random seed 20261222).
- **Confirmed** if the interval lies entirely below 0. Otherwise the gain is
  not confirmed and the term stays out of the model.
- Also reported, descriptive only: both MAEs, the change as a share of the
  base MAE, and the numbers of confirming wins, checkpoints, and play days.
- Only this contrast is tested; no other size, term, or model is.

## Status

The confirming script is written, tested, and committed before any
confirming win is scored, implementing exactly the above. Until then the
count of confirming wins is the only thing read from games after the
cutoff. Tracked in [BACKLOG.md](../BACKLOG.md) and `STATUS.md`.
