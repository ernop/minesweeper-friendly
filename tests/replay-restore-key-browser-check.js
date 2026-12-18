'use strict';
// A ?replay= link to a game of another mode than the chosen one saves the
// measurements its restore computes into that game's own history, so they
// are there after a reload. Only on the permanent test origin and in an
// isolated profile: a Coach No-waste Beginner game is won with the solver,
// its stored ZiNi deleted, Normal chosen, and the game opened by its link.
// No page errors.
//
// Usage: node tests/replay-restore-key-browser-check.js <playwright-core> chromium|firefox <exe>
const assert = require('node:assert/strict');

const [playwrightPath, engine, executablePath] = process.argv.slice(2);
const { TEST_ORIGIN: ORIGIN, assertServesCheckout, confineToTestOrigin, gotoStored, reloadStored } = require('./test-origin.js');
const SEED = '5c2e8a1f3b7d49c6e0a2d4f6b8c1e3a5';
const KEY = '9x9/10@coach-no-waste';

(async () => {
  await assertServesCheckout();
  const browser = await require(playwrightPath)[engine].launch({ executablePath, headless: true,
    ...(engine === 'chromium' ? { args: ['--no-sandbox'] } : {}) });
  const refused = [];
  await confineToTestOrigin(browser, refused);
  try {
    const page = await (await browser.newContext({ viewport: { width: 1500, height: 1200 }, locale: 'en-US' })).newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    // The test origin's static server has no co-op API: the page's open-games
    // probe gets a 404, which it shows as co-op unavailable, and Chromium also
    // logs that response. Any other failed load still counts.
    const coopProbe = ORIGIN + 'api/coop/info';
    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      if (message.location().url === coopProbe && message.text().includes('status of 404')) return;
      errors.push(message.text());
    });
    const ready = () => page.waitForFunction(() => typeof db !== 'undefined' && db !== null
      && !document.getElementById('face-button').disabled);
    // Leaving a page while it still loads a worker aborts the load, which the
    // page reports as a worker error: navigate only once nothing is busy.
    const settle = () => page.waitForFunction(() => document.querySelector('[aria-busy="true"]') === null
      && [...analysisLanes.values()].every((lane) => lane.pending.size === 0), null, { polling: 100, timeout: 30000 });
    const storedRecord = (endedAt) => page.evaluate(({ key, at }) => new Promise((resolve, reject) => {
      const request = db.transaction(RECORD_STORE).objectStore(RECORD_STORE).get([key, at]);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    }), { key: KEY, at: endedAt });

    await gotoStored(page, ORIGIN);
    await ready();
    await page.evaluate(() => updateSettings({ difficulty: 'beginner', playMode: 'coach-no-waste' }));
    await settle();
    await gotoStored(page, ORIGIN);
    await ready();
    assert.equal(await page.evaluate(() => modeKey()), KEY);

    // A win on a fixed board: a proven mine flagged every third move, else a
    // proven-safe square opened, else a safe square as a lucky guess.
    await page.evaluate((seed) => { GameRandom.createSeed = () => seed; }, SEED);
    await page.locator('#face-button').click();
    await page.waitForFunction((seed) => gameSeed === seed && gameState === 'ready', SEED);
    const nextMove = (n) => page.evaluate((moveNumber) => {
      if (gameState === 'won' || gameState === 'lost') return null;
      let target = Math.floor(config.height / 2) * config.width + Math.floor(config.width / 2);
      let flag = false;
      if (gameState === 'playing') {
        const view = { width: config.width, height: config.height, mines: config.mines,
          revealed: cells.map((c) => c.revealed), adjacent: cells.map((c) => (c.revealed ? c.adjacent : 0)) };
        const facts = [...GuardianAngel.proveFacts(view, GuardianAngel.rawClues(view))].filter(([cell]) => !cells[cell].flagged);
        const mine = facts.find(([, fact]) => fact === 1);
        const safe = facts.find(([, fact]) => fact === 2);
        if (mine !== undefined && (moveNumber % 3 === 2 || safe === undefined)) [target, flag] = [mine[0], true];
        else target = safe !== undefined ? safe[0] : cells.findIndex((c) => !c.revealed && !c.mine);
      }
      const r = cellElements[target].getBoundingClientRect();
      return { at: [r.left + r.width / 2, r.top + r.height / 2], flag };
    }, n);
    let n = 0;
    for (let move = await nextMove(n); move !== null; move = await nextMove(++n)) {
      await page.mouse.click(...move.at, { button: move.flag ? 'right' : 'left' });
    }
    assert.equal(await page.evaluate(() => gameState), 'won');
    await page.waitForFunction((key) => (history[key] || []).some((r) => r.evaluationPending !== true), KEY,
      { polling: 100, timeout: 30000 });
    const endedAt = await page.evaluate((key) => history[key][0].endedAt, KEY);
    await settle();
    const played = await storedRecord(endedAt);
    assert.ok(Number.isInteger(played.zini), 'the won game is saved with its ZiNi');

    // Its ZiNi gone from the database, as on a game saved before ZiNi was.
    await page.evaluate(({ key, at }) => new Promise((resolve, reject) => {
      const tx = db.transaction(RECORD_STORE, 'readwrite');
      const store = tx.objectStore(RECORD_STORE);
      const request = store.get([key, at]);
      request.onsuccess = () => {
        const record = request.result;
        delete record.zini;
        store.put(record, [key, at]);
      };
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    }), { key: KEY, at: endedAt });
    assert.equal((await storedRecord(endedAt)).zini, undefined);

    await page.evaluate(() => updateSettings({ playMode: 'standard', resultView: 'game' }));
    await settle();
    await gotoStored(page, `${ORIGIN}?replay=${endedAt}`);
    await ready();
    assert.equal(await page.evaluate(() => settings.playMode), 'standard', 'Normal stays the chosen mode');
    await page.evaluate(() => restoredAnalysisReady);
    assert.equal(await page.evaluate(() => renderedResult.record.endedAt), endedAt, 'the link shows its game');
    assert.equal((await storedRecord(endedAt)).zini, played.zini, 'the restore saved the ZiNi it computed');
    await settle();

    await reloadStored(page);
    await ready();
    assert.equal(await page.evaluate(({ key, at }) => history[key].find((r) => r.endedAt === at).zini,
      { key: KEY, at: endedAt }), played.zini, 'the ZiNi is in the game\'s history after a reload');
    await settle();
    assert.deepEqual(errors, []);
    assert.deepEqual(refused, []);
    console.log(`replay-restore-key (${engine}): a link to a game of another mode saves its restored measurements into that game's history`);
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
