'use strict';
// board-grid.js: the cell grid inside a recorded layout. Browsers draw the
// eighth-of-a-cell bevel rounded down to whole device pixels, and at least
// one, so for every cell size the game offers, each standard board, and
// pixel ratios from a quarter to high density, the grid found from a layout
// that records its cell size must be the one drawn. Layouts recorded before
// the cell size was (capture version 3 and earlier) are inferred down to
// half a pixel per CSS pixel, every recorded shape included; below that an
// inference that could misplace the grid is refused, as is any layout no
// board draws.
//
// Usage: node tests/board-grid-test.js

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const BoardGrid = require('../board-grid.js');
const settingsSource = fs.readFileSync(path.join(__dirname, '../board-settings.js'), 'utf8');
const CELL_SIZE_CHOICES = vm.runInNewContext(settingsSource.match(/const CELL_SIZE_CHOICES = (\[[^\]]*\]);/)[1]);
const BOARDS = [[9, 9], [16, 16], [30, 16]];
const RATIOS = [0.25, 0.3, 0.33, 0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.33, 1.5, 1.75, 2, 2.5, 3];
const INFERRED_FROM_RATIO = 0.5;

let checks = 0;
for (const cell of CELL_SIZE_CHOICES) {
  for (const [columns, rows] of BOARDS) {
    for (const ratio of RATIOS) {
      const border = Math.max(1, Math.floor(cell / 8 * ratio)) / ratio;
      const drawn = { left: 17.5, top: 40.25, width: columns * cell + 2 * border,
        height: rows * cell + 2 * border, boardWidth: columns, boardHeight: rows };
      const layouts = ratio >= INFERRED_FROM_RATIO ? [{ ...drawn, cellSize: cell }, drawn] : [{ ...drawn, cellSize: cell }];
      for (const layout of layouts) {
        const grid = BoardGrid.cellGrid(layout);
        const where = `${cell} px cells, ${columns}x${rows}, ratio ${ratio}, cell size ${layout.cellSize === undefined ? 'inferred' : 'recorded'}`;
        assert.equal(grid.cellW, cell, where);
        assert.equal(grid.cellH, cell, where);
        assert.ok(Math.abs(grid.left - (17.5 + border)) < 1e-9 && Math.abs(grid.top - (40.25 + border)) < 1e-9, where);
        checks++;
      }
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

// No drawn board leaves no border or different borders across and down; an
// inferred cell size whose border passes an eighth is refused, as at a
// quarter of a pixel per CSS pixel (16 px cells in a 4 px bevel would read
// as a wider border, 56 px cells as 55 px), rather than misplacing the grid.
for (const [label, width, height, cellSize] of [
  ['no bevel', 288, 288, undefined],
  ['a border past an eighth', 298, 298, undefined],
  ['16 px cells at a quarter pixel, inferred', 152, 152, undefined],
  ['56 px cells at a quarter pixel, inferred', 512, 512, undefined],
  ['different borders across and down', 296, 294, undefined],
  ['different borders across and down, recorded', 296, 294, 32],
  ['a recorded cell size the rect cannot hold', 296, 296, 33],
]) {
  assert.throws(() => BoardGrid.cellGrid({ left: 0, top: 0, width, height, boardWidth: 9, boardHeight: 9, cellSize }),
    /fits no (whole-pixel|\d+ px) 9 x 9 grid/, label);
  checks++;
}
console.log(`board-grid: ${checks} layouts found or refused as drawn`);
