'use strict';

// Known answers for analysis/mentation_eval/build-steps.js: candidate sets,
// deducible-since ages, press-to-press gaps, no-op counting, and unproven
// moves on a hand-built 9x9 game.

const assert = require('assert');
const path = require('path');
const Steps = require(path.join(__dirname, '..', 'analysis', 'mentation_eval', 'build-steps.js'));

const { deps } = Steps.loadModules();
const W = 9;
const at = (x, y) => y * W + x;
// A full mine wall in column 4 plus one mine at (8,0): the first reveal at
// (0,0) opens columns 0-3, whose numbers prove every wall cell a mine at the
// counting level; nothing right of the wall is provable.
const mines = new Set([0, 1, 2, 3, 4, 5, 6, 7, 8].map((y) => at(4, y)).concat([at(8, 0)]));
const trace = {
  mode: '9x9/10@standard',
  outcome: 'loss',
  endedAt: 1,
  finalBoard: { cells: Array.from({ length: 81 }, (_, i) => ({ mine: mines.has(i) })), hitIndices: [at(8, 0)] },
  events: [
    { t: 1000, kind: 'ldown', index: at(0, 0) },
    { t: 1060, kind: 'lup', index: at(0, 0) },
    { t: 1400, kind: 'rdown', index: at(4, 0) },
    { t: 1700, kind: 'rdown', index: at(4, 1) },
    { t: 1990, kind: 'ldown', index: at(0, 0) },
    { t: 2000, kind: 'lup', index: at(0, 0) },
    { t: 2500, kind: 'ldown', index: at(8, 0) },
    { t: 2570, kind: 'lup', index: at(8, 0) },
  ],
};

const result = Steps.buildGame(trace, Steps.BOARDS['9x9/10@standard'], deps);
assert.strictEqual(result.status, 'replayed');
assert.deepStrictEqual(result.rows.map((r) => r.k), [1, 2, 3], 'one row per effective move after the first reveal');

const [flag1, flag2, guess] = result.rows;
const wallFlags = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((y) => at(4, y));
assert.deepStrictEqual(flag1.cands.map((c) => c[0]).sort((a, b) => a - b), wallFlags, 'every wall cell is a flag candidate');
assert(flag1.cands.every((c) => c[1] === Steps.KIND_CODE.flag && c[2] === 0 && c[3] === Steps.LEVEL_CODE.counting),
  'freshly proven counting flags have age 0');
assert.strictEqual(flag1.cands[flag1.target][0], at(4, 0), 'target points at the actual flag');
assert.strictEqual(flag1.gapMs, 400, 'press-to-press: ldown of the first reveal to rdown of the flag');
assert.strictEqual(flag1.techId, 'flag-exh-1-3');

assert.strictEqual(flag2.cands.length, 8, 'the placed flag leaves the candidate set');
assert.strictEqual(flag2.cands[flag2.target][2], 1, 'proven one move earlier: age 1');
assert.strictEqual(flag2.gapMs, 300);

assert.strictEqual(guess.target, -1, 'a cell no clue proves is not a candidate');
assert.strictEqual(guess.tier, 'guess');
assert.strictEqual(guess.noopsBefore, 1, 'the click on a blank counts as a no-op before the move');
assert.strictEqual(guess.gapMs, 800, 'press-to-press skips the no-op: flag rdown to the guess ldown');
assert.strictEqual(guess.pointer, null, 'no pointer samples, no pointer annotation');

console.log('mentation-eval-test: ok');
