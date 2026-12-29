'use strict';
// Unit and integration tests for Mine-marking mode (`mine-marking`):
// mode registry, auto-click/auto-chord cascades on flag placement, reveal, and
// overflag removal, win/loss/Guardian Angel/evaluation/trace/DuringGame behavior.
//
// Usage: node tests/mine-marking-test.js

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const repo = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(repo, file), 'utf8');

function createElementStub(tagName = 'div') {
  const listeners = new Map();
  const classes = new Set();
  let classNameStr = '';
  const el = {
    tagName: tagName.toUpperCase(),
    dataset: {},
    style: { setProperty() {}, removeProperty() {} },
    children: [],
    textContent: '',
    innerHTML: '',
    hidden: false,
    disabled: false,
    value: '',
    title: '',
    max: '0',
    attributes: new Map(),
    classList: {
      add: (...names) => names.forEach((n) => classes.add(n)),
      remove: (...names) => names.forEach((n) => classes.delete(n)),
      toggle: (n, force) => {
        const on = force === undefined ? !classes.has(n) : !!force;
        if (on) classes.add(n);
        else classes.delete(n);
        return on;
      },
      contains: (n) => classes.has(n),
    },
    get className() {
      return classNameStr || [...classes].join(' ');
    },
    set className(v) {
      classNameStr = String(v);
      classes.clear();
      for (const part of classNameStr.split(/\s+/).filter(Boolean)) classes.add(part);
    },
    setAttribute(k, v) { el.attributes.set(k, String(v)); },
    removeAttribute(k) { el.attributes.delete(k); },
    getAttribute(k) { return el.attributes.get(k) ?? null; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(event) {
      for (const fn of listeners.get(event.type) || []) fn(event);
    },
    appendChild(child) {
      el.children.push(child);
      return child;
    },
    append(...nodes) {
      for (const n of nodes) el.children.push(n);
    },
    replaceChildren(...nodes) {
      el.children = [...nodes];
    },
    querySelectorAll(selector) {
      if (selector === 'polygon') {
        return [0, 1, 2, 3, 4, 5, 6].map(() => createElementStub('polygon'));
      }
      if (selector === 'svg') {
        return [0, 1, 2].map(() => createElementStub('svg'));
      }
      if (selector === 'a') return [];
      return [];
    },
    closest(selector) {
      return selector === '.cell' && classes.has('cell') ? el : null;
    },
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 100, height: 100 };
    },
    get childElementCount() {
      return el.children.length;
    },
    get childNodes() {
      return el.children;
    },
  };
  return el;
}

const byId = new Map();
const docListeners = new Map();
const winListeners = new Map();
const documentStub = {
  visibilityState: 'visible',
  hasFocus: () => true,
  documentElement: {
    classList: { contains: () => false },
    style: { setProperty() {} },
  },
  body: createElementStub('body'),
  getElementById(id) {
    if (!byId.has(id)) byId.set(id, createElementStub());
    return byId.get(id);
  },
  querySelector() {
    return createElementStub();
  },
  createElement(tag) {
    return createElementStub(tag);
  },
  createElementNS(_ns, tag) {
    return createElementStub(tag);
  },
  addEventListener(type, fn) {
    if (!docListeners.has(type)) docListeners.set(type, []);
    docListeners.get(type).push(fn);
  },
};

let nowMs = 1000;
const context = vm.createContext({
  console,
  structuredClone,
  crypto: globalThis.crypto,
  Math,
  Date: { now: () => nowMs },
  performance: { now: () => nowMs },
  document: documentStub,
  window: {
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    location: { protocol: 'http:', hostname: '127.0.0.1' },
  },
  navigator: { userAgent: 'node-test' },
  devicePixelRatio: 1,
  screen: { width: 1920, height: 1080 },
  requestAnimationFrame: () => 1,
  cancelAnimationFrame: () => {},
  setInterval: () => 1,
  clearInterval: () => {},
  setTimeout: () => 1,
  clearTimeout: () => {},
  updateUserdata: () => {},
  persistSettingsEntries: () => {},
  storeGame: () => {},
  rememberPreference: () => {},
  updateSettings: () => {},
  showScoresForCurrentMode: () => {},
  resultViewRevision: 0,
  renderedResult: null,
  finalMotion: null,
  duringGameSourceId: null,
  pathCanvas: null,
  replayFinishedCells: null,
  replayEnabled: false,
  replayStep: 0,
  replayTimeMs: 0,
  replayPreviewReturnTime: null,
  replayPointer: null,
  replayPressedCells: [],
  boardDealtClosed: false,
  coachBar: createElementStub(),
  applyBoardPosition: () => null,
  syncReplayBounds: () => {},
  beginMusicSampling: () => {},
  musicObservations: [],
  renderMotionStats: () => {},
  stopReplayPlayback: () => {},
  cancelReplayPrecompute: () => {},
  replaySolverCache: new Map(),
  lastPathState: null,
  hidePathTooltip: () => {},
  renderPathView: () => {},
  clearResultStats: () => {},
  renderPregenCharts: () => {},
  syncLabChrome: () => {},
  syncGameSidebar: () => {},
  renderPlayLimits: () => {},
  playLimitBlocksStart: () => false,
  flagPlacementBlocked: () => false,
  playDayStageNow: () => 'open',
  playSpanBegin: () => {},
  playSpanEnd: () => {},
  coopHandoffPending: false,
  coopScheduleSoloPresence: () => {},
  coopNotifySoloBoardChange: () => {},
  coopHandleSoloMouseMove: () => {},
  coopIsObserver: () => false,
  coopViewingBoard: () => false,
  coachActive: () => false,
  coachReset: () => {},
  coachStopTimers: () => {},
  coachClearBoardMarks: () => {},
  coachBeforeAction: () => {},
  coachOnFirstReveal: () => {},
  coachAfterReveal: () => {},
  coachOnChordComplete: () => {},
  coachOnFlagPlaced: () => {},
  coachOnFlagRemoved: () => {},
  coachOnNoOp: () => {},
  coachInterceptReveal: () => false,
  coachFlagBudgetBlocks: () => false,
  coachOnFlagBudgetRefused: () => {},
  beginTraceMetricsSeries: () => {},
  takeMetricsSample: () => {},
  scheduleMetricsUpdate: () => {},
  observedEnvironment: () => ({}),
  scheduleBoardLayout: () => {},
  syncBoardLayout: () => {},
  placeBoardPositionPanel: () => {},
  syncResultClearance: () => {},
  setFace: () => {},
  reportResult: () => {},
});

