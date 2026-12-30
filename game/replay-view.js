'use strict';

// Path and choice replay on the page: controls, slider, frame rendering,
// the path canvas, tooltips, and legends.

//-------PATH REPLAY: DISPLAY-------

// The just-finished trace remains in RAM until the next board. Its decision
// events are also persisted in the trace store, preserving exact player-view
// positions and measured choices for future historical analysis.
// The replay transport sits under the board whenever a finished game is
// shown. Its position `replayTimeMs` is a moment on the trace clock
// (replayTimeline in game/replay-model.js); `replayStep` counts the actions
// done by then: 0 … N−1 show the board the player faced before action
// step + 1, N is the finished board itself. `replayEnabled` (step < N) is
// derived from that position.
let replayEnabled = false;
let pathCanvas = null;
let pathResizeObserver = null;
let replayFinishedCells = null;
let replayStep = 0;
let replayTimeMs = 0;
// The position a hover preview replaced (previewReplayTime), null when none
// runs.
let replayPreviewReturnTime = null;
// The trace the cached time line was built from, and that time line.
let replayTimelineTrace = null;
let replayTimelineCache = null;
// The time line the slider's ticks and labels were drawn for.
let replaySliderTimeline = null;
// The shown frame's square classes as painted, before any press, and the
// squares a held button shows pressed over them.
let replayPaintedClasses = [];
let replayPressedCells = [];
let replayHoverState = null;
let replayPointer = null;
// The board overlays are saved with the player's settings, like the path
// view. The solver layers that show the logically deducible state of the
// shown board (available moves, forced mines) start on: seeing what was
// provable at each moment is the point of review (requested 2026-08-30
// late evening).
// Solver reads per decision index for the current trace (cleared on a new
// board); enumeration can take milliseconds, and slider scrubbing revisits
// the same frames constantly.
const replaySolverCache = new Map();
// Interpretive-legend hover state: which legend bin is spotlighted, and the
// cached geometry the canvas repaint + pointer hit tests read.
let pathHighlightBin = -1;
let lastPathState = null;
let pathTooltipEl = null;
const pathViewControl = document.getElementById('path-view-control');
const pathViewButtons = [...pathViewControl.querySelectorAll('[data-path-view]')];
const pathViewLegend = document.getElementById('path-view-legend');
const replayControls = document.getElementById('replay-controls');
const replayFirst = document.getElementById('replay-first');
const replayLast = document.getElementById('replay-last');
const replayPrevious = document.getElementById('replay-prev');
const replayPlay = document.getElementById('replay-play');
const replayNext = document.getElementById('replay-next');
const replayStatus = document.getElementById('replay-status');
const replaySlider = document.getElementById('replay-slider');
const replaySliderScale = document.getElementById('replay-slider-scale');
const replaySliderValue = document.getElementById('replay-slider-value');
const replayOverlayControl = document.getElementById('replay-overlay-control');
const replayOverlayButtons =
  [...replayOverlayControl.querySelectorAll('[data-replay-overlay]')];
const replayMentation = document.getElementById('replay-mentation');
const replayMentationPanel = document.getElementById('replay-mentation-panel');
const replayAnalysisButton = document.getElementById('replay-analysis');
let lastReplayToM = null;
// Calibration ratings (userdata 'mentationFeedback') as last read or saved,
// filled by userdataReady before any replay renders. A rating is merged into
// the stored map, so ratings saved by another tab are kept.
let replayFeedback = null;

function loadReplayFeedback(stored) {
  replayFeedback = stored === undefined ? { version: 1, entries: {} } : stored;
}

function jumpNotableReplayStep(direction) {
  if (!pathViewAvailable()) return;
  const decisions = pathDecisionEvents(trace.events);
  if (decisions.length === 0) return;
  const start = direction > 0
    ? (replayStep >= decisions.length ? 0 : replayStep + 1)
    : (replayStep >= decisions.length ? decisions.length - 1 : replayStep - 1);
  for (let i = start; i >= 0 && i < decisions.length; i += direction) {
    const ev = decisions[i].evaluation;
    const solver = replaySolverAt(i, ev.position);
    const tom = replayTheoryOfMind(i, decisions, trace, solver);
    if (tom.isNotable) {
      setReplayStep(i);
      return;
    }
  }
  setReplayStep(direction > 0 ? decisions.length - 1 : 0);
}

function pathViewAvailable() {
  return (gameState === 'won' || gameState === 'lost')
    && trace !== null
    && !document.getElementById('game-frame').hidden;
}

function replayDecisionCount() {
  return pathViewAvailable() ? pathDecisionEvents(trace.events).length : 0;
}

// The shown game's time line, built once per trace (a finished trace no
// longer changes).
function currentReplayTimeline() {
  if (replayTimelineTrace !== trace) {
    replayTimelineCache = replayTimeline(trace.events);
    replayTimelineTrace = trace;
  }
  return replayTimelineCache;
}

// The trace time of a game-clock moment (the live perf charts' axis).
function replayTimeAtClockMs(clockMs) {
  return currentReplayTimeline().clockStartT + clockMs;
}

// The player's own moves of the replay position (slider, buttons, arrow
// keys, a click on the live perf charts) stop playback and keep the
// position past any hover preview.
function setReplayTime(timeMs) {
  const previewing = replayPreviewReturnTime !== null;
  replayPreviewReturnTime = null;
  stopReplayPlayback();
  moveReplayTime(timeMs);
  // A preview left the Mentation of the kept moment in place; keeping the
  // previewed moment shows its own.
  if (previewing && replayEnabled) renderPathView();
}

function setReplayStep(step) {
  if (replayDecisionCount() === 0) return;
  setReplayTime(replayActionMoment(currentReplayTimeline(), step));
}

// Moves the replay position; a reload returns to the action it shows.
function moveReplayTime(timeMs) {
  showReplayTime(timeMs);
  rememberReplayPosition();
}

// Shows the moment of action `step` (the finished board past the last)
// without remembering it, painting the whole view: a restored or
// just-finished game's first view.
function showReplayStep(step) {
  const count = replayDecisionCount();
  if (count === 0) {
    replayStep = 0;
    replayEnabled = false;
    renderPathView();
    return;
  }
  const timeline = currentReplayTimeline();
  replayTimeMs = replayActionMoment(timeline, step);
  replayStep = replayActionsDone(timeline, replayTimeMs);
  replayEnabled = replayStep < count;
  renderPathView();
  if (replayEnabled && settings.replayAnalysis) scheduleReplayPrecompute();
}

// Shows a replay moment. A moment between the same two actions as the shown
// one only moves the pointer, the pressed squares, the counters, and the
// slider; crossing an action repaints the frame. Entering the frames with
// analysis shown starts the idle solver precompute for every frame.
function showReplayTime(timeMs) {
  const count = replayDecisionCount();
  if (count === 0) return;
  if (typeof coachClearBoardMarks === 'function') coachClearBoardMarks();
  const timeline = currentReplayTimeline();
  replayTimeMs = Math.max(timeline.startT, Math.min(timeline.endT, timeMs));
  const step = replayActionsDone(timeline, replayTimeMs);
  const enabled = step < count;
  if (step === replayStep && enabled === replayEnabled) {
    renderReplayMoment();
    return;
  }
  const entering = enabled && !replayEnabled;
  replayStep = step;
  replayEnabled = enabled;
  renderPathView();
  if (entering && settings.replayAnalysis) scheduleReplayPrecompute();
}

// Hovering the live perf charts previews moments on the board itself
// (creator 2026-10-21, in place of a second board beside the charts). The
// first preview stops playback and holds the position it replaced, which
// ending the preview shows again; a preview is never remembered.
function previewReplayTime(timeMs) {
  if (replayDecisionCount() === 0) return;
  if (replayPreviewReturnTime === null) {
    stopReplayPlayback();
    replayPreviewReturnTime = replayTimeMs;
  }
  showReplayTime(timeMs);
}

function endReplayPreview() {
  if (replayPreviewReturnTime === null) return;
  const timeMs = replayPreviewReturnTime;
  replayPreviewReturnTime = null;
  showReplayTime(timeMs);
}

function renderPathViewControls() {
  const available = pathViewAvailable();
  // After game end the transport shows under the board, its view toggles
  // with it. The analysis rows show only while analysis is on.
  replayControls.hidden = !available;
  replayAnalysisButton.setAttribute('aria-pressed', String(settings.replayAnalysis));
  replayOverlayControl.hidden = !settings.replayAnalysis;
  pathViewControl.hidden = !settings.replayAnalysis;
  replayMentation.hidden = !settings.replayAnalysis;
  if (!available || !settings.replayAnalysis) hideReplayMentationPanel();
  for (const button of pathViewButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.pathView === settings.pathView));
  }
  for (const button of replayOverlayButtons) {
    button.setAttribute('aria-pressed',
      String(settings.replayOverlays[button.dataset.replayOverlay] === true));
  }
  if (available) renderReplaySlider();
}

function hideReplayMentationPanel() {
  lastReplayToM = null;
  replayMentationPanel.hidden = true;
  replayMentationPanel.replaceChildren();
}

// Slider range (positions over the time line's start … end on the trace
// clock), its ticks, thumb label, button states, and the status line.
function renderReplaySlider() {
  const count = replayDecisionCount();
  if (count === 0) {
    replaySlider.disabled = true;
    replaySliderScale.replaceChildren();
    replaySliderValue.textContent = '';
    replaySliderTimeline = null;
    for (const button of [replayFirst, replayLast, replayPrevious, replayNext, replayPlay]) button.disabled = true;
    replayStatus.textContent = 'no decision frames were recorded for this game';
    return;
  }
  const timeline = currentReplayTimeline();
  if (replaySliderTimeline !== timeline) {
    replaySlider.max = String(REPLAY_SLIDER_POSITIONS);
    renderReplaySliderScale(timeline);
    replaySliderTimeline = timeline;
  }
  replaySlider.disabled = false;
  replaySlider.value = String(replaySliderPosition(timeline, replayTimeMs));
  // The game clock to tenths rides above the thumb.
  replaySliderValue.textContent = (replayClockMs(timeline, replayTimeMs) / 1000).toFixed(1);
  replaySliderValue.style.setProperty('--thumb',
    String((replayTimeMs - timeline.startT) / (timeline.endT - timeline.startT)));
  replayFirst.disabled = replayTimeMs <= timeline.startT;
  replayPrevious.disabled = replayTimeMs <= timeline.startT;
  replayLast.disabled = replayTimeMs >= timeline.endT;
  replayNext.disabled = replayTimeMs >= timeline.endT;
  replayPlay.disabled = false;
  renderReplayPlayButton();
  renderReplayStatus(replayMomentStatus(timeline, replayTimeMs));
}

