# Path and choice replay views — implementation notes

Spec: [docs/product/replay.md](../product/replay.md). Index: [AGENTS.md](../../AGENTS.md).

- Path and choice replay views ([Path and choice replay views](../product/replay.md)):
  `#path-view-control` (at the foot of the transport `#replay-controls`)
  exposes separate buttons for the raw every-sample path, numbered raw click
  locations, movement speed, click speed, game progress, and less
  useful—never a dropdown. Pressing the lit one stores `pathView: 'off'`
  (2026-10-21; until then an "off" button did).
  The replay is scrubbed by time: `replayTimeMs` is a moment on the trace
  clock, and `replayTimeline(events)` (pure, in the MOMENTS section of
  `game/replay-model.js`, frozen by `tests/path-replay-test.js`) holds the
  sorted decision times, the game clock's start (the finishing decision's
  `t - evaluation.atMs`), the slider span (`REPLAY_LEAD_IN_MS` before the
  first action, to the last action), and the button and layout events.
  `currentReplayTimeline()` caches it per `trace` object. `replayStep` =
  `replayActionsDone(timeline, replayTimeMs)` and `replayEnabled`
  (step < N) are derived. `showReplayTime` clamps the moment; crossing an
  action repaints through `renderPathView` (and, with analysis on, starts
  the solver precompute when the frames are first entered), while a moment
  between the same two actions only runs `renderReplayMoment` (slider,
  status, pressed squares, pointer, counters). `setReplayTime`, every user
  move, ends any hover preview, stops playback, and remembers through
  `moveReplayTime`; `setReplayStep(k)` jumps to
  `replayActionMoment(timeline, k)` (1 ms before action k,
  `REPLAY_BEFORE_ACTION_MS`); `showReplayStep(k)` paints a restored or
  just-finished game's first view without remembering.
  `previewReplayTime`, the live perf charts' hover (axis mapped by
  `replayTimeAtClockMs`), shows a moment without saving it and holds the
  one it replaced in `replayPreviewReturnTime` (null when no preview runs),
  which `endReplayPreview` shows again. `rememberReplayPosition` stores the
  step shown, writing only when it changed. `replayPreviousMoment` /
  `replayNextMoment` serve the ‹ › buttons and arrow keys, the slider's own
  keydown included (its own arrows would move one of its 10,000
  positions). `renderReplaySlider` owns range/ticks/thumb/buttons/status;
  `renderReplayFrame` paints a frame. Any path mode combines with the shown
  pre-action board and is truncated at the next action's input without
  changing its full-game color scale.
  The moment's own layer: `paintReplayPressed` swaps `hidden` for
  `pressed` in the painted classes (`replayPaintedClasses`) of the squares
  `replayPressedAt` returns, which mirrors `pressAt` in `game/controls.js`
  from the last `ldown`/`lup`/`left-release-unseen`/`left-release-refused`, later `rdown`s (a
  chord), and cursor samples
  mapped with `layoutCellAt`; when no button is held, `renderReplayMoment`
  applies the recorded mouseover style (`replayHoverStyleOf(trace.inputControls)`,
  defaulting legacy `actOnPress` traces without `hoverStyle` to `'depress'`) at
  `replayHoverCellAt` through `BoardUI.applyHover`. A sample moves a held press only once one maps
  away from where the press itself maps, since the layout mapping and the
  browser's hit test disagree by a sub-pixel on 0.26% of recorded clicks.
  `paintReplayPointer` places `#replay-pointer` (a board child,
  pointer-events none, above the path canvas) at `replayPointerAt`'s
  board-box fractions. `paintReplayCounters` sets the LCDs and face from
  the frame's flag count and `replayClockMs`; `paintFinishedCounters`
  restores the finished game's (`finish()` writes the exact final second,
  since the live interval ticks every 200 ms). With
  `settings.replayAnalysis` off, `renderReplayFrame` paints
  `replayPlainFrameModel(position)` and draws no callouts, Mentation, path
  canvas, or legend (`buildPathOverlay` returns early), and
  `renderPathViewControls` hides the analysis rows and the panel.
  `#replay-mentation-panel` is the first child of `#game-sidebar` at a fixed
  height (`flex-shrink: 0`: the docked sidebar is a height-capped flex
  column) with its calibration block sticky at its foot;
  `renderReplayEndMentation` fills it at the finished board, and a hover
  preview skips `renderReplayMentation`, so the charts under it never move
  while previewing; `setReplayTime` repaints when it keeps a previewed
  moment. `tests/replay-moment-browser-check.js` plays a game with real
  mouse input and compares the live board at every hover and press with the
  replay at the same trace moment.
  `renderPathOverlay` builds `#path-canvas` (absolute over `#board`,
  pointer-events none) and a `lastPathState` snapshot from the just-finished
  RAM trace; `paintPathCanvas` repaints from that state so legend hovers can
  spotlight without rebuilding anything. Continuous parameters get binned
  interpretive legends (`appendPathBinLegend` + pure `pathValueBins` /
  `pathBinIndex`): one chip per color class with its exact interval;
  chip hover spotlights those segments, and board mousemove hit-tests
  segments (`pathSegmentAtPoint`, listener on `#board` so the canvas stays
  input-inert) to show a `.path-tooltip` with the exact value and light the
  matching chip. Speed colors use `pathDisplayRange`'s Tukey-trimmed local
  range; a constant range renders its one real value instead of fabricated
  endpoints. `pathPointMapper` walks layout events so each point maps through
  its geometry at trace time. `renderPathOverlay` takes each sample's
  travel once (`sampleTravelPx` over `liveMergedObservations()`; the
  restored trace carries its merged observations as the live one does),
  and movement speed (`pathSegments`) and `pathRoughSegments`' pace divide
  it by the step's time. Sampling gaps ≥300ms (`pathTraceGaps`) draw as
  dashed connectors; those whose endpoints are ≥40px apart
  (`distancePx`, the straight distance, not travel) are 'away'
  (off-window) and get an on-path duration label. `pathClickActions` joins
  raw inputs to decision frames by exact event time, so click markers color
  chords (green) apart from plain left releases (blue) and right presses
  (red). Less-useful segments derive from decision mistake evidence and
  include the preceding/following useful boundary actions plus per-segment
  duration labels.
  Review mode
  paints each decision event's saved pre-action position into the real board
  DOM, marks measured choices and selection, and restores the exact finished
  markup on exit. It adds a time slider (`#replay-slider`, whole-number
  positions 0 to `REPLAY_SLIDER_POSITIONS` mapped onto the time line by
  `replaySliderPosition`/`replaySliderTime` in `game/replay-model.js`,
  because Chromium rounds a range input's value to 15 significant digits
  and a fractional end then fell short; positions 0 and the maximum stand
  for the exact start and last action only, so the thumb is at an end only
  when the board is; a
  notch per action moment, labels at whole game-clock seconds from
  `replayScaleLabels`) with the game clock in a label riding above its
  thumb (`#replay-slider-value`, `--thumb` 0–1), plus six
  independent overlay toggles
  (`#replay-overlay-control`, `replayOverlays`; moves + mines default on).
  Architecture (2026-09-04 review): everything review mode can draw is one
  table, `REPLAY_ENCODINGS` (PATH REPLAY: COMPUTATION span) — key → color,
  legend swatch form, complete legend wording. `applyReplayEncodingColors`
  publishes each color as `--replay-<key>` on `:root`; `style.css` reads
  only those variables for the `.cell.replay-<key>` rules; the canvas
  painter reads `REPLAY_ENCODINGS.<key>.color`; the legend renders the
  wording verbatim. A color or meaning changes in exactly one place.
  Per frame, `replayFrameModel(evaluation, solver, overlays)` (pure, DOM-free,
  frozen by `tests/path-replay-test.js`) returns per-cell
  `{revealed, adjacent, flagged, marks: Set<key>, badge}` plus
  `triggerCell`, `choiceCount`, `solverState` ('off' | 'exact' | 'bounded');
  `paintReplayFrame` only turns keys into classes and badges.
  `replayLegendRows(overlays)`, `replayMomentStatus(timeline, timeMs)`, and
  `replayMentationExplanation(step, count, evaluation, solver)` (which uses
  `replayExplainTargetProof` to identify the exact 1-number counting, 2-number
  overlap, or multi-clue witness numbers proving a square or missed safe
  square) are the pure legend/status/mentation models;
  `replayTheoryOfMind` judges an aim slip from `replayClickInTarget`, the
  decision event's own `x`/`y` (copied from its deciding button event) in
  cell units from the target square, and refuses a decision without one;
  movement samples (`replayCursorInBoardCells`) feed only the approach
  measures (departure, hover, path ratio, drift), since the last sample can
  lag the press or release;
  `appendReplayLegend` / `renderReplayStatus` / `renderReplayMentation`
  render them (`pathLegendSwatch` draws one swatch per form: line, dot,
  ring, dashed, dashed-thin, fill, flag, badge, crosshair, leader; witness
  clues carry `.replay-witness` on the board). The card names its game by
  `duringGameSourceId` (the finished game whose trace the page holds), not
  `renderedResult`, which High scores moves to the latest win while the
  replay stays; section 4 and the section-5 ratings (`endedAt:step` keys)
  both use it, and a card with none throws. Mentation section 4
  (next-move readout) comes from `nextMoveReadoutFor(endedAt, onReply)`,
  which lazily starts one
  `mind-map-worker.js` on the game page and posts
  `{ action: 'next-move', requestId, endedAt, database }`; the worker
  (`nextMoveReadoutOf`) takes the board key from the stored trace's `mode`,
  replays traced records of that key that ended before the replayed game
  started (its record's `endedAt - timeMs`) newest first through
  `NextMove.gameRows` (25 traces per IndexedDB transaction; rows of the last
  finished request's games cached, each request keeping the map it started
  with so overlapping requests never drop each other's rows) until `NextMove.POSITION_CAP`, fits with
  `NextMove.fit` (`NextMove.fitSplit`: the logit on the window's earlier
  80% of games, the outside model on the later games that started at or
  after the last logit game ended), and replies `status` `'ready'` (`fit`, per-row `readout`),
  `'not-ready'`, or `'other-board'`, or `error` with its stack, which the page
  shows in the section and raises to the error bar. A reply for a game no
  longer shown is dropped; a worker load failure stays recorded so later
  requests show it. `replayNextMoveSection` joins the shown decision to a
  readout row by the index in `trace.events` of the decision's board input
  (`boardInputIndexBefore`, shared with live capture; input times are
  `performance.now()` values with no uniqueness guarantee), and every row
  joins exactly one decision event on all 6,774 traced Standard games; `NEXT_MOVE_GROUP_WORDS` maps the
  model's feature groups to player words and throws on an unmapped one. The
  reply replaces only that section, so a note being typed keeps focus.
  Verified in Firefox on the test origin against `NextMove` in Node with
  real games (ranks and percentages equal; Expert with a full window shows
  the readout 7.2 s after page load), by `tests/next-move-test.js`, and by
  `tests/next-move-readout-browser-check.js` (synthetic earlier games plus
  games played in the page, plus a traced game ending while the replayed one
  was open, which the fit leaves out; every table cell, the rank and fit lines, and
  the first-click and not-enough-games states equal `NextMove` in Node).
  Solver layers come from `replaySolverRead` (`Odds.analyzeView`'s exact
  counts and its structure's facts, every position measured since
  2026-11-02; until then bounded `GuardianAngel.proveFacts` facts and no
  percentages over budget, the legend saying so; a solver exception
  propagates — never shown as "too complex"), cached per decision
  index in `replaySolverCache`. `scheduleReplayPrecompute` fills that cache
  for every frame in 8 ms `setTimeout(0)` slices as soon as review mode is
  on (cancelled by `cancelReplayPrecompute` on toggle-off and new board), so
  slider scrubbing never waits on a count.
  Solver deductions draw as dashed inner rings via `::after` (their own
  visual channel) while player-action marks stay on `box-shadow`, so both
  can coexist on one square. Encoding keys: `safe` (dashed green; flagged
  too — a dashed safe ring around a flag exposes a provably wrong flag),
  `chord-now` (dashed blue) with `chord-open` pale-green fill on the cells it
  opens, `mark-mine` (mini flag `.replay-flag-hint` on unflagged proven
  mines), `chord-after-marks` (dashed teal, combos opening ≥ 2 cells, also
  filling their opens) and `chord-after-marks-single` (thin 1 px dashed
  teal, the dominated 1-cell combo, no fill) — `replayMoveOptions` finds
  both chord kinds; `mine` (dashed red, the cell's own flag/mine glyph dimmed
  via `.cell.replay-mine > svg` so the hint stays full strength); `prob`
  (bottom-right `.replay-prob` badge, suppressed on a proven cell whose
  ring already states 0/100 — fact 1 with `mines` on, fact 2 with `moves`
  on); `choice` (solid purple inset ring, same hue as the group labels —
  it was a second green before, indistinguishable from `safe`); `trigger`
  (gold ring on `evaluation.triggerCell` for chords, the single selected
  cell otherwise) and `selected` (translucent gold wash via background-image
  + `color-mix`, stacking over the chord-open background-color).
  Canvas layers up to the shown moment: `pointless`/`purposeful` (hollow
  numbered rings, orange/black, `drawRingMarker`, so the glyph under the
  click spot stays readable), `movement` underlay (deep pink;
  `pathRoughSegments`: crawling under ¼ of the game's median moving pace or
  a >135° reversal), and the gold `crosshair` with a white action-kind pill
  centered just above the arms (never over the acted square; clamped to the
  canvas). The canvas survives path-off while review mode is active so
  those layers keep rendering. `pathChoiceAreas` groups uncertain
  reasonable choices into connected groups (legend: "connected group of
  uncertain choices"); `#replay-choice-areas` draws
  leaders (`--replay-area`) to side labels with non-misleading mine risk and
  cell count, choosing left or right to avoid the result summary/viewport
  edge. Sidebar `#scores-nav` holds see scores alone. The view toggles end
  the transport: `#replay-overlay-control` (grid row 4, headed `Overlays`) and
  `#path-view-control` (row 5, headed `Path`), each a full-width wrapping flex
  row headed by a `.path-view-heading` (with full descriptive `aria-label` on
  each group and `padding-inline: 4px` on toggle buttons so both rows stay
  single-line in ~550 px flanks), the pressed state in `aria-pressed`;
  `renderPathViewControls` hides the transport, and the toggles with it,
  while no finished board is shown. Until 2026-10-21 they sat in `#review-options`,
  an auto popover headed Overlays opened by `#review-options-button` in
  `#scores-nav` (inline at the end of the Game details popover when
  compact), whose open state `panels.reviewOptions` saved; `knownMembers` keeps
  that stored member out of RAM now. Until that morning `#review-display` followed them
  there, the report-scope select and `RESULT_SECTION_GROUPS` rendered by
  `renderReviewDisplay` as copies of the settings page's.
  The transport `#replay-controls` (2026-10-20) is inside `#game-area`
  right after `#game-frame`, so it moves with the board's saved
  translation: a five-column grid whose width is
  `min(var(--stage-width, 100vw), max(340px, var(--board-frame-width, 340px)))`
  (`syncReplayBounds` sets both variables directly on `#replay-controls`),
  the slider wrap spanning row 1, the buttons
  `#replay-first`, `#replay-prev`, `#replay-play`, `#replay-next`, and
  `#replay-last` (inline SVG icons; `aria-label` and `title` name each) in
  row 2, `#replay-status` spanning row 3, `#replay-analysis-control` in row
  4, and the analysis rows (overlays, path, Mentation) in rows 5–7. The former `#replay-review`
  disclosure and its remembered `settings.panels.replay` are removed
  (`knownMembers` in `settings-core.js` keeps the stored member out of RAM). Keyboard
  replay shortcuts apply while `replayControls.checkVisibility()`.
  Playback ("PATH REPLAY: PLAYBACK" in `game/replay-view.js`): `setReplayTime`, the
  entry point of every user move, clears `replayPreviewReturnTime`, calls
  `stopReplayPlayback`, and then `moveReplayTime`. The first
  `previewReplayTime` of a hover stops playback too. Play runs
  `advanceReplayPlayback` once per animation frame, adding the real time
  since the last frame to `replayTimeMs`, until the finished board. The play
  button toggles `.playing`, which swaps its play and pause icons, and its
  label and title; Play at the end first moves to the slider's start, and
  Play during a hover preview drops the held position, playing on from the
  moment shown. `newGame` calls `stopReplayPlayback` before clearing
  `replayEnabled`, `replayTimeMs`, the pointer, and
  `replayPreviewReturnTime`.
