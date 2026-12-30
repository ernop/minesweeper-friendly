'use strict';

// One game on the board: the top panel (LCDs and face), board helpers, the
// board generator glue and Generator menu, the new-game flow, reveal / flag /
// chord, win and loss, and Guardian Angel (live redraw, post-game chip, and
// guess-ledger mode gate).

//-------TOP PANEL (LCD digits, face icons)-------

const LCD_MIN = -99;
const LCD_MAX = 999;
const TIMER_CAP_SECONDS = 999;

// Seven-segment layout in a 13x23 viewBox. Segment -> polygon points.
const SEGMENT_POINTS = {
  A: '1,0 12,0 10,2 3,2',
  B: '13,1 13,11 11,9.5 11,3',
  C: '13,12 13,22 11,20 11,13.5',
  D: '1,23 3,21 10,21 12,23',
  E: '0,12 2,13.5 2,20 0,22',
  F: '0,1 2,3 2,9.5 0,11',
  G: '1.5,11.5 3,10.5 10,10.5 11.5,11.5 10,12.5 3,12.5',
};

const DIGIT_SEGMENTS = {
  '0': 'ABCDEF',
  '1': 'BC',
  '2': 'ABGED',
  '3': 'ABGCD',
  '4': 'FGBC',
  '5': 'AFGCD',
  '6': 'AFGEDC',
  '7': 'ABC',
  '8': 'ABCDEFG',
  '9': 'ABCFGD',
  '-': 'G',
};

// The status button shows a still dove (peace) during normal play,
// an olive branch on win, and a broken heart on loss.
const DOVE_BODY = '<path d="M6 9.5 Q6.5 5.8 10.5 6.3 Q14.5 6.8 16.5 9 Q20.5 10.5 24 9.5 L21.5 12 L23.5 14.5 Q17.5 18.5 12 17.5 Q7 16.5 6 12 Q5.6 10.6 6 9.5 Z" fill="#ffffff" stroke="#000" stroke-width="1.1"/>';
const DOVE_BEAK = '<path d="M6.2 8.8 L3 10 L6.2 11.2 Z" fill="#f0a020"/>';
const DOVE_EYE = '<circle cx="8.7" cy="8.8" r="0.75"/>';
const DOVE_WING_FOLDED = '<path d="M10.5 10.5 Q14.5 8.5 17.5 10 Q14.5 13.5 10.5 10.5 Z" fill="#dddddd" stroke="#000" stroke-width="0.9"/>';
const OLIVE_BRANCH = '<path d="M3 10.8 Q1.6 12.6 2.4 14.8" fill="none" stroke="#2e7d32" stroke-width="0.9"/><ellipse cx="1.7" cy="12.3" rx="1.4" ry="0.75" transform="rotate(-35 1.7 12.3)" fill="#43a047"/><ellipse cx="3.5" cy="13.9" rx="1.4" ry="0.75" transform="rotate(30 3.5 13.9)" fill="#43a047"/>';
const BROKEN_HEART = '<path d="M13 21.5 C5.5 15.5 4.5 9.5 8 7.3 C10.6 5.8 12.4 7.6 13 9.2 C13.6 7.6 15.4 5.8 18 7.3 C21.5 9.5 20.5 15.5 13 21.5 Z" fill="#d32f2f" stroke="#000" stroke-width="1"/><path d="M13 8.8 L11.6 11.5 L13.8 14 L12 17 L13.4 19.5" fill="none" stroke="#ffffff" stroke-width="1.3"/>';

const FACE_SVGS = {
  smile: faceSvg(DOVE_BODY + DOVE_WING_FOLDED + DOVE_EYE + DOVE_BEAK),
  dead: faceSvg(BROKEN_HEART),
  cool: faceSvg(DOVE_BODY + DOVE_WING_FOLDED + DOVE_EYE + DOVE_BEAK + OLIVE_BRANCH),
};

function faceSvg(features) {
  return '<svg viewBox="0 0 26 26">' + features + '</svg>';
}

function buildLcd(container) {
  for (let d = 0; d < 3; d++) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 13 23');
    for (const [name, points] of Object.entries(SEGMENT_POINTS)) {
      const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
      poly.setAttribute('points', points);
      poly.dataset.segment = name;
      svg.appendChild(poly);
    }
    container.appendChild(svg);
  }
}

