'use strict';

// The board's cell grid inside a recorded layout. Layout events measure
// #board's border box: the grid plus a bevel border of --bevel-size, an
// eighth of a cell (style.css), which browsers draw rounded to whole device
// pixels and at least one: 2.5 to 3.5 px for 28 px cells across zoom levels,
// and 4 px for 16 px cells at a quarter of a pixel per CSS pixel. An exact
// eighth would misplace the grid by up to 0.035 of a square in recorded
// games. With the cell size the grid is drawn at, the rest of the width is
// the two borders, and the height must leave the same border.
//
// Layouts recorded before trace capture version 4 (2026-12-15) carry no
// cellSize. Cell sizes are whole CSS pixels (CELL_SIZE_CHOICES in
// settings-core.js), so for them the nearest whole number to
// width / (columns + 1/4) is the cell size when the border lies within an
// eighth of a cell; a cell one pixel off would leave half a column more or
// less, so a border outside (0, an eighth] refuses the layout rather than
// misplace it. Every layout on record (9,522) fits.
const BOARD_GRID_BORDER_TOLERANCE_PX = 1e-3;

function boardCellGrid(layout) {
  const recorded = layout.cellSize !== undefined;
  const cell = recorded ? layout.cellSize : Math.round(layout.width / (layout.boardWidth + 0.25));
  const borderX = (layout.width - layout.boardWidth * cell) / 2;
  const borderY = (layout.height - layout.boardHeight * cell) / 2;
  if (!(cell > 0) || Math.abs(borderX - borderY) > BOARD_GRID_BORDER_TOLERANCE_PX || !(borderX > 0)
      || (!recorded && borderX > cell / 8 + BOARD_GRID_BORDER_TOLERANCE_PX)) {
    throw new Error('board layout ' + layout.width + ' x ' + layout.height + ' px fits no '
      + (recorded ? cell + ' px' : 'whole-pixel') + ' ' + layout.boardWidth + ' x ' + layout.boardHeight
      + ' grid inside a bevel');
  }
  return { left: layout.left + borderX, top: layout.top + borderY, cellW: cell, cellH: cell };
}

const BoardGrid = { cellGrid: boardCellGrid };

if (typeof module !== 'undefined' && module.exports) module.exports = BoardGrid;
