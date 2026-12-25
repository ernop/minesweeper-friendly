# Hand slips and the landing cue on the drawn grid: no finding changes (2026-12-24)

Since 6e0eb8a, `mind-map.js` and `build-steps.js` map cursor samples to
squares through the grid as drawn (`BoardGrid.cellGrid`) and the layout of
each sample's own time. The hand-slip study
([hand-slips-2026-12-14.md](hand-slips-2026-12-14.md)) and the landing-cue
study ([landing-cue-2026-12-14.md](landing-cue-2026-12-14.md)) read where
clicks landed, so both are rerun here.

- **Same data, two codes:** the 2026-12-24 extract (7,655 traced Standard
  games), its rows built once by the code just before the change (102f9cd,
  in a worktree, scripts run from there) and once by the current code, from
  the same traces (`tracesSha256` fb036643... in both builds'
  `steps-games.json`). The difference between the two isolates the grid
  change.
- **Published:** the 2026-12-14 snapshots, on the 2026-12-11 extract (6,788
  games) with the code before the change; the difference from the old-code
  rerun shows what the extra games did.

Snapshots, in `analysis/mentation_eval/`: `hand-slips-2026-12-24.json` and
`landing-cue-2026-12-24.json` (drawn grid), `hand-slips-2026-12-24-before-grid.json`
and `landing-cue-2026-12-24-before-grid.json` (code before the change).

## Hand slips

Raw slip share of each error class (95% intervals), calibrated where the
study calibrates it, and how often the replay's "Likely MISCLICK" label is
right on that class (raw landing model).

| Class | Published | Before grid | Drawn grid |
| --- | ---: | ---: | ---: |
| Opened proven mine, raw | -0.020 | -0.067 | -0.066 |
| Guess beside safe, raw | 0.311 | 0.333 | 0.340 |
| Guess beside safe, calibrated | 0.139 | 0.164 | 0.185 |
| Flag on proven safe, raw | 0.402 | 0.403 | 0.404 |
| Flag beside mine, raw | 0.782 | 0.798 | 0.797 |

Shares and precision cover the *identified* clicks, those beside a
candidate whose landing can tell a slip from a decision (calibrated shares
the calibratable part of them). In both builds: opened proven mines 631 of
1,091 (178 cannot be told apart, 282 have no adjacent candidate), guesses
beside a safe square 1,366 of 1,383, flags on a proven-safe square 3,211 of
4,051, flags beside a proven mine 437 of 444.

- **The grid change moves every share by at most 0.021** (guess beside
  safe, calibrated: `0.164 [0.076, 0.240]` to `0.185 [0.099, 0.266]`). The
  classes keep their order and their conclusions: opened proven mines show
  no slip signature (drawn grid `-0.066 [-0.161, 0.039]`), flags beside a
  mine are mostly slips (`0.797 [0.740, 0.851]`).
- **The label on opened proven mines** fires on 158 of 1,091 (159 before
  the grid change; published 140 of 975): on 101 identified clicks and 57
  that cannot be judged. On the 101 its raw precision is `0.21 [-0.01,
  0.38]` (before the grid change `0.22 [-0.01, 0.38]` on 102); the
  published `0.27 [0.06, 0.43]` came from fewer games, and the interval now
  reaches zero. Elsewhere precision barely moves: guesses beside a safe
  square 0.805 raw and 0.525 calibrated, flags on a proven-safe square
  0.808 and 0.841, flags beside a proven mine 0.971 and 0.953.
- **Pressed on the safe neighbor, released on the guess:** 12.4% of
  guesses beside a safe square (12.5% before the grid change, published
  11.8%) against 3.15% of correct reveals beside candidates.

## Landing cue

Held-out top-1 change, in points, from adding the previous click's landing
toward each adjacent candidate to the next-move model, pooled over sizes
(54,365 moves beside a candidate on this extract, 48,416 published).

| Rows | Beside a candidate | All moves |
| --- | ---: | ---: |
| Published | +0.27 [+0.11, +0.44] | +0.18 [+0.06, +0.30] |
| Before grid | +0.29 [+0.15, +0.42] | +0.23 [+0.13, +0.33] |
| Drawn grid | +0.32 [+0.18, +0.45] | +0.25 [+0.15, +0.35] |

- **The grid change adds 0.03 points** beside a candidate and 0.02 on all
  moves, within the intervals; the fitted weights per previous action
  change by at most 0.006. By size, beside a
  candidate: Beginner +0.51 `[-0.04, +1.07]`, Intermediate +0.46 `[+0.22,
  +0.72]`, Expert +0.24 `[+0.06, +0.40]`.

## Limits

- Both studies remain exploratory; the landing cue still needs its
  confirmation on games played after a freeze.
- The extract grew between the published runs and these; only the
  before-grid and drawn-grid columns compare like with like.
