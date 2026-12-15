# Hand slips vs decisions: a fifth to a quarter of error clicks are slips, none of the opened mines, and the replay's misclick label is right 56% to 92% of the time by class (exploratory, 2026-12-14)

When a click contradicts the proofs on the board, the player either chose
that square (a decision: a misread, a false belief, a guess) or aimed at the
neighbor the proofs allowed and landed one square off (a hand slip). The
two call for different help: a decision error is about reading the board, a
slip about pointing. This study estimates how many error clicks of each
kind are slips, from where in the square each click landed. Script:
`analysis/mentation_eval/hand_slips.py` (method in
[analysis/mentation_eval/NOTES.md](../analysis/mentation_eval/NOTES.md));
snapshot `analysis/mentation_eval/hand-slips-2026-12-14.json` (aggregates
only). Data: the 6,788 traced Standard games of the 2026-12-11 extraction,
all board sizes.

**Exploratory.** There is no held-out design: the estimator was revised
after seeing its placebo (approach strata, then the calibration below), and
no click has a ground-truth label of what the player meant. The intervals
are 95% intervals from 1,000 resamples of games.

## Error clicks

| Class | Clicks | Games |
| --- | --- | --- |
| Opened a proven mine | 975 | 975 |
| Revealed an unproven square beside a proven-safe square or ready chord | 1,227 | 1,039 |
| Flagged a proven-safe square | 3,548 | 2,087 |
| Flagged an unproven square beside a proven mine not yet flagged | 397 | 360 |

A reveal is placed where its left button was released, a flag where its
right button was pressed (the events that decide the square). The
candidates a slip could have aimed at are the adjacent moves of the same
button that the proofs allow: proven-safe squares and ready chords for a
reveal, unflagged proven mines for a flag.

## Method

- **Far region.** A slip from neighbor C lands in the half of the square
  facing C (the corner quarter for a diagonal C): reaching the far half
  takes an aim error over one square, about five times the player's spread
  on correct clicks (standard deviation 0.19 to 0.20 squares). A click
  that lands more than half a square from every candidate is taken as a
  decision.
- **Raw share.** The chance a decision lands in that far region is the
  share of correct clicks of the same button, approached from the same side
  and distance, that land there (60,548 reveals and 132,115 flags; the
  smallest approach group holds 273). Decisions then number the far
  landings divided by the summed chances, and the rest are slips. Slips
  that reach the far half count as decisions, so the share errs low.
- **Placebo and calibration.** Correct clicks beside other candidates of
  their button, scored the same way, should give zero. They do not: they
  lean toward the square the player plays next.

  | Correct clicks | Next move on the neighbor | Next move elsewhere |
  | --- | --- | --- |
  | Reveals (41,180) | 0.20 [0.18, 0.22] | 0.05 [0.03, 0.06] |
  | Flags (47,648) | 0.12 [0.11, 0.13] | -0.04 [-0.05, -0.03] |

  The calibrated share assumes decisions lean the same way and scales each
  click's chance by its placebo group (same button, same kind of next
  move; a click that ended the game takes the button's whole placebo). A
  slip from one candidate onto another is a correct click, so the
  placebo may hold slips, and the calibrated share errs low too.
- **Drags off a neighbor.** A reveal pressed on an adjacent candidate and
  released on the error square: the pointer left the candidate while the
  button was down. This needs no landing model; correct reveals beside
  candidates do it 2.87% of the time.

## Results

| Class | Raw share | Calibrated share |
| --- | --- | --- |
| Opened a proven mine | 0.01 [-0.04, 0.05] | -0.13 [-0.18, -0.07] |
| Guess beside a safe square | 0.27 [0.22, 0.32] | 0.17 [0.11, 0.23] |
| Flag on a proven-safe square | 0.28 [0.25, 0.31] | 0.28 [0.25, 0.31] |
| Flag beside a proven mine | 0.74 [0.66, 0.80] | 0.72 [0.64, 0.79] |
| All error clicks (6,147) | 0.26 [0.24, 0.28] | 0.22 [0.20, 0.25] |

