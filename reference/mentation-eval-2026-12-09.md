# Next-Move and Timing Prediction: Held-Out Baseline (2026-12-09)

First reproducible held-out measurement of how well the player's next move
(cell + action) and its press-to-press time can be predicted from the board
state, and which interpretable features carry the prediction. Harness,
commands, and data rules: [analysis/mentation_eval/NOTES.md](../analysis/mentation_eval/NOTES.md).
Concepts (deducible-since age, press-to-press timing, regimes) follow
[mentation-model-2026-11-26.md](mentation-model-2026-11-26.md).

## Data and split

- Every traced Standard game in the player's hosted-origin IndexedDB on
  2026-12-09 (6,770 games, all replayed exactly; 2026-09-26 to 2026-12-09):
  - Beginner: 1,129 games.
  - Intermediate: 2,130 games.
  - Expert: 3,511 games (306 wins).
- One prediction row per effective move after the first reveal: 357,370 rows.
- Per board size, the latest 20% of games by end time are held out
  (Expert test games from 2026-11-27; Intermediate from 2026-11-24; Beginner
  from 2026-10-22). Models fit only on earlier games.
- The candidate set is every move the visible clues prove: reveal a proven
  safe cell, flag a proven mine, or chord a ready number. 94% of Expert and
  Intermediate moves (92% Beginner) are in it. The rest are guesses, unflags,
  and wrong flags, and they count as misses for every model.

## Next move (held-out)

| Board | Model | Top-1 | Top-3 |
| --- | --- | ---: | ---: |
| Expert | nearest | 29.5% | 66.2% |
| Expert | logit | **50.4%** | **82.2%** |
| Intermediate | nearest | 28.3% | 66.6% |
| Intermediate | logit | **49.0%** | **82.3%** |
| Beginner | nearest | 26.6% | 64.3% |
| Beginner | logit | **48.5%** | **79.5%** |

- `nearest` picks the proven move closest to the previous one.
- `logit` is a conditional logit over distance, deducible-since age, action
  transition, and proof-level features.
- The logit model's top-1 action type (reveal / flag / chord) matches the
  actual action 73–75% of the time.

### Where the Expert prediction succeeds and fails (logit)

| Regime | Moves | Top-1 | Top-3 |
| --- | ---: | ---: | ---: |
| Fresh (age 0, local) | 11,329 | 64% | 95% |
| Queued (age 1–3, local) | 11,506 | 59% | 94% |
| Deferred (age 4+, local) | 9,047 | 55% | 92% |
| Post-no-op | 6,214 | 45% | 78% |
| Jump (3+ cells away) | 4,340 | 20% | 50% |
| Detour (cursor dwelled elsewhere) | 1,146 | 17% | 40% |

By action:
- Chords: 63% top-1, 95% top-3.
- Flags: 54% top-1, 87% top-3.
- Reveals: 24% top-1, 55% top-3.

Within a local chunk, the next move is mostly determined. The open problem
is **area choice after a frontier runs dry** (jumps) and moves after a
detour; this matches the earlier study's diagnosis that cross-board
selection is where the player differs most from pros. Reveals are hard to
predict because a chord-ready number usually offers the same cell: the
fitted weight for "reveal also reachable by a ready chord" is `-0.97`, so the
player opens such a cell by chording rather than clicking it.

### Why: largest Expert logit weights

Positive weights make a candidate more likely; candidates are compared only
against each other in the same position.

- `log(1 + euclidean distance)`: `-3.42`. Proximity dominates.
- Chord at distance 1 `+1.01`, at distance 2 `+0.89`; flag at distance 2
  `+1.01`, at distance 1 `+0.80`; chord at distance 0 (the cell just acted
  on) `-1.30`.
- Reveal deducible for 0 moves `-1.20`; flag deducible for 0 moves `-0.93`.
  A cell that became provable only from the previous move is passed over in
  favor of one already waiting nearby (queued follow-through), while a chord
  that became ready one move earlier gets `+0.72` (the flag-then-chord unit).
- Transitions: chord -> flag `+0.61`, reveal -> reveal `+0.51`, reveal -> flag
  `-0.74`, flag -> reveal `-0.71`, chord -> reveal `-0.57`.
- A chord that opens more cells is preferred: `+0.48` per log cell.

## Press-to-press time (held-out)

Error measures:
- MAE: mean absolute error.
- MedAE: median absolute error.
- `med |log2|`: median absolute log2 ratio of predicted to actual time;
  `0.3` is about a 23% miss.

| Board | Model | MAE | MedAE | med \|log2\| |
| --- | --- | ---: | ---: | ---: |
| Expert | median | 214 ms | 90 ms | 0.51 |
| Expert | prefix | 174 ms | 88 ms | 0.42 |
| Expert | given_move | **144 ms** | **64 ms** | **0.31** |
| Intermediate | median | 167 ms | 90 ms | 0.49 |
| Intermediate | prefix | 132 ms | 80 ms | 0.39 |
| Intermediate | given_move | **110 ms** | **60 ms** | **0.29** |
| Beginner | median | 165 ms | 99 ms | 0.53 |
| Beginner | prefix | 125 ms | 79 ms | 0.38 |
| Beginner | given_move | **103 ms** | **60 ms** | **0.29** |

What the models use:
- `prefix` uses only what is known before the move: the previous action, the
  cells it opened, the previous gap, the number of proven moves, a preceding
  no-op, and the endgame.
- `given_move` adds the actual move's transition, distance, age, and
  technique tier.

Expert `given_move` by regime:

| Regime | Actual median | Predicted median | MedAE |
| --- | ---: | ---: | ---: |
| Fresh | 221 ms | 225 ms | 35 ms |
| Queued | 241 ms | 265 ms | 54 ms |
| Deferred | 282 ms | 319 ms | 65 ms |
| Jump | 453 ms | 483 ms | 130 ms |
| Post-no-op | 673 ms | 701 ms | 159 ms |
| Detour | 1,242 ms | 629 ms | 619 ms |

What drives the time and where it misses:
- Distance carries most of the explained time: log-time coefficients rise
  from `+0.18` at distance 2 to `+1.37` at 8+ cells, about 3.9x.
- A no-op click before the move adds `+0.67` (about 1.9x).
- The coupled tier adds `+0.45`.
- Detour moves are underpredicted by half. Their extra time is the detour
  itself, which no feature known before or at the move can see.

## Next steps (Autonomous Queue)

1. Improve the chooser on jumps and detours with frontier-level features:
   count of counting-easy candidates per frontier region, region size, and
   distance from the cursor rather than from the last move.
2. Give a per-move "why" readout: each candidate's feature contributions.
3. Add per-day and per-session residuals as the input to the
   playstyle-variation item.
