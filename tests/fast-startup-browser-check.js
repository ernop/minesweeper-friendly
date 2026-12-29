'use strict';
// Fast startup with background full history loading:
// 1. A fresh board reveals and accepts input while readGameRecords is held;
//    today's playSpans are already loaded, while older spans merge later.
// 2. Finishing a game before readGameRecords resolves saves it cleanly and
//    joins history exactly once (no duplicate) when history finishes loading.
// 3. Reloading onto a saved finished board (replayPosition) restores the
//    finished board via single-record point lookup while readGameRecords is
//    held; opening its score list waits cleanly with "Loading history…".
// 4. Reloading onto the high-scores view shows "Loading high scores…" while
//    readGameRecords is held, then populates once history loads.
//
// Served directly from this working tree on the test origin; no HTTP server needed.
// Usage: node tests/fast-startup-browser-check.js PLAYWRIGHT_CORE_DIR CHROMIUM
const assert = require('node:assert/strict');
const { chromium } = require(process.argv[2]);
const { TEST_ORIGIN: ORIGIN, serveCheckout, gotoStored, reloadStored, onTestOrigin } = require('./test-origin.js');

async function reloadWithGatedHistory(page, setMainGate) {
  let releaseMain;
  setMainGate(new Promise((resolve) => { releaseMain = resolve; }));
  await reloadStored(page, { waitUntil: 'commit' });
  await page.waitForFunction(() => typeof readGameRecords === 'function');
  await page.evaluate(() => {
    window.historyReadStarted = false;
    window.historyReadGate = new Promise((resolve) => { window.releaseHistoryRead = resolve; });
    const origRead = readGameRecords;
    readGameRecords = (onLoaded) => {
      window.historyReadStarted = true;
      window.historyReadGate.then(() => origRead(onLoaded));
    };
  });
  setMainGate(null);
  releaseMain();
}