for (const file of [
  'rng.js',
  'guardian-angel.js',
  'coach.js',
  'board-shape.js',
  'zini.js',
  'board-metrics.js',
  'endgame.js',
  'solver.js',
  'generators.js',
  'pregen.js',
  'odds.js',
  'trial.js',
  'game-data.js',
  'during-game.js',
  'board-icons.js',
  'board-settings.js',
  'board-ui.js',
  'settings-core.js',
  'play-limits.js',
  'game/core.js',
  'game/play.js',
  'game/play-modes.js',
  'game/evaluation.js',
  'game/trace-metrics.js',
  'game/replay-model.js',
  'game/history.js',
  'game/input-trace.js',
  'game/controls.js',
]) {
  vm.runInContext(read(file), context, { filename: file });
}

// Load buildVerdictBlocks and its helper from game/results.js so we can verify
// that early Mine-marking wrong-flag deaths do not render as early coinflips.
const resultsSource = read('game/results.js');
const buildVerdictStart = resultsSource.indexOf('function buildVerdictBlocks(');
const buildVerdictEnd = resultsSource.indexOf('\n//-------RESULT PRESENTATION MODEL', buildVerdictStart);
assert.notEqual(buildVerdictStart, -1);
assert.notEqual(buildVerdictEnd, -1);
vm.runInContext(
  'function evaluationForReport(e) { return e; }\n'
  + 'function reportCategoryEnabled(cat) { return reportScopeAllows(settings.reportScope, cat); }\n'
  + 'function buildEvaluationPosition() { return null; }\n'
  + resultsSource.slice(buildVerdictStart, buildVerdictEnd),
  context,
  { filename: 'game/results.js#buildVerdictBlocks' },
);

let checks = 0;
function check(name, condition, detail = '') {
  checks++;
  if (!condition) throw new Error(detail ? `${name}: ${detail}` : name);
}

//-------1. REGISTRY, LABELS, AND MODE PREDICATES-------

const playModes = vm.runInContext('PLAY_MODES', context);
const mineMarkingSpec = playModes.find((m) => m.id === 'mine-marking');
check('mine-marking is registered in PLAY_MODES', Boolean(mineMarkingSpec));
check('mine-marking label is Mine-marking', mineMarkingSpec.label === 'Mine-marking');
check('PLAY_MODE_IDS contains mine-marking', vm.runInContext("PLAY_MODE_IDS.has('mine-marking')", context));
check('RECORD_PLAY_MODE_IDS contains mine-marking', vm.runInContext("RECORD_PLAY_MODE_IDS.has('mine-marking')", context));
check('playModeLabel returns Normal for standard', vm.runInContext("playModeLabel('standard')", context) === 'Normal');
check('playModeLabel returns Mine-marking', vm.runInContext("playModeLabel('mine-marking')", context) === 'Mine-marking');
check('generator applies to mine-marking', vm.runInContext("generatorAppliesToMode('mine-marking')", context) === true);
check('guess ledger applies to mine-marking', vm.runInContext("guessLedgerAppliesTo('mine-marking')", context) === true);

vm.runInContext('settingsSaved = settingsFrom({}); settings = settingsFrom({ difficulty: "beginner", playMode: "mine-marking", boardGenerator: "pink-noise", guardianAngel: true }); saveSettings();', context);
check('guardianAngelAppliesToMode returns true for mine-marking', vm.runInContext('guardianAngelAppliesToMode()', context) === true);
check('mineMarkingActive returns true when active', vm.runInContext('mineMarkingActive()', context) === true);
check('preset beginner with mine-marking uses chosen generator', vm.runInContext('activeGenerator().id', context) === 'pink-noise');
vm.runInContext('settings.difficulty = "custom"; saveSettings();', context);
check('custom size with mine-marking uses chosen generator', vm.runInContext('activeGenerator().id', context) === 'pink-noise');
vm.runInContext('settings.difficulty = "beginner"; settings.playMode = "trial"; saveSettings();', context);
check('trial mode still uses uniform generator', vm.runInContext('activeGenerator().id', context) === 'uniform');
vm.runInContext('settings.difficulty = "beginner"; settings.playMode = "board-lab"; saveSettings();', context);
check('board-lab on preset size uses chosen generator', vm.runInContext('activeGenerator().id', context) === 'pink-noise');
vm.runInContext('settings = settingsFrom({ difficulty: "custom", playMode: "mine-marking", guardianAngel: true });', context);
check('settingsFrom accepts mine-marking', vm.runInContext('settingsFrom({ playMode: "mine-marking" }).playMode', context) === 'mine-marking');

//-------GAMEPLAY HARNESS HELPERS-------

