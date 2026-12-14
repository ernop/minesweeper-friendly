# Guesses against reveals that leave as many new proven moves: the top-1 drop holds (2026-12-13)

[proven-moves-2026-12-13.md](proven-moves-2026-12-13.md) found that, from
the move before a survived reveal guess to the move after it, top-1
(agreement with the next-move model's first choice) falls `21.8` points
more than around a counting reveal (a move proven safe by a single number)
that opened as many squares and leaves as many proven moves next. The model
ranks candidates partly by how long they have been proven, and after a
guess many candidates may have just been proven by it. This study also
matches on how many are new. Script: `analysis/state_drift/new_candidates.py`
(method in [analysis/state_drift/NOTES.md](../analysis/state_drift/NOTES.md),
step 7); snapshot `analysis/state_drift/new-candidates-2026-12-13.json`
(aggregates only). The comparison and its primary test were committed
(`a25a92a`) before the script was run.

## Design

- **Moves, changes, and contrast:** the earlier studies': 297,412 scored
  moves over 64 play days; each move's change in a signal from the move
  before to the move after (offsets 1, 2, and 3-5); the mean change around
  events minus around controls within strata, weighted by each stratum's
  events; 95% intervals resampling play days. Top-1 is scored only at moves
  among the proven candidates, so its pairs are those where both moves
  were.
- **Events:** 2,572 survived reveal guesses. **Controls:** 23,547 counting
  reveals.
- **New proven moves next:** the next position's candidates first proven,
  or first ready to chord, at that position, so by the move before it (the
  timing model's new-candidate count).
- **Strata, all within board size:** squares opened with proven moves next
  (the earlier study's primary); new proven moves next; proven moves next
  with new; squares opened, proven moves next, and new (**primary**).
- **Primary test, fixed in advance:** the top-1 change at offset 1 against
  the primary control; the drop holds if its interval lies below 0. Move
  tempo and surprise are secondary.

## The positions differ

After a reveal guess, far more of the next position's candidates are new:

| After | No new | Median new | New share |
| --- | --- | --- | --- |
| Reveal guess | 21% | 3 | 47% |
| Counting reveal | 46% | 1 | 7% |

(New share: the mean over positions with any candidate.) Matching on the
exact counts of both proven and new moves next equalizes that share, but
only 1,150 of the 1,653 guesses with scored top-1 pairs find counting
reveals with the same counts.

## Result of the fixed test

**The drop holds:** at offset 1 against the primary control, top-1 falls
`15.6 [12.1, 21.2]` points more around a reveal guess (1,150 guesses
matched against 9,745 counting reveals).

The same at offset 1 against each control (the rows match different
guesses: 1,589, 1,652, 1,215, and 1,150 of the 1,653):

| Control | Top-1 | Tempo |
| --- | --- | --- |
| Opened, proven next | -21.8 | -2.1% |
| New next | -16.7 | +8.2% |
| Proven next and new | -14.6 | +2.5% |
| All three (primary) | -15.6 | +1.2% |

- The smaller estimate against the primary (`-15.6` against `-21.8`)
  mostly reflects its smaller matched sample, not the added match: see the
  next section.
- Surprise (secondary) rises `+0.54 [0.42, 0.71]` nats more against the
  primary control.
- Tempo intervals against the fully matched controls are wide
  (`+1.2% [-10.3, 18.6]`), so they say nothing about a slowdown. Against
  new proven moves alone, without the total, the slowdown reappears
  (`+8.2% [4.7, 11.8]`), as in the earlier study before proven moves next
  were matched.
- At wider offsets the top-1 change against the primary control stays
  negative (`-17.2 [-23.1, -2.6]` at offset 2; `-8.1 [-15.3, 1.0]` at 3-5,
  whose interval includes 0).

## Same guesses for both controls (exploratory)

Added after Codex audit 398, which noted that the primary and the control
without new proven moves matched different guesses. Both run on the 1,150
guesses the primary matched (each is also matched under the coarser
control), at offset 1:

- Against squares opened and proven moves next: top-1 falls `18.1
  [13.1, 22.9]` points more.
- Adding new proven moves next (the primary): `15.6 [12.0, 21.3]`.

So on the same guesses the added match moves the estimate by about 2
points, with no interval for that difference; the fall from `21.8` came
mostly from the change of sample. Move tempo (`-3.1%` against `+1.2%`,
both intervals wide and including 0) and surprise (`+0.54` nats both) do
not separate the two either.

## What this does and does not show

- The top-1 drop holds with new proven moves next matched, and on the same
  guesses that match changes it little.
- The model's inputs still differ between the matched positions: the ages
  of the older candidates, each candidate's distance from the last move,
  and the mix of reveals, flags, and chords. Matching on counts does not
  equalize those, so the drop can still come from how the model ranks
  positions after a guess rather than from a change in the player.
- The matched guesses (70% of those scored) may differ from the rest.
- 1 test was fixed in advance; the other 35 contrasts (other offsets,
  controls, move tempo, and surprise) and the exploratory section's 18 are
  descriptive.

## Follow-up

Open in [BACKLOG.md](../BACKLOG.md): instead of matching on more position
features, give the next-move model whether the previous move was a guess
and score held-out top-1 after guesses. If the model learns the change, it
is a predictable pattern in move choice after a guess, which also improves
mentation.
