'use strict';

// The raw input trace: each game's cursor samples, button events, and board
// layout, saved per game as the measurement ground truth.

//-------RAW INPUT TRACE (full per-game cursor and click stream)-------

// Decided 2026-08-20 (docs/product/storage-and-history.md "Raw input
// traces"): every finished game keeps its sampled input stream — cursor
// samples, button events, board geometry — as the ground truth behind all
// motion metrics. Scalar record
// fields summarize; the trace is what lets any future metric be computed
// over past games too. Traces live in their own store, keyed by endedAt
// exactly like the history records; only the active trace stays in RAM.
//
// A trace runs from board creation (newGame) to finish. Pre-first-click
// movement is warmup and is real data, so sampling covers 'ready' as well
// as 'playing'; post-game movement belongs to no game and is not captured.
// Timestamps are ms relative to the trace's start (startedAt holds the
// absolute epoch ms). layout events snapshot the board's bounding rect,
// re-recorded on scroll, resize, and zoom, so every (x,y) sample stays
// mappable to a board cell forever.

let trace = null;

function currentInputControls() {
  return {
    leftClickFlags: Boolean(settings && settings.leftClickFlags),
    actOnPress: Boolean(settings && settings.actOnPress),
    ctrlChord: Boolean(settings && settings.ctrlChord),
    recoverEarlyMineMarkings: Boolean(settings && settings.recoverEarlyMineMarkings),
    recoverEarlyChords: Boolean(settings && settings.recoverEarlyChords),
    hoverStyle: (settings && settings.hoverStyle) || 'off',
  };
}

function beginTrace() {
  trace = {
    startedAt: Date.now(),
    t0: performance.now(),
    sourceT: [], sampleTrusted: [],
    t: [], x: [], y: [],
    mergedSample: [], mergedX: [], mergedY: [], mergedSourceT: [], mergedTrusted: [],
    initialPageState: tracePageState(),
    environment: observedEnvironment(),
    inputControls: currentInputControls(),
    events: [],
  };
  recordLayout();
  // Fresh series and an immediate first sample: the previous game's final
  // values and sparklines must not stay over a running trace.
  beginTraceMetricsSeries();
  takeMetricsSample();
}

// trace is null between script load and the first newGame() (init() awaits
// IndexedDB first), and gameState is born 'ready' — so a mousemove in that
// window must not count as tracing.
function tracing() {
  return trace !== null && (gameState === 'ready' || gameState === 'playing');
}

// Event.timeStamp is browser event creation time, not a hardware timestamp.
// Keep it separate from handler receipt time, including negative source times
// when an event was created before this trace began and delivered afterwards.
function traceEventSource(event) {
  if (!Number.isFinite(event.timeStamp)) {
    throw new Error('Input trace: invalid timestamp for ' + event.type);
  }
  return {
    sourceT: event.timeStamp - trace.t0,
    sourceType: event.type,
    isTrusted: event.isTrusted,
  };
}

// How many cursor observations (samples plus the merged ones they replaced,
// which is their order of receipt) the trace has received. Every trace event
// records it as cursorObservationsBefore: it places the event against
// movement received at its own instant, which receipt times cannot order
// (wander, feints and queued clicks in game/trace-metrics.js).
function cursorObservationsReceived() {
  return trace.t.length + trace.mergedSample.length;
}

function tracePageState() {
  return { visibilityState: document.visibilityState, hasFocus: document.hasFocus() };
}

function tracePageEvent(event) {
  if (!tracing()) return;
  trace.events.push({
    t: performance.now() - trace.t0,
    kind: 'page-state',
    ...traceEventSource(event),
    ...tracePageState(),
    ...((event.type === 'pagehide' || event.type === 'pageshow')
      ? { persisted: event.persisted } : {}),
    cursorObservationsBefore: cursorObservationsReceived(),
  });
}