function setupCustomBoard(width, height, mineIndices, options = {}) {
  const playMode = options.playMode || 'mine-marking';
  const guardianAngel = options.guardianAngel ?? true;
  nowMs = 1000;
  vm.runInContext(
    `settings = settingsFrom(${JSON.stringify({
      difficulty: 'custom',
      customBoard: { width, height, mines: mineIndices.length },
      playMode,
      guardianAngel,
      reportScope: options.reportScope || 'fatal',
    })});
    config = { width: ${width}, height: ${height}, mines: ${mineIndices.length} };
    newGame();`,
    context,
  );
  const mineAt = new Array(width * height).fill(false);
  for (const idx of mineIndices) mineAt[idx] = true;
  context.__mineAt = mineAt;
  vm.runInContext('applyMineMap(__mineAt)', context);
  // Pre-seed minesPlaced = true as if ready to play on a known layout unless
  // caller wants to test firstReveal placement explicitly.
  if (options.placeBeforeInput === false) {
    vm.runInContext('minesPlaced = false', context);
  }
}

function mouseEvent(type, button, index, extra = {}) {
  nowMs += 20;
  const width = vm.runInContext('config.width', context);
  const target = vm.runInContext(`cellElements[${index}]`, context);
  return {
    type,
    button,
    buttons: extra.buttons ?? (button === 2 ? 2 : button === 0 && type === 'mousedown' ? 1 : 0),
    clientX: (index % width) * 20 + 10,
    clientY: Math.floor(index / width) * 20 + 10,
    timeStamp: nowMs,
    isTrusted: true,
    target,
    preventDefault() {},
  };
}

function leftClick(index) {
  const board = vm.runInContext('boardElement', context);
  board.dispatchEvent(mouseEvent('mousedown', 0, index, { buttons: 1 }));
  const up = mouseEvent('mouseup', 0, index, { buttons: 0 });
  board.dispatchEvent(up);
  for (const fn of docListeners.get('mouseup') || []) fn(up);
}

function rightFlag(index) {
  const board = vm.runInContext('boardElement', context);
  board.dispatchEvent(mouseEvent('mousedown', 2, index, { buttons: 2 }));
  for (const fn of docListeners.get('mouseup') || []) {
    fn(mouseEvent('mouseup', 2, index, { buttons: 0 }));
  }
}

function gameStateSnapshot() {
  return vm.runInContext(`({
    gameState,
    revealedCount,
    boardChangingClicks,
    chordClicks,
    flagsPlaced,
    flagsRemoved,
    unusedCorrectFlags,
    guardianAngelEnabledForGame,
    revealed: cells.map((c, i) => c.revealed ? i : -1).filter(i => i >= 0),
    flagged: cells.map((c, i) => c.flagged ? i : -1).filter(i => i >= 0),
    decisions: trace.events.filter(e => e.kind === 'decision').map(e => e.evaluation),
  })`, context);
}

function judgeCurrentGame() {
  return vm.runInContext(`(() => {
    const proofs = DuringGame.positionProofs();
    const res = completeGameEvaluations({
      events: trace.events,
      guardianAngelEnabled: guardianAngelEnabledForGame === true,
      guessLedger: guessLedgerAppliesTo(settings.playMode),
    }, proofs);
    applyCompletedEvaluations(trace.events, res.completed);
    return res;
  })()`, context);
}

//-------2. FLAGGING TRIGGERS IMMEDIATE AUTO-OPEN WITHOUT CHORD CLICKS-------
{
  // 4x1 board, mine at 3:
  // row: [0, 1, 2, 3*] -> adjacents [0, 0, 1, M]
  // Wait: put mines at [2, 3] on 4x2 so cell 0 is '0', cell 1 is '1', etc.
  // Simpler 4x1: mine at 2 => [0, 1, M, 1].
  // Wait: if cell 0 is revealed it floods 0 and 1!
  // Let's use 4x1 with mines at [0, 3]: [M, 1, 1, M] -> no auto-open until 0 or 3 flagged.
  // Better: 3x2, mine at (2,0)=2 and (0,1)=3 ->
  // (0,0)=1, (1,0)=2, (2,0)=M
  // (0,1)=M, (1,1)=2, (2,1)=1
  // Reveal (0,0)=1. Then flag (0,1)=M -> satisfies (0,0)=1 so (1,0)=2 auto-opens!
  setupCustomBoard(3, 2, [2, 3]);
  leftClick(0); // reveals (0,0)=1
  let snap = gameStateSnapshot();
  check('left-click opens (0,0)=1 only', snap.revealed.join(',') === '0');
  rightFlag(3); // flags mine at (0,1); (0,0)=1 now has 1 flag -> auto-opens (1,0)=2 and (1,1)=2!
  snap = gameStateSnapshot();
  check('flagging mine auto-opens implied-safe (1,0) and (1,1)',
    snap.revealed.includes(1) && snap.revealed.includes(4));
  check('auto-open does not add extra boardChangingClicks or chordClicks',
    snap.boardChangingClicks === 2 && snap.chordClicks === 0);
  check('flagging auto-open records autoOpenedCount',
    snap.decisions[1].action === 'flag-place' && snap.decisions[1].evidence.autoOpenedCount === 2);
  // Now finish by flagging mine at 2 -> (1,0)=2 has 2 flags (2 and 3) -> auto-opens (2,1)=5 -> WIN!
  rightFlag(2);
  snap = gameStateSnapshot();
  check('winning via flag placement sets gameState to won', snap.gameState === 'won');
  check('winning flag marks contributing flags used so unusedCorrectFlags is 0',
    snap.unusedCorrectFlags === 0);
  check('winning flag-place decision was captured in trace before checkWin stopped tracing',
    snap.decisions.length === 3
      && snap.decisions[2].action === 'flag-place'
      && snap.decisions[2].result === 'continued');
}

