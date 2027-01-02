'use strict';
// End-to-end recent-games transfer across hosts (separate browser contexts):
// - Host A plays real games (with mouse movement, an abandoned restart, and a
//   replay rating) beside a 40-day-old game, then clicks "export recent games".
// - The exported .jsonl.gz file includes only the last 30 days of judged game
//   records, full input traces, play spans, and replay ratings.
// - Host B imports the .jsonl.gz file: records, traces (with all 10 native
//   TypedArray types restored), play spans, and replay ratings persist across
//   reload, and opening the imported game's replay works with zero errors.
// - Re-importing the same file is an idempotent no-op.
// - Host C (which already has the plain history record without a trace) imports
//   the .jsonl.gz file and fills in the missing trace without overwriting the
//   stored record.
// - Corrupt gzip, wrong format headers, and pasted uncompressed .jsonl work as
//   specified.
//
// Usage: node tests/recent-games-transfer-browser-check.js PLAYWRIGHT_CORE_DIR chromium|firefox EXECUTABLE

const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const playwright = require(process.argv[2]);
const browserName = process.argv[3];
const { TEST_ORIGIN, assertServesCheckout, confineToTestOrigin, gotoStored, reloadStored } = require('./test-origin.js');

const ORIGIN = new URL(TEST_ORIGIN).origin;

async function openFreshPage(context, errors, url = ORIGIN + '/index.html') {
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  await gotoStored(page, url);
  await page.waitForFunction(() => !document.documentElement.classList.contains('game-booting') && history !== null);
  return page;
}

async function playOneLossWithMouse(page) {
  await page.evaluate(() => { settings.guardianAngel = false; });
  const first = page.locator('#board .cell').first();
  const box = await first.boundingBox();
  await page.mouse.move(box.x + 2, box.y + 2);
  await page.waitForTimeout(15);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(15);
  await first.click();
  await page.waitForTimeout(15);
  const mineIdx = await page.evaluate(() => cells.findIndex((cell) => cell.mine));
  const mineCell = page.locator('#board .cell').nth(mineIdx);
  const mineBox = await mineCell.boundingBox();
  await page.mouse.move(mineBox.x + mineBox.width / 2, mineBox.y + mineBox.height / 2);
  await page.waitForTimeout(15);
  await mineCell.click();
  await page.waitForFunction(() => gameState === 'lost');
}

