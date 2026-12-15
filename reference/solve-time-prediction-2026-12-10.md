# Board Solve-Time Prediction (2026-12-10)

How much of a won game's solve time the board itself predicts, measured on
wins the models never saw. Harness, commands, and data rules:
[analysis/solve_time/NOTES.md](../analysis/solve_time/NOTES.md). Snapshot:
`analysis/solve_time/results-2026-12-10.json`. This answers question 3 of
[board-difficulty-review.md](board-difficulty-review.md): an expected time
for this board, with uncertainty, tested on games not used to fit it.

Corrected 2026-12-10 after the Codex audit (Overseer event 58). The logic
solve skipped a proven cell when another proven cell's flood opened it
first in the same round. It now counts every proven cell that was covered
when the round began. The pattern-mix counts changed on 1,753 of 1,850
boards, and every figure below comes from the corrected run. R² moved by at
most 0.005.

## Data

- **Wins used:** every traced Standard win in the player's hosted-origin
  IndexedDB on 2026-12-09, 2026-09-26 onward. That is 719 Beginner,
  825 Intermediate, and 306 Expert wins.
  - Each finished board comes from its trace.
  - The solve time and 3BV come from the history record; every board's 3BV
    matched its record.
- **Wins only:** a lost game has no solve time. The Expert wins are the
  roughly 9% of Expert games the player finished, so they lean toward boards
  that went well.
- **Held-out schemes:**
  - **Holdout:** the latest 20% of wins per size.
  - **Rolling-origin:** five time-ordered blocks; each of the last three is
    predicted by a model fit on all earlier wins. It gives 60% of wins a
    held-out prediction (431 / 495 / 183), so its error bars are tighter.
    The numbers below are rolling-origin unless marked.

## Stalls dominate Expert variance

Two times are predicted:
- **Solve time:** the timer.
- **Flow time:** solve time minus every press-to-press gap over 3 s (stalls).

The 3 s cut is longer than any gap in half of Expert wins.

| Board | Wins with a stall | Time in stalls | Log-variance from stalls |
| --- | ---: | ---: | ---: |
| Beginner | 3% | 2% | 12% |
| Intermediate | 9% | 3% | 35% |
| Expert | 36% | 7% | 75% |

Stalls are only 7% of Expert time, yet they make up three quarters of the
spread in Expert solve times. A board model can at best explain the rest.

## Held-out accuracy

R² is on log time; the brackets are 95% bootstrap intervals.

| Board | Target | Median MAE | Board MAE | Board R² |
| --- | --- | ---: | ---: | ---: |
| Beginner | solve | 2.04 s | **1.31 s** | **0.59** [0.51, 0.66] |
| Beginner | flow | 1.87 s | **1.15 s** | **0.64** [0.57, 0.69] |
| Intermediate | solve | 4.98 s | **4.30 s** | **0.23** [0.13, 0.30] |
| Intermediate | flow | 4.09 s | **3.29 s** | **0.35** [0.27, 0.41] |
| Expert | solve | 18.3 s | 17.4 s | 0.02 [-0.05, 0.13] |
| Expert | flow | 8.29 s | **6.94 s** | **0.19** [0.05, 0.36] |

What the models are:
- **Median MAE:** the error of always predicting the training median.
- **Board:** a ridge regression on all board features.

MAE intervals:
- Beginner solve: 1.13–1.53 s.
- Intermediate solve: 3.83–4.82 s.
- Expert flow: 5.72–8.19 s.
- Expert solve: 11.1–26.7 s, from a few very long games.

How the models compare:
- **Beginner:** the board explains about 60% of solve-time variance. 3BV
  alone explains 45%.
- **Intermediate:** the board explains a quarter of solve time and a third
  of flow time. 3BV alone explains 15% and 25%.
- **Expert:** the total time cannot be predicted from the board; the
  interval includes zero. Flow time can, a little: 19%, against 10% for 3BV
  alone (interval -0.01 to 0.18).
- **Latest 20% only (holdout):** Beginner 0.67, Intermediate 0.24 (solve)
  and 0.44 (flow), Expert 0.06 (solve) and 0.09 (flow). The Expert intervals
  span about -0.25 to 0.40 on 62 wins.

80% prediction intervals for the board model:
- Beginner solve: about 4.4 s wide; held-out coverage 87%.
- Intermediate solve: 15.7 s; 83%.
- Expert solve: 26.4 s; 79%.

The Expert intervals cover slightly less than 80% because a few long stalls
fall outside them.

## What the board contributes

Refit without one group at a time (rolling-origin, drop in R² on log time):

| Group removed | Beginner | Intermediate | Expert flow |
| --- | ---: | ---: | ---: |
| Pattern mix (logic solve) | 0.056 | 0.024 | 0.099 |
| Workload (3BV, ZiNi, HZiNi) | 0.010 | -0.002 | 0.005 |
| Number mix | 0.005 | 0.011 | -0.015 |
| Openings | 0.008 | 0.006 | -0.007 |
| Work geometry | 0.000 | 0.000 | -0.002 |

Beginner and Intermediate are solve time; Expert is flow time.

- **Pattern mix is the one group that matters beyond workload, at every
  size.** It is a canonical logic solve from the first click: how many cells
  need an overlap-level proof (two clues at once) or deeper, how many logic
  rounds it takes, how much two-clue logic leaves unsolved, and forced
  guesses.
  - Removing it costs 0.10 of the 0.19 Expert flow R² and 0.7 s of MAE.
  - The workload measures largely duplicate each other, so removing one
    group of them changes little.
- **Single features most correlated with log flow time, over all wins:**
  - Beginner: ZiNi 0.74, 3BV 0.71.
  - Intermediate: ZiNi 0.56, 3BV 0.53, zero-opening coverage -0.49.
  - Expert: HZiNi 0.42; cells first proven at overlap level 0.38; logic
    rounds 0.36.
- **Recent form adds nothing.** The player's median time per 3BV over their
  previous 20 wins does not improve any held-out prediction; on
  Intermediate it hurts (R² -0.03). Flow time per 3BV shows no trend across
  the traced period (correlation with game order: Beginner -0.01,
  Intermediate 0.01, Expert 0.05).

## What this means for comparing solves

A fair "expected time for this board" exists on Beginner and Intermediate.
The 80% band is roughly ±27% of the predicted time on Beginner and ±22% on
Intermediate, and a solve outside it is unusual for that board.

On Expert, the board sets only the flow part. Whether a game took 90 s or
150 s is mostly decided by a few stalls, which the board does not predict.
An Expert comparison should therefore report flow time and stall time
separately rather than one expected total.

## Next steps

- Per-day and per-session drift (Autonomous Queue item 3): stalls and the
  flow-time residual of this model, by day, time of day, and session length.
- Whether stalls follow the board: test the canonical solve's deep-proof and
  guess positions against where in the game each stall happened. That would
  need a per-move join with the mentation rows. Done in
  [stalls-2026-12-15.md](stalls-2026-12-15.md) (exploratory): the position
  predicts which moves hold a stall, a board model did not establish a
  better prediction of an Expert win's stall time, and most stalls come
  while a counting move is on offer.