//-------3. MULTI-WAVE CASCADE & DIRECT REVEAL CASCADE-------
{
  // 5x1 board, mines at [1, 3]:
  // layout: [1, M, 2, M, 1]
  // Reveal 0 ('1'), reveal 4 ('1'), flag 1 (M) -> opens 2 ('2')!
  // Wait: for multi-wave cascade:
  // Flag 3 (M) BEFORE 2 is opened (say after 4='1' is revealed -> wait: flagging 3 satisfies 4='1' which has no other covered neighbor, wait 4 only touches 3!
  // Use 5x2 so flag 3 can be placed without opening 2, or place flag 1 and 3 on 4x2:
  // Mines at [1, 3] on 4x1 -> layout: [1, M, 2, M] -> 2 touches 1 and 3.
  // First click 0 ('1') -> reveals 0.
  // Pre-flag 3 (no revealed number touches 3 yet!).
  // Now flag 1: satisfies 0 ('1') -> Wave 1 opens 2 ('2') -> 2 already has flags 1 and 3!
  // Wait: 2 has no other covered neighbors on 4x1. Make it 4x2 with mines at [1, 3]:
  // Row 0: [1, M, 2, M]
  // Row 1: [1, 2, 2, 1] -> wait: (2,0)=2 touches (1,0)M, (3,0)M, (1,1)2, (2,1)2, (3,1)1!
  // So Wave 1 opens (1,1) and (0,1)? Wait: (0,0)=1 touches (1,0)M, (0,1)=1, (1,1)=2.
  // Step 1: leftClick(0) -> opens 0 ('1').
  // Step 2: rightFlag(3) -> touches no revealed number yet!
  // Step 3: rightFlag(1) -> satisfies 0 ('1'), Wave 1 opens (0,1)=4, (1,1)=5, (2,0)=2!
  //         Wait: (2,0)=2 is newly revealed AND already has 2 flags (1 and 3)!
  //         So Wave 2 automatically opens (2,1)=6 and (3,1)=7 -> WIN!
  setupCustomBoard(4, 2, [1, 3]);
  leftClick(0);
  rightFlag(3); // Mine at (3,0), touches no open cell yet
  rightFlag(1); // Mine at (1,0) -> Wave 1 opens (4,5,2) -> Wave 2 via cell 2 opens (6,7) -> WIN!
  const snap = gameStateSnapshot();
  check('multi-wave cascade opens all remaining safe squares and wins',
    snap.gameState === 'won' && snap.revealedCount === 6);
  check('both flags in cascade marked used (unusedCorrectFlags === 0)',
    snap.unusedCorrectFlags === 0);
  check('cascade records total autoOpenedCount === 5 on the triggering flag',
    snap.decisions[2].evidence.autoOpenedCount === 5);

  // Direct left-click reveal onto a square already satisfied by a pre-placed flag:
  // Same 4x2 board, mines at [1, 3].
  // Step 1: leftClick(0) -> opens 0.
  // Step 2: rightFlag(3) -> flags mine 3.
  // Step 3: rightFlag(1) -> wait, that cascades automatically; instead DON'T flag 1!
  // Test direct reveal onto cell 2 ('2') while 1 and 3 are ALREADY flagged:
  // If we use 4x2 mines [1, 3], step 1: leftClick(7) -> opens 7 ('1' touching 3).
  //Wait: 7 only touches 3, so flagging 3 opens 6 ('2') and 2 ('2')!
  // To have 1 and 3 flagged BEFORE 2 opens without opening 2 early:
  // Use 5x1? On 5x1 mines [1, 3]: [1, M, 2, M, 1].
  // No open cell touches 1 or 3 until 0 or 4 opens -> so:
  // Wait: can't flag before game starts? Actually you CAN flag before first reveal, or use a 5x2 board where (0,0)='0' is far from mines [2, 4]!
  // Let's use 5x2, mines at [2, 4]:
  // Row 0: [0, 1, M, 2, M]
  // Row 1: [0, 1, 1, 2, 1]
  // Wait: if we click (0,0), zero-flood opens 0,1,5,6! Then 1='1' touches 2(M), and 6='1' touches 2(M).
  // Instead: 5x2, mines at [1, 3]:
  // Row 0: [1, M, 2, M, 1]
  // Row 1: [1, 2, 2, 2, 1]
  // Step 1: leftClick(9) -> (4,1)=1 (touches 3). Don't flag 3 yet!
  // Wait: leftClick(5) -> (0,1)=1. Now flag 1? No, that opens 0,6.
  // Simpler: leftClick(5) -> opens (0,1)=1. Flag 3 (not adjacent to 5). Flag 1 -> opens 0,6.
  // Better: 3x3 with mine at (2,0)=2, (2,2)=8 ->
  // (0,0)=0, (1,0)=1, (2,0)=M
  // (0,1)=0, (1,1)=2, (2,1)=2
  // (0,2)=0, (1,2)=1, (2,2)=M
  // Wait: if we start on (0,0)='0', 0-flood opens 0,1,3,4,6,7.
  // Instead put mines at [2, 8] and start on (2,1)='2'? No, put mines at [0, 2] on 4x2:
  // Row 0: [M, 2, M, 1]
  // Row 1: [1, 2, 1, 1]
  // Step 1: leftClick(7) -> (3,1)=1 (touches only mine 2? Yes, (2,0)M is neighbor of (3,1)!Wait: wait until we don't flag 2 yet).
  // Instead: rightFlag(0), rightFlag(2) BEFORE clicking 7! No, after clicking 7 (so mines are placed and game is playing):
  // Put a safe anchor cell at (3,1) on 5x2 with mines at [0, 2]:
  // Row 0: [M, 2, M, 1, 0] -> wait (4,1) is 0.
  // Row 0: [M, 2, M, 2, M] (mines 0, 2, 4) -> wait if leftClick(8) -> (3,1)='2', then rightFlag(0) (touches nothing revealed), rightFlag(2) (touches 8), wait 8 needs 2 and 4!
  // So: mines at [0, 2, 9] on 5x2:
  // Row 0: [M, 2, M, 1, 1]
  // Row 1: [1, 2, 1, 2, M]
  // Step 1: leftClick(4) -> opens (4,0)=1 (touches only mine 9? Yes!).
  // Step 2: rightFlag(0) and rightFlag(2) (neither touches cell 4!).
  // Step 3: leftClick(1) -> opens (1,0)='2', which ALREADY has flags 0 and 2 beside it ->
  //   auto-chord opens (0,1)=5, (1,1)=6, (2,1)=7!
  setupCustomBoard(5, 2, [0, 2, 9]);
  leftClick(4); // safe, adjacent=1 (mine 9)
  rightFlag(0); // mine 0 (not adjacent to 4)
  rightFlag(2); // mine 2 (not adjacent to 4)
  leftClick(1); // reveals (1,0)=2, which already has 2 flags (0 and 2) -> cascades 5, 6, 7!
  const snap2 = gameStateSnapshot();
  check('left-click reveal onto number already satisfied by pre-placed flags cascades immediately',
    snap2.gameState === 'won'
      && snap2.revealed.includes(1)
      && snap2.revealed.includes(5)
      && snap2.revealed.includes(6)
      && snap2.revealed.includes(7)
      && snap2.revealed.includes(3)
      && snap2.revealed.includes(8));
  check('reveal auto-cascade marks contributing flags used and records autoOpenedCount',
    snap2.decisions[3].action === 'reveal'
      && snap2.decisions[3].evidence.autoOpenedCount === 5
      && snap2.unusedCorrectFlags === 0);
}

