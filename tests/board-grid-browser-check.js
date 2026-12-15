'use strict';
// board-grid.js against the board the browser draws: for every cell size
// the game offers, at pixel ratios 1, 1.5 and 2, the grid it finds in the
// rect a layout event records (#board's border box) must put the first
// square where the browser drew it and keep the drawn pitch. The bevel is an
// eighth of a cell, which browsers round to whole device pixels.
//
//   node tests/board-grid-browser-check.js <playwright-core> <chromium|firefox> <browser executable>
const assert = require('node:assert/strict');

const [playwrightPath, engine, executablePath] = process.argv.slice(2);
if (!['chromium', 'firefox'].includes(engine) || !executablePath) {
  throw new Error('usage: node tests/board-grid-browser-check.js <playwright-core> <chromium|firefox> <browser executable>');
}
const origin = 'http://127.0.0.1:8099/';
const TOLERANCE_PX = 1e-3;

(async () => {
  const browser = await require(playwrightPath)[engine].launch({ executablePath, headless: true });
  let layouts = 0;
  try {
    for (const ratio of [1, 1.5, 2]) {
      const context = await browser.newContext({ deviceScaleFactor: ratio, viewport: { width: 1400, height: 1000 } });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(origin + 'index.html');
      await page.waitForSelector('#board > *');
      const rows = await page.evaluate(async (choices) => {
        const out = [];
        for (const cell of choices) {
          document.documentElement.style.setProperty('--cell-size', cell + 'px');
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const board = document.getElementById('board');
          const rect = board.getBoundingClientRect();
          const columns = Number(getComputedStyle(board).getPropertyValue('--board-width'));
          const squares = board.children;
          const first = squares[0].getBoundingClientRect();
          const lastInRow = squares[columns - 1].getBoundingClientRect();
          const grid = BoardGrid.cellGrid({ left: rect.left, top: rect.top, width: rect.width, height: rect.height,
            boardWidth: columns, boardHeight: squares.length / columns });
          out.push({ cell, grid, firstLeft: first.left, firstTop: first.top,
            pitch: (lastInRow.left - first.left) / (columns - 1) });
        }
        return out;
      }, await page.evaluate(() => CELL_SIZE_CHOICES));
      for (const row of rows) {
        const where = `${engine} ratio ${ratio}, ${row.cell} px cells`;
        assert.ok(Math.abs(row.grid.left - row.firstLeft) < TOLERANCE_PX, where + ': grid left ' + row.grid.left + ' vs ' + row.firstLeft);
        assert.ok(Math.abs(row.grid.top - row.firstTop) < TOLERANCE_PX, where + ': grid top');
        assert.ok(Math.abs(row.grid.cellW - row.pitch) < TOLERANCE_PX, where + ': pitch ' + row.grid.cellW + ' vs ' + row.pitch);
        layouts++;
      }
      assert.deepEqual(errors, []);
      await context.close();
    }
  } finally {
    await browser.close();
  }
  console.log(`board grid (${engine}): ${layouts} drawn boards match the grid found in their layout rect`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
