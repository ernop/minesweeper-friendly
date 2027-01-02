# Board position and page layout — implementation notes

Spec: [docs/product/board-and-layout.md](../product/board-and-layout.md). Index: [AGENTS.md](../../AGENTS.md).

- Startup readiness (2026-09-25): `index.html` begins with an empty board
  and “Preparing your game…” status. While `.game-booting` is present,
  `style.css` reserves the empty board's Beginner footprint and conceals
  `#game-frame` with `visibility: hidden`, so the real board remains
  measurable for saved layout restoration. `init` in `game/main.js` starts
  after `readAllUserdata` and today's `readPlayLimitState(playDayStart(...))`
  resolve — full `records` and older `playSpans` start loading off the boot
  path via `ensureHistoryReady` (`loadHistoryInBackground`) right after `init`
  removes `.game-booting` (so point lookups during startup never queue behind a
  full-store scan on Firefox's per-database IndexedDB thread), reading in
  cooperative 100-record batches (`readGameRecords`) and normalizing in
  250-record slices (`normalizeHistoryAsync`) so large histories neither delay
  first paint nor freeze an active board; restoring a saved finished board
  (`savedResultToShow`) uses a single-record point lookup (`readGameRecord` /
  `readStoredTrace`) while full rankings await `historyReady`. `init` removes
  `.game-booting` only after `newGame`, `restorePreferredResult`, and
  `initGamePreferences` finish their board/control setup; statistical report
  reconstruction continues independently in `restoredAnalysisReady`; the same
  transition reveals the frame and permits pointer input. `requestNewGame` in
  `game/controls.js` rejects restarts while booting, including Space before
  settings exist. Failures retain the concealed frame and use the existing
  visible startup error (post-boot history load failures surface in
  `#backup-status` and `page-errors.js`). `tests/startup-presentation-test.js`
  checks the static contract; `tests/startup-browser-check.js` holds
  script/result/preference restoration separately and verifies concealment,
  ignored early input, stable geometry, and a working first click/restart after
  readiness; `tests/fast-startup-browser-check.js` gates `readGameRecords` to
  verify immediate board playability, early-finish deduplication, point-lookup
  saved-board restore, and score-list / high-scores waits.
- Board position: `settings.boardOffsetX/Y` are independent persistent pixel
  preferences. `syncBoardLayout` calls `measureTopStage` once, updates
  `--stage-width` and `--board-frame-width` directly on `#replay-controls`
  (`syncReplayBounds`), calls `applyBoardPosition` **first** across the full
  `#top-stage` width, and only then docks `#game-sidebar` via
  `syncGameSidebar` — so the details dock never restricts board travel.
  `#game-area` (`width: max-content; margin-inline: auto;`) and
  `#game-frame` center in the full stage width; when the applied offset is
  `(0, 0)`, `applyBoardPosition` leaves the translation custom properties
  unset (CSS `var(..., 0px)` fallback) to avoid invalidating the board's
  cells. `boardPositionOffset` reads `--board-edge-inset` (8 px, cached from
  `#page-layout`) and computes the exact movable `[minX, maxX]` and `[minY,
  2000]` range from `boardOffsetXRange` (a board wider than the inset
  bounds: `minX` is the left bound or its natural place, whichever is
  further left, with no `maxX` short of the 2000 px limit; the solver,
  sliders, drag, and arrow keys all clamp to it; `tests/board-position-test.js`); `syncBoardPositionInputs` updates `#board-position-x/y`
  range/number limits and their 5 labeled ticks (disabling an axis only when
  `min >= max`), and pointer/arrow edits start from `appliedBoardOffsetX/Y`
  with zero dead zone. The top bound is the inset below the lowest visible
  setup row (`#page-head`, `#mode-options`, `#board-lab-panel`).
  `boardPositionOffset` returns zero while `#game-area` has `.trial-no-board`.
  `boardPositionPanelRect` anchors the body-level position editor to the
  union of `#game-frame` and (when visible) `#replay-controls` within
  `visualViewport`. Clicking `#board-position-btn` passes
  `{ scrollToBoard: true }` to `setBoardPositionEditing`, scrolling
  `#game-frame` into view when it is off-screen; reloads with the editor
  open do not scroll.
- Layout (revised 2026-11-19: full-width board-first top stage + adaptive
  details dock + full-width after-board stack; refined 2026-11-24, Option L1):
  `#page-layout` is a single-column full-width container holding
  `<header id="page-head">` (`container-type: inline-size; container-name:
  page-head`, containing `#page-head-inner` with `#difficulty-tabs` and
  `#top-bar`: 3 columns `1fr auto 1fr` at `>= 1640px`, 2 columns `auto 1fr`
  at `1040–1639px`, and 2 rows below `1040px`) and `<main>`. `#top-bar` holds
  `#top-right` (archive chip + `#states` with `#play-context`,
  `#states-edit-btn`, and floating absolute `#states-menu`), `#scores-nav`
  (`#see-scores-btn`), `#play-limits-use`, `#play-limits-btn`, and
  `#settings-btn`. When docked `left`, `syncGameSidebar` sets
  `pageLayout.dataset.leftDock = 'true'` and `--left-dock-width`, shifting
  `#page-head`, `#mode-options`, and `#board-lab-panel` into the board's right
  flank (`margin-left: calc(var(--left-dock-width) + 18px); width: auto;`),
  and lifts `#game-sidebar` and `#details-resize` to the top of `#page-layout`
  via `--left-dock-top-lift` (`stageTop - pageLayoutTop`). `syncDetailsDockMaxHeight`
  and `syncResultClearance` both account for `appliedLeftDockLift`, and
  `syncGameSidebar` writes `--replay-room-width` directly on `#replay-controls`
  so the replay transport expands up to 620 px when symmetric room around the
  board permits without touching the dock.
  Inside `<main>`, `<div id="top-stage">` (`position: relative`) owns
  `#game-area`, `#under-board` (sibling after `#game-area`, never inside
  `width: max-content` `#game-area` so appearing/disappearing blocks never
  shift the board), `#details-resize`, `<aside id="game-sidebar">`,
  `#side-resize`, and `<aside id="side-results">`.
  `detailsDockPlacement` and `postGameDockPlacement` (pure, in the solver span
  of `game/layout.js`) compute free flanks left and right of the placed board's
  footprint (`max(frame.width, REPLAY_CONTROLS_MIN_WIDTH = 340)`), selecting
  one of five geometric modes: `both` (both flanks `>= 320 px`), `split` (one
  flank `>= 660 px` splitting into two columns), `single` (one flank `>= 320 px`),
  `rail` (neither flank `>= 320 px`, left flank `>= 200 px` for a compact
  `ranks won in session` rail), or `below` (`window.innerWidth <= 700` or
  narrower flanks). `syncGameSidebar` sets `topStage.dataset.detailsDock`,
  `topStage.dataset.postGameLayout` (`both` / `split-right` / `split-left` /
  `single` / `rail` / `below`), and `topStage.dataset.sideDock`, writes
  `--details-dock-width`, `--side-dock-width`, and `--details-dock-max-height`
  on the sidebars/grips (never on `#top-stage`, so `#board`'s cells are not
  restyled), aligns `#under-board` to the board footprint corridor (up to
  `460 px` or the board footprint when the free corridor between flanks allows
  it, hosting `current win rates` when the corridor is at least
  `POST_GAME_WIN_RATE_MIN_WIDTH = 448 px` — otherwise moving `current win rates`
  to `#side-results` whenever that flank is wider — and wrapping beside
  `session` on wide Expert boards or `ranks won` in `below` mode), sets
  `replayControls.dataset.replayCompact` (`wide` at `>= 620 px`, `narrow`
  otherwise), and calls `routePostGameBlocks()` to move only the five
  registered post-game blocks (`primary`, `placements`, `winRateStretches`,
  `duringGame`, `summary`)
  with zero DOM churn and without touching Co-op/`#stats-grid`/test nodes.
  Both `#details-resize` and `#side-resize` update `settings.detailsColumnShare`
  without moving the board.
  A ResizeObserver on both `#game-sidebar` and `#side-results` passes block
  sizes via `requestAnimationFrame` to `syncResultClearance` (avoiding Firefox's
  ResizeObserver loop error), reserving the taller flank, rail overhang, and
  Guardian Angel callout clearance (also pushing `#under-board` below a
  below-board Guardian Angel callout). `syncDetailsDockMaxHeight` sets
  `--details-dock-max-height` to the full visible viewport height
  (`Math.max(480, Math.floor(window.innerHeight - (top - lift) - 16))`), and
  `#replay-mentation-panel` caps its height to
  `clamp(260px, calc(var(--details-dock-max-height, 760px) - 536px), 44rem)`
  so Mentation and `Game data` both fit above the fold at 1080p.
  Active-play chrome quieting: `setPlayChromeQuiet(active)` in `game/play.js`
  toggles `.play-quiet` on the 11 `.play-quiet-target` elements (`startTimer`
  turns it on when `settings.quietWhilePlaying` is true; `newGame` and `finish`
  clear it immediately). Pure CSS delays the `opacity: 0.35` fade by `4000 ms`
  (`600 ms ease-out`) and restores in `120 ms` (`0 ms` delay) on `:hover`,
  `:has(:focus-visible)`, `:has([aria-expanded="true"])`, or visible
  `#coop-main-notice` / `#archive-status` alerts, never using `:focus-within`
  and never targeting `#play-limits-use`, `#archive-chip`, `#coach-bar`,
  `#mode-options`, or `#coop-main-notice`.
  `<section id="coop-live-rooms">` sits in `<main>` right after `#result-ranks`
  (before `#motion-stats`), so during ready/play (`#result-ranks:empty`) it
  sits directly below the board while post-game it drops below results.
  A single ResizeObserver in `initBoardPositionControls` watches `#top-stage`
  width changes plus `#page-head`, `#mode-options`, `#board-lab-panel`,
  `#game-frame`, `#guardian-angel-live`, and `#board-position-panel` and schedules
  `syncBoardLayout`.
  The sidebar contains `#result-summary`, `#results`, and `#path-view-legend`
  (`#sidebar-controls` was removed on 2026-11-24 when `#top-right` and
  `#scores-nav` moved into `#top-bar`).
  Stat sections: `buildStatSection(panelKey, title)` (`game/results.js`)
  builds `.stat-section` with `panelToggle(panelKey, title, body, help)`.
  `resultOpenerHead(level, ...)` wraps `h3`/`h4.stat-section-title` around
  the button; `resultTableOpener(table, panelKey, title, help)` locks
  `min-width: min(100%, openWidth)` when closing an overview table and
  clears it on reopen so titles and siblings stay stationary.
  Panels `duringGame`, `gamePerformance`, `boardTraits`, and `resultAnalysis`
  default open (`settings-core.js`). `renderRanks` mounts live perf charts
  and `.board-time-profile-host` into `#result-stats`; `renderView()` in
  `game/game-data-chart.js` and `syncGameSidebar` call
  `fitGameDataToSidebar` (sizing to remaining dock height with
  `GAME_DATA_SIDE_MIN_HEIGHT = 240` per open side when docked, or matching
  the sibling live-perf height / readable height when docked below).
  `createResultSectionCollector` places sections in `#result-ranks` in
  model order as parts arrive ([Result presentation](results.md)).
- Game setup rows (2026-10-20; moved into `#page-head` on 2026-11-19; size/mode
  split orthogonally on 2026-12-01; generator placed in `#page-head` across all
  sizes on 2026-12-09):
  `nav#difficulty-tabs` holds the four size links (`beginner`, `intermediate`,
  `expert`, `custom` via `data-difficulty`), `select#play-mode-select`
  (static, disabled with a loading option until `buildPlayModeSwitcher` in
  `game/play-modes.js` fills it from `init`: one option per `PLAY_MODES` entry,
  `standard` labeled `"Normal"`), and `label#board-generator` with
  `select#board-generator-select` (filled by `buildBoardGeneratorSwitcher` in
  `game/play.js` using `<optgroup>`s). Directly under `#page-head` in `<main>`,
  `div#mode-options` holds `#custom-form` (shown when `difficulty === 'custom'`),
  `span#generator-play-controls` (visible in playable non-default generator
  modes: `#generator-param-summary`, `#generator-tune-btn`, `#generator-lab-btn`),
  and the mode progress spans `#trial-progress`, `#pregen-progress`, and
  `#endgame-drill-info`; `#board-lab-panel` follows `#coach-bar` and opens for
  `Board lab`, in-play `tune`, or infeasible generator notices. Every game
  choice goes through `chooseGame(difficulty, playMode)` (`game/controls.js`).
  `syncGameChoice` marks the active size link, sets `#play-mode-select` and
  `#board-generator-select`, bolds each when non-default, toggles `#custom-form`
  and `#board-generator` (`!generatorAppliesToMode(settings.playMode)`), and calls
  `syncModeOptionsVisibility()` (also called by `syncLabChrome`,
  `renderPregenChrome`, `renderDrillChrome`, and `renderTrialChrome`) so
  `#mode-options` opens only when at least one child is visible. `activeGenerator`
  (`game/play.js`) returns the chosen generator across every board size unless
  `generatorAppliesToMode` is false (Trial modes).
- Top bar: `div#top-bar` sits inside `header#page-head` (column 3 at `>= 1640px`,
  column 2 at `1040–1639px`, and top row above `#difficulty-tabs` at `<= 1039px`),
  holding `#top-right` (archive alert + player states), `#scores-nav` (`see scores`),
  `#play-limits-use` (hidden until a limit is set), `a#play-limits-btn`,
  and `a#settings-btn`. `.game-booting` blocks its pointer input like the
  other chrome. `tests/session-placement-layout-fixture.js` checks full-width
  board-first placement, adaptive right/left/below docking, the overview
  band, the rankings opener, and closed tables keeping their width across
  desktop, laptop, and narrow viewports.
- Settings row (2026-10-20): `div#settings-row` (`role="group"`, "Your
  settings") sits in `main` between `#backup` and `#site-footer`, a
  wrapping centered flex row of two `.settings-row-group` boxes:
  `label#session-picker` (`select#session-definition-select`, filled by
  `initSessionScopeSelect`) and `span#board-display` (`#zoom-label` with
  `#zoom-select`, `#board-position-btn`, and `#pixel-ratio`). `p#site-footer`
  links self-check.html, training.html, problems.html, and the hosted game.
  `renderPixelRatio` (`game/layout.js`, called from `initCellSizeControl`)
  writes `devicePixelRatio` rounded to two places into `#pixel-ratio-value`
  and listens once on `matchMedia('(resolution: <ratio>dppx)')`.
  `initCellSizeControl` calls `applyCellSize(false)` because `newGame` runs
  immediately after in `init` and lays out the built board once.
- Motion stats (2026-10-20; grid aligned 2026-11-19): `#motion-stats` sits
  in `main` after `#result-ranks` and before `#backup`; `initMotionStats`
  builds its open/close section with left-aligned `230px` metric grids and
  black-rule subheadings ([implementation](motion-stats.md)).
- `setBoardPositionEditing` focuses `#board-position-btn` only when it closes
  an editor that was open; `initGamePreferences` restoring a closed editor
  does not move focus.
- Replay legend and choice callouts: `renderPathOverlay` builds its legend
  into a detached fragment and replaces the live contents once, preventing
  transient collapse and scroll resets. Replay choice callouts measure
  visible stats and legend bounds to avoid overlapping the details dock.
  The root scrollbar gutter remains reserved so page growth cannot shift
  the board.
- Cell digits (2026-10-14): `.cell` in `style.css` sets `font-size` with
  `clamp()`: 0.66 of `--cell-size` up to 28 px, 0.94 from 40 px, the straight
  line through those two points between. `-webkit-text-stroke` is `1em / 17`,
  so the stroke follows the digit (the old `--cell-size / 26` at 28 px). No
  Arial is installed on the creator's PC, so Firefox draws the stack in
  Liberation Sans Bold (canvas `measureText` widths, 2026-10-14), whose digits
  are 0.68 em tall: 0.94 of the square makes them about two thirds of it.
- Flags (2026-10-15): `board-icons.js` holds `FLAG_COLOR` (`#ff00ff`, full
  strength), `FLAG_STYLES` (id, label, describe, `body(color)` spanning the
  whole 16-unit box), `CLASSIC_FLAG` (the settings defaults and what the
  problems page and judgment tool draw), `flagColor(intensityPercent)`
  (HSL at hue 300, saturation = strength, lightness 50% + (1 - strength) x
  25%), `flagSvg(styleId, intensityPercent)` (cached, class `flag`, throws on
  an unknown style), and `setFlagSize(sizePercent)`, which sets
  `--flag-size` on the root. `.cell.hidden > svg.flag` sizes the flag to
  `--cell-size x --flag-size` with `flex-shrink: 0`, so a flag wider than
  the bevel's 0.75 overflows evenly instead of squeezing; the child
  combinator leaves the replay's corner badge to its own rule.
  `BoardUI` (`board-ui.js`) is the single canonical board renderer across the
  game, replay, game-data example boards, after-game evaluation positions,
  `settings.html`, `problems.html`, `training.html`, `coaches.html`,
  `guardian-angel-help.html`, and `analysis/judgment/judge.html`:
  `BoardUI.applyLook`, `BoardUI.createGrid`, `BoardUI.paintCell`,
  `BoardUI.setPressed`, `BoardUI.SHORT_CHORD_FLEX_MS` (`80 ms` brief flex when chording an unsatisfied open number under `actOnPress` or `Ctrl`-chord across `game/controls.js`, `board-ui.js`, and `problems-page.js`, immediately cancelled on any next input), `BoardUI.hoverTargetsFor`, `BoardUI.applyHover`,
  `BoardUI.clearHover`, `BoardUI.bindInput`, `BoardUI.flagMarkup`,
  `BoardUI.mineMarkup`, and `BoardUI.wrongFlagMarkup` drive `.board-grid` /
  `.cell` with local `--bevel-size: calc(var(--cell-size) / 8)` and the
  player's 7 appearance settings (`numberDisplay`, `numberSize`, `flagStyle`,
  `flagSize`, `flagIntensity`, `mineStyle`, `mineSize`) plus 6 input settings
  (`leftClickFlags`, `actOnPress`, `ctrlChord`, `recoverEarlyMineMarkings`, `recoverEarlyChords`, `hoverStyle`) from `board-settings.js`.
  `updateCell` (`game/play.js`), `lose`, `showSavedGame`, `gameDataExampleBoard`,
  `buildEvaluationPosition` (`game/results.js`, DOM `.board-grid` rather than
  canvas), and the replay frames/badge/legend (`game/replay-view.js`) all paint
  through `BoardUI`; `init` (`game/main.js`) calls
  `BoardUI.applyLook(document.documentElement, settings)`. The replay's
  `mark-mine` encoding (`game/replay-model.js`) and the during-the-game
  chart read `FLAG_COLOR`, so `board-icons.js` loads before `board-settings.js`,
  `board-ui.js`, and the `game/` scripts (and in the analysis worker), and
  `tests/path-replay-test.js` loads it first.
- Mine styles (2026-10-15): `MINE_STYLES` in `board-icons.js` lists the five
  styles (id, label, describe, SVG body on the 16-unit square, `fullSize`).
  `mineSvg(id)` and `wrongFlagSvg(id)` return the prebuilt SVGs (the wrong
  flag is the body plus the red cross) and throw on an unknown id. A
  `fullSize` SVG carries class `mine-full-size`, which `.cell.revealed
  svg.mine-full-size` sizes to 0.92 of `--cell-size` (classic stays at the
  0.72 of `.cell svg`); a replay's proven mine on a closed square keeps the
  closed-square size. Every board surface across the site renders mines, flags,
  wrong flags, and counts through `BoardUI.paintCell` using the player's saved
  board-look preferences (`BoardSettings.readExisting()` on companion pages
  and the offline judgment tool).
- Number and mine sizes (2026-11-05): `BoardUI.applyLook` sets `--flag-size`,
  `--mine-size`, and `--number-size` on the root (or board root) as fractions
  (100% is 1); `style.css` initializes defaults on `:root` (`0.45`, `1`, `1`).
  `.cell` multiplies its `clamp()` font size by `--number-size`, and
  `.cell .num-dot` its 0.45 of `--cell-size`; `.cell svg` (0.72),
  `.cell.hidden svg` (0.62), and `.cell.revealed svg.mine-full-size` (0.92)
  multiply by `--mine-size`, so every board on every page follows them. At
  zoom 96 and number size 120%, Liberation Sans Bold's widest
  letter, G, is 0.88 of the square's width (Firefox, 2026-11-05). Because a
  large count's font line box extends above and below the cell even while the
  ink stays inside, `.cell.revealed` sets `overflow: clip` so a revealed
  number cannot steal clicks off the bottom of the square above it (leaving
  `.cell.hidden` unclipped for flags above 75%).

## Analysis execution and cost (2026-09-25)

`analysis-client.js` sends immutable structured-cloned snapshots to
`analysis-worker.js`. Persistent named queues separate live trace samples,
session aggregation, finished/reloaded reports, rankings, and scatter work.
The worker imports pure algorithms from the same files tested by Node; it
never invokes their DOM builders. Calculation errors return the task name
and error message; worker startup/runtime errors reject pending requests and
terminate that worker. `analysisFailure` exposes the failure as an alert.
There is no main-thread calculation substitute.

- `renderLiveTraceMetrics` permits one outstanding sample, coalesces new input,
  and sends only appended samples/events. Trace generations reject late replies.
- `reportResult` saves primary record/trace facts before returning, then sends
  the captured board and trace for metrics and ZiNi/HZiNi. The reply updates
  that record, even after a restart, but view revision and trace identity gate
  presentation. Restoring a saved trace computes any unfinished derived board
  measurements. Statistical completion is independent of starting another game.
- `renderRanks` requests worker models, each request in its own task, and
  each part shows when its model arrives. Tables receive only their
  visible 11-row windows. Messages strip raw action evidence from ranking
  inputs. Sections and motion rows yield against a 4ms presentation budget;
  scatter dots also check the budget every 128 points. DOM work stays on the
  main thread, proportional to the output being presented.
- Original synchronous primary capture, board updates, and IndexedDB cloning
  still consume UI time. (Per-game record writes replaced whole-history writes
  on 2026-09-26; see [storage implementation](storage-and-history.md).)

Measured locally with synthetic data against `7ca3198526ad345e74fe03fc1b6216c29ace6045`
(median of three Node runs, `tests/performance-benchmark.js`):

| Calculation | Size | Before | After |
| --- | ---: | ---: | ---: |
| Exact trend fit | 1,000 points | 254 ms | 22 ms |
| Exact trend fit | 2,000 points | 1,280 ms | 28 ms |
| Exact trend fit | 4,000 points | 6,329 ms | 64 ms |
| Near-near-streak | 20,000 records | 108 ms | 0.43 ms |
| Trace-series reconstruction | 80 clicks | 869 ms | 218 ms |

These compare computation, independent of worker transport. A separate browser
fixture with 2,000 historical records measured about 11ms for initial report
UI work; the previous synchronous report took about 206ms. Full report latency
includes asynchronous calculations and drawing, so those two numbers do not
claim an equivalent reduction in time until every chart is visible.

`tests/analysis-isolation-browser-check.js` blocks real worker loading while
playing, finishing, persisting, restarting, and restoring a saved board. It
checks late-result ownership and visible task errors. The large-history
browser fixture poisons main-thread calculation entry points so accidentally
calling them is a test failure.

The metrics column and its controls are constructed before the initial layout,
without waiting for a worker reply. Its first computed values fill that reserved
space (the box is `.idle`, invisible at full width, until the first live sample
arrives); worker latency cannot move the board after startup reveals it.

## Late input (2026-12-23)

Spec: [Late input is said](../product/board-and-layout.md#startup-readiness-and-responsiveness).
`lateInputs` (`game/input-trace.js`) judges a finished game's trusted presses
and releases apart, by handler time minus browser event time (`t - sourceT`);
`renderResultAsync` puts `buildLateInputNotice` first in `#result-analysis`,
after a game, a reload, and in an old game. A trial's last game shows it above
the trial review: `renderTrialReview` replaces the after-game report but keeps
the notice when the shown game (`renderedResult`) is one of the reviewed
trial's, and drops it in a tab that took another tab's trial
(`takeStoredTrial`) while showing a game of its own. Nothing is stored: the
trace holds both times. Every trusted input has both, since the trusted flag
and the event time were first saved together (capture version 1, 2026-09-26),
`traceEventSource` refuses a non-finite event time, and only play writes
traces (backup exports them, nothing imports them). Tests:
`tests/late-input-test.js`; `tests/late-input-browser-check.js` (a trial's
earlier late game, a game on time, its last late game above the review, drawn
again and after a reload, and a taken trial without the tab's game).

`LATE_INPUT_LIMITS` were set from the creator's 5,011 saved games with at
least 10 presses or releases (2026-09-26 to 2026-12-23), all in Firefox on the
Linux PC:

| Games | Judged | Late |
|---|---|---|
| Mouse driver holding releases 12 ms (six periods) | 406 | 405 |
| All others | 4,605 | 28 |

- **Median over 8 ms:** the driver's delay gives 13 ms; no other game with 10
  inputs passed 8. All 405 were found by it.
- **Slowest tenth over 16 ms (two 120 Hz frames):** the other 28, days when
  something kept the PC or the page busy.
- **Not caught:** a stall that touches fewer than one input in ten, such as the
  40 ms every 30 seconds that desktop screenshots cost until 2026-12-23.
- **Not checked:** other browsers and touch screens, whose event times may be
  set at another point.

## Click-time evidence cost (2026-09-26; moved off-thread 2026-11-03)

Spec: [Input latency](../product/board-and-layout.md#startup-readiness-and-responsiveness).
Historically (until 2026-11-03), each board action ran proofs and guess scoring
in the input handler; since 2026-11-03, all post-hoc judgment and guess scoring
run after game end in `analysis-worker.js` ([Game-end evaluation](../product/game-end-evaluation.md)),
leaving only live Guardian Angel certification and Angelic mine relocation on
clicks. The flattened proof search and mine-count layout join below remain the
underlying algorithms used by both live rules and off-thread worker judgment.
Measured in the browsers with real input and an 80 MB (structured-clone)
synthetic history, expert flags, chords, and guesses were the slow inputs: in
Firefox 10% of expert inputs took over 200ms to paint, while ordinary reveals
took under 20ms.

Cause: `analyzeView` rechecked every residual clue at every search node and
then visited every combination of component layouts, adding every sea cell
per combination; positions near its 250,000-visit budget cost about 250ms
(V8) to 600ms (SpiderMonkey), frequently only to return unmeasured. The
join now groups layouts by mine count ([per-game stats](per-game-stats.md))
and the proof search is flattened ([Guardian Angel](guardian-angel.md)).
Visit budgets, completeness, and every threshold decision are unchanged.

- Equivalence: 23,287 positions from seeded full games (9x9, 16x16, 30x16,
  30x24; reveals, guesses, flags, chords) give identical proofs, guess
  scores, Guardian Angel certificates, and odds (sums within 1e-9 relative; the
  former per-layout addition itself drifts up to about 3e-11).
  `node tests/performance-benchmark.js <baseline>` repeats this on seeded
  games against any baseline from 53555e7 (2026-11-23) on, when the solver
  modules took their current names, and reports totals and the slowest
  position.
- Firefox, 4,658 positions: expert flags over 100ms fell from 179 of 891 to
  3; guess p90 from 603ms to 4ms. Positions whose exact proof exhausts its
  2,000,000-node budget (about 1% of expert positions, all incomplete) fell
  from 425–1,116ms to 52–113ms for the whole action; that budget case is
  the remaining tail (V8 about 40ns per node). Since 2026-11-02 the proof
  counts layouts instead and has no budget: on 1,736 positions of
  simulated Expert games it took at most 3.7 ms in Node (the node search
  16.4 ms), every one complete.
- Benchmark (V8), expert 806 positions: 24,315ms → 389ms total; slowest
  position 316ms → 3.6ms.
