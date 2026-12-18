'use strict';
// The problems page's missed-pattern drill, only on the permanent test origin
// in an isolated profile: with no game saved the card says so; with the two
// fixture Beginner games (a 1-1 missed twice) it lists two positions, plays
// them at their own size with no focus box, judges the first click that opens
// anything (a proven square found, an unproven one guessed), saves each
// attempt with its position, marks the answer and the game's move, sums the
// drill, and shows the home figures; a position moved onto an Expert board
// plays at that size; a click handled after the deadline is a timeout; a
// backup import updates the home figures.
//
// Usage: node tests/missed-pattern-browser-check.js PLAYWRIGHT_CORE_DIR CHROMIUM [SCREENSHOT_DIR]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.argv[2]);
const { foundGame, missedGame, widePosition } = require('./pattern-finds-fixture.js');

const { TEST_ORIGIN: ORIGIN, assertServesCheckout, confineToTestOrigin, gotoStored, reloadStored } = require('./test-origin.js');
const screenshots = process.argv[4];

(async () => {
  await assertServesCheckout();
  const browser = await chromium.launch({ executablePath: process.argv[3], headless: true, args: ['--no-sandbox'] });
  const offOrigin = [];
  await confineToTestOrigin(browser, offOrigin);
  try {
    const context = await browser.newContext({ viewport: { width: 1400, height: 1000 }, acceptDownloads: true });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    const shot = async (name) => {
      if (screenshots) await page.screenshot({ path: path.join(screenshots, 'missed-pattern-' + name + '.png'), fullPage: true });
    };

    // No game database on this site: the card says where positions come from,
    // and opening it to look created nothing.
    await gotoStored(page, ORIGIN + 'problems.html');
    await page.waitForFunction(() => /No games saved on this site yet/.test(document.getElementById('missed-status').textContent));
    assert.equal(await page.locator('#missed-start').isVisible(), false);
    assert.equal(await page.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === GAME_DB_NAME)), false);

    // The game's own storage creates the database; two Beginner losses where a
    // 1-1 was the only way forward, missed once in each.
    await gotoStored(page, ORIGIN + 'training.html');
    await page.waitForFunction(() => typeof db !== 'undefined' && db !== null);
    const start = Date.UTC(2026, 8, 21, 17);
    const traces = [foundGame(start - 3600000), missedGame(start - 1800000)];
    await page.evaluate(async (traces) => {
      await new Promise((resolve, reject) => {
        const tx = db.transaction([RECORD_STORE, TRACE_STORE], 'readwrite');
        for (const trace of traces) {
          tx.objectStore(RECORD_STORE).put({ endedAt: trace.endedAt, outcome: 'loss', timeMs: 2000 }, ['9x9/10@standard', trace.endedAt]);
          tx.objectStore(TRACE_STORE).put(trace);
        }
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    }, traces);

    await gotoStored(page, ORIGIN + 'problems.html');
    await page.waitForSelector('#missed-start:not([hidden])');
    assert.match(await page.textContent('#missed-status'),
      /^2 positions from your latest 2 traced Standard games \(since .+\): 2 with a 1-1, 0 with a 1-2\.$/);
    assert.equal(await page.textContent('#missed-stats'), 'Not tried yet.');
    await shot('home');

    const center = (cell) => page.evaluate((i) => {
      const r = squareElements[i].getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, cell);
    const moveTo = async (cell) => {
      const p = await center(cell);
      await page.mouse.move(p.x, p.y, { steps: 4 });
    };
    const click = async (cell) => {
      await moveTo(cell);
      await page.mouse.down();
      await page.mouse.up();
    };
    const savedDrills = () => page.evaluate(() => new Promise((resolve, reject) => {
      const request = problemDb.transaction(DRILL_STORE).objectStore(DRILL_STORE).getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    }));
    const showPosition = async (squares = 81) => {
      assert.equal(await page.evaluate(() => live.phase), 'waiting');
      assert.equal(await page.locator('#board .cell').count(), squares, 'the board is the game\'s own size');
      assert.equal(await page.locator('#board .cell.revealed').count(), 0, 'covered until the cursor rests');
      assert.equal(await page.locator('#problems-focus-box').isVisible(), false, 'nothing marks where the pattern is');
      await moveTo(await page.evaluate(() => live.problem.start));
      await page.waitForFunction(() => live.phase === 'running');
      assert.equal(await page.locator('#board .cell.revealed').count(), await page.evaluate(() => live.problem.opened.length));
    };

    await page.click('#missed-start');
    await page.waitForSelector('#problems-play:not([hidden])');
    assert.equal(await page.textContent('#problems-play-count'), 'Missed pattern 1 of 2');

    // Position 1: a flag decides nothing; opening a square the 1-1 proves safe finds it.
    await showPosition();
    const firstId = await page.evaluate(() => live.problem.id);
    const mine = await page.evaluate(() => live.board.mine.findIndex((m, i) => m && !live.board.revealed[i]));
    await moveTo(mine);
    await page.mouse.down({ button: 'right' });
    await page.mouse.up({ button: 'right' });
    assert.equal(await page.evaluate(() => live.phase), 'running', 'a flag decides nothing');
    await click(await page.evaluate(() => live.problem.safe[0]));
    await page.waitForSelector('#problems-result:not([hidden])');
    let saved = await savedDrills();
    assert.equal(saved.length, 1);
    assert.equal(saved[0].protocol, 'missed-pattern-v1');
    assert.equal(saved[0].outcome, 'solved');
    assert.equal(saved[0].position.id, firstId);
    assert.deepEqual(saved[0].actions.map((a) => a.kind), ['flag', 'reveal']);
    assert.ok(saved[0].actions[1].pressT >= 0 && saved[0].actions[1].pressT <= saved[0].actions[1].t, 'the open keeps its press time');
    assert.equal(await page.textContent('#problems-play-instruction'), 'Solved');
    assert.equal(await page.locator('#board .problems-answer-safe').count(), await page.evaluate(() => live.problem.safe.length));
    assert.equal(await page.locator('#board .problems-original-miss').count(), 1, 'the game\'s move is outlined');
    assert.equal(await page.locator('#problems-key-missed-wrap').isVisible(), true);
    assert.match(await page.textContent('#problems-result-ladder'),
      /^In that game \(.+\) you opened the square outlined in solid red, (0\.80|0\.95) s after the move that left the board as shown: nothing proved it safe, and it was a mine\. The 1-1 proved the squares outlined in green safe\.$/);
    await shot('found');

    // Position 2: opening a square nothing proves is a guess.
    await page.click('#problems-next');
    assert.equal(await page.textContent('#problems-play-count'), 'Missed pattern 2 of 2');
    await showPosition();
    const unproven = await page.evaluate(() => live.board.mine.findIndex((m, i) => !m && !live.board.revealed[i]
      && !live.board.flagged[i] && !live.problem.safe.includes(i)));
    await click(unproven);
    await page.waitForSelector('#problems-result:not([hidden])');
    saved = await savedDrills();
    assert.equal(saved.length, 2);
    assert.equal(saved.find((a) => a.position.id !== firstId).outcome, 'guessed');
    assert.equal(await page.textContent('#problems-play-instruction'), 'Opened a square nothing proved');

    await page.click('#problems-next');
    await page.waitForSelector('#problems-summary:not([hidden])');
    const rows = await page.locator('#problems-summary-table tbody tr').allInnerTexts();
    assert.deepEqual(rows.map((r) => r.split('\t').slice(1, 3)), [['1-1', 'Solved'], ['1-1', 'Opened a square nothing proved']]);
    await page.click('#problems-summary-done');
    await page.waitForSelector('#problems-missed:not([hidden])');
    assert.match(await page.textContent('#missed-stats'), /^2 positions tried, 1 found \(50%\); median time to find \d+\.\d\d s, from 1 find\.$/);

    // An Expert board: the first position moved into the corner of a 30x16
    // board (tests/pattern-finds-fixture.js), in place of the loaded ones.
    const wide = widePosition(await page.evaluate(() => missed.positions[0]));
    await page.evaluate((position) => {
      missed.positions = [position];
      renderMissedHome();
    }, wide);
    await page.click('#missed-start');
    await page.waitForSelector('#problems-play:not([hidden])');
    assert.equal(await page.textContent('#problems-play-count'), 'Missed pattern 1 of 1');
    await showPosition(480);
    await click(wide.safe[1]);
    await page.waitForSelector('#problems-result:not([hidden])');
    assert.equal(await page.textContent('#problems-play-instruction'), 'Solved');
    saved = await savedDrills();
    assert.deepEqual([saved.length, saved[2].position.width, saved[2].outcome], [3, 30, 'solved']);
    await shot('expert');
    await page.click('#problems-next');
    await page.waitForSelector('#problems-summary:not([hidden])');
    await page.click('#problems-summary-done');
    assert.match(await page.textContent('#missed-stats'), /^3 positions tried, 2 found \(67%\); median time to find \d+\.\d\d s, from 2 finds\.$/);

    // A click made before the deadline but handled after it (the board
    // appeared 20 s ago, as the page sees it) comes too late: a timeout at
    // the deadline, with no click recorded.
    await page.click('#missed-start');
    await showPosition(480);
    await page.evaluate(() => {
      live.startT = performance.now() - MISSED_PATTERN_TIMEOUT_MS - 1;
      live.leftDownT = live.startT + MISSED_PATTERN_TIMEOUT_MS - 60;
      act('reveal', live.problem.safe[0], live.startT + MISSED_PATTERN_TIMEOUT_MS - 1);
    });
    await page.waitForSelector('#problems-result:not([hidden])');
    const before = new Set(saved.map((attempt) => attempt.startedAt));
    saved = await savedDrills();
    // Its startedAt key, 20 s back, sorts before the previous attempt's.
    const late = saved.find((attempt) => !before.has(attempt.startedAt));
    assert.deepEqual([saved.length, late.outcome, late.actions.length, late.endT === late.startT + 20000],
      [4, 'timeout', 0, true]);
    await page.click('#problems-next');
    await page.waitForSelector('#problems-summary:not([hidden])');
    await page.click('#problems-summary-done');
    assert.match(await page.textContent('#missed-stats'), /^4 positions tried, 2 found \(50%\)/);

    // Backup: export, empty the drill store, import; the home figures follow
    // without a reload.
    const downloaded = page.waitForEvent('download');
    await page.click('#problems-export');
    const file = await (await downloaded).path();
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).drillAttempts.length, 4);
    await page.evaluate(() => new Promise((resolve, reject) => {
      const tx = problemDb.transaction(DRILL_STORE, 'readwrite');
      tx.objectStore(DRILL_STORE).clear();
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    }));
    await reloadStored(page);
    await page.waitForSelector('#missed-start:not([hidden])');
    assert.equal(await page.textContent('#missed-stats'), 'Not tried yet.');
    await page.setInputFiles('#problems-import', file);
    await page.waitForSelector('#problems-backup-status:not([hidden])');
    assert.match(await page.textContent('#problems-backup-status'), /and 4 drill attempts; 0 were already here\.$/);
    assert.match(await page.textContent('#missed-stats'), /^4 positions tried, 2 found/);

    // The attempts survive a reload; a link to the card (as the Training page's) scrolls to it.
    await gotoStored(page, ORIGIN + 'problems.html#problems-missed');
    await page.waitForSelector('#missed-start:not([hidden])');
    assert.ok(await page.evaluate(() => document.getElementById('problems-missed').getBoundingClientRect().top < innerHeight),
      'the linked card is in view');
    assert.match(await page.textContent('#missed-stats'), /^4 positions tried, 2 found/);
    assert.deepEqual(errors, []);

    // A game database below version 8 holds records under retired field
    // names: the drill refuses it with the reason, as the game page does,
    // and leaves it at its version.
    const oldContext = await browser.newContext();
    const oldPage = await oldContext.newPage();
    const oldErrors = [];
    oldPage.on('pageerror', (error) => oldErrors.push(error.message));
    await gotoStored(oldPage, ORIGIN + 'guardian-angel-help.html');
    await oldPage.evaluate(() => new Promise((resolve, reject) => {
      const request = indexedDB.open('minesweeper-friendly', 7);
      request.onupgradeneeded = () => {
        const old = request.result;
        old.createObjectStore('traces', { keyPath: 'endedAt' });
        old.createObjectStore('userdata');
        old.createObjectStore('records').put({ endedAt: 1, outcome: 'loss', clicks: 3 }, ['9x9/10@standard', 1]);
        old.createObjectStore('selfChecks', { keyPath: 'startedAt' });
        old.createObjectStore('playSpans', { keyPath: 'startedAt' });
      };
      request.onsuccess = () => { request.result.close(); resolve(); };
      request.onerror = () => reject(request.error);
    }));
    await gotoStored(oldPage, ORIGIN + 'problems.html');
    const refused = 'Your games could not be read: saved games from before 2026-11-23 use field names this version '
      + 'no longer converts; they were not read';
    await oldPage.locator('#missed-status', { hasText: refused }).waitFor();
    assert.equal(await oldPage.locator('#missed-start').isVisible(), false);
    assert.equal(await oldPage.evaluate(async () =>
      (await indexedDB.databases()).find((d) => d.name === GAME_DB_NAME).version), 7);
    assert.deepEqual(oldErrors, [refused]);
    await oldContext.close();
    assert.deepEqual(offOrigin, [], 'no request left the test origin');
    console.log('missed-pattern drill: no games, positions from own games, own board size, found, guessed, saved, summary, '
      + 'home figures, Expert board, late click, backup import, a database below version 8 refused');
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
