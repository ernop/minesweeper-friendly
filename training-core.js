'use strict';

// Training toward a first Expert win under 60 seconds (user request
// 2026-09-26; plan, targets, and rationale in docs/product/training.md).
// Pure measurements over saved Expert records and their input traces. The
// training page runs them in training-worker.js and tests load them in
// Node. The solver placement, seeded random stream, and fatal-status
// classifier are passed in, so every result depends only on its arguments.

if (typeof module !== 'undefined' && module.exports && typeof Coach === 'undefined') {
  globalThis.Coach = require('./coach.js');
}

const TRAINING_KEY = '30x16/99@standard';
const TRAINING_BOARD = { width: 30, height: 16, mines: 99 };
const TRAINING_GOAL_MS = 60000;
// Pace and economy are read from the latest wins; run conversion from the
// latest games that lasted long enough to be past the opening.
const TRAINING_RECENT_WINS = 20;
const TRAINING_RUN_MIN_MS = 20000;
const TRAINING_RECENT_RUNS = 60;
const TRAINING_PAUSE_MS = 1000;
const TRAINING_UNIFORM_BOARD_VERSION = 'uniform-first-safe-fisher-yates-v1';
// Fatal statuses (game/evaluation.js) in which a proven-safe move existed.
const TRAINING_AVOIDABLE_FATAL_KINDS = new Set(['mine-safe', 'guess-safe']);

// Every recorded input kind, in the order the time-budget table lists them.
const TRAINING_INPUT_KINDS = [
  'reveal', 'chord-multi', 'chord-single', 'flag', 'unflag',
  'noop-missing-flag', 'noop-extra-flag', 'noop-finished', 'noop-blank',
  'noop-on-flag', 'noop-right-on-open', 'noop-chord-on-unopened',
];
const TRAINING_NOOP_KINDS = new Set(TRAINING_INPUT_KINDS.filter((kind) => kind.startsWith('noop-')));

function trainingNeighborLists(width, height) {
  const lists = [];
  for (let index = 0; index < width * height; index++) {
    const x = index % width;
    const y = Math.floor(index / width);
    const around = [];
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx;
        const ny = y + dy;
        if ((dx !== 0 || dy !== 0) && nx >= 0 && nx < width && ny >= 0 && ny < height) {
          around.push(ny * width + nx);
        }
      }
    }
    lists.push(around);
  }
  return lists;
}

// The mines the game's clicks met. A saved final board is the layout after
// any Guardian Angel redraw; redraws only rearrange covered sealed pockets without
// changing a revealed number, so every recorded input replays identically on
// it. Older traces without a final board are rebuilt from the seed and the
// first reveal, which is exact unless a redraw happened; replay then detects
// the divergence instead of reporting a false game.
function trainingMineLayout(trace, board, firstRevealIndex, deps) {
  if (trace.finalBoard !== undefined) return trace.finalBoard.cells.map((cell) => cell.mine === true);
  if (trace.boardVersion !== TRAINING_UNIFORM_BOARD_VERSION || trace.rngVersion !== deps.rngVersion) return null;
  return deps.randomPlacement(board.width, board.height, board.mines, firstRevealIndex, deps.fromSeed(trace.seed));
}

// Replays one game's recorded board inputs with the game's own semantics
// (game/controls.js and game/play.js): a left release on a covered cell
// reveals and floods zeros, one on a number chords when its flags match and
// covered neighbors remain, and a flag action toggles a covered cell. Each
// input carries the gap since the previous input; the game-starting reveal
// has none because the timer starts there.
function trainingFirstRevealIndex(inputs) {
  const flaggedBeforeStart = new Set();
  for (const event of inputs) {
    const isFlag = event.flagGesture === true
      || (event.kind === 'rdown' && event.openGesture !== true && event.chordGesture !== true);
    const isRevealCapable = event.openGesture === true
      || (event.kind === 'rup' && event.flagGesture !== true)
      || ((event.kind === 'lup' || (event.kind === 'ldown' && event.actedOnDown === true))
        && event.chordGesture !== true && event.flagGesture !== true);
    if (isFlag) {
      if (flaggedBeforeStart.has(event.index)) flaggedBeforeStart.delete(event.index);
      else flaggedBeforeStart.add(event.index);
    } else if (isRevealCapable && !flaggedBeforeStart.has(event.index)) {
      return event.index;
    }
  }
  return null;
}

