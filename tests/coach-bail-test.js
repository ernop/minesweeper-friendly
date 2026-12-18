'use strict';
// Coach Early bail measurement (game/coach.js): a jump to an easy move
// elsewhere counts as a fast bail only before the cue delay the game was
// measured with has passed, whatever cancelled the cue's timer meanwhile (a
// Scan shield save does).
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
  const context = vm.createContext({
    now: 0,
    newGames: 0,
    settings: { playMode: 'coach-full', coachBailDelayMs: delayMs, coachFlagBudget: null },
    Coach: { ...Coach, analyzeBoardState: () => STATE_B,
      checkScanShield: () => ({ block: true, clickedWasMine: false, safeCells: [REMOTE], tier: 'counting', reason: 'missed-safe' }) },
    setTimeout: (fn, ms) => { timers.set(nextTimer, { fn, at: context.now + ms }); return nextTimer++; },
    clearTimeout: (id) => { timers.delete(id); },
    document: { createElement: () => ({}) },
    coachFlagBudgetSelect: control('budget'),
    coachBailDelaySelect: control('delay'),
    coachCheckInBtn: control('checkin'),
    gameState: 'playing',
    minesPlaced: true,
    trace: {},
    cells: [],
    flagsPlaced: 0,
    config: { width: WIDTH },
    playerView: () => ({}),
    elapsedMs: () => context.now,
    coachSetCue: () => {},
    coachMarkCells: () => {},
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
    'let coachLastFlag = null;', 'let coachPendingStateB = null;', 'let coachBailTimer = null;',
    'let coachBlindSpotTimer = null;', 'let coachScheduleTimer = null;', 'let coachCueClearTimer = null;',
    'let coachBoardMarks = [];', 'const coachBar = { hidden: false };',
    ...['coachActive', 'coachFeatures', 'coachStopTimers', 'coachReset', 'coachBuildControls', 'coachScheduleAnalysis',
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

console.log('coach-bail: fast bails measured against the game\'s own delay');
