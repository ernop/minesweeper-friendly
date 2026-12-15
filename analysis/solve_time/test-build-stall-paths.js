#!/usr/bin/env node
// Tests for build-stall-paths.js's cursor paths on hand-built traces.
// Usage: node analysis/solve_time/test-build-stall-paths.js
'use strict';

const assert = require('assert');
const path = require('path');
const bs = require(path.join(__dirname, 'build-stalls.js'));
const bp = require(path.join(__dirname, 'build-stall-paths.js'));

bs.loadModules();
const B = MIND_MAP_BOARD_BORDER_CELLS; // eslint-disable-line no-undef
const board = { width: 4, height: 3, mines: 2 };
const CELL = 10;
const layout = (t, left) => ({ kind: 'layout', t, left, top: 0, width: (board.width + 2 * B) * CELL,
  height: (board.height + 2 * B) * CELL, boardWidth: board.width, boardHeight: board.height });
const at = (cx, cy) => [(cx + B) * CELL, (cy + B) * CELL];
const trace = (events, samples) => ({ endedAt: 1, events, sampleT: samples.map((s) => s[0]),
  sampleX: samples.map((s) => s[1][0]), sampleY: samples.map((s) => s[1][1]) });
const close = (got, want) => {
  assert.strictEqual(got.length, want.length, JSON.stringify(got));
  got.forEach((p, i) => p.forEach((v, j) => assert.ok(Math.abs(v - want[i][j]) < 1e-9, JSON.stringify([got, want]))));
};

// The position at the start comes from the last sample before it; samples
// at or after the end are left out; positions are in cell units.
{
  const tr = trace([layout(0, 0)], [[0, at(1.5, 1.5)], [500, at(2.5, 0.5)], [900, at(3.5, 2.5)], [1000, at(0.5, 0.5)]]);
  const layouts = mindMapLayoutsOf(tr, board); // eslint-disable-line no-undef
  close(bp.cursorPath(tr, layouts, 100, 1000), [[100, 1.5, 1.5, 0], [500, 2.5, 0.5, 0], [900, 3.5, 2.5, 0]]);
  close(bp.cursorPath(tr, layouts, 500, 900), [[500, 2.5, 0.5, 0]]);
  assert.throws(() => bp.cursorPath(trace([layout(0, 0)], [[50, at(1, 1)]]), layouts, 10, 60),
    /no cursor sample at or before t=10/);
}

// A layout change moves the board under a still cursor: a point at that time.
{
  const tr = trace([layout(0, 0), layout(300, 2 * CELL)], [[0, at(1.5, 1.5)]]);
  close(bp.cursorPath(tr, mindMapLayoutsOf(tr, board), 100, 600), [[100, 1.5, 1.5, 0], [300, -0.5, 1.5, 1]]); // eslint-disable-line no-undef
  const late = trace([layout(200, 0)], [[0, at(1, 1)]]);
  assert.throws(() => bp.cursorPath(late, mindMapLayoutsOf(late, board), 100, 600), /no layout at t=100/); // eslint-disable-line no-undef
}

assert.strictEqual(bp.PATH_FLOOR_MS, 2000);
console.log('test-build-stall-paths: ok');
