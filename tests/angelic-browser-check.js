'use strict';
// Angelic play on the permanent test origin in an isolated profile, by real
// mouse clicks on Expert: every click on a mined square the board has not
// proven opens that square; a chord over wrong flags either opens every
// square clear or dies on one square, a mine on the final board, after
// squares left clear, where a search over the raw numbers and the mine
// total (none of the solver code) finds no layout clearing them all. Fixed
// seeds make every game the same on each run. No page error may occur.
//
// Usage: node tests/angelic-browser-check.js PLAYWRIGHT_CORE_DIR chromium|firefox EXECUTABLE
const assert = require('node:assert/strict');

const [corePath, engine, executablePath] = process.argv.slice(2);
assert.ok(corePath && ['chromium', 'firefox'].includes(engine) && executablePath,
  'usage: node tests/angelic-browser-check.js PLAYWRIGHT_CORE_DIR chromium|firefox EXECUTABLE');
const playwright = require(corePath);

const { TEST_ORIGIN: ORIGIN, assertServesCheckout, confineToTestOrigin, gotoStored } = require('./test-origin.js');
// Each seed deals one game, played the same way in either engine (the plan
// takes squares in index order and every draw comes from the seed); the
// three reach 46 saves, 20 chords opened, and 3 chord deaths.
const SEEDS = ['ba39a64f3fef9d695027e938a233ffb9', 'fd642ca0e1710c5ddae33275524c235c',
  'fd5c6394f962ab1d10882a1df0ffad2d'];
const STEPS = 300;
const SEARCH_LIMIT = 5e6;

