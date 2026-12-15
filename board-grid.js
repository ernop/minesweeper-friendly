'use strict';

// The board's cell grid inside a recorded layout. Layout events measure
// #board's border box: the grid plus a bevel border of --bevel-size, an
// eighth of a cell (style.css), which browsers draw rounded down to whole
// device pixels: 2.5 to 3.5 px for 28 px cells across zoom levels, so an
// exact eighth would misplace the grid by up to 0.035 of a square. Cell
// sizes are whole CSS pixels (CELL_SIZE_CHOICES in settings-core.js), and the
// rounding takes far less than a pixel per column from the width, so the
// nearest whole number to width / (columns + 1/4) is the cell size and the
// rest of the width is the two borders. The height must leave the same
// border, between 0 and an eighth of a cell; a cell size one pixel off would
// leave half a column or more, so any other layout is refused.
const BOARD_GRID_BORDER_TOLERANCE_PX = 1e-3;

function boardCellGrid(layout) {
  const cell = Math.round(layout.width / (layout.boardWidth + 0.25));
  const borderX = (layout.width - layout.boardWidth * cell) / 2;
  const borderY = (layout.height - layout.boardHeight * cell) / 2;
  if (!(cell > 0) || Math.abs(borderX - borderY) > BOARD_GRID_BORDER_TOLERANCE_PX
      || !(borderX > 0) || borderX > cell / 8 + BOARD_GRID_BORDER_TOLERANCE_PX) {
    throw new Error('board layout ' + layout.width + ' x ' + layout.height + ' px fits no whole-pixel '
      + layout.boardWidth + ' x ' + layout.boardHeight + ' grid inside a bevel');
  }
  return { left: layout.left + borderX, top: layout.top + borderY, cellW: cell, cellH: cell };
}

const BoardGrid = { cellGrid: boardCellGrid };

if (typeof module !== 'undefined' && module.exports) module.exports = BoardGrid;
