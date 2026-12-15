# Hand slips vs decisions: about a third of error clicks are slips, opened mines show none, and the replay's misclick label is right from about a quarter to 97% of the time by class (exploratory, 2026-12-14)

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
after seeing its placebo and after three method audits (Codex 551: count
clicks rather than weight them by geometry, and estimate the label's
accuracy per click; Codex 552: calibrate per geometry, and give no
calibrated share where there is no next move; Codex 556: check the lean
per approach, and flag rather than cut estimates outside 0 to 1), and no
click has a ground-truth label of what the player meant. The intervals are
95%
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
right button was pressed (the events that decide the square), and
measured from the center of the move's own square (the recorded layout
puts about 1 click in 1,000 a fraction of a pixel past its edge). The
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
  click's r by its placebo cell: the same button, the same directions of
  candidates, and the same kind of next move. That needs a next move, so
  clicks that ended the game (every opened mine, 359 guesses) have no
  calibrated share, nor do clicks whose cell holds fewer than 100 placebo
  clicks (64 guesses, 471 and 27 flags). The raw share of the same clicks
  is given beside it. A slip from one candidate onto another is a correct
  click, so the placebo may hold slips.
- **Approach check.** Within a cell the lean is taken as the same for
  every approach. On the clicks whose cell split by approach still holds
  100 placebo clicks, taking the lean per approach moves the calibrated
  share by `-0.01 [-0.03, -0.00]` for flags on a proven-safe square (1,057
  clicks), `+0.00 [-0.02, +0.02]` for flags beside a proven mine (160),
  and `-0.09 [-0.40, +0.07]` for guesses beside a safe square (330, whose
  calibrated share is itself -0.16 there). For flags the lean per
  approach changes little on the clicks it can be checked on; for guesses
  the check is too uncertain to say.
- **Drags off a neighbor.** A reveal pressed on an adjacent candidate and
  released on the error square: the pointer left the candidate while the
  button was down. This needs no landing model; correct reveals beside
  candidates do it 2.87% of the time.
- Groups with fewer than 50 identified clicks get no share.

## Results

Shares of slips among the identified clicks with a candidate:

| Class | Raw, all clicks | Calibrated | Raw, same clicks |
| --- | --- | --- | --- |
| Opened a proven mine | -0.02 [-0.12, 0.08] | none | none |
| Guess beside a safe square | 0.31 [0.25, 0.36] | 0.14 [0.04, 0.23] | 0.29 [0.22, 0.35] |
| Flag on a proven-safe square | 0.40 [0.36, 0.44] | 0.47 [0.44, 0.51] | 0.46 [0.43, 0.50] |
| Flag beside a proven mine | 0.78 [0.72, 0.84] | 0.77 [0.70, 0.83] | 0.78 [0.72, 0.84] |
| All error clicks | 0.36 [0.33, 0.39] | 0.43 [0.40, 0.46] | 0.46 [0.43, 0.48] |

The calibrated and same-clicks columns cover only the clicks that can be
calibrated: 790 guesses, 2,336 and 364 flags (3,490 of the 4,987
identified clicks). The other identified clicks ended the game (935: 576
opened mines and 359 guesses) or sit in thin cells (562), and those
figures say nothing about them.

Counting the clicks with no candidate as the decisions they are, slips
are 0.32 [0.29, 0.34] of all identified error clicks (raw). Among the
3,911 error clicks that can be calibrated (a next move, and beside a
candidate a placebo cell of at least 100 clicks), slips are 0.38 [0.35,
0.41] (0.41 raw). Flags on a proven-safe square: 0.35 (raw, all) and 0.40
(calibrated).

1. **Opened proven mines show no slip signature.** The raw share is zero
   within its interval, and these reveals drag off a safe neighbor at the
   correct-click rate (2.97% against 2.87%, excess `+0.1 [-1.0, +1.2]`
   points). This does not show that none are slips: the interval allows
   up to about 8% of the identified ones. Every one ended the game, so
   none can be calibrated.
2. **Some guesses beside a safe square are slips; how many depends on the
   lean:** 0.29 raw and 0.14 calibrated on the same clicks. 11.8% of them
   were pressed on the safe neighbor and released on the guess, against
   2.87% of correct reveals: an excess of `+9.0 [+7.2, +10.8]` points that
   needs no landing model.
