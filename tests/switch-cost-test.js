'use strict';
// Tests for switch-cost.js, the switch cost: transitions from a hand-built
// game (press pairing, distance with and without a board move, what the
// board offered, chain breaks, a release without its press, interval
// bounds), knot placement against numpy, a game's cost (its switches priced
// at a pool's estimate, per game and per board), the pooled fit against the
// independent Python reference on the synthetic fixture
// (tests/switch-cost-reference.json, written by analysis/switch-cost/reference.py
// from `node tests/switch-cost-fixture.js ROWS.jsonl`), recovery of the
// fixture's planted effect, and the pools: the latest and earlier 500-game
// windows and the session window.
//
// Usage: node tests/switch-cost-test.js

const fs = require('fs');
const path = require('path');
const SwitchCost = require('../switch-cost.js');
const TrainingCore = require('../training-core.js');
const Solver = require('../solver.js');
const GameRandom = require('../rng.js');
const { switchCostFixtureGames, PLANTED } = require('./switch-cost-fixture.js');

let failures = 0;
function check(name, condition) {
  if (condition) console.log('  ok  ' + name);
  else {
    failures++;
    console.log('FAIL  ' + name);
  }
}
const close = (a, b, tolerance = 1e-12) => Math.abs(a - b) <= tolerance * Math.max(1, Math.abs(b));
const deps = { training: TrainingCore, randomPlacement: Solver.randomPlacement, fromSeed: GameRandom.fromSeed,
  rngVersion: GameRandom.VERSION };

// 5x4 board, mines '*', and the numbers the game shows:
//   . . . . *      0 0 0 1 *
//   . . . . .      0 1 1 2 1
//   . . * . .      0 1 * 2 1
//   . . . . *      0 1 1 2 *
// Revealing (0,0) floods the six zeros and their borders: 12 of 17 safe
// cells open, with (4,1), (3,2), (4,2), (2,3), (3,3) still covered.
const width = 5;
const board = { width, height: 4, mines: 3 };
const mines = ['....*', '.....', '..*..', '....*'].join('').split('').map((ch) => ch === '*');
const finalBoard = { cells: mines.map((mine) => ({ mine })) };
const CELL = 20;
const cell = (x, y) => y * width + x;
function gameTrace(moves, { scrollBefore = null, zoomBefore = null, zoomCell = CELL * 2, zoomSameMs = false } = {}) {
  let top = 0;
  let cellPx = CELL;
  const layout = (t) => ({ t, kind: 'layout', left: 0, top, width: cellPx * 5.25, height: cellPx * 4.25,
    boardWidth: 5, boardHeight: 4, cellSize: cellPx });
  const events = [layout(1)];
  moves.forEach(([kind, x, y, t], i) => {
    if (i === scrollBefore) {
      top -= 30;
      events.push(layout(t - 10));
    }
    if (i === zoomBefore && !zoomSameMs) {
      cellPx = zoomCell;
      events.push(layout(t - 10));
    }
    const px = { x: (0.625 + x) * cellPx, y: top + (0.625 + y) * cellPx, index: cell(x, y) };
    if (kind === 'right') events.push({ t, kind: 'rdown', ...px });
    else {
      events.push({ t, kind: 'ldown', ...px });
      events.push({ t: t + 60, kind: 'lup', ...px });
    }
    if (i === zoomBefore && zoomSameMs) {
      cellPx = zoomCell;
      events.push(layout(t));
    }
  });
  return { events, finalBoard };
}
const winMoves = [
  ['left', 0, 0, 1000], // first reveal
  ['right', 2, 2, 1400], // flag a mine the 1 at (1,1) proves
  ['right', 4, 0, 1700], // flag a mine no single number proves
  ['left', 3, 1, 2000], // chord the 2: opens three cells
  ['left', 2, 3, 2500], // reveal a cell the satisfied 1 at (1,2) proves safe
  ['right', 4, 3, 2900], // flag the last mine
  ['left', 4, 2, 3200], // chord the 1: opens the last cell
];