(async () => {
  const browser = await chromium.launch({
    executablePath: process.argv[3],
    headless: true,
    args: ['--no-sandbox'],
  });
  const refused = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    await serveCheckout(context, refused);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    let mainGate = null;
    await page.route(onTestOrigin('game/main.js?*'), async (route) => {
      if (mainGate !== null) await mainGate;
      await route.fallback();
    });
    const setMainGate = (gate) => { mainGate = gate; };

    // Seed one real completed Beginner win (with a real stored trace) plus
    // 49 earlier wins and one yesterday + one today playSpan.
    await gotoStored(page, ORIGIN);
    await page.waitForFunction(() => !document.documentElement.classList.contains('game-booting') && history !== null);
    await page.evaluate(() => { settings.guardianAngel = false; });
    await page.locator('#board .cell').first().click();
    const safeIndices = await page.evaluate(() => cells
      .map((cell, i) => (!cell.mine && !cell.revealed ? i : -1))
      .filter((i) => i >= 0));
    for (const i of safeIndices) {
      if (await page.evaluate(() => gameState === 'won')) break;
      if (await page.evaluate((idx) => cells[idx].revealed, i)) continue;
      await page.locator('#board .cell').nth(i).click();
    }
    await page.waitForFunction(() => gameState === 'won'
      && (history[modeKey()] || []).some((r) => r.evaluationPending !== true)
      && !resultRanks.hasAttribute('aria-busy'));

    const seeded = await page.evaluate(async () => {
      const key = modeKey();
      const realWin = history[key].at(-1);
      const todayStart = playDayStart(Date.now());
      const yesterdaySpan = {
        id: 'span-yesterday',
        startedAt: todayStart - 3600000,
        endedAt: todayStart - 3590000,
        outcome: 'abandoned',
        mode: key,
      };
      const todaySpan = {
        id: 'span-today',
        startedAt: todayStart + 1000,
        endedAt: todayStart + 2000,
        outcome: 'abandoned',
        mode: key,
      };
      await new Promise((resolve, reject) => {
        const tx = db.transaction([RECORD_STORE, PLAY_SPAN_STORE], 'readwrite');
        const records = tx.objectStore(RECORD_STORE);
        for (let i = 1; i <= 49; i++) {
          const endedAt = realWin.endedAt - i * 60000;
          records.put({
            endedAt,
            outcome: 'win',
            timeMs: 12000 + i * 100,
            bv3: 12,
            boardChangingClicks: 14,
            noOpClicks: 0,
            misclicks: 0,
            flagsPlaced: 0,
            flagsRemoved: 0,
            mousePathPx: 500,
            playMode: 'standard',
            guardianAngelEnabled: false,
            actionEvaluations: [],
          }, [key, endedAt]);
        }
        const spans = tx.objectStore(PLAY_SPAN_STORE);
        spans.put(yesterdaySpan);
        spans.put(todaySpan);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      return { key, realWinEndedAt: realWin.endedAt };
    });

    // 1. Fresh-board reload while readGameRecords is gated: playable at once,
    //    only today's playSpans loaded initially.
    await page.evaluate(() => {
      updateSettings({ resultView: 'game', reviewList: null, replayPosition: { endedAt: null, step: 0 } });
    });
    await reloadWithGatedHistory(page, setMainGate);
    await page.waitForFunction(() => !document.documentElement.classList.contains('game-booting'));
    assert.equal(await page.locator('#game-frame').isVisible(), true);
    assert.equal(await page.locator('#board .cell').count(), 81);
    assert.deepEqual(await page.evaluate(() => ({
      historyNull: history === null,
      readStarted: window.historyReadStarted,
      hasTodaySpan: playSpans.has('span-today'),
      hasYesterdaySpan: playSpans.has('span-yesterday'),
    })), {
      historyNull: true,
      readStarted: true,
      hasTodaySpan: true,
      hasYesterdaySpan: false,
    });

    // 2. Play and finish a loss BEFORE readGameRecords resolves; release the
    //    gate after the loss commits and verify exact count (no duplicates)
    //    plus older playSpans merged.
    await page.locator('#board .cell').first().click();
    assert.equal(await page.evaluate(() => revealedCount > 0), true, 'fresh board accepts clicks while history loads');
    const mine = await page.evaluate(() => cells.findIndex((cell) => cell.mine));
    await page.locator('#board .cell').nth(mine).click();
    await page.waitForFunction(() => gameState === 'lost' && inFlightGameEnds.size === 1);
    const earlyEndedAt = await page.evaluate(() => [...inFlightGameEnds][0]);
    // Wait until the finished game is judged and saved on disk (still awaiting historyReady).
    await page.waitForFunction(({ key, endedAt }) => new Promise((resolve) => {
      readGameRecord(key, endedAt, (rec) => resolve(rec !== undefined && rec.evaluationPending !== true));
    }), { key: seeded.key, endedAt: earlyEndedAt });
    assert.equal(await page.evaluate(() => history === null), true, 'history is still gated while early finish waits');

    await page.evaluate(() => window.releaseHistoryRead());
    await page.waitForFunction(() => history !== null && inFlightGameEnds.size === 0 && !resultRanks.hasAttribute('aria-busy'));
    const afterEarly = await page.evaluate(({ key, endedAt }) => {
      const list = history[key] || [];
      return {
        total: list.length,
        dupCount: list.filter((r) => r.endedAt === endedAt).length,
        sorted: list.every((r, i) => i === 0 || list[i - 1].endedAt <= r.endedAt),
        hasYesterdaySpan: playSpans.has('span-yesterday'),
      };
    }, { key: seeded.key, endedAt: earlyEndedAt });
    assert.deepEqual(afterEarly, { total: 51, dupCount: 1, sorted: true, hasYesterdaySpan: true });

    // 3. Reload onto a saved finished board (review mode) while readGameRecords
    //    is gated: point lookup restores the finished board immediately, and
    //    clicking "back to list" waits cleanly with "Loading history…".
    await page.evaluate((endedAt) => {
      updateSettings({
        resultView: 'review',
        reviewList: { table: 'lifetime', referenceMs: endedAt, noMark: false },
        replayPosition: { endedAt, step: 0 },
      });
    }, seeded.realWinEndedAt);
    await reloadWithGatedHistory(page, setMainGate);
    await page.waitForFunction(() => !document.documentElement.classList.contains('game-booting'));
    assert.deepEqual(await page.evaluate(() => ({
      visible: !document.documentElement.classList.contains('game-booting'),
      state: gameState,
      historyNull: history === null,
      hasBackButton: document.querySelector('.result-summary-back') !== null,
    })), { visible: true, state: 'won', historyNull: true, hasBackButton: true });

    await page.locator('.result-summary-back').click();
    assert.deepEqual(await page.evaluate(() => ({
      open: document.getElementById('score-list').open,
      status: document.getElementById('score-list-status').textContent,
      columnsDisabled: document.getElementById('score-list-columns-button').disabled,
    })), { open: true, status: 'Loading history\u2026', columnsDisabled: true });

    await page.evaluate(() => window.releaseHistoryRead());
    await page.waitForFunction(() => history !== null
      && document.querySelectorAll('#score-list-scroll tbody tr').length === 50);
    assert.deepEqual(await page.evaluate((endedAt) => ({
      status: document.getElementById('score-list-status').textContent,
      columnsDisabled: document.getElementById('score-list-columns-button').disabled,
      meEndedAt: [...document.querySelectorAll('#score-list-scroll tbody tr.me')]
        .map((tr) => scoreListShown.rows[tr.sectionRowIndex].record.endedAt),
    }), seeded.realWinEndedAt), {
      status: '',
      columnsDisabled: false,
      meEndedAt: [seeded.realWinEndedAt],
    });

    // 4. Reload onto the high-scores view while readGameRecords is gated:
    //    shows "Loading high scores…" immediately, then populates once released.
    await page.evaluate(() => {
      updateSettings({ resultView: 'scores', reviewList: null, replayPosition: { endedAt: null, step: 0 } });
    });
    await reloadWithGatedHistory(page, setMainGate);
    await page.waitForFunction(() => !document.documentElement.classList.contains('game-booting'));
    assert.deepEqual(await page.evaluate(() => ({
      historyNull: history === null,
      summary: document.getElementById('result-summary').textContent,
      busy: resultRanks.getAttribute('aria-busy'),
    })), {
      historyNull: true,
      summary: 'High scores Beginner\nLoading high scores\u2026',
      busy: 'true',
    });

    await page.evaluate(() => window.releaseHistoryRead());
    await page.waitForFunction(() => history !== null && !resultRanks.hasAttribute('aria-busy'));
    assert.ok(!(await page.locator('#result-summary').textContent()).includes('Loading high scores'));
    assert.ok(await page.locator('#result-ranks table').count() > 0, 'high-scores tables render once history loads');

    assert.deepEqual(errors, [], 'no page errors during fast-startup scenarios');
    assert.deepEqual(refused, [], 'no request left the test origin');
    console.log('fast-startup: fresh board, early finish dedup, point-lookup saved board + score list wait, and See scores wait all passed');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