// Board inputs in trace order. Press events that only begin a release-acting
// gesture (release-acting `ldown` / swapped-mode `rdown` / non-acting half of
// a both-button chord) are skipped in favor of the acting event.
function trainingBoardInputs(trace) {
  return trace.events.filter((event) => Number.isInteger(event.index)
    && (event.kind === 'lup'
      || event.kind === 'rup'
      || event.kind === 'kdown'
      || (event.kind === 'ldown' && event.actedOnDown === true)
      || (event.kind === 'rdown' && event.actsOnRelease !== true && event.flagOnRelease !== true
        && (event.chordGesture !== true || event.actedOnDown === true))));
}

// Each step records the cells its input opened (`opened`, of them `openedZeros`
// empty ones). `beforeInput(event, view)`, when given, sees the visible board
// just before each input (view: revealed, flagged, adjacent, around,
// revealedCount, safeCount; read-only) and its return value is kept as that
// step's `before`.
function trainingReplay(trace, outcome, board, deps, beforeInput) {
  const inputs = trainingBoardInputs(trace);
  const firstRevealIndex = trainingFirstRevealIndex(inputs);
  if (firstRevealIndex === null) return { status: 'no-reveal' };
  const mine = trainingMineLayout(trace, board, firstRevealIndex, deps);
  if (mine === null) return { status: 'no-layout' };
  const cellCount = board.width * board.height;
  const around = trainingNeighborLists(board.width, board.height);
  const adjacent = new Array(cellCount).fill(0);
  for (let index = 0; index < cellCount; index++) {
    if (mine[index]) for (const neighbor of around[index]) adjacent[neighbor]++;
  }
  const revealed = new Uint8Array(cellCount);
  const flagged = new Uint8Array(cellCount);
  const standingFlag = new Array(cellCount).fill(null);
  const flagEpisodes = [];
  const steps = [];
  let revealedCount = 0;
  let exploded = false;
  let startedAtT = null;
  let previousT = null;

  let opened = 0;
  let openedZeros = 0;
  function open(start) {
    const stack = [start];
    while (stack.length > 0) {
      const index = stack.pop();
      if (revealed[index] || flagged[index]) continue;
      revealed[index] = 1;
      revealedCount++;
      opened++;
      if (mine[index]) {
        exploded = true;
        continue;
      }
      if (adjacent[index] === 0) {
        openedZeros++;
        for (const neighbor of around[index]) if (!revealed[neighbor]) stack.push(neighbor);
      }
    }
  }

  const safeCount = cellCount - board.mines;
  for (const event of inputs) {
    if (exploded) return { status: 'diverged' };
    const index = event.index;
    const gapMs = startedAtT === null ? null : event.t - previousT;
    const before = beforeInput === undefined ? undefined
      : beforeInput(event, { revealed, flagged, adjacent, around, revealedCount, safeCount });
    opened = 0;
    openedZeros = 0;
    let kind;
    let episode = null;
    const isFlag = event.flagGesture === true
      || (event.kind === 'rdown' && event.openGesture !== true && event.chordGesture !== true);
    const isRevealOnly = event.openGesture === true || (event.kind === 'rup' && event.flagGesture !== true);
    const isChordOnly = event.chordGesture === true || event.kind === 'kdown';
    const isLeftClassic = !isFlag && !isRevealOnly && !isChordOnly;
    const runChord = () => {
      if (adjacent[index] === 0) return 'noop-blank';
      let flags = 0;
      const targets = [];
      for (const neighbor of around[index]) {
        if (flagged[neighbor]) flags++;
        else if (!revealed[neighbor]) targets.push(neighbor);
      }
      if (targets.length === 0) return 'noop-finished';
      if (flags < adjacent[index]) return 'noop-missing-flag';
      if (flags > adjacent[index]) return 'noop-extra-flag';
      const chordKind = targets.length === 1 ? 'chord-single' : 'chord-multi';
      for (const neighbor of around[index]) {
        if (!flagged[neighbor]) continue;
        if (chordKind === 'chord-single') standingFlag[neighbor].singleChordUses++;
        else standingFlag[neighbor].multiChordUses++;
      }
      for (const target of targets) open(target);
      return chordKind;
    };
    if (isChordOnly) {
      kind = revealed[index] ? runChord() : 'noop-chord-on-unopened';
    } else if (isRevealOnly) {
      if (!revealed[index] && !flagged[index]) {
        kind = startedAtT === null ? 'first-reveal' : 'reveal';
        open(index);
        if (startedAtT === null) startedAtT = event.t;
      } else if (flagged[index]) {
        kind = 'noop-on-flag';
      } else {
        kind = 'noop-right-on-open';
      }
    } else if (isLeftClassic) {
      if (!revealed[index] && !flagged[index]) {
        kind = startedAtT === null ? 'first-reveal' : 'reveal';
        open(index);
        if (startedAtT === null) startedAtT = event.t;
      } else if (flagged[index]) {
        kind = 'noop-on-flag';
      } else {
        kind = runChord();
      }
    } else if (revealed[index]) {
      kind = 'noop-right-on-open';
    } else if (flagged[index]) {
      kind = 'unflag';
      flagged[index] = 0;
      standingFlag[index].removed = true;
      standingFlag[index] = null;
    } else {
      kind = 'flag';
      flagged[index] = 1;
      episode = { onMine: mine[index], placementGapMs: gapMs, singleChordUses: 0, multiChordUses: 0, removed: false };
      standingFlag[index] = episode;
      flagEpisodes.push(episode);
    }
    steps.push({ kind, gapMs, t: event.t, index, opened, openedZeros, ...(before === undefined ? {} : { before }) });
    if (startedAtT !== null) previousT = event.t;
  }
  const won = !exploded && revealedCount === safeCount;
  if (outcome === 'win' ? !won : !exploded) return { status: 'diverged' };
  return { status: 'replayed', outcome, steps, flagEpisodes, playedMs: previousT - startedAtT };
}

