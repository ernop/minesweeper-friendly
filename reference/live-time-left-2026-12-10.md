# Live Time-Left Prediction During a Win (2026-12-10)

Partway through a game, how well can the time left be predicted? The
simplest guess carries the pace so far to the end. This study measures
whether the board and the player's earlier games do better, on held-out
wins.

Scripts: `analysis/solve_time/build-progress.js` and
`analysis/solve_time/time_left.py` (see
[analysis/solve_time/NOTES.md](../analysis/solve_time/NOTES.md)).
Snapshot: `analysis/solve_time/time-left-2026-12-10.json`.

Corrected 2026-12-10 after the Codex audit (Overseer event 58):
- The board features use the corrected logic-solve counts (see
  [solve-time-prediction-2026-12-10.md](solve-time-prediction-2026-12-10.md)).
- The pooled-range comparison is now part of the script's output.
- Checkpoint labels and the covered-board result are stated more narrowly.

Every figure below comes from the corrected run.

## Setup

- **Games:** the traced Standard wins of the solve-time study
  ([solve-time-prediction-2026-12-10.md](solve-time-prediction-2026-12-10.md)):
  719 / 825 / 306 Beginner / Intermediate / Expert wins. The latest 20% of
  each (144 / 165 / 61) are held out; models fit on the earlier wins.
- **Progress:** measured in 3BV. The remaining 3BV is the fewest clicks that
  finish the covered part of the board; it uses the Endgame drill's
  definition (`EndgameDrill.remaining3BV`). Completed 3BV is the board's 3BV
  minus the remaining 3BV.
- **Checkpoints:** for each share 5%, 10%, ..., 95%, the first position in
  the win whose completed 3BV is at or past that share of the board's 3BV.
  - The position just after the first reveal never counts, and neither does
    the winning position. `build-progress.js` picks the checkpoints.
  - One click can carry the game past a share, so a position can sit
    beyond its label. At the 10% checkpoint, the median position is 14% /
    11% / 10% done (90th percentile 22% / 13% / 11%). At the 50%
    checkpoint it is 53% / 51% / 50%.
  - "10% done" below means the 10% checkpoint.
- **What the app knows at a checkpoint:**
  - the elapsed time and the remaining and completed 3BV;
  - the board;
  - the player's earlier games.
  The target is the time left until the win.