function setLcd(container, value) {
  const clamped = Math.max(LCD_MIN, Math.min(LCD_MAX, value));
  if (container.dataset.value === String(clamped)) return;
  container.dataset.value = String(clamped);
  const text = clamped < 0
    ? '-' + String(-clamped).padStart(2, '0')
    : String(clamped).padStart(3, '0');
  const digits = container.querySelectorAll('svg');
  for (let d = 0; d < 3; d++) {
    const litSegments = DIGIT_SEGMENTS[text[d]];
    for (const poly of digits[d].querySelectorAll('polygon')) {
      poly.classList.toggle('on', litSegments.includes(poly.dataset.segment));
    }
  }
}

//-------BOARD HELPERS-------

function neighbors(index) {
  return GuardianAngel.neighbors(index, config.width, config.height);
}

// Mines are placed on the first reveal so that cell is never a mine
// (first-click safety, as on minesweeper.online standard mode).
function applyMineMap(mineAt) {
  if (mineAt.length !== cells.length) throw new Error('mine map does not match the board');
  for (let i = 0; i < cells.length; i++) cells[i].mine = !!mineAt[i];
  for (let i = 0; i < cells.length; i++) {
    cells[i].adjacent = cells[i].mine ? 0 : neighbors(i).filter((n) => cells[n].mine).length;
  }
  minesPlaced = true;
}

//-------BOARD GENERATORS (registry in generators.js)-------

// Which modes place mines with the selected board generator: all but the
// trials, whose sessions build their fixed identities with the default
// generator.
function generatorAppliesToMode(mode) {
  return !Trial.isPlayMode(mode);
}

// The generator the current settings select across all board sizes in every
// mode that uses a generator (only Trial modes keep fixed uniform identities).
function activeGenerator() {
  if (!generatorAppliesToMode(settings.playMode)) {
    return BoardGenerators.uniformGenerator();
  }
  const id = settings.boardGenerator;
  return { id, params: BoardGenerators.paramsFrom(id, settings.boardGeneratorParams[id]) };
}

function placeMines(safeIndex) {
  applyMineMap(BoardGenerators.place(
    gameGenerator, config.width, config.height, config.mines, safeIndex, gameRandom));
}

function placeMinesForPlayMode(safeIndex) {
  if (Trial.isPlayMode(settings.playMode)) {
    if (trialPresentation === null) throw new Error('trial presentation missing at placement');
    applyMineMap(trialPresentation.mines);
    return;
  }
  placeMines(safeIndex);
}

function buildBoardGeneratorSwitcher() {
  boardGeneratorSelect.textContent = '';
  let currentGroupLabel = null;
  let currentGroupNode = null;
  for (const spec of BoardGenerators.SPECS) {
    const option = document.createElement('option');
    option.value = spec.id;
    option.textContent = spec.label;
    option.title = spec.describe;
    if (!spec.group) {
      boardGeneratorSelect.appendChild(option);
      currentGroupLabel = null;
      currentGroupNode = null;
    } else {
      if (spec.group !== currentGroupLabel) {
        currentGroupNode = document.createElement('optgroup');
        currentGroupNode.label = spec.group;
        boardGeneratorSelect.appendChild(currentGroupNode);
        currentGroupLabel = spec.group;
      }
      currentGroupNode.appendChild(option);
    }
  }
  boardGeneratorSelect.disabled = false;
  boardGeneratorSelect.value = settings.boardGenerator;
  boardGeneratorSelect.addEventListener('change', () => setBoardGenerator(boardGeneratorSelect.value));
}

function setBoardGenerator(id) {
  BoardGenerators.byId(id); // throws on an unknown id
  if (coopActive() && coopViewingBoard()) {
    if (coopIsObserver()) {
      syncGameChoice();
      coopSetLiveStatus('Stop observing to change generator.', false, 2500);
      return;
    }
    const gen = { id, params: BoardGenerators.paramsFrom(id, settings.boardGeneratorParams[id]) };
    coopSendConfigureFromUI(config, gen);
    return;
  }
  if (id === settings.boardGenerator) return;
  settings.boardGenerator = id;
  saveSettings();
  syncGameChoice();
  newGame();
}

//-------GAME FLOW-------

// A game end paints the finished board, face, and counters in the ending
// input's own frame, as fast as any other click. The outcome and final time
// shell follows one frame later, and only after that paint does the result
// pipeline (record and trace capture, analysis jobs, every post-game chart)
// begin. Each step waits for a frame callback followed by a timer, which
// crosses a paint boundary. The fallback finalizes promptly if animation
// frames are throttled.
let pendingResultOutcome = null;
let pendingResultEndedAt = null;
let pendingResultShellShown = false;
let pendingResultFrame = null;
let pendingResultTimer = null;
let pendingResultFallbackTimer = null;

function afterNextPaint(step) {
  pendingResultFrame = requestAnimationFrame(() => {
    pendingResultFrame = null;
    pendingResultTimer = setTimeout(() => {
      pendingResultTimer = null;
      step();
    }, 0);
  });
}