// A won game's inputs split by what they did, the time before each, and the
// inputs a cheaper sequence of the same moves would not need: every no-op,
// every flag that was removed again (with its removal), every standing flag
// no chord used, and every standing flag used only by chords that opened a
// single cell (clicking that cell directly costs the same one input).
function trainingWinBreakdown(replay) {
  const byKind = Object.fromEntries(TRAINING_INPUT_KINDS.map((kind) => [kind, { count: 0, ms: 0 }]));
  let pauseCount = 0;
  let pauseMs = 0;
  let inputCount = 0;
  let removableCount = 0;
  let removableMs = 0;
  for (const step of replay.steps) {
    if (step.kind === 'first-reveal' || step.gapMs === null) continue;
    inputCount++;
    byKind[step.kind].count++;
    byKind[step.kind].ms += step.gapMs;
    if (step.gapMs > TRAINING_PAUSE_MS) {
      pauseCount++;
      pauseMs += step.gapMs;
    }
    if (TRAINING_NOOP_KINDS.has(step.kind) || step.kind === 'unflag') {
      removableCount++;
      removableMs += step.gapMs;
    }
  }
  const flags = { usedByMultiChord: 0, usedOnlyBySingleChord: 0, neverUsed: 0, removed: 0, onSafeCell: 0 };
  for (const episode of replay.flagEpisodes) {
    if (!episode.onMine) flags.onSafeCell++;
    let removable = true;
    if (episode.removed) flags.removed++;
    else if (episode.multiChordUses > 0) {
      flags.usedByMultiChord++;
      removable = false;
    } else if (episode.singleChordUses > 0) flags.usedOnlyBySingleChord++;
    else flags.neverUsed++;
    if (removable && episode.placementGapMs !== null) {
      removableCount++;
      removableMs += episode.placementGapMs;
    }
  }
  const noopCount = [...TRAINING_NOOP_KINDS].reduce((sum, kind) => sum + byKind[kind].count, 0);
  return { byKind, inputCount, noopCount, pauseCount, pauseMs, flags, removableCount, removableMs,
    playedMs: replay.playedMs };
}

function trainingMedian(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function trainingMean(values) {
  return values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0) / values.length;
}

// Means over wins so the time parts add up to the whole; medians for the
// per-win counts the stage targets use.
function trainingTimeBudget(winBreakdowns, records) {
  const n = winBreakdowns.length;
  if (n === 0) return null;
  const kinds = TRAINING_INPUT_KINDS.map((kind) => ({
    kind,
    countPerWin: trainingMean(winBreakdowns.map((b) => b.byKind[kind].count)),
    secondsPerWin: trainingMean(winBreakdowns.map((b) => b.byKind[kind].ms / 1000)),
  }));
  const withoutRemovableS = winBreakdowns.map((b, i) => (records[i].timeMs - b.removableMs) / 1000);
  return {
    wins: n,
    kinds,
    secondsPerWin: trainingMean(winBreakdowns.map((b) => b.playedMs / 1000)),
    inputsPerWin: trainingMean(winBreakdowns.map((b) => b.inputCount)),
    pausesPerWin: trainingMean(winBreakdowns.map((b) => b.pauseCount)),
    pauseSecondsPerWin: trainingMean(winBreakdowns.map((b) => b.pauseMs / 1000)),
    removableInputsPerWin: trainingMean(winBreakdowns.map((b) => b.removableCount)),
    removableSecondsPerWin: trainingMean(winBreakdowns.map((b) => b.removableMs / 1000)),
    flagsPerWin: Object.fromEntries(Object.keys(winBreakdowns[0].flags)
      .map((key) => [key, trainingMean(winBreakdowns.map((b) => b.flags[key]))])),
    medianNoopsPerWin: trainingMedian(winBreakdowns.map((b) => b.noopCount)),
    meanWrongFlagsPerWin: trainingMean(winBreakdowns.map((b) => b.flags.onSafeCell)),
    medianPausesPerWin: trainingMedian(winBreakdowns.map((b) => b.pauseCount)),
    medianWithoutRemovableS: trainingMedian(withoutRemovableS),
    withoutRemovableUnderGoal: withoutRemovableS.filter((s) => s * 1000 < TRAINING_GOAL_MS).length,
  };
}

