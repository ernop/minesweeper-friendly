'use strict';
// This test plays only on the permanent test origin, in an isolated profile.
const assert = require('node:assert/strict');
const { chromium } = require(process.argv[2]);
// Usage: node tests/board-metrics-browser-check.js PLAYWRIGHT_CORE_DIR CHROMIUM [SCREENSHOT_DIR]
// Screenshots are taken only into a SCREENSHOT_DIR given, and a failed one fails the check.
const path = require('node:path');
const shotDir = process.argv[4] || null;
const { TEST_ORIGIN: ORIGIN, assertServesCheckout, confineToTestOrigin, gotoStored, reloadStored, onTestOrigin, navigateStored } = require('./test-origin.js');

(async () => {
  await assertServesCheckout();
  const browser = await chromium.launch({ executablePath: process.argv[3],
    headless: true, args: ['--no-sandbox'] });
  const refused = [];
  await confineToTestOrigin(browser, refused);
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1050 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    // Upgrade a real version-8 database (the oldest still upgraded; older ones
    // are refused) holding records and traces. The board index finds boards
    // without loading trace payloads, and records lacking action evidence
    // are normalized on load.
    const oldPage = await page.context().newPage();
    await gotoStored(oldPage, ORIGIN + 'tests/');
    await oldPage.evaluate(async () => {
      await new Promise((resolve, reject) => {
        const request = indexedDB.open('minesweeper-friendly', 8);
        request.onupgradeneeded = () => {
          const oldDb = request.result;
          oldDb.createObjectStore('userdata');
          const records = oldDb.createObjectStore('records');
          records.put({ endedAt: 10, outcome: 'win', timeMs: 900, bv3: 2, boardChangingClicks: 2, mousePathPx: 40 },
            ['3x3/1@angelic', 10]);
          records.put({ endedAt: 11, outcome: 'loss', timeMs: 700, bv3: 2, boardChangingClicks: 1, mousePathPx: 30 },
            ['3x3/1@angelic', 11]);
          oldDb.createObjectStore('selfChecks', { keyPath: 'startedAt' });
          oldDb.createObjectStore('playSpans', { keyPath: 'startedAt' });
          const traces = oldDb.createObjectStore('traces', { keyPath: 'endedAt' });
          traces.createIndex('boardsByModeAndSize', ['mode', 'finalBoard.cells.length']);
          traces.put({ endedAt: 1, mode: '3x3/1@standard', finalBoard: { cells: Array(9).fill({ mine: false }) } });
          traces.put({ endedAt: 2, mode: '3x3/1@standard' });
          traces.put({ endedAt: 3, mode: '3x3/1@standard', finalBoard: { cells: [] } });
          traces.put({ endedAt: 4, mode: '3x3/1@angelic', finalBoard: { cells: Array(9).fill({ mine: false }) } });
        };
        request.onsuccess = () => { window.oldDb = request.result; resolve(); };
        request.onerror = () => reject(request.error);
      });
    });
    // A tab running the old code can block the upgrade before game/main.js,
    // the last deferred game script, has supplied storageFailure. Its error
    // must still surface.
    let releaseGameScript;
    const gameScriptGate = new Promise((resolve) => { releaseGameScript = resolve; });
    await page.route(onTestOrigin('game/main.js?*'), async (route) => {
      await gameScriptGate;
      await route.fallback();
    });
    // Holds the board-metrics worker's script while armed (a measurement
    // whose reply arrives after the database closed, near the end).
    let workerHold = null;
    await page.route(onTestOrigin('board-metrics-worker.js*'), async (route) => {
      if (workerHold !== null) {
        workerHold.requested();
        await workerHold.gate;
      }
      await route.fallback();
    });
    const navigation = gotoStored(page, ORIGIN);
    await page.waitForFunction(() => typeof pendingStorageOpenFailure !== 'undefined'
      && pendingStorageOpenFailure?.includes('database update blocked'));
    releaseGameScript();
    await navigation;
    assert.match(await page.locator('#startup-status').innerText(), /database update blocked/);
    assert.deepEqual(errors.splice(0), ['database update blocked; close the other tabs of this site and reload this page']);
    await oldPage.close();
    await page.waitForFunction(() => preferenceUIReady);
    // The upgrade went through once the old tab closed, so its notice is gone.
    await page.waitForFunction(() => !document.documentElement.classList.contains('game-booting') && history !== null);
    assert.equal(await page.locator('#backup-status').innerText(), '');
    assert.equal(await page.locator('#startup-status').innerText(), 'Ready.');
    assert.equal(await page.locator('#startup-status.startup-error').count(), 0);
    assert.equal(await page.locator('.page-errors li', { hasText: 'database update blocked' }).count(), 0);
    assert.equal(await page.locator('.page-errors').isHidden(), true, 'the error bar drops the blocked line');
    assert.deepEqual(await page.evaluate(async () => {
      const read = (store, method, query) => new Promise((resolve, reject) => {
        const request = db.transaction(store).objectStore(store)[method](query);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const boards = await new Promise((resolve, reject) => {
        const request = db.transaction(TRACE_STORE).objectStore(TRACE_STORE)
          .index(TRACE_BOARD_INDEX).getAllKeys(['3x3/1@standard', 9]);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      return { version: db.version, keys: boards,
        recordKeys: await read(RECORD_STORE, 'getAllKeys'),
        recordOutcomes: (await read(RECORD_STORE, 'getAll')).map((r) => r.outcome),
        normalized: (await read(RECORD_STORE, 'getAll')).every((r) => Array.isArray(r.actionEvaluations)),
        clicks: (await read(RECORD_STORE, 'getAll')).map((r) => [r.boardChangingClicks, 'clicks' in r]),
        ram: history['3x3/1@angelic'].map((r) => [r.endedAt, r.outcome]) };
    }), { version: 9, keys: [1],
      recordKeys: [['3x3/1@angelic', 10], ['3x3/1@angelic', 11]], recordOutcomes: ['win', 'loss'],
      normalized: true, clicks: [[2, false], [1, false]], ram: [[10, 'win'], [11, 'loss']] });
    await page.locator('#board .cell').first().click();
    const mine = await page.evaluate(() => cells.findIndex((cell) => cell.mine));
    await page.locator('#board .cell').nth(mine).click();
    await page.waitForFunction(() => gameState === 'lost' && hasBoardMeasurements(history[modeKey()]?.at(-1) || {})
      && !resultRanks.hasAttribute('aria-busy'));
    assert.equal(await page.evaluate(() => boardMetricJobs.get(history[modeKey()].at(-1)).status), 'done',
      'a new finished game must compute its board once in the report worker');
    const saved = await page.evaluate(async () => {
      const record = history[modeKey()].at(-1);
      return { key: modeKey(), endedAt: record.endedAt,
        metrics: record.boardMetrics, count: history[modeKey()].length,
        values: [...resultRanks.querySelectorAll('.board-metric-value')].map((el) => el.textContent) };
    });
    assert.equal(saved.values.length, 0);
    // Even a first loss with no previous wins exposes its groups in headings;
    // the 3BV-spread tablechart is off by default.
    const boardHeadings = await page.locator('.result-chart-section-boardTables h4').allTextContents();
    for (const name of ['HZiNi ', '0–1 share ', 'zero-opening coverage ']) {
      assert(boardHeadings.some((label) => label.startsWith(name)));
    }
    assert(!boardHeadings.some((label) => label.startsWith('3BV spread ')));
    assert(Number.isSafeInteger(saved.metrics.safeCells));
    assert(Number.isSafeInteger(saved.metrics.zeroOpenedZeroOneCells));
    assert(Number.isSafeInteger(saved.metrics.zeroOpenedCells));
    assert(!saved.metrics.chord && !saved.metrics.logic);
    await reloadStored(page);
    await page.waitForFunction(() => preferenceUIReady && history !== null);
    const restored = await page.evaluate(({ key, endedAt }) =>
      history[key].find((r) => r.endedAt === endedAt).boardMetrics, saved);
    assert.deepEqual(restored, saved.metrics);
    assert.equal(await page.evaluate((key) => history[key].length, saved.key), saved.count);

    // Queue a missing measurement then leave the result. A late reply must only amend
    // its original history record, without replacing the new active board.
    await page.evaluate(async ({ key, endedAt }) => {
      const r = history[key].find((r) => r.endedAt === endedAt);
      delete r.boardMetrics;
      boardMetricJobs.delete(r);
      requestBoardMetrics(r);
      // Another mode plays on the custom board; this one keeps the size.
      settings.difficulty = 'custom';
      settings.customBoard = { ...config };
      settings.playMode = 'angelic';
      newGame();
    }, saved);
    await page.waitForFunction(({ key, endedAt }) =>
      history[key].find((r) => r.endedAt === endedAt).boardMetrics !== undefined && boardMetricJobs.get(history[key].find((r) => r.endedAt === endedAt)).status === 'done', saved);
    assert.equal(await page.evaluate(() => renderedResult), null);
    assert.equal(await page.evaluate(() => gameState), 'ready');
    assert.equal(await page.evaluate((key) => history[key].length, saved.key), saved.count);

    // Backfill is optional, uses saved layouts, skips missing traces, and can
    // stop after the in-flight board. All fixture writes remain on the test origin.
    await page.evaluate(async ({ key, endedAt }) => {
      const base = history[key].find((r) => r.endedAt === endedAt);
      const get = db.transaction(TRACE_STORE).objectStore(TRACE_STORE).get(endedAt);
      const trace = await new Promise((resolve, reject) => {
        get.onsuccess = () => resolve(get.result); get.onerror = () => reject(get.error);
      });
      const shape = /^(\d+)x(\d+)\//.exec(key);
      const b = BoardMetrics.board(Number(shape[1]), Number(shape[2]), trace.finalBoard.cells.map((cell) => cell.mine));
      const tx = db.transaction(TRACE_STORE, 'readwrite');
      for (let i = 1; i <= 3; i++) {
        const r = { ...base, outcome: 'win', endedAt: endedAt + i };
        r.boardMetrics = { version: 1, workSpread: base.boardMetrics.workSpread,
          chord: { status: 'bounded', lower: 1, upper: 100 } };
        if (i !== 3) Object.assign(r.boardMetrics, { safeCells: b.safe.length,
          zeroOpenedCells: b.zeroOpenedCells,
          zeroOneCells: b.safe.filter((cell) => b.clues[cell] <= 1).length });
        if (i === 3) delete r.hzini;
        history[key].push(r);
        if (i !== 2) tx.objectStore(TRACE_STORE).put({ ...trace, endedAt: r.endedAt });
      }
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
      });
      // Their records are stored too: a backfill updates the stored record.
      await new Promise((resolve, reject) => {
        const put = db.transaction(RECORD_STORE, 'readwrite');
        for (const record of history[key].slice(-3)) put.objectStore(RECORD_STORE).put(record, [key, record.endedAt]);
        put.oncomplete = resolve; put.onabort = () => reject(put.error);
      });
      settings.playMode = 'standard';
      await renderResult(base, history[key]);
      if (boardMetricCandidates(history[key].slice(-3), history[key])
        .some((table) => table.setting === 'zeroOneShareTable')) throw new Error('obsolete counts entered the corrected table');
      if (boardMetricBackfills.has(key)) throw new Error('bulk backfill started without a click');
    }, saved);
    await page.waitForFunction((key) => boardMetricSources.get(key)?.status === 'ready', saved.key);
    assert.equal(await page.locator('.board-metric-backfill').innerText(), 'Backfill saved wins (2)');
    assert.equal(await page.locator('.board-metric-backfill-status').innerText(), '');
    const stopped = await page.evaluate(({ key }) => {
      resultRanks.querySelector('.board-metric-backfill').click();
      resultRanks.querySelector('.board-metric-backfill').click();
      return boardMetricBackfillProgress(key);
    }, saved);
    assert.deepEqual(stopped, { total: 3, measured: 0, unavailable: 1,
      failed: 0, active: 1, checked: 1, remaining: 2 });
    await page.waitForFunction((key) => history[key].slice(-3).every((r) =>
      !['loading', 'running'].includes(boardMetricJobs.get(r)?.status)), saved.key);
    assert.equal(await page.evaluate((key) => history[key].slice(-3)
      .filter((r) => BoardMetrics.hasFractions(r.boardMetrics)).length, saved.key), 1);
    assert.deepEqual(await page.evaluate((key) => boardMetricBackfillProgress(key), saved.key),
      { total: 3, measured: 1, unavailable: 1, failed: 0, active: 0, checked: 2, remaining: 1 });
    assert.equal(await page.locator('.board-metric-backfill-summary').innerText(),
      '2/3 checked · 1 measured · 1 saved board unavailable · 1 remaining');
    assert.equal(await page.locator('.board-metric-backfill-status').innerText(), 'Paused');
    assert.equal(await page.locator('.board-metric-backfill').innerText(), 'Resume backfill (1)');
    assert.deepEqual(await page.locator('.board-metric-backfill-panel progress')
      .evaluate((el) => [el.value, el.max]), [2, 3]);
    if (shotDir) await page.locator('.board-metric-backfill-panel').screenshot({ path: path.join(shotDir, 'minesweeper-backfill-paused.png') });
    assert.deepEqual(await page.evaluate(async (key) => {
      const wins = history[key].filter((r) => r.outcome === 'win');
      return boardMetricCandidates([wins[0]], wins)
        .filter((table) => ['zeroOneShareTable', 'zeroOpeningTable'].includes(table.setting))
        .map((table) => table.wins.length);
    }, saved.key), [1, 2]);
    assert.equal(await page.evaluate((key) => history[key].at(-3).boardMetrics.zeroOpenedZeroOneCells,
      saved.key), saved.metrics.zeroOpenedZeroOneCells);
    // Read after the write transaction, then reload the real persisted history.
    // A partial batch must be useful and resumable without replaying its first win.
    assert.equal(await page.evaluate(async (key) => {
      const request = db.transaction(RECORD_STORE).objectStore(RECORD_STORE)
        .getAll(IDBKeyRange.bound([key, -Infinity], [key, Infinity]));
      const stored = await new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
      });
      return stored.slice(-3).filter((r) => BoardMetrics.hasFractions(r.boardMetrics)).length;
    }, saved.key), 1);
    await reloadStored(page);
    await page.waitForFunction(() => preferenceUIReady && history !== null);
    await page.evaluate(async ({ key, endedAt }) => {
      settings.playMode = 'standard';
      await renderResult(history[key].find((r) => r.endedAt === endedAt), history[key]);
    }, saved);
    await page.waitForFunction((key) => boardMetricSources.get(key)?.status === 'ready', saved.key);
    assert.equal(await page.locator('.board-metric-backfill').innerText(), 'Backfill saved wins (1)');
    assert.equal(await page.locator('.board-metric-backfill-status').innerText(), '');
    assert.equal(await page.evaluate((key) => boardMetricBackfillProgress(key).measured, saved.key), 1);
    // A saved board whose read aborts stops the backfill with the failure
    // shown, starting no further read (after a forced close one would throw),
    // and its reload button lets the backfill take that win again. A measured
    // win loses one stored measurement, so two wins wait.
    await page.evaluate((key) => new Promise((resolve, reject) => {
      const record = history[key].at(-3);
      const tx = db.transaction(RECORD_STORE, 'readwrite');
      const store = tx.objectStore(RECORD_STORE);
      const get = store.get([key, record.endedAt]);
      get.onsuccess = () => {
        const { zeroOpenedZeroOneCells, ...kept } = get.result.boardMetrics;
        store.put({ ...get.result, boardMetrics: kept }, [key, record.endedAt]);
      };
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    }), saved.key);
    const showSavedResult = async () => {
      await page.waitForFunction(() => preferenceUIReady && history !== null);
      await page.evaluate(async ({ key, endedAt }) => {
        settings.playMode = 'standard';
        await renderResult(history[key].find((r) => r.endedAt === endedAt), history[key]);
      }, saved);
      await page.waitForFunction((key) => boardMetricSources.get(key)?.status === 'ready', saved.key);
    };
    await reloadStored(page);
    await showSavedResult();
    await page.evaluate(() => {
      window.traceReadsAfterAbort = 0;
      window.traceReadAborted = false;
      const original = db.transaction;
      db.transaction = function (stores, ...rest) {
        if (stores === TRACE_STORE && window.traceReadAborted) window.traceReadsAfterAbort++;
        const tx = original.call(this, stores, ...rest);
        if (stores === TRACE_STORE && !window.traceReadAborted) {
          window.traceReadAborted = true;
          queueMicrotask(() => tx.abort());
        }
        return tx;
      };
    });
    assert.equal(await page.locator('.board-metric-backfill').innerText(), 'Backfill saved wins (2)');
    await page.locator('.board-metric-backfill').click();
    await page.waitForFunction((key) => !boardMetricBackfills.has(key), saved.key);
    assert.equal(await page.evaluate(() => window.traceReadsAfterAbort), 0, 'no read starts after the aborted one');
    assert.match(await page.locator('.board-metric-backfill-error').innerText(), /^Backfill failed: Could not read the saved board: transaction aborted/);
    assert.equal(await page.evaluate((key) => boardMetricBackfillProgress(key).failed, saved.key), 1);
    assert.equal(await page.locator('.board-metric-backfill').innerText(), 'Backfill saved wins (1)',
      'the failed win leaves the backfill count');
    const reloadFailed = page.locator('.board-metric-backfill-error button', { hasText: 'Reload the page' });
    assert.equal(await reloadFailed.isVisible(), true);
    await navigateStored(page, () => reloadFailed.click());
    await showSavedResult();
    assert.equal(await page.locator('.board-metric-backfill').innerText(), 'Backfill saved wins (2)',
      'after the reload the failed win waits again');
    await page.locator('.board-metric-backfill').click();
    await page.waitForFunction((key) => !boardMetricBackfills.has(key), saved.key);
    assert.equal(await page.evaluate((key) => history[key].slice(-3)
      .filter((r) => BoardMetrics.hasFractions(r.boardMetrics)).length, saved.key), 2);
    assert.equal(await page.evaluate((key) => boardMetricJobs.has(history[key].at(-2)), saved.key), false,
      'unavailable boards never enter the calculation queue');
    assert.deepEqual(await page.evaluate((key) => [history[key].at(-3), history[key].at(-1)]
      .map((record) => boardMetricJobs.get(record)?.status), saved.key), ['done', 'done'],
    'both waiting wins, the one whose read failed included, are measured after the reload');
    assert.deepEqual(await page.evaluate((key) => boardMetricBackfillProgress(key), saved.key),
      { total: 3, measured: 2, unavailable: 1, failed: 0, active: 0, checked: 3, remaining: 0 });
    assert.equal(await page.locator('.board-metric-backfill-panel').count(), 0,
      'no idle progress panel when unavailable boards are the only remainder');
    assert(await page.evaluate((key) => history[key].slice(-3).filter((r) => BoardMetrics.hasFractions(r.boardMetrics))
      .every((r) => Number.isSafeInteger(r.hzini) && r.boardMetrics.chord.upper === 100), saved.key));
    const exhausted = await page.evaluate(async ({ key, endedAt }) => {
      const base = history[key].find((r) => r.endedAt === endedAt);
      const missing = history[key].at(-2);
      boardMetricJobs.set(missing, { status: 'error', error: 'deliberate backfill failure' });
      const failed = boardMetricStatusBox(base);
      const errorVisible = failed.querySelector('[role=alert]').textContent;
      const failedPanel = failed.querySelector('.board-metric-backfill-panel') !== null;
      const oldMetrics = missing.boardMetrics;
      missing.boardMetrics = { ...base.boardMetrics };
      boardMetricJobs.delete(missing);
      const allMeasuredIsHidden = boardMetricStatusBox(base).hidden;
      missing.boardMetrics = oldMetrics;
      boardMetricJobs.set(missing, { status: 'unavailable' });
      return { errorVisible, failedPanel, allMeasuredIsHidden };
    }, saved);
    assert.deepEqual(exhausted, { errorVisible: 'Backfill failed: deliberate backfill failure Reload the page',
      failedPanel: false, allMeasuredIsHidden: true });

    // The reported regression: exhausting a batch must stay exhausted over
    // repeated reloads, even though one historic win has no saved board.
    for (let i = 0; i < 2; i++) {
      await reloadStored(page);
      await page.waitForFunction(() => preferenceUIReady && history !== null);
      await page.evaluate(async ({ key, endedAt }) => {
        settings.playMode = 'standard';
        await renderResult(history[key].find((r) => r.endedAt === endedAt), history[key]);
      }, saved);
      await page.waitForFunction((key) => boardMetricSources.get(key)?.status === 'ready', saved.key);
      assert.deepEqual(await page.evaluate((key) => boardMetricBackfillProgress(key), saved.key),
        { total: 3, measured: 2, unavailable: 1, failed: 0, active: 0, checked: 3, remaining: 0 });
      assert.equal(await page.locator('.board-metric-backfill-panel').count(), 0);
      assert.equal(await page.evaluate((key) => history[key].some((r) => boardMetricJobs.has(r)), saved.key), false,
        'reloading neither repeats completed work nor attempts unavailable boards');
    }

    // An index read failure must remain visible, not look like no work.
    await page.evaluate(({ key }) => {
      const original = db.transaction;
      db.transaction = function (...args) {
        const tx = original.apply(this, args);
        queueMicrotask(() => tx.abort());
        return tx;
      };
      boardMetricSourcesChanged(key);
      db.transaction = original;
    }, saved);
    await page.waitForFunction((key) => boardMetricSources.get(key)?.status === 'error', saved.key);
    assert.match(await page.locator('.board-metric-status [role=alert]').innerText(), /Could not check saved boards/);
    assert.equal(await page.locator('.board-metric-backfill').count(), 0);
    assert.match(await page.evaluate(async ({ key, endedAt }) => {
      settings.shownThings.boardMetricFacts = false;
      const text = boardMetricStatusBox(history[key].find((r) => r.endedAt === endedAt)).textContent;
      settings.shownThings.boardMetricFacts = true;
      return text;
    }, saved), /Could not check saved boards/, 'hiding progress cannot hide source read failures');

    // A transaction that cannot open (the browser is closing the connection
    // before its close event) fails each read visibly too, with its reload
    // button, instead of staying at loading. A synchronous failure inside
    // loadBoardMetricSources must not re-enter refreshBoardMetricStatus and
    // duplicate the alert.
    await page.evaluate(({ key }) => {
      const original = db.transaction;
      db.transaction = () => { throw new DOMException('The database connection is closing.', 'InvalidStateError'); };
      boardMetricSourcesChanged(key);
      db.transaction = original;
    }, saved);
    const sourceAlert = page.locator('.board-metric-status [role=alert]', {
      hasText: 'Could not check saved boards: InvalidStateError',
    });
    assert.equal(await sourceAlert.count(), 1, 'synchronous source-check failure renders one alert');
    assert.equal(await sourceAlert.locator('button', { hasText: 'Reload the page' }).count(), 1,
      'source-check alert has its reload button');

    await page.evaluate(({ key, endedAt }) => {
      const original = db.transaction;
      db.transaction = () => { throw new DOMException('The database connection is closing.', 'InvalidStateError'); };
      const record = history[key].find((r) => r.endedAt === endedAt);
      delete record.boardMetrics;
      boardMetricJobs.delete(record);
      requestBoardMetrics(record);
      db.transaction = original;
    }, saved);
    assert.deepEqual(await page.evaluate(({ key, endedAt }) => [boardMetricSources.get(key),
      boardMetricJobs.get(history[key].find((r) => r.endedAt === endedAt))].map(({ status, error }) => ({ status, error })), saved), [
      { status: 'error', error: 'Could not check saved boards: InvalidStateError: The database connection is closing.' },
      { status: 'error', error: 'Could not read the saved board: InvalidStateError: The database connection is closing.' },
    ]);
    for (const text of ['Board measurement failed: Could not read the saved board: InvalidStateError',
      'Could not check saved boards: InvalidStateError']) {
      const alert = page.locator('.board-metric-status [role=alert]', { hasText: text });
      assert.equal(await alert.count(), 1, text);
      assert.equal(await alert.locator('button', { hasText: 'Reload the page' }).count(), 1, text + ' has its reload button');
    }

    // Availability is derived from the source, not an irreversible skip flag.
    // Restoring a trace updates the index; refreshing its in-page catalog is
    // the same notification used after the game's own trace writes commit.
    await page.evaluate(async ({ key, endedAt }) => {
      boardMetricJobs.set(history[key].at(-2), { status: 'unavailable' });
      const get = db.transaction(TRACE_STORE).objectStore(TRACE_STORE).get(endedAt);
      const trace = await new Promise((resolve, reject) => {
        get.onsuccess = () => resolve(get.result); get.onerror = () => reject(get.error);
      });
      const tx = db.transaction(TRACE_STORE, 'readwrite');
      tx.objectStore(TRACE_STORE).put({ ...trace, endedAt: history[key].at(-2).endedAt });
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
      });
      boardMetricSourcesChanged(key);
    }, saved);
    await page.waitForFunction((key) => boardMetricSources.get(key)?.status === 'ready', saved.key);
    assert.equal(await page.evaluate((key) => boardMetricJobs.has(history[key].at(-2)), saved.key), false,
      'restoring a board clears an earlier unavailable result in the same page');
    assert.equal(await page.locator('.board-metric-backfill').innerText(), 'Backfill saved wins (1)');
    await reloadStored(page);
    await page.waitForFunction(() => preferenceUIReady && history !== null);
    await page.evaluate(async ({ key, endedAt }) => {
      await renderResult(history[key].find((r) => r.endedAt === endedAt), history[key]);
    }, saved);
    await page.waitForFunction((key) => boardMetricSources.get(key)?.status === 'ready', saved.key);
    assert.equal(await page.locator('.board-metric-backfill').innerText(), 'Backfill saved wins (1)');
    await page.evaluate(async () => {
      resultRanks.querySelector('.board-metric-backfill').click();
      resultRanks.querySelector('.board-metric-backfill').click();
    });
    await page.waitForFunction((key) => history[key].every(hasBoardMeasurements), saved.key);
    assert.equal(await page.evaluate((key) => boardMetricPausedBackfills.has(key), saved.key), false,
      'stopping the last board does not leave a paused batch after it finishes');
    assert.deepEqual(await page.evaluate((key) => boardMetricBackfillProgress(key), saved.key),
      { total: 3, measured: 3, unavailable: 0, failed: 0, active: 0, checked: 3, remaining: 0 });
    // The panel goes with the result's re-render after the last measurement,
    // which waits for the analysis workers, so it trails the measurements.
    await page.locator('.board-metric-backfill-panel').waitFor({ state: 'detached', timeout: 5000 });

    // Renderer fixtures are RAM-only. Existing HZiNi records remain comparable;
    // research ranges never become tables, and spread uses fixed bins.
    const rendered = await page.evaluate(async () => {
      settings.playMode = 'standard';
      settings.shownThings.averageCharts = settings.shownThings.relationshipCharts = false;
      settings.shownThings.workSpreadTable = true;
      settings.gameDataMetrics.hziniEfficiency = true;
      const now = Date.now();
      const metrics = BoardMetrics.analyze(3, 3, [false, false, false, false, true, false, false, false, false]).boardMetrics;
      const base = { outcome: 'win', endedAt: now, timeMs: 4000, states: [], actionEvaluations: [],
        bv3: 8, zini: 5, hzini: 6, boardChangingClicks: 8, noOpClicks: 0, flagsPlaced: 1,
        flagsRemoved: 0, mousePathPx: 100, maxAdjacent: 1, zeroCount: 0,
        boardMetrics: metrics };
      const records = [
        { ...base, endedAt: now - 3000, timeMs: 1000,
          boardMetrics: { ...metrics, workSpread: 1.05 } },
        { ...base, endedAt: now - 2000, timeMs: 2000,
          boardMetrics: { ...metrics, workSpread: 1.49,
            chord: { status: 'bounded', lower: 4, upper: 5 },
            logic: { status: 'complete', lower: 1, upper: 2 } } },
        { ...base, endedAt: now - 1000, timeMs: 3000,
          boardMetrics: { ...metrics, version: 2 } }, base,
      ];
      // The session summary finds the shown game's board by its history key:
      // a real result is in history when it renders.
      history[modeKeyOf({ width: 3, height: 3, mines: 1 }, 'standard')] = records;
      await renderResult(base, records);
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const tables = Object.fromEntries([...resultRanks.querySelectorAll('.rank-list')]
        .filter((el) => !el.classList.contains('recent-placements') && !el.classList.contains('session-summary'))
        .map((el) => [el.querySelector('h4').textContent, el.querySelector('.rank-total').textContent]));
      return { tables, values: [...resultRanks.querySelectorAll('.board-metric-value')].map((el) => el.textContent),
        details: [...resultRanks.querySelectorAll('.board-metric-detail')].map((el) => el.textContent),
        efficiency: document.querySelector('.board-time-profile .game-data-row[data-measurement="hziniEfficiency"] .game-data-value').textContent,
        labels: [...resultRanks.querySelectorAll('.board-metric-fact h4')].map((el) => el.textContent),
        controls: [...resultRanks.querySelectorAll('button')].map((el) => el.textContent) };
    });
    assert.equal(rendered.tables['HZiNi 6'], '#4 of 4Last place');
    assert(!Object.keys(rendered.tables).some((label) => /minimum clicks|RCW/.test(label)));
    assert(!rendered.controls.some((label) => /Refine|RCW/.test(label)));
    assert.equal(rendered.efficiency, '75%');
    assert.deepEqual(rendered.details, []);
    assert.deepEqual(rendered.labels, []);
    assert.equal(rendered.tables['0–1 share 0%'], '#3 of 3Last place');
    assert.equal(rendered.tables['zero-opening coverage 0%'], '#3 of 3Last place');
    assert.equal(rendered.tables['3BV spread 0.75–1.25 cells'], '#2 of 2Last place');
    assert.deepEqual(rendered.values, []);
    // Hover scrolls lower tables into view; compare document coordinates
    // so scrolling cannot masquerade as board reflow.
    const boardPosition = () => page.locator('#board').evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return { x: rect.left + scrollX, y: rect.top + scrollY, width: rect.width, height: rect.height };
    });
    const boardBefore = await boardPosition();
    // A table's title opens its full list; hovering it shows its help.
    const tableHelp = page.locator('.rank-list');
    const spreadHelp = tableHelp.getByRole('button', { name: '3BV spread 0.75–1.25 cells', exact: true });
    await spreadHelp.hover();
    const spreadTip = await page.locator('.chart-help-tip').innerText();
    assert(spreadTip.includes('root-mean-square'));
    assert(spreadTip.includes('This board: 1.225 cells'));
    assert(spreadTip.includes('Its table holds boards from 0.75 cells up to, not including, 1.25 cells.'));
    assert.deepEqual(await boardPosition(), boardBefore);
    await page.mouse.move(0, 0);
    await spreadHelp.focus();
    assert.equal(await page.locator('.chart-help-tip').isVisible(), true);
    await spreadHelp.evaluate((el) => el.blur());
    for (const [label, detail] of [['0–1 share 0%', '0 of 8 safe cells'],
      ['zero-opening coverage 0%', '0 of 8 safe cells']]) {
      const help = tableHelp.getByRole('button', { name: label, exact: true });
      await help.hover();
      const tip = await page.locator('.chart-help-tip').innerText();
      assert(tip.includes(detail));
      if (label.startsWith('0–1')) assert(tip.includes('Covered ones'));
      assert(tip.includes('nearest whole percentage point'));
      assert.deepEqual(await boardPosition(), boardBefore);
    }
    await page.mouse.move(0, 0);
    for (const width of [1440, 650]) {
      await page.setViewportSize({ width, height: 1050 });
      const overflow = await page.evaluate(() => [...document.querySelectorAll('.board-metric-fact, .rank-list')]
        .filter((el) => el.scrollWidth > el.clientWidth + 1).length);
      assert.equal(overflow, 0);
      if (shotDir) await page.screenshot({ path: path.join(shotDir, 'board-tools-' + width + '.png'), fullPage: true });
    }
    const edgeCases = await page.evaluate(async () => {
      const r = { outcome: 'win', hzini: 6, boardChangingClicks: 5,
        boardMetrics: { version: 1, workSpread: 1.2 } };
      const above100 = 100 * hziniEfficiencyOf(r);
      const noIdleStatus = boardMetricStatusBox(r).hidden;
      r.outcome = 'loss';
      const lossHasEfficiency = hziniEfficiencyOf(r) !== undefined;
      boardMetricJobs.set(r, { status: 'error', error: 'deliberate fixture failure' });
      const errorText = boardMetricStatusBox(r).querySelector('[role=alert]').textContent;
      return { above100, noIdleStatus, lossHasEfficiency, errorText };
    });
    assert.deepEqual(edgeCases, { above100: 120, noIdleStatus: true, lossHasEfficiency: false,
      errorText: 'Board measurement failed: deliberate fixture failure Reload the page' });
    assert.deepEqual(errors, []);

    // A restored win whose measurement write commits after the player opened
    // another saved game of the same mode: that game's view is drawn again
    // and counts the restored win measured; historical research fields inside
    // boardMetrics (e.g. zeroOneCells) are preserved in both RAM and IndexedDB.
    await page.evaluate(async ({ key }) => {
      const wins = history[key].filter((r) => r.outcome === 'win');
      delete wins[1].boardMetrics;
      boardMetricJobs.delete(wins[1]);
      // Legacy partial boardMetrics carrying a retired research field.
      const legacyBoardMetrics = { version: 1, workSpread: 1.5, zeroOneCells: 9 };
      wins[2].boardMetrics = { ...legacyBoardMetrics };
      boardMetricJobs.delete(wins[2]);
      await new Promise((resolve, reject) => {
        const tx = db.transaction(RECORD_STORE, 'readwrite');
        const store = tx.objectStore(RECORD_STORE);
        const req = store.get([key, wins[2].endedAt]);
        req.onsuccess = () => store.put({ ...req.result, boardMetrics: { ...legacyBoardMetrics } }, [key, wins[2].endedAt]);
        tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
      });
      window.otherRestoreTrace = await readStoredTrace(wins[0].endedAt);
      const restoreTrace = await readStoredTrace(wins[2].endedAt);
      const original = updateGameRecord;
      updateGameRecord = (historyKey, endedAt, change, onStored, onAborted) => {
        if (endedAt !== wins[2].endedAt) return original(historyKey, endedAt, change, onStored, onAborted);
        updateGameRecord = original;
        return original(historyKey, endedAt, change, () => { window.releaseRestoreCommit = onStored; }, onAborted);
      };
      window.pendingRestore = showSavedGame(wins[2], key, restoreTrace, Infinity);
    }, saved);
    await page.waitForFunction(() => window.releaseRestoreCommit !== undefined);
    await page.evaluate(async ({ key }) => {
      const wins = history[key].filter((r) => r.outcome === 'win');
      await showSavedGame(wins[0], key, window.otherRestoreTrace, Infinity);
    }, saved);
    const otherView = () => page.evaluate(({ key }) => ({
      shown: renderedResult.record === history[key].filter((r) => r.outcome === 'win')[0],
      summary: document.querySelector('.board-metric-backfill-summary')?.textContent ?? null,
    }), saved);
    assert.deepEqual(await otherView(), { shown: true, summary: '1/3 checked · 1 measured · 2 remaining' });
    await page.evaluate(async () => {
      window.releaseRestoreCommit();
      await window.pendingRestore;
    });
    // refreshBoardMetricView draws the view again without awaiting it.
    await page.waitForFunction(() => document.querySelector('.board-metric-backfill-summary')?.textContent
      === '2/3 checked · 2 measured · 1 remaining', null, { timeout: 5000 });
    assert.deepEqual(await otherView(), { shown: true, summary: '2/3 checked · 2 measured · 1 remaining' });
    assert.deepEqual(await page.evaluate(async ({ key }) => {
      const win = history[key].filter((r) => r.outcome === 'win')[2];
      const stored = await new Promise((resolve, reject) => {
        const tx = db.transaction(RECORD_STORE);
        const req = tx.objectStore(RECORD_STORE).get([key, win.endedAt]);
        tx.oncomplete = () => resolve(req.result);
        tx.onabort = () => reject(tx.error);
      });
      return {
        ramLegacy: win.boardMetrics.zeroOneCells,
        storedLegacy: stored.boardMetrics.zeroOneCells,
        ramComplete: hasBoardMeasurements(win),
        storedComplete: hasBoardMeasurements(stored),
      };
    }, saved), { ramLegacy: 9, storedLegacy: 9, ramComplete: true, storedComplete: true });
    // Opening that win again finds every measurement stored, so nothing is
    // written again (boardMetrics, the one object-valued measurement, is
    // planned only while the record lacks current board measurements).
    assert.deepEqual(await page.evaluate(async ({ key }) => {
      const win = history[key].filter((r) => r.outcome === 'win')[2];
      const original = updateGameRecord;
      const writes = [];
      updateGameRecord = (...args) => { writes.push(args[1]); return original(...args); };
      await showSavedGame(win, key, await readStoredTrace(win.endedAt), Infinity);
      updateGameRecord = original;
      return writes;
    }, saved), []);
    assert.deepEqual(errors, []);

    // A backfill win that finishes while a restored win is still measuring
    // waits for it (one job per mode); the restored win's commit resumes the
    // backfill, so the last win is measured and the backfill completes.
    let releaseBackfillWorker;
    let backfillWorkerRequested;
    const backfillWorkerHeld = new Promise((resolve) => { backfillWorkerRequested = resolve; });
    workerHold = { requested: backfillWorkerRequested, gate: new Promise((resolve) => { releaseBackfillWorker = resolve; }) };
    await page.evaluate(({ key }) => {
      for (const win of history[key].filter((r) => r.outcome === 'win')) {
        delete win.boardMetrics;
        boardMetricJobs.delete(win);
      }
      window.releaseRestoreCommit = undefined;
      boardMetricBackfills.add(key);
      continueBoardMetricBackfill(key);
    }, saved);
    await backfillWorkerHeld;
    await page.evaluate(async ({ key }) => {
      const wins = history[key].filter((r) => r.outcome === 'win');
      const backfilled = wins.find((win) => boardMetricJobs.get(win)?.status === 'running');
      const others = wins.filter((win) => win !== backfilled);
      window.backfillWins = { backfilled, restored: others[0], last: others[1] };
      const restoreTrace = await readStoredTrace(others[0].endedAt);
      const original = updateGameRecord;
      updateGameRecord = (historyKey, endedAt, change, onStored, onAborted) => {
        if (endedAt !== others[0].endedAt) return original(historyKey, endedAt, change, onStored, onAborted);
        updateGameRecord = original;
        return original(historyKey, endedAt, change, () => { window.releaseRestoreCommit = onStored; }, onAborted);
      };
      window.pendingRestore = showSavedGame(others[0], key, restoreTrace, Infinity);
    }, saved);
    await page.waitForFunction(() => window.releaseRestoreCommit !== undefined);
    workerHold = null;
    releaseBackfillWorker();
    await page.waitForFunction(() => boardMetricJobs.get(window.backfillWins.backfilled)?.status === 'done'
      && !boardMetricWorkerBusy, null, { timeout: 5000 });
    assert.deepEqual(await page.evaluate(() => ({
      restored: boardMetricJobs.get(window.backfillWins.restored)?.status,
      last: boardMetricJobs.get(window.backfillWins.last)?.status ?? null,
    })), { restored: 'running', last: null });
    await page.evaluate(async () => {
      window.releaseRestoreCommit();
      await window.pendingRestore;
    });
    await page.waitForFunction(({ key }) => hasBoardMeasurements(window.backfillWins.last)
      && !boardMetricBackfills.has(key) && !boardMetricWorkerBusy, saved, { timeout: 5000 });
    assert.deepEqual(await page.evaluate(({ key }) => boardMetricBackfillProgress(key), saved),
      { total: 3, measured: 3, unavailable: 0, failed: 0, active: 0, checked: 3, remaining: 0 });
    assert.deepEqual(errors, []);

    // An aborted record write (transaction aborted asynchronously after opening)
    // must leave the win unmeasured in RAM, count it as failed, stop backfill,
    // and show the backfill error with its reload button even when the failing
    // win is not the one displayed.
    await page.evaluate(async ({ key }) => {
      const wins = history[key].filter((r) => r.outcome === 'win');
      for (const win of wins.slice(1)) {
        delete win.boardMetrics;
        boardMetricJobs.delete(win);
      }
      await renderResult(wins[0], history[key]);
      const original = db.transaction;
      db.transaction = function (stores, mode, ...rest) {
        const tx = original.call(this, stores, mode, ...rest);
        if (stores === RECORD_STORE && mode === 'readwrite') {
          db.transaction = original;
          queueMicrotask(() => tx.abort());
        }
        return tx;
      };
    }, saved);
    assert.equal(await page.locator('.board-metric-backfill').innerText(), 'Backfill saved wins (2)');
    await page.locator('.board-metric-backfill').click();
    await page.waitForFunction(({ key }) => {
      const target = history[key].filter((r) => r.outcome === 'win')[1];
      return !boardMetricWorkerBusy && !boardMetricBackfills.has(key)
        && boardMetricJobs.get(target)?.status === 'error';
    }, saved, { timeout: 5000 });
    assert.deepEqual(await page.evaluate(({ key }) => {
      const wins = history[key].filter((r) => r.outcome === 'win');
      const alert = document.querySelector('.board-metric-backfill-error');
      return {
        measuredInRam: hasBoardMeasurements(wins[1]),
        secondQueued: boardMetricJobs.has(wins[2]),
        progress: boardMetricBackfillProgress(key),
        alert: alert?.textContent ?? null,
        button: alert?.querySelector('button')?.textContent ?? null,
      };
    }, saved), {
      measuredInRam: false,
      secondQueued: false,
      progress: { total: 3, measured: 1, unavailable: 0, failed: 1, active: 0, checked: 2, remaining: 1 },
      alert: 'Backfill failed: game record update failed: transaction aborted Reload the page',
      button: 'Reload the page',
    });
    assert.deepEqual(errors.splice(0), ['game record update failed: transaction aborted']);

    // Restoring an old unmeasured win whose record write aborts leaves RAM
    // unmeasured, marks the measurement failed with its reload button, and
    // keeps storageFailure's reload button in #backup-status.
    await page.evaluate(async ({ key }) => {
      const target = history[key].filter((r) => r.outcome === 'win')[2];
      const stored = await readStoredTrace(target.endedAt);
      window.cachedRestoreTrace = stored;
      const original = db.transaction;
      db.transaction = function (stores, mode, ...rest) {
        const tx = original.call(this, stores, mode, ...rest);
        if (stores === RECORD_STORE && mode === 'readwrite') {
          db.transaction = original;
          queueMicrotask(() => tx.abort());
        }
        return tx;
      };
      await showSavedGame(target, key, stored, Infinity);
    }, saved);
    assert.deepEqual(await page.evaluate(({ key }) => {
      const target = history[key].filter((r) => r.outcome === 'win')[2];
      return {
        measuredInRam: hasBoardMeasurements(target),
        job: boardMetricJobs.get(target),
        progress: boardMetricBackfillProgress(key),
        backupText: backupStatus.textContent,
        backupReload: backupStatus.querySelector('button')?.textContent ?? null,
        boardAlert: document.querySelector('.board-metric-status [role=alert]')?.textContent ?? null,
        backfillAlert: document.querySelector('.board-metric-backfill-error')?.textContent ?? null,
      };
    }, saved), {
      measuredInRam: false,
      job: { status: 'error', error: 'game record update failed: transaction aborted' },
      progress: { total: 3, measured: 1, unavailable: 0, failed: 2, active: 0, checked: 3, remaining: 0 },
      backupText: 'game record update failed: transaction aborted Reload the page',
      backupReload: 'Reload the page',
      boardAlert: 'Board measurement failed: game record update failed: transaction aborted Reload the page',
      backfillAlert: 'Backfill failed: game record update failed: transaction aborted Reload the page',
    });
    assert.deepEqual(errors.splice(0), ['game record update failed: transaction aborted']);

    // A measurement whose reply arrives after the database closed (site data
    // cleared): its save fails visibly without mutating RAM, counts as failed
    // in backfill progress, frees the worker, and stops the backfill instead
    // of stalling on a busy flag.
    await page.waitForFunction(() => !boardMetricWorkerBusy);
    let releaseWorker;
    let workerRequested;
    const workerHeld = new Promise((resolve) => { workerRequested = resolve; });
    workerHold = { requested: workerRequested, gate: new Promise((resolve) => { releaseWorker = resolve; }) };
    await page.evaluate(async ({ key }) => {
      const record = history[key].filter((r) => r.outcome === 'win')[0];
      delete record.boardMetrics;
      boardMetricJobs.delete(record);
      await renderResult(record, history[key]);
      boardMetricBackfills.add(key);
      requestBoardMetrics(record);
    }, saved);
    await workerHeld;
    const devtools = await page.context().newCDPSession(page);
    await devtools.send('Storage.clearDataForOrigin', { origin: new URL(ORIGIN).origin, storageTypes: 'indexeddb' });
    const forcedReason = 'the browser closed the saved-game database (site data cleared or a storage failure); reload this page';
    await page.waitForFunction(() => databaseClosedReason !== null);
    releaseWorker();
    await page.waitForFunction(({ key }) => !boardMetricWorkerBusy
      && boardMetricJobs.get(history[key].filter((r) => r.outcome === 'win')[0])?.status === 'error', saved);
    assert.deepEqual(await page.evaluate(({ key }) => {
      const record = history[key].filter((r) => r.outcome === 'win')[0];
      const alert = document.querySelector('.board-metric-status [role=alert]');
      const backfillAlert = document.querySelector('.board-metric-backfill-error');
      return {
        measuredInRam: hasBoardMeasurements(record),
        error: boardMetricJobs.get(record).error,
        backfill: boardMetricBackfills.has(key),
        progress: boardMetricBackfillProgress(key),
        alert: alert?.textContent ?? null,
        button: alert?.querySelector('button')?.textContent ?? null,
        backfillAlert: backfillAlert?.textContent ?? null,
        backfillButton: backfillAlert?.querySelector('button')?.textContent ?? null,
      };
    }, saved), {
      measuredInRam: false,
      error: 'game records not saved: ' + forcedReason,
      backfill: false,
      progress: { total: 3, measured: 0, unavailable: 0, failed: 3, active: 0, checked: 3, remaining: 0 },
      alert: 'Board measurement failed: game records not saved: ' + forcedReason + ' Reload the page',
      button: 'Reload the page',
      backfillAlert: 'Backfill failed: game records not saved: ' + forcedReason + '; game record update failed: transaction aborted Reload the page',
      backfillButton: 'Reload the page',
    });
    assert.deepEqual(errors.splice(0), [forcedReason, 'game records not saved: ' + forcedReason]);

    // Restoring an old unmeasured win after the database closed (synchronous
    // updateGameRecord throw): RAM stays unmeasured, #backup-status keeps its
    // reload button, and the error surfaces once for the error bar.
    await page.evaluate(async ({ key }) => {
      const target = history[key].filter((r) => r.outcome === 'win')[2];
      await showSavedGame(target, key, window.cachedRestoreTrace, Infinity);
    }, saved);
    assert.deepEqual(await page.evaluate(({ key }) => {
      const target = history[key].filter((r) => r.outcome === 'win')[2];
      return {
        measuredInRam: hasBoardMeasurements(target),
        job: boardMetricJobs.get(target),
        backupText: backupStatus.textContent,
        backupReload: backupStatus.querySelector('button')?.textContent ?? null,
        boardAlert: document.querySelector('.board-metric-status [role=alert]')?.textContent ?? null,
      };
    }, saved), {
      measuredInRam: false,
      job: { status: 'error', error: 'game records not saved: ' + forcedReason },
      backupText: 'game records not saved: ' + forcedReason + ' Reload the page',
      backupReload: 'Reload the page',
      boardAlert: 'Board measurement failed: game records not saved: ' + forcedReason + ' Reload the page',
    });
    assert.deepEqual(errors.splice(0), ['game records not saved: ' + forcedReason]);
    assert.deepEqual(refused, [], 'no request left the test origin');
    console.log('Board metrics browser: version-8 upgrade, source availability, completed-batch reloads, restored boards, visible read and write failures, a restored win saved behind another saved game, a backfill resumed when a restored win commits, stop/resume, persisted measurements, worker isolation, a measurement saved after the database closed, rounded cohorts and accessible tooltips passed.');
  } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