function showPendingResultShell() {
  pendingResultShellShown = true;
  renderImmediateGameEnd(pendingResultOutcome);
}

function flushPendingResult() {
  if (pendingResultOutcome === null) return;
  if (!pendingResultShellShown) showPendingResultShell();
  const outcome = pendingResultOutcome;
  const endedAt = pendingResultEndedAt;
  pendingResultOutcome = null;
  pendingResultEndedAt = null;
  pendingResultShellShown = false;
  if (pendingResultFrame !== null) cancelAnimationFrame(pendingResultFrame);
  if (pendingResultTimer !== null) clearTimeout(pendingResultTimer);
  if (pendingResultFallbackTimer !== null) clearTimeout(pendingResultFallbackTimer);
  pendingResultFrame = null;
  pendingResultTimer = null;
  pendingResultFallbackTimer = null;
  reportResult(outcome, endedAt);
}

function renderImmediateGameEnd(outcome) {
  resultSummary.textContent = '';
  clearResultStats();
  resultAnalysis.textContent = '';
  resultRanks.textContent = '';

  const statsGrid = document.createElement('div');
  statsGrid.id = 'stats-grid';
  statsGrid.className = 'immediate-stats';
  statsGrid.setAttribute('aria-label', 'Final time');
  const label = document.createElement('span');
  label.className = 'stat-label';
  label.textContent = 'Time';
  const value = document.createElement('span');
  value.className = 'stat-value';
  value.textContent = (finalTimeMs / 1000).toFixed(3) + 's';
  statsGrid.append(label, value);
  resultStats.appendChild(statsGrid);

  const loading = document.createElement('div');
  loading.className = 'result-loading';
  loading.setAttribute('role', 'status');
  loading.textContent = 'loading results\u2026';
  resultRanks.appendChild(loading);
  // Reveal the shell in its docked details column before this task paints.
  syncBoardLayout();
}

function reportResultAfterPaint(outcome) {
  if (pendingResultOutcome !== null) flushPendingResult();
  pendingResultOutcome = outcome;
  pendingResultEndedAt = Date.now();
  pendingResultShellShown = false;
  pendingResultFallbackTimer = setTimeout(flushPendingResult, 250);
  afterNextPaint(() => {
    showPendingResultShell();
    afterNextPaint(flushPendingResult);
  });
}

const playQuietTargets = typeof document !== 'undefined' && typeof document.querySelectorAll === 'function'
  ? [...document.querySelectorAll('.play-quiet-target')] : [];
let playChromeQuietOn = false;

function setPlayChromeQuiet(active) {
  const quiet = active && settings !== null && settings.quietWhilePlaying && !coopActive();
  if (quiet === playChromeQuietOn) return;
  playChromeQuietOn = quiet;
  for (const el of playQuietTargets) el.classList.toggle('play-quiet', quiet);
}