// Since 2026-09-26 the action stream's rdown is the board's right press itself
// (earlier it was the context-menu event, which Windows fires on release).
// These independently observed transitions still record every physical right
// press and release, on the board or off it.
function traceRightButton(event) {
  if (!tracing() || event.button !== 2) return;
  recordLayoutIfMoved();
  const t = performance.now() - trace.t0;
  trace.events.push({
    t, kind: event.type === 'mousedown' ? 'right-button-down' : 'right-button-up',
    ...traceEventSource(event),
    x: event.clientX, y: event.clientY,
    buttons: event.buttons,
    index: cellIndexFromEvent(event),
    cursorObservationsBefore: cursorObservationsReceived(),
  });
}

// A left release the page never saw (made outside the window or while
// another had focus): the first later mouse event showing the left button
// up, or a new left press, ends the press at its own time
// (endUnseenLeftRelease in game/controls.js). The press was held through
// every event before it.
function traceUnseenLeftRelease(event) {
  if (!tracing()) return;
  trace.events.push({
    t: performance.now() - trace.t0,
    kind: 'left-release-unseen',
    ...traceEventSource(event),
    buttons: event.buttons,
    cursorObservationsBefore: cursorObservationsReceived(),
  });
}

function traceUnseenRightRelease(event) {
  if (!tracing()) return;
  trace.events.push({
    t: performance.now() - trace.t0,
    kind: 'right-release-unseen',
    ...traceEventSource(event),
    buttons: event.buttons,
    cursorObservationsBefore: cursorObservationsReceived(),
  });
}

function liveMergedObservations() {
  return { sample: trace.mergedSample, x: trace.mergedX, y: trace.mergedY };
}

function traceMove(event) {
  const t = performance.now() - trace.t0;
  const source = traceEventSource(event);
  // At the precision the stored trace keeps (Float32Array), so the live charts,
  // the record's path, and a restored trace all add the same coordinates.
  const x = Math.fround(event.clientX);
  const y = Math.fround(event.clientY);
  const last = trace.t.length - 1;
  if (last >= 0 && trace.t[last] === t) {
    // Samples need strictly increasing receipt times, so the latest of the
    // observations received at one instant is the sample. The ones it
    // replaces are kept beside the samples, in order, with the sample's
    // index: the cursor traveled through them (sampleTravelPx).
    trace.mergedSample.push(last);
    trace.mergedX.push(trace.x[last]);
    trace.mergedY.push(trace.y[last]);
    trace.mergedSourceT.push(trace.sourceT[last]);
    trace.mergedTrusted.push(trace.sampleTrusted[last]);
    trace.x[last] = x;
    trace.y[last] = y;
    trace.sourceT[last] = source.sourceT;
    trace.sampleTrusted[last] = source.isTrusted;
  } else {
    trace.t.push(t);
    trace.x.push(x);
    trace.y.push(y);
    trace.sourceT.push(source.sourceT);
    trace.sampleTrusted.push(source.isTrusted);
  }
  scheduleMetricsUpdate({ trace: true });
}

// Board geometry snapshot: with the rect, the board's dimensions, and the
// cell size the grid is drawn at, any sample (x,y) maps to a cell index
// offline (board-grid.js), whatever the browser rounded the bevel to.
function recordLayout() {
  const rect = boardElement.getBoundingClientRect();
  trace.events.push({
    t: performance.now() - trace.t0,
    kind: 'layout',
    left: rect.left, top: rect.top, width: rect.width, height: rect.height,
    boardWidth: config.width, boardHeight: config.height, cellSize: settings.cellSize,
    cursorObservationsBefore: cursorObservationsReceived(),
  });
  scheduleMetricsUpdate({ trace: true });
}

// The board also moves when content around it appears or disappears —
// a docked column or the mode options row showing or hiding — and no
// scroll, resize, or zoom event fires then. Rather than enumerating movers, the recorder compares the
// live rect to the last recorded one wherever the trace is already
// touched: before every button event (clicks always map exactly) and after
// ResizeObserver schedules a layout pass for a real geometry change.
function recordLayoutIfMoved() {
  if (!tracing()) return;
  let last = null;
  for (let i = trace.events.length - 1; i >= 0; i--) {
    if (trace.events[i].kind === 'layout') {
      last = trace.events[i];
      break;
    }
  }
  const rect = boardElement.getBoundingClientRect();
  if (last !== null && rect.left === last.left && rect.top === last.top
      && rect.width === last.width && rect.height === last.height) return;
  recordLayout();
}