// One mapper per drawing pass: points arrive in trace-time order, so the
// active layout event only ever advances.
function pathPointMapper(width, height) {
  const layouts = trace.events.filter((e) => e.kind === 'layout');
  let i = 0;
  return (t, x, y) => {
    while (i + 1 < layouts.length && layouts[i + 1].t <= t) i++;
    const geometry = layouts[i];
    return [
      (x - geometry.left) / geometry.width * width,
      (y - geometry.top) / geometry.height * height,
    ];
  };
}

function removePathCanvas() {
  if (pathCanvas !== null) {
    pathCanvas.remove();
    pathCanvas = null;
  }
}

function removeReplayCallouts() {
  const old = document.getElementById('replay-choice-areas');
  if (old !== null) old.remove();
}

// Labels uncertain connected choice areas just outside the board, with elbow
// leaders back to the actual cells. Vertical packing prevents nearby pockets'
// labels from hiding one another.
function renderReplayChoiceAreas(evaluation) {
  removeReplayCallouts();
  const areas = pathChoiceAreas(evaluation);
  if (areas.length === 0) return;
  const boardRect = boardElement.getBoundingClientRect();
  const resultRect = resultStats.textContent !== '' ? resultsBox.getBoundingClientRect() : null;
  const sideRect = !sideResults.hidden ? sideResults.getBoundingClientRect() : null;
  const blocks = (rect) => rect !== null
    && rect.left < boardRect.right + 150
    && rect.right > boardRect.right
    && rect.top < boardRect.bottom
    && rect.bottom > boardRect.top;
  // Keep pocket labels out of the sidebar when it is near the board.
  const legendRect = !pathViewLegend.hidden
    ? pathViewLegend.getBoundingClientRect() : null;
  const rightBlocked = blocks(resultRect) || blocks(sideRect) || blocks(legendRect);
  const rightRoom = window.innerWidth - boardRect.right;
  const leftRoom = boardRect.left;
  const onRight = (!rightBlocked && rightRoom >= 150) || leftRoom < 150;
  const placed = areas.map((area) => {
    const rects = area.cells.map((cell) => cellElements[cell].getBoundingClientRect());
    return {
      area,
      anchorX: onRight
        ? Math.max(...rects.map((rect) => rect.right - boardRect.left))
        : Math.min(...rects.map((rect) => rect.left - boardRect.left)),
      anchorY: rects.reduce((sum, rect) =>
        sum + rect.top + rect.height / 2 - boardRect.top, 0) / rects.length,
    };
  }).sort((a, b) => a.anchorY - b.anchorY);
  const gap = 22;
  let nextY = 10;
  for (const item of placed) {
    item.labelY = Math.max(nextY, Math.min(boardRect.height - 10, item.anchorY));
    nextY = item.labelY + gap;
  }
  for (let i = placed.length - 2; i >= 0; i--) {
    placed[i].labelY = Math.min(placed[i].labelY, placed[i + 1].labelY - gap);
  }

  const layer = document.createElement('div');
  layer.id = 'replay-choice-areas';
  layer.className = onRight ? 'on-right' : 'on-left';
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', String(boardRect.width));
  svg.setAttribute('height', String(boardRect.height));
  svg.setAttribute('aria-hidden', 'true');
  layer.appendChild(svg);
  for (const item of placed) {
    const edgeX = onRight ? boardRect.width + 4 : -4;
    const labelX = onRight ? boardRect.width + 9 : -9;
    const line = document.createElementNS(SVG_NS, 'polyline');
    line.setAttribute('points', [
      item.anchorX + ',' + item.anchorY,
      edgeX + ',' + item.anchorY,
      edgeX + ',' + item.labelY,
      labelX + ',' + item.labelY,
    ].join(' '));
    line.setAttribute('class', 'replay-area-leader');
    svg.appendChild(line);
    const label = document.createElement('span');
    label.className = 'replay-area-label';
    if (onRight) label.style.left = (boardRect.width + 11) + 'px';
    else label.style.right = (boardRect.width + 11) + 'px';
    label.style.top = (item.labelY - 9) + 'px';
    label.textContent = pathRiskLabel(item.area.risk)
      + ' · ' + item.area.cells.length + ' cell'
      + (item.area.cells.length === 1 ? '' : 's');
    layer.appendChild(label);
  }
  boardElement.appendChild(layer);
}

// The finished board as the game board shows it: its own squares, or the
// copy kept while a replay frame is painted over them.
function finishedBoardCells() {
  return replayFinishedCells === null ? cellElements : replayFinishedCells;
}

function clearReplayHover() {
  if (replayHoverState !== null) {
    replayHoverState = BoardUI.clearHover(boardElement, cellElements, replayHoverState);
  }
}

function restoreFinishedBoard() {
  removeReplayCallouts();
  clearReplayHover();
  replayPressedCells = [];
  if (replayFinishedCells === null) return;
  for (let i = 0; i < cellElements.length; i++) {
    cellElements[i].className = replayFinishedCells[i].className;
    cellElements[i].innerHTML = replayFinishedCells[i].innerHTML;
  }
  replayFinishedCells = null;
}

// Full-knowledge solver reading of one replay position: the exact mine
// chance of every covered cell, the proven mines and safes, and the full move
// option set from replayMoveOptions: chords available now and
// mark-mine-then-chord combos, each with the exact cells the chord would
// open and whether every one of them is proven clear. A solver exception
// propagates (Anti-Fallback Principle).
function replaySolverRead(position) {
  const view = positionView(position);
  const size = position.width * position.height;
  const revealed = view.revealed;
  const flagged = positionFlags(position);
  const odds = Odds.analyzeView(view);
  const facts = odds.structure.facts;
  const provenMines = [];
  const provenSafe = [];
  for (let i = 0; i < size; i++) {
    if (revealed[i]) continue;
    if (facts.get(i) === 1) provenMines.push(i);
    else if (facts.get(i) === 2) provenSafe.push(i);
  }
  const { chords, flagChords } = replayMoveOptions(view, flagged, facts);
  return { pMine: odds.pMine, facts, provenMines, provenSafe, chords, flagChords };
}

function replaySolverAt(step, position) {
  let read = replaySolverCache.get(step);
  if (read === undefined) {
    read = replaySolverRead(position);
    replaySolverCache.set(step, read);
  }
  return read;
}

// Fills the solver cache for every decision frame in short main-thread
// slices once review mode is on, so scrubbing the slider never waits on
// an enumeration: the shown frame is solved synchronously, the rest arrive
// in the idle gaps between inputs. Cancelled whenever the trace it reads
// stops being the current one.
let replayPrecomputeTimer = 0;

function cancelReplayPrecompute() {
  if (replayPrecomputeTimer !== 0) {
    clearTimeout(replayPrecomputeTimer);
    replayPrecomputeTimer = 0;
  }
}

function scheduleReplayPrecompute() {
  cancelReplayPrecompute();
  const decisions = pathDecisionEvents(trace.events);
  let next = 0;
  const sliceMs = 8;
  const work = () => {
    replayPrecomputeTimer = 0;
    const deadline = performance.now() + sliceMs;
    while (next < decisions.length && performance.now() < deadline) {
      replaySolverAt(next, decisions[next].evaluation.position);
      next++;
    }
    if (next < decisions.length) replayPrecomputeTimer = setTimeout(work, 0);
  };
  replayPrecomputeTimer = setTimeout(work, 0);
}

// Publishes every encoding color as a CSS custom property so the stylesheet,
// the legend swatches, and the canvas painter all read the one table.
function applyReplayEncodingColors() {
  for (const [key, encoding] of Object.entries(REPLAY_ENCODINGS)) {
    document.documentElement.style.setProperty('--replay-' + key, encoding.color);
  }
}
applyReplayEncodingColors();

// Notches for every position (thinned above 60) plus black numeric labels
// at both ends and three interior quarters, so the game-history slider's
// scale is readable without hovering anything. Positions are 0 … N actions
// done, so the labels read 0 at the left and N at the right.
// One tick per action moment (actions at one instant share one) and labels
// at whole game-clock seconds.
function renderReplaySliderScale(timeline) {
  replaySliderScale.replaceChildren();
  const span = timeline.endT - timeline.startT;
  const placeOf = (t) => (t - timeline.startT) / span * 100 + '%';
  for (const t of new Set(timeline.actionT)) {
    const notch = document.createElement('span');
    notch.className = 'replay-slider-notch';
    notch.style.left = placeOf(t);
    replaySliderScale.appendChild(notch);
  }
  for (const label of replayScaleLabels(timeline)) {
    const text = document.createElement('span');
    text.className = 'replay-slider-label';
    text.style.left = placeOf(label.t);
    text.textContent = label.text;
    replaySliderScale.appendChild(text);
  }
}

