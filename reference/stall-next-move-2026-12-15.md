# Next-move prediction during a stall (2026-12-15)

[stall-motion-2026-12-15.md](stall-motion-2026-12-15.md) found two things
about stalls with an easy move on offer. A counting move played after a
stall goes to left-behind work far more often. And the cursor keeps
moving through stalls.

The next-move model predicts each move as of the previous move; its cursor
features stop there. A live predictor that has seen no press for 2 s knows
two more things: that the move is stalled, and where the cursor has been
since. This study asks whether either improves the prediction of the move
played.

- **Scripts:**
  - `analysis/mentation_eval/build-stall-cursor.js` writes what is known at
    each prediction time.
  - `analysis/mentation_eval/stall_next_move.py` holds the fixed design
    (its docstring) and the tests.
  - Method: [analysis/mentation_eval/NOTES.md](../analysis/mentation_eval/NOTES.md).
- **Snapshot:** `analysis/mentation_eval/stall-next-move-2026-12-15.json`
  (aggregates and model weights only).
- **Order of work:**
  - The design and both primary tests were committed (`1abb943`) before
    anything was run on the moves it scores.
  - Pre-run audit 611 found three problems, fixed in `bb679c7`; re-audit
    612 asked for one more test, added in `b6b6ed4`.
  - The first launch stopped at the join check before any model was
    scored. Games recorded without a page state are skipped by the cursor
    builder but present in the next-move rows. Since `ff389cd` their
    moves are left out of the stalled-move models and the control; the
    base next-move fit, on all training rows, still includes them. The run
    was made once on that commit.
- **Exploratory:** the held-out games are `evaluate.py`'s, the latest fifth
  of each size's games in the 2026-12-11 extract, already scored by the
  earlier next-move studies.

## Data

- **Moves:** Intermediate and Expert Standard next-move rows that pass
  four conditions.
  - No button was pressed for more than 2 s after the previous move took
    effect.
  - The page was unfocused for under 1 s of those 2 s, and the cursor was
    off the board for under 1 s of them, each measured on its own.
  - The move played was one of at least two candidates.
- **Prediction time:** 2 s after the previous move; 3 s is secondary.
- **Held-out moves at 2 s:** 259 over 13 play days (30 Intermediate, 229
  Expert). The models were fit on 359 Intermediate and 714 Expert stalled
  training moves.
- **Left out at 2 s:**
  - 580 stalled moves whose played move was not one of at least two
    candidates (87 Intermediate, 493 Expert);
  - 6 unfocused for 1 s or more;
  - 7 with the cursor off the board for 1 s or more;
  - the moves of 11 games without a recorded page state (2 Intermediate,
    9 Expert; 611 moves), none of them held out.
- **Models:** conditional logits fit per size on that size's stalled
  training moves.
  - **M0:** the next-move model's score as of the previous move, with one
    weight refit.
  - **M1 (reweighting on stalled moves):** M0 plus four sets of
    candidate facts known at the previous move:
    - its deducible-since age band;
    - its distance band from the previous move;
    - whether it is a counting move;
    - whether it is a flag or a chord.
  - **M2 (the cursor during the stall):** M1 plus three cursor features
    per candidate:
    - cursor time over its 3x3 block before the last second;
    - cursor time over that block in the last second;
    - the cursor's distance band from it at the prediction time.

## Results of the fixed tests

Each interval is 97.5% (Bonferroni over two) from 2,000 play-day
resamples of the 259 held-out moves, both sizes pooled.

**Q1: reweighting on stalled moves improves the prediction. Not
established.**
- Held-out log-loss of the move played changes by
  `-0.696 [-0.971, +0.124]` nats per move, from 2.935 (M0) to 2.239
  (M1).

**Q2: the cursor during the stall improves it further. Established.**
- Held-out log-loss changes by `-0.423 [-0.693, -0.328]` nats per move,
  from 2.239 (M1) to 1.816 (M2).

## How the models compare (2 s, held out)

| Model | Log-loss | Top-1 |
| --- | --- | --- |
| Uniform guess | 3.483 | |
| M0 | 2.935 | 14.7% |
| M1 | 2.239 | 31.7% |
| M2 | 1.816 | 48.3% |