//-------4. WRONG FLAG ON PROVEN-SAFE SQUARE -> IMMEDIATE LOSS ('flag-wrong', MISCLICK=1, NOT COMPACT EARLY)-------
{
  // 5x5 board (20 safe squares, so 1 revealed cell is 5% < 10% early game!)
  // Mines at [1, 24] (2 mines -> 23 safe squares).
  // (0,0)=1, (1,0)=M, (0,1)=1, (1,1)=1, (2,0)=1, (2,1)=1
  // Reveal (0,1)=5 (adjacent=1, touching covered: (0,0)=0, (1,0)=1*, (1,1)=6, (0,2)=10, (1,2)=11)
  // Wait: to make (1,1)=6 PROVEN SAFE, put mine at (1,0)=1 and make (0,0)=0 revealed? No:
  // Corner (0,0)='1' with (1,0)='M' and (0,1)='0'? Impossible.
  // Use (0,0)='0' wait: 5x5, mine at (2,0)=2 and (4,4)=24.
  // (0,0)=0 -> floods 0,1,5,6,10,11,15,16,20,21!
  // Wait: if we reveal (1,0)=1 and (1,1)=1 and (2,1)=1, wait: (0,0)=1? No, on 5x5 with mines at (2,0)=2 and (2,1)=7:
  // If we reveal (1,0)=2 (neighbors: 0,2,5,6,7) -> if 0,5,6 are revealed, only 2 and 7 are covered -> proven mines!
  // Let's make a tiny clear 1-mine proven-safe setup at < 10% progress:
  // 5x5, mines at [1, 23, 24] (3 mines -> 22 safe squares; 2 revealed = 9.09% < 10%).
  // Wait: (0,0)='1' (mine at 1). Reveal (0,0)='1' (1/22 = 4.5%), and suppose (0,1)='1' -> wait if (0,1)='1' is revealed,
  // (1,0)=1* is in both, and wait: if (1,1)='1' is covered, wait: (0,0) only touches 1, 5, 6.
  // To have a PROVEN SAFE square right beside a satisfied '1' at <10% progress:
  // Put mine at (0,0)=0, and mines at [23, 24] on 5x5 (22 safe squares):
  // (1,0)=1 (neighbors: 0*, 2, 5, 6, 7). Still needs 5,6 revealed.
  // How about: reveal (0,0)=0? No, 10x10 with mines at [1, 98, 99] -> 0-flood? No, flood opens too much!
  // Easy! Put mines at [0, 1, 2, 10, 12, 20, 21, 22] boxing in (1,1)? No, just:
  // 5x5, mines at [1, 5, 24]:
  // Wait: (0,0)=2! Neighbors of (0,0) are 1*, 5*, 6 -> wait (0,0) has 3 neighbors, so if mine at 1 and 5, (0,0)='2', and 6 is PROVEN SAFE if 1,5 flagged? No, (0,0)='2' has 3 covered neighbors -> not proven.
  // What proves a square safe with only 1-2 open cells (<10% on 6x6 = 36 cells, 3 mines -> 33 safe)?
  // Two adjacent numbers: (1,0)='1' and (0,0)='1' on 6x6 with mine at (2,1)=8?
  // (0,0)='1' -> neighbors (1,0), (0,1), (1,1). If (1,0)='1' is ALSO open:
  // (0,0) covers {1,6,7}, (1,0) covers {0,6,7,2,8}. No, (0,0) has {(0,1)=6, (1,1)=7} (since (1,0) is open!),
  // and (1,0) has {6, 7, 2, 8} -> 1-1 overlap proves 2 and 8 SAFE!
  // Check: 6x6, mines at [7, 34, 35] -> 33 safe squares; 2 revealed = 2/33 = 6.06% < 10%!
  // Wait: at (0,0)=1 (neighbors: 1, 6, 7) and (1,0)=1 (neighbors: 0, 2, 6, 7, 8).
  // Mines at [7, 34, 35]:
  // (0,0) adjacent = 1 (from 7).
  // (1,0) adjacent = 1 (from 7).
  // Left-click (0,0) -> reveals 0 ('1').
  // Left-click (1,0) -> reveals 1 ('1').
  // Now 2 and 8 are PROVEN SAFE (1-1 overlap between 0 and 1)!
  // Flag 2 (a proven-safe square adjacent to (1,0)='1')!
  // Wait: (1,0)='1' now has 1 flag (at 2), so Mine-marking auto-chords (1,0)='1', opening (1,1)=7* -> BOOM!
  setupCustomBoard(6, 6, [7, 34, 35], { guardianAngel: true, reportScope: 'fatal' });
  leftClick(0); // '1'
  leftClick(1); // '1' (progress = 2/33 < 0.10)
  rightFlag(2); // flags proven-safe cell 2; satisfies cell 1 ('1') -> auto-opens mine at 7!
  const snap = gameStateSnapshot();
  check('wrong flag on proven-safe square loses immediately via auto-chord', snap.gameState === 'lost');
  check('only one death decision recorded in trace',
    snap.decisions.filter((d) => d.result === 'death').length === 1);
  const fatal = snap.decisions.at(-1);
  check('fatal decision records chord-wrong-flag-outcome and hitMines',
    fatal.action === 'flag-place'
      && fatal.mistakes.includes('chord-wrong-flag-outcome')
      && fatal.evidence.hitMines.join(',') === '7');
  const judged = judgeCurrentGame();
  check('completeGameEvaluations classifies wrong flag on proven-safe square as misclick',
    judged.misclicks === 1 && fatal.mistakes.includes('flagged-proven-safe'));
  const lossType = vm.runInContext('lossTypeOf(trace.events.findLast(e => e.kind === "decision").evaluation)', context);
  check('lossTypeOf classifies auto-chord death as flag-wrong even below 10% progress',
    lossType === 'flag-wrong');
  const verdicts = vm.runInContext('buildVerdictBlocks({ outcome: "loss", actionEvaluations: [trace.events.findLast(e => e.kind === "decision").evaluation] })', context);
  const verdictText = JSON.stringify(verdicts);
  check('early wrong-flag death does not show early-game coinflip copy',
    !verdictText.includes('forced coinflip') && verdictText.includes('wrong flag'));
}

