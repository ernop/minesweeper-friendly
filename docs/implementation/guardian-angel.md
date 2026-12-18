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
  8-connected sea components), then `componentGroups` splits the clicked
  cell's component into two kinds of group (per group since 2026-10-21;
  whole components only before, which refused two boxed-in 50/50s joined
  by a shared number):
  - twin groups, the cells touched by exactly the same residual clues,
    whose mine count is pinned by a clue covering only that group or by
    peeling (subtracting already pinned groups until a clue has one open
    group left). A pinned count strictly between none and all of the
    group, with every external covered cell proved a mine or touching all
    or none of the group (`cardinalityBoundaryIsSealed`, single-pass neighbor
    tally), certifies a cardinality pocket.
  - pair chains, the cells linked by x+y=1 clues, two-colored (an odd cycle
    throws: the clues would be inconsistent). Equal sides
    (`balancedChain`), every residual clue touching the chain seeing as
    many cells of one side as of the other (`chainCluesAreInvariant`),
    and the same rule for external covered cells
    (`complementBoundaryIsSealed`, single-pass side-balance tally) certify a
    complement pocket.
  The sea qualifies when it is the only sea component, sealed, and every
  frontier cell lies in a pinned twin group or an equal-sided chain
  (`frontierBesideOpenChain`, memoized once per `certifyEntries` call, finds
  no open chain), which fixes the sea's count. Pinning passes along every
  pair clue, so no chain mixes pinned and unpinned twin groups and nothing is
  counted twice. When one uneven chain is the frontier's only open part
  instead (2026-10-26, `seaCompletedChainCertificate`), its sides differ by
  exactly the number of sea cells (every sea component), and the mine total
  leaves the larger side's count, the chain and the whole sea form one
  complement pocket: `partitionA` the larger side, `partitionB` the smaller
  side plus the sea. It needs `chainCluesAreInvariant` on the chain (no clue
  touches the sea) and `complementBoundaryIsSealed` on the whole shape;
  a sea at least as large as the frontier fails first, so the early game
  skips the walk over every component. `certifyEntries` builds it at most
  once per call and hands the one certificate to each of its chain and
  sea entries. `countComponent` is shared with `odds.js` so unchanged
  components already counted during `proveLevels` are read back from
  `groupCounts` instead of recounted by `Odds.analyzeView`. The swap of a
  certified group's layout keeps every clue count and the mine total, so the
  redraw stays valid. Unsupported asymmetric/exotic ambiguity is outside the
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
  unchanged; a mined cardinality/sea entry directly samples k locations
  excluding the click; a mined complement entry switches partitions.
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
  and `guardianAngelVersion` (`guardian-angel-v4`); rankings intentionally remain mixed (confirmed
  as the product 2026-08-23, no longer a deferral). `rng.js`
  exports `GameRandom`: `createSeed` obtains 128
  bits from `crypto.getRandomValues`, and `fromSeed` implements
  `xoshiro128ss-v1`, the single stream used by `placeMines` and Guardian Angel.
  Initial-board replay needs mode + first click + seed + RNG/board versions;
  Guardian Angel replay also needs the input trace and Guardian Angel version.
  `guardian-angel-help.html` is a standalone explainer document (its "?"
  popover on the settings row was removed in the 2026-08-23 caption
  purge; the schema no longer carries `helpFile`). Correctness:
  `node tests/guardian-angel-test.js`
  (deterministic fixtures including safe-entry counting semantics, the
  chord-origin rule, the 2026-10-21 board with two 50/50s sharing a number,
  a 50/50 pinned only by subtraction, and the 2026-10-26 corner with its
  refusals: the same corner twice, a corner group a square outside can
  tell apart, and a corner the mine count settles read through a stopped
  proof; then 800 random small boards
  played by opening proven-safe cells until stuck, where every certificate
  is checked against brute force over every layout the view allows: the
  family holds, each member can replace the group, no openable outside
  cell tells the members apart, and every redraw is valid — removing the
  invariance, balance, or twin sealing check each fails it, as does
  removing the sea-completed chain's invariance, boundary, size, or mine
  count check);
  `node tests/rng-test.js` freezes the RNG version's
  output sequence; scale: `node tests/guardian-angel-bench.js` (100x100 boards,
  10,000-cell structural proof and direct redraw; no timing threshold).
