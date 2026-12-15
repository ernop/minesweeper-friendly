'use strict';
// board-grid.js: the cell grid inside a recorded layout. Browsers draw the
// eighth-of-a-cell bevel rounded down to whole device pixels, so for every
// cell size the game offers, each standard board, and pixel ratios from
// zoomed out to high density, the grid found must be the one drawn: the
// whole-pixel cell and the left edge after the rounded border. Layout shapes
// from recorded games pass, and layouts no board draws are refused.
//
// Usage: node tests/board-grid-test.js

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const BoardGrid = require('../board-grid.js');
const settingsSource = fs.readFileSync(path.join(__dirname, '../settings-core.js'), 'utf8');
const CELL_SIZE_CHOICES = vm.runInNewContext(settingsSource.match(/const CELL_SIZE_CHOICES = (\[[^\]]*\]);/)[1]);
const BOARDS = [[9, 9], [16, 16], [30, 16]];
const RATIOS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.33, 1.5, 1.75, 2, 2.5, 3];

let checks = 0;
for (const cell of CELL_SIZE_CHOICES) {
  for (const [columns, rows] of BOARDS) {
    for (const ratio of RATIOS) {
      const border = Math.max(1, Math.floor(cell / 8 * ratio)) / ratio;
      const layout = { left: 17.5, top: 40.25, width: columns * cell + 2 * border,
        height: rows * cell + 2 * border, boardWidth: columns, boardHeight: rows };
      const grid = BoardGrid.cellGrid(layout);
      assert.equal(grid.cellW, cell, `${cell} px cells, ${columns}x${rows}, ratio ${ratio}`);
      assert.equal(grid.cellH, cell);
      assert.ok(Math.abs(grid.left - (17.5 + border)) < 1e-9 && Math.abs(grid.top - (40.25 + border)) < 1e-9);
      checks++;
    }
  }
}

// Shapes recorded in real games: an exact eighth, a border rounded at a
// zoom (4.667 px around 40 px cells), and one 1 px short (2.5 around 28).
for (const [width, height, columns, rows, cell, border] of [
  [296, 296, 9, 9, 32, 4],
  [1209.3333740234375, 649.3333740234375, 30, 16, 40, 4.66668701171875],
  [257, 257, 9, 9, 28, 2.5],
  [1088, 584, 30, 16, 36, 4],
]) {
  const grid = BoardGrid.cellGrid({ left: 0, top: 0, width, height, boardWidth: columns, boardHeight: rows });
  assert.equal(grid.cellW, cell);
  assert.ok(Math.abs(grid.left - border) < 1e-6);
  checks++;
}

// No drawn board leaves no border, a border wider than an eighth, or
// different borders across and down.
for (const [label, width, height] of [
  ['no bevel', 288, 288],
  ['a border past an eighth', 298, 298],
  ['different borders across and down', 296, 294],
]) {
  assert.throws(() => BoardGrid.cellGrid({ left: 0, top: 0, width, height, boardWidth: 9, boardHeight: 9 }),
    /fits no whole-pixel 9 x 9 grid/, label);
  checks++;
}
console.log(`board-grid: ${checks} layouts found or refused as drawn`);
