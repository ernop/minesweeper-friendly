# Guardian Angel — implementation notes

Spec: [docs/product/guardian-angel.md](../product/guardian-angel.md). Index: [AGENTS.md](../../AGENTS.md).

- Guardian Angel ([Guardian Angel](../product/guardian-angel.md)): the judge
  and redraw
  are `guardian-angel.js` — pure logic on a view {width, height, mines,
  revealed[], adjacent[]} (flags invisible by design), exporting the
  `GuardianAngel` global / CommonJS module, loaded before the `game/` scripts in
  `index.html`; the page wiring is in `game/play.js`. Exact player rule
  (player words since 2026-10-21): a click on a square in a guess that
  nothing else on the board could ever settle is guaranteed safe. The code
  and these notes keep their own terms (pocket, sealed, certificate,
  cardinality, complement, sea); `tests/player-words-test.js` keeps the
  ones players once saw out of shipped prose. Qualification
  is hidden-layout-independent: `certifyEntry(view, clicked)` receives no
  witness. `certifyEntries(view, entries, heldStructure)` is the batched
  equivalent used by guess scoring: it builds one visible constraint
  structure, or takes the caller's (`heldStructure`, the live perf charts'
  guess facts), and checks
  each component's groups, each group, and the sea once, avoiding an
  Expert-sized structure rebuild for every covered cell on the
  click-critical path. Certification runs `proveFacts` (direct counts, general
  overlap subtraction with lazy residual sets, then an exact count of every
  component's layouts coupled by total mines and sea through prefix/suffix
  mine-sum reachability), `buildStructure` (reusing `residualNumbers` and
  `linkedComponents` for residual clue components and `cluesOfCell`, plus
  8-connected sea components). Since `guardian-angel-v5` (`2026-12-28`, after a
  reported loss on two diagonally touching 50/50s), `certifyEntries` separates
  placement recognition from boundary certification in two stages (linear in
  groups and observation edges, zero layout enumeration):
  - **Stage 1 (`buildPlacementGroups`):** peels pinned twin groups
    (`k`-of-`n`, `0 < k < n`) and invariant balanced alternating chains
    (`chainCluesAreInvariant`) out of each residual component (`peelComponent`),
    subtracting their constant clue contributions so remaining unpinned cells
    form self-contained sub-components. When no unpinned frontier remains, all
    `seaCells` together form one `M`-of-`N` `'sea'` placement group even when
    walled off into multiple disconnected sea islands (or a large blind board
    after a corner 3). One remaining uneven chain matching `seaCells.length`
    keeps its compact `'complement'` group (`trySeaCompletedChain`). Any other
    unpinned sub-components and sea go through exact DP (`analyzeUnpinnedRemainder`,
    using `countGroup`, boolean reachability, and scaled sea ratios
    `relativeSeaWays` to avoid big binomials): sub-components with a single
    globally feasible mine count peel out as equal-odds `'region'` groups (or
    unassigned blockers if unequal-odds), and any remaining coupled parts + sea
    form one `'region'` group when exact `BigInt` counts give every cell inside
    it the exact same mine odds (`mineWays * n === total * k`).
  - **Stage 2 (directed observation graph + Tarjan sink SCCs):** each placement
    group collects its distinguishing external covered non-proven-mine observers
    (`cardinalityObservers`, `complementObservers`, `regionObservers`; large
    seas scan `nonSeaOpenableCells` instead of the sea). An observer outside
    recognized groups (including covered proven-safe squares) blocks the group;
    an observer in group `Y` adds a directed edge `X -> Y`. Minimal sink SCCs
    (no blocked member, no outgoing edge) whose members share exact equal mine
    odds (`mineCount_u * n_v === mineCount_v * n_u`) certify — singly as
    `'cardinality'`, `'complement'`, `'sea'`, or `'region'`, or together as
    `'compound'` holding disjoint `factors`. One-way dependencies (`X -> Y` with
    `Y` a sink) certify only `Y`.
  `countComponent` is shared with `odds.js` so unchanged
  components already counted during `proveLevels` are read back from
  `groupCounts` instead of recounted by `Odds.analyzeView`. The swap of a
  certified group's layout keeps every clue count and the mine total, so the
  redraw stays valid. Unsupported unequal-odds ambiguity stays outside the
  product rule.
  This replaced two model-enumeration implementations on 2026-08-20: the
  first hung mid-game; the second's sparse benchmark falsely supported a
  universal <3ms claim, while a deterministic 40-variable sealed
  constraint family exposed 1,048,576 layouts and took ~693ms. The current
  certificate-shape judge itself enumerates no ambiguous pocket layouts.
  Its canonical proof prepass counts every layout with no work limit
  (since 2026-11-02, Guardian Angel's counter,
  [per-game stats](per-game-stats.md), "Guess ledger") and returns a Map
  annotated with `complete` and `method`, always complete for the full
  proof. A visible-position cache of the full proof (`lastExactProof`)
  avoids repeating it across the click's mode rules.
  From 2026-09-26 until then the prepass was a node search with a
  deterministic two-million-node ceiling that also returned `visits`, whose
  over-limit results retained only sound facts and could not justify a
  negative player judgement, with one cache entry per work budget so guess
  scoring's 80,000-node hypothetical positions could not evict the click's
  own proof. The pairwise subset rule still compares only clue pairs that
  share a cell after a count pass that marked nothing (disjoint pairs can
  then neither mark nor contradict).
  `redrawEntry(certificate, clicked, currentMines, random)` consults the
  witness only after certification: an already-clear entry returns it
  unchanged; a mined cardinality/sea entry samples `k` locations excluding the
  click via unbiased `drawSubset`; a mined complement entry switches
  partitions; a mined `'region'` entry runs region-scoped `drawRegionLayout`
  (`sweepGroup` + `drawGroupLayout` + `drawSubset`, leaving outside mines
  untouched); and a mined `'compound'` entry redraws the clicked factor
  conditioned on safety while sampling its other independent factors
  unconditionally.
  `drawLayout(view, clear, random)` serves Angelic saves: a mine map uniform
  over every layout the visible numbers and mine total allow with no mine
  in the Set `clear`, or null when none. It sweeps each residual component
  with `clear` tracked (`sweepGroup`), splits the mines left between the
  components and the sea by exact layout counts, then walks each sweep
  picking a box's mine count by its ways times the completions it leads
  to. Every pick draws a uniform BigInt by rejection from whole 32-bit
  draws (`randomBelow`), so no step rounds a probability.
  Game side: only `revealCell` calls `attemptGuardianAngel(index)`, before its
  mine test and never on the first reveal; it certifies, redraws, verifies
  with `Solver.layoutAgrees`, applies through `applyMineMap`, and records
  nothing else. `chord` never calls Guardian Angel; wrong flags remain
  fatal. The events are counted at game end (since 2026-11-03; until then
  on the click): in the reports worker, `guardianAngelDetailOf`
  (game/evaluation.js, inside `completeGameEvaluations`) reads each saved
  reveal's certificate from the game's shared `positionProofs` store (reusing
  the batch certification `completeReveal` already cached for `Odds.scoreGuess`,
  rather than recertifying) and returns a
  {type, squareCount, mineCount, clearWays, totalWays} detail for every
  qualifying entry, whether or not a redraw occurred. `completionOf`
  stores their count as `guardianAngel`; `guardianAngelDetails` (reset in newGame)
  holds them for the end-game recap, whose
  `guardianAngelGuessName` names it "a 50/50", "a chain of 50/50s over N
  squares", "M mines among N squares", or "... among the last N squares no
  number touches"). All player-facing Guardian Angel post-game copy lives once
  in `game/evaluation.js`: `guardianAngelTimesPhrase` ("once" / "twice" /
  "N times"), `guardianAngelChipText`, `GUARDIAN_ANGEL_CHIP_TITLE`,
  `guardianAngelRecapText`, `guardianAngelEventDetail`, and
  `GUARDIAN_ANGEL_STATS_LABEL` ("Guardian Angel interventions"). Whether the
  entry's cell was mined before the redraw is deliberately not tracked past
  the redraw itself: the player's point of view is the only one that exists
  (creator directive 2026-08-23) — recap, details, stats, and record never
  reveal or refer to an "actual" mine reality, and the historical
  `justiceSaves` field stopped being written the same day it was added. When
  the worker's judgment arrives (and when `showSavedGame` restores a finished
  game or opens an old game), `showGuardianAngelSurvivals(count)` replaces
  `#guardian-angel-live`'s content with one `.guardian-angel-live-word` chip
  (with `pointer-events: auto` so its `title` tooltip shows on hover, and
  `max-width: 240px` so it stays compact beside the board), wording the count
  as "your Guardian Angel intervened once to keep you safe" ("twice" /
  "N times"); `showScoresForCurrentMode` clears it with
  `showGuardianAngelSurvivals(0)`, nothing pops up mid-game, and no chip
  appears when the count is zero (2026-08-23; wording updated 2026-11-23). `reportResult` stores
  `guardianAngelEnabled`, `seed`, `rngVersion`, `boardVersion`,
  and `guardianAngelVersion` (`guardian-angel-v5`); rankings intentionally remain mixed (confirmed
  as the product 2026-08-23, no longer a deferral). `rng.js`
  exports `GameRandom`: `createSeed` obtains 128
  bits from `crypto.getRandomValues`, and `fromSeed` implements
  `xoshiro128ss-v1`, the single stream used by `placeMines` and Guardian Angel.
  Initial-board replay needs mode + first click + seed + RNG/board versions;
  Guardian Angel replay also needs the input trace and Guardian Angel version.
  `guardian-angel-help.html` (+ `guardian-angel-help.css`,
  `guardian-angel-help-page.js`) is the interactive playable guide linked from
  `#site-footer` and subpage navigation: two matched 4x4 contrasting boards
  sit right below the centered title/rule, followed by two-column rationale,
  the remaining 18 playable examples across four sections, and the summary
  table. Every board runs live against `GuardianAngel`, `Solver`, `Odds`,
  `GameRandom`, and the shared `BoardUI` renderer driven by the player's
  saved board look and input preferences (`BoardSettings.readExisting()`,
  without loading `storage.js` or creating IndexedDB; annotated squares use
  outlined circular numeric `.cell-ref-badge` tokens compatible with digits,
  letters, and dots). `tests/guardian-angel-help-test.js` verifies every
  example mathematically (the "?" popover on the settings row remains removed
  and the schema carries no `helpFile`). Correctness:
  `node tests/guardian-angel-test.js`
  (deterministic fixtures including safe-entry counting semantics, the
  chord-origin rule, the 2026-10-21 board with two 50/50s sharing a number,
  a 50/50 pinned only by subtraction, the 2026-10-26 corner plus its
  two-corner and mutually-observing corner+chain cases, the 2026-12-26
  diagonally touching 50/50s (and three-way cluster, one-way dependency
  refusal, unequal-odds refusal, proven-safe observer refusal, large corner-3
  blind sea, and disconnected blind sea islands); then 800 random small boards
  played by opening proven-safe cells until stuck, where every certificate
  (including `'compound'` Cartesian products and `'region'` DP layouts)
  is checked against brute force over every layout the view allows: exact equal
  mine odds, the family holds, each member can replace the group, no openable
  outside cell tells the members apart, every redraw is valid without changing
  outside cells, and zero all-equal-odds stuck boards are missed);
  `node tests/rng-test.js` freezes the RNG version's
  output sequence; scale: `node tests/guardian-angel-bench.js` (100x100 boards,
  10,000-cell structural proof and direct redraw; no timing threshold).