3. **Nearly half of the flags on a proven-safe square beside an unflagged
   proven mine are slips (0.47), and the share rises with pointer
   speed:** 0.32 [0.25, 0.39] below 4.75 squares per second (over the 100
   ms before the press), 0.44 [0.37, 0.50] up to 8.02, 0.59 [0.53, 0.65]
   above (calibrated, each third against the placebo of the same speeds;
   667, 695, and 761 calibratable clicks, about three quarters of each
   third). Flags placed within 331 ms of the previous press run 0.55
   [0.49, 0.61]. Intermediate 0.48 [0.42, 0.55], Expert 0.43 [0.39,
   0.48]; Beginner has too few calibrated clicks (17 of 165; raw 0.61
   [0.47, 0.75]). 43% of these wrong flags are taken off by the very next
   move.
4. **Most flags beside a proven mine are slips** (0.77), 0.84 at the
   fastest third of pointer speeds.
5. **"The next move plays the neighbor" is no sign of a slip on reveals:**
   it follows 51.8% of guesses beside a safe square and 49.3% of correct
   reveals beside candidates (`+2.5 [-0.9, +6.3]` points). After a flag on
   a proven-safe square the next move plays a neighbor mine less often
   than after a correct flag (34% against 60%), because it is so often
   taking the wrong flag off.
6. **No change detected across the record:** the change from the first to
   the last third of games has an interval that includes 0 in every class,
   and the intervals are wide (flags on a proven-safe square `+0.02
   [-0.08, +0.11]` calibrated; guesses beside a safe square `+0.22 [-0.03,
   +0.48]`).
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
decision, which this study's landing point matches, measured from the same
square). The decisions among
its firings are estimated per click the same way as the shares: each far
landing stands for 1/r decisions of its kind of position, each firing the
label at the rate correct clicks there would.

| Class | Fires | Right: raw / calibrated | Slips caught |
| --- | --- | --- | --- |
| Opened a proven mine | 140 | 0.27 / none | — |
| Guess beside a safe square | 353 | 0.79 / 0.49 | 0.73 / 0.96\* |
| Flag on a proven-safe square | 1,113 | 0.81 / 0.84 | 0.68 / 0.63 |
| Flag beside a proven mine | 204 | 0.97 / 0.95 | 0.64 / 0.61 |

- **Intervals** (as estimated, not cut):
  - Opened mines: 0.06 to 0.43.
  - Guesses beside a safe square: right 0.75 to 0.82 raw and 0.36 to 0.59
    calibrated (0.77 raw on the calibrated clicks); caught 0.64 to 0.84
    raw. \*The calibrated share caught runs 0.66 to 2.26: past 1, so the
    estimate does not fit there (the calibrated slips are few in some
    resamples) and that figure is not usable.
  - Flags on a proven-safe square: right 0.78 to 0.82 and 0.82 to 0.86;
    caught 0.62 to 0.73 and 0.59 to 0.67.
  - Flags beside a proven mine: right 0.95 to 0.98 and 0.92 to 0.97;
    caught 0.58 to 0.70 and 0.55 to 0.68.
- **What the counts cover:** identified clicks plus the firings on
  unidentified ones (47 on opened mines, 5, 167, and 3), which are not
  judged. The calibrated columns cover only the clicks that can be
  calibrated.
- **Opened proven mines:** under the raw model, about a quarter of the 93
  judged labels are right. That figure rests only on decisions on a mine
  landing as correct reveals do, which no calibration checks here. Telling
  how often these labels are right needs labels of what the player meant,
  such as the replay panel's own Accurate / Partly right / Wrong ratings.

## Limits

- No click has a label of what the player meant. Both shares rest on
  assumptions about where decisions land: the raw share that they land as
  correct clicks of the same button and approach do; the calibrated share
  that they also lean toward the next move as correct clicks in the same
  cell do. Where the two differ (guesses beside a safe square: 0.29
  against 0.14, label right 0.77 against 0.49), the data do not say which
  holds.
- Slips that land in the far half count as decisions in both, and slips
  between two correct squares count as correct clicks in the placebo.
- A reveal of a mine can also be the wrong button (a left click meant as a
  flag); this study does not separate it from a misread.
- Landing offsets come from the frozen extractor (`build-steps.js` through
  `mind-map.js`), which places the grid an exact eighth of a cell inside
  the board's bevel. Browsers draw that bevel rounded down to whole device
  pixels, so in these games the grid lines sit up to 0.014 of a square off
  for 98% of clicks (0.035 at most). The app's replay label now uses the
  drawn grid (`board-grid.js`).

Follow-ups are in [BACKLOG.md](../BACKLOG.md) ("Hand slips in the replay's
mentation panel").