(async () => {
  await assertServesCheckout();
  const launchOpts = { executablePath: process.argv[4], headless: true };
  if (browserName === 'chromium') launchOpts.args = ['--no-sandbox'];
  const browser = await playwright[browserName].launch(launchOpts);
  const refused = [];
  await confineToTestOrigin(browser, refused);

  try {
    const errors = [];

    //-------HOST A: seed an old (>30d) game, play a recent game + abandon a board + add feedback-------
    const hostA = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const pageA = await openFreshPage(hostA, errors);

    const oldEndedAt = Date.now() - 40 * 24 * 60 * 60 * 1000;
    const oldSpanId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    await pageA.evaluate(({ oldEndedAt: t, oldSpanId: spanId }) => new Promise((resolve, reject) => {
      const mode = '9x9/10@standard';
      const oldRecord = {
        endedAt: t, outcome: 'win', timeMs: 8000, bv3: 10,
        boardChangingClicks: 12, mousePathPx: 600,
      };
      const oldTrace = {
        endedAt: t, startedAt: t - 8000, mode, outcome: 'win', captureVersion: 9,
        sampleT: new Float64Array([0, 10]), sampleX: new Float32Array([10, 20]), sampleY: new Float32Array([10, 20]),
        sampleSourceT: new Float64Array([0, 10]), sampleTrusted: new Uint8Array([1, 1]),
        mergedSample: new Uint32Array([]), mergedX: new Float32Array([]), mergedY: new Float32Array([]),
        mergedSourceT: new Float64Array([]), mergedTrusted: new Uint8Array([]),
        finalBoard: { cells: [], hitIndices: [] }, events: [],
      };
      const oldSpan = {
        id: spanId, startedAt: t - 8000, lastSeenAt: t, endedAt: t,
        width: 9, height: 9, mines: 10, playMode: 'standard', ending: 'finished', safeRevealed: 71,
      };
      const tx = db.transaction([RECORD_STORE, TRACE_STORE, PLAY_SPAN_STORE, USERDATA_STORE], 'readwrite');
      tx.objectStore(RECORD_STORE).put(oldRecord, [mode, t]);
      tx.objectStore(TRACE_STORE).put(oldTrace);
      tx.objectStore(PLAY_SPAN_STORE).put(oldSpan);
      tx.objectStore(USERDATA_STORE).put({
        version: 1,
        entries: { [t + ':0']: { endedAt: t, stepIndex: 0, verdict: 'accurate', note: 'old' } },
      }, 'mentationFeedback');
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error || new Error('seed aborted'));
    }), { oldEndedAt, oldSpanId });

    await reloadStored(pageA);
    await pageA.waitForFunction(() => !document.documentElement.classList.contains('game-booting') && history !== null);

    // Play one real game to completion.
    await playOneLossWithMouse(pageA);
    await pageA.waitForFunction((oldT) => (history[modeKey()] || []).some((r) => r.endedAt > oldT), oldEndedAt);
    const recentRecord = await pageA.evaluate((oldT) => history[modeKey()].find((r) => r.endedAt > oldT), oldEndedAt);
    const recentMode = await pageA.evaluate(() => modeKey());
    assert.ok(recentRecord && recentRecord.endedAt > oldEndedAt, 'recent game saved');

    // Start a second board and restart it to create an abandoned playSpan.
    await pageA.locator('#face-button').click();
    await pageA.locator('#board .cell').first().click();
    await pageA.waitForFunction(() => gameState === 'playing');
    await pageA.locator('#face-button').click();
    await pageA.waitForFunction(() => gameState === 'ready');

    // Add a replay calibration rating on the recent game.
    await pageA.evaluate((endedAt) => new Promise((resolve) => {
      updateUserdata('mentationFeedback', (stored) => mentationFeedbackWith(stored,
        [{ endedAt, stepIndex: 0, verdict: 'accurate', note: 'recent-check' }]), (stored) => {
        replayFeedback = stored;
        resolve();
      });
    }), recentRecord.endedAt);

    // Export recent games from Host A.
    await pageA.locator('#export-recent-btn').click();
    await pageA.waitForFunction(() => !document.getElementById('export-recent-file').hidden
      && document.getElementById('backup-status').textContent.startsWith('recent games ready (last 30 days:'));
    const exportMeta = await pageA.evaluate(async () => {
      const link = document.getElementById('export-recent-file');
      const response = await fetch(link.href);
      const bytes = new Uint8Array(await response.arrayBuffer());
      return {
        download: link.download,
        status: document.getElementById('backup-status').textContent,
        bytes: Array.from(bytes),
      };
    });
    assert.match(exportMeta.download, /^minesweeper-friendly-recent-games-\d{4}-\d{2}-\d{2}\.jsonl\.gz$/);
    const gzBuffer = Buffer.from(exportMeta.bytes);
    assert.equal(gzBuffer[0], 0x1f, 'gzip magic byte 0');
    assert.equal(gzBuffer[1], 0x8b, 'gzip magic byte 1');

    const jsonlText = zlib.gunzipSync(gzBuffer).toString('utf8');
    const lines = jsonlText.trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(lines[0].format, 'minesweeper-friendly-recent-games');
    assert.equal(lines[0].formatVersion, 1);
    assert.equal(lines[0].windowDays, 30);

    const exportedRecords = lines.filter((l) => l.type === 'record');
    const exportedTraces = lines.filter((l) => l.type === 'trace');
    const exportedSpans = lines.filter((l) => l.type === 'playSpan');
    const exportedFeedback = lines.filter((l) => l.type === 'feedback');
    assert.equal(exportedRecords.length, 1, 'exports only the recent record, excluding 40-day-old game');
    assert.equal(exportedRecords[0].record.endedAt, recentRecord.endedAt);
    assert.equal(exportedTraces.length, 1, 'exports only the recent trace');
    assert.equal(exportedTraces[0].trace.endedAt, recentRecord.endedAt);
    assert.ok(exportedSpans.length >= 2, 'exports finished and abandoned recent play spans');
    assert.ok(exportedSpans.every((l) => l.span.id !== oldSpanId), 'excludes 40-day-old play span');
    assert.ok(exportedSpans.some((l) => l.span.ending === 'restarted'), 'includes restarted abandoned play span');
    assert.equal(exportedFeedback.length, 1, 'exports only recent replay rating');
    assert.equal(exportedFeedback[0].entry.endedAt, recentRecord.endedAt);

    await hostA.close();

    //-------HOST B: clean origin imports the .jsonl.gz file, verifies full data & replay-------
    const hostB = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const pageB = await openFreshPage(hostB, errors);

    await pageB.locator('#import-btn').click();
    await pageB.locator('#import-file-input').setInputFiles({
      name: exportMeta.download,
      mimeType: 'application/gzip',
      buffer: gzBuffer,
    });
    await pageB.waitForFunction(() => document.getElementById('backup-status').textContent.startsWith('imported 1 new game, 1 trace'));
    assert.equal(await pageB.locator('#import-panel').isHidden(), true, 'import panel closes after file import with empty text box');

    const hostBState = await pageB.evaluate(async ({ mode, endedAt }) => {
      const trace = await readStoredTrace(endedAt);
      const tx = db.transaction([RECORD_STORE, PLAY_SPAN_STORE, USERDATA_STORE]);
      const recReq = tx.objectStore(RECORD_STORE).get([mode, endedAt]);
      const spansReq = tx.objectStore(PLAY_SPAN_STORE).getAll();
      const fbReq = tx.objectStore(USERDATA_STORE).get('mentationFeedback');
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error);
      });
      return {
        ramRecordEndedAts: (history[mode] || []).map((r) => r.endedAt),
        dbRecordEndedAt: recReq.result?.endedAt ?? null,
        traceEndedAt: trace?.endedAt ?? null,
        traceTypes: trace ? [
          trace.sampleT, trace.sampleX, trace.sampleY, trace.sampleSourceT, trace.sampleTrusted,
          trace.mergedSample, trace.mergedX, trace.mergedY, trace.mergedSourceT, trace.mergedTrusted,
        ].map((a) => a.constructor.name) : null,
        finalBoardCells: trace?.finalBoard?.cells?.length ?? 0,
        spanCount: spansReq.result.length,
        hasRestartedSpan: spansReq.result.some((s) => s.ending === 'restarted'),
        ramSpanCount: playSpans.size,
        fbNote: fbReq.result?.entries?.[endedAt + ':0']?.note ?? null,
        ramFbNote: replayFeedback?.entries?.[endedAt + ':0']?.note ?? null,
      };
    }, { mode: recentMode, endedAt: recentRecord.endedAt });

    assert.deepEqual(hostBState.ramRecordEndedAts, [recentRecord.endedAt]);
    assert.equal(hostBState.dbRecordEndedAt, recentRecord.endedAt);
    assert.equal(hostBState.traceEndedAt, recentRecord.endedAt);
    assert.deepEqual(hostBState.traceTypes, [
      'Float64Array', 'Float32Array', 'Float32Array', 'Float64Array', 'Uint8Array',
      'Uint32Array', 'Float32Array', 'Float32Array', 'Float64Array', 'Uint8Array',
    ], 'all 10 trace typed arrays restored with exact native types');
    assert.equal(hostBState.finalBoardCells, 81, 'full finalBoard restored');
    assert.ok(hostBState.spanCount >= 2 && hostBState.hasRestartedSpan, 'play spans imported');
    assert.equal(hostBState.ramSpanCount, hostBState.spanCount, 'RAM playSpans matches IndexedDB');
    assert.equal(hostBState.fbNote, 'recent-check');
    assert.equal(hostBState.ramFbNote, 'recent-check');

    // Re-importing the exact same file is an idempotent no-op.
    await pageB.locator('#import-btn').click();
    await pageB.locator('#import-file-input').setInputFiles({
      name: exportMeta.download,
      mimeType: 'application/gzip',
      buffer: gzBuffer,
    });
    await pageB.waitForFunction(() => document.getElementById('backup-status').textContent.includes('imported 0 new games, 0 traces'));
    const dupStatus = await pageB.locator('#backup-status').textContent();
    assert.match(dupStatus, /skipped 1 duplicate game, 1 duplicate trace/);

    // Reload Host B into the imported game's replay to confirm full replay works!
    await gotoStored(pageB, ORIGIN + '/index.html?replay=' + recentRecord.endedAt);
    await pageB.waitForFunction(() => !document.documentElement.classList.contains('game-booting')
      && !document.getElementById('replay-controls').hidden);
    assert.equal(await pageB.locator('#replay-controls').isVisible(), true, 'imported game opens in replay');
    await hostB.close();

    //-------HOST C: trace backfill onto existing history-only record + uncompressed/corrupt checks-------
    const hostC = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const pageC = await openFreshPage(hostC, errors);

    // First import plain history JSON (record only, no trace).
    const plainHistory = JSON.stringify({ [recentMode]: [{ ...recentRecord, hzini: 99 }] });
    await pageC.evaluate((text) => importHistory(text), plainHistory);
    await pageC.waitForFunction(() => document.getElementById('backup-status').textContent.startsWith('imported 1 new games'));
    assert.equal(await pageC.evaluate((t) => readStoredTrace(t), recentRecord.endedAt), undefined,
      'plain history import stores no trace');

    // Now import the recent-games .jsonl.gz: record stays untouched, missing trace is filled in!
    await pageC.locator('#import-btn').click();
    await pageC.locator('#import-file-input').setInputFiles({
      name: exportMeta.download,
      mimeType: 'application/gzip',
      buffer: gzBuffer,
    });
    await pageC.waitForFunction(() => document.getElementById('backup-status').textContent.startsWith('imported 0 new games, 1 trace'));
    const afterBackfill = await pageC.evaluate(async ({ mode, endedAt }) => ({
      hzini: history[mode].find((r) => r.endedAt === endedAt)?.hzini ?? null,
      hasTrace: (await readStoredTrace(endedAt)) !== undefined,
    }), { mode: recentMode, endedAt: recentRecord.endedAt });
    assert.equal(afterBackfill.hzini, 99, 'existing stored record is not overwritten');
    assert.equal(afterBackfill.hasTrace, true, 'missing trace is filled in');

    // Corrupt gzip file fails loudly.
    await pageC.locator('#import-btn').click();
    await pageC.locator('#import-file-input').setInputFiles({
      name: 'bad.jsonl.gz',
      mimeType: 'application/gzip',
      buffer: Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0xff, 0xff, 0xff]),
    });
    await pageC.waitForFunction(() => document.getElementById('backup-status').textContent.startsWith('import failed:'));

    // Wrong format header fails loudly before writing anything.
    const wrongHeaderGz = zlib.gzipSync(Buffer.from('{"format":"other","formatVersion":1}\n'));
    await pageC.locator('#import-file-input').setInputFiles({
      name: 'wrong.jsonl.gz',
      mimeType: 'application/gzip',
      buffer: wrongHeaderGz,
    });
    await pageC.waitForFunction(() => document.getElementById('backup-status').textContent.includes('unrecognized file format'));

    // Pasted uncompressed .jsonl into #import-text imports cleanly and clears the box.
    const newEndedAt = Date.now() - 1000;
    const pastedJsonl = [
      JSON.stringify({ format: 'minesweeper-friendly-recent-games', formatVersion: 1, exportedAt: Date.now(), sinceMs: Date.now() - 30 * 86400000, windowDays: 30 }),
      JSON.stringify({ type: 'record', mode: recentMode, record: { endedAt: newEndedAt, outcome: 'win', timeMs: 4200, bv3: 8, boardChangingClicks: 10, mousePathPx: 500 } }),
    ].join('\n');
    await pageC.locator('#import-text').fill(pastedJsonl);
    await pageC.locator('#import-apply').click();
    await pageC.waitForFunction(() => document.getElementById('backup-status').textContent.startsWith('imported 1 new game, 0 traces'));
    assert.equal(await pageC.locator('#import-text').inputValue(), '', 'pasted recent-games JSONL clears the box');
    assert.equal(await pageC.evaluate(({ mode, endedAt }) => history[mode].some((r) => r.endedAt === endedAt),
      { mode: recentMode, endedAt: newEndedAt }), true, 'pasted record imported');

    await hostC.close();

    assert.deepEqual(errors, [], 'zero uncaught page errors');
    assert.deepEqual(refused, [], 'no request left the test origin');
    console.log(`recent-games-transfer (${browserName}): export, cross-host import, typed arrays, replay, dedup, trace backfill, and error handling passed`);
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