// kind: 'ldown' | 'lup' | 'rdown' | 'rup' | 'kdown'. index is the board cell
// the event hit, or null (a release off the cells while the button was down).
// Scan shield relabels a refused reveal 'left-release-refused',
// 'right-release-refused', 'left-press-refused', or 'right-press-refused'
// (game/controls.js).
// `actedOnDown: true` marks a press that acted immediately (`actOnPress`,
// swapped-mode left-flag, or Ctrl-chord); `actsOnRelease: true` marks a right
// press that begins a swapped-mode reveal-on-release gesture.
// `flagGesture: true`, `openGesture: true`, and `chordGesture: true` declare
// explicit single-role semantics so offline replay needs no external mode state.
function traceEvent(kind, event, index) {
  recordLayoutIfMoved();
  const logged = {
    t: performance.now() - trace.t0,
    atMs: gameState === 'playing' ? elapsedMs() : 0,
    kind: kind,
    ...traceEventSource(event),
    buttons: event.buttons,
    x: event.clientX,
    y: event.clientY,
    index: index,
    cursorObservationsBefore: cursorObservationsReceived(),
  };
  trace.events.push(logged);
  scheduleMetricsUpdate({ trace: true });
  return logged;
}

function traceKeyChordEvent(event, index, clientX, clientY) {
  recordLayoutIfMoved();
  const logged = {
    t: performance.now() - trace.t0,
    atMs: gameState === 'playing' ? elapsedMs() : 0,
    kind: 'kdown',
    key: event.key,
    actedOnDown: true,
    chordGesture: true,
    ...traceEventSource(event),
    x: clientX,
    y: clientY,
    index: index,
    cursorObservationsBefore: cursorObservationsReceived(),
  };
  trace.events.push(logged);
  scheduleMetricsUpdate({ trace: true });
  return logged;
}

function inputEventActed(event) {
  return event.kind === 'lup'
    || event.kind === 'rup'
    || event.kind === 'kdown'
    || (event.kind === 'rdown' && event.actsOnRelease !== true && event.flagOnRelease !== true)
    || (event.kind === 'ldown' && event.actedOnDown === true);
}

// The input an accepted board action answers: the latest acting board input on
// a cell before events[end] (its index in events). The replay's next-move
// readout finds a decision's input with it too.
function boardInputIndexBefore(events, end) {
  for (let i = end - 1; i >= 0; i--) {
    const event = events[i];
    if (inputEventActed(event) && event.index !== null) return i;
  }
  throw new Error('accepted board action has no input trace event');
}

function latestBoardInput() {
  return trace.events[boardInputIndexBefore(trace.events, trace.events.length)];
}

// Every accepted board action gets one exact pre-action player view, from
// which the game's end judges it. This belongs in the raw trace: it is the
// durable time-aligned source for replay and later decision analysis, while
// the game record keeps only the reportable mistake subset.
function traceDecision(evaluation) {
  if (!tracing()) return;
  const input = latestBoardInput();
  evaluation.atMs = input.atMs;
  // No-op report entries deliberately stay compact in scalar history. Their
  // unchanged pre-action board is added only to the raw trace copy needed by
  // replay, never back onto the persisted report object.
  const traceEvaluation = evaluation.position === undefined
    ? { ...evaluation, position: visiblePositionSnapshot() }
    : evaluation;
  // The decision takes its input's place in the cursor stream, as its time.
  trace.events.push({
    t: input.t,
    kind: 'decision',
    x: input.x,
    y: input.y,
    cursorObservationsBefore: input.cursorObservationsBefore,
    evaluation: traceEvaluation,
  });
  scheduleMetricsUpdate({ trace: true });
}

//-------LATE INPUT (how long presses and releases took to reach the game)-------