console.log('presses of releases');
{
  // A left press ended by a release no page saw or one Scan shield refused
  // is no later release's press: that release has none.
  const source = fs.readFileSync(path.join(__dirname, '../switch-cost.js'), 'utf8');
  const start = source.indexOf('function switchCostPresses(');
  const end = source.indexOf('\n}\n', start) + 2;
  const switchCostPresses = new Function(source.slice(start, end) + '\nreturn switchCostPresses;')();
  const down = { t: 100, kind: 'ldown', index: 4 };
  const orphan = { t: 300, kind: 'lup', index: 4 };
  for (const kind of ['left-release-unseen', 'left-release-refused']) {
    const events = [down, { t: 200, kind, index: 4 }, orphan];
    check(`a release after ${kind} has no press`, switchCostPresses({ events }, [orphan])[0] === null);
  }
  const paired = { t: 200, kind: 'lup', index: 4 };
  check('a release takes its own press', switchCostPresses({ events: [down, paired] }, [paired])[0] === down);
}

console.log('transitions of a hand-built win');
{
  const result = SwitchCost.gameRows(gameTrace(winMoves), 'win', board, deps);
  check('replays and measures', result.status === 'measured');
  const rows = result.rows;
  check('five transitions: the first reveal starts none', rows.length === 5);
  const kinds = rows.map((r) => r.prev + '>' + r.next).join(',');
  check('transition kinds: ' + kinds, kinds === 'flag>flag,flag>chord,chord>reveal,reveal>flag,flag>chord');
  check('press to press, the left press standing for a left move',
    JSON.stringify(rows.map((r) => r.intervalMs)) === JSON.stringify([300, 300, 500, 400, 300]));
  check('button switches', JSON.stringify(rows.map((r) => r.switched)) === JSON.stringify([false, true, false, true, true]));
  check('same button, other move: chord then reveal only',
    JSON.stringify(rows.map((r) => r.leftMoveChanged)) === JSON.stringify([false, false, true, false, false]));
  check('Fitts index from press positions in cells',
    close(rows[0].fitts, Math.log2(1 + 2 * Math.SQRT2)) && close(rows[1].fitts, Math.log2(1 + Math.SQRT2))
    && close(rows[2].fitts, Math.log2(1 + Math.sqrt(5))) && close(rows[3].fitts, Math.log2(3)) && close(rows[4].fitts, 1));
  check('cells the previous move opened', JSON.stringify(rows.map((r) => r.openedByPrevious)) === JSON.stringify([0, 0, 3, 1, 0])
    && rows.every((r) => r.previousOpenedEmpty === false));
  check('board progress before the next move',
    [12, 12, 15, 16, 16].every((open, i) => close(rows[i].progress, open / 17)));
  check('single-number logic offered: not the unprovable flags; every chord; the proven reveal',
    JSON.stringify(rows.map((r) => r.offered)) === JSON.stringify([false, true, true, false, true]));
  check('what the board offered before the second flag: 3 chordable numbers, 2 safe cells, no forced mine',
    rows[0].chordable === 3 && rows[0].safe === 2 && rows[0].mine === 0);
  check('before the first chord: 5 chordable numbers, 4 safe cells',
    rows[1].chordable === 5 && rows[1].safe === 4 && rows[1].mine === 0);
  check('Chebyshev cell distance recorded per transition',
    JSON.stringify(rows.map((r) => r.cellDistance)) === JSON.stringify([2, 1, 2, 2, 1]));
  const shortRows = SwitchCost.shortRangeRows(rows);
  check('shortRangeRows keeps only flag/chord pairs within ' + SwitchCost.MAX_CELLS + ' cells',
    shortRows.map((r) => r.prev + '>' + r.next).join(',') === 'flag>flag,flag>chord,flag>chord');
  check('shortRangeRows drops distances above ' + SwitchCost.MAX_CELLS,
    SwitchCost.shortRangeRows([{ prev: 'flag', next: 'chord', cellDistance: 3 }, { prev: 'flag', next: 'chord', cellDistance: 2 }]).length === 1);
  const noLayoutTrace = { ...gameTrace(winMoves), events: gameTrace(winMoves).events.filter((e) => e.kind !== 'layout') };
  check('trace without layout events returns no-layout safely',
    SwitchCost.gameRows(noLayoutTrace, 'win', board, deps).status === 'no-layout');
}