// Translates the frame model onto the board's squares: base classes from the
// stored position, one `replay-<key>` class per encoding, the glyph or
// flag/mine icon, then the mark-mine hint and the probability badge.
function paintReplayFrame(model) {
  const flag = BoardUI.flagMarkup(settings);
  const mine = BoardUI.mineMarkup(settings);
  for (let i = 0; i < cellElements.length; i++) {
    const element = cellElements[i];
    const cell = model.cells[i];
    const markClasses = [...cell.marks].map((key) => 'replay-' + key).join(' ');
    if (cell.revealed) {
      BoardUI.paintCell(element, { kind: 'open', adjacent: cell.adjacent }, settings, { extraClass: markClasses });
      continue;
    }
    BoardUI.paintCell(element, { kind: cell.flagged ? 'flag' : 'covered' }, settings, { extraClass: markClasses });
    if (!cell.flagged && cell.marks.has('mine')) {
      element.innerHTML = mine;
    }
    if (cell.marks.has('mark-mine')) {
      const hint = document.createElement('span');
      hint.className = 'replay-flag-hint';
      hint.innerHTML = flag;
      element.appendChild(hint);
    }
    if (cell.badge !== null) {
      const badge = document.createElement('span');
      badge.className = 'replay-prob';
      badge.textContent = cell.badge;
      element.appendChild(badge);
    }
  }
}

// Values (actions done, game clock) are the largest text in the status; the
// words around them are secondary.
function renderReplayStatus(status) {
  const value = (text) => {
    const span = document.createElement('span');
    span.className = 'replay-status-value';
    span.textContent = text;
    return span;
  };
  const clock = status.finished ? ['finished board']
    : status.clock === null ? ['before the clock started'] : ['clock ', value(status.clock)];
  replayStatus.replaceChildren(value(String(status.done)),
    ' of ' + status.count + ' actions done \u00b7 ', ...clock);
}

// The Mentation row and panel at the finished board, with analysis on. The
// panel stays shown, so the live perf charts under it keep their place while
// a hover previews moments.
function renderReplayEndMentation() {
  lastReplayToM = null;
  const note = document.createElement('p');
  note.className = 'replay-tom-end-note';
  note.textContent = 'Step back from the finished board to see, for the move about to be made, where you were'
    + ' looking, what you meant to do, what was known, and what your habits predicted, and to rate it.';
  replayMentationPanel.replaceChildren(note);
  replayMentationPanel.hidden = false;
  if (replayMentation.dataset.mode === 'end') return;
  replayMentation.dataset.mode = 'end';
  const heading = document.createElement('span');
  heading.className = 'path-view-heading';
  heading.textContent = 'Mentation';
  const copy = document.createElement('span');
  copy.className = 'replay-mentation-copy';
  copy.textContent = 'Step back (<) to inspect simulated attention, misclick/misread analysis, and deduction proof ';
  const jumpBtn = document.createElement('button');
  jumpBtn.type = 'button';
  jumpBtn.textContent = 'First notable move >>';
  jumpBtn.addEventListener('click', () => jumpNotableReplayStep(1));
  replayMentation.replaceChildren(heading, copy, jumpBtn);
}

//-------NEXT-MOVE READOUT (next-move.js in the mind-map worker)-------

// One request per shown game; a reply for a game no longer shown is dropped.
let nextMoveWorker = null;
let nextMoveWorkerError = null;
let nextMoveRequestId = 0;
// { endedAt, requestId, reply (null while fitting), onReply }
let nextMoveShown = null;

function nextMoveReadoutFor(endedAt, onReply) {
  if (nextMoveShown !== null && nextMoveShown.endedAt === endedAt) {
    nextMoveShown.onReply = onReply;
    return nextMoveShown.reply;
  }
  if (nextMoveWorkerError !== null) return { error: nextMoveWorkerError };
  if (nextMoveWorker === null) {
    nextMoveWorker = new Worker('mind-map-worker.js?v=20261229-layout-audio-quiet');
    nextMoveWorker.onmessage = ({ data }) => {
      if (data.action !== 'next-move' || nextMoveShown === null || data.requestId !== nextMoveShown.requestId) return;
      nextMoveShown.reply = data;
      nextMoveShown.onReply();
      if (data.error !== undefined) {
        // The worker's own stack, so the error bar names where it threw.
        const error = new Error('Next-move readout failed: ' + data.error);
        error.stack = data.stack;
        throw error;
      }
    };
    nextMoveWorker.onerror = (event) => {
      event.preventDefault();
      nextMoveWorkerError = 'mind-map worker: ' + event.message;
      nextMoveWorker.terminate();
      if (nextMoveShown !== null && nextMoveShown.reply === null) {
        nextMoveShown.reply = { error: nextMoveWorkerError };
        nextMoveShown.onReply();
      }
      throw new Error('Next-move readout failed: ' + nextMoveWorkerError);
    };
  }
  nextMoveShown = { endedAt, requestId: ++nextMoveRequestId, reply: null, onReply };
  nextMoveWorker.postMessage({ action: 'next-move', requestId: nextMoveShown.requestId, endedAt,
    database: { name: DB_NAME, version: db.version, recordStore: RECORD_STORE, traceStore: TRACE_STORE } });
  return null;
}

// Player words for next-move.js feature groups.
const NEXT_MOVE_GROUP_WORDS = Object.freeze({
  'distance from previous move': 'distance from your last move',
  'deducible-since age': 'how long it had been provable',
  'action transition': 'the kind of move you had just made',
  'return to recent work': 'nearness to your recent moves',
  'proof level and payoff': 'how hard it was to prove and what it opens',
  'direction and edge': 'direction and board edge',
  'distance relative to nearest option': 'distance compared with the nearest candidate',
  'direction of travel': 'your direction of travel',
  'recent cursor dwell': 'where your cursor lingered',
  'work density': 'other candidates around it',
});
const NEXT_MOVE_KIND_WORDS = Object.freeze({ reveal: 'open', flag: 'flag', chord: 'chord on' });
const NEXT_MOVE_CANDIDATES_HELP = 'Candidate moves: every square the visible numbers prove safe (open) or a mine (flag), '
  + 'and every number whose placed flags match it (chord). Chances come from a model of your habits fit on your '
  + 'traced games of this size played before this one.';

function nextMoveGroupWords(group) {
  const words = NEXT_MOVE_GROUP_WORDS[group];
  if (words === undefined) throw new Error('no player words for next-move feature group ' + group);
  return words;
}

// Whole percent; a chance that rounds to 0 or 100 but is neither says so.
function nextMovePercent(p) {
  const pct = Math.round(p * 100);
  if (pct === 0 && p > 0) return '<1%';
  if (pct === 100 && p < 1) return '>99%';
  return pct + '%';
}

function nextMoveWhy(reasons) {
  const forWords = reasons.filter((r) => r.score > 0).map((r) => nextMoveGroupWords(r.group));
  const againstWords = reasons.filter((r) => r.score < 0).map((r) => nextMoveGroupWords(r.group));
  return [forWords.length > 0 ? 'for: ' + forWords.join(', ') : null,
    againstWords.length > 0 ? 'against: ' + againstWords.join(', ') : null].filter((x) => x !== null).join('; ');
}

// The readout section for the decision shown, from the worker's reply
// (null while it fits). events is the trace decision belongs to, held by the
// card: the global trace may change before the reply arrives.
function replayNextMoveSection(events, decision, reply) {
  const sec = document.createElement('div');
  sec.className = 'replay-tom-section replay-tom-next-move';
  const label = document.createElement('div');
  label.className = 'replay-tom-label';
  label.title = NEXT_MOVE_CANDIDATES_HELP;
  const detail = document.createElement('p');
  detail.className = 'replay-tom-detail';
  sec.append(label, detail);
  const say = (headline, text) => {
    label.textContent = '4. What your habits predicted: ' + headline;
    detail.textContent = text;
    return sec;
  };
  if (reply === null) return say('fitting', 'Fitting on your earlier traced games of this size.');
  if (reply.error !== undefined) return say('failed', reply.error);
  if (reply.status === 'not-ready') {
    return say('not enough games', 'Needs ' + reply.needed.toLocaleString() + ' moves from your earlier traced '
      + reply.level + ' games; there are ' + reply.positions.toLocaleString() + '.');
  }
  const at = events.indexOf(decision);
  if (at < 0) throw new Error('replay decision is not an event of its trace');
  const input = boardInputIndexBefore(events, at);
  const row = reply.readout.find((r) => r.input === input);
  if (row === undefined) {
    const firstInput = reply.readout.length > 0 ? reply.readout[0].input : Infinity;
    return say('no prediction', input < firstInput ? 'Predictions start after your first opening click.'
      : 'This click changed nothing on the board.');
  }
  if (row.candidateCount === 0) {
    return say('no candidate move', 'No square was proven safe or a mine and no number was ready to chord.');
  }
  const coord = (idx) => '(' + ((idx % config.width) + 1) + ', ' + (Math.floor(idx / config.width) + 1) + ')';
  label.textContent = '4. What your habits predicted: ' + (row.rank === 0
    ? 'your move was none of the ' + row.candidateCount + ' candidate moves'
    : 'your move ranked ' + row.rank + ' of ' + row.candidateCount + ' candidate moves');
  const table = document.createElement('table');
  table.className = 'replay-next-move-table';
  const addRow = (rank, move, chance, why) => {
    const tr = document.createElement('tr');
    for (const [text, cls] of [[rank, 'replay-next-move-num'], [move, ''], [chance, 'replay-next-move-num'], [why, '']]) {
      const td = document.createElement('td');
      td.textContent = text;
      if (cls) td.className = cls;
      tr.appendChild(td);
    }
    table.appendChild(tr);
  };
  for (const c of row.candidates) {
    addRow(String(c.rank), NEXT_MOVE_KIND_WORDS[c.kind] + ' ' + coord(c.index) + (c.isActual ? ' (your move)' : ''),
      nextMovePercent(c.probability), nextMoveWhy(c.reasons));
  }
  addRow('', 'any other move' + (row.rank === 0 ? ' (your move)' : ''), nextMovePercent(row.outsideShare),
    'a guess, a flag no number proves, or removing a flag');
  detail.textContent = 'Fit on your ' + reply.fit.games.toLocaleString() + ' traced ' + reply.level
    + ' games before this one (' + reply.fit.positions.toLocaleString() + ' moves).';
  sec.insertBefore(table, detail);
  return sec;
}

