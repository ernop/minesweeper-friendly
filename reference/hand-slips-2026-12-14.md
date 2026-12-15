# Hand slips vs decisions: about 3 in 10 error clicks are slips, opened mines show none, and the replay's misclick label is right 62% to 96% of the time where slips exist (exploratory, 2026-12-14)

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
after seeing its placebo and after a method audit (Codex 551: the first
version weighted clicks by geometry instead of counting them, and assumed
one slip rate across geometries for the label's accuracy), and no click has
a ground-truth label of what the player meant. The intervals are 95%
intervals from 1,000 resamples of games; a drawn game brings its error,
placebo, and correct clicks together.

## Error clicks

| Class | Clicks | No candidate | Unidentified |
| --- | --- | --- | --- |
| Opened a proven mine | 975 | 248 | 151 |
| Guess beside a safe square or ready chord | 1,227 | 0 | 14 |
| Flagged a proven-safe square | 3,548 | 421 | 320 |
| Flagged an unproven square beside a proven mine | 397 | 0 | 6 |

A reveal is placed where its left button was released, a flag where its
right button was pressed (the events that decide the square). The
candidates a slip could have aimed at are the adjacent moves of the same
button that the proofs allow: proven-safe squares and ready chords for a
reveal, unflagged proven mines for a flag. A click with no adjacent
candidate cannot be a slip from one and counts as a decision. A click with
candidates on opposite sides has almost no landing spot that tells the two
apart (below 10% of correct clicks land there); those are *unidentified*
and left out of the shares.

## Method

- **Far region.** A slip from neighbor C lands in the half of the square
  facing C (the corner quarter for a diagonal C): reaching the far half
  takes an aim error over one square, about five times the player's spread
  on correct clicks (standard deviation 0.19 to 0.20 squares). A click
  that lands more than half a square from every candidate is taken as a
  decision.
- **Raw share.** For each click, the chance r that a decision lands in its
  far region is the share of correct clicks of the same button, approached
  from the same side and distance, that land there (60,548 reveals and
  132,115 flags; the smallest approach group holds 273). Each far landing
  stands for 1/r decisions of its own kind of position, so the estimate is
  the share of clicks, whatever the slip rate of each kind of position.
  Slips that reach the far half count as decisions.
- **Placebo and calibration.** Correct clicks beside other candidates of
  their button, scored the same way, should give zero. They do not: they
  lean toward the square the player plays next.

  | Correct clicks | Next move on the neighbor | Next move elsewhere |
  | --- | --- | --- |
  | Reveals (41,180) | 0.21 [0.19, 0.23] | 0.07 [0.05, 0.08] |
  | Flags (47,648) | 0.12 [0.11, 0.14] | -0.04 [-0.05, -0.03] |

  The calibrated share assumes decisions lean the same way and scales each
  click's r by its placebo group (same button, same kind of next move; a
  click that ended the game takes the button's whole placebo). A slip from
  one candidate onto another is a correct click, so the placebo may hold
  slips.
- **Drags off a neighbor.** A reveal pressed on an adjacent candidate and
  released on the error square: the pointer left the candidate while the
  button was down. This needs no landing model; correct reveals beside
  candidates do it 2.87% of the time.

## Results

Shares of slips among the identified clicks with a candidate:

| Class | Raw share | Calibrated share |
| --- | --- | --- |
| Opened a proven mine | -0.02 [-0.12, 0.08] | -0.16 [-0.28, -0.05] |
| Guess beside a safe square | 0.30 [0.24, 0.35] | 0.20 [0.14, 0.27] |
| Flag on a proven-safe square | 0.39 [0.35, 0.43] | 0.40 [0.37, 0.44] |
| Flag beside a proven mine | 0.76 [0.70, 0.82] | 0.76 [0.69, 0.82] |
| All error clicks | 0.35 [0.32, 0.38] | 0.32 [0.29, 0.35] |

Counting the clicks with no candidate as the decisions they are, slips
are 0.31 [0.28, 0.33] (raw) and 0.28 [0.25, 0.31] (calibrated) of all
identified error clicks, and 0.34 to 0.35 of flags on a proven-safe
square.

1. **Opened proven mines show no slip signature.** The raw share is zero
   within its interval, and these reveals drag off a safe neighbor at the
   correct-click rate (2.97% against 2.87%, excess `+0.1 [-1.0, +1.2]`
   points). This does not show that none are slips: the interval allows
   up to about 8% of the identified ones. The calibrated share is below
   zero: these clicks land farther from the safe neighbors than correct
   reveals beside them do, so that placebo (clicks that lean toward a next
   move; the game ends on these) does not fit them, and the calibrated
   figure is not a share here.
2. **About a fifth to three tenths of guesses beside a safe square are
   slips.** 11.8% of them were pressed on the safe neighbor and released
   on the guess, against 2.87% of correct reveals: an excess of
   `+9.0 [+7.2, +10.8]` points that needs no landing model.
3. **About 4 in 10 flags on a proven-safe square beside an unflagged
   proven mine are slips, and the share rises with pointer speed:** 0.22 [0.15, 0.30]
   below 4.75 squares per second (over the 100 ms before the press), 0.39
   [0.33, 0.45] up to 8.02, 0.60 [0.54, 0.65] above (calibrated). Flags
   placed within 331 ms of the previous press run 0.51 [0.44, 0.56]. On
   Beginner it is 0.60 [0.46, 0.74], against 0.42 on Intermediate and
   0.37 on Expert. 43% of these wrong flags are taken off by the very next
   move.
4. **Most flags beside a proven mine are slips** (0.76), 0.82 at the
   fastest third of pointer speeds.
5. **"The next move plays the neighbor" is no sign of a slip on reveals:**
   it follows 51.8% of guesses beside a safe square and 49.3% of correct
   reveals beside candidates (`+2.5 [-0.9, +6.3]` points). After a flag on
   a proven-safe square the next move plays a neighbor mine less often
   than after a correct flag (34% against 60%), because it is so often
   taking the wrong flag off.
6. **No change across the record:** the first and last thirds of games
   give overlapping intervals in every class (flags on a proven-safe
   square 0.39 and 0.42).
7. **Correct clicks carry the next move.** A correct click beside a
   candidate lands toward it far more often when that candidate is played
   next (the placebo table above). The landing point of a click is a
   possible next-move cue; it is untested in the next-move model.

## How right the replay's misclick label is

The replay's mentation panel labels an error "Likely MISCLICK (spatial aim
slip)" when the click lands at least 0.22 of a square from the center, on
either axis, toward an adjacent candidate, and, for an unproven square,
when some proven-safe square is left to reveal (`game/replay-model.js`,
Hypothesis A and `isErrorLike`; its landing point is the pointer at the
decision, which this study's landing point matches). The decisions among
its firings are estimated per click the same way as the shares: each far
landing stands for 1/r decisions of its kind of position, each firing the
label at the rate correct clicks there would.

| Class | Fires | Right (raw / calibrated) | Slips caught (raw / calibrated) |
| --- | --- | --- | --- |
| Opened a proven mine | 140 | not estimable | — |
| Guess beside a safe square | 348 | 0.78 / 0.62 | 0.74 / 0.87 |
| Flag on a proven-safe square | 1,101 | 0.80 / 0.78 | 0.68 / 0.64 |
| Flag beside a proven mine | 202 | 0.96 / 0.95 | 0.64 / 0.64 |

Intervals: guesses beside a safe square 0.74 to 0.81 raw and 0.56 to 0.68
calibrated (caught: 0.64 to 0.85, 0.71 to 1.15); flags on a proven-safe
square 0.78 to 0.82 and 0.75 to 0.81 (caught: 0.63 to 0.74, 0.59 to
0.69); flags beside a proven mine 0.95 to 0.98 and 0.93 to 0.97 (caught:
0.58 to 0.71 both). The counts above are over identified clicks plus the
firings on unidentified ones (5, 167, and 3; 47 on opened mines), which
are not judged. The share caught divides by the estimated number of
slips; values above 1 come from resamples where it is low.

On opened proven mines, accuracy is defined only where slips are present,
and none are detected, so this study cannot say how often the 140 labels
there are right. Telling that needs labels of what the player meant, such
as the replay panel's own Accurate / Partly right / Wrong ratings.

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