// `deal` false leaves the board undealt for a saved game to take its place,
// so modes that deal an opened board start no clock and leave no board in
// play.
function newGame(deal = true) {
  setPlayChromeQuiet(false);
  resultViewRevision++;
  // Preserve the just-finished game's mutable state if a programmatic restart
  // arrives in the brief post-paint finalization window.
  flushPendingResult();
  if (coopActive()) {
    playSpanEnd('restarted');
    coopOnNewGame();
    return;
  }
  rememberPreference('resultView', 'game');
  rememberPreference('reviewList', null);
  rememberPreference('replayPosition', { endedAt: null, step: 0 });
  if (Trial.isPlayMode(settings.playMode) && trialIsActive()
      && (trialSession.width !== config.width
        || trialSession.height !== config.height
        || trialSession.mines !== config.mines
        || trialSessionPlayMode() !== settings.playMode)) {
    abandonTrial();
  }
  syncTrialBoardVisibility(trialPhase());
  // A restart mid-game abandons the board (no record, no trace), but the
  // time played was real: close the play span so today's use keeps it, and
  // the session results count the board as abandoned.
  playSpanEnd('restarted');
  guardianAngelDetails = [];
  gameState = 'ready';
  minesPlaced = false;
  guardianAngelEnabledForGame = null;
  flagsCount = 0;
  revealedCount = 0;
  boardChangingClicks = 0;
  chordClicks = 0;
  noOpClicks = 0;
  inputActionCount = 0;
  flagsPlaced = 0;
  flagsRemoved = 0;
  unusedCorrectFlags = 0;
  activeFlagEpisodes = new Map();
  flagEpisodes = [];
  finalTimeMs = 0;
  startTime = 0;
  gameSeed = GameRandom.createSeed();
  gameRandom = GameRandom.fromSeed(gameSeed);
  firstRevealIndex = null;
  gameGenerator = activeGenerator();
  guardianAngelLive.textContent = '';
  clearInterval(timerInterval);
  timerInterval = null;
  leftDown = false;
  rightDown = false;
  chordGesture = false;
  pendingRightPress = null;
  pendingLeftChord = null;
  if (typeof clearHover === 'function') clearHover();
  if (typeof clearReplayHover === 'function') clearReplayHover();
  pressedIndices = [];

  cells = [];
  for (let i = 0; i < config.width * config.height; i++) {
    cells.push({ mine: false, revealed: false, flagged: false, exploded: false, adjacent: 0 });
  }

  document.documentElement.style.setProperty('--board-width', config.width);
  boardElement.textContent = '';
  cellElements = [];
  for (let i = 0; i < cells.length; i++) {
    const el = document.createElement('div');
    el.className = 'cell hidden';
    el.dataset.index = i;
    boardElement.appendChild(el);
    cellElements.push(el);
  }

  // Apply the saved preference after the rebuilt board has its final size,
  // but before beginTrace snapshots its initial viewport geometry.
  const modeOptionsWasHidden = modeOptions.hidden;
  const placed = applyBoardPosition();
  if (placed !== null) syncReplayBounds(placed.snapshot);
  beginTrace();
  beginMusicSampling();

  setLcd(mineCounter, config.mines);
  setLcd(timerDisplay, 0);
  setFace('smile');
  renderedResult = null;
  finalMotion = null;
  renderMotionStats();
  duringGameSourceId = null;
  // The board rebuild above removed the path overlay's canvas node; the
  // controls hide with the finished game they belonged to.
  pathCanvas = null;
  replayFinishedCells = null;
  stopReplayPlayback();
  replayPointer = null;
  replayPressedCells = [];
  replayEnabled = false;
  replayStep = 0;
  replayTimeMs = 0;
  replayPreviewReturnTime = null;
  cancelReplayPrecompute();
  replaySolverCache.clear();
  lastPathState = null;
  hidePathTooltip();
  renderPathView();
  resultSummary.textContent = '';
  clearResultStats();
  resultAnalysis.textContent = '';
  resultRanks.textContent = '';
  resultRanks.removeAttribute('aria-busy');
  // A reached limit or an infeasible generator closes the board before modes
  // that deal an already opened board get to deal it.
  boardDealtClosed = deal && playDayStageNow() === 'closed';
  const infeasible = deal && generatorAppliesToMode(settings.playMode)
    ? BoardGenerators.infeasibleReason(gameGenerator, config.width, config.height, config.mines)
    : null;
  boardGeneratorBlocked = infeasible !== null;
  if (deal && !boardDealtClosed && Trial.isPlayMode(settings.playMode) && trialIsActive()) setupTrialBoard();
  else trialPresentation = null;
  if (deal && !boardDealtClosed && pregenActive() && !boardGeneratorBlocked) setupPregenBoard();
  else pregenCurrent = null;
  if (deal && !boardGeneratorBlocked && boardLabActive()) buildLabBoard();
  if (deal && !boardGeneratorBlocked && endgameDrillActive()) setupEndgameDrill();
  else drillCurrent = null;
  document.title = 'Minesweeper - ' + playModeLabel();
  renderTrialChrome();
  renderPregenChrome();
  renderDrillChrome();
  coachReset();
  renderPregenCharts();
  syncLabChrome();
  const canReuseSnapshot = placed !== null && !placed.snapshot.trialNoBoard
    && !gameArea.classList.contains('trial-no-board') && !gameArea.classList.contains('coop-no-board')
    && boardLabPanel.hidden && !boardGeneratorBlocked && coachBar.hidden && coopBar.hidden
    && modeOptions.hidden === modeOptionsWasHidden;
  syncGameSidebar(canReuseSnapshot ? placed.snapshot : null, canReuseSnapshot ? placed.deltaX : 0);
  if (topStage.dataset.detailsDock === 'below' && gameSidebar.style.marginTop !== '') {
    gameSidebar.style.removeProperty('margin-top');
  }
  renderPlayLimits();
  coopScheduleSoloPresence();
  coopNotifySoloBoardChange(null, true);
  if (deal && typeof refreshHoverPreview === 'function') refreshHoverPreview();
}

//-------BOARD PLAY (timer, face, reveal, flag, chord, win, loss)-------