//-------5. WRONG FLAG ON UNCERTAIN 50/50 WITH GUARDIAN ANGEL ON -> STILL LOSES ('flag-wrong', MISCLICK=0)-------
{
  // 4x1 board, mine at [1]: [1, M, 1, 0]
  // Reveal 0 ('1'): covered neighbors are {1, 4?} Wait on 4x1: 0 has only 1 neighbor (cell 1)!
  // Use 3x2, mine at [1]:
  // Row 0: [1, M, 1]
  // Row 1: [1, 1, 1]
  // Reveal (0,0)=0 -> '1', covered neighbors {1, 3, 4} -> 1/3 each.
  // Wait: for a clean 50/50 with Guardian Angel:
  // 3x2, mines at [1, 5]? No, 2x2 board? Wait: custom board min width is 8, or applyMineMap works on any size; let's use 4x2:
  // Mines at [0, 3]: wait:
  // 4x2, mine at [1]:
  // Row 0: [1, M, 1, 0]
  // Row 1: [1, 1, 1, 0]
  // If we reveal 0 ('1'), 4 ('1'), 5 ('1'), 2 ('1') -> wait then 1 is proven!
  // To make an uncertain 50/50:
  // 3x1 with 1 mine: [1, M, .] -> reveal 0 ('1'): cells {1, 2} have 1 mine? No, 1 touches {0, 2}.
  // 3x2, 1 mine at [4]:
  // Row 0: [1, 1, 1]
  // Row 1: [1, M, 1] -> if 0 ('1') is revealed, covered neighbors are {1, 3, 4}.
  // If we reveal 0, 1, 2 -> then remaining covered for 0 is {3, 4} (two squares, 1 mine = 50/50)!
  // Let's check: 3x2, mines at [4] (total 1 mine):
  // (0,0)=1, (1,0)=1, (2,0)=1, (0,1)=1, (1,1)=M, (2,1)=1
  // Reveal 0 ('1'), 1 ('1'), 2 ('1')? Wait: 2 ('1') touches {1, 4, 5}, wait if 1 is open, 2 touches {4, 5}, and 0 touches {3, 4} -> 3&5=0, 4=1! Wait that solves it!
  // Standard 50/50 box: 3x2 with mine at [4], reveal 0 ('1') and 3 ('1')? No:
  // Reveal 0 ('1') and 2 ('1')? No:
  // Reveal 0 ('1'), 1 ('1'), 3 ('1')? Wait:
  // On 4x2, 1 mine at [3]:
  // Row 0: [0, 0, 1, M]
  // Row 1: [0, 0, 1, 1]
  // If 0 is revealed -> floods 0,1,4,5,2('1'),6('1')! Remaining covered are ONLY {3, 7} -> Wait: 2='1' touches {3,7}, 6='1' touches {3,7} -> TRUE 50/50!
  // Let's verify: mines = [3] on 4x2:
  // 0:0, 1:0, 2:1, 3:M
  // 4:0, 5:0, 6:1, 7:1
  // Left-click 0 -> floods 0, 1, 4, 5, 2, 6! Covered cells are ONLY {3, 7} with 1 mine!
  // Cell 7 is SAFE, cell 3 is MINE, and {3, 7} is a true 50/50 certified by Guardian Angel!
  setupCustomBoard(4, 2, [3], { guardianAngel: true });
  leftClick(0); // opens 0,1,2,4,5,6 -> leaving true 50/50 at {3, 7}
  // Subtest A: flagging the wrong cell 7 (uncertain 50/50) triggers auto-chord on 2 ('1') and 6 ('1') -> opens 3 (mine) -> LOSS!
  rightFlag(7);
  const snap = gameStateSnapshot();
  check('wrong flag on uncertain 50/50 auto-opens mine and loses even with Guardian Angel on',
    snap.gameState === 'lost');
  const judged = judgeCurrentGame();
  check('uncertain wrong-flag auto-chord death has 0 misclicks', judged.misclicks === 0);
  const lossType = vm.runInContext('lossTypeOf(trace.events.findLast(e => e.kind === "decision").evaluation)', context);
  check('uncertain wrong-flag auto-chord death classifies as flag-wrong', lossType === 'flag-wrong');

  // Subtest B: same 50/50 board, but plain LEFT-CLICK on mined cell 3 -> Guardian Angel protects it and wins!
  setupCustomBoard(4, 2, [3], { guardianAngel: true });
  leftClick(0);
  leftClick(3); // plain click on mined half of 50/50 -> Guardian Angel redraws mine to 7 and opens 3!
  const snapGA = gameStateSnapshot();
  check('plain left-click into 50/50 in mine-marking receives Guardian Angel protection',
    snapGA.gameState === 'won' && snapGA.revealed.includes(3));
  const judgedGA = judgeCurrentGame();
  check('Guardian Angel details record the plain-click intervention',
    judgedGA.guardianAngelDetails.length === 1);
}