function trainingInputs(record) {
  return record.boardChangingClicks + record.noOpClicks;
}

// Pace and economy over a list of wins. 3BV/s and IOE are the game data
// catalog's (game-data.js, loaded before this file), and 3BV/s = IOE /
// seconds per input, an input being a board-changing or no-op click.
// Records from before no-op clicks were measured are left out of the
// input-based medians rather than counted as zero.
function trainingWinPace(wins) {
  const measured = wins.filter((r) => typeof r.noOpClicks === 'number');
  return {
    wins: wins.length,
    medianWinS: trainingMedian(wins.map((r) => r.timeMs / 1000)),
    median3bvPerS: trainingMedian(wins.map((r) => bvPerSecond(r))),
    inputMeasuredWins: measured.length,
    medianIoe: trainingMedian(measured.map((r) => ioeOf(r))),
    medianSecondsPerInput: trainingMedian(measured.map((r) => r.timeMs / 1000 / trainingInputs(r))),
    medianNoopsPerWin: trainingMedian(measured.map((r) => r.noOpClicks)),
  };
}

// Games that lasted at least TRAINING_RUN_MIN_MS got past the opening. How
// many of them end in a win, and how many of their losses came while a
// proven-safe move existed, per the game's own fatal-status classifier.
// Excludes wins-only games saved before unified loss recording began.
function trainingRuns(runs, fatalKindOf) {
  const eligible = lossRecordedRecords(runs);
  let won = 0;
  let avoidable = 0;
  let classified = 0;
  for (const record of eligible) {
    if (record.outcome === 'win') {
      won++;
      continue;
    }
    const kind = fatalKindOf(record);
    if (kind === undefined) continue;
    classified++;
    if (TRAINING_AVOIDABLE_FATAL_KINDS.has(kind)) avoidable++;
  }
  const losses = eligible.length - won;
  return {
    runs: eligible.length,
    won,
    conversion: eligible.length === 0 ? null : won / eligible.length,
    losses,
    classifiedLosses: classified,
    avoidableLosses: avoidable,
    avoidableShare: classified === 0 ? null : avoidable / classified,
  };
}

// Monday-based local calendar weeks, newest first.
function trainingWeekStart(ms) {
  const date = new Date(ms);
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
  return date.getTime();
}

function trainingWeeks(records, fatalKindOf) {
  const groups = new Map();
  for (const record of records) {
    const start = trainingWeekStart(record.endedAt);
    if (!groups.has(start)) groups.set(start, []);
    groups.get(start).push(record);
  }
  return [...groups.entries()].sort((a, b) => b[0] - a[0]).map(([weekStartMs, group]) => {
    const wins = group.filter((r) => r.outcome === 'win');
    const runs = trainingRuns(group.filter((r) => r.timeMs >= TRAINING_RUN_MIN_MS), fatalKindOf);
    const top3BvPerS = wins.length < 3 ? null
      : trainingMean(wins.map((r) => bvPerSecond(r)).sort((a, b) => b - a).slice(0, 3));
    return {
      weekStartMs,
      games: group.length,
      bestMs: wins.length === 0 ? null : Math.min(...wins.map((r) => r.timeMs)),
      ...trainingWinPace(wins),
      top3BvPerS,
      runs: runs.runs,
      conversion: runs.conversion,
    };
  });
}

// Openings (docs/product/training.md, Openings): for every game whose record
// names its game-starting reveal, where that click was and whether it opened
// a zero on the layout rebuilt from the seed. A numbered start that was
// played on is recorded; one restarted with Space is not, so recorded
// numbered starts count the times the plan's restart rule was not used.
function trainingCellPlace(index, width, height) {
  const x = index % width;
  const y = Math.floor(index / width);
  const sideX = x === 0 || x === width - 1;
  const sideY = y === 0 || y === height - 1;
  return sideX && sideY ? 'corner' : sideX || sideY ? 'edge' : 'inside';
}

