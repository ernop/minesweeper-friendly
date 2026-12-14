# The move before and the move after a guess: the top-1 contrast comes from the move before (2026-12-13)

[new-candidates-2026-12-13.md](new-candidates-2026-12-13.md) found that
from the move before a survived reveal guess to the move after it, top-1
(agreement with the next-move model's first choice) falls `15.6` points
more than around counting reveals (moves proven safe by a single number)
with the same board size, squares opened, and proven and new proven moves
next. [prev-guess-2026-12-13.md](prev-guess-2026-12-13.md) showed, without
matching, that the model predicts the move right before a guess more often
than the move right after it. This study splits the matched contrast into
its two sides. Script: `analysis/state_drift/guess_levels.py` (method in
[analysis/state_drift/NOTES.md](../analysis/state_drift/NOTES.md), step
8); snapshot `analysis/state_drift/guess-levels-2026-12-13.json`
(aggregates only). The split and its primary tests were committed
(`7fd2196`) before the script was run.

## Design

- **The split:** at offset 1 a move's change is the value at the move
  after minus the value at the move before. On the same matched moves and
  weights, the contrast of the change is exactly the after contrast minus
  the before contrast; the script fails unless that holds.
- **Events, controls, strata:** the new-candidates study's: survived reveal
  guesses against counting reveals within board size, squares opened, and
  proven and new proven moves next; 64 play days; 95% intervals from the
  same play-day resamples for all three contrasts. Top-1 counts only moves
  among the proven candidates, so the pairs are those where both moves
  were (1,150 matched guesses against 9,745 counting reveals).
- **Primary tests (top-1), fixed in advance:** the move before a reveal
  guess is predicted more often than before a matched counting reveal if
  the before interval lies above 0; the move after less often if the after
  interval lies below 0.

## Result of the fixed tests

| Top-1 contrast | Points | 95% interval |
| --- | --- | --- |
| Move before | +22.9 | 19.0 to 30.2 |
| Move after | +7.3 | 3.7 to 13.4 |
| Change (after - before) | -15.6 | -21.1 to -11.9 |

- **Before: holds.** The model predicts the move just before a reveal guess
  `22.9` points more often than the move just before a matched counting
  reveal.
- **After: does not hold, and the interval lies on the other side.** The
  move just after a reveal guess is predicted `7.3` points *more* often
  than the move just after a matched counting reveal.

So the before-to-after top-1 fall the guess studies measured comes from the
move before the guess, not from a less predictable move after it.

Secondary (the same matching rules; each outcome has its own matched
cohort: 968 guesses for surprise, 1,900 for move tempo):

- **Surprise:** before `-0.67 [-0.77, -0.61]` nats, after
  `-0.13 [-0.29, 0.03]`; change `+0.54`.
- **Move tempo** (the timing model's log residual x 100): before
  `+3.9 [-6.2, 13.1]`, after `+5.1 [0.5, 11.7]`; change `+1.2%
  [-10.3, 17.4]`. The move after a reveal guess comes about 5% slower
  than the timing model expects, relative to after a matched counting
  reveal; one secondary interval, not a fixed test.

## What this does and does not show

- In the series that began with the internal-state report's section 6, the
  top-1 contrast around a reveal guess is explained by the move before the
  guess, which the model predicts unusually well. With the board change
  matched, the model predicts the move after a guess more often than the
  move after a counting reveal. None of these contrasts shows a less
  predictable player after a guess.
- The strata match the position after each move, not the one before it.
  Why the move before a guess is so predictable (for example, the last
  obvious moves in an area before running out) is not tested.
- 2 tests were fixed in advance; the 7 other contrasts are descriptive.
