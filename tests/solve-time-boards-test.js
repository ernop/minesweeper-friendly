'use strict';

// Known answers for analysis/solve_time/build-boards.js: board features and
// the canonical logic solve (cells first proven per proof level, forced
// guesses) on hand-solved tiny boards.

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
assert.strictEqual(Boards.LONG_GAP_FLOOR_MS, 1000);

console.log('solve-time-boards-test: ok');