// An input's delay runs from its browser event time to its handler's: what
// the mouse driver, the desktop, the browser, and a busy page added before
// the game could answer. The latency check's clicks are made inside the
// browser and show none of it. A game was late when its presses or its
// releases, each judged alone since one can be late without the other, go
// over either limit: `medianMs` on the median delay, `slowestTenthMs` on the
// delay from which the slowest tenth starts. Under 10 inputs a tenth is less
// than one input, so none is judged. Why these limits:
// docs/implementation/board-and-layout.md, "Late input".
const LATE_INPUT_LIMITS = Object.freeze({ medianMs: 8, slowestTenthMs: 16, leastInputs: 10 });
const PRESS_KINDS = Object.freeze(['ldown', 'left-press-refused', 'right-button-down']);
const RELEASE_KINDS = Object.freeze(['lup', 'left-release-refused', 'right-button-up']);

// The delays of the player's own inputs of these kinds, smallest first. A
// game saved before 2026-09-26 has no browser event times, so no delays.
function inputDelaysMs(events, kinds) {
  return events.filter((event) => kinds.includes(event.kind) && event.isTrusted === true)
    .map((event) => event.t - event.sourceT)
    .sort((a, b) => a - b);
}

// { name, count, medianMs, slowestTenthMs } for presses and for releases,
// whichever were late.
function lateInputs(events) {
  return [['presses', PRESS_KINDS], ['releases', RELEASE_KINDS]].flatMap(([name, kinds]) => {
    const delays = inputDelaysMs(events, kinds);
    if (delays.length < LATE_INPUT_LIMITS.leastInputs) return [];
    const medianMs = medianOf(delays);
    const slowestTenthMs = delays[delays.length - Math.ceil(delays.length / 10)];
    return medianMs > LATE_INPUT_LIMITS.medianMs || slowestTenthMs > LATE_INPUT_LIMITS.slowestTenthMs
      ? [{ name, count: delays.length, medianMs, slowestTenthMs }] : [];
  });
}

// One line per late kind, or null when the game's input came on time.
function buildLateInputNotice(events) {
  const late = lateInputs(events);
  if (late.length === 0) return null;
  const notice = document.createElement('div');
  notice.className = 'late-input';
  for (const { name, count, medianMs, slowestTenthMs } of late) {
    const line = document.createElement('p');
    line.textContent = 'Late mouse input: this game\u2019s ' + count + ' button ' + name + ' reached it a median '
      + Math.round(medianMs) + ' ms after they were made (limit ' + LATE_INPUT_LIMITS.medianMs
      + '), the slowest tenth after ' + Math.round(slowestTenthMs) + ' ms or more (limit '
      + LATE_INPUT_LIMITS.slowestTenthMs + ').';
    notice.append(line);
  }
  return notice;
}

//-------STORED TRACE-------

// Capture version 2 (2026-10-26) saves each decision's board and square
// lists as strings (positionNumbers in game/evaluation.js). Version 3
// (2026-10-27) keeps the cursor observations a sample replaced (`merged*`)
// in place of how many it replaced (`sampleMergeCount`). Version 4
// (2026-12-15) records each layout's `cellSize`; version 5 (2026-12-15)
// marks a left release the page never saw (`left-release-unseen`); version 6
// (2026-12-15) records each button event's `cursorObservationsBefore`, and
// version 7 (2026-12-15) every event's; version 8 (2026-12-17) keeps the
// release of a click Scan shield refused (`left-release-refused`), which
// earlier traces leave out, so that press stays open until the next one;
// version 9 (2026-12-28) records optional input controls (`inputControls`)
// plus `actedOnDown`/`actsOnRelease`, `rup`, `right-release-*`, and `kdown`.
const TRACE_CAPTURE_VERSION = 9;

// Traces saved before capture version 2 keep their decisions' boards and
// square lists as arrays. Temporary, with stringFormatEvaluation (BACKLOG.md,
// "Board strings: step 2").
function stringFormatTraceEvents(stored) {
  if (stored.captureVersion >= 2) return stored.events;
  return stored.events.map((event) => event.kind === 'decision'
    ? { ...event, evaluation: stringFormatEvaluation(event.evaluation) } : event);
}