function startTimer() {
  // Every transition into 'playing' passes through here, so this is the
  // one place the daily play limits learn a game is actually in progress.
  playSpanBegin();
  setPlayChromeQuiet(true);
  startTime = performance.now();
  let shownSeconds = -1;
  timerInterval = setInterval(() => {
    const seconds = Math.floor((performance.now() - startTime) / 1000);
    if (seconds === shownSeconds) return;
    shownSeconds = seconds;
    setLcd(timerDisplay, Math.min(TIMER_CAP_SECONDS, seconds));
    scheduleMetricsUpdate({ elapsed: true });
  }, 200);
  coopScheduleSoloPresence();
}

function elapsedMs() {
  return startTime === 0 ? 0 : performance.now() - startTime;
}

// Skipping the rewrite when the face is unchanged is load-bearing: the
// document mouseup handler re-asserts 'smile' during ready/playing, and
// rewriting mid-click destroyed the svg under the pointer, so the
// browser dropped the click and the dove never restarted a running game.
let currentFaceName = null;
function setFace(name) {
  if (name === currentFaceName) return;
  currentFaceName = name;
  faceButton.innerHTML = FACE_SVGS[name];
}

// The flag and mine styles live in board-icons.js, shared with the
// settings and problems pages.
function updateCell(i) {
  const cell = cells[i];
  const el = cellElements[i];
  if (cell.exploded) {
    BoardUI.paintCell(el, { kind: 'mine-hit' }, settings);
  } else if (cell.revealed) {
    BoardUI.paintCell(el, { kind: 'open', adjacent: cell.adjacent }, settings);
  } else if (cell.flagged) {
    BoardUI.paintCell(el, { kind: 'flag' }, settings);
  } else {
    BoardUI.paintCell(el, { kind: 'covered' }, settings);
  }
}

// Repaints every revealed cell when the number-display setting changes
// mid-board. Mines and wrong flags shown at game end are never
// `revealed`, so a repaint cannot clobber them.
function repaintRevealedCells() {
  for (let i = 0; i < cells.length; i++) {
    if (cells[i].revealed) updateCell(i);
  }
}

function revealCell(index) {
  if (trialBlocksPlay() || playLimitBlocksStart() || boardGeneratorBlocked) return;
  const cell = cells[index];
  if (cell.revealed || cell.flagged || cell.exploded) return;

  let firstReveal = false;
  if (!minesPlaced) {
    placeMinesForPlayMode(index);
    guardianAngelEnabledForGame = guardianAngelAppliesToMode() && settings.guardianAngel;
    gameState = 'playing';
    startTimer();
    firstReveal = true;
  } else if (gameState === 'ready') {
    gameState = 'playing';
    startTimer();
    guardianAngelEnabledForGame = guardianAngelAppliesToMode() && settings.guardianAngel;
    firstReveal = true;
  }

  if (firstReveal && revealedCount === 0) firstRevealIndex = index;
  const actionEvaluation = captureRevealAction(index, firstReveal);

  // Only a mined square needs the rules' proof on the click: a clear one
  // opens as it is. An Angelic square stays mined, and kills below, only
  // when the visible board proves it a mine.
  if (settings.playMode === 'angelic' && !firstReveal) {
    applyMineMap(Solver.angelicOpen(playerView(), cells.map((c) => c.mine), [index], gameRandom).mines);
  } else if (!firstReveal && cell.mine) {
    attemptGuardianAngel(index);
  }
  if (cell.mine) {
    lose([index], actionEvaluation);
    return;
  }

  if (!firstReveal && coachActive()) coachBeforeAction('reveal', index);
  const opened = (coachActive() || mineMarkingActive()) ? [] : undefined;
  floodReveal(index, opened);
  if (mineMarkingActive()) {
    const auto = runMineMarkingAutoChords(opened.filter((i) => cells[i].adjacent > 0), actionEvaluation);
    if (auto.lost) return;
  }
  recordActionEvaluation(actionEvaluation, 'continued');
  checkWin();
  if (gameState === 'playing') {
    coopNotifySoloBoardChange();
    if (coachActive()) {
      if (firstReveal) coachOnFirstReveal(index);
      else coachAfterReveal(opened);
    }
  }
}

function floodReveal(index, opened) {
  const stack = [index];
  while (stack.length > 0) {
    const i = stack.pop();
    const cell = cells[i];
    if (cell.revealed || cell.flagged) continue;
    cell.revealed = true;
    revealedCount++;
    if (opened !== undefined) opened.push(i);
    updateCell(i);
    if (cell.adjacent === 0) {
      for (const n of neighbors(i)) {
        if (!cells[n].revealed) stack.push(n);
      }
    }
  }
}