function renderReplayMentation(step, decisions, evaluation, solver) {
  const tom = replayTheoryOfMind(step, decisions, trace, solver);
  const events = trace.events;
  lastReplayToM = tom;
  for (const wIdx of tom.deduction.witnessClues || []) {
    if (cellElements[wIdx]) cellElements[wIdx].classList.add('replay-witness');
  }

  if (replayMentation) {
    replayMentation.dataset.mode = 'step';
    const heading = document.createElement('span');
    heading.className = 'path-view-heading';
    heading.textContent = 'Mentation';
    const summary = document.createElement('span');
    summary.className = 'replay-mentation-copy';
    const primaryHeadline = tom.intent.kind !== 'deliberate' ? tom.intent.headline : tom.deduction.statusLabel;
    const strong = document.createElement('strong');
    strong.textContent = 'Move ' + (step + 1) + '/' + decisions.length + ': ' + primaryHeadline;
    summary.append(strong, ' \u00b7 ' + tom.attention.headline);
    const prevNotable = document.createElement('button');
    prevNotable.type = 'button';
    prevNotable.textContent = '<< Prev notable';
    prevNotable.title = 'Jump to previous misclick, guess, detour, attention tunnel, or slow move';
    prevNotable.addEventListener('click', () => jumpNotableReplayStep(-1));
    const nextNotable = document.createElement('button');
    nextNotable.type = 'button';
    nextNotable.textContent = 'Next notable >>';
    nextNotable.title = 'Jump to next misclick, guess, detour, attention tunnel, or slow move';
    nextNotable.addEventListener('click', () => jumpNotableReplayStep(1));
    replayMentation.replaceChildren(heading, summary, prevNotable, nextNotable);
  }

  if (!replayMentationPanel) return;
  const buildCard = () => {
    const box = document.createElement('div');
    box.className = 'replay-tom-card';

    const title = document.createElement('div');
    title.className = 'replay-tom-head';
    title.textContent = 'Mentation (Theory of Mind \u00b7 ' + tom.modelVersion + ') \u2014 Move '
      + (step + 1) + ' of ' + decisions.length
      + (tom.gapMs !== null ? ' (' + tom.gapMs + ' ms)' : '');
    box.appendChild(title);

    const addSection = (cls, label, headline, detail) => {
      const sec = document.createElement('div');
      sec.className = 'replay-tom-section ' + cls;
      const h = document.createElement('div');
      h.className = 'replay-tom-label';
      h.textContent = label + ': ' + headline;
      const p = document.createElement('p');
      p.className = 'replay-tom-detail';
      p.textContent = detail;
      sec.append(h, p);
      box.appendChild(sec);
    };

    addSection('replay-tom-attention', '1. Where you were looking & thinking', tom.attention.headline, tom.attention.narrative);
    addSection(
      tom.intent.kind !== 'deliberate' ? 'replay-tom-intent-alert' : 'replay-tom-intent',
      '2. Intent vs. execution',
      tom.intent.headline,
      tom.intent.detail,
    );
    addSection(
      'replay-tom-deduction',
      '3. What was known & how it was known',
      tom.deduction.statusLabel,
      tom.deduction.howKnown + ' ' + tom.deduction.boardSummary + '.',
    );

    // The replayed game is the one whose trace the page holds, whichever
    // result the panel has shown since (High scores shows the latest win):
    // its readout and ratings are keyed by that game alone.
    const endedAt = duringGameSourceId;
    if (endedAt === null) throw new Error('replay card: no finished game holds the replayed trace');
    let nextMoveSec = null;
    const reply = nextMoveReadoutFor(endedAt, () => {
      if (nextMoveSec === null || !nextMoveSec.isConnected) return;
      // In place, so a note being typed below keeps its focus.
      if (nextMoveShown.reply.status === 'other-board') {
        nextMoveSec.remove();
        return;
      }
      const next = replayNextMoveSection(events, decisions[step], nextMoveShown.reply);
      nextMoveSec.replaceWith(next);
      nextMoveSec = next;
    });
    if (reply === null || reply.status !== 'other-board') {
      nextMoveSec = replayNextMoveSection(events, decisions[step], reply);
      box.appendChild(nextMoveSec);
    }

    // Inline ground-truth calibration persisted to userdata['mentationFeedback']
    const fbKey = endedAt + ':' + step;
    const existing = replayFeedback.entries[fbKey] || null;
    let currentVerdict = existing ? existing.verdict : null;
    const selectedReasons = new Set(existing && Array.isArray(existing.reasons) ? existing.reasons : []);

    const fbWrap = document.createElement('div');
    fbWrap.className = 'replay-tom-calibrate';
    const fbTitle = document.createElement('div');
    fbTitle.className = 'replay-tom-label';
    fbTitle.textContent = '5. Calibrate: did the model simulate your thinking accurately?';
    const verdictRow = document.createElement('div');
    verdictRow.className = 'replay-tom-verdict-row';
    const badge = document.createElement('span');
    badge.className = 'replay-tom-badge';
    badge.textContent = existing ? 'Saved: ' + existing.verdict.toUpperCase() : 'Not rated yet';

    let noteInput = null;
    const persistFeedback = () => {
      if (!currentVerdict || !endedAt) return;
      const claimType = tom.intent.kind !== 'deliberate' ? tom.intent.kind : tom.attention.mode;
      const claimHeadline = tom.intent.kind !== 'deliberate' ? tom.intent.headline : tom.attention.headline;
      const entry = {
        endedAt,
        level: config.width === 30 ? 'Expert' : config.width === 16 ? 'Intermediate' : 'Beginner',
        outcome: gameState === 'won' ? 'win' : 'loss',
        stepIndex: step,
        atMs: Number.isFinite(evaluation.atMs) ? Math.round(evaluation.atMs) : 0,
        kind: evaluation.action,
        col: tom.trigger !== null ? (tom.trigger % config.width) + 1 : 0,
        row: tom.trigger !== null ? Math.floor(tom.trigger / config.width) + 1 : 0,
        pressGapMs: tom.gapMs,
        dist: tom.distCells,
        modelVersion: tom.modelVersion,
        claimType,
        claimHeadline,
        deductionStatus: tom.deduction.statusLabel,
        verdict: currentVerdict,
        reasons: [...selectedReasons],
        note: noteInput ? noteInput.value.trim() : '',
        updatedAt: Date.now(),
      };
      updateUserdata('mentationFeedback', (stored) => mentationFeedbackWith(stored, [entry]), (stored) => {
        replayFeedback = stored;
        badge.textContent = 'Saved: ' + entry.verdict.toUpperCase();
      });
    };

    const buttons = [
      ['accurate', 'Accurate'],
      ['partly', 'Partly right'],
      ['wrong', 'Wrong'],
    ].map(([id, text]) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ui-button';
      b.dataset.verdict = id;
      b.textContent = text;
      b.setAttribute('aria-pressed', currentVerdict === id ? 'true' : 'false');
      b.addEventListener('click', () => {
        currentVerdict = id;
        for (const other of buttons) other.setAttribute('aria-pressed', other.dataset.verdict === id ? 'true' : 'false');
        persistFeedback();
      });
      return b;
    });
    verdictRow.append(...buttons, badge);

    const reasonsGrid = document.createElement('div');
    reasonsGrid.className = 'replay-tom-reasons';
    for (const r of REPLAY_MENTATION_REASONS) {
      const lbl = document.createElement('label');
      lbl.className = 'replay-tom-reason';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = selectedReasons.has(r.id);
      cb.addEventListener('change', () => {
        if (cb.checked) selectedReasons.add(r.id);
        else selectedReasons.delete(r.id);
        if (!currentVerdict) {
          currentVerdict = 'partly';
          for (const other of buttons) other.setAttribute('aria-pressed', other.dataset.verdict === 'partly' ? 'true' : 'false');
        }
        persistFeedback();
      });
      lbl.append(cb, ' ' + r.label);
      reasonsGrid.appendChild(lbl);
    }

    noteInput = document.createElement('input');
    noteInput.type = 'text';
    noteInput.className = 'replay-tom-note';
    noteInput.placeholder = 'Optional note: what were you actually looking at or thinking?';
    noteInput.value = existing && existing.note ? existing.note : '';
    noteInput.addEventListener('change', () => {
      if (!currentVerdict && noteInput.value.trim() !== '') {
        currentVerdict = 'partly';
        for (const other of buttons) other.setAttribute('aria-pressed', other.dataset.verdict === 'partly' ? 'true' : 'false');
      }
      persistFeedback();
    });

    const footLink = document.createElement('a');
    footLink.className = 'replay-tom-foot-link';
    footLink.href = 'training.html#training-inspector';
    footLink.textContent = 'View calibration accuracy scoreboard & export feedback on Training & Mentation \u2192';

    fbWrap.append(fbTitle, verdictRow, reasonsGrid, noteInput, footLink);
    box.appendChild(fbWrap);

    replayMentationPanel.replaceChildren(box);
    replayMentationPanel.hidden = false;
  };

  buildCard();
}

// Paints the board before action replayStep + 1: as the player saw it, or
// with the analysis marks, callouts, Mentation, and path when analysis is on.
// The moment's pressed squares, pointer, and counters go on top.
function renderReplayFrame() {
  clearReplayHover();
  const decisions = pathDecisionEvents(trace.events);
  if (replayFinishedCells === null) {
    replayFinishedCells = cellElements.map((element) => ({
      className: element.className,
      innerHTML: element.innerHTML,
    }));
  }
  const evaluation = decisions[replayStep].evaluation;
  if (settings.replayAnalysis) {
    const solver = replaySolverAt(replayStep, evaluation.position);
    const wantSolver = settings.replayOverlays.moves || settings.replayOverlays.mines
      || settings.replayOverlays.probs;
    paintReplayFrame(replayFrameModel(evaluation, wantSolver ? solver : null, settings.replayOverlays));
    renderReplayChoiceAreas(evaluation);
    // A hover preview leaves the Mentation of the kept moment in place: the
    // panel heads the details column, and a panel changing height under a
    // hover would move the live perf charts out from under the pointer.
    if (replayPreviewReturnTime === null) renderReplayMentation(replayStep, decisions, evaluation, solver);
  } else {
    paintReplayFrame(replayPlainFrameModel(evaluation.position));
    removeReplayCallouts();
  }
  renderPathOverlay();
  replayPaintedClasses = cellElements.map((element) => element.className);
  replayPressedCells = [];
  renderReplayMoment();
}