//-------6. PRE-PLACED WRONG FLAG + REVEAL -> AUTO-CHORD HITS MINE -> 'flag-wrong'-------
{
  // 4x2, mines at [3]:
  // Row 0: [0, 0, 1, M]
  // Row 1: [0, 0, 1, 1]
  // First click 4 (wait: 4 is 0, wait if 4 floods, it reveals 2 and 6 immediately).
  // Use 4x2 with mines at [1, 3] (Wait: 0,1,2,3):
  // Row 0: [1, M, 2, M]
  // Row 1: [1, 2, 2, 1]
  // Step 1: leftClick(0) -> '1'
  // Step 2: rightFlag(2) -> wait 2 is NOT adjacent to 0; wait (2,0) is mine? Make mines [1, 2]:
  // Row 0: [1, M, M, 1]
  // Row 1: [1, 2, 2, 1]
  // Step 1: leftClick(0) -> '1' (touches 1,4,5)
  // Step 2: rightFlag(7) -> wrong flag on (3,1)=7 (safe, not touching cell 0!)
  // Step 3: leftClick(3) -> reveals (3,0)=1, which touches flagged 7 -> auto-chord opens 2 (M) and 6 -> LOSS!
  setupCustomBoard(4, 2, [1, 2], { guardianAngel: true });
  leftClick(0);
  rightFlag(7); // wrong flag on safe cell 7 (not touching revealed 0)
  leftClick(3); // opens '1' adjacent to wrong flag 7 -> auto-chords into mine 2!
  const snap = gameStateSnapshot();
  check('revealing a number adjacent to pre-placed wrong flag auto-opens mine and loses',
    snap.gameState === 'lost');
  const judged = judgeCurrentGame();
  const fatal = snap.decisions.at(-1);
  check('reveal-triggered auto-chord death records chord-wrong-flag-outcome',
    fatal.action === 'reveal' && fatal.mistakes.includes('chord-wrong-flag-outcome'));
  check('completeGameEvaluations does not throw on reveal-triggered auto-chord death',
    judged.completed.length === 3);
  const lossType = vm.runInContext('lossTypeOf(trace.events.findLast(e => e.kind === "decision").evaluation)', context);
  check('reveal-triggered auto-chord death classifies as flag-wrong', lossType === 'flag-wrong');
  // The fatal reveal opened square 3 before its automatic chord hit the
  // mine: the move analysis counts that square for it, as the final board
  // shows it open.
  const fatalModel = vm.runInContext(`(() => {
    const model = DuringGame.model({ width: config.width, height: config.height,
      mines: cells.map((c) => c.mine), revealedAtEnd: cells.map((c) => c.revealed),
      guardianAngelEnabled: true, timeMs: finalTimeMs, outcome: 'loss',
      t: [0], x: [0], y: [0], merged: { sample: [], x: [], y: [] },
      events: trace.events, initialPageState: trace.initialPageState, proofs: DuringGame.positionProofs() });
    return { opened: model.actions.map((a) => a.opened), kinds: model.actions.map((a) => a.kind) };
  })()`, context);
  check('the fatal reveal is credited with the square it opened before the automatic chord lost',
    fatalModel.kinds.at(-1) === 'reveal' && fatalModel.opened.at(-1) === 1);
}