function trainingOpenings(records, deps) {
  const board = TRAINING_BOARD;
  const around = trainingNeighborLists(board.width, board.height);
  const starts = [];
  let notRebuildable = 0;
  for (const record of records) {
    if (record.firstRevealIndex === undefined) continue;
    if (record.boardVersion !== TRAINING_UNIFORM_BOARD_VERSION || record.rngVersion !== deps.rngVersion) {
      notRebuildable++;
      continue;
    }
    const first = record.firstRevealIndex;
    const mine = deps.randomPlacement(board.width, board.height, board.mines, first, deps.fromSeed(record.seed));
    starts.push({ place: trainingCellPlace(first, board.width, board.height),
      opened: around[first].every((neighbor) => !mine[neighbor]), won: record.outcome === 'win' });
  }
  const corner = starts.filter((s) => s.place === 'corner');
  const opened = starts.filter((s) => s.opened);
  const numbered = starts.filter((s) => !s.opened);
  return {
    starts: starts.length,
    notRebuildable,
    cornerStarts: corner.length,
    cornerOpened: corner.filter((s) => s.opened).length,
    openedStarts: opened.length,
    openedWins: opened.filter((s) => s.won).length,
    numberedStarts: numbered.length,
    numberedWins: numbered.filter((s) => s.won).length,
  };
}

// Player states compared (docs/product/training.md, Experiments): on each
// local day a state was used, the games with it against the games without
// it, and the plan's block rule. Blocks are runs of consecutive games on one
// day with the same condition; each day's blocks pair in order (first with
// second, third with fourth), so every pair holds one block of each. The
// rule is fixed in advance and decided once, on the first four pairs with a
// win on both sides: the state wins when its block median win time is lower
// in at least three of them and its games reaching 20 s are won at least as
// often across those blocks.
const TRAINING_RULE_PAIRS = 4;
const TRAINING_RULE_FASTER = 3;

// Regularized incomplete beta I_x(a, b) by its continued fraction (Lentz),
// for the Student t distribution below.
function trainingIncompleteBeta(x, a, b) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  if (x > (a + 1) / (a + b + 2)) return 1 - trainingIncompleteBeta(1 - x, b, a);
  const logGamma = (z) => {
    const c = [76.18009172947146, -86.50532032941677, 24.01409824083091,
      -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
    let y = z;
    const t = z + 5.5 - (z + 0.5) * Math.log(z + 5.5);
    let s = 1.000000000190015;
    for (const coefficient of c) s += coefficient / ++y;
    return -t + Math.log(2.5066282746310005 * s / z);
  };
  const front = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x)) / a;
  const tiny = 1e-300;
  let c = 1;
  let d = 1 - (a + b) * x / (a + 1);
  d = 1 / (Math.abs(d) < tiny ? tiny : d);
  let f = d;
  for (let m = 1; m <= 300; m++) {
    for (const numerator of [m * (b - m) * x / ((a + 2 * m - 1) * (a + 2 * m)),
      -(a + m) * (a + b + m) * x / ((a + 2 * m) * (a + 2 * m + 1))]) {
      d = 1 + numerator * d;
      d = 1 / (Math.abs(d) < tiny ? tiny : d);
      c = 1 + numerator / c;
      if (Math.abs(c) < tiny) c = tiny;
      f *= c * d;
    }
    if (Math.abs(c * d - 1) < 1e-15) return front * f;
  }
  throw new Error('incomplete beta did not converge');
}

// The two-sided 95% quantile of Student's t with df degrees of freedom:
// the t where P(|T| > t) = 0.05, by bisection on the exact tail.
function trainingT975(df) {
  const tail = (t) => trainingIncompleteBeta(df / (df + t * t), df / 2, 0.5);
  let low = 0;
  let high = 1000;
  for (let i = 0; i < 100; i++) {
    const mid = (low + high) / 2;
    if (tail(mid) > 0.05) low = mid;
    else high = mid;
  }
  return (low + high) / 2;
}

// Mean of paired differences with its 95% t interval; null under 3 pairs,
// where the interval is too wide to say anything.
function trainingPairedInterval(differences) {
  const n = differences.length;
  if (n < 3) return null;
  const mean = trainingMean(differences);
  const variance = differences.reduce((sum, d) => sum + (d - mean) ** 2, 0) / (n - 1);
  const half = trainingT975(n - 1) * Math.sqrt(variance / n);
  return { pairs: n, meanS: mean, lowS: mean - half, highS: mean + half };
}

// Matches validUtcOffsetMin in observation-context.js (-14h..+14h).
const TRAINING_MAX_UTC_OFFSET_MIN = 14 * 60;