- **The next-move model alone does worse than a uniform guess on these
  moves.** With its weight left at 1, its log-loss is 3.584 nats per
  move. M0's single refit weight brings that to 2.935.
- **Top-1 changes** (95%):
  - M1 against M0: `+17.0 points [-3.3, +25.1]`;
  - M2 against M1: `+16.6 points [+7.6, +22.2]`.

**Control for Q1** (95%): the same M1 facts refit on an equal number of
each size's training moves without a stall (next press within 2 s), then
scored on the same held-out stalled moves.
- Against M0 it raises log-loss by `+1.021 [+0.676, +1.154]` nats per
  move.
- M1 beats it by `-1.717 [-2.088, -0.794]`.
- The control matches the number of moves, not their play days or the
  candidates on offer, so those differences may account for part of the
  gap.

**M2's weights** relative to each set's reference: the nearest band, age
0, a reveal, and the cursor over the square.

| Weight | Intermediate | Expert |
| --- | --- | --- |
| 8+ cells from previous move | +1.40 | +1.56 |
| 1 cell from previous move | -1.43 | -1.12 |
| Flag | -3.47 | -1.48 |
| Cursor 8+ cells away now | -3.52 | -3.38 |
| Cursor time, last second | +1.12 | +0.66 |

- These are weights in a conditional model on top of the next-move score,
  so they show adjustments, not the player's habits on their own.

## When the cursor helps (2 s, held out)

Grouped by the time from the prediction to the press (95%):

| Time to press | Moves | Top-1, M1 to M2 | Q2 |
| --- | --- | --- | --- |
| Under 0.5 s | 104 | 35.6% to 62.5% | `-0.660 [-0.817, -0.549]` |
| 0.5 to 1.5 s | 85 | 30.6% to 49.4% | `-0.500 [-0.770, -0.359]` |
| 1.5 s or more | 70 | 27.1% to 25.7% | `+0.023` |

- Moves with 1.5 s or more to go span only 5 play days, so they get no
  interval. On them M2 is no better than M1.
- The grouping cannot separate reading intent from seeing the aim,
  because an aimed movement can begin at any time.

## Other secondary results

- **Expert alone** (95%): Q1 `-0.667 [-0.953, +0.266]`, Q2
  `-0.426 [-0.683, -0.319]` over 229 moves and 11 days.
- **Intermediate alone:** 30 moves over 6 play days, too few for an
  interval. Q1 is -0.924 and Q2 -0.403.
- **At 3 s:** 100 held-out moves over 7 play days, too few for an
  interval.
  - Q1 is -1.006 and Q2 -0.435.
  - Top-1 is 7.0% (M0), 30.0% (M1), and 44.0% (M2).
  - On the 46 moves with 1.5 s or more to go, Q2 is -0.138.

## What this means

- **The next-move model is miscalibrated on stalled moves.** Unchanged,
  it scores worse than a uniform guess on them. With one refit weight
  (M0) it beats a uniform guess, but its top-1 is 14.7%. It is fit on all
  moves, most of which follow quickly and nearby.
- **A model refit on stalled moves does much better in this sample**
  (top-1 31.7%), but the fixed test did not establish it. Its interval
  reaches +0.124 over 13 held-out play days.
  - It also beat a refit on an equal number of moves without a stall.
    That control is not matched on play days or candidates, so it does
    not show the gain is particular to stalls.
  - M2's adjustments to the base score raise squares far from the
    previous move and lower flags. They are adjustments, not the
    player's overall preferences.
- **The cursor during the stall adds an established gain.** In this
  sample the gain falls on moves pressed soon after the prediction.
  - With under 1.5 s to go, top-1 rises to 49.4% to 62.5%.
  - With 1.5 s or more to go, M2 was not better than M1, on 70 moves
    over 5 play days with no interval.
  - Time to the press cannot separate reading intent from seeing the
    aim, so this does not show which the cursor gain reflects.
- **For a live next-move readout:** after 2 s without a press, switching
  to a model fit on stalled moves is the promising change.
  - Confirming it needs a frozen test on games played after the freeze,
    with enough play days for an interval.
  - It is exploratory, like everything here.