- **Models:**
  - *Pace only:* the elapsed time times remaining over completed 3BV.
  - *Form only:* the remaining 3BV times the player's recent pace. The
    recent pace is exp of the median log time per 3BV over their previous
    20 wins on that board size; with 20 wins, that is the geometric mean of
    the two middle rates. Earlier held-out wins count toward a later
    held-out game's form, as they would live.
  - *Fitted pace:* a ridge regression of log time left on the remaining
    3BV, elapsed time, pace so far, and progress.
  - *+ form*, *+ board:* the fitted pace plus recent form, then plus every
    board feature of the solve-time study.
  - *+ remaining:* an exploratory follow-up (see "The covered part of the
    board" below).
- **Error bars:** paired 95% bootstrap intervals over held-out games
  (2,000 resamples).

## Results

Mean absolute error of the time left, over all checkpoints of held-out
wins (seconds):

| Board | Pace only | Fitted pace | + form + board |
| --- | ---: | ---: | ---: |
| Beginner | 1.62 | 0.99 | 0.84 |
| Intermediate | 4.77 | 3.12 | 3.04 |
| Expert | 14.0 | 11.0 | 10.5 |

The median time left across checkpoints is 3.6 / 17.2 / 52.9 s.

The `+ form + board` model's median error, as a share of the time left:

| Board | 10% done | 50% done | 90% done |
| --- | ---: | ---: | ---: |
| Beginner | 13% | 18% | 32% |
| Intermediate | 10% | 15% | 24% |
| Expert | 8% | 9% | 23% |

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
  - Beginner: −0.15 s overall [−0.23, −0.07], and −0.45 s at 10% done.
  - Intermediate: −0.21 s overall [−0.38, −0.03], and −0.78 s at 10% done.
  - Expert: −0.34 s [−1.45, +0.73]; the interval includes zero with 61
    held-out wins.
- **Late in a game, these models do little better than pace only.**
  - At 90% done, the error is 23–32% of the time left.
  - The best of them beats pace only by about 0.05 / 0.11 / 0.31 s.
  - The solve-time study found stalls carry 75% of Expert's log-time
    variance, and the board predicts almost none of Expert's total time
    (R² 0.02).
- **Each checkpoint needs its own 80% range.**
  - *One pooled range* (out-of-fold training residuals from all
    checkpoints): it covers 90–98% of held-out games at 10–25% done and
    52–67% at 90% done.
  - *A range per checkpoint* (out-of-fold training residuals at that
    checkpoint): it covers 75–91% at 10, 25, 50, 75, and 90% done, and
    83–86% overall. Expert at 90% done is the low point, at 75%.
  - *Width:* the range's top is 1.44–1.80 times its bottom at 10% done and
    2.4–5.5 times at 90% done.

## The covered part of the board

The models above see the remaining 3BV but no other feature of what is
still covered. The follow-up adds five features of the covered part at
each checkpoint:

- **From a logic solve started at the checkpoint's position:**
  - forced guesses;
  - covered safe cells first proven above the counting level (by overlap,
    all numbers, or the mine total);
  - logic rounds.
- **Spread:** the RMS distance of covered safe cells from their centroid,
  over the board diagonal.
- **Clusters:** the number of 8-connected clusters of covered safe cells.

These features read the full layout, as the game engine could; the player
cannot. The logic solve opens cells by their true floods and clues and
picks forced guesses from the true safe cells.

Mean absolute error of the time left (seconds), held-out wins:

| Board | + board | + remaining | Change [95% interval] |
| --- | ---: | ---: | ---: |
| Beginner | 0.84 | 0.80 | −0.04 [−0.08, +0.01] |
| Intermediate | 3.04 | 2.80 | −0.24 [−0.40, −0.09] |
| Expert | 10.5 | 9.97 | −0.56 [−1.11, −0.04] |

- **This result is exploratory.** The model was fixed before its first
  held-out run, but only in the gitignored STATUS.md, and the same held-out
  games had already been used to report the models above. It needs
  confirming on games played after 2026-12-10: Standard wins that ended at
  or after 2026-12-11 00:00 PST (08:00 UTC), once at least 60 are Expert
  wins (fixed 2026-12-13, before any of those games was scored). How
  they are scored is fixed in
  [live-time-left-confirm-2026-12-24.md](live-time-left-confirm-2026-12-24.md).
  Amended 2026-12-13, also before any was scored: recent form counts only
  wins finished before the game started, since one Expert win stayed open
  while 10 other games finished in another tab. On the 2026-12-12 data
  this moves Expert mean errors by at most 15 ms and interval ends by at
  most 47 ms; the numbers in this report predate it. Qualified
  2026-12-24: "before any was scored" holds for Expert only. That
  2026-12-12 data held no Expert win after the cutoff but 5 Beginner and
  2 Intermediate wins, among the latest it held out, so the amendment's
  run may have printed this contrast with them.
  **Not confirmed (2026-12-24):** on 74 Intermediate and 63 Expert
  confirming wins the change was -0.13 s [-0.33, +0.07] and -0.56 s
  [-1.24, +0.04]; see
  [time-left-confirm-result-2026-12-24.md](time-left-confirm-result-2026-12-24.md).
- **On Intermediate and Expert it lowers the overall error by 8% and 5%.**
  Against pace only, its error is 51% / 41% / 29% lower.
- **It helps late on every board.**
  - Beginner at 75% done: 0.60 → 0.49 s [−0.16, −0.07].
  - Intermediate at 75% done: 2.40 → 2.12 s [−0.48, −0.09].
  - Intermediate at 90% done: 1.17 → 1.03 s [−0.25, −0.04].
  - Expert at 90% done: 5.09 → 4.72 s [−0.67, −0.07].
- **On Expert it also helps early and midway.** At 10% done: 15.3 → 14.3 s
  [−1.88, −0.08]. At 50% done: 10.9 → 10.1 s [−1.69, −0.05].
- **Beginner at 10% done is slightly worse:** +0.12 s [+0.01, +0.22].
- **The late error stays large.** At 90% done the median error is still
  30% / 24% / 21% of the time left (32% / 24% / 23% with `+ board`).
- The 80% range is still built on `+ board`, as specified.

## What this means

- A live "time left" or projected finishing time is honest early and in the
  middle of a game. On Intermediate and Expert, its median error is 8–15% of
  the time left in the first half.
- Late in a game, the projection should show its wider range or stop
  updating. Its error there stays a quarter to a third of the time left
  with every model tested here.
- The model needs, per player, a ridge fit on their earlier wins plus the
  live remaining 3BV. The Endgame drill already computes the remaining 3BV
  of a dealt position. The covered-board features add a logic solve from
  the current position at each update.
- Showing a projection in the app is a product decision for the creator;
  this study only measures what one would be worth.

## Not covered

- Losses and abandoned games. A projection during a game cannot know the
  outcome; this measures it on wins only.
- Which of the five remaining-board features carries the gain. An ablation
  on the held-out games would choose features on them; it needs a new
  split or new games.
- A fitted pace with board features but without form. It was not specified
  before the held-out run, and adding it afterwards would choose a model on
  the held-out games.
