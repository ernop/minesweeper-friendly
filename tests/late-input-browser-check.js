'use strict';
// A trial's games judged for late input, played with real mouse input. A
// late game right-clicks a mine LATE_RELEASES times, each release sent with
// an event time LAG_MS before it reaches the page (Chromium's
// Input.dispatchMouseEvent timestamp), so its releases' slowest tenth is
// late and its presses are not. An earlier game of the trial shows the
// notice, a game on time shows none, and the last game shows it above the
// trial review, which keeps it when the review is drawn again and when that
// game is restored after a reload. Writes storage, so it runs on the test
// origin; pages are served from the working tree by request routing under
// that origin and every other request is aborted, so no server is needed.
//
// Usage: node tests/late-input-browser-check.js PLAYWRIGHT_CORE_DIR CHROMIUM
const assert = require('node:assert/strict');
const { chromium } = require(process.argv[2]);
const { TEST_ORIGIN: origin, serveCheckout, gotoStored, reloadStored } = require('./test-origin.js');

const LATE_RELEASES = 12;
const LAG_MS = 30;
const RELEASES_LINE = /^Late mouse input: this game’s (\d+) button releases reached it a median \d+ ms after they were made \(limit 8\), the slowest tenth after (\d+) ms or more \(limit 16\)\.$/;

(async () => {
  const browser = await chromium.launch({ executablePath: process.argv[3], headless: true, args: ['--no-sandbox'] });
  try {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const refused = [];
    await serveCheckout(context, refused);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.stack));
    const cdp = await context.newCDPSession(page);
    await gotoStored(page, origin);
    await page.waitForFunction(() => preferenceUIReady);
    await page.evaluate(() => updateSettings({ trialGiveOpening: true, guardianAngel: false }));
    await page.selectOption('#play-mode-select', 'test-trial');
    // An opening that opened every safe square won before any input; such a
    // trial ends and another begins. The trial repeats one board, so its
    // later games leave squares to open too.
    for (let session = 0; ; session++) {
      assert(session < 12, 'every opening dealt opened the whole board');
      await page.waitForFunction(() => !document.getElementById('trial-start-btn').disabled
        && !document.getElementById('trial-start-btn').hidden);
      await page.locator('#trial-start-btn').click();
      await page.waitForFunction(() => trialPresentation !== null && gameState !== 'ready');
      if (await page.evaluate(() => gameState === 'playing')) break;
      if (await page.evaluate(() => trialIsActive())) {
        await page.locator('#trial-progress button', { hasText: 'end trial' }).click();
      }
    }

    const centerOf = (index) => page.evaluate((i) => {
      const r = document.querySelectorAll('#board .cell')[i].getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2];
    }, index);
    // Plays the dealt game to a win and waits for its result. Returns its
    // endedAt and the releases it made.
    async function play(late) {
      const recorded = await page.evaluate(() => history[modeKey()]?.length ?? 0);
      let releases = 0;
      if (late) {
        const [x, y] = await centerOf(await page.evaluate(() => cells.findIndex((cell) => cell.mine)));
        await page.mouse.move(x, y, { steps: 4 });
        for (let i = 0; i < LATE_RELEASES; i++) {
          await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'right', buttons: 2, clickCount: 1 });
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'right', buttons: 0,
            clickCount: 1, timestamp: (Date.now() - LAG_MS) / 1000 });
          releases++;
        }
      }
      for (let guard = 0; guard < 81; guard++) {
        const now = await page.evaluate(() => ({ state: gameState,
          next: cells.findIndex((cell) => !cell.mine && !cell.revealed && !cell.flagged) }));
        if (now.state !== 'playing') break;
        const [x, y] = await centerOf(now.next);
        await page.mouse.move(x, y, { steps: 6 });
        await page.mouse.down();
        await page.mouse.up();
        releases++;
        await page.waitForTimeout(60);
      }
      await page.waitForFunction((n) => history[modeKey()]?.length === n + 1, recorded);
      const endedAt = await page.evaluate(() => history[modeKey()].at(-1).endedAt);
      assert.equal(await page.evaluate(() => history[modeKey()].at(-1).outcome), 'win', 'the scripted game is a win');
      // The result is drawn after the record is saved.
      await page.waitForFunction((ended) => renderedResult?.record.endedAt === ended
        && !resultRanks.hasAttribute('aria-busy'), endedAt);
      return { endedAt, releases };
    }
    const noticeLines = () => page.evaluate(() => [...document.querySelectorAll('#result-analysis > .late-input p')]
      .map((line) => line.textContent));
    const assertLate = (lines, releases, where) => {
      assert.equal(lines.length, 1, `${where}: one late line, the releases'`);
      const match = lines[0].match(RELEASES_LINE);
      assert(match, `${where}: the releases' line, not ${JSON.stringify(lines[0])}`);
      assert.equal(Number(match[1]), releases, `${where}: every release counted`);
      assert(Number(match[2]) >= LAG_MS - 1, `${where}: the slowest tenth is the late releases'`);
    };
    const nextGame = async (played) => {
      await page.locator('#face-button').click();
      await page.waitForFunction((n) => trialSession.results.length === n && gameState === 'playing', played);
    };

    const first = await play(true);
    assert.equal(await page.evaluate(() => trialPhase()), 'playing', 'the first game is not the last');
    assertLate(await noticeLines(), first.releases, 'an earlier game');
    await nextGame(1);
    await play(false);
    assert.deepEqual(await noticeLines(), [], 'a game on time shows nothing');
    await nextGame(2);
    await play(false);
    await nextGame(3);
    const last = await play(true);
    await page.waitForFunction(() => trialPhase() === 'review'
      && document.querySelector('#result-ranks .trial-identity') !== null);
    const shown = await noticeLines();
    assertLate(shown, last.releases, 'the last game, above the trial review');
    await page.evaluate(() => renderTrialChrome());
    assert.deepEqual(await noticeLines(), shown, 'the review drawn again keeps it');

    // A trial step reads the stored session before it writes, so it needs
    // the page open until then; a read begun after it waits for it.
    assert.equal(await page.evaluate(() => new Promise((resolve) => {
      const request = db.transaction(USERDATA_STORE).objectStore(USERDATA_STORE).get('trial');
      request.onsuccess = () => resolve(request.result.endedHow ?? null);
    })), 'completed', 'the completed trial is stored before the reload');
    await page.evaluate((endedAt) => updateSettings({ resultView: 'game', replayPosition: { endedAt, step: 0 } }), last.endedAt);
    await reloadStored(page);
    await page.waitForFunction(() => preferenceUIReady);
    await page.waitForFunction((ended) => renderedResult?.record.endedAt === ended
      && !resultRanks.hasAttribute('aria-busy') && trialPhase() === 'review'
      && document.querySelector('#result-ranks .trial-identity') !== null, last.endedAt, { timeout: 30000 });
    assert.deepEqual(await noticeLines(), shown, 'the last game restored after a reload, from its saved trace');
    assert.deepEqual(refused, [], 'no request left the test origin');
    assert.deepEqual(errors, []);
    console.log('late input in a trial: an earlier late game, a game on time, the last late game above the review, drawn again and restored, passed');
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