function beginFlagEpisode(index, evaluation) {
  const episode = {
    index,
    evaluation,
    usedByChord: false,
    mineWhenClosed: undefined,
    endedBy: undefined,
  };
  activeFlagEpisodes.set(index, episode);
  flagEpisodes.push(episode);
}

function finishFlagEpisode(index, reason) {
  const episode = activeFlagEpisodes.get(index);
  if (episode === undefined) return;
  activeFlagEpisodes.delete(index);
  episode.mineWhenClosed = cells[index].mine;
  episode.endedBy = reason;
}

function finishOpenFlagEpisodes(won) {
  for (const index of [...activeFlagEpisodes.keys()]) {
    finishFlagEpisode(index, 'game-ended');
  }
  if (!won) return;
  for (const episode of flagEpisodes) {
    if (episode.usedByChord || episode.mineWhenClosed !== true) continue;
    unusedCorrectFlags++;
    const evaluation = episode.evaluation;
    if (!evaluation.mistakes.includes('unused-correct-flag')) {
      evaluation.mistakes.push('unused-correct-flag');
      evaluation.evidence.unusedFlagEndedBy = episode.endedBy;
    }
  }
}

function markChordFlagUsage(index) {
  for (const neighbor of neighbors(index)) {
    if (!cells[neighbor].flagged) continue;
    const episode = activeFlagEpisodes.get(neighbor);
    if (episode !== undefined) episode.usedByChord = true;
  }
}

function cellsTouch(a, b) {
  const ax = a % config.width;
  const ay = Math.floor(a / config.width);
  const bx = b % config.width;
  const by = Math.floor(b / config.width);
  return a !== b && Math.abs(ax - bx) <= 1 && Math.abs(ay - by) <= 1;
}

// Post-hoc physical-misclick heuristic. It deliberately supplements rather
// than replaces the exact fatal status: a still-active flag on an actual safe
// cell, placed under one second before an adjacent fatal chord/reveal. Both
// times are input-event times: the fatal evaluation's own atMs is still its
// build time here, until traceDecision sets it.
function annotateLikelyMisclickDeath(evaluation) {
  if (!evaluation || evaluation.result === 'death') return;
  const target = evaluation.action === 'chord'
    ? evaluation.triggerCell : evaluation.selected[0];
  if (!Number.isInteger(target)) return;
  const fatalAtMs = latestBoardInput().atMs;
  let best;
  for (const episode of activeFlagEpisodes.values()) {
    const flag = episode.index;
    const gapMs = fatalAtMs - episode.evaluation.atMs;
    if (!cells[flag].flagged || cells[flag].mine || gapMs < 0
        || gapMs >= LIKELY_MISCLICK_MAX_MS || !cellsTouch(flag, target)) continue;
    if (best === undefined || gapMs < best.gapMs) best = { flag, gapMs };
  }
  if (best === undefined) return;
  evaluation.mistakes.push('likely-misclick-after-wrong-flag');
  evaluation.evidence.likelyMisclick = {
    reason: 'recent-adjacent-wrong-flag',
    flagCell: best.flag,
    targetCell: target,
    gapMs: best.gapMs,
  };
}

// Returns whether the click changed anything (false on a revealed or exploded cell).
function toggleFlag(index, evaluation) {
  if (trialBlocksPlay() || playLimitBlocksStart() || boardGeneratorBlocked) return false;
  const cell = cells[index];
  if (cell.revealed || cell.exploded) return false;
  if (gameState === 'ready' && minesPlaced) {
    gameState = 'playing';
    startTimer();
    guardianAngelEnabledForGame = guardianAngelAppliesToMode() && settings.guardianAngel;
  }
  if (cell.flagged) finishFlagEpisode(index, 'flag-removed');
  cell.flagged = !cell.flagged;
  if (cell.flagged) beginFlagEpisode(index, evaluation);
  flagsCount += cell.flagged ? 1 : -1;
  if (cell.flagged) flagsPlaced++;
  else flagsRemoved++;
  boardChangingClicks++;
  updateCell(index);
  setLcd(mineCounter, config.mines - flagsCount);
  coopNotifySoloBoardChange();
  return true;
}

// The cells a chord would open, or null when the click is a no-op.
function chordTargets(index) {
  const cell = cells[index];
  if (!cell.revealed || cell.adjacent === 0) return null;
  const around = neighbors(index);
  const markedCount = around.filter((n) => cells[n].flagged || cells[n].exploded).length;
  if (markedCount !== cell.adjacent) return null;

  const toReveal = around.filter((n) => !cells[n].revealed && !cells[n].flagged && !cells[n].exploded);
  return toReveal.length === 0 ? null : toReveal;
}

