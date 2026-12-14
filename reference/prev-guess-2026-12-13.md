# Telling the next-move model the previous move was a guess: no held-out gain established (2026-12-13)

The guess studies
([matched-events](matched-events-2026-12-13.md),
[proven-moves](proven-moves-2026-12-13.md),
[new-candidates](new-candidates-2026-12-13.md)) found that from the move
before a survived reveal guess to the move after it, top-1 (agreement with
the next-move model's first choice) falls about 16 points more than around
matched counting reveals, and could not tell the model's ranking from the
player. The model sees the previous move's kind (reveal, flag, chord,
unflag) but not whether it was a guess. This test gives it that fact and
asks whether it then predicts the move after a guess better on held-out
games. Script: `analysis/mentation_eval/prev_guess.py` (method in
[analysis/mentation_eval/NOTES.md](../analysis/mentation_eval/NOTES.md));
snapshot `analysis/mentation_eval/prev-guess-2026-12-13.json` (aggregates
only). The test was committed (`dcad85a`) before the script was run.

## Design

- **Rows:** every traced Standard move per board size; the latest 20% of
  games held out (`evaluate.split_games`, no training game ending after a
  held-out game started).
- **Fact:** the previous move in the game was a survived reveal guess.
  Training holds 381 / 1,025 / 2,599 scorable moves after one (Beginner /
  Intermediate / Expert).
- **Models:** the next-move logit (`evaluate.logit_features`), and the same
  plus that fact interacted with the distance and deducible-since features
  (a fact about the move itself cancels inside the softmax), as
  `state_terms.py` adds its terms.
- **Primary test, fixed in advance:** the change in held-out top-1 at moves
  right after a reveal guess, pooled over sizes; learned if the 95%
  interval (paired bootstrap over held-out games) lies entirely above 0.

## Result of the fixed test

**Not established.** At the 949 held-out moves right after a reveal guess
(570 games), top-1 rises from `71.1%` to `71.9%`: `+0.74 [0.00, 1.47]`
points, whose lower end is exactly 0 (about 7 more moves predicted).

Secondary:

| Moves | After a guess | All moves |
| --- | --- | --- |
| Beginner | +1.1 [0.0, 3.6] | +0.03 |
| Intermediate | +2.0 [0.4, 3.7] | +0.03 |
| Expert | +0.2 [-0.7, 1.0] | 0.00 |
| Pooled | +0.7 [0.0, 1.5] | +0.01 |

(Points of held-out top-1; held-out moves after a guess: 91 / 253 / 605.
Over all 67,666 held-out moves the pooled change is `+0.01 [-0.01, 0.03]`.)
Only Intermediate's interval lies above 0, one of three secondary
contrasts; Expert, with the most guesses, shows no change.

## Where the earlier drop comes from (exploratory)

Added after the primary result was read: the base model's held-out top-1
and mean candidates (proven moves offered) around reveal guesses, pooled:

| Move | Top-1 | Candidates |
| --- | --- | --- |
| Right before the guess | 87.0% | 8.3 |
| Right after the guess | 71.1% | 9.0 |
| All moves | 56.2% | 22.1 |

The move after a reveal guess is more predictable than the average move,
not less. The before-to-after fall the guess studies measured is a fall
from the move just before the guess, which the model predicts unusually
well (87%, with about as many candidates as after the guess); each size
shows the same order. These levels are descriptive (no intervals) and do
not match the positions.

## What this does and does not show

- Knowing the previous move was a guess does not measurably help the
  next-move model: at most about 1.5 points after guesses and nothing
  overall. No model change is proposed.
- The guess studies' top-1 contrast is better read as a very predictable
  move before the guess than as an unpredictable move after it. Why the
  move before a guess is so predictable is not tested here.
- Other interactions or features might still capture a difference; this
  tests one form, fixed in advance.