// Whether a game recorded without a UTC offset could have fallen on any day
// in `days` under some valid offset (-14h..+14h).
function trainingCouldFallOnDay(endedAt, days) {
  if (days.size === 0) return false;
  const minDay = Math.floor((endedAt - TRAINING_MAX_UTC_OFFSET_MIN * 60000) / 86400000);
  const maxDay = Math.floor((endedAt + TRAINING_MAX_UTC_OFFSET_MIN * 60000) / 86400000);
  for (let day = minDay; day <= maxDay; day++) {
    if (days.has(day)) return true;
  }
  return false;
}

// Records from before 2026-08-20 have no states field: no state existed.
function trainingHasState(record, state) {
  return record.states !== undefined && record.states.includes(state);
}

// Chord clicks on a number still short of flags, or undefined when the
// record cannot say: no evaluation ledger, or no-op reasons from before the
// split (one reason, chord-unavailable, for every chord that opened nothing).
function trainingShortChords(record) {
  if (record.actionEvaluations === undefined) return undefined;
  let count = 0;
  for (const evaluation of record.actionEvaluations) {
    if (evaluation.action !== 'no-op') continue;
    if (evaluation.evidence.reason === 'chord-unavailable') return undefined;
    if (evaluation.evidence.reason === 'chord-short-of-flags') count++;
  }
  return count;
}

function trainingGroupStats(group, fatalKindOf) {
  const wins = group.filter((r) => r.outcome === 'win');
  const flagCounts = wins.filter((r) => typeof r.flagsPlaced === 'number').map((r) => r.flagsPlaced);
  const shortChords = group.map(trainingShortChords).filter((count) => count !== undefined);
  const runs = trainingRuns(group.filter((r) => r.timeMs >= TRAINING_RUN_MIN_MS), fatalKindOf);
  return {
    games: group.length,
    ...trainingWinPace(wins),
    flagMeasuredWins: flagCounts.length,
    medianFlagsPerWin: trainingMedian(flagCounts),
    shortChordMeasuredGames: shortChords.length,
    meanShortChordsPerGame: trainingMean(shortChords),
    runs: runs.runs,
    conversion: runs.conversion,
  };
}

// A game's day is the one it was played on, by its recorded UTC offset
// (Coach.localDay), so reading the data in another zone or after travel
// never moves it. Games without an offset (saved before 2026-09-26, or
// imported with an invalid one, which import drops) have no known day:
// they count on neither side, and the comparison says how many, with the
// state and without it on a day that could be one of the state's. Such a
// game still ends the block it interrupts when its side differs, so the
// games before and after it never join one block, and two blocks pair
// only when their sides differ.
function trainingStateComparison(sorted, state, fatalKindOf) {
  const stateRecords = sorted.filter((r) => trainingHasState(r, state));
  const days = new Set(stateRecords.map(Coach.localDay).filter((day) => day !== null));
  let unplacedWithState = 0;
  let unplacedWithoutState = 0;
  const blocks = [];
  let interrupted = false;
  for (const record of sorted) {
    const withState = trainingHasState(record, state);
    const day = Coach.localDay(record);
    const last = blocks[blocks.length - 1];
    if (day === null) {
      if (withState) unplacedWithState++;
      else if (trainingCouldFallOnDay(record.endedAt, days)) unplacedWithoutState++;
      if (last !== undefined && last.withState !== withState) interrupted = true;
      continue;
    }
    if (!days.has(day)) continue;
    if (!interrupted && last !== undefined && last.day === day && last.withState === withState) last.records.push(record);
    else blocks.push({ day, withState, records: [record] });
    interrupted = false;
  }
  const pairs = [];
  for (let i = 0; i < blocks.length; i++) {
    const next = blocks[i + 1];
    if (next === undefined || next.day !== blocks[i].day || next.withState === blocks[i].withState) continue;
    const [without, withIt] = blocks[i].withState ? [next, blocks[i]] : [blocks[i], next];
    pairs.push({ without: without.records, with: withIt.records });
    i++;
  }
  const medianWin = (records) => trainingMedian(records.filter((r) => r.outcome === 'win').map((r) => r.timeMs / 1000));
  const comparable = pairs.map((pair) => ({ ...pair, withoutS: medianWin(pair.without), withS: medianWin(pair.with) }))
    .filter((pair) => pair.withoutS !== null && pair.withS !== null);
  let rule = null;
  if (comparable.length >= TRAINING_RULE_PAIRS) {
    const decisive = comparable.slice(0, TRAINING_RULE_PAIRS);
    const faster = decisive.filter((pair) => pair.withS < pair.withoutS).length;
    const late = (side) => trainingRuns(decisive.flatMap((pair) => pair[side])
      .filter((r) => r.timeMs >= TRAINING_RUN_MIN_MS), fatalKindOf).conversion;
    const lateWithout = late('without');
    const lateWith = late('with');
    rule = {
      faster,
      lateWithout,
      lateWith,
      // null: one side has no game reaching 20 s, so the rule cannot decide.
      stateBetter: lateWith === null || lateWithout === null ? null
        : faster >= TRAINING_RULE_FASTER && lateWith >= lateWithout,
    };
  }
  const inScope = blocks.flatMap((block) => block.records);
  return {
    state,
    days: days.size,
    lastUsedAt: stateRecords.reduce((max, r) => (r.endedAt > max ? r.endedAt : max), -Infinity),
    blocks: blocks.length,
    pairs: pairs.length,
    comparablePairs: comparable.length,
    rulePairs: TRAINING_RULE_PAIRS,
    unplacedWithState,
    unplacedWithoutState,
    // Every comparable pair, not only the rule's four: the interval is a
    // description of all the evidence, the rule a decision fixed in advance.
    winTimeDifference: trainingPairedInterval(comparable.map((pair) => pair.withS - pair.withoutS)),
    without: trainingGroupStats(inScope.filter((r) => !trainingHasState(r, state)), fatalKindOf),
    with: trainingGroupStats(inScope.filter((r) => trainingHasState(r, state)), fatalKindOf),
    rule,
  };
}

