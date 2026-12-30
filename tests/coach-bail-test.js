'use strict';
// Coach Early bail measurement (game/coach.js): a jump to an easy move
// elsewhere counts as a fast bail only before the cue delay the game was
// measured with has passed, whatever cancelled the cue's timer meanwhile (a
// Scan shield save does), and choosing another delay starts the measurement
// over in a new game instead of relabeling the counts made under the old one.
// The board analysis and the shield are stand-ins; the timers are the test's.
const assert = require('node:assert/strict');
const vm = require('node:vm');
const path = require('node:path');
const { source } = require('./game-source.js');
const Coach = require(path.join(__dirname, '..', 'coach.js'));

function functionSource(name) {
  const start = source.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`game source has no function ${name}`);
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`function ${name} does not close`);
}

const WIDTH = 10;
// A local square the last move opened (0) and an easy move far from it (9).
const REMOTE = 9;
const STATE_B = { regime: 'state-b', countingSafe: [REMOTE], readyChords: [], remoteClusterCells: [REMOTE],
  countingMines: [], overlapFacts: new Map(), countingFacts: new Map(), localHintCells: [] };

function coachGame(delayMs) {
  const timers = new Map();
  let nextTimer = 1;
  const listeners = new Map();
  const control = (id) => ({ id, value: '', replaceChildren: () => {},
    addEventListener: (type, fn) => listeners.set(id + ':' + type, fn) });
  const markedCalls = [];
  const playedSounds = [];
  const context = vm.createContext({
    now: 0,
    newGames: 0,
    markedCalls,
    playedSounds,
    settings: { playMode: 'coach-full', coachBailDelayMs: delayMs, coachFlagBudget: null, coachShieldPenaltyS: 20, coachSounds: 'all' },
    Coach: { ...Coach, analyzeBoardState: () => STATE_B,
      checkOpeningTrap: () => ({ block: false }),
      findSkippedHighNumbers: () => [],
      checkScanShield: () => ({ block: true, clickedWasMine: false, safeCells: [REMOTE], tier: 'counting', reason: 'missed-safe' }) },
    setTimeout: (fn, ms) => { timers.set(nextTimer, { fn, at: context.now + ms }); return nextTimer++; },
    clearTimeout: (id) => { timers.delete(id); },
    document: { createElement: () => ({}) },
    coachFlagBudgetSelect: control('budget'),
    coachBailDelaySelect: control('delay'),
    coachShieldPenaltySelect: control('penalty'),
    coachCheckInBtn: control('checkin'),
    coachPenaltyStatus: { hidden: true, textContent: '', classList: { toggle: () => {}, remove: () => {} } },
    gameState: 'playing',
    minesPlaced: true,
    trace: {},
    cells: Array.from({ length: WIDTH }, () => ({ flagged: false })),
    flagsPlaced: 0,
    flagPlacementBlocked: () => false,
    config: { width: WIDTH },
    playerView: () => ({}),
    elapsedMs: () => context.now,
    coachSetCue: () => {},
    coachPlaySound: (cueId) => { playedSounds.push(cueId); },
    coachMarkCells: (entries) => { markedCalls.push(entries); },
    coachClearBoardMarks: () => {},
    coachAddMoment: () => {},
    renderCoachBar: () => {},
    renderCoachBudgetStatus: () => {},
    renderCoachStatePrompt: () => {},
    setStatesMenuOpen: () => {},
    updateSettings: (patch) => Object.assign(context.settings, patch),
    newGame: () => {
      context.newGames++;
      vm.runInContext('coachReset()', context);
    },
  });
  vm.runInContext(['let coachCounters = null;', 'let coachMoments = [];', 'let coachMomentsEndedAt = null;',
    'let coachAnalysisState = null;', 'let coachPrevKnownFacts = null;', 'let coachLastActionAtMs = null;',
    'let coachLastFlag = null;', 'let coachLastAnchors = [];', 'let coachPendingStateB = null;',
    'let coachPenalizedHighNumbers = new Set();', 'let coachSoundPlayedInGame = false;',
    'let coachBailTimer = null;', 'let coachBlindSpotTimer = null;', 'let coachScheduleTimer = null;',
    'let coachCueClearTimer = null;', 'let coachBoardMarks = [];', 'const coachBar = { hidden: false };',
    ...['coachActive', 'coachFeatures', 'coachStopTimers', 'coachReset', 'coachBuildControls',
      'renderCoachPenaltyStatus', 'coachApplyDisciplinePenalty', 'coachScheduleAnalysis',
      'coachInterceptReveal', 'coachBeforeAction', 'squareDistance'].map(functionSource)].join('\n'), context);
  vm.runInContext('coachBuildControls(); coachReset();', context);
  const advance = (ms) => {
    const until = context.now + ms;
    for (;;) {
      const due = [...timers].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (due === undefined) break;
      timers.delete(due[0]);
      context.now = due[1].at;
      due[1].fn();
    }
    context.now = until;
  };
  const run = (code) => vm.runInContext(code, context);
  return { context, advance, run, listeners, counters: () => structuredClone(run('coachCounters')) };
}

