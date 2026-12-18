'use strict';
// Angelic play on the permanent test origin in an isolated profile, by real
// mouse clicks on Expert: every click on a mined square the board has not
// proven opens it; chords over wrong flags open their squares in order, and
// a chord that dies hits one square, a mine on the final board, after
// squares left clear, where a search over the raw numbers (none of the
// solver code) finds no layout clearing them all. No page error may occur.
//
// Usage: node tests/angelic-browser-check.js PLAYWRIGHT_CORE_DIR chromium|firefox EXECUTABLE
const assert = require('node:assert/strict');

const [corePath, engine, executablePath] = process.argv.slice(2);
assert.ok(corePath && ['chromium', 'firefox'].includes(engine) && executablePath,
  'usage: node tests/angelic-browser-check.js PLAYWRIGHT_CORE_DIR chromium|firefox EXECUTABLE');
const playwright = require(corePath);

const ORIGIN = 'http://127.0.0.1:8099/';
const GAMES = 4;
const STEPS = 300;
const SEARCH_LIMIT = 1e6;

// Whether some layout puts no mine on `clear` and agrees with every revealed
// number and the mine total: backtracking over the covered squares linked to
// `clear` through revealed numbers; the rest only has to hold the mines left.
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
  const region = new Set();
  const stack = [...clear];
  while (stack.length > 0) {
    const square = stack.pop();
    if (region.has(square)) continue;
    region.add(square);
    for (const n of around(square)) {
      if (!view.revealed[n]) continue;
      for (const m of around(n)) if (!view.revealed[m] && !region.has(m)) stack.push(m);
    }
  }
  const squares = [...region];
  const numbers = [...new Set(squares.flatMap((square) => around(square).filter((n) => view.revealed[n])))];
  const outside = view.revealed.filter((revealed) => !revealed).length - squares.length;
  const mined = new Map();
  const fits = () => numbers.every((n) => {
    let mines = 0;
    let open = 0;
    for (const m of around(n)) {
      if (view.revealed[m]) continue;
      if (mined.has(m)) mines += mined.get(m);
      else open++;
    }
    return mines <= view.adjacent[n] && mines + open >= view.adjacent[n];
  });
  let nodes = 0;
  const search = (k, mines) => {
    assert.ok(++nodes <= SEARCH_LIMIT, `clear-layout search passed ${SEARCH_LIMIT} nodes`);
    if (k === squares.length) return view.mines - mines >= 0 && view.mines - mines <= outside;
    for (const value of clear.has(squares[k]) ? [0] : [0, 1]) {
      mined.set(squares[k], value);
      const found = fits() && search(k + 1, mines + value);
      mined.delete(squares[k]);
      if (found) return true;
    }
    return false;
  };
  return search(0, 0);
}

(async () => {
  const browser = await playwright[engine].launch({
    executablePath, headless: true, args: engine === 'chromium' ? ['--no-sandbox'] : [],
  });
  const counts = { saves: 0, chords: 0, chordDeaths: 0 };
  try {
    const page = await (await browser.newContext({ viewport: { width: 1600, height: 1000 } })).newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(ORIGIN);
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

    for (let game = 0; game < GAMES; game++) {
      await page.keyboard.press('Space');
      assert.equal(await page.evaluate(() => settings.playMode), 'angelic');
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
          counts.chords++;
          const after = await page.evaluate((order) => ({
            hit: cellElements.flatMap((el, i) => (el.classList.contains('mine-hit') ? [i] : [])),
            mines: order.map((i) => cells[i].mine),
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
            assert.deepEqual(after.mines, before.order.map(() => false), 'every chord square opened clear');
          }
        } else {
          await click(plan.square);
          if (plan.kind === 'save') {
            assert.notEqual(await state(), 'lost', 'a click on an unproven mine never kills in Angelic');
            counts.saves++;
          }
        }
        assert.deepEqual(errors, []);
      }
    }
    assert.deepEqual(errors, []);
    assert.ok(counts.saves >= 20 && counts.chords >= 8, `too little Angelic play exercised: ${JSON.stringify(counts)}`);
  } finally {
    await browser.close();
  }
  console.log(`angelic (${engine}): ${counts.saves} saved clicks, ${counts.chords} chords over mines, `
    + `${counts.chordDeaths} chord deaths each confirmed by a search over the raw numbers`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