// Whether some layout puts no mine on `clear` and agrees with every revealed
// number and the mine total, by backtracking over every covered square some
// number touches (the chord's squares and those linked to them first), each
// number's mines and open squares kept as squares are set; the squares no
// number touches only have to hold the mines left.
function clearLayoutExists(view, clear) {
  const { width, height } = view;
  const around = (i) => {
    const out = [];
    const x = i % width;
    const y = (i - x) / width;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx;
        const ny = y + dy;
        if ((dx || dy) && nx >= 0 && ny >= 0 && nx < width && ny < height) out.push(ny * width + nx);
      }
    }
    return out;
  };
  const numbersOf = (square) => around(square).filter((n) => view.revealed[n]);
  const order = [];
  const placed = new Set();
  const walk = (start) => {
    const queue = [start];
    placed.add(start);
    for (let at = 0; at < queue.length; at++) {
      order.push(queue[at]);
      for (const n of numbersOf(queue[at])) {
        for (const m of around(n)) {
          if (!view.revealed[m] && !placed.has(m)) {
            placed.add(m);
            queue.push(m);
          }
        }
      }
    }
  };
  for (const square of clear) if (!placed.has(square) && numbersOf(square).length > 0) walk(square);
  const size = width * height;
  for (let i = 0; i < size; i++) if (!view.revealed[i] && !placed.has(i) && numbersOf(i).length > 0) walk(i);
  let sea = 0;
  for (let i = 0; i < size; i++) if (!view.revealed[i] && !placed.has(i) && !clear.has(i)) sea++;
  const mines = new Map();
  const open = new Map();
  for (const square of order) {
    for (const n of numbersOf(square)) {
      mines.set(n, 0);
      open.set(n, (open.get(n) || 0) + 1);
    }
  }
  const touching = order.map(numbersOf);
  let nodes = 0;
  const search = (k, placedMines) => {
    assert.ok(++nodes <= SEARCH_LIMIT, `clear-layout search passed ${SEARCH_LIMIT} nodes`);
    const left = view.mines - placedMines;
    if (left < 0 || left > order.length - k + sea) return false;
    if (k === order.length) return left <= sea;
    for (const value of clear.has(order[k]) ? [0] : [0, 1]) {
      let fits = true;
      for (const n of touching[k]) {
        mines.set(n, mines.get(n) + value);
        open.set(n, open.get(n) - 1);
        if (mines.get(n) > view.adjacent[n] || mines.get(n) + open.get(n) < view.adjacent[n]) fits = false;
      }
      const found = fits && search(k + 1, placedMines + value);
      for (const n of touching[k]) {
        mines.set(n, mines.get(n) - value);
        open.set(n, open.get(n) + 1);
      }
      if (found) return true;
    }
    return false;
  };
  return search(0, 0);
}
(async () => {
  await assertServesCheckout();
  const browser = await playwright[engine].launch({
    executablePath, headless: true, args: engine === 'chromium' ? ['--no-sandbox'] : [],
  });
  const refused = [];
  await confineToTestOrigin(browser, refused);
  const counts = { saves: 0, chordsOpened: 0, chordDeaths: 0 };
  try {
    const page = await (await browser.newContext({ viewport: { width: 1600, height: 1000 } })).newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await gotoStored(page, ORIGIN);
    await page.waitForFunction(() => !document.documentElement.classList.contains('game-booting'));
    await page.selectOption('#play-mode-select', 'angelic');
    await page.click('#difficulty-tabs a[data-difficulty="expert"]');
    const click = async (index, button = 'left') => {
      const at = await page.evaluate((i) => {
        const r = document.querySelectorAll('#board .cell')[i].getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }, index);
      await page.mouse.click(at.x, at.y, { button });
    };
    const state = () => page.evaluate(() => gameState);

    for (const seed of SEEDS) {
      try {
        await page.keyboard.press('Space');
        assert.equal(await page.evaluate(() => settings.playMode), 'angelic');
        await page.evaluate((s) => {
          gameSeed = s;
          gameRandom = GameRandom.fromSeed(s);
        }, seed);
        await click(await page.evaluate(() => Math.floor(cells.length / 2)));
        for (let step = 0; step < STEPS && await state() === 'playing'; step++) {
          const plan = await page.evaluate((chordTurn) => {
            const view = playerView();
            const facts = GuardianAngel.proveFacts(view, GuardianAngel.rawClues(view));
            const unproven = (i) => facts.get(i) === undefined;
            const covered = cells.flatMap((c, i) => (!c.revealed && !c.flagged ? [i] : []));
            if (chordTurn) {
              // Wrong flags on clear unproven squares leave the chord mined ones.
              for (let n = 0; n < cells.length; n++) {
                if (!cells[n].revealed || cells[n].adjacent === 0) continue;
                const around = Solver.neighbors(n, view.width, view.height);
                const need = cells[n].adjacent - around.filter((i) => cells[i].flagged).length;
                const open = around.filter((i) => !cells[i].revealed && !cells[i].flagged);
                const wrong = open.filter((i) => !cells[i].mine && unproven(i));
                if (need > 0 && wrong.length >= need && open.some((i) => cells[i].mine && unproven(i))) {
                  return { kind: 'chord', number: n, flags: wrong.slice(0, need) };
                }
              }
            }
            const save = covered.find((i) => cells[i].mine && unproven(i));
            if (save !== undefined) return { kind: 'save', square: save };
            const safe = covered.find((i) => facts.get(i) === 2);
            if (safe !== undefined) return { kind: 'open', square: safe };
            const mine = covered.find((i) => facts.get(i) === 1);
            return mine === undefined ? null : { kind: 'flag', square: mine };
          }, step % 3 === 2);
          if (plan === null) break;
          if (plan.kind === 'flag') {
            await click(plan.square, 'right');
          } else if (plan.kind === 'chord') {
            for (const square of plan.flags) await click(square, 'right');
            const before = await page.evaluate((n) => ({ view: playerView(), order: chordTargets(n) }), plan.number);
            await click(plan.number);
            const after = await page.evaluate((order) => ({
              hit: cellElements.flatMap((el, i) => (el.classList.contains('mine-hit') ? [i] : [])),
              mines: order.map((i) => cells[i].mine),
              revealed: order.map((i) => cells[i].revealed),
            }), before.order);
            if (await state() === 'lost') {
              counts.chordDeaths++;
              assert.equal(after.hit.length, 1, 'an Angelic chord dies on one square');
              const at = before.order.indexOf(after.hit[0]);
              assert.ok(at >= 0, 'the hit square is a chord square');
              assert.deepEqual(after.mines.slice(0, at + 1), [...new Array(at).fill(false), true],
                'the final board holds the hit mine and leaves the chord squares before it clear');
              assert.equal(clearLayoutExists(before.view, new Set(before.order.slice(0, at + 1))), false,
                'a chord dies only where no layout clears its squares up to the hit one');
            } else {
              assert.deepEqual([after.mines, after.revealed], [before.order.map(() => false), before.order.map(() => true)],
                'a chord that lives opens every square clear');
              counts.chordsOpened++;
            }
          } else {
            await click(plan.square);
            assert.deepEqual(await page.evaluate((i) => [gameState === 'lost', cells[i].revealed, cells[i].mine], plan.square),
              [false, true, false], `a click on ${plan.kind === 'save' ? 'an unproven mine' : 'a proven-safe square'} opens it clear`);
            if (plan.kind === 'save') counts.saves++;
          }
          assert.deepEqual(errors, []);
        }
      } catch (error) {
        throw new Error(`seed ${seed}: ${error.message}`, { cause: error });
      }
    }
    assert.deepEqual(refused, [], 'no request left the test origin');
    assert.deepEqual(errors, []);
    assert.ok(counts.saves >= 20 && counts.chordsOpened >= 1 && counts.chordDeaths >= 1,
      `the seeds no longer reach both chord outcomes and 20 saves: ${JSON.stringify(counts)}`);
  } finally {
    await browser.close();
  }
  console.log(`angelic (${engine}): ${counts.saves} saved clicks, ${counts.chordsOpened} chords over mines opened, `
    + `${counts.chordDeaths} chord deaths each confirmed by a search over the raw numbers`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
