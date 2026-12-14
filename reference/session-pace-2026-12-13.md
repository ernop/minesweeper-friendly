# Session pace: the same size's session helps Intermediate; pooling sizes does not (2026-12-13)

Does the pace of the current session, other board sizes included, predict
solve time, time left, and press gaps better than the play day's pace or the
same size's? [internal-state-2026-12-13.md](internal-state-2026-12-13.md)
found move tempo tracks the session's other-size games (`0.19`); this tests
whether that helps prediction. Script: `analysis/state_drift/session_pace.py`
(method in [analysis/state_drift/NOTES.md](../analysis/state_drift/NOTES.md),
step 4); snapshot `analysis/state_drift/session-pace-2026-12-13.json`
(aggregates only). The comparison was committed (`cad2115`) before any
held-out result was read.

## Design

- **Pace of a win:** log(ms per 3BV) minus that size's recent form at its
  start (median over its last 20 wins of the size), so sizes compare and no
  fitted model is involved. 4,524 Standard wins have one.
- **Four terms per game:** the shrunk mean pace, sum / (n + 5), of the wins
  finished by the game's start, over its session (no idle break over 15
  minutes) or its play day, each over the same size or all three sizes.
  7,559 Standard games with a recorded UTC offset have terms; only they are
  used, in training and held out.
- **Each term added alone** to solve time's `board+form`, time left's
  `pace+form+board+remaining`, and the press-gap model given the move.
- **Fixed in advance:** the change in held-out MAE from each term, and
  "session, all sizes" (the pooled term) against each other pool. 95%
  intervals resample held-out play days.

Held-out sets (Beginner / Intermediate / Expert):

- Solve time, latest 20%: 144 / 166 / 61 wins over 11 / 12 / 8 days.
- Solve time, rolling origin: 429 / 495 / 183 wins over 23 / 43 / 34 days.
- Time left: 2,555 / 3,134 / 1,159 checkpoints over 11 / 12 / 8 days.
- Press gaps: 3,750 / 22,860 / 45,438 moves over 14 / 13 / 11 days.

## Summary

- **The pooled session term does not help.** For no size and no
  prediction does it lower held-out error with a 95% interval entirely
  below 0 (five point estimates are below 0, none decisively). On
  Beginner time left it raises it (`+13.0 ms [+0.1, +38.6]` of 763).
- **It predicts worse than the same-size session term** in 4 of 12
  size-by-prediction comparisons (intervals above 0), and better in none
  by the same criterion (four point estimates favor it, none
  decisively):

  | Comparison | Pooled minus same size | Base MAE |
  | --- | --- | --- |
  | Intermediate solve time, latest 20% | +245 ms [+88, +544] | 3,827 ms |
  | Intermediate solve time, rolling origin | +177 ms [+84, +308] | 4,553 ms |
  | Intermediate time left | +110 ms [+43, +200] | 2,773 ms |
  | Expert solve time, latest 20% | +264 ms [+92, +662] | 14,133 ms |

- **The same-size session term helps Intermediate.** Against the model
  without it:
  - solve time, latest 20%: `-327 ms [-799, -44]` (base 3,827);
  - time left: `-200 ms [-385, -99]` (base 2,773);
  - press gap: `-0.4 ms [-0.7, -0.1]` (base 109);
  - solve time, rolling origin: `-130 ms [-552, +199]`, not
    distinguishable from 0.

  No such gain shows on Beginner or Expert.
- **The day terms add nothing detectable**: no day term lowers error with
  an interval below 0 for any size or prediction.
- **Beginner time left gets slightly worse with every term:** `+10.7` to
  `+19.4 ms` of 763, all four intervals above 0.
- **Every coefficient the snapshot records is positive** (for solve
  time's rolling origin, the last fold's): a slow session predicts a slower
  game, as expected.

## Reading

Pooling the sizes raises the share of Expert games with a non-empty
session pool from 73% to 91%. Even so, in these data adding the other sizes'
wins made the term predict worse than the same size's wins alone. The
cross-size association in the internal-state study does not turn into a
prediction gain beyond each size's recent form. Neither pooled term
belongs in the models.

The same-size session gain on Intermediate is the one candidate. It is
a hypothesis, not an established gain:
- 84 contrasts were read, and 13 intervals exclude 0, where about 4 would
  if no term had any effect (a nominal count, not a multiplicity
  correction);
- each held-out set of the latest games spans only 8 to 14 play days.

Time left's frozen model (`time_left.py`, awaiting its Expert
confirmation) stays unchanged.

## Limits

- Only wins carry a pace (ms per 3BV needs a cleared board), so a session
  of losses gives no term.
- The shrinkage (5 wins) and a single linear term were fixed in advance,
  not tuned. A term that also weighed how many wins are in the pool might
  do better.
- Games without a recorded UTC offset (before offsets were stored) are left
  out, so training covers only the later part of the history.
- The intervals resample play days, of which the held-out sets hold few.

## Hypothesis to confirm

- On Intermediate wins played after this study, adding the same-size
  session pace to time left's `pace+form+board+remaining` lowers held-out
  MAE (here `-200 ms [-385, -99]`). Tracked in [BACKLOG.md](../BACKLOG.md).
