'use strict';
// board-grid.js against the board the browser draws: for every cell size
// the game offers, at device scales 0.25 to 2, the grid it finds in the rect
// a layout event records (#board's border box) must put the first square
// where the browser drew it and keep the drawn pitch. A game in play changes
// zoom through the zoom control, and every layout its trace records maps to
// the drawn squares by its recorded cell size. The cell size inferred as for
// older traces must match or be refused, never misplace the grid, and from
// 0.5 up must match. The bevel is an eighth of a cell, which browsers round
// down to whole device pixels and up to at least one, as at real zoom; a
// context's emulated deviceScaleFactor rounds it to CSS pixels at every
// ratio, so each scale is a browser launched at that scale (Chromium draws
// 0.25 as 0.5).
//
//   node tests/board-grid-browser-check.js <playwright-core> <chromium|firefox> <browser executable>
const assert = require('node:assert/strict');

const [playwrightPath, engine, executablePath] = process.argv.slice(2);
if (!['chromium', 'firefox'].includes(engine) || !executablePath) {
  throw new Error('usage: node tests/board-grid-browser-check.js <playwright-core> <chromium|firefox> <browser executable>');
}
const { TEST_ORIGIN: origin, assertServesCheckout, confineToTestOrigin, gotoStored } = require('./test-origin.js');
const TOLERANCE_PX = 1e-3;

(async () => {
  await assertServesCheckout();
  const offOrigin = [];
  let layouts = 0;
  let refused = 0;
  let traces = 0;
  for (const ratio of [0.25, 0.5, 1, 1.5, 2]) {
    const browser = await require(playwrightPath)[engine].launch(engine === 'chromium'
      ? { executablePath, headless: true, args: ['--force-device-scale-factor=' + ratio] }
      : { executablePath, headless: true, firefoxUserPrefs: { 'layout.css.devPixelsPerPx': String(ratio) } });
    await confineToTestOrigin(browser, offOrigin);
    try {
      const page = await (await browser.newContext({ viewport: { width: 1400, height: 1000 } })).newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await gotoStored(page, origin + 'index.html');
      await page.waitForSelector('#board > *');
      // A game in play: each zoom chosen through the zoom control records a
      // layout with the cell size it is drawn at, and its grid is the drawn one.
      const square = await page.evaluate(() => {
        const r = document.querySelectorAll('#board .cell')[40].getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      await page.mouse.click(square.x, square.y);
      const traced = await page.evaluate(async (choices) => {
        const out = [];
        const select = document.getElementById('zoom-select');
        for (const cell of [...choices, choices[0]]) {
          select.value = String(cell);
          select.dispatchEvent(new Event('change'));
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const layout = trace.events.findLast((event) => event.kind === 'layout');
          const first = document.querySelector('#board .cell').getBoundingClientRect();
          out.push({ cell, state: gameState, recorded: layout.cellSize, grid: BoardGrid.cellGrid(layout),
            firstLeft: first.left, firstTop: first.top });
        }
        return out;
      }, await page.evaluate(() => CELL_SIZE_CHOICES));
      for (const row of traced) {
        const where = `${engine} ratio ${ratio}, zoom ${row.cell} px in play`;
        assert.equal(row.state, 'playing', where);
        assert.equal(row.recorded, row.cell, where + ': the traced layout records the cell size');
        assert.ok(Math.abs(row.grid.left - row.firstLeft) < TOLERANCE_PX
          && Math.abs(row.grid.top - row.firstTop) < TOLERANCE_PX, where + ': traced grid');
        traces++;
      }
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
          const layout = { left: rect.left, top: rect.top, width: rect.width, height: rect.height,
            boardWidth: columns, boardHeight: squares.length / columns };
          let inferred = null;
          try {
            inferred = BoardGrid.cellGrid(layout);
          } catch (error) {
            if (!/fits no whole-pixel/.test(error.message)) throw error;
          }
          for (const [form, grid] of [['recorded', BoardGrid.cellGrid({ ...layout, cellSize: cell })], ['inferred', inferred]]) {
            out.push({ cell, form, grid, firstLeft: first.left, firstTop: first.top,
              pitch: (lastInRow.left - first.left) / (columns - 1) });
          }
        }
        return out;
      }, await page.evaluate(() => CELL_SIZE_CHOICES));
      for (const row of rows) {
        const where = `${engine} ratio ${ratio}, ${row.cell} px cells, cell size ${row.form}`;
        if (row.grid === null) {
          assert.ok(ratio < 0.5, where + ': refused');
          refused++;
          continue;
        }
        assert.ok(Math.abs(row.grid.left - row.firstLeft) < TOLERANCE_PX, where + ': grid left ' + row.grid.left + ' vs ' + row.firstLeft);
        assert.ok(Math.abs(row.grid.top - row.firstTop) < TOLERANCE_PX, where + ': grid top');
        assert.ok(Math.abs(row.grid.cellW - row.pitch) < TOLERANCE_PX, where + ': pitch ' + row.grid.cellW + ' vs ' + row.pitch);
        layouts++;
      }
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  }
  assert.deepEqual(offOrigin, [], 'no request left the test origin');
  console.log(`board grid (${engine}): ${traces} zooms in play trace their cell size and drawn grid; `
    + `${layouts} grids found in drawn boards' rects match them (cell size recorded, or inferred); `
    + `${refused} inferred below scale 0.5 refused`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