console.log('chain breaks, bounds, and a board that moved');
{
  const noop = [...winMoves.slice(0, 4), ['left', 0, 0, 2200], ...winMoves.slice(4)];
  const broken = SwitchCost.gameRows(gameTrace(noop), 'win', board, deps).rows;
  check('a no-op between two moves removes both of its transitions', broken.length === 4
    && broken.map((r) => r.prev + '>' + r.next).join(',') === 'flag>flag,flag>chord,reveal>flag,flag>chord');
  const slow = winMoves.map((move, i) => (i >= 4 ? [move[0], move[1], move[2], move[3] + 5000] : move));
  const bounded = SwitchCost.gameRows(gameTrace(slow), 'win', board, deps).rows;
  check('an interval over 5 s is not timed', bounded.length === 4 && !bounded.some((r) => r.intervalMs > 5000));
  const scrolled = SwitchCost.gameRows(gameTrace(winMoves, { scrollBefore: 6 }), 'win', board, deps).rows;
  check('across a board move the distance is taken between cells', close(scrolled[4].fitts, 1));
  const zoomed = SwitchCost.gameRows(gameTrace(winMoves, { zoomBefore: 5 }), 'win', board, deps).rows;
  check('a later zoom leaves earlier transitions on their own cell width',
    close(zoomed[0].fitts, Math.log2(1 + 2 * Math.SQRT2)) && close(zoomed[1].fitts, Math.log2(1 + Math.SQRT2))
    && close(zoomed[2].fitts, Math.log2(1 + Math.sqrt(5))));
  check('across a zoom the distance is taken between cells', close(zoomed[3].fitts, Math.log2(3)));
  check('after a zoom transitions use the new cell width', close(zoomed[4].fitts, 1));
  // Off-center click after zoom verifies pixel distance divides by the zoomed cell width (40 px), not cell centers.
  const zoomedOffCenter = gameTrace(winMoves, { zoomBefore: 5 });
  const lastDown = zoomedOffCenter.events.find((e) => e.kind === 'ldown' && e.t === 3200);
  lastDown.y += 10; // moves 0.25 of a 40 px cell closer to (4,3): 30 px / 40 px = 0.75 cells
  const zoomedOffRows = SwitchCost.gameRows(zoomedOffCenter, 'win', board, deps).rows;
  check('post-zoom off-center presses divide pixel travel by the zoomed cell width',
    close(zoomedOffRows[4].fitts, Math.log2(1 + 0.75)));
  // A zoom logged in the same millisecond after a press does not retroactively rescale that press's transition.
  const sameMsZoom = SwitchCost.gameRows(gameTrace(winMoves, { zoomBefore: 3, zoomSameMs: true }), 'win', board, deps).rows;
  check('a same-millisecond zoom after a press keeps the press under its own layout',
    close(sameMsZoom[1].fitts, Math.log2(1 + Math.SQRT2)) && close(sameMsZoom[2].fitts, Math.log2(1 + Math.sqrt(5))));
  // Non-centered press before same-ms zoom verifies sameGrid stayed true (pixel distance, not cell-center fallback).
  const sameMsOff = gameTrace(winMoves, { zoomBefore: 3, zoomSameMs: true });
  const chordDown = sameMsOff.events.find((e) => e.kind === 'ldown' && e.t === 2000);
  chordDown.x += 5; // +0.25 of a 20 px cell horizontally from (4,0)->(3,1): dx=-15 px, dy=+20 px -> 25 px / 20 px = 1.25 cells
  const sameMsOffRows = SwitchCost.gameRows(sameMsOff, 'win', board, deps).rows;
  check('same-millisecond post-press zoom preserves pre-zoom pixel measurement',
    close(sameMsOffRows[1].fitts, Math.log2(1 + 1.25)));
  const heldThroughStart = gameTrace(winMoves);
  heldThroughStart.events.splice(heldThroughStart.events.findIndex((e) => e.kind === 'ldown' && e.t === 2500), 1);
  const unpaired = SwitchCost.gameRows(heldThroughStart, 'win', board, deps).rows;
  check('a release without its press times neither of its transitions', unpaired.length === 3
    && unpaired.map((r) => r.prev + '>' + r.next).join(',') === 'flag>flag,flag>chord,flag>chord');
  check('a replay that does not reach the outcome is not measured',
    SwitchCost.gameRows(gameTrace(winMoves.slice(0, 5)), 'win', board, deps).status === 'diverged');
}

