#!/usr/bin/env node
// Tests for build-stall-cursor.js on hand-built traces.
// Usage: node analysis/mentation_eval/test-build-stall-cursor.js
'use strict';

const assert = require('assert');
const path = require('path');
const bs = require(path.join(__dirname, '..', 'solve_time', 'build-stalls.js'));
const bc = require(path.join(__dirname, 'build-stall-cursor.js'));

bs.loadModules();
const B = MIND_MAP_BOARD_BORDER_CELLS; // eslint-disable-line no-undef
const board = { width: 6, height: 4, mines: 2 };
const CELL = 10;
const layout = (t) => ({ kind: 'layout', t, left: 0, top: 0, width: (board.width + 2 * B) * CELL,
  height: (board.height + 2 * B) * CELL, boardWidth: board.width, boardHeight: board.height });
const at = (cx, cy) => [(cx + B) * CELL, (cy + B) * CELL];
const trace = (events, samples) => ({ endedAt: 1, events, sampleT: samples.map((s) => s[0]),
  sampleX: samples.map((s) => s[1][0]), sampleY: samples.map((s) => s[1][1]) });

// The time to the first press strictly after t.
assert.strictEqual(bc.quietAfter([100, 2500, 9000], 100), 2400);
assert.strictEqual(bc.quietAfter([100, 2500, 9000], 0), 100);
assert.strictEqual(bc.quietAfter([100, 2500], 2500), Infinity);

// Over [1000, 3000): the cursor rests on square (1, 1) until 2400, then on
// (4, 2). Prediction at 3000 with the last second [2000, 3000) apart.
{
  const tr = trace([layout(0)], [[0, at(1.5, 1.5)], [2400, at(4.5, 2.5)]]);
  const layouts = mindMapLayoutsOf(tr, board); // eslint-disable-line no-undef
  const sq = (cx, cy) => cy * board.width + cx;
  const cut = bc.cutAt(tr, layouts, board, [], 1000, 2000, [sq(1, 1), sq(2, 2), sq(4, 2), sq(0, 3)]);
  const [T, unfocusedMs, offBoardMs, x, y, dwell] = cut;
  assert.deepStrictEqual([T, unfocusedMs, offBoardMs], [2000, 0, 0]);
  assert.ok(Math.abs(x - 4.5) < 1e-9 && Math.abs(y - 2.5) < 1e-9);
  // (1,1): 1000 ms early, 400 ms late. (2,2) is beside (1,1): the same. (4,2): 600 ms late.
  // (0,3) is two rows from (1,1) and far from (4,2): nothing.
  assert.deepStrictEqual(dwell, [[1000, 400], [1000, 400], [0, 600], [0, 0]]);
}

// Off-board and unfocused time inside the window.
{
  const tr = trace([layout(0)], [[0, at(1.5, 1.5)], [1500, at(-3, 1.5)], [2000, at(1.5, 1.5)]]);
  const layouts = mindMapLayoutsOf(tr, board); // eslint-disable-line no-undef
  const cut = bc.cutAt(tr, layouts, board, [[2200, 2700]], 1000, 2000, [7]);
  assert.strictEqual(cut[1], 500);
  assert.strictEqual(cut[2], 500);
}

assert.deepStrictEqual(bc.PREDICT_MS, [2000, 3000]);
assert.strictEqual(bc.PREDICT_FLOOR_MS, 2000);
console.log('test-build-stall-cursor: ok');
