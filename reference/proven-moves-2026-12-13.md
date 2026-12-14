# Guesses against reveals with as many proven moves next: the slowdown is not established; the top-1 drop holds (2026-12-13)

[matched-events-2026-12-13.md](matched-events-2026-12-13.md) found that,
from the move before a survived reveal guess to the move after it, move
tempo slows `8.3% [4.8, 11.7]` and top-1 falls `19.2` points more than
around a counting reveal (a move proven safe by a single number) that
opened as many squares. It left one difference between the
two positions open: the position after a guess may offer fewer proven
moves. This study also matches on that. Script:
`analysis/state_drift/proven_moves.py` (method in
[analysis/state_drift/NOTES.md](../analysis/state_drift/NOTES.md), step 6);
snapshot `analysis/state_drift/proven-moves-2026-12-13.json` (aggregates
only). The comparison and its primary test were committed (`d2d0415`)
before the script was run.

## Design

- **Moves, changes, and contrast:** the matched-events study's: 297,412
  scored moves over 64 play days; each move's change in a signal after
  against before, at offsets 1, 2, and 3-5; the mean change at events
  minus at controls within strata, weighted by each stratum's events; 95%
  intervals resampling play days.
- **Events:** 2,572 survived guesses that are reveals. **Controls:** 23,547
  counting reveals.
- **Proven moves next:** how many proven moves the position after the move
  offers (the next move's candidates: numbers ready to chord, squares
  proven safe, and squares proven to be mines, at any deduction level).
- **Strata:** board size and exact squares opened (the earlier study's
  primary); size and exact proven moves next; size, squares opened, and
  proven moves next (**primary**); and also the game third.
- **Primary test, fixed in advance:** at offset 1 against the primary
  control, the slowdown holds if the move-tempo interval lies above 0, the
  top-1 drop if the top-1 interval lies below 0.

## The positions differ

After a reveal guess the next position offers far fewer proven moves:

| After | None | Median | Middle half |
| --- | --- | --- | --- |
| Reveal guess | 8.3% | 8 | 3 to 20 |
| Counting reveal | 0.01% | 30 | 19 to 45 |

Matching therefore compares guesses with the counting reveals that left
few proven moves, a thin tail of them: the intervals widen accordingly.

## Result of the fixed test

At offset 1 against the primary control (2,481 of 2,568 guesses matched
for move tempo; 1,589 of 1,653 with a scored move on both sides for top-1).
Each figure is the change from the move before to the move after, around
reveal guesses minus around the matched counting reveals; top-1 is scored
only at moves among the proven candidates, so its pairs are those where
both moves were:

- **Move tempo:** `-2.1% [-7.3, 6.2]`. **The slowdown is not
  established:** the interval includes 0, and it cannot exclude a slowdown
  of up to about 6%.
- **Top-1:** `-21.8 [-27.6, -15.7]` points. **The drop holds.**
- **Surprise (secondary):** `+0.56 [0.44, 0.67]` nats.

The same at offset 1 against each control:

| Control | Tempo | Top-1 |
| --- | --- | --- |
| Same squares opened | +8.3% | -19.2 |
| Same proven moves next | -1.8% | -22.8 |
| Both (primary) | -2.1% | -21.8 |
| Both and game third | -3.0% | -24.4 |

Matching on proven moves next alone leaves no established slowdown
(`-1.8%`); adding squares opened gives a similar point estimate. At wider
offsets the top-1 change stays more negative (`-12.8 [-19.1, -6.4]` at
offset 2, `-5.4 [-10.9, -1.4]` at 3-5) and the surprise change more
positive (`+0.30`, `+0.22` nats), each interval excluding 0, while against
the primary control no move-tempo interval excludes 0 at any offset.

## What this does and does not show

- The slowdown around a reveal guess goes with the position it leaves:
  fewer proven moves next. Against counting reveals that leave as many, no
  slowdown is established.
- Agreement with the next-move model's first choice falls more from the
  move before a reveal guess to the move after it than around a counting
  reveal that leaves as many proven moves, among pairs where both moves are
  scored. This is a change, not a level after the guess. Top-1 measures
  agreement with the model, whose inputs also include how long each
  candidate has been proven and how far it lies from the last move. After a
  guess, many candidates may have been proven by the guess itself and lie
  beside it, which matching on their count does not equalize (not measured
  here). So the drop can come
  from how the model ranks such positions rather than from a change in the
  player; this study cannot tell them apart.
- 2 tests were fixed in advance; the other 34 contrasts (other offsets,
  controls, and surprise) are descriptive.

## Follow-up

Done in [new-candidates-2026-12-13.md](new-candidates-2026-12-13.md): with
new proven moves next also matched, the top-1 drop holds (`15.6` points;
`18.1` on the same guesses without that match).
