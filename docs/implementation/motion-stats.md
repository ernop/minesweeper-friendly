# Motion stats — implementation notes

Spec: [docs/product/motion-stats.md](../product/motion-stats.md). Index: [AGENTS.md](../../AGENTS.md).

- Trace metrics ([Motion stats](../product/motion-stats.md)): the pure sections
  between the "TRACE METRICS: COMPUTATION" and "TRACE METRICS: DISPLAY"
  markers (no DOM; Node harnesses extract exactly this span) implement
  the in-page measurement systems over a trace:
  - `computeTraceMetrics` — the biometrics session set, a JS port of
    `analysis/biometrics/extract_features.py`;
  - `traceSegments`, `signedLineDeviation`, `countDirectionFlips` —
    inter-click segmentation ('lup'/'rdown' events end segments; previous
    click point prepended, click point appended, < 5 points skipped) and
    axis-deviation / flip helpers used by Hevelius (deviation is positive
    below a level or downward axis, above an upward one, and left of an
    exactly vertical one; the side comes from the cross product with the
    axis, so vertical movements keep their crossings and offset);
  - `computeHevelius` — the cursor-only Hevelius features per movement
    (FEATURES.md mapping; 100 Hz linear resample, 7 Hz Kaiser-FIR
    (21 taps, beta 3.3953, unity DC gain, replicate padding) speed/acc/
    jerk chain; submovement thresholds 100/500 px/s; documented
    deviation: no Kalman position smoothing, params unpublished);
  - `computeWasteMetrics` — the survey Tier 1/2 measures
    (250 ms pauses, wander ratio over consecutive `lup`/`rdown` click spans
    anchored at each click pair through the samples and merged observations
    received between them, each click placed by its
    `cursorObservationsBefore` (capture version 6; older traces by receipt
    time, over every interleaving of a click's instant, with no wander when
    those give different lengths), so warmup/tail travel stays out and ratio
    stays `>= 1`,
    8 px/90° turnarounds, 300 ms feints (from `clicklessDwellWalk`,
    reported when its fewest and most agree)
    via the layout events' cell mapping: `BoardGrid.cellGrid`
    (`board-grid.js`) finds the grid inside the board's bevel, because
    layout events measure the border box: from the recorded `cellSize`
    (trace capture version 4), or for older layouts the whole-pixel cell
    size the rect implies, refusing one whose border passes an eighth of a
    cell; before 2026-09-26 the border box
    itself was treated as the grid, which put 3.25% of recorded clicks in a
    neighboring cell);
  - `computeClickCadence` — press-to-press click timing over 'ldown' +
    'rdown' events (2026-08-22): gap quartiles (median + IQR/median
    spread), fastest gap, peak presses in a rolling 1 s window, share of
    gaps under 250 ms, share of presses with a cursor sample within
    100 ms before the press;
  - `clicklessDwellWalk` — the clickless dwells feints and queued clicks
    share, walked once per computation by `computeAllTraceMetrics`. Events
    are placed among the samples by their `cursorObservationsBefore`
    (button events from capture version 6, every event from 7): layouts set
    the cell mapping, `lup`/`rdown` click, and other counted events (a left
    press, a page-state change) only fix where uncounted events before them
    fall; decisions are left out (they take their input's time and count
    after later events were logged). An uncounted event received at a
    sample's own instant may fall on either side of it, in its events'
    order. Every allowed order is walked; states (layout, cell, stay start,
    clicked) merge, carrying the fewest and most feints; a stay start stops
    counting once the stay has lasted `FEINT_DWELL_MS` (it then ends as a
    dwell whenever it ends unclicked), so the states number a few per
    sample in that window; the events after a sample are summarized per
    split (last layout, any click), so the work is the samples and events
    times the samples in one `FEINT_DWELL_MS` window (one state throughout
    when every event carries a count, as from capture version 7). Returns those two counts and, per sample, each
    cell over which some order completes a dwell (`{cell, exitT, certain}`,
    `certain` when every path through the sample completes one over that
    cell, whatever sample its stay began at). A
    count that decreases or disagrees with receipt times throws;
  - `computeQueueMetrics(dwellWalk, events)` — each press's possible waits
    (`possibleQueueWaits`: from the latest qualifying dwell back to the
    first certain one, plus none if none is certain); count, share and
    median when no press is queued in some orders only (median when the
    shortest and longest waits give the same value), maximum when a press
    is queued in every order and the certain presses' shortest waits reach
    the longest wait of any press. Exact when every press's wait is
    fixed; when presses' waits vary together it can leave out a measure
    every order agrees on (deciding that would list every combination),
    never report one they disagree on;
  - `computeRecoveryMetrics` (each mistake's input is the last board
    action logged before its decision, as `boardInputIndexBefore` defines
    it, never the last action at or before its time, which a second action
    in the same millisecond would take; excludes right-censored
    runs still above `1.5×` median when the game ends from
    `recoveryActionsMedian` while still counting them in `measuredMistakes` and
    `postMistakeGapRatio`), `computeFittsMetrics`,
    `computeSpatialBias`;
  - `computeAllTraceMetrics` — the combined {bio, hev, waste, cad, queue,
    rec, fitts} object the display consumes (the in-page mousetrap / `psych`
    port was retired on 2026-11-19).
  `game/metric-definitions.js` holds `TRACE_METRIC_GROUPS` (per system: key,
  name, help, displays of {label, help, of, fmt}; series identity is
  metricSeriesKey = group key + label; not everything computed is
  displayed). A display of a game data measurement (cadence spread) is
  `catalogMetricDisplay(id, of)`, its label, help, and format from
  `GameData.metrics` ([measurement catalog](measurement-catalog.md)). `game/motion-stats.js` holds the rest: `metricsSeries` (reset
  by `beginTraceMetricsSeries` from `beginTrace`), `buildSparkline(tMs,
  values, size)` with the SPARK_LARGE geometry from `game/charts.js`,
  and `buildMetricRow` and `buildMetricsGroupHead` (each label is a
  `chartHelpButton(help, label)`, so the label text is the help trigger;
  headings without help, the Fitts curve and spatial grid, stay plain
  text); values pass through `displayableNumber` in `game/charts.js`
  (undefined and NaN both render as the en dash). Live: `scheduleMetricsUpdate` invalidates from trace mutations
  (`game/input-trace.js`) and the active game's clock (`game/play.js`,
  `game/controls.js`). One trailing task coalesces input bursts (250ms
  minimum sample spacing) and takes a sample (`takeMetricsSample`: the time
  goes on `metricSampleTimes`); it never polls while idle. Sampling runs
  with the section open or closed, because `storedTraceOf` stores the
  sample times. Only while the section is open does
  `renderLiveTraceMetrics` send the reports worker a `live-trace` job: at
  most one in flight, carrying the samples, merged observations, events,
  and sample times added since the previous job, so the first job after the
  section opens catches up on every sample time taken while it was closed
  (since 2026-11-03; until then every sample was sent and computed, open or
  closed). The worker returns the metrics at each sample time
  (`liveMetricsAt`); the reply appends them to `metricsSeries`, sets
  `lastLiveMetrics`, and calls `renderMotionStats`.
  `createTraceMetricComputer` in the worker recomputes `hev` only when
  its inputs through the latest click change: the events up to and
  including that click (by position in `events`), the samples at or before
  its instant, or the coordinates of the last such sample (a later
  observation at its instant replaces it). `liveMetricsAt` reuses the latest value,
  deriving `traceSilenceRatio` from the new duration, only while the
  samples, events, and merged observations it covered are unchanged; a
  replaced sample adds a merged observation and no sample. The worker keeps
  the live game's per-sample cursor travel (`liveTravel`): a job measures
  travel only for the samples it sent, from the first one it replaced
  (`sampleTravelPx`'s `kept` argument copies the rest), and a job that only
  moves the clock measures none (`tests/analysis-worker-test.js` counts the
  samples measured).
  The section: `initMotionStats` (from `init`, before the first board)
  builds it with `buildStatSection('motionStats', 'motion stats')` into
  `#motion-stats`, after `#result-ranks`; the title toggles
  `settings.panels.motionStats` and re-renders. `renderMotionStats` draws
  nothing while the section is closed. Open, it shows `finalMotion` once a
  finished game's final measurement is in, else `lastLiveMetrics` while
  tracing or on a just-finished board, else "No game in progress." A new
  trace keeps the previous rows until its first reply, so that line shows
  only before a page's first sample. The rows (`.motion-chart`, grouped
  per `TRACE_METRIC_GROUPS` entry) are built once and then updated in
  place through each row's `updateMetrics`; the Fitts curve and spatial
  bias grid are rebuilt only when `finalMotion` changes.
  Game-end transition: `lose` paints the mine-hit board and dead face,
  while `checkWin` paints only the cool face (the board and mine counter
  keep the player's own flags); both
  then use `reportResultAfterPaint`, which renders nothing in the ending
  input's task. After one requestAnimationFrame + timer paint boundary
  (`afterNextPaint`), `showPendingResultShell` renders the outcome, exact
  final time, and loading status (ending with the same `syncBoardLayout`
  renderResult uses, so the shell's first frame is placed correctly); a second
  boundary precedes `flushPendingResult`, which shows the shell first if an
  earlier flush arrived inside the window.
  `reportResult` then persists the captured primary facts and dispatches
  analysis. The worker reply supplies metrics before asynchronous report
  presentation replaces that shell, if its view is still current. The game-end timestamp is captured before
  deferral. A 250ms fallback covers throttled frames, while the next
  pointer/key input, `newGame`, hidden-visibility, and pagehide all flush
  pending finalization before mutable game state can change or the page can
  unload with an unsaved record. Final:
  the finished-game worker computes
  `computeAllTraceMetrics` with wall time endedAt - trace.startedAt (the
  stored trace's definition); `reportResult` sets `finalMotion` {gameId,
  metrics, spatial, sampleTimes, series: null} before rendering the result.
  The series waits for the open section: `renderMotionStats` then calls
  `requestFinalMotionSeries`, whose `motion-series` job computes the values
  at the game's sample times from the game the worker holds
  (`metricSeriesAt`), and appends the whole-trace values as the last point.
  A restored game's `finalMotion` works the same way. `newGame` nulls
  `finalMotion` with `renderedResult`.
  Verification (all checked in under tests/, all extract the computation
  span by its markers):
  - `tests/metrics-biometrics-parity.js` — vs the checked-in Python
    output (`synthetic-features.json`), tolerance 1e-9, on the two games
    `analysis/biometrics/make_synthetic_trace.py` writes: the second
    repeats the first as capture version 3 with merged observations, so
    the path and the bouts' path and speeds (`strokeMetrics` and
    `stroke_features` both read `sampleTravelPx`'s travel) are compared
    through them;
  - `tests/metrics-hevelius-test.js` — known-answer constructed
    movements (no runnable Hevelius reference exists; note: the 7 Hz
    FIR's side lobes legitimately overshoot ~1.5% at moving-to-still
    step edges, so exact-value tests must end movements at the click);
  - `tests/metrics-cadence-test.js` — known-answer press sequences for
    the click-cadence metrics (gap quartiles, peak window, moving-press
    share, not-measurable cases);
  - `tests/metrics-queue-recovery-test.js` — known-answer traces for
    `computeQueueMetrics` (the feint-rule dwell registry, leave-to-click
    waits) and `computeRecoveryMetrics` (median-gap baseline,
    post-mistake gap ratio, recovery-action counts, a second action in the
    mistake's millisecond);
  - `tests/dwell-order-test.js` — feints and queued clicks on 4,000 small
    random traces (layouts, presses and clicks at a sample's instant,
    merged observations, page-state events; no counts, button counts, or
    every event's), each checked against every order its times and counts
    allow (the walk's fewest and most feints, each cell and exit some order
    completes a dwell at and whether every order does; feints exactly; a
    queue measure never wrong, and the ones left out though the orders
    agree are counted); a counted press fixing a layout's side; forty click
    ties at two states; 20,000 alternating layout ties 16 ms apart, 1,000
    of them 1 ms apart (300 samples per window), and 20,000 events tied at
    one sample, each inside its time limit;
  - `tests/metrics-fitts-spatial-test.js` — known-answer traces for
    `computeFittsMetrics` (ID, MT, throughput, the 8px minimum) and
    `computeSpatialBias` (Theil–Sen distance fit, per-region residual
    medians);
  If any implementation's definitions change, change its counterpart and
  rerun. `tests/metrics-updates-test.js` checks scheduler coalescing, elapsed
  caching, visibility, and the absence of idle work;
  `tests/metrics-updates-test.html` checks the open section's real DOM
  identity, focus, scroll, idle mutations, and game lifecycle; it runs only
  on the test origin and closes the play span its clock opens.
  Node-harness caution: the music sampler's setInterval keeps a bare
  `node` process alive — full-game harnesses must wrap global.setInterval
  to `.unref()` the handle (or extract only the computation section).

- Hevelius event metadata uses a single sweep through events and
  nonoverlapping movement segments: O(E+C) preparation for E events/C clicks,
  instead of rescanning every event prefix per segment. Each movement takes
  the events through its own click by position (`traceSegments` records
  `clickIndex`), so a press or layout logged after the click at its instant
  belongs to the next movement (by time, the next press overwrote the
  movement's own press and moved its verification time). Kinematic and entropy
  computations retain their definitions and costs. `createTraceMetricComputer`
  scans new events once and caches completed-segment systems until their
  inputs at or before the latest click change. Restore uses typed-array views and advancing event/sample
  cursors, then projects only display series in the worker. It still calculates
  whole-prefix measurements at stored sample times; this is not a claim of
  linear total trace reconstruction. `tests/trace-segment-sweep-test.js` (with
  presses and layouts logged at a click's own instant) and
  `tests/trace-metric-cache-test.js` check independent window/caching parity.
- Live requests have one job in flight and transfer only trace deltas; idle
  elapsed updates reuse computed input features in the worker. Final time is appended to
  the stored sample schedule before dispatch. The spatial-bias fitter uses
  the same exact `trend-fit.js` algorithm as all other trend lines.