// Why a click on a revealed square did not chord (chordTargets gave null):
// the no-op reason stored with the click. Short of flags is the common case,
// a chord tried before the number's last flag.
function chordUnavailableReason(index) {
  const cell = cells[index];
  const flaggedCount = neighbors(index).filter((n) => cells[n].flagged || cells[n].exploded).length;
  if (flaggedCount < cell.adjacent) return 'chord-short-of-flags';
  if (flaggedCount > cell.adjacent) return 'chord-too-many-flags';
  return 'chord-nothing-to-open';
}

// Left-click chord on a satisfied number opens all unflagged neighbors.
// Returns whether the click changed anything (a chord on a zero cell, an
// unsatisfied number, or a number with nothing left to open is a no-op).
function chord(index) {
  if (trialBlocksPlay()) return false;
  const toReveal = chordTargets(index);
  if (toReveal === null) return false;
  // Even on an endgame drill's pre-opened numbers a chord cannot be the
  // first game-starting input: an accepted chord needs its flags placed
  // first, and the first flag already moved ready -> playing.
  const actionEvaluation = captureChordAction(index, toReveal);
  markChordFlagUsage(index);
  boardChangingClicks++;
  chordClicks++;

  if (settings.playMode === 'angelic') {
    // A chord that dies stops at the first square the visible board, with
    // the ones before it clear, proves a mine: it contradicted known facts.
    // Its layout holds that mine, so the board and the saved final board
    // show it.
    const opened = Solver.angelicOpen(playerView(), cells.map((c) => c.mine), toReveal, gameRandom);
    applyMineMap(opened.mines);
    if (opened.hit !== null) {
      lose([opened.hit], actionEvaluation);
      return true;
    }
  }

  const hitMines = toReveal.filter((n) => cells[n].mine);
  if (hitMines.length > 0) {
    actionEvaluation.mistakes.push('chord-wrong-flag-outcome');
    actionEvaluation.evidence.hitMines = hitMines;
    lose(hitMines, actionEvaluation);
    return true;
  }
  if (coachActive()) coachBeforeAction('chord', index, toReveal, chordGesture);
  for (const n of toReveal) floodReveal(n);
  recordActionEvaluation(actionEvaluation, 'continued');
  checkWin();
  if (gameState === 'playing') {
    coopNotifySoloBoardChange();
    if (coachActive()) coachOnChordComplete(index, toReveal);
  }
  return true;
}

// In Mine-marking mode, any revealed number whose flag count equals its value
// automatically opens its remaining unflagged neighbors, cascading through
// newly revealed numbers without adding manual clicks or Guardian Angel saves.
function runMineMarkingAutoChords(initialCandidates, actionEvaluation) {
  let candidates = initialCandidates;
  let totalOpened = 0;
  while (candidates.length > 0) {
    const seenTargets = new Set();
    const waveTargets = [];
    const triggers = [];
    for (const c of candidates) {
      const targets = chordTargets(c);
      if (targets === null) continue;
      triggers.push(c);
      for (const t of targets) {
        if (!seenTargets.has(t)) {
          seenTargets.add(t);
          waveTargets.push(t);
        }
      }
    }
    if (waveTargets.length === 0) break;
    for (const c of triggers) markChordFlagUsage(c);
    const hitMines = waveTargets.filter((n) => cells[n].mine);
    if (hitMines.length > 0) {
      actionEvaluation.mistakes.push('chord-wrong-flag-outcome');
      actionEvaluation.evidence.hitMines = hitMines;
      actionEvaluation.evidence.autoChordTriggers = triggers;
      lose(hitMines, actionEvaluation);
      return { lost: true, openedCount: totalOpened };
    }
    const newlyOpened = [];
    for (const t of waveTargets) floodReveal(t, newlyOpened);
    totalOpened += newlyOpened.length;
    candidates = newlyOpened.filter((i) => cells[i].adjacent > 0);
  }
  if (totalOpened > 0) {
    actionEvaluation.evidence.autoOpenedCount = totalOpened;
    coopNotifySoloBoardChange();
  }
  return { lost: false, openedCount: totalOpened };
}

function checkWin() {
  if (revealedCount !== cells.length - config.mines) return;
  gameState = 'won';
  // The won board keeps only the player's own flags: unflagged mines stay
  // covered and the mine counter keeps showing mines minus flags.
  finishOpenFlagEpisodes(true);
  finish();
  setFace('cool');
  coopNotifySoloBoardChange();
  reportResultAfterPaint('win');
}