// Every state on the records, most recently used first.
function trainingStateComparisons(sorted, fatalKindOf) {
  const states = new Set(sorted.flatMap((r) => (r.states === undefined ? [] : r.states)));
  return [...states].map((state) => trainingStateComparison(sorted, state, fatalKindOf))
    .sort((a, b) => b.lastUsedAt - a.lastUsedAt);
}

// Stage targets are the plan's decisions (docs/product/training.md), not
// measurements. A stage is complete when every criterion is met; the
// current stage is the first incomplete one. Rules of earlier stages stay
// in force, so a later stage never replaces an earlier one's criteria.
const TRAINING_STAGES = [
  { id: 'economy', title: 'Stop wasting inputs', criteria: [
    { id: 'ioe', label: 'IOE (3BV per input, no-ops included)', target: 0.91, better: 'higher', digits: 2 },
    { id: 'noopsPerWin', label: 'no-op clicks per win', target: 5, better: 'lower', digits: 0 },
  ] },
  { id: 'runs', title: 'Finish the runs you start', criteria: [
    { id: 'runConversion', label: 'games reaching 20 s that are won', target: 0.45, better: 'higher', percent: true },
    { id: 'avoidableShare', label: 'losses after 20 s with a safe move available', target: 0.35, better: 'lower', percent: true },
    { id: 'wrongFlagsPerWin', label: 'wrong flags per win', target: 0.5, better: 'lower', digits: 1 },
  ] },
  { id: 'speed', title: 'Read and move faster', criteria: [
    { id: 'pausesPerWin', label: 'pauses over 1 s per win', target: 4, better: 'lower', digits: 0 },
    { id: 'bvPerS', label: 'median 3BV/s', target: 2.8, better: 'higher', digits: 2 },
  ] },
  { id: 'goal', title: 'Win under 60 seconds', criteria: [
    { id: 'goalWins', label: 'wins under 60 s', target: 1, better: 'higher', digits: 0 },
  ] },
];

function trainingStageStatus(values, sampleSizes) {
  const stages = TRAINING_STAGES.map((stage) => {
    const criteria = stage.criteria.map((criterion) => {
      const value = values[criterion.id];
      const met = value === null ? false
        : criterion.better === 'lower' ? value <= criterion.target : value >= criterion.target;
      return { ...criterion, value, met, sampleSize: sampleSizes[criterion.id] };
    });
    return { id: stage.id, title: stage.title, criteria, complete: criteria.every((c) => c.met) };
  });
  const current = stages.find((stage) => !stage.complete);
  return { stages, currentStageId: current === undefined ? null : current.id };
}