//-------PATH REPLAY: THE MOMENT (pointer, pressed squares, counters)-------

// The squares pressed at this moment take the live board's pressed look in
// place of the covered one, keeping any analysis marks.
function paintReplayPressed(pressed) {
  for (const i of replayPressedCells) cellElements[i].className = replayPaintedClasses[i];
  for (const i of pressed) {
    cellElements[i].className = replayPaintedClasses[i].replace(/\bhidden\b/, 'pressed');
  }
  replayPressedCells = pressed;
}

// An arrow pointer at the recorded cursor, its tip on the sampled point. It
// is a child of the board, so it follows the board when the page scrolls or
// the board moves, and it never takes input.
function paintReplayPointer(position) {
  if (position === null) {
    removeReplayPointer();
    return;
  }
  if (replayPointer === null) {
    replayPointer = document.createElement('div');
    replayPointer.id = 'replay-pointer';
    replayPointer.setAttribute('aria-hidden', 'true');
    replayPointer.innerHTML = '<svg viewBox="0 0 12 19" width="12" height="19">'
      + '<path d="M.5.5v15.6l3.6-3.4 2.4 5.6 2.3-1-2.4-5.5h5z"/></svg>';
    boardElement.appendChild(replayPointer);
  }
  const rect = boardElement.getBoundingClientRect();
  replayPointer.style.left = position.x * rect.width - boardElement.clientLeft + 'px';
  replayPointer.style.top = position.y * rect.height - boardElement.clientTop + 'px';
}

function removeReplayPointer() {
  if (replayPointer === null) return;
  replayPointer.remove();
  replayPointer = null;
}

// The counters and face of the shown moment: during the game, mines minus
// flags, whole seconds on the game clock, and the smile; at the finished
// board, what the game showed when it ended.
function paintReplayCounters(flagCount, clockMs) {
  setLcd(mineCounter, config.mines - flagCount);
  setLcd(timerDisplay, Math.min(TIMER_CAP_SECONDS, Math.floor(Math.max(0, clockMs) / 1000)));
  setFace('smile');
}

function paintFinishedCounters() {
  setLcd(mineCounter, config.mines - flagsCount);
  setLcd(timerDisplay, Math.min(TIMER_CAP_SECONDS, Math.floor(finalTimeMs / 1000)));
  setFace(gameState === 'won' ? 'cool' : 'dead');
}

// Everything that changes between two actions: the slider, the pointer, the
// pressed squares, and the counters. The frame itself is already painted.
function renderReplayMoment() {
  if (!pathViewAvailable()) {
    clearReplayHover();
    removeReplayPointer();
    return;
  }
  renderReplaySlider();
  if (!replayEnabled) {
    clearReplayHover();
    removeReplayPointer();
    if (replayDecisionCount() > 0) paintFinishedCounters();
    return;
  }
  const timeline = currentReplayTimeline();
  const position = timeline.decisions[replayStep].evaluation.position;
  const board = replayPlainFrameModel(position);
  const pressed = replayPressedAt(timeline, trace.t, trace.x, trace.y, replayTimeMs,
    board.cells, position.width, position.height);
  paintReplayPressed(pressed);
  const hoverStyle = replayHoverStyleOf(trace.inputControls);
  if (pressed.length > 0 || hoverStyle === 'off') {
    clearReplayHover();
  } else {
    const hoverCell = replayHoverCellAt(timeline, trace.t, trace.x, trace.y, replayTimeMs);
    replayHoverState = BoardUI.applyHover(boardElement, cellElements, replayHoverState, {
      style: hoverStyle,
      index: hoverCell,
      width: position.width,
      getCell: (i) => board.cells[i],
      neighbors: (i) => GuardianAngel.neighbors(i, position.width, position.height),
    });
  }
  paintReplayPointer(replayPointerAt(timeline, trace.t, trace.x, trace.y, replayTimeMs));
  paintReplayCounters(board.flagCount, replayClockMs(timeline, replayTimeMs));
}

function pathSegments(decisions, travel) {
  const segments = [];
  let nextDecision = 0;
  for (let i = 1; i < trace.t.length; i++) {
    while (decisions.length > 0 && nextDecision + 1 < decisions.length
        && decisions[nextDecision].t < trace.t[i]) {
      nextDecision++;
    }
    const decision = decisions[nextDecision] || null;
    const dt = trace.t[i] - trace.t[i - 1];
    if (dt <= 0) continue;
    // A data gap has no movement samples inside it, so it carries no real
    // speed; it is drawn as a dashed connector instead of a colored stroke.
    const gap = dt >= PATH_GAP_MS;
    let value;
    if (settings.pathView === 'movement-speed') {
      if (!gap) value = travel[i] * 1000 / dt;
    } else if (settings.pathView === 'click-speed' && decision !== null && nextDecision > 0) {
      const clickGap = decision.t - decisions[nextDecision - 1].t;
      if (clickGap > 0) value = 1000 / clickGap;
    } else if (settings.pathView === 'progress' && decision !== null) {
      value = pathDecisionProgress(decision);
    }
    segments.push({
      from: i - 1,
      to: i,
      decision,
      decisionIndex: nextDecision,
      value,
      gap,
    });
  }
  return segments;
}

function pathTimeColor(t, endT) {
  const fraction = endT > 0 ? Math.max(0, Math.min(1, t / endT)) : 0;
  return 'hsl(211, 85%, ' + (78 - 56 * fraction).toFixed(1) + '%)';
}

function appendPathLegendRow(legendTarget, title, keys, note) {
  const row = document.createElement('div');
  row.className = 'path-legend-row';
  const heading = document.createElement('span');
  heading.className = 'path-legend-title';
  heading.textContent = title;
  row.appendChild(heading);
  for (const key of keys) {
    const item = document.createElement('span');
    item.className = 'path-legend-key';
    item.append(pathLegendSwatch(key), pathLegendText(key));
    row.appendChild(item);
  }
  if (note) {
    const noteEl = document.createElement('span');
    noteEl.className = 'path-legend-note';
    noteEl.textContent = note;
    row.appendChild(noteEl);
  }
  legendTarget.appendChild(row);
}

// A legend item's wording: the meaning is the headline; the look words and
// any detail sit beneath it in one smaller line, so a reader gets "what it
// is" first and "how it is drawn / the fine print" second. Path-view keys
// that carry only a `label` show that label as the headline. Nothing is
// ever shortened.
function pathLegendText(key) {
  const text = document.createElement('span');
  text.className = 'path-legend-text';
  const headline = document.createElement('span');
  headline.className = 'path-legend-means';
  headline.textContent = key.means || key.label;
  text.appendChild(headline);
  const fine = [key.look, key.detail].filter(Boolean);
  if (key.means && fine.length > 0) {
    const line = document.createElement('span');
    line.className = 'path-legend-detail';
    line.textContent = fine.join(' \u00b7 ');
    text.appendChild(line);
  }
  return text;
}

// One swatch per encoding form, so a legend item shows the same shape the
// board draws: a line, a dot/ring marker, a solid or dashed cell ring, a
// fill, a mini flag, a numeric badge, a crosshair, or a pocket leader.
// `key.dot` is the older spelling of form 'dot'.
function pathLegendSwatch(key) {
  const form = key.form || (key.dot ? 'dot' : 'line');
  const swatch = document.createElement('span');
  swatch.className = 'path-legend-swatch form-' + form;
  swatch.style.setProperty('--swatch-color', key.color);
  if (form === 'flag') swatch.innerHTML = BoardUI.flagMarkup(settings);
  else if (form === 'badge') swatch.textContent = '17';
  else if (form === 'crosshair') swatch.textContent = '\u2316';
  else if (form === 'leader') swatch.textContent = '\u2192';
  return swatch;
}

function appendPathGradientLegend(legendTarget, title, range, format, options = {}) {
  if (range === undefined) {
    appendPathLegendRow(legendTarget, title, [], 'not enough measured movement');
    return;
  }
  if (range.max <= range.min) {
    appendPathLegendRow(legendTarget, title, [{
      color: options.time ? 'hsl(211, 85%, 50%)' : pathHeatColor(range.min, range),
      label: format(range.min),
    }], 'all measured segments have the same value');
    return;
  }
  const row = document.createElement('div');
  row.className = 'path-legend-row';
  const heading = document.createElement('span');
  heading.className = 'path-legend-title';
  heading.textContent = title;
  const scale = document.createElement('span');
  scale.className = 'path-gradient-scale';
  const low = document.createElement('span');
  low.textContent = format(range.min);
  const barWrap = document.createElement('span');
  const bar = document.createElement('span');
  bar.className = 'path-gradient-bar'
    + (options.time ? ' path-time-gradient' : '');
  const mid = document.createElement('span');
  mid.className = 'path-gradient-mid';
  mid.textContent = format((range.min + range.max) / 2);
  barWrap.append(bar, mid);
  const high = document.createElement('span');
  high.textContent = format(range.max);
  scale.append(low, barWrap, high);
  row.append(heading, scale);
  if (range.trimmed > 0) {
    const note = document.createElement('span');
    note.className = 'path-legend-note';
    note.textContent = range.trimmed + ' extreme segment'
      + (range.trimmed === 1 ? '' : 's') + ' clipped to the shown color range';
    row.appendChild(note);
  }
  legendTarget.appendChild(row);
}

function appendReplayLegend(legendTarget) {
  if (!replayEnabled) return;
  for (const row of replayLegendRows(settings.replayOverlays)) {
    appendPathLegendRow(legendTarget, row.title,
      row.keys.map((key) => REPLAY_ENCODINGS[key]), row.note);
  }
}

