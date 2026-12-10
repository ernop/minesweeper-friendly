'use strict';

// Known answers for analysis/solve_time/build-boards.js (board features and
// the canonical logic solve: cells first proven per proof level, forced
// guesses) and build-progress.js (remaining 3BV through a win) on
// hand-solved tiny boards.

const assert = require('assert');
const path = require('path');
const Boards = require(path.join(__dirname, '..', 'analysis', 'solve_time', 'build-boards.js'));
const Calc = require(path.join(__dirname, '..', 'reference', 'board-metric-calculators.js'));

// 3x3, mine in the centre, first click on the top-left corner. The corner's
// 1 says one mine among its three covered neighbours; with one mine in
// total, the other five covered cells are safe at the mine-total level.
// Their 1s then pin the mine by counting and free the last two cells.
const center = [false, false, false, false, true, false, false, false, false];
const f = Boards.boardFeatures(center, 3, 3, 0);
assert.strictEqual(f.bv3, 8, 'no zeros: every safe cell is its own click');
assert.strictEqual(f.openings, 0);
assert.strictEqual(f.isolatedSafes, 8);
assert.deepStrictEqual(f.clueCounts, [0, 8, 0, 0, 0, 0, 0, 0, 0]);
assert.strictEqual(f.firstFloodCells, 1);
assert.deepStrictEqual(f.solve, {
  safeByLevel: { counting: 2, overlap: 0, allNumbers: 0, mineTotal: 5 },
  minesByLevel: { counting: 1, overlap: 0, allNumbers: 0, mineTotal: 0 },
  guesses: 0,
  rounds: 2,
});

// 2x2, mine bottom-right, first click top-left: its 1 leaves three equally
// possible cells, and the next clue still leaves two. Two forced guesses.
const corner = Boards.canonicalSolve(
  Calc.boardOf(['..', '.*']), 0);
assert.strictEqual(corner.guesses, 2);
assert.strictEqual(corner.rounds, 2);
assert.deepStrictEqual(corner.safeByLevel, { counting: 0, overlap: 0, allNumbers: 0, mineTotal: 0 });

// 3x2, mine top-left, only the bottom-left 1 open: one mine among its three
// covered neighbours and one mine in total leave the two right-column zeros
// safe by the mine total. Opening either floods the other; both still count.
assert.deepStrictEqual(Boards.logicSolveFrom(Calc.boardOf(['*..', '...']), [0, 0, 0, 1, 0, 0]),
  { safeByLevel: { counting: 0, overlap: 0, allNumbers: 0, mineTotal: 2 },
    minesByLevel: { counting: 0, overlap: 0, allNumbers: 0, mineTotal: 0 }, guesses: 0, rounds: 1 });

assert.throws(() => Boards.boardFeatures(center, 3, 3, 4), /first click on a mine/);

// Progress points (build-progress.js): 4x4 with column 2 all mines. The first
// click opens columns 0-1 (one opening); column 3 is four isolated numbers,
// so 3BV is 5. A point follows every input that opened cells, timed from the
// first reveal; the flag opens nothing and adds no point.
const Steps = require(path.join(__dirname, '..', 'analysis', 'mentation_eval', 'build-steps.js'));
const Progress = require(path.join(__dirname, '..', 'analysis', 'solve_time', 'build-progress.js'));
const { deps } = Steps.loadModules();
const wall = new Set([2, 6, 10, 14]);
const wallMines = Array.from({ length: 16 }, (_, i) => wall.has(i));
const wallTrace = {
  endedAt: 1,
  finalBoard: { cells: wallMines.map((mine) => ({ mine })) },
  events: [
    { t: 100, kind: 'lup', index: 0 },
    { t: 500, kind: 'lup', index: 3 },
    { t: 800, kind: 'rdown', index: 2 },
    { t: 1450, kind: 'lup', index: 7 },
    { t: 2100, kind: 'lup', index: 11 },
    { t: 2800, kind: 'lup', index: 15 },
  ],
};
const wallProgress = Progress.progressOf(wallTrace, { width: 4, height: 4, mines: 4 }, wallMines, deps);
assert.deepStrictEqual(wallProgress.points, [[0, 4, 8], [400, 3, 9], [1350, 2, 10], [2000, 1, 11], [2700, 0, 12]]);
assert.deepStrictEqual(Array.from(wallProgress.revealedAt[1]), [1, 1, 0, 1, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0]);

// Checkpoints on the same win. From the first reveal, every column-3 cell is
// safe only by the mine total (no open neighbour). After c4 r1 opens (40% of
// the 3BV done, 400 ms) its 2 frees c4 r2 by counting; c4 r3 and c4 r4 still
// need the mine total. The first point (0 ms) and the win are never
// checkpoints, so 0.85-0.95 (only reached at the win) are absent.
const wallBoard = Calc.boardOf(Boards.boardRows(wallMines, 4));
assert.deepStrictEqual(Boards.logicSolveFrom(wallBoard, wallProgress.revealedAt[0]).safeByLevel,
  { counting: 0, overlap: 0, allNumbers: 0, mineTotal: 4 });
const wallCheckpoints = Progress.checkpointsOf(wallProgress, 5, wallBoard);
assert.deepStrictEqual(wallCheckpoints.map((c) => c.f), Progress.CHECKPOINTS.slice(0, 16));
const at = (f) => wallCheckpoints.find((c) => c.f === f);
assert.deepStrictEqual(at(0.4), { f: 0.4, elapsedMs: 400, remaining3BV: 3, guesses: 0, hardSafe: 2, rounds: 1,
  spreadCells: Math.sqrt(2 / 3), clusters: 1 });
assert.deepStrictEqual(at(0.45), { f: 0.45, elapsedMs: 1350, remaining3BV: 2, guesses: 0, hardSafe: 1, rounds: 1,
  spreadCells: 0.5, clusters: 1 });
assert.deepStrictEqual(at(0.8), { f: 0.8, elapsedMs: 2000, remaining3BV: 1, guesses: 0, hardSafe: 0, rounds: 1,
  spreadCells: 0, clusters: 1 });

// Two covered pockets in opposite corners are two clusters; a 2x2 board with
// one mine left needs forced guesses (see the corner solve above).
const pockets = Calc.boardOf(['*..', '...', '..*']);
const pocketsOpen = Array.from({ length: 9 }, (_, i) => (i === 1 || i === 3 || i === 4 || i === 5 || i === 7 ? 1 : 0));
assert.strictEqual(Progress.remainingBoard(pockets, pocketsOpen).clusters, 2);
const cornerBoard = Calc.boardOf(['..', '.*']);
assert.strictEqual(Progress.remainingBoard(cornerBoard, [1, 0, 0, 0]).guesses, 2);
assert.strictEqual(Boards.LONG_GAP_FLOOR_MS, 1000);

console.log('solve-time-boards-test: ok');
