# Guesses against matched reveals: the change after a reveal guess holds; matching on squares opened barely changes it (2026-12-13)

[internal-state-2026-12-13.md](internal-state-2026-12-13.md) section 6
found that from the move before a guess that did not end the game to the
move after it, move tempo slows `21% [19, 23]` and top-1 falls `13` points
more than around the game's other moves. Its
caveat: a guess usually opens new board, so the next move may start from a
changed position rather than a changed player. This study compares guesses
against counting reveals (moves proven safe by a single number) that opened
exactly as many squares. Script: `analysis/state_drift/matched_events.py`
(method in [analysis/state_drift/NOTES.md](../analysis/state_drift/NOTES.md),
step 5); snapshot `analysis/state_drift/matched-events-2026-12-13.json`
(aggregates only). The comparison and its primary test were committed
(`e94169e`) before the script was run.

## Design

- **Moves:** the internal-state study's own. Standard games with a play day
  (64 play days), losses without their final 5 moves; each move with 5 moves
  on both sides is scored: 297,412 moves.
- **Change at a move:** the mean of a signal after the move minus its mean
  before, at offsets 1 (the next move against the previous one), 2, and
  3-5. Signals are the study's cross-fitted per-move move tempo, next-move
  top-1, and surprise.
- **Survived guesses (events):** 5,667 moves that were not among the proven
  candidates and classify as guesses. **Counting reveals (controls):**
  23,547.
- **Contrast:** the mean change at guesses minus at controls within strata,
  weighted by each stratum's guesses, over strata holding both. 95%
  intervals resample play days.
- **Controls:** all other moves (by board size); counting reveals (by
  size); counting reveals by size and exact squares opened (**primary**);
  and also by third of the game.
- **Primary test, fixed in advance:** at offset 1 against the primary
  control, the slowdown holds if the move-tempo interval lies above 0, the
  top-1 drop if the top-1 interval lies below 0.

## Result of the fixed test

Both hold. Each figure is the change from the move before a guess to the
move after it, minus the same change around counting reveals that opened
as many squares (top-1 only over pairs where both moves are scored, being
among the proven candidates):

- **Move tempo:** `8.3% [4.8, 11.7]` slower (2,565 guesses matched).
- **Top-1:** `-19.2 [-21.3, -16.4]` points (1,651 matched guesses with a
  scored move on both sides).
- **Surprise (secondary):** `+0.61 [0.52, 0.70]` nats.

The same at offset 1 against each control:

| Control | Tempo | Top-1 |
| --- | --- | --- |
| All other moves | +17.5% | -12.5 |
| Counting reveals | +20.9% | -10.2 |
| Same squares opened | +8.3% | -19.2 |
| ... and game third | +8.4% | -19.3 |

Adding the game third changes nothing. Further on, the slowdown fades
(`2.7% [0.02, 5.8]` at offset 2, `-0.4% [-2.0, 1.4]` at 3-5), while the
top-1 drop (`-10.4`, `-9.3` points) and the higher surprise (`+0.34`,
`+0.27` nats) persist, each interval excluding 0.

## Guess kinds (exploratory)

The primary control matched only 2,565 of 5,662 guesses. Reading why led
to this split, chosen after the primary result was seen:

- **Over half the survived guesses are flags:** 3,095 flags placed on
  squares not proven to be mines (they open nothing, so no counting reveal
  matches them), against 2,572 reveals. Beginner 115 flags / 95 reveals;
  Intermediate 1,038 / 571; Expert 1,942 / 1,906.
- **Squares opened hardly vary:** 95% of reveal guesses (2,436) and 92% of
  counting reveals (21,749) opened exactly one square. Matching on squares
  opened therefore barely changes the comparison: reveal guesses against
  all counting reveals give `8.2% [4.5, 11.8]` slower and `-19.4
  [-21.6, -16.9]` top-1 points, the matched result within 0.2.
- **The move after a flag guess is slower still:** `29% [26, 32]` slower than at all other moves, `32% [28, 35]` slower
  than after flags that are not guesses, with no top-1 drop
  (`-1.4 [-4.8, 2.8]` points). Two moves on, it is faster (`-8.7%`) and
  top-1 is lower (`-14.4` points).

Within this script's comparison (moves pooled across games, strata
weighted by their guesses, counting reveals by board size as control), all
survived guesses give `20.9%`, reveal guesses alone `8.2%`, and the matched
control `8.3%`: dropping the flag guesses, not the matching, lowers the
estimate. The earlier report's `21%` used another estimator (each game's
contrast against its other moves, averaged over games; pooled here, that
control gives `17.5%`), so this split is not an exact breakdown of that
figure.

## What this does and does not show

- Matching on squares opened barely changes the slower, less predictable
  move after a reveal guess: a guess and a counting reveal that each open
  one square are followed by different moves.
- The positions may still differ in another way. A guess opens a square
  no number proved, and the one number it shows may leave that area
  unresolved, so the next position may offer fewer proven moves than after
  a counting reveal (not measured here). Top-1 is scored only at moves among the proven
  candidates, so the scored next moves differ as well. The contrast
  therefore still cannot be read as a change in the player.
- What a flag guess is to the player (marking a likely mine, a quick mark
  to come back to, or a slip) is not known from the trace; its 30%
  slowdown is not interpreted here.
- 2 tests were fixed in advance; the design's 34 other contrasts (other
  offsets, controls, and surprise) and the exploratory split's 27 are
  descriptive.

## Follow-up

Done in [proven-moves-2026-12-13.md](proven-moves-2026-12-13.md): with
proven moves next also matched, no slowdown is established and the top-1
drop holds.
