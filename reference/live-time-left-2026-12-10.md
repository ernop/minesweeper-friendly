# Live Time-Left Prediction During a Win (2026-12-10)

Partway through a game, how well can the time left be predicted? The
simplest guess carries the pace so far to the end. This study measures
whether the board and the player's earlier games do better, on held-out
wins.

Scripts: `analysis/solve_time/build-progress.js` and
`analysis/solve_time/time_left.py` (see
[analysis/solve_time/NOTES.md](../analysis/solve_time/NOTES.md)).
Snapshot: `analysis/solve_time/time-left-2026-12-10.json`.

## Setup

- **Games:** the traced Standard wins of the solve-time study
  ([solve-time-prediction-2026-12-10.md](solve-time-prediction-2026-12-10.md)):
  719 / 825 / 306 Beginner / Intermediate / Expert wins. The latest 20% of
  each (144 / 165 / 61) are held out; models fit on the earlier wins.
- **Progress:** measured in 3BV. The remaining 3BV is the fewest clicks that
  finish the covered part of the board; it uses the Endgame drill's
  definition (`EndgameDrill.remaining3BV`). Completed 3BV is the board's 3BV
  minus the remaining 3BV.
- **Checkpoints:** in each win, the first moment completed 3BV reaches 5%,
  10%, ..., 95% of the board's 3BV (`build-progress.js` picks them). At that moment the app knows:
  - the elapsed time and the remaining and completed 3BV;
  - the board;
  - the player's earlier games.
  The target is the time left until the win.
- **Models:**
  - *Pace only:* the elapsed time times remaining over completed 3BV.
  - *Form only:* the remaining 3BV times the player's median time per 3BV
    over their previous 20 wins on that board size.
  - *Fitted pace:* a ridge regression of log time left on the remaining
    3BV, elapsed time, pace so far, and progress.
  - *+ form*, *+ board:* the fitted pace plus recent form, then plus every
    board feature of the solve-time study.
  - *+ remaining:* a follow-up, specified before its first held-out run
    (see "The covered part of the board" below).
- **Error bars:** paired 95% bootstrap intervals over held-out games
  (2,000 resamples).

## Results

Mean absolute error of the time left, over all checkpoints of held-out
wins (seconds):

| Board | Pace only | Fitted pace | + form + board |
| --- | ---: | ---: | ---: |
| Beginner | 1.62 | 0.99 | 0.83 |
| Intermediate | 4.77 | 3.12 | 3.02 |
| Expert | 14.0 | 11.0 | 10.5 |

The median time left across checkpoints is 3.6 / 17.2 / 52.9 s.

The best model's median error, as a share of the time left:

| Board | 10% done | 50% done | 90% done |
| --- | ---: | ---: | ---: |
| Beginner | 12% | 19% | 34% |
| Intermediate | 10% | 15% | 24% |
| Expert | 8% | 9% | 22% |

- **Overall, pace only is the worst predictor on every board.** Fitting
  the pace cuts its error by 39% / 35% / 21%. Pace only does worst early: at
  10% done, the fitted pace is off by 1.6 / 4.6 / 15.8 s against 3.0 / 10.1
  / 22.7 s for pace only. Early, the pace so far rests on a few clicks; the
  fit pulls it toward the player's typical pace.
- **Recent form adds nothing beyond the fitted pace.** The change in error
  from adding it:
  - Beginner: 0.00 s.
  - Intermediate: +0.13 s [+0.09, +0.18], slightly worse.
  - Expert: −0.15 s [−0.34, +0.04].
  The fitted pace already carries the player's typical speed. Form alone,
  without the pace so far, is still 17–34% better than pace only.
- **Board features help early on the smaller boards.**
  - Beginner: −0.16 s overall [−0.24, −0.08], and −0.47 s at 10% done.
  - Intermediate: −0.23 s overall [−0.40, −0.05], and −0.81 s at 10% done.
  - Expert: −0.38 s [−1.45, +0.67]; the interval includes zero with 61
    held-out wins.