console.log('knots: patsy cr placement, near-equal values counted once');
{
  const values = [9, 0, 0.5, 1, 4, 9, 16, 4 + 1e-12];
  const four = SwitchCost.knots(values, 4);
  const three = SwitchCost.knots(values, 3);
  check('df 4 matches numpy: ' + four.join(', '), JSON.stringify(four) === JSON.stringify([0, 0.8333333333333335, 5.66666666666667, 16]));
  check('df 3 matches numpy: ' + three.join(', '), JSON.stringify(three) === JSON.stringify([0, 2.5, 16]));
  check('two distinct values still interpolate distinct inner knots, as in patsy; the maximum bounds them',
    JSON.stringify(SwitchCost.knots([1, 1, 2, 2 + 1e-12], 4))
      === JSON.stringify([1, 1.3333333333333335, 1.6666666666666667, 2.000000000001]));
  check('one distinct value gives no knots', SwitchCost.knots([3, 3, 3 + 1e-12], 4) === null);
}

console.log('a game\'s cost: its switches priced at a pool\'s estimate');
{
  const rows = [
    { intervalMs: 400, switched: true }, { intervalMs: 300, switched: false },
    { intervalMs: 600, switched: true }, { intervalMs: 250, switched: false },
  ];
  const beta = Math.log(1.25);
  check('each switched interval less the interval without the switch, interval / e^beta: 1000 ms switched at +25% added 200 ms',
    close(SwitchCost.timeMs(rows, beta), 200, 1e-9));
  check('no switches add nothing', SwitchCost.timeMs(rows.filter((r) => !r.switched), beta) === 0);
  const measured = { status: 'measured', beta };
  check('a game: its transitions, switches, and their cost at a measured estimate',
    JSON.stringify(SwitchCost.game(rows, measured)) === JSON.stringify({ transitions: 4, switches: 2, costMs: SwitchCost.timeMs(rows, beta) }));
  check('a game without a measured estimate: the counts only',
    JSON.stringify(SwitchCost.game(rows, { status: 'too-few-games' })) === JSON.stringify({ transitions: 4, switches: 2 }));
  const games = [
    { key: '9x9/10@standard', rows: [{ intervalMs: 500, switched: true }] },
    { key: '9x9/10@standard', rows: [{ intervalMs: 1500, switched: true }, { intervalMs: 900, switched: false }] },
    { key: '30x16/99@standard', rows: [{ intervalMs: 5000, switched: true }] },
  ];
  const perGame = SwitchCost.perGame(games, measured);
  check('per board: the games of that board and their mean cost at the pool\'s estimate',
    perGame['9x9/10@standard'].games === 2 && close(perGame['9x9/10@standard'].meanMs, 200, 1e-9)
      && perGame['30x16/99@standard'].games === 1 && close(perGame['30x16/99@standard'].meanMs, 1000, 1e-9)
      && Object.keys(perGame).length === 2);
  check('no per-game cost without a measured estimate', SwitchCost.perGame(games, { status: 'not-measurable' }) === null);
}

const fixture = switchCostFixtureGames();
const measured = fixture.map((game) => ({ endedAt: game.record.endedAt,
  rows: SwitchCost.gameRows(game.trace, game.record.outcome, SwitchCost.KEYS[game.key], deps).rows }));