//-------PATH REPLAY: CANVAS PAINTING + INTERPRETIVE LEGENDS-------

const PATH_POLYLINE_VIEWS = new Set([
  'raw-path', 'movement-speed', 'click-speed', 'progress',
]);
const PATH_LEGEND_BIN_COUNT = 6;

function ensurePathTooltip() {
  if (pathTooltipEl === null) {
    pathTooltipEl = document.createElement('div');
    pathTooltipEl.className = 'path-tooltip';
    pathTooltipEl.hidden = true;
    document.body.appendChild(pathTooltipEl);
  }
  return pathTooltipEl;
}

function showPathTooltip(clientX, clientY, text) {
  const tip = ensurePathTooltip();
  tip.textContent = text;
  tip.hidden = false;
  const pad = 12;
  tip.style.left = Math.min(window.innerWidth - tip.offsetWidth - 4,
    clientX + pad) + 'px';
  tip.style.top = Math.max(4, clientY - tip.offsetHeight - pad) + 'px';
}

function hidePathTooltip() {
  if (pathTooltipEl !== null) pathTooltipEl.hidden = true;
}

function setPathHighlightBin(bin) {
  if (pathHighlightBin === bin) return;
  pathHighlightBin = bin;
  if (lastPathState === null) return;
  if (lastPathState.legend !== null) {
    lastPathState.legend.chips.forEach((chip, k) =>
      chip.classList.toggle('hot', k === bin));
  }
  paintPathCanvas();
}

// Binned interpretive legend for a continuous path parameter: one chip per
// color class with its exact numeric interval. Hovering a chip spotlights
// that class's path segments; hovering the path lights the matching chip.
function appendPathBinLegend(legendTarget, title, range, format, options = {}) {
  if (range === undefined) {
    appendPathLegendRow(legendTarget, title, [], 'not enough measured movement');
    return null;
  }
  const colorFor = options.time
    ? (value) => pathTimeColor(value, range.max)
    : (value) => pathHeatColor(value, range);
  if (range.max <= range.min) {
    appendPathLegendRow(legendTarget, title, [{
      color: colorFor(range.min),
      label: format(range.min),
    }], 'all measured segments have the same value');
    return null;
  }
  const bins = pathValueBins(range, PATH_LEGEND_BIN_COUNT);
  const row = document.createElement('div');
  row.className = 'path-legend-row';
  const heading = document.createElement('span');
  heading.className = 'path-legend-title';
  heading.textContent = title;
  row.appendChild(heading);
  const chips = bins.map((bin, k) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'path-bin-chip';
    chip.title = 'hover to spotlight these path segments';
    const swatch = document.createElement('span');
    swatch.className = 'path-legend-swatch';
    swatch.style.background = colorFor((bin.min + bin.max) / 2);
    const label = document.createElement('span');
    label.textContent = format(bin.min) + '–' + format(bin.max);
    chip.append(swatch, label);
    chip.addEventListener('mouseenter', () => setPathHighlightBin(k));
    chip.addEventListener('mouseleave', () => setPathHighlightBin(-1));
    chip.addEventListener('focus', () => setPathHighlightBin(k));
    chip.addEventListener('blur', () => setPathHighlightBin(-1));
    row.appendChild(chip);
    return chip;
  });
  if (range.trimmed > 0) {
    const note = document.createElement('span');
    note.className = 'path-legend-note';
    note.textContent = range.trimmed + ' extreme segment'
      + (range.trimmed === 1 ? '' : 's') + ' clipped to the shown color range';
    row.appendChild(note);
  }
  legendTarget.appendChild(row);
  return { bins, chips, colorFor, format };
}

function pathGapDurationText(dtMs) {
  return dtMs < 1000
    ? Math.round(dtMs) + 'ms away'
    : (dtMs / 1000).toFixed(1) + 's away';
}

// Everything visual on the canvas, painted from lastPathState so a legend
// hover can repaint with a spotlight without rebuilding legends or state.
function paintPathCanvas() {
  const state = lastPathState;
  if (state === null || pathCanvas === null) return;
  const ctx = state.ctx;
  ctx.clearRect(0, 0, state.width, state.height);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const spotlight = pathHighlightBin >= 0 && state.legend !== null;

  if (state.drawView) {
    ctx.lineWidth = settings.pathView === 'raw-path' ? 3 : 4.25;
    for (const segment of state.segments) {
      if (trace.t[segment.to] > state.cutoff) continue;
      const role = state.lessRoles[segment.decisionIndex];
      if (segment.gap && PATH_POLYLINE_VIEWS.has(settings.pathView)) {
        ctx.save();
        ctx.setLineDash([6, 5]);
        ctx.lineWidth = 1.75;
        ctx.strokeStyle = '#78909c';
        ctx.beginPath();
        ctx.moveTo(state.points[segment.from][0], state.points[segment.from][1]);
        ctx.lineTo(state.points[segment.to][0], state.points[segment.to][1]);
        ctx.stroke();
        ctx.restore();
        continue;
      }
      const show = settings.pathView === 'raw-path'
        || (settings.pathView === 'less-useful'
          ? role && (role.less || role.after)
          : settings.pathView !== 'click-locations' && Number.isFinite(segment.value));
      if (!show) continue;
      if (settings.pathView === 'raw-path') {
        ctx.strokeStyle = pathTimeColor(trace.t[segment.to], state.endT);
      } else if (settings.pathView === 'less-useful') {
        ctx.strokeStyle = role.less ? '#d95f02' : '#2e7d32';
      } else {
        ctx.strokeStyle = pathHeatColor(segment.value, state.range);
      }
      let alpha = 1;
      let width = settings.pathView === 'raw-path' ? 3 : 4.25;
      if (spotlight) {
        const binValue = settings.pathView === 'raw-path'
          ? trace.t[segment.to] : segment.value;
        if (pathBinIndex(state.legend.bins, binValue) === pathHighlightBin) {
          width += 1.75;
        } else {
          alpha = 0.14;
        }
      }
      ctx.globalAlpha = alpha;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(state.points[segment.from][0], state.points[segment.from][1]);
      ctx.lineTo(state.points[segment.to][0], state.points[segment.to][1]);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
  }

  const drawDot = (x, y, color, radius = 4) => {
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, 2 * Math.PI);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = 1.25;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
  };
  const drawLabel = (x, y, text, color) => {
    ctx.font = 'bold 10px Arial, sans-serif';
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#ffffff';
    ctx.strokeText(text, x + 6, y - 5);
    ctx.fillStyle = color;
    ctx.fillText(text, x + 6, y - 5);
  };

  // Off-screen durations: a dashed connector says data is missing; the label
  // says exactly how long the cursor was away.
  if (state.drawView && PATH_POLYLINE_VIEWS.has(settings.pathView)) {
    for (const gap of state.gaps) {
      if (gap.kind !== 'away' || trace.t[gap.to] > state.cutoff) continue;
      const midX = (state.points[gap.from][0] + state.points[gap.to][0]) / 2;
      const midY = (state.points[gap.from][1] + state.points[gap.to][1]) / 2;
      drawLabel(midX, midY, pathGapDurationText(gap.dtMs), '#37474f');
    }
  }

  if (state.drawView
      && (settings.pathView === 'raw-path' || settings.pathView === 'click-locations')) {
    for (let i = 0; i < state.clicks.length; i++) {
      const click = state.clicks[i];
      if (click.t > state.cutoff) continue;
      const color = (click.action === 'flag-place' || click.action === 'flag-remove'
        || (click.action === undefined && click.kind === 'rdown')) ? '#c62828'
        : click.action === 'chord' ? '#2e7d32' : '#174ea6';
      drawDot(click.px, click.py, color, settings.pathView === 'click-locations' ? 4.5 : 4);
      if (settings.pathView === 'click-locations') {
        drawLabel(click.px, click.py, String(i + 1), color);
      }
    }
  }

  if (state.drawView && settings.pathView === 'less-useful') {
    for (let i = 0; i < state.decisionPoints.length; i++) {
      const decision = state.decisionPoints[i];
      if (decision.t > state.cutoff) continue;
      const role = state.lessRoles[i];
      if (!(role.before || role.less || role.after)) continue;
      const color = role.less ? '#d95f02' : role.after ? '#2e7d32' : '#174ea6';
      drawDot(decision.px, decision.py, color);
      if (i > 0 && (role.less || role.after)) {
        const gap = decision.t - state.decisionPoints[i - 1].t;
        drawLabel(decision.px, decision.py, gap < 1000 ? Math.round(gap) + 'ms'
          : (gap / 1000).toFixed(2) + 's', color);
      }
    }
  }

  // Review mode action markers are hollow rings with a white halo, so the
  // number glyph, flag, or badge under the exact click spot stays readable.
  const drawRingMarker = (x, y, color, radius = 5.5) => {
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, 2 * Math.PI);
    ctx.lineWidth = 4.5;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, 2 * Math.PI);
    ctx.lineWidth = 2.25;
    ctx.strokeStyle = color;
    ctx.stroke();
  };

  if (replayEnabled) {
    // Rough-movement underlay up to the shown moment.
    if (settings.replayOverlays.movement && state.rough !== null) {
      ctx.lineWidth = 5.5;
      ctx.strokeStyle = REPLAY_ENCODINGS.movement.color;
      ctx.globalAlpha = 0.85;
      for (let i = 1; i < trace.t.length; i++) {
        if (!state.rough[i] || trace.t[i] > state.cutoff) continue;
        ctx.beginPath();
        ctx.moveTo(state.points[i - 1][0], state.points[i - 1][1]);
        ctx.lineTo(state.points[i][0], state.points[i][1]);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }
    // Pointless / purposeful click layers up to the shown moment.
    if (settings.replayOverlays.pointless || settings.replayOverlays.purposeful) {
      for (let i = 0; i < state.decisionPoints.length; i++) {
        const decision = state.decisionPoints[i];
        if (decision.t > state.cutoff) continue;
        const less = decision.less;
        if (less && settings.replayOverlays.pointless) {
          const color = REPLAY_ENCODINGS.pointless.color;
          drawRingMarker(decision.px, decision.py, color);
          drawLabel(decision.px, decision.py, String(i + 1), color);
        } else if (!less && settings.replayOverlays.purposeful) {
          const color = REPLAY_ENCODINGS.purposeful.color;
          drawRingMarker(decision.px, decision.py, color);
          drawLabel(decision.px, decision.py, String(i + 1), color);
        }
      }
    }
    // The exact input spot of the displayed action — for a chord, the pixel
    // the chord was performed at.
    const current = state.decisionPoints[state.replayIndex];
    if (current !== undefined) {
      const gold = REPLAY_ENCODINGS.crosshair.color;
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(current.px, current.py, 8, 0, 2 * Math.PI);
      ctx.lineWidth = 4.5;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(current.px, current.py, 8, 0, 2 * Math.PI);
      ctx.lineWidth = 2.25;
      ctx.strokeStyle = gold;
      ctx.stroke();
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        ctx.beginPath();
        ctx.moveTo(current.px + dx * 4, current.py + dy * 4);
        ctx.lineTo(current.px + dx * 12, current.py + dy * 12);
        ctx.lineWidth = 4;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(current.px + dx * 4, current.py + dy * 4);
        ctx.lineTo(current.px + dx * 12, current.py + dy * 12);
        ctx.lineWidth = 2;
        ctx.strokeStyle = gold;
        ctx.stroke();
      }
      // The action word gets a solid pill so it stays readable over cell
      // rings and glyphs. It is centered just above the crosshair arms, so
      // it never covers the acted square itself, and clamped to the canvas
      // so it never runs off the board edge.
      ctx.font = 'bold 10px Arial, sans-serif';
      const text = current.action;
      const textWidth = ctx.measureText(text).width;
      const pillW = textWidth + 8;
      const pillH = 14;
      const pillX = Math.max(2, Math.min(state.width - pillW - 2, current.px - pillW / 2));
      const pillY = Math.max(2, Math.min(state.height - pillH - 2, current.py - 14 - pillH));
      ctx.beginPath();
      ctx.roundRect(pillX, pillY, pillW, pillH, 4);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.lineWidth = 1.25;
      ctx.strokeStyle = gold;
      ctx.stroke();
      ctx.fillStyle = '#8a6100';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, pillX + 4, pillY + pillH / 2 + 0.5);
      ctx.textBaseline = 'alphabetic';
    }
    // Theory-of-Mind board overlays: simulated visual attention focus halo,
    // abandoned frontier check ring, and misclick intended-aim arrow.
    if (lastReplayToM !== null && config.width > 0 && config.height > 0) {
      const grid = BoardGrid.cellGrid({ left: 0, top: 0, width: state.width, height: state.height,
        boardWidth: config.width, boardHeight: config.height, cellSize: settings.cellSize });
      const cellW = grid.cellW;
      const cellH = grid.cellH;
      const cellToPx = (cx, cy) => [grid.left + cx * cellW, grid.top + cy * cellH];

      const focus = lastReplayToM.attention.focusCells || [];
      if (focus.length > 0) {
        let minC = config.width;
        let maxC = -1;
        let minR = config.height;
        let maxR = -1;
        for (const cIdx of focus) {
          const c = cIdx % config.width;
          const r = Math.floor(cIdx / config.width);
          if (c < minC) minC = c;
          if (c > maxC) maxC = c;
          if (r < minR) minR = r;
          if (r > maxR) maxR = r;
        }
        const [fx0, fy0] = cellToPx(minC - 0.15, minR - 0.15);
        const [fx1, fy1] = cellToPx(maxC + 1.15, maxR + 1.15);
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(fx0, fy0, fx1 - fx0, fy1 - fy0, 6);
        ctx.fillStyle = 'rgba(0, 87, 217, 0.06)';
        ctx.fill();
        ctx.setLineDash([5, 4]);
        ctx.lineWidth = 2;
        ctx.strokeStyle = 'rgba(0, 87, 217, 0.58)';
        ctx.stroke();
        ctx.restore();
      }

      const ab = lastReplayToM.attention.abandonedFocus;
      if (ab !== null) {
        const [ax, ay] = cellToPx(ab.x, ab.y);
        ctx.save();
        ctx.beginPath();
        ctx.setLineDash([4, 3]);
        ctx.arc(ax, ay, cellW * 0.9, 0, Math.PI * 2);
        ctx.lineWidth = 2.2;
        ctx.strokeStyle = '#6e22a8';
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.font = 'bold 10px Arial, sans-serif';
        const lbl = 'checked ' + ab.durMs + 'ms';
        const lw = ctx.measureText(lbl).width + 8;
        const lx = Math.max(2, Math.min(state.width - lw - 2, ax - lw / 2));
        const ly = Math.max(2, ay - cellW * 0.9 - 16);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
        ctx.fillRect(lx, ly, lw, 14);
        ctx.strokeStyle = '#6e22a8';
        ctx.lineWidth = 1;
        ctx.strokeRect(lx, ly, lw, 14);
        ctx.fillStyle = '#5a189a';
        ctx.textBaseline = 'middle';
        ctx.fillText(lbl, lx + 4, ly + 7.5);
        ctx.restore();
      }

      if (lastReplayToM.intent.kind === 'spatial-aim-slip' && lastReplayToM.intent.intendedCell !== null && current !== undefined) {
        const ic = lastReplayToM.intent.intendedCell;
        const [ix, iy] = cellToPx((ic % config.width) + 0.5, Math.floor(ic / config.width) + 0.5);
        ctx.save();
        ctx.beginPath();
        ctx.setLineDash([4, 3]);
        ctx.moveTo(current.px, current.py);
        ctx.lineTo(ix, iy);
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = '#d95f02';
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(ix, iy, 5, 0, Math.PI * 2);
        ctx.fillStyle = '#d95f02';
        ctx.fill();
        ctx.restore();
      }
    }
  }
}