//-------7. OVERFLAGGING UNFLAG TRIGGERS AUTO-CHORD-------
{
  // 4x2, mines at [0, 2]:
  // Row 0: [M, 2, M, 1]
  // Row 1: [1, 2, 1, 1]
  // Step 1: leftClick(4) -> opens (0,1)=1 (touches 0*, 1, 5)
  // Step 2: rightFlag(2) -> mine (touches nothing open)
  // Step 3: rightFlag(6) -> wrong flag (touches nothing open)
  // Step 4: rightFlag(7) -> wrong flag (touches nothing open)
  // Now 3 ('1') is untouched; leftClick(3) -> opens 3 ('1') which has 2 flags (2 and 6) ->
  // overflagged (>1), so chordTargets(3) is null -> no auto-open yet!
  // Subtest A: unflag the wrong flag 6 -> cell 3 ('1') now has 1 flag (mine 2) -> auto-opens 6 and wins/continues safely!
  setupCustomBoard(4, 2, [0, 2]);
  leftClick(4);
  rightFlag(2);
  rightFlag(6);
  leftClick(3); // '1', touches 2 flags (2 and 6) -> overflagged, stays playing
  let snap = gameStateSnapshot();
  check('overflagged revealed number does not auto-open',
    snap.gameState === 'playing' && !snap.revealed.includes(7));
  rightFlag(6); // unflag wrong flag 6 -> now cell 3 has exactly 1 flag (mine 2) -> opens 6 and 7!
  snap = gameStateSnapshot();
  check('unflagging wrong flag down to number count auto-opens remaining safe neighbors',
    snap.gameState === 'won' && snap.revealed.includes(6) && snap.revealed.includes(7));

  // Subtest B: same overflagged state, unflag the TRUE mine 2 instead -> cell 3 has 1 flag (wrong 6) -> opens mine 2 -> LOSES as flag-wrong!
  setupCustomBoard(4, 2, [0, 2]);
  leftClick(4);
  rightFlag(2);
  rightFlag(6);
  leftClick(3); // overflagged
  rightFlag(2); // unflag mine 2 -> cell 3 now has 1 flag (wrong 6) -> opens mine 2 -> LOSS!
  snap = gameStateSnapshot();
  check('unflagging true mine from overflagged number auto-opens mine and loses',
    snap.gameState === 'lost');
  const judged = judgeCurrentGame();
  const lossType = vm.runInContext('lossTypeOf(trace.events.findLast(e => e.kind === "decision").evaluation)', context);
  check('unflag-triggered auto-chord death classifies as flag-wrong',
    lossType === 'flag-wrong' && judged.misclicks >= 0);
}

//-------8. STANDARD MODE SANITY CHECK (NO AUTO-OPEN ON FLAG)-------
{
  setupCustomBoard(3, 2, [2, 3], { playMode: 'standard' });
  leftClick(0); // '1'
  rightFlag(3); // flags mine 3
  const snap = gameStateSnapshot();
  check('standard mode does not auto-open neighbors when flagging a mine',
    snap.revealed.join(',') === '0' && snap.decisions[1].evidence.autoOpenedCount === undefined);
}

//-------9. DURING-GAME PLANNED PAIRS REST CHECK FOR AUTO-OPENING FLAGS-------
{
  // A flag-place with autoOpenedCount > 0 revealed new squares, so resting >= 100ms
  // before the next adjacent click must exclude the pair from fastclickGapMs
  // (just like reveal or chord), whereas a flag without auto-opening allows rest.
  const width = 4, height = 1;
  const mineAt = [0, 1, 0, 0]; // 0='1', 1=M, 2='1', 3='0'
  // pos0: cell 0 ('1') is open, so cell 1 is proven mined and (via mine total 1) cells 2 and 3 are proven safe.
  const pos0 = { width, height, mines: 1, cells: '1...' };
  const pos1 = { width, height, mines: 1, cells: '1F.0' };
  const makeEvents = (restMs, autoOpenedCount) => [
    { t: 100, kind: 'layout', left: 0, top: 0, width: 80, height: 20, boardWidth: 4, boardHeight: 1 },
    { t: 500, kind: 'rdown', atMs: 500, index: 1, x: 30, y: 10 },
    {
      t: 500, kind: 'decision', x: 30, y: 10,
      evaluation: {
        version: 'action-evaluation-v1', action: 'flag-place', actionNumber: 1, atMs: 500,
        selected: [1], result: 'continued', mistakes: [],
        evidence: { playMode: 'mine-marking', ...(autoOpenedCount ? { autoOpenedCount } : {}) },
        position: pos0,
      },
    },
    { t: 500 + restMs, kind: 'ldown', atMs: 500 + restMs, index: 2, x: 50, y: 10 },
    { t: 510 + restMs, kind: 'lup', atMs: 510 + restMs, index: 2, x: 50, y: 10 },
    {
      t: 510 + restMs, kind: 'decision', x: 50, y: 10,
      evaluation: {
        version: 'action-evaluation-v1', action: 'reveal', actionNumber: 2, atMs: 510 + restMs,
        selected: [2], result: 'continued', mistakes: [],
        evidence: { playMode: 'mine-marking' },
        position: pos1,
      },
    },
  ];
  const makeModel = (restMs, autoOpenedCount) => vm.runInContext(`(() => {
    const events = ${JSON.stringify(makeEvents(restMs, autoOpenedCount))};
    return DuringGame.fastclickGap(DuringGame.model({
      width: 4, height: 1, mines: ${JSON.stringify(mineAt)}, revealedAtEnd: ${JSON.stringify(mineAt.map((mine) => !mine))},
      guardianAngelEnabled: false, timeMs: ${520 + restMs}, outcome: 'win',
      t: [490, 500, ${500 + restMs}, ${510 + restMs}],
      x: [30, 30, 50, 50], y: [10, 10, 10, 10],
      merged: { sample: [], x: [], y: [] },
      events,
      proofs: DuringGame.positionProofs(),
    }));
  })()`, context);

  const fastAuto = makeModel(50, 1);
  const restedAuto = makeModel(150, 1);
  const restedPlainFlag = makeModel(150, 0);
  check('fast flag-auto-open -> reveal within rest threshold counts as planned pair',
    fastAuto.fastclickGapMs === 50);
  check('flag-place with autoOpenedCount > 0 disqualifies planned pair after >=100ms rest',
    restedAuto.fastclickGapMs === undefined);
  check('flag-place without autoOpenedCount still counts as planned pair after >=100ms rest',
    restedPlainFlag.fastclickGapMs === 150);
}

console.log(`mine-marking: all ${checks} checks passed`);