// The whole training summary. `winTraces` holds, for each of the latest
// wins (oldest first), its saved trace or undefined when none was saved.
function trainingSummary(records, winTraces, deps, coachRecords = []) {
  const sorted = [...records].sort((a, b) => a.endedAt - b.endedAt);
  const wins = sorted.filter((r) => r.outcome === 'win');
  const recentWins = wins.slice(-TRAINING_RECENT_WINS);
  if (winTraces.length !== recentWins.length) throw new Error('training: one trace slot is required per recent win');
  const replayStatus = { replayed: 0, 'no-trace': 0, 'no-reveal': 0, 'no-layout': 0, diverged: 0 };
  const breakdowns = [];
  const breakdownRecords = [];
  recentWins.forEach((record, i) => {
    const trace = winTraces[i];
    if (trace === undefined) {
      replayStatus['no-trace']++;
      return;
    }
    const replay = trainingReplay(trace, 'win', TRAINING_BOARD, deps);
    replayStatus[replay.status]++;
    if (replay.status !== 'replayed') return;
    breakdowns.push(trainingWinBreakdown(replay));
    breakdownRecords.push(record);
  });
  const budget = trainingTimeBudget(breakdowns, breakdownRecords);
  const pace = trainingWinPace(recentWins);
  const runs = trainingRuns(lossRecordedRecords(sorted).filter((r) => r.timeMs >= TRAINING_RUN_MIN_MS).slice(-TRAINING_RECENT_RUNS),
    deps.fatalKindOf);
  const goalWins = wins.filter((r) => r.timeMs < TRAINING_GOAL_MS).length;
  const best = wins.length === 0 ? null : wins.reduce((a, b) => (b.timeMs < a.timeMs ? b : a));
  const values = {
    ioe: pace.medianIoe,
    noopsPerWin: pace.medianNoopsPerWin,
    runConversion: runs.conversion,
    avoidableShare: runs.avoidableShare,
    wrongFlagsPerWin: budget === null ? null : budget.meanWrongFlagsPerWin,
    pausesPerWin: budget === null ? null : budget.medianPausesPerWin,
    bvPerS: pace.median3bvPerS,
    goalWins,
  };
  const sampleSizes = {
    ioe: `${pace.inputMeasuredWins} latest wins`,
    noopsPerWin: `${pace.inputMeasuredWins} latest wins`,
    runConversion: `${runs.runs} latest games reaching 20 s`,
    avoidableShare: `${runs.classifiedLosses} classified losses of those`,
    wrongFlagsPerWin: `${breakdowns.length} replayed wins`,
    pausesPerWin: `${breakdowns.length} replayed wins`,
    bvPerS: `${pace.wins} latest wins`,
    goalWins: `${wins.length} wins`,
  };
  return {
    key: TRAINING_KEY,
    games: sorted.length,
    wins: wins.length,
    best: best === null ? null : { timeMs: best.timeMs, bv3: best.bv3, endedAt: best.endedAt },
    goalWins,
    pace,
    runs,
    budget,
    replayStatus,
    ...trainingStageStatus(values, sampleSizes),
    weeks: trainingWeeks(sorted, deps.fatalKindOf),
    openings: trainingOpenings(sorted, deps),
    stateComparisons: trainingStateComparisons(sorted, deps.fatalKindOf),
    coaching: {
      practice: Coach.summarizePractice(coachRecords),
      transfer: Coach.summarizeTransfer(sorted, coachRecords, {
        bvPerSecond,
        ioeOf,
        fatalKindOf: deps.fatalKindOf,
      }),
      stateSamples: Coach.summarizeStateSamples(sorted, {
        bvPerSecond,
        ioeOf,
        fatalKindOf: deps.fatalKindOf,
      }),
    },
  };
}

const TrainingCore = {
  KEY: TRAINING_KEY,
  BOARD: TRAINING_BOARD,
  GOAL_MS: TRAINING_GOAL_MS,
  RECENT_WINS: TRAINING_RECENT_WINS,
  RUN_MIN_MS: TRAINING_RUN_MIN_MS,
  RECENT_RUNS: TRAINING_RECENT_RUNS,
  PAUSE_MS: TRAINING_PAUSE_MS,
  MAX_UTC_OFFSET_MIN: TRAINING_MAX_UTC_OFFSET_MIN,
  INPUT_KINDS: TRAINING_INPUT_KINDS,
  STAGES: TRAINING_STAGES,
  AVOIDABLE_FATAL_KINDS: TRAINING_AVOIDABLE_FATAL_KINDS,
  boardInputs: trainingBoardInputs,
  replay: trainingReplay,
  winBreakdown: trainingWinBreakdown,
  timeBudget: trainingTimeBudget,
  winPace: trainingWinPace,
  runs: trainingRuns,
  weeks: trainingWeeks,
  shortChords: trainingShortChords,
  openings: trainingOpenings,
  t975: trainingT975,
  pairedInterval: trainingPairedInterval,
  stateComparisons: trainingStateComparisons,
  stageStatus: trainingStageStatus,
  summary: trainingSummary,
  median: trainingMedian,
};

if (typeof module !== 'undefined' && module.exports) module.exports = TrainingCore;