function renderPathOverlay() {
  // Build the whole legend offscreen before replacing it. Clearing the live
  // legend before measuring the board temporarily shrinks the sidebar and
  // clamps its scroll position, even within one synchronous render.
  const legendTarget = document.createDocumentFragment();
  buildPathOverlay(legendTarget);
  pathViewLegend.replaceChildren(legendTarget);
  pathViewLegend.hidden = pathViewLegend.childElementCount === 0;
  scheduleBoardLayout();
}

function buildPathOverlay(legendTarget) {
  removePathCanvas();
  pathHighlightBin = -1;
  lastPathState = null;
  hidePathTooltip();
  if (!pathViewAvailable() || !settings.replayAnalysis) return;
  const decisions = pathDecisionEvents(trace.events);
  const drawView = settings.pathView !== 'off'
    && (decisions.length > 0 || settings.pathView === 'raw-path');
  if (settings.pathView !== 'off' && !drawView) {
    appendPathLegendRow(legendTarget, 'path', [], 'no recorded decision locations');
  }
  // Review mode keeps a canvas alive even with the path off: the exact
  // click-spot crosshair and the click/movement layers live there.
  if (!drawView && !replayEnabled) {
    appendReplayLegend(legendTarget);
    return;
  }
  const rect = boardElement.getBoundingClientRect();
  const canvas = document.createElement('canvas');
  canvas.id = 'path-canvas';
  // The layout events measured the board's border box; absolute children
  // are placed relative to the padding box, so the canvas backs out by
  // the border widths to cover exactly what was measured.
  canvas.style.left = -boardElement.clientLeft + 'px';
  canvas.style.top = -boardElement.clientTop + 'px';
  canvas.style.width = rect.width + 'px';
  canvas.style.height = rect.height + 'px';
  const scale = window.devicePixelRatio;
  canvas.width = Math.round(rect.width * scale);
  canvas.height = Math.round(rect.height * scale);
  boardElement.appendChild(canvas);
  pathCanvas = canvas;
  if (pathResizeObserver === null) {
    pathResizeObserver = new ResizeObserver(() => {
      if (pathCanvas === null) return;
      if (replayEnabled) renderReplayFrame();
      else renderPathOverlay();
    });
    pathResizeObserver.observe(boardElement);
  }
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  const travel = sampleTravelPx(trace.x, trace.y, liveMergedObservations());
  const segments = drawView ? pathSegments(decisions, travel) : [];
  const endT = trace.t.length === 0 ? 0 : trace.t[trace.t.length - 1];
  const replayIndex = Math.max(0, Math.min(decisions.length - 1, replayStep));
  const cutoff = replayEnabled && decisions.length > 0
    ? decisions[replayIndex].t
    : Infinity;
  const range = settings.pathView === 'progress'
    ? { min: 0, max: 1, trimmed: 0 }
    : pathDisplayRange(segments.map((segment) => segment.value));
  let legend = null;
  const gaps = drawView && PATH_POLYLINE_VIEWS.has(settings.pathView)
    ? pathTraceGaps(trace.t, trace.x, trace.y) : [];
  if (drawView) {
    if (settings.pathView === 'movement-speed') {
      legend = appendPathBinLegend(legendTarget, 'movement speed', range,
        (value) => Math.round(value) + ' px/s');
    } else if (settings.pathView === 'click-speed') {
      legend = appendPathBinLegend(legendTarget, 'click speed', range,
        (value) => value.toFixed(2) + '/s');
    } else if (settings.pathView === 'progress') {
      legend = appendPathBinLegend(legendTarget, 'game progress', range,
        (value) => Math.round(value * 100) + '% uncovered');
    } else if (settings.pathView === 'raw-path') {
      legend = appendPathBinLegend(legendTarget, 'raw path · elapsed trace time',
        { min: 0, max: endT, trimmed: 0 },
        (value) => (value / 1000).toFixed(1) + 's', { time: true });
      appendPathLegendRow(legendTarget, 'click markers', [
        { color: '#174ea6', label: 'left-button release', dot: true },
        { color: '#2e7d32', label: 'chord', dot: true },
        { color: '#c62828', label: 'right-button press', dot: true },
      ]);
    } else if (settings.pathView === 'click-locations') {
      const chordCount = pathClickActions(trace.events)
        .filter((click) => click.action === 'chord').length;
      appendPathLegendRow(legendTarget, 'numbered click locations', [
        { color: '#174ea6', label: 'left-button release', dot: true },
        { color: '#2e7d32', label: 'chord — left release on a satisfied number', dot: true },
        { color: '#c62828', label: 'right-button press', dot: true },
      ], 'numbers are raw input order · ' + chordCount + ' chord'
        + (chordCount === 1 ? '' : 's') + ' detected');
    } else if (settings.pathView === 'less-useful') {
      const count = decisions.filter(pathDecisionIsLessUseful).length;
      appendPathLegendRow(legendTarget, 'less-useful episodes', [
        { color: '#174ea6', label: 'last useful click', dot: true },
        { color: '#d95f02', label: 'mistake-tagged action / path' },
        { color: '#2e7d32', label: 'next useful action / path' },
      ], count + ' mistake-tagged action' + (count === 1 ? '' : 's')
        + ' · time labels measure each action-to-action segment');
    }
    if (gaps.some((gap) => gap.kind === 'away')) {
      appendPathLegendRow(legendTarget, 'data gaps', [
        { color: '#78909c', label: 'dashed = no cursor samples · “away” label = how long the cursor was gone' },
      ]);
    }
    if (legend !== null) {
      appendPathLegendRow(legendTarget, 'hover', [],
        'mouse over a legend range to spotlight its segments; mouse over the path to read the exact value');
    }
  }
  appendReplayLegend(legendTarget);
  const mapper = pathPointMapper(rect.width, rect.height);
  const points = trace.t.map((t, i) => mapper(t, trace.x[i], trace.y[i]));
  const lessRoles = pathLessUsefulRoles(decisions);
  const clickMapper = pathPointMapper(rect.width, rect.height);
  const clicks = pathClickActions(trace.events).map((click) => {
    const [px, py] = clickMapper(click.t, click.x, click.y);
    return { ...click, px, py };
  });
  const decisionMapper = pathPointMapper(rect.width, rect.height);
  const decisionPoints = decisions.map((decision) => {
    const [px, py] = decisionMapper(decision.t, decision.x, decision.y);
    return {
      t: decision.t,
      px,
      py,
      less: pathDecisionIsLessUseful(decision),
      action: decision.evaluation.action,
    };
  });
  const rough = replayEnabled && settings.replayOverlays.movement
    ? pathRoughSegments(trace.t, trace.x, trace.y, travel) : null;
  lastPathState = {
    ctx,
    width: rect.width,
    height: rect.height,
    drawView,
    segments,
    points,
    range,
    legend,
    endT,
    cutoff,
    lessRoles,
    clicks,
    decisionPoints,
    gaps,
    rough,
    replayIndex,
  };
  paintPathCanvas();
}