console.log('fit: the independent Python reference on the synthetic fixture');
(async () => {
  const newestFirst = [...measured].reverse();
  const window = (await SwitchCost.windows(newestFirst, (game) => game)).latest;
  const fit = SwitchCost.fit(window);
  const reference = JSON.parse(fs.readFileSync(path.join(__dirname, 'switch-cost-reference.json'), 'utf8'));
  check('same games, transitions, and identified columns',
    fit.games === reference.games && fit.transitions === reference.transitions && fit.columns === reference.columns);
  for (const field of ['beta', 'se', 'percent', 'percentLow', 'percentHigh', 'medianSwitchMs', 'msPerSwitch', 'switchShare']) {
    check(field + ' ' + fit[field] + ' matches ' + reference[field], close(fit[field], reference[field], 1e-9));
  }
  const planted = 100 * Math.expm1(PLANTED.switch);
  check('the 95% interval covers the planted +' + planted.toFixed(2) + '%',
    fit.percentLow < planted && planted < fit.percentHigh);
  check('msPerSwitch interval is ordered around msPerSwitch',
    fit.msPerSwitchLow < fit.msPerSwitch && fit.msPerSwitch < fit.msPerSwitchHigh);

  console.log('short-range flag/chord fit and two-sample comparison');
  const shortGames = window.map((game) => ({ ...game, rows: SwitchCost.shortRangeRows(game.rows) }))
    .filter((game) => game.rows.length > 0);
  const shortFit = SwitchCost.fit(shortGames);
  check('short-range fit is measured on fixture', shortFit.status === 'measured');
  check('short-range 95% interval covers the planted +' + planted.toFixed(2) + '%',
    shortFit.percentLow < planted && planted < shortFit.percentHigh);
  check('short-range msPerSwitch interval is ordered',
    shortFit.msPerSwitchLow < shortFit.msPerSwitch && shortFit.msPerSwitch < shortFit.msPerSwitchHigh);
  check('compare returns not-comparable when a pool is not measured',
    SwitchCost.compare(shortFit, { status: 'too-few-games' }).status === 'not-comparable');
  const sameCompare = SwitchCost.compare(shortFit, shortFit);
  check('identical fits compare as unchanged',
    sameCompare.status === 'compared' && sameCompare.changed === false && sameCompare.direction === 'unchanged');
  // A pooled fit as SwitchCost.fit reports it, for a given estimate and
  // median switched gap.
  const fitOf = (beta, se, medianSwitchMs) => ({ status: 'measured', beta, se, medianSwitchMs,
    percent: 100 * Math.expm1(beta), msPerSwitch: medianSwitchMs * -Math.expm1(-beta) });
  // Every reported change is a function of deltaBeta, so it agrees with the
  // test whatever each window's median switched gap does.
  const agrees = (c) => c.status === 'compared'
    && close(c.factorChangePercent, 100 * Math.expm1(c.deltaBeta), 1e-9)
    && close(c.factorChangePercentLow, 100 * Math.expm1(c.lowBeta), 1e-9)
    && close(c.factorChangePercentHigh, 100 * Math.expm1(c.highBeta), 1e-9)
    && c.factorChangePercentLow < c.factorChangePercent && c.factorChangePercent < c.factorChangePercentHigh
    && c.changed === (c.factorChangePercentLow > 0 || c.factorChangePercentHigh < 0)
    && c.direction === (!c.changed ? 'unchanged' : c.factorChangePercent < 0 ? 'lower' : 'higher')
    && !('deltaMs' in c) && !('deltaPercent' in c);
  const lowerCompare = SwitchCost.compare(fitOf(0.04, 0.01, 250), fitOf(0.14, 0.01, 250));
  check('meaningfully lower switch cost compares as lower',
    agrees(lowerCompare) && lowerCompare.direction === 'lower' && close(lowerCompare.factorChangePercent, 100 * Math.expm1(-0.1), 1e-9));
  const higherCompare = SwitchCost.compare(fitOf(0.16, 0.01, 250), fitOf(0.05, 0.01, 250));
  check('meaningfully higher switch cost compares as higher',
    agrees(higherCompare) && higherCompare.direction === 'higher' && close(higherCompare.factorChangePercent, 100 * Math.expm1(0.11), 1e-9));
  // The median switched gap moving the other way: extra ms per switch moves
  // against the test, and the comparison still follows the test.
  const lowerLongerGap = [fitOf(0.05, 0.01, 600), fitOf(0.15, 0.01, 150)];
  check('lower switch cost with a longer median gap: ms rose, compares as lower',
    lowerLongerGap[0].msPerSwitch > lowerLongerGap[1].msPerSwitch
    && agrees(SwitchCost.compare(...lowerLongerGap)) && SwitchCost.compare(...lowerLongerGap).direction === 'lower');
  const higherShorterGap = [fitOf(0.15, 0.01, 150), fitOf(0.05, 0.01, 600)];
  check('higher switch cost with a shorter median gap: ms fell, compares as higher',
    higherShorterGap[0].msPerSwitch < higherShorterGap[1].msPerSwitch
    && agrees(SwitchCost.compare(...higherShorterGap)) && SwitchCost.compare(...higherShorterGap).direction === 'higher');
  const sameEffectNewGap = SwitchCost.compare(fitOf(0.1, 0.02, 400), fitOf(0.1, 0.02, 200));
  check('same switch effect with a longer median gap compares as unchanged',
    agrees(sameEffectNewGap) && sameEffectNewGap.direction === 'unchanged' && sameEffectNewGap.factorChangePercent === 0);
  check('the real fixture fits compare consistently', agrees(sameCompare));
  const throwsCompare = (latest, earlier) => {
    try { SwitchCost.compare(latest, earlier); return false; } catch (_) { return true; }
  };
  check('compare rejects overflowed factorChangePercent', throwsCompare(fitOf(1000, 0.01, 250), fitOf(0, 0.01, 250)));
  const tinyCompare = SwitchCost.compare(fitOf(1e-104, 0, 250), fitOf(0, 0, 250));
  check('compare keeps tiny finite nonzero differences finite and directional',
    tinyCompare.status === 'compared' && tinyCompare.changed === true && tinyCompare.direction === 'higher'
    && tinyCompare.factorChangePercent === 1e-102 && tinyCompare.factorChangePercentLow === 1e-102);

  console.log('windows: the latest games first, then the earlier as many, only games with a timed transition');
  const loads = [];
  const candidates = Array.from({ length: 3 * SwitchCost.WINDOW_GAMES }, (_, i) => i);
  const gameOf = (i) => {
    loads.push(i);
    if (i % 7 === 3) return null;
    return { endedAt: i, rows: i % 11 === 5 ? [] : [{}] };
  };
  const { latest, earlier } = await SwitchCost.windows(candidates, gameOf);
  check('both windows fill to ' + SwitchCost.WINDOW_GAMES,
    latest.length === SwitchCost.WINDOW_GAMES && earlier.length === SwitchCost.WINDOW_GAMES);
  check('the earlier window starts right after the latest one',
    candidates.slice(latest.at(-1).endedAt + 1, earlier[0].endedAt).every((i) => i % 7 === 3 || i % 11 === 5));
  check('games without a saved trace or transition are skipped',
    [...latest, ...earlier].every((g) => g.endedAt % 7 !== 3 && g.endedAt % 11 !== 5));
  check('no game past the earlier window is loaded', loads.at(-1) === earlier.at(-1).endedAt);
  const short = await SwitchCost.windows(candidates.slice(0, SwitchCost.WINDOW_GAMES + 40), (i) => ({ endedAt: i, rows: [{}] }));
  check('a history of ' + (SwitchCost.WINDOW_GAMES + 40) + ' games fills the latest window and leaves 40 earlier',
    short.latest.length === SwitchCost.WINDOW_GAMES && short.earlier.length === 40);

  console.log('since: the session window, newest first, however many games');
  const total = 2 * SwitchCost.WINDOW_GAMES;
  const sessionCandidates = Array.from({ length: total }, (_, i) => ({ endedAt: total - i }));
  const fromMs = total / 4 + 1;
  const sessionLoads = [];
  const sessionGame = (candidate) => {
    sessionLoads.push(candidate.endedAt);
    if (candidate.endedAt % 7 === 3) return null;
    return { endedAt: candidate.endedAt, rows: candidate.endedAt % 11 === 5 ? [] : [{}] };
  };
  const session = await SwitchCost.since(sessionCandidates, fromMs, sessionGame);
  const inSession = sessionCandidates.filter((c) => c.endedAt >= fromMs && c.endedAt % 7 !== 3 && c.endedAt % 11 !== 5);
  check('every game with a transition since the start, past the ' + SwitchCost.WINDOW_GAMES + '-game window ('
    + session.length + ')', session.length > SwitchCost.WINDOW_GAMES && session.length === inSession.length
      && session.every((game, i) => game.endedAt === inSession[i].endedAt));
  check('the start is inclusive', session.at(-1).endedAt === fromMs);
  check('no game that ended before the start is loaded',
    sessionLoads.length === total - fromMs + 1 && sessionLoads.every((endedAt) => endedAt >= fromMs));
  sessionLoads.length = 0;
  check('a window after every game is empty and loads nothing',
    (await SwitchCost.since(sessionCandidates, total + 1, sessionGame)).length === 0 && sessionLoads.length === 0);

  const few = SwitchCost.fit(window.slice(0, SwitchCost.MIN_GAMES - 1));
  check('under ' + SwitchCost.MIN_GAMES + ' games: too few games, counted',
    few.status === 'too-few-games' && few.games === SwitchCost.MIN_GAMES - 1 && few.percent === undefined);
  check('no games at all', SwitchCost.fit([]).status === 'too-few-games');

  console.log(failures === 0 ? '\nall tests passed' : '\n' + failures + ' FAILED');
  process.exit(failures === 0 ? 0 : 1);
})();