// An easy move elsewhere, then the remote square opened 300 ms later: fast.
{
  const game = coachGame(450);
  game.run('coachScheduleAnalysis([0])');
  game.advance(300);
  game.run(`coachBeforeAction('reveal', ${REMOTE}, [], false)`);
  const counters = game.counters();
  assert.deepEqual([counters.earlyBailOpportunities, counters.earlyBailFastJumps, counters.earlyBailNudges], [1, 1, 0]);
}

// The same, but a Scan shield save at 100 ms cancels the cue's timer and the
// remote square opens 2 s later: well past the delay, so not fast.
{
  const game = coachGame(450);
  game.run('coachScheduleAnalysis([0])');
  game.advance(100);
  assert.equal(game.run('coachInterceptReveal(3)'), true, 'the shield refuses the reveal');
  game.advance(2000);
  game.run(`coachBeforeAction('reveal', ${REMOTE}, [], false)`);
  const counters = game.counters();
  assert.deepEqual([counters.earlyBailOpportunities, counters.earlyBailFastJumps], [1, 0],
    'a bail 2.1 s after the chance appeared is not fast under a 450 ms delay');
}

// A fast bail made under an 800 ms delay, then 300 ms chosen: a new game
// starts measuring under 300 ms, and the game played under 800 ms never
// reports its bail as faster than 300 ms.
{
  const game = coachGame(800);
  game.run('coachScheduleAnalysis([0])');
  game.advance(600);
  game.run(`coachBeforeAction('reveal', ${REMOTE}, [], false)`);
  const before = game.counters();
  assert.deepEqual([before.bailDelayMs, before.earlyBailFastJumps], [800, 1]);
  game.context.coachBailDelaySelect.value = '300';
  game.listeners.get('delay:change')();
  const after = game.counters();
  assert.equal(game.context.newGames, 1, 'a new delay starts a new game');
  assert.deepEqual([after.bailDelayMs, after.earlyBailFastJumps, after.earlyBailOpportunities], [300, 0, 0]);
  // In the new game the cue waits the new delay and pulses only the local anchor (non-spoiling).
  game.context.markedCalls.length = 0;
  game.run('coachScheduleAnalysis([0])');
  game.advance(299);
  assert.equal(game.counters().earlyBailNudges, 0);
  game.advance(1);
  assert.equal(game.counters().earlyBailNudges, 1, 'the cue shows at 300 ms');
  assert.deepEqual(structuredClone(game.context.markedCalls.at(-1)), [{ index: 0, className: 'coach-warn' }],
    'early bail nudges only the local anchor, never spoiling the remote target');
}

// A wrong flag placed on a remote easy square must NOT earn fast-bail credit (Astra #5).
{
  const game = coachGame(450);
  game.run('coachScheduleAnalysis([0])');
  game.advance(100);
  game.run(`coachBeforeAction('flag', ${REMOTE}, [], false)`);
  const counters = game.counters();
  assert.deepEqual([counters.earlyBailOpportunities, counters.earlyBailFastJumps], [1, 0],
    'placing a flag on a remote easy square never counts as a fast bail');
}

console.log('coach-bail: fast bails measured against the game\'s own delay, wrong-flag exclusion and non-spoiling nudge verified, a new delay starting a new game');