// Path hover: nearest drawn segment within reach reports its exact value in
// a tooltip and lights the matching legend chip (which in turn spotlights
// the whole class). Listening on the board keeps the canvas input-inert.
function pathSegmentAtPoint(px, py) {
  const state = lastPathState;
  if (state === null || !state.drawView || state.legend === null) return null;
  const reach = 8;
  let best = null;
  let bestDistance = reach;
  for (const segment of state.segments) {
    if (segment.gap || trace.t[segment.to] > state.cutoff) continue;
    const binValue = settings.pathView === 'raw-path'
      ? trace.t[segment.to] : segment.value;
    if (!Number.isFinite(binValue)) continue;
    const [x1, y1] = state.points[segment.from];
    const [x2, y2] = state.points[segment.to];
    if (px < Math.min(x1, x2) - reach || px > Math.max(x1, x2) + reach
        || py < Math.min(y1, y2) - reach || py > Math.max(y1, y2) + reach) {
      continue;
    }
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lengthSq = dx * dx + dy * dy;
    const t = lengthSq === 0 ? 0
      : Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lengthSq));
    const distance = Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
    if (distance < bestDistance) {
      bestDistance = distance;
      best = { segment, binValue };
    }
  }
  return best;
}

boardElement.addEventListener('mousemove', (event) => {
  if (lastPathState === null || lastPathState.legend === null
      || pathCanvas === null) return;
  const rect = pathCanvas.getBoundingClientRect();
  const hit = pathSegmentAtPoint(
    event.clientX - rect.left, event.clientY - rect.top);
  if (hit === null) {
    hidePathTooltip();
    setPathHighlightBin(-1);
    return;
  }
  const legend = lastPathState.legend;
  showPathTooltip(event.clientX, event.clientY, legend.format(hit.binValue));
  setPathHighlightBin(pathBinIndex(legend.bins, hit.binValue));
});

boardElement.addEventListener('mouseleave', () => {
  if (lastPathState === null) return;
  hidePathTooltip();
  setPathHighlightBin(-1);
});

function renderPathView() {
  if (!replayEnabled) restoreFinishedBoard();
  removePathCanvas();
  renderPathViewControls();
  if (replayEnabled && pathViewAvailable()) {
    renderReplayFrame();
  } else {
    removeReplayCallouts();
    if (settings.replayAnalysis && pathViewAvailable()) renderReplayEndMentation();
    renderPathOverlay();
    renderReplayMoment();
  }
}

// The path views color one path line, so one shows at a time: pressing
// another switches to it, and pressing the shown one turns the path off.
for (const button of pathViewButtons) {
  button.addEventListener('click', () => {
    const id = button.dataset.pathView;
    if (!PATH_VIEW_IDS.has(id)) throw new Error('unknown path view: ' + id);
    updateSettings({ pathView: settings.pathView === id ? 'off' : id });
    renderPathView();
  });
}

//-------PATH REPLAY: PLAYBACK-------

// Playback runs the trace clock at real speed from the shown moment, one
// animation frame at a time, and stops at the finished board.
let replayPlaybackFrame = 0;
let replayPlaybackLastMs = 0;

function renderReplayPlayButton() {
  const playing = replayPlaybackFrame !== 0;
  replayPlay.classList.toggle('playing', playing);
  replayPlay.setAttribute('aria-label', playing ? 'Pause' : 'Play');
  replayPlay.title = playing ? 'Pause' : 'Play at the pace it was played';
}

function stopReplayPlayback() {
  if (replayPlaybackFrame === 0) return;
  cancelAnimationFrame(replayPlaybackFrame);
  replayPlaybackFrame = 0;
  renderReplayPlayButton();
}

function advanceReplayPlayback() {
  const now = performance.now();
  const timeMs = replayTimeMs + (now - replayPlaybackLastMs);
  replayPlaybackLastMs = now;
  moveReplayTime(timeMs);
  if (replayTimeMs < currentReplayTimeline().endT) {
    replayPlaybackFrame = requestAnimationFrame(advanceReplayPlayback);
  } else {
    replayPlaybackFrame = 0;
    renderReplayPlayButton();
  }
}

replayPlay.addEventListener('click', () => {
  if (replayPlaybackFrame !== 0) {
    stopReplayPlayback();
    return;
  }
  // From the finished board, play starts over, as a video does at its end;
  // from a hover preview, it plays on from the moment previewed.
  replayPreviewReturnTime = null;
  const timeline = currentReplayTimeline();
  if (replayTimeMs >= timeline.endT) moveReplayTime(timeline.startT);
  replayPlaybackLastMs = performance.now();
  replayPlaybackFrame = requestAnimationFrame(advanceReplayPlayback);
  renderReplayPlayButton();
});

replayFirst.addEventListener('click', () => setReplayTime(currentReplayTimeline().startT));
replayLast.addEventListener('click', () => setReplayTime(currentReplayTimeline().endT));

function stepReplayMoment(direction) {
  const timeline = currentReplayTimeline();
  setReplayTime(direction < 0 ? replayPreviousMoment(timeline, replayTimeMs)
    : replayNextMoment(timeline, replayTimeMs));
}

replayPrevious.addEventListener('click', () => stepReplayMoment(-1));
replayNext.addEventListener('click', () => stepReplayMoment(1));

replaySlider.addEventListener('input', () => {
  setReplayTime(replaySliderTime(currentReplayTimeline(), Number(replaySlider.value)));
});

// The slider's own arrow keys would move it by one of its positions: they
// jump between actions as the buttons do.
replaySlider.addEventListener('keydown', (event) => {
  if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') stepReplayMoment(-1);
  else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') stepReplayMoment(1);
  else if (event.key === 'Home') setReplayTime(currentReplayTimeline().startT);
  else if (event.key === 'End') setReplayTime(currentReplayTimeline().endT);
  else return;
  event.preventDefault();
});

replayAnalysisButton.addEventListener('click', () => {
  updateSettings({ replayAnalysis: !settings.replayAnalysis });
  if (settings.replayAnalysis) delete replayMentation.dataset.mode;
  renderPathView();
  if (settings.replayAnalysis && replayEnabled) scheduleReplayPrecompute();
});

for (const button of replayOverlayButtons) {
  button.addEventListener('click', () => {
    const key = button.dataset.replayOverlay;
    if (!(key in settings.replayOverlays)) throw new Error('unknown replay overlay: ' + key);
    updateSettings({ replayOverlays: { ...settings.replayOverlays, [key]: !settings.replayOverlays[key] } });
    renderPathView();
  });
}

document.addEventListener('keydown', (event) => {
  if (!pathViewAvailable() || replayDecisionCount() === 0) return;
  if (!replayControls.checkVisibility()) return;
  if (event.target instanceof HTMLElement
      && event.target.matches(
        'input, select, textarea, button, summary, [contenteditable], [tabindex]')) return;
  if (event.key === 'ArrowLeft') {
    event.preventDefault();
    stepReplayMoment(-1);
  } else if (event.key === 'ArrowRight') {
    event.preventDefault();
    stepReplayMoment(1);
  }
});