function lose(hitIndices, evaluation) {
  annotateLikelyMisclickDeath(evaluation);
  recordActionEvaluation(evaluation, 'death');
  finishOpenFlagEpisodes(false);
  gameState = 'lost';
  finish();
  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i];
    const el = cellElements[i];
    if (cell.mine && !cell.flagged) {
      BoardUI.paintCell(el, { kind: 'mine' }, settings);
    } else if (!cell.mine && cell.flagged) {
      BoardUI.paintCell(el, { kind: 'wrong-flag' }, settings);
    }
  }
  for (const i of hitIndices) {
    BoardUI.paintCell(cellElements[i], { kind: 'mine-hit' }, settings);
  }
  setFace('dead');
  coopNotifySoloBoardChange(hitIndices);
  reportResultAfterPaint('loss');
}

function finish() {
  setPlayChromeQuiet(false);
  playSpanEnd('finished');
  coachStopTimers();
  coachClearBoardMarks();
  finalTimeMs = elapsedMs();
  clearInterval(timerInterval);
  timerInterval = null;
  // The interval ticks every 200 ms, so the counter can still show the
  // second before the game's own final time.
  setLcd(timerDisplay, Math.min(TIMER_CAP_SECONDS, Math.floor(finalTimeMs / 1000)));
  clearHover();
  clearPresses();
  coopScheduleSoloPresence(600);
}

//-------GUARDIAN ANGEL (sealed-pocket mercy)-------

// Qualification happens before the hidden layout is consulted. Every bare
// click into a certified sealed pocket is one Guardian Angel event whether that
// cell was already clear or needed a conditional redraw. Chords never enter
// this path: a wrong flag is the player's mistake. The click itself certifies
// only a mined entry, which must be redrawn there; the game's end counts
// every event from the saved boards (completeGameEvaluations).
let guardianAngelEnabledForGame = null; // frozen from the setting on first reveal

// Per-event Guardian Angel details of the finished game ({type, squareCount,
// mineCount, clearWays, totalWays}) for the end-of-game recap, set when its
// evaluation completes.
let guardianAngelDetails = [];

function guardianAngelAppliesToMode() {
  return settings.playMode === 'standard'
    || settings.playMode === 'pregen-10-3bv-desc'
    || settings.playMode === 'mine-marking'
    || Coach.isPlayMode(settings.playMode)
    || Trial.isPlayMode(settings.playMode);
}

function playerView() {
  return {
    width: config.width,
    height: config.height,
    mines: config.mines,
    revealed: cells.map((c) => c.revealed),
    adjacent: cells.map((c) => c.adjacent),
  };
}

// A mined entry the visible board certifies is redrawn clear.
function attemptGuardianAngel(index) {
  if (guardianAngelEnabledForGame !== true) return;
  const view = playerView();
  let redrawn;
  try {
    const certificate = GuardianAngel.certifyEntry(view, index);
    if (certificate === null) return;
    redrawn = GuardianAngel.redrawEntry(
      certificate, index, cells.map((c) => c.mine), gameRandom);
  } catch (err) {
    backupStatus.textContent = 'guardian angel solver failed: ' + err.message;
    throw err;
  }
  if (!Solver.layoutAgrees(view, redrawn)) {
    throw new Error('guardian angel redraw contradicts the visible board');
  }
  if (redrawn[index]) throw new Error('guardian angel entry remained mined');
  applyMineMap(redrawn);
}

// The only thing shown beside the board at game end is the count of
// Guardian Angel interventions (creator request 2026-08-23; wording updated
// 2026-11-23). Guess-odds risk chips are withheld for now; they may return
// once they can be shown with a proper explanation. The measurements
// themselves are still recorded.
function showGuardianAngelSurvivals(count = guardianAngelDetails.length) {
  const hadChip = guardianAngelLive.childElementCount > 0;
  guardianAngelLive.textContent = '';
  if (!(count > 0)) {
    if (hadChip) scheduleBoardLayout();
    return;
  }
  const word = document.createElement('div');
  word.className = 'guardian-angel-live-word';
  word.textContent = guardianAngelChipText(count);
  word.title = GUARDIAN_ANGEL_CHIP_TITLE;
  guardianAngelLive.appendChild(word);
  scheduleBoardLayout();
}

// The guess ledger only exists where the standard mine gamble is real.
// Angelic cannot kill an unproven click, so risk chips there would be
// fiction.
function guessLedgerAppliesTo(playMode) {
  return playMode === 'standard'
    || playMode === 'pregen-10-3bv-desc'
    || playMode === 'mine-marking'
    // Drills are dealt deducible, so any measured guess was unforced —
    // exactly the training signal the mode exists for.
    || playMode === 'endgame-drill'
    || Coach.isPlayMode(playMode)
    || Trial.isPlayMode(playMode);
}
