'use strict';

// Known answers for analysis/solve_time/build-boards.js (board features and
// the canonical logic solve: cells first proven per proof level, forced
// guesses) and build-progress.js (remaining 3BV through a win) on
// hand-solved tiny boards.

const assert = require('assert');
const path = require('path');
const Boards = require(path.join(__dirname, '..', 'analysis', 'solve_time', 'build-boards.js'));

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
  require(path.join(__dirname, '..', 'reference', 'board-metric-calculators.js')).boardOf(['..', '.*']), 0);
assert.strictEqual(corner.guesses, 2);
assert.strictEqual(corner.rounds, 2);
assert.deepStrictEqual(corner.safeByLevel, { counting: 0, overlap: 0, allNumbers: 0, mineTotal: 0 });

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
assert.deepStrictEqual(Progress.progressOf(wallTrace, { width: 4, height: 4, mines: 4 }, wallMines, deps),
  [[0, 4, 8], [400, 3, 9], [1350, 2, 10], [2000, 1, 11], [2700, 0, 12]]);
assert.strictEqual(Boards.LONG_GAP_FLOOR_MS, 1000);

console.log('solve-time-boards-test: ok');
