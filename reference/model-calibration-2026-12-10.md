# Calibration of the Next-Move and Timing Models (2026-12-10)

Can the probabilities and think-time ranges of the mentation models be shown
to a player as they are? A readout of the form "the model expected c12 r4
(62%) and about 400 ms" is only honest if a 62% pick comes true about 62% of
the time, and the stated range holds the actual think time as often as it
claims.

Script: `analysis/mentation_eval/calibration.py` (see
[analysis/mentation_eval/NOTES.md](../analysis/mentation_eval/NOTES.md)).
Snapshot: `analysis/mentation_eval/calibration-2026-12-10.json`.

Corrected 2026-12-10 after the Codex audit (Overseer event 58). The changes:
- "Proven candidates" is now "candidate moves", defined below.
- The populations are stated.
- The outside model's log loss now scores the combined distribution.
- The readout's self-check now compares every position.

The ECE and coverage figures are unchanged.

## Setup

- **Games:** traced Standard games from the 2026-12-10 extract.
  - Held out: the latest 20% of games (226 / 426 / 703 Beginner /
    Intermediate / Expert; 3,712 / 22,696 / 45,545 positions).
  - The earlier games split again in time. The models are fit on their
    first 80%; calibration fixes are fit on the remaining 20% (validation).
- **Next move:** the conditional logit from
  [mentation-eval-2026-12-10.md](mentation-eval-2026-12-10.md), a softmax
  over the position's candidate moves.
  - *Candidate moves:* proven reveals and flags, plus chords on numbers
    whose placed flags match the number.
  - *Chords on wrong flags:* such a chord rests on the player's flags, not
    on proof. One is available at 1.4–1.6% of positions and is the actual
    move at 0.15% (`wrong-flag-chords.js`).
  - *Positions left out:* those with no candidate move, 2–4% of held-out
    positions. The probabilities below cover the remaining 3,566 / 22,341 /
    44,586.
  - *Reliability:* the top candidate's probability against how often it
    was the actual move, in ten probability bins.
  - *ECE (expected calibration error):* the move-weighted mean gap between
    probability and hit rate.
  - A position where the player's move is not a candidate counts as a
    miss.
- **Think time:** an 80% range per move (10th to 90th percentile).
  - It uses the timing model given the actual move, so it says how long
    that move should take, not how long until the next move.
  - Residual quantiles come from the validation games.
  - It covers held-out moves with a press gap of 35 ms to 15 s: all but 8
    Expert moves.

## Next-move probabilities

| Board | ECE as fitted | Temperature | Outside model |
| --- | ---: | ---: | ---: |
| Beginner | 0.042 | 0.060 | 0.024 |
| Intermediate | 0.039 | 0.043 | 0.025 |
| Expert | 0.033 | 0.040 | 0.018 |

- **As fitted, the model is slightly overconfident at the top.** Expert
  picks it gives 85% come true 79% of the time; picks it gives 95% come
  true 85% of the time. Below 60% it is close to exact.
- **About half of that (a third on Intermediate) comes from moves outside
  the candidates.** In 4–5% of positions the player does something no
  candidate covers: a guess, an unproven flag, or a misread. The softmax
  gives those moves no probability.
  On positions where the actual move was a candidate, ECE is already 0.018
  (Expert) to 0.025.
- **Temperature scaling makes it worse.** A single temperature fit by log
  loss on the validation games sharpens the probabilities (T 0.94–0.99),
  because log loss only sees the positions where the actual move was a
  candidate.
- **An "outside" model fixes most of it.** A logistic model, fit on the
  validation games, gives the chance q that the player leaves the candidate
  moves. Its inputs are the candidate count, the top probability, game
  progress, a no-op just before, and the previous action. Every candidate's
  probability is then scaled by (1 - q).
  - *Calibration error:* ECE drops by 36–45%, to 0.018–0.025.
  - *Remaining gap:* the top bin is still slightly overconfident: 92%
    stated against 82–87% observed.
  - *Predicting the leaving itself:* AUC 0.63–0.66, so the model only
    roughly predicts when the player will leave the candidate moves. It
    does get the overall rate right (4.5% predicted against 4.0% observed
    on Expert).
  - *Log loss of the combined distribution:* 1.41 / 1.39 / 1.34 nats over
    every position. Outside moves now count, at log q. The fitted softmax's
    1.28 / 1.27 / 1.23 covers only positions where the actual move was a
    candidate, so the two cannot be compared.

## Think-time ranges

The 80% range's top is about 2.3 times its bottom; its median width is
254–274 ms.

| Board | Held-out coverage | Fresh moves | Detours |
| --- | ---: | ---: | ---: |
| Beginner | 83% | 90% | 58% |
| Intermediate | 79% | 88% | 47% |
| Expert | 79% | 88% | 34% |

- **Overall coverage is close to the stated 80%.**
- **It is not uniform across move types.** Moves on a freshly proven square
  are covered 88–90% of the time. Moves where the cursor detoured are
  covered only 34–58% of the time, and cross-board jumps 69–79%. A detour is
  known only once the move is made, so a range shown before the move cannot
  use it.

## How much history an in-app fit needs

The app fits the model in a worker on the player's own games, so it cannot
hold every position: Expert alone has 3.9 million candidate rows. This
section refits on only the most recent N positions before the held-out games
(whole games) and scores the same held-out positions
(`training_size.py`; snapshot `training-size-2026-12-10.json`).

| Recent positions | Beginner | Intermediate | Expert |
| --- | ---: | ---: | ---: |
| 5,000 | 51.7% | 52.6% | 53.7% |
| 20,000 | 51.9% | 53.6% | 53.8% |
| All | 51.9% | 53.1% | 54.4% |

Held-out top-1. Beginner has 14,962 training positions, so 20,000 is all of
them.

- **20,000 recent positions per board size lose at most 0.7 points.** That
  is on Expert, against all 185,000 positions (log loss 1.261 against
  1.229). On Intermediate, the recent window does better than all history.
- At 20,000 positions the Expert fit uses about 400,000 candidate rows,
  which a worker can hold and fit in seconds.
- **The app needs at least 1,000 positions**, the smallest window measured:
  there top-1 is at most 1.1 points below all history (Expert 53.3% against
  54.4%). Fewer is untested.

The app's port (`next-move.js`) reproduces this harness: on every
candidate of every game its features equal `evaluate.py`'s bit for bit;
fit on the same 20,000-position windows, its loss matches scipy's to within
1e-6 (lower on Beginner), its held-out top-1 to within 0.01
points, and its outside shares to within 0.03 points (`next_move_check.py`).
Since then the harness reads `next-move.js`'s features
(`build-features.js`) instead of building its own; every result above is
unchanged.

## What a readout should do

- **Show the leaving-the-candidates share next to the candidates.** For
  example: "62% c12 r4, 18% c13 r4, 5% outside the candidate moves". This
  is the change that makes the stated probabilities honest.
- **Do not apply a temperature.** It worsens calibration here.
- **Present the think-time range as typical, not guaranteed.** It holds 80%
  of the time overall, but detour and jump moves fall outside it far more
  often.

`explain.py`, the reference per-move readout, follows the first two points.
It loads the logit weights and the leaving-the-candidates model that
`calibration.py` saves, and prints the outside share below the candidates.
On one recorded held-out game per board, it checks every position's
outside share and top probability against the saved values.

The creator chose the app readout: a section of the replay Mentation panel
with weights fit in the mind-map worker on each player's own games
(`docs/product/replay.md`).
