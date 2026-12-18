# Board generators and top score keys

Product spec section; index: [PRODUCT.md](../../PRODUCT.md). Implementation notes: [docs/implementation/board-generators.md](../implementation/board-generators.md).

## Generator selection and scope

The board generator (`generators.js`) is the mine-placement algorithm — a third uniqueifier beside board dimensions and play mode.

- **Available across all board sizes:** `Beginner`, `Intermediate`, `Expert`, and `Custom` all play with the active generator in every generator-applicable mode (`Normal`, `3BV countdown`, `Angelic`, `Mine-marking`, `Endgame drill`, `Coach:*`, and `Board lab`). Only fixed-identity Trial modes omit it and always deal `uniform` boards.
- **Top-level menu & in-play controls:** the `Generator` dropdown sits directly in `#difficulty-tabs` beside the play-mode menu (grouped into `Default`, `Patterns & noise`, and `Weird normal seeds`) and bolds when non-default. Selecting a non-default generator during play displays `#generator-play-controls` in `#mode-options` with a compact summary of its active parameters, a `tune` button that opens/closes the parameter sliders directly above the board without losing play state, and `preview solved` to inspect solved example boards in `Board lab` (`play boards like this` inside `Board lab` returns straight to the playable mode).
- **One bad stored value costs only itself:** a stored parameter no board can be placed with (such as a fractional letter count, which older pages accepted) is left out, so that generator uses the parameter's default while every other stored override stays in use; the error bar names it on each page load until a generator parameter is next changed, which saves the overrides without it. Game records keep the generator their board was placed with, a fractional letter count included, since such counts did place boards.
- **Infeasible combinations fail visibly:** when a generator's constraints cannot fit the chosen dimensions or mine count (for example, `Weird: an 8` on an `8x1` board), the board does not deal or silently fall back to `uniform`; an inline alert names the block and provides one-click recovery buttons (`use Default` and `switch to Beginner`).

## Generators

- **`uniform` (`Default`):** Fisher–Yates uniform placement (every valid first-click-safe layout equally likely).
- **Patterns & noise:**
  - **`pink-noise`:** fractal octave-summed value-noise field ($1 / f^\alpha$), weighted sampling without replacement ($\exp(\text{contrast} \times z)$). Parameters: spectral exponent `alpha` (`0` white, `1` pink, `2` red/brown), feature size `scale`, `contrast`, and anisotropy `stretch` ($\log_2(x/y)$). Produces dense mine clumps and open plains.
  - **`blue-noise`:** Mitchell's best-candidate sampling auditioning `spread` candidates per mine and taking the farthest from placed mines (`1` = uniform; higher = evenly spaced with few adjacent pairs).
  - **`green-noise`:** single mid-frequency band-pass octave producing characteristic-sized clumps with even inter-clump spacing. Parameters: clump spacing and `contrast`.
  - **`stippled`:** smooth red-noise density field sampled via best-candidate scored by `nearest-distance × local density`. Parameters: density feature size, density range (`0` = pure blue noise), and evenness.
  - **`letterforms`:** places mines along seeded random uppercase `5 × 7` pixel letters across horizontal slots. Parameters: `letters` (`1–6`) and stroke `contrast`.
- **Weird normal seeds:** exact conditional-uniform draws from standard first-click-safe layouts that happen to exhibit rare extreme shapes or imbalances:
  - **`weird-8` (`Weird: an 8`):** conditioned on having at least one `8`.
  - **`weird-7` (`Weird: a 7`):** conditioned on having at least one `7`.
  - **`weird-multi-7` (`Weird: 2+ 7s`):** conditioned on having at least two `7`s.
  - **`weird-one-side` (`Weird: one side`):** conditioned on one side (`left`, `right`, `top`, or `bottom`) holding an unusually high share of mines (`imbalance` parameter, `2–6` SDs, default `3.5`).
  - **`weird-one-corner` (`Weird: one corner`):** conditioned on one corner quadrant holding an unusually high share of mines (`imbalance` parameter).
  - **`weird-sparse-corner` (`Weird: sparse corner`):** conditioned on one corner quadrant holding unusually few mines (`imbalance` parameter).
  - **`weird-center` (`Weird: center-heavy`):** conditioned on the center half-area ellipse holding an unusually high share of mines (`imbalance` parameter).
  - **`weird-edges` (`Weird: edge-heavy`):** conditioned on the outer half-area ring holding an unusually high share of mines (`imbalance` parameter).
- **Removed generator (`patriotic`):** retired on `2026-08-30`; stored settings naming it fall back to `uniform` through normal schema validation, and old `+patriotic(...)` keys remain unreachable.

## Top score keys

A **top score key** uniquely identifies everything determining how a board is generated and played — dimensions, play mode, and non-default generator with exact schema-ordered parameter values:

- Default generator: `WxH/M@playMode` (e.g., `30x16/99@standard`; pre-`2026-08-21` keys omitting `@` mean Standard).
- Non-default generator: `WxH/M@playMode+generator(param=value,...)` (e.g., `9x9/10@standard+pink-noise(alpha=1,scale=8,contrast=2)`).

Every distinct top score key maintains its own isolated history and rankings. Records freeze `boardVersion` (algorithm version string) and non-default `generator` parameters at deal time so mid-game preference changes never contradict what was dealt.