// Stored trace: identity fields matching the game record, plus the sample
// arrays as typed arrays (compact; IndexedDB stores them natively). Pending,
// like its record, until the game's evaluation completes
// (completionOf).
function storedTraceOf(record, key) {
  const inputControls = currentInputControls();
  trace.inputControls = inputControls;
  return {
    endedAt: record.endedAt,
    mode: key,
    outcome: record.outcome,
    guardianAngelEnabled: record.guardianAngelEnabled,
    seed: record.seed,
    rngVersion: record.rngVersion,
    boardVersion: record.boardVersion,
    guardianAngelVersion: record.guardianAngelVersion,
    startedAt: trace.startedAt,
    captureVersion: TRACE_CAPTURE_VERSION,
    clock: { timeOriginMs: performance.timeOrigin, traceStartMs: trace.t0 },
    initialPageState: trace.initialPageState,
    environment: trace.environment,
    inputControls: inputControls,
    sampleSourceT: Float64Array.from(trace.sourceT),
    sampleTrusted: Uint8Array.from(trace.sampleTrusted),
    mergedSample: Uint32Array.from(trace.mergedSample),
    mergedX: Float32Array.from(trace.mergedX),
    mergedY: Float32Array.from(trace.mergedY),
    mergedSourceT: Float64Array.from(trace.mergedSourceT),
    mergedTrusted: Uint8Array.from(trace.mergedTrusted),
    metricSampleTimes: [...metricSampleTimes, record.endedAt - trace.startedAt],
    finalBoard: { cells: structuredClone(cells), hitIndices: cellElements.flatMap((el, i) => el.classList.contains('mine-hit') ? [i] : []) },
    sampleT: Float64Array.from(trace.t),
    sampleX: Float32Array.from(trace.x),
    sampleY: Float32Array.from(trace.y),
    events: trace.events,
    evaluationPending: true,
  };
}

// Saves a game's record and its stored trace in one transaction, so neither
// is ever stored without the other. onAborted(reason), when given, runs just
// before storageFailure reports an abort or setup failure.
function storeGame(key, record, stored, onStored, onAborted = undefined) {
  const tx = storageTransaction('game not saved', [RECORD_STORE, TRACE_STORE], 'readwrite');
  tx.oncomplete = onStored;
  tx.onabort = () => {
    const reason = 'game save failed: ' + transactionAbortError(tx);
    if (onAborted !== undefined) onAborted(reason);
    storageFailure(reason);
  };
  try {
    tx.objectStore(RECORD_STORE).put(record, [key, record.endedAt]);
    tx.objectStore(TRACE_STORE).put(stored);
  } catch (failure) {
    tx.oncomplete = null;
    tx.onabort = null;
    const reason = 'game save failed: ' + failure.message;
    try { tx.abort(); } finally {
      if (onAborted !== undefined) onAborted(reason);
      storageFailure(reason);
    }
  }
}

// Saves a pending game's completion and its completed trace in one
// transaction: complete (completionOf) is applied to the stored record, not
// this page's copy, because another tab may have added to it meanwhile.
// onAborted(reason), when given, runs just before storageFailure reports an
// abort or setup failure.
function storeCompletedGame(key, endedAt, complete, stored, onStored, onAborted = undefined) {
  const tx = storageTransaction('game not saved', [RECORD_STORE, TRACE_STORE], 'readwrite');
  tx.oncomplete = onStored;
  tx.onabort = () => {
    const reason = 'game save failed: ' + transactionAbortError(tx);
    if (onAborted !== undefined) onAborted(reason);
    storageFailure(reason);
  };
  try {
    const records = tx.objectStore(RECORD_STORE);
    const request = records.get([key, endedAt]);
    request.onsuccess = () => {
      if (request.result === undefined) throw new Error('game record ' + key + ' ' + endedAt + ' is not stored');
      records.put(complete(request.result), [key, endedAt]);
    };
    tx.objectStore(TRACE_STORE).put(stored);
  } catch (failure) {
    tx.oncomplete = null;
    tx.onabort = null;
    const reason = 'game save failed: ' + failure.message;
    try { tx.abort(); } finally {
      if (onAborted !== undefined) onAborted(reason);
      storageFailure(reason);
    }
  }
}

// The stored trace of the game that ended at endedAt.
function readStoredTrace(endedAt) {
  const tx = storageTransaction('saved trace read failed', TRACE_STORE);
  return new Promise((resolve, reject) => {
    const request = tx.objectStore(TRACE_STORE).get(endedAt);
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error || new Error('saved trace read failed: transaction aborted'));
  });
}
