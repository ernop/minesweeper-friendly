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
contrasts; Expert, with the most guesses, has an interval that includes 0.

## Levels around a guess (exploratory)

Added after the primary result was read: the base model's held-out top-1
and mean candidates (proven moves offered) around reveal guesses, pooled:

| Move | Top-1 | Candidates |
| --- | --- | --- |
| Right before the guess | 87.0% | 8.3 |
| Right after the guess | 71.1% | 9.0 |
| All moves | 56.2% | 22.1 |

The model predicts the move right after a reveal guess more often than the
average move, and the move right before one more often still, with about
as many candidates as after it; each size shows the same order. These are
descriptive levels on different rows (763 before, 949 after), with no
intervals, no pairing, and no counting-reveal controls, so they do not
explain the guess studies' matched before-to-after contrast. Testing that
would need the same levels on the matched guesses and controls.

## What this does and does not show

- Told that the previous move was a guess, the next-move model changes
  held-out top-1 by `+0.74 [0.00, 1.47]` points after guesses and
  `+0.01 [-0.01, 0.03]` overall: no gain is established, and no model
  change is proposed.
- Unmatched, the model predicts the move after a reveal guess more often
  than the average move (71% against 56%). Whether the guess studies'
  contrast comes from the move before the guess is not tested here.
- Other interactions or features might still capture a difference; this
  tests one form, fixed in advance.

## Follow-up

Done in [guess-levels-2026-12-13.md](guess-levels-2026-12-13.md): on the
matched guesses and counting reveals, the move before a reveal guess is
predicted `22.9` points more often and the move after `7.3` points more
often, so the guess studies' top-1 fall comes from the move before.
