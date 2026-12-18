# Board generators — implementation notes

Spec: [docs/product/board-generators.md](../product/board-generators.md). Index: [AGENTS.md](../../AGENTS.md).

- Board generators ([Board generators and top score keys](../product/board-generators.md)):
  `generators.js` is the pure registry (`BoardGenerators` global /
  CommonJS module, loaded after solver.js — its uniform entry delegates
  to `Solver.randomPlacement`): per generator an id, menu label,
  menu `group` (`null`, `'Patterns & noise'`, or `'Weird normal seeds'`),
  `version` (the record's `boardVersion` string), a parameter schema
  ({key, label, min/max/step, default, describe}), optional
  `infeasible(width, height, mineCount, params)`, and `place(width,
  height, mineCount, safeIndex, rng, params)`; `safeIndex` is null in
  the Board lab (no first click). Fourteen generators:
  - Six pattern/noise generators (2026-08-25; a seventh, patriotic
    stars-and-stripes, was removed 2026-08-30): pink noise = fractal
    value-noise field (persistence 2^(−alpha/2) gives spectral slope
    alpha; `stretch` = log2 x:y anisotropy) + Efraimidis-Spirakis
    weighted sampling (`weightedSampleInto`); blue noise = Mitchell
    best-candidate (`bestCandidatePlace`, O(n)-per-mine nearest-distance
    relax, pluggable score); green noise = one band-pass octave, weighted;
    stippled = red-noise density field × best-candidate distance score;
    letterforms = seed-drawn letters from the built-in 5×7 `LETTERFORMS`
    font as exp-weights.
  - Eight weird normal-seed generators (2026-12-09), each sampling **exactly
    uniformly** over the conditioned subset of normal first-click-safe
    boards via log-space binomial combinatorics (`logChoose`, `logSumExp`)
    and exact Karp–Luby union estimation (switching to unbiased plain
    uniform rejection for `PLAIN_REJECTION_CAP` tries when expected witness
    count >= 0.5): `weird-8` (at least one `8`), `weird-7` (at least one `7`
    split across `safeIndex` hit/plain witnesses), `weird-multi-7` (at least
    two `7`s over the exact 312 compatible `OVERLAP_SEVEN_TEMPLATES` plus
    disjoint hit/plain pairs), and five hypergeometric-tail imbalance
    samplers sharing `WEIRD_IMBALANCE_PARAM` (`imbalance` in `[2, 6]`,
    default `3.5`): `weird-one-side` (`sideRegions`), `weird-one-corner` /
    `weird-sparse-corner` (`cornerRegions`), and `weird-center` /
    `weird-edges` (`radialSplitRegion` via half-area ellipse `2 / pi`).
  `BoardGenerators.infeasibleReason` checks board-level feasibility before
  deal; `BoardGenerators.place` throws if infeasible or if any of the generator's
  parameters has no finite value (it would place on a NaN field, uniform in
  disguise).
  Game side: `settings.boardGenerator`, `settings.boardGeneratorParams`
  (per-generator overrides, deep-copied in `settingsFrom`; an invalid block
  keeps `BoardGenerators.paramsBlockParts(v).valid`, the schema's `validPart`,
  and `loadSettings` reports each `invalid` part through `reportError` in
  `reportInvalidGeneratorParams`), and
  `settings.panels.generatorParams` (whether the play-mode slider panel is
  expanded). `#board-generator-select` sits directly in `#difficulty-tabs`
  (`buildBoardGeneratorSwitcher` grouping options by `spec.group` into
  `<optgroup>`s; `syncGameChoice` hides `#board-generator` when
  `!generatorAppliesToMode(settings.playMode)` and bolds it when
  non-default); `#mode-options` holds `#generator-play-controls` (visible in
  playable non-default modes: `#generator-param-summary`, `#generator-tune-btn`,
  and `#generator-lab-btn` `"preview solved"`). `activeGenerator()` returns
  the chosen generator across every board size in every generator-applicable
  mode (`uniform` only in Trial modes). `newGame` computes
  `boardGeneratorBlocked` from `infeasibleReason`; `syncLabChrome()` /
  `buildLabPanel(mode, infeasible)` render `#generator-notice` (with
  `"use Default"` and `"switch to Beginner"` recovery buttons) when blocked,
  the parameter sliders (`labSliderRow`, rebuilt only when `labPanelStateKey`
  changes so slider drags stay intact), and in `Board lab` (`playMode
  'board-lab'`, `gameState 'lab'`) `"make new board"` plus
  `"play boards like this"` (returning to `lastPlayableMode`).
  `node tests/generators-test.js` freezes placement invariants,
  infeasible throws, key-suffix canonical form, validation, exact
  chi-squared uniformity vs rejection sampling, and statistical signatures.