- **Late in a game, no model does much better than pace only.**
  - At 90% done, the error is a quarter to a third of the time left.
  - No model beats pace only by more than 0.3 s.
  - What is left is mostly a few clicks plus whether a stall happens. The
    solve-time study found stalls carry 75% of Expert's log-time variance.
- **Each checkpoint needs its own 80% range.**
  - *One pooled range:* it covered 90–98% of held-out games at 10–25%
    done and 52–67% at 90% done.
  - *A range per checkpoint* (out-of-fold training residuals at that
    checkpoint): it covers 80–92% at 10, 25, 50, 75, and 90% done, and
    83–87% overall.
  - *Width:* the range's top is 1.45–1.85 times its bottom at 10% done and
    2.4–5.4 times at 90% done.

## The covered part of the board

The models above see the remaining 3BV but no other feature of what is
still covered. The follow-up model was fixed before its first held-out run.
It adds five features of the covered part at each checkpoint:

- **From a logic solve started at the checkpoint's position:**
  - forced guesses;
  - covered safe cells first proven above the counting level (by overlap,
    all numbers, or the mine total);
  - logic rounds.
- **Spread:** the RMS distance of covered safe cells from their centroid,
  over the board diagonal.
- **Clusters:** the number of 8-connected clusters of covered safe cells.

Mean absolute error of the time left (seconds), held-out wins:

| Board | + board | + remaining | Change [95% interval] |
| --- | ---: | ---: | ---: |
| Beginner | 0.83 | 0.80 | −0.03 [−0.08, +0.01] |
| Intermediate | 3.02 | 2.78 | −0.24 [−0.39, −0.09] |
| Expert | 10.5 | 9.80 | −0.69 [−1.28, −0.12] |

- **It helps on Intermediate and Expert overall: 8% and 7% lower error.**
  Against pace only, the best model's error is now 51% / 42% / 30% lower.
- **On Beginner and Intermediate, the late gains are real.**
  - Beginner at 75% done: 0.60 → 0.51 s [−0.14, −0.05].
  - Intermediate at 75% done: 2.38 → 2.10 s [−0.48, −0.08].
  - Intermediate at 90% done: 1.17 → 1.04 s [−0.24, −0.03].
  - Beginner at 10% done is slightly worse (+0.11 s [−0.00, +0.22]).
- **On Expert, the gain comes early.**
  - At 10% done: 15.2 → 13.7 s [−2.45, −0.54].
  - At 25% done: 14.2 → 12.9 s [−2.40, −0.18].
  - At 75% and 90% done, the intervals include zero.
- **The late error stays large.** At 90% done the median error is still
  31% / 24% / 21% of the time left (34% / 24% / 22% before); the
  covered-board features barely move it.
- The 80% range is still built on `+ board`, as specified, so its coverage
  figures above are unchanged.

## What this means

- A live "time left" or projected finishing time is honest early and in the
  middle of a game. On Intermediate and Expert, its median error is 8–15% of
  the time left in the first half.
- Late in a game, the projection should show its wider range or stop
  updating. Its error there is mostly whether a stall happens, which nothing
  known in advance predicts.
- The model needs, per player, a ridge fit on their earlier wins plus the
  live remaining 3BV. The Endgame drill already computes the remaining 3BV
  of a dealt position. The covered-board features add a logic solve from
  the current position at each update. Showing a projection in the app is a product decision for the
  creator; this study only measures what one would be worth.

## Not covered

- Losses and abandoned games. A projection during a game cannot know the
  outcome; this measures it on wins only.
- Which of the five remaining-board features carries the gain. An ablation
  on the held-out games would choose features on them; it needs a new
  split or new games.
- A fitted pace with board features but without form. It was not specified
  before the held-out run, and adding it afterwards would choose a model on
  the held-out games.
