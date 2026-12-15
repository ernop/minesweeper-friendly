#!/usr/bin/env node
// Tests for build-stalls.js's unfocused and off-board time on hand-built traces.
// Usage: node analysis/solve_time/test-build-stalls.js
'use strict';

const assert = require('assert');
const path = require('path');
const bs = require(path.join(__dirname, 'build-stalls.js'));

bs.loadModules();
const B = MIND_MAP_BOARD_BORDER_CELLS; // eslint-disable-line no-undef
const board = { width: 4, height: 3, mines: 2 };
const CELL = 10;
const layout = (t, left) => ({ kind: 'layout', t, left, top: 0, width: (board.width + 2 * B) * CELL,
  height: (board.height + 2 * B) * CELL, boardWidth: board.width, boardHeight: board.height });
const at = (cx, cy, left = 0) => [left + (cx + B) * CELL, (cy + B) * CELL];

function trace(events, samples, initial = { hasFocus: true, visibilityState: 'visible' }) {
  return { endedAt: 1, initialPageState: initial, events, sampleT: samples.map((s) => s[0]),
    sampleX: samples.map((s) => s[1][0]), sampleY: samples.map((s) => s[1][1]) };
}

// Unfocused periods: blur, hide, and a page that starts or ends away.
{
  const ps = (t, hasFocus, visibilityState = 'visible') => ({ kind: 'page-state', t, hasFocus, visibilityState });
  const tr = trace([ps(100, false), ps(250, true), ps(400, true, 'hidden'), ps(450, true)], [[0, at(1, 1)]]);
  assert.deepStrictEqual(bs.unfocusedPeriods(tr), [[100, 250], [400, 450]]);
  assert.strictEqual(bs.overlapMs(bs.unfocusedPeriods(tr), 200, 420), 50 + 20);
  const away = trace([ps(300, true), ps(500, false)], [[0, at(1, 1)]], { hasFocus: false, visibilityState: 'visible' });
  assert.deepStrictEqual(bs.unfocusedPeriods(away), [[-Infinity, 300], [500, Infinity]]);
  assert.strictEqual(bs.overlapMs(bs.unfocusedPeriods(away), 0, 1000), 300 + 500);
  assert.throws(() => bs.unfocusedPeriods({ endedAt: 9, events: [] }), /no initialPageState/);
}

// Off-board time: the last sample's square decides; unfocused time is left
// out; the layout in force at the sample maps it.
{
  const samples = [[0, at(1, 1)], [100, at(-0.5, 1)], [300, at(2, 2)], [400, at(4.2, 0)], [700, at(3.9, 2.9)]];
  const tr = trace([layout(0, 0)], samples);
  const layouts = mindMapLayoutsOf(tr, board); // eslint-disable-line no-undef
  const none = [];
  assert.strictEqual(bs.offBoardMs(tr, layouts, board, none, 0, 1000), 200 + 300);
  assert.strictEqual(bs.offBoardMs(tr, layouts, board, none, 150, 450), 150 + 50);
  assert.strictEqual(bs.offBoardMs(tr, layouts, board, [[120, 220]], 0, 1000), 200 - 100 + 300);
  assert.strictEqual(bs.offBoardMs(tr, layouts, board, none, 700, 900), 0);
  assert.throws(() => bs.offBoardMs(trace([layout(0, 0)], [[50, at(1, 1)]]), layouts, board, none, 10, 60),
    /no cursor sample at or before t=10/);
  // The board moved right by 3 squares at t=250: the same point is now off it.
  const moved = trace([layout(0, 0), layout(250, 3 * CELL)], [[0, at(1, 1)], [300, at(1, 1)]]);
  assert.strictEqual(bs.offBoardMs(moved, mindMapLayoutsOf(moved, board), board, none, 0, 500), 200); // eslint-disable-line no-undef
}

// A capture-version-0 trace (no initialPageState) is marked, not replayed.
assert.deepStrictEqual(bs.buildGame({ endedAt: 3, events: [] }, board, {}), { status: bs.NO_PAGE_STATE, rows: [], gaps: [] });

console.log('test-build-stalls: ok');