1. **Opening a proven mine is a decision.** The raw share is zero within
   its interval, and these reveals drag off a safe neighbor at the
   correct-click rate (2.97% against 2.87%, excess `+0.1 [-1.0, +1.2]`
   points). The calibrated share is below zero: these clicks land farther
   from the safe neighbors than correct reveals beside them do, as clicks
   without the lean toward a next move would. The game ends on them, so
   that placebo does not fit them, and the calibrated figure is not a
   share here.
2. **About a sixth to a quarter of guesses beside a safe square are slips.**
   11.8% of them were pressed on the safe neighbor and released on the
   guess, against 2.87% of correct reveals: an excess of
   `+9.0 [+7.3, +10.8]` points, a floor that needs no landing model.
3. **About 28% of flags on a proven-safe square are slips, and the share
   rises with pointer speed:** 0.16 [0.11, 0.21] below 4.75 squares per
   second (over the 100 ms before the press), 0.28 [0.24, 0.32] up to
   8.02, 0.43 [0.38, 0.48] above. On Beginner it is 0.48 [0.36, 0.60],
   against 0.30 on Intermediate and 0.25 on Expert. 43% of these wrong
   flags are taken off by the very next move.
4. **Most flags beside a proven mine are slips** (0.72), more so at the
   fastest third of pointer speeds (0.81).
5. **"The next move plays the neighbor" is no sign of a slip on reveals:**
   it follows 51.8% of guesses beside a safe square and 49.3% of correct
   reveals beside candidates (`+2.5 [-0.7, +6.2]` points). After a flag on
   a proven-safe square the next move plays a neighbor mine less often
   than after a correct flag (34% against 60%), because it is so often
   taking the wrong flag off.
6. **No change across the record:** the first and last thirds of games
   give overlapping intervals in every class (flags on a proven-safe
   square 0.28 and 0.28).
7. **Correct clicks carry the next move.** A correct click beside a
   candidate lands toward it far more often when that candidate is played
   next (the placebo table above). The landing point of a click is a
   possible next-move cue; it is untested in the next-move model.

## How right the replay's misclick label is

The replay's mentation panel labels an error "Likely MISCLICK (spatial aim
slip)" when the click lands at least 0.22 of a square from the center, on
either axis, toward an adjacent candidate (`game/replay-model.js`,
Hypothesis A; its landing point is the pointer at the decision, which this
study's landing point matches). Decisions fire it at the rate correct
clicks with the same geometry would, scaled by the placebo like the far
region; the rest of its firings are slips.

| Class | Fires | Right (precision) | Slips caught |
| --- | --- | --- | --- |
| Opened a proven mine | 140 | few (no slips detected) | — |
| Guess beside a safe square | 348 | 0.56 [0.50, 0.61] | 0.94 [0.75, 1.29] |
| Flag on a proven-safe square | 1,101 | 0.67 [0.64, 0.69] | 0.74 [0.68, 0.80] |
| Flag beside a proven mine | 211 | 0.92 [0.89, 0.94] | 0.68 [0.61, 0.74] |

The share of slips caught divides by the estimated number of slips, which
is small and uncertain for guesses beside a safe square; values above 1
come from resamples where that share is low, and the interval cannot rule
out that the label catches nearly every such slip. On opened proven mines
the label fires 140 times in a class with no detectable slips.

## Limits

- No click has a label of what the player meant. Both shares rest on
  assumptions about where decisions land: the raw share that they land as
  correct clicks of the same button and approach do; the calibrated share
  that they also lean toward the next move as correct clicks do.
- Slips that land in the far half count as decisions in both, and slips
  between two correct squares count as correct clicks in the placebo.
- A reveal of a mine can also be the wrong button (a left click meant as a
  flag); this study does not separate it from a misread.

Follow-ups are in [BACKLOG.md](../BACKLOG.md) ("Hand slips in the replay's
mentation panel").
