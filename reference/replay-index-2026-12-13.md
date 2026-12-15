# A replay index from a session's first games: no gain over move tempo alone established (2026-12-13)

[internal-state-2026-12-13.md](internal-state-2026-12-13.md) found that the
move tempo of a session's first game tracks the rest of the session
(section 3) and that the five core replay signals share one main axis
(section 5). This study asks whether an index of all five signals from a
session's first games predicts the rest of the session's move tempo
better, on held-out play days, than the first games' move tempo alone.
Script: `analysis/state_drift/replay_index.py` (method in
[analysis/state_drift/NOTES.md](../analysis/state_drift/NOTES.md), step
9); snapshot `analysis/state_drift/replay-index-2026-12-13.json`
(aggregates only). The design and its primary test were committed
(`88adfb9`) before the script was run.

## Design

- **Signals:** move tempo (the timing model's log residual, without the
  previous gap), tempo spread, move surprise, detour share, and no-op share.
  Games count only if they carry all five.
- **Nested cross-fitting:** the outer folds are 5 contiguous blocks of play
  days. For outer fold k, games on fold k get their signals from next-move
  and timing models fitted on the other 4 folds. Games on another fold j get
  theirs from models fitted on the 3 folds outside j and k. No signal used
  for fold k comes from a model that saw it. No session spans a play day.
- **Per session:** the features are the means of the first n games'
  signals, each centered per board size by the training games' mean. The
  target is the mean centered move tempo of the rest, at least 3 games.
- **Models:** least squares with an intercept, fitted on the training
  sessions: tempo-only (first games' move tempo) and the index (all five
  signals). Both predict the held-out sessions.
- **Score:** the held-out sum of squared errors over all 5 outer folds. The
  change is index minus tempo-only, as a percentage of tempo-only. The 95%
  intervals come from 2,000 play-day resamples of the held-out sessions,
  without refitting the weights.
- **Primary test, fixed in advance:** with the first game (n = 1), the index
  predicts better if the interval lies entirely below 0. n = 2, 3, and 5 are
  secondary.

## Result of the fixed test

With the first game (134 sessions over 57 play days), the index changes the
held-out squared error by `-8.8% [-25.1, +12.9]` against tempo-only. The
interval includes 0, so **no gain from the index is established**.

## All prefixes

Change in held-out squared error, index against tempo-only:

| First games | Sessions | Change | 95% interval |
| --- | --- | --- | --- |
| 1 (primary) | 134 | -8.8% | -25.1 to +12.9 |
| 2 | 118 | +11.0% | -0.7 to +29.9 |
| 3 | 105 | +9.6% | +2.1 to +20.1 |
| 5 | 86 | +10.5% | -1.2 to +25.6 |

- With 3 first games the index has higher held-out error than tempo-only,
  with an interval above 0; this is a secondary comparison. With 2 or 5 its
  estimate is also higher, with intervals that just include 0.
- **Tempo-only against the training mean:** `-26.3% [-37.6, -9.9]` with 1
  first game, `-15.1% [-30.6, +0.4]` with 2, `-27.9% [-42.7, -2.0]` with 3,
  and `-45.8% [-68.7, -11.4]` with 5. Under nested fitting, the first
  games' move tempo predicts the rest of the session better than the
  training mean with 1, 3, and 5 first games; with 2 the interval just
  includes 0.
- **Correlation of prediction and outcome** with 1 first game: tempo-only
  `0.51 [0.36, 0.63]`, index `0.58 [0.36, 0.72]`.
- **Weights with 1 first game:** the detour-share weight is negative in all
  5 outer folds (`-0.20` to `-0.36`), and the move-tempo weight is
  `0.18` to `0.24`. A detour adds time to the gap it sits in (section 5's
  mechanical overlap), so a negative detour weight would remove that part
  of the first game's tempo. This reading is not tested.

## What this means

- For a readout of session form from its first games, move tempo alone is
  the signal with held-out support here. The other four signals add no
  established accuracy with one first game; in the secondary three-game
  comparison the index had higher held-out error.
- One main axis across signals (section 5) does not by itself make a
  better predictor: fitted on 58 to 122 training sessions, the index's four
  extra weights gave no established held-out improvement at any prefix.
  Why (for example, noise in fitting the weights) is not tested.

## Limits

- Only one target, the rest of the session's move tempo; solve time and
  other outcomes are not tested.
- Unregularized least squares on 58 to 122 training sessions per fold; a
  shrunken or fixed-weight index (for example, section 5's first principal
  component) is not tested.
- The intervals resample held-out sessions with the weights fixed, so they
  leave out the variation from fitting the weights.
- 1 test was fixed in advance; the other prefixes, the comparisons with the
  training mean, and the correlations are descriptive.

Follow-up: [index-targets-2026-12-14.md](index-targets-2026-12-14.md)
tests a fixed-weight (first principal component) index and a ridge path
on the same sessions, for the rest of the session's five core signals
and loss share. The fixed-weight index gains no established accuracy
over each measure's own first-game value.
