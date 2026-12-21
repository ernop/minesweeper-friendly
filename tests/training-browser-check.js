'use strict';
// Training page end to end, only on the permanent test origin and in an
// isolated profile: the empty state, then a seeded synthetic Expert history
// whose summary the worker computes straight from IndexedDB, rendered with
// no page errors and with black neutral text; the problems page's drill
// counts and a failed read of them, a failed or unstartable read of saved
// move ratings (drill counts and workers still run), a feedback import's
// status, a launch
// clicked while saved data opens, stays waiting, or has failed, and a
// second launch click and a launch again after a back-forward restore.
//
// Usage: node tests/training-browser-check.js /path/to/playwright-core /path/to/chromium [states-screenshot.png]
const assert = require('node:assert/strict');
const { chromium } = require(process.argv[2]);
const Solver = require('../solver.js');
const GameRandom = require('../rng.js');
const { foundGame, missedGame } = require('./pattern-finds-fixture.js');

const { TEST_ORIGIN: ORIGIN, assertServesCheckout, confineToTestOrigin, gotoStored, reloadStored, onTestOrigin, navigateStored } = require('./test-origin.js');
const W = 30;
const H = 16;
const M = 99;

function neighbors(i) {
  const out = [];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const x = (i % W) + dx;
      const y = Math.floor(i / W) + dy;
      if ((dx || dy) && x >= 0 && x < W && y >= 0 && y < H) out.push(y * W + x);
    }
  }
  return out;
}

function threeBV(mine, adjacent) {
  const seen = new Uint8Array(W * H);
  let count = 0;
  for (let i = 0; i < W * H; i++) {
    if (mine[i] || adjacent[i] !== 0 || seen[i]) continue;
    count++;
    const stack = [i];
    while (stack.length) {
      const c = stack.pop();
      if (seen[c]) continue;
      seen[c] = 1;
      if (adjacent[c] === 0) for (const n of neighbors(c)) if (!mine[n]) stack.push(n);
    }
  }
  for (let i = 0; i < W * H; i++) if (!mine[i] && !seen[i]) count++;
  return count;
}

// A perfect-knowledge flagger: each still-covered safe cell is opened by
// flagging around a revealed neighboring number and chording it, or by a
// direct click when no number touches it. Every fourth chord is tried once
// before its flags are placed, so the budget has no-op clicks to report.
function flaggerGame(seed, endedAt, withFinalBoard) {
  const first = 0;
  const mine = Solver.randomPlacement(W, H, M, first, GameRandom.fromSeed(seed));
  const adjacent = mine.map((_, i) => neighbors(i).filter((n) => mine[n]).length);
  const open = new Uint8Array(W * H);
  const flagged = new Uint8Array(W * H);
  const events = [];
  let t = 1000;
  let clicks = 0;
  let noops = 0;
  let chords = 0;
  const flood = (start) => {
    const stack = [start];
    while (stack.length) {
      const c = stack.pop();
      if (open[c] || flagged[c]) continue;
      open[c] = 1;
      if (adjacent[c] === 0) for (const n of neighbors(c)) if (!open[n]) stack.push(n);
    }
  };
  // Stored traces carry a layout and pointer samples (storedTraceOf); one sample per input, on its square.
  events.push({ t: 0, kind: 'layout', left: 0, top: 0, width: W * 20 + 5, height: H * 20 + 5, boardWidth: W, boardHeight: H });
  const sampleT = [];
  const sampleX = [];
  const sampleY = [];
  const input = (kind, index) => {
    sampleT.push(t - 5);
    sampleX.push((index % W + 0.625) * 20);
    sampleY.push((Math.floor(index / W) + 0.625) * 20);
    events.push({ kind, index, t, atMs: t - 1000 });
    t += 280;
  };
  input('lup', first);
  clicks++;
  flood(first);
  for (let c = 0; c < W * H; c++) {
    if (mine[c] || open[c]) continue;
    const number = neighbors(c).find((n) => open[n] && adjacent[n] > 0);
    if (number === undefined) {
      input('lup', c);
      clicks++;
      flood(c);
      continue;
    }
    const toFlag = neighbors(number).filter((n) => mine[n] && !flagged[n]);
    if (chords++ % 4 === 0 && toFlag.length > 0) {
      input('lup', number);
      noops++;
    }
    for (const n of toFlag) {
      input('rdown', n);
      flagged[n] = 1;
      clicks++;
    }
    input('lup', number);
    clicks++;
    for (const n of neighbors(number)) if (!open[n] && !flagged[n]) flood(n);
  }
  const record = { endedAt, outcome: 'win', timeMs: events[events.length - 1].t - 1000, bv3: threeBV(mine, adjacent),
    boardChangingClicks: clicks, noOpClicks: noops, flagsPlaced: flagged.reduce((a, b) => a + b, 0), actionEvaluations: [],
    seed, firstRevealIndex: first, rngVersion: GameRandom.VERSION, boardVersion: 'uniform-first-safe-fisher-yates-v1' };
  const trace = { endedAt, mode: '30x16/99@standard', outcome: 'win', seed, rngVersion: GameRandom.VERSION,
    boardVersion: 'uniform-first-safe-fisher-yates-v1', events, sampleT, sampleX, sampleY,
    ...(withFinalBoard ? { finalBoard: { cells: mine.map((m) => ({ mine: m })) } } : {}) };
  return { record, trace };
}

function lossRecord(endedAt, timeMs, mistakes, evidence) {
  return { endedAt, outcome: 'loss', timeMs, bv3: 170, boardChangingClicks: 60, noOpClicks: 4, actionEvaluations: [
    { version: 'action-evaluation-v1', action: 'reveal', actionNumber: 60, atMs: timeMs, selected: [5],
      result: 'death', mistakes, evidence } ] };
}

function fixture() {
  const start = Date.UTC(2026, 8, 21, 17);
  const records = [];
  const traces = [];
  // Each game carries the UTC offset its browser saved (UTC-7), except the
  // last loss, saved with none as games before 2026-09-26 were.
  const utcOffsetMin = -420;
  for (let i = 0; i < 6; i++) {
    const game = flaggerGame((i + 11).toString(16).padStart(32, '7'), start + i * 600000, i % 2 === 0);
    records.push({ ...game.record, utcOffsetMin, states: i % 2 === 0 ? ['1.5 click'] : [] });
    traces.push(game.trace);
  }
  records.push({ ...lossRecord(start + 100000, 34000, ['opened-proven-mine'], { safeAvailable: true, knowledge: 'proven-mine' }),
    utcOffsetMin });
  records.push({ ...lossRecord(start + 200000, 41000, [], { chosenRisk: 0.5, bestRisk: 0.5, boardProgress: 0.7 }), utcOffsetMin });
  records.push(lossRecord(start + 300000, 2500, [], { boardProgress: 0.01 }));
  // Two Beginner losses where a 1-1 was the only way forward: found once, missed twice.
  const beginner = [foundGame(start - 3600000), missedGame(start - 1800000)];
  traces.push(...beginner);
  return { history: { '30x16/99@standard': records,
    '9x9/10@standard': beginner.map((t) => ({ endedAt: t.endedAt, outcome: 'loss', timeMs: 2000 })) }, traces, records };
}

(async () => {
  await assertServesCheckout();
  const browser = await chromium.launch({ executablePath: process.argv[3], headless: true, args: ['--no-sandbox'] });
  const refused = [];
  await confineToTestOrigin(browser, refused);
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage();
    // Escape's return to the game lands on a stub. The route is set before the
    // page starts its workers: set later, Playwright adds interception to each
    // live worker, and one closing at that moment left page.route waiting
    // forever (about one run in 15).
    await page.route(onTestOrigin('index.html'), (route) => route.fulfill({ contentType: 'text/html', body: '<!DOCTYPE html><title>game</title>' }));
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });

    await gotoStored(page, ORIGIN + 'training.html');
    await page.waitForFunction(() => /No saved Expert games/.test(document.getElementById('training-status').textContent));
    assert.equal(await page.locator('#training-now').isVisible(), false, 'no measured sections without Expert games');
    assert.equal(await page.locator('#training-plan').isVisible(), true, 'the plan is readable before any games');
    // The problems page's database is absent: reading its drills, even just
    // after a listing named it (another tab deleted it since), never creates
    // it empty.
    const problemDatabases = await page.evaluate(async () => {
      const databases = indexedDB.databases;
      indexedDB.databases = async () => [{ name: PROBLEM_DB_NAME, version: 3 }];
      try {
        await loadProblemsDrillProgress();
      } finally {
        indexedDB.databases = databases;
      }
      return (await indexedDB.databases()).map((known) => known.name).filter((name) => name === PROBLEM_DB_NAME);
    });
    assert.deepEqual(problemDatabases, [], 'an absent problems database is never created');

    const { history, traces, records } = fixture();
    await page.evaluate(async ({ history, traces }) => {
      await new Promise((resolve, reject) => {
        const tx = db.transaction([RECORD_STORE, TRACE_STORE], 'readwrite');
        for (const [key, list] of Object.entries(history)) {
          for (const record of list) tx.objectStore(RECORD_STORE).put(record, [key, record.endedAt]);
        }
        for (const trace of traces) tx.objectStore(TRACE_STORE).put(trace);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    }, { history, traces });
    // The problems page's database, as that page creates it, with one solved
    // and one missed Last-flag attempt and one skill drill's totals.
    await page.evaluate(() => new Promise((resolve, reject) => {
      const request = indexedDB.open(PROBLEM_DB_NAME, 3);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(ATTEMPT_STORE, { keyPath: 'startedAt' });
        request.result.createObjectStore(PREFERENCE_STORE);
        request.result.createObjectStore(POINTING_STORE, { keyPath: 'startedAt' });
        request.result.createObjectStore(DRILL_STORE, { keyPath: 'startedAt' });
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const tx = request.result.transaction([DRILL_STORE, PREFERENCE_STORE], 'readwrite');
        tx.objectStore(DRILL_STORE).put({ startedAt: 1, protocol: 'last-flag-v1', outcome: 'solved' });
        tx.objectStore(DRILL_STORE).put({ startedAt: 2, protocol: 'last-flag-v1', outcome: 'missed' });
        tx.objectStore(PREFERENCE_STORE).put({ 'endgame-finish': { attempts: 4, solved: 3 } }, 'skillDrills');
        tx.oncomplete = () => {
          request.result.close();
          resolve();
        };
        tx.onabort = () => reject(tx.error);
      };
    }));
    await reloadStored(page);
    await page.waitForFunction(() => /Computed from/.test(document.getElementById('training-status').textContent));
    await page.waitForFunction(() => document.getElementById('training-traits').dataset.status === 'ready'
      && document.getElementById('training-mind-map').dataset.status === 'ready');
    await page.waitForFunction(() => ['ready', 'empty', 'error'].includes(document.getElementById('training-patterns').dataset.status));
    assert.equal(await page.evaluate(() => document.getElementById('training-patterns').dataset.status), 'ready',
      await page.locator('#training-patterns').innerText());
    const patternRows = await page.locator('#training-patterns tbody tr').allInnerTexts();
    assert.deepEqual(patternRows.map((r) => r.split('\t').map((c) => c.trim()).slice(1)), [
      ['Any pattern', '3', '33% (0\u201350%)', '2', '2', '450 ms of 1', '33% of 3', 'needs 20 earlier and 20 latest'],
      ['1-1', '3', '33% (0\u201350%)', '2', '2', '450 ms of 1', '33% of 3', 'needs 20 earlier and 20 latest'],
    ], 'one find and two misses, both misses ending their games');
    assert.equal(await page.locator('#training-patterns tbody tr:nth-child(2) .training-mini-board').count(), 1, '1-1 shows its diagram');
    assert.equal(await page.locator('#training-patterns a.training-drill-link').getAttribute('href'), 'problems.html#problems-missed');
    assert.match(await page.locator('#training-patterns').innerText(),
      /From 8 traced Standard games on all three sizes; the latest 8 since 2026-09-21\. Not counted: 3 without a saved trace\./);

    assert.match(await page.locator('#training-status').innerText(), /Computed from 9 saved Expert games/);
    assert.equal(await page.locator('#training-status-reload').isHidden(), true, 'reload button hidden on normal load');
    await page.waitForFunction(() => /1 Last-flag solved/.test(document.getElementById('training-mind-map').innerText));
    assert.match(await page.locator('#training-mind-map').innerText(), /3\/4 \(75%\)/, 'skill drill totals from the problems page');

    // A feedback import reports its count after the scoreboard redraws; a
    // file with a malformed entry is refused whole.
    const importFeedback = (entries) => page.locator('#training-inspector input[type="file"]').setInputFiles({
      name: 'feedback.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ entries })) });
    await importFeedback([{ endedAt: 5, stepIndex: 2, verdict: 'accurate' }]);
    await page.locator('#training-inspector', { hasText: 'Imported 1 feedback entries.' }).waitFor();
    assert.match(await page.locator('#training-inspector').innerText(), /Reviewed 1 move across 1 game/);
    await importFeedback([{ endedAt: 'x', stepIndex: 2, verdict: 'wrong' }]);
    await page.locator('#training-inspector', { hasText: 'Import failed: 1 entries lack a numeric endedAt or stepIndex' }).waitFor();
    assert.match(await page.locator('#training-inspector').innerText(), /Reviewed 1 move across 1 game/);
    // An import whose save aborts holds the status line with its reload
    // button; the import that then saves withdraws it.
    const summaryStatus = await page.locator('#training-status').innerText();
    await page.evaluate(() => {
      const transaction = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function (stores, mode) {
        const tx = transaction.call(this, stores, mode);
        if (mode === 'readwrite') {
          IDBDatabase.prototype.transaction = transaction;
          tx.commit = () => tx.abort();
        }
        return tx;
      };
    });
    await importFeedback([{ endedAt: 6, stepIndex: 1, verdict: 'wrong' }]);
    await page.waitForFunction(() => /^mentationFeedback save failed: /.test(document.getElementById('training-status').textContent));
    assert.equal(await page.locator('#training-status-reload').isVisible(), true, 'a failed import save offers reload');
    assert.deepEqual(errors.splice(0).map((message) => /^mentationFeedback save failed: /.test(message)), [true]);
    await importFeedback([{ endedAt: 6, stepIndex: 1, verdict: 'wrong' }]);
    await page.locator('#training-inspector', { hasText: 'Imported 1 feedback entries.' }).waitFor();
    assert.equal(await page.locator('#training-status').innerText(), summaryStatus, 'the import that saved withdraws its failure');
    assert.equal(await page.locator('#training-status-reload').isHidden(), true);
    assert.match(await page.locator('#training-inspector').innerText(), /Reviewed 2 moves across 2 games/);
    // Saved ratings read after the mind-map worker answers: the scoreboard
    // says they are being read, offering no export of an empty list, and is
    // drawn again with them once the read completes.
    const lateRatings = await context.newPage();
    lateRatings.on('pageerror', (error) => errors.push(error.message));
    await lateRatings.addInitScript(() => {
      const getAllKeys = IDBObjectStore.prototype.getAllKeys;
      window.heldUserdataRead = null;
      IDBObjectStore.prototype.getAllKeys = function (...args) {
        const tx = this.transaction;
        if (window.heldUserdataRead === null && this.name === 'userdata' && tx.mode === 'readonly') {
          let handler = null;
          Object.defineProperty(tx, 'oncomplete', { get: () => handler, set: (fn) => { handler = fn; } });
          window.heldUserdataRead = [];
          tx.addEventListener('complete', (event) => window.heldUserdataRead.push(() => handler.call(tx, event)));
        }
        return getAllKeys.apply(this, args);
      };
    });
    await gotoStored(lateRatings, ORIGIN + 'training.html');
    await lateRatings.waitForFunction(() => document.getElementById('training-inspector').dataset.status === 'ready'
      && heldUserdataRead !== null && heldUserdataRead.length === 1);
    assert.match(await lateRatings.locator('#training-inspector').innerText(), /Reading your saved move ratings\./);
    assert.equal(await lateRatings.locator('#training-inspector button', { hasText: 'Export feedback JSON' }).count(), 0);
    await lateRatings.evaluate(() => heldUserdataRead.shift()());
    await lateRatings.locator('#training-inspector', { hasText: 'Reviewed 2 moves across 2 games' }).waitFor();
    await lateRatings.close();
    // A failed read of saved ratings: the scoreboard says they could not be
    // read instead of still reading them, beside the status line's error and
    // Reload, and the problems page's drill counts, in their own database,
    // are still read.
    const failedRatings = await context.newPage();
    const failedRatingsErrors = [];
    failedRatings.on('pageerror', (error) => failedRatingsErrors.push(error.message));
    await failedRatings.addInitScript(() => {
      const getAll = IDBObjectStore.prototype.getAll;
      let aborted = false;
      IDBObjectStore.prototype.getAll = function (...args) {
        const request = getAll.apply(this, args);
        if (!aborted && this.name === 'userdata' && this.transaction.mode === 'readonly') {
          aborted = true;
          this.transaction.abort();
        }
        return request;
      };
    });
    await gotoStored(failedRatings, ORIGIN + 'training.html');
    await failedRatings.waitForFunction(() => document.getElementById('training-inspector').dataset.status === 'ready');
    await failedRatings.locator('#training-status-reload').waitFor();
    assert.match(await failedRatings.locator('#training-inspector').innerText(), /Your saved move ratings could not be read\./);
    assert.doesNotMatch(await failedRatings.locator('#training-inspector').innerText(), /Reading your saved move ratings/);
    await failedRatings.waitForFunction(() => problemsDrillState === 'read', null, { timeout: 5000 })
      .catch((error) => { throw new Error('the drill counts are not read after a failed userdata read', { cause: error }); });
    assert.doesNotMatch(await failedRatings.locator('#training-mind-map').innerText(), /reading\u2026/);
    assert.deepEqual(failedRatingsErrors.map((message) => /^userdata load failed: /.test(message)), [true]);
    await failedRatings.close();
    // A read that cannot start (the connection closing, so creating its
    // transaction throws): the same, and the workers still run.
    const unstartedRatings = await context.newPage();
    const unstartedErrors = [];
    unstartedRatings.on('pageerror', (error) => unstartedErrors.push(error.message));
    await unstartedRatings.addInitScript(() => {
      const transaction = IDBDatabase.prototype.transaction;
      let failed = false;
      IDBDatabase.prototype.transaction = function (storeNames, mode, ...rest) {
        if (!failed && storeNames === 'userdata' && (mode === undefined || mode === 'readonly')) {
          failed = true;
          throw new DOMException('The database connection is closing.', 'InvalidStateError');
        }
        return transaction.call(this, storeNames, mode, ...rest);
      };
    });
    await gotoStored(unstartedRatings, ORIGIN + 'training.html');
    await unstartedRatings.waitForFunction(() => document.getElementById('training-inspector').dataset.status === 'ready',
      null, { timeout: 15000 }).catch((error) => { throw new Error('the mind map is not drawn after a userdata read that cannot start', { cause: error }); });
    await unstartedRatings.waitForFunction(() => problemsDrillState === 'read', null, { timeout: 5000 });
    assert.equal(await unstartedRatings.locator('#training-status-reload').isVisible(), true);
    assert.match(await unstartedRatings.locator('#training-inspector').innerText(), /Your saved move ratings could not be read\./);
    assert.deepEqual(unstartedErrors.map((message) => /^userdata load failed: .*InvalidStateError/.test(message)), [true]);
    await unstartedRatings.close();
    assert.ok(await page.locator('#training-traits .training-val-pair').count() >= 2, 'ranked traits render aligned value/unit cells');
    assert.ok(await page.locator('#training-mind-map .training-mini-board').count() >= 2, 'technique diagrams render inline mini-boards');
    assert.equal(await page.locator('#training-mind-map .training-filter-btn').count(), 4, 'all-sizes / Exp / Int / Beg filter buttons');
    await page.locator('#training-mind-map .training-filter-btn[data-level="Expert"]').click();
    assert.equal(await page.locator('#training-mind-map .training-filter-btn[data-level="Expert"]').getAttribute('aria-pressed'), 'true');
    assert.match(await page.locator('#training-mind-map').innerText(), /Endgame pointless flagging/);
    assert.ok(await page.locator('#training-mind-map .training-game-picker option').count() >= 1, 'recent Expert thinking trace picker populated');
    const bestMs = Math.min(...records.filter((r) => r.outcome === 'win').map((r) => r.timeMs));
    const cards = await page.locator('.training-card').allInnerTexts();
    assert.equal(cards.length, 7);
    assert.match(cards[0], new RegExp((bestMs / 1000).toFixed(3).replace('.', '\\.') + ' s'));
    assert.equal(await page.locator('.training-stage').count(), 4);
    assert.equal(await page.locator('.training-stage-current').count(), 1);
    const currentStage = await page.locator('.training-stage-current h3').innerText();
    assert.match(currentStage, /^1\. Stop wasting inputs/, 'deliberate no-op clicks keep stage 1 current');
    assert.equal(await page.locator('.training-plan-current').getAttribute('id'), 'training-plan-economy');
    const budget = await page.locator('#training-budget').innerText();
    assert.match(budget, /Replayed 6 of the latest 6 wins from their saved inputs\./,
      'seed-rebuilt and saved-final-board traces both replay');
    assert.match(budget, /chord that opened two or more cells/);
    assert.match(budget, /click on a number still missing a flag/);
    assert.match(budget, /removable inputs/);
    const stages = await page.locator('#training-stages').innerText();
    assert.match(stages, /games reaching 20 s that are won/);
    assert.match(stages, /75%/, '6 wins among 8 games that reached 20 s');
    assert.match(stages, /50%/, 'one of two classified run losses had a safe move');
    assert.ok(await page.locator('#training-weeks tbody tr').count() >= 1);
    const openings = await page.locator('#training-openings').innerText();
    assert.match(openings, /first click in a corner\s+100%\s+6/, 'all six wins started in the top-left corner');
    assert.match(openings, /won after an opening\s+100%/);
    assert.equal(await page.locator('.training-state').count(), 1);
    const states = await page.locator('.training-state').innerText();
    assert.match(states, /^1\.5 click\s*1 day, 6 blocks/, 'three wins with the state alternate with three without');
    assert.match(states, /chords one flag short, per game/);
    assert.match(states, /Block rule: 3 of the 4 block pairs it needs so far/);
    assert.match(states, /Not counted, as no time zone was saved with them: 1 game without it that may have been played on that day\./,
      'the loss saved without an offset is named, not placed');
    if (process.argv[4]) await page.locator('#training-states').screenshot({ path: process.argv[4] });

    const nonBlack = await page.evaluate(() => {
      const offenders = [];
      for (const element of document.querySelectorAll('main *')) {
        if (element.closest('a') || element.closest('.training-error') || element.closest('.training-mini-board')) continue;
        const ownText = [...element.childNodes].some((node) => node.nodeType === 3 && node.textContent.trim() !== '');
        if (!ownText || element.getClientRects().length === 0) continue;
        const color = getComputedStyle(element).color;
        if (color !== 'rgb(0, 0, 0)') offenders.push(element.tagName + ' ' + color + ' ' + element.textContent.slice(0, 40));
      }
      return offenders;
    });
    assert.deepEqual(nonBlack, [], 'neutral text is pure black');

    assert.deepEqual(errors, []);
    // Every saved game excluded: the section stays and names what was not counted.
    const excluded = await page.evaluate(() => {
      renderTrainingPatterns({ records: 3, games: 0, latestGames: 0, latestFrom: null, minCompare: 20,
        untraced: 3, notReplayed: {}, rows: [{ all: { decided: 0 } }] });
      const section = document.getElementById('training-patterns');
      return { hidden: section.hidden, text: section.innerText };
    });
    assert.equal(excluded.hidden, false);
    assert.match(excluded.text, /No position yet where a pattern was the only way forward[\s\S]*From 0 traced Standard games on all three sizes\. Not counted: 3 without a saved trace\./);
    // A failure shows in the section with a reload and is thrown for the error bar.
    assert.equal(await page.evaluate(() => {
      try {
        renderTrainingPatternsError('Patterns failed: test');
      } catch (error) {
        return error.message;
      }
      return null;
    }), 'Patterns failed: test');
    assert.equal(await page.locator('#training-patterns[data-status="error"] button', { hasText: 'Reload the page' }).count(), 1);
    // A failed read of the problems page's drills shows beside the counts,
    // which read as unread rather than zero, and is thrown for the error bar.
    await page.addInitScript(() => {
      const open = IDBFactory.prototype.open;
      IDBFactory.prototype.open = function (name, ...rest) {
        if (name !== 'minesweeper-problems') return open.call(this, name, ...rest);
        const request = { error: new DOMException('the disk is unreadable', 'UnknownError') };
        setTimeout(() => request.onerror(), 0);
        return request;
      };
    });
    await reloadStored(page);
    const drillFailure = 'Problems drill counts failed: the disk is unreadable; reload this page to try again.';
    await page.locator('#training-mind-map .training-error', { hasText: drillFailure }).waitFor();
    assert.equal(await page.locator('#training-mind-map button', { hasText: 'Reload the page' }).count(), 1,
      'reload button shown beside drill count failure');
    assert.match(await page.locator('#training-mind-map').innerText(), /Last-flag unread/);
    assert.doesNotMatch(await page.locator('#training-mind-map').innerText(), /3\/4 \(75%\)/);
    assert.deepEqual(errors.splice(0), [drillFailure]);
    await navigateStored(page, () => page.keyboard.press('Escape'), onTestOrigin('index.html'));

    // A launch clicked before saved data has opened waits for it, saves the
    // chosen mode, and only then opens the game. A fresh profile whose game
    // database open is held until the check releases it.
    const launchContext = await browser.newContext();
    await launchContext.route(onTestOrigin('index.html'), (route) => route.fulfill({ contentType: 'text/html', body: '<!DOCTYPE html><title>game</title>' }));
    await launchContext.addInitScript(() => {
      const open = IDBFactory.prototype.open;
      let release;
      const released = new Promise((resolve) => { release = resolve; });
      window.releaseGameDatabase = () => release();
      IDBFactory.prototype.open = function (name, ...rest) {
        const request = open.call(this, name, ...rest);
        if (name !== 'minesweeper-friendly') return request;
        let onsuccess = null;
        Object.defineProperty(request, 'onsuccess', { get: () => onsuccess, set: (handler) => { onsuccess = handler; } });
        request.addEventListener('success', (event) => released.then(() => onsuccess(event)));
        return request;
      };
    });
    const launchPage = await launchContext.newPage();
    launchPage.on('pageerror', (error) => errors.push(error.message));
    await gotoStored(launchPage, ORIGIN + 'training.html');
    await launchPage.locator('[data-launch-mode="coach-no-waste"]').click();
    assert.match(await launchPage.locator('#training-status').innerText(), /Opening saved data before starting the game/);
    assert.equal(new URL(launchPage.url()).pathname, '/training.html', 'the game waits for the mode to be saved');
    // Still waiting after the deadline, the status says what can hold it up;
    // the launch still goes ahead once the data opens.
    await launchPage.locator('#training-status', { hasText: 'Saved data has not opened after 10 s, so the game has not started: '
      + 'another tab of this site may be holding it. Close the other tabs of this site, then reload this page.' })
      .waitFor({ timeout: 15000 });
    await navigateStored(launchPage, () => launchPage.evaluate(() => window.releaseGameDatabase()), onTestOrigin('index.html'));
    await gotoStored(launchPage, ORIGIN + 'training.html');
    await launchPage.evaluate(() => window.releaseGameDatabase());
    await launchPage.waitForFunction(() => db !== null);
    assert.deepEqual(await launchPage.evaluate(() => new Promise((resolve) => readAllUserdata((got) => {
      resolve([got.settings.playMode, got.settings.difficulty]);
    }))), ['coach-no-waste', 'expert']);
    await launchContext.close();

    // A launch saves its mode, then opens the game; a second click while it
    // does starts nothing. Restored from the back-forward cache after the
    // game opened, the page launches again. A 204 reply to the game page
    // keeps this page in place; each launch is counted where it saves.
    // Clicks come from the page, as Playwright's own wait for that
    // navigation to finish would never end.
    // Playwright turns real back-forward restores off in both browsers, so
    // the restore is the pageshow event a restore fires.
    const againContext = await browser.newContext();
    await againContext.route(onTestOrigin('index.html'), (route) => route.fulfill({ status: 204 }));
    const againPage = await againContext.newPage();
    againPage.on('pageerror', (error) => errors.push(error.message));
    await gotoStored(againPage, ORIGIN + 'training.html');
    await againPage.waitForFunction(() => db !== null);
    await againPage.evaluate(() => {
      window.launchSaves = 0;
      const save = persistSettingsEntries;
      persistSettingsEntries = (...args) => {
        window.launchSaves++;
        return save(...args);
      };
    });
    const launchSaves = () => againPage.evaluate(() => window.launchSaves);
    const launch = (times) => againPage.evaluate((times) => {
      for (let i = 0; i < times; i++) document.querySelector('[data-launch-mode="standard"]').click();
    }, times);
    await Promise.all([againPage.waitForRequest('**/index.html'), launch(2)]);
    assert.equal(await launchSaves(), 1, 'a second click while launching starts nothing');
    await launch(1);
    assert.equal(await launchSaves(), 1, 'a page that opened the game starts nothing more until it comes back');
    await againPage.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    await Promise.all([againPage.waitForRequest('**/index.html'), launch(1)]);
    assert.equal(await launchSaves(), 2, 'restored from the back-forward cache, the page launches again');
    assert.equal(new URL(againPage.url()).pathname, '/training.html');
    await againContext.close();

    // A launch clicked before saved data opened goes ahead once it opens, in
    // place of loading Training; restored from the back-forward cache, the
    // page then loads Training. The open is held back by replaying the
    // page's first indexedDB.open only when released.
    const earlyContext = await browser.newContext();
    await earlyContext.route(onTestOrigin('index.html'), (route) => route.fulfill({ status: 204 }));
    await earlyContext.addInitScript(() => {
      const open = IDBFactory.prototype.open;
      IDBFactory.prototype.open = function (name, version) {
        IDBFactory.prototype.open = open;
        const factory = this;
        const held = {};
        window.releaseStorageOpen = () => {
          const real = open.call(factory, name, version);
          Object.defineProperty(held, 'error', { get: () => real.error });
          for (const type of ['upgradeneeded', 'success', 'error', 'blocked']) {
            real.addEventListener(type, (event) => held['on' + type]?.(event));
          }
        };
        return held;
      };
    });
    const earlyPage = await earlyContext.newPage();
    earlyPage.on('pageerror', (error) => errors.push(error.message));
    await gotoStored(earlyPage, ORIGIN + 'training.html');
    await earlyPage.waitForFunction(() => typeof window.releaseStorageOpen === 'function' && db === null);
    await earlyPage.evaluate(() => document.querySelector('[data-launch-mode="standard"]').click());
    await Promise.all([earlyPage.waitForRequest('**/index.html'), earlyPage.evaluate(() => releaseStorageOpen())]);
    const patternsStatus = () => earlyPage.evaluate(() => document.getElementById('training-patterns').dataset.status);
    assert.equal(await earlyPage.evaluate(() => pendingLaunch), null, 'the launch is spent');
    assert(!['ready', 'empty'].includes(await patternsStatus()), 'the launch went ahead in place of loading Training');
    await earlyPage.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    await earlyPage.waitForFunction(() => ['ready', 'empty'].includes(document.getElementById('training-patterns').dataset.status),
      null, { timeout: 30000 });
    // If that launch's save fails, its message stays (Training does not
    // load to write its summary over it) and the next click launches. The
    // page's first read-write transaction aborts in place of its commit.
    const failPage = await earlyContext.newPage();
    failPage.on('pageerror', (error) => errors.push(error.message));
    let gameOpens = 0;
    failPage.on('request', (request) => { if (new URL(request.url()).pathname === '/index.html') gameOpens++; });
    await gotoStored(failPage, ORIGIN + 'training.html');
    await failPage.waitForFunction(() => typeof window.releaseStorageOpen === 'function' && db === null);
    await failPage.evaluate(() => {
      const transaction = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function (stores, mode) {
        const tx = transaction.call(this, stores, mode);
        if (mode === 'readwrite') {
          IDBDatabase.prototype.transaction = transaction;
          tx.commit = () => tx.abort();
        }
        return tx;
      };
      document.querySelector('[data-launch-mode="standard"]').click();
      releaseStorageOpen();
    });
    await failPage.waitForFunction(() => /^settings save failed: .*reload this page$/
      .test(document.getElementById('training-status').textContent));
    assert.equal(await failPage.locator('#training-status-reload').isVisible(), true, 'reload button shown on save failure');
    assert.deepEqual(errors.splice(0).map((message) => /settings save failed/.test(message)), [true]);
    assert.equal(await failPage.evaluate(() => trainingLoaded), false, 'Training does not load over the message');
    assert.equal(gameOpens, 0, 'a failed save opens nothing');
    await Promise.all([failPage.waitForRequest('**/index.html'),
      failPage.evaluate(() => document.querySelector('[data-launch-mode="standard"]').click())]);
    await earlyContext.close();

    // Saved data that failed to open keeps its message when a launch is
    // clicked, and nothing opens: the database exists at a newer version
    // than this page opens.
    const failedContext = await browser.newContext();
    const failedPage = await failedContext.newPage();
    await gotoStored(failedPage, ORIGIN + 'README.md');
    await failedPage.evaluate(() => new Promise((resolve) => {
      const request = indexedDB.open('minesweeper-friendly', 99);
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
    }));
    const failedErrors = [];
    failedPage.on('pageerror', (error) => failedErrors.push(error.message));
    await gotoStored(failedPage, ORIGIN + 'training.html');
    const openFailure = /^database failed to open: VersionError: .*; reload this page$/;
    await failedPage.waitForFunction(() => /database failed to open/.test(document.getElementById('training-status').textContent));
    await failedPage.locator('[data-launch-mode="standard"]').click();
    assert.match(await failedPage.locator('#training-status').innerText(), openFailure);
    assert.equal(await failedPage.locator('#training-status-reload').isVisible(), true, 'reload button shown on open failure');
    assert.equal(new URL(failedPage.url()).pathname, '/training.html');
    assert.equal(failedErrors.length, 1);
    assert.match(failedErrors[0], openFailure);
    await failedContext.close();
    // After another tab's upgrade closes the database, a summary that arrives
    // later cannot replace the failure or hide its reload button; a later
    // error may replace the message, keeping the button.
    const closedPage = await context.newPage();
    const closedErrors = [];
    closedPage.on('pageerror', (error) => closedErrors.push(error.message));
    await gotoStored(closedPage, ORIGIN + 'training.html');
    await closedPage.waitForFunction(() => latestTrainingSummary !== null);
    await closedPage.evaluate(() => setTimeout(() => db.onversionchange()));
    await closedPage.waitForFunction(() => databaseClosedReason !== null);
    await closedPage.evaluate(() => renderTraining(latestTrainingSummary));
    assert.equal(await closedPage.locator('#training-status').innerText(), 'database changed in another tab; reload this page');
    assert.equal(await closedPage.locator('#training-status-reload').isVisible(), true, 'a later summary keeps the reload button');
    await closedPage.evaluate(() => showTrainingStatus('Training summary failed: test', true));
    assert.equal(await closedPage.locator('#training-status').innerText(), 'Training summary failed: test');
    assert.equal(await closedPage.locator('#training-status-reload').isVisible(), true);
    assert.deepEqual(closedErrors, ['database changed in another tab; reload this page']);
    await closedPage.close();

    // The drill counts' open waits behind another tab's upgrade of the
    // problems database: they read as reading, never as none, and a read
    // still waiting after 10 s says what can hold it up. One page holds the
    // database open without closing for upgrades; its upgrade request (which
    // aborts once it runs, so the version stays) waits for that connection.
    const holderPage = await context.newPage();
    await gotoStored(holderPage, ORIGIN + 'README.md');
    await holderPage.evaluate(() => new Promise((resolve, reject) => {
      const request = indexedDB.open('minesweeper-problems');
      request.onsuccess = () => {
        window.heldProblems = request.result;
        const upgrade = indexedDB.open('minesweeper-problems', request.result.version + 1);
        upgrade.onupgradeneeded = (event) => event.target.transaction.abort();
        upgrade.onblocked = () => resolve();
        upgrade.onerror = (event) => event.preventDefault();
      };
      request.onerror = () => reject(request.error);
    }));
    const waitingPage = await context.newPage();
    const waitingErrors = [];
    waitingPage.on('pageerror', (error) => waitingErrors.push(error.message));
    await gotoStored(waitingPage, ORIGIN + 'training.html');
    const waitingMindMap = waitingPage.locator('#training-mind-map');
    await waitingPage.waitForFunction(() => /Last-flag reading\u2026/.test(document.getElementById('training-mind-map').innerText));
    assert.doesNotMatch(await waitingMindMap.innerText(), /not tried yet|Last-flag solved/, 'unread counts are never shown as none');
    const drillWaiting = 'The problems page\u2019s drill counts have not been read after 10 s: another tab of this site may be '
      + 'updating or deleting them. Close the other tabs of this site, then reload this page.';
    await waitingMindMap.locator('.training-error', { hasText: drillWaiting }).waitFor({ timeout: 15000 });
    assert.equal(await waitingMindMap.locator('button', { hasText: 'Reload the page' }).isVisible(), true);
    await holderPage.evaluate(() => window.heldProblems.close());
    await waitingPage.waitForFunction(() => /1 Last-flag solved/.test(document.getElementById('training-mind-map').innerText));
    assert.match(await waitingMindMap.innerText(), /3\/4 \(75%\)/);
    assert.equal(await waitingMindMap.locator('.training-error').count(), 0, 'the notice goes once the counts are read');
    assert.deepEqual(waitingErrors, []);
    await holderPage.close();
    await waitingPage.close();

    // An import still in flight when the database closes finishes after a
    // later import was refused: its success withdraws only failures of
    // imports started before it, so the later refusal stays. Import A's
    // transaction is kept open by reads until released.
    const inFlightPage = await context.newPage();
    const inFlightErrors = [];
    inFlightPage.on('pageerror', (error) => inFlightErrors.push(error.message));
    await gotoStored(inFlightPage, ORIGIN + 'training.html');
    const inFlightInput = inFlightPage.locator('#training-inspector input[type="file"]');
    await inFlightInput.waitFor({ state: 'attached' });
    const importInFlight = (entries) => inFlightInput.setInputFiles({
      name: 'feedback.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ entries })) });
    await inFlightPage.evaluate(() => {
      const transaction = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function (stores, mode) {
        const tx = transaction.call(this, stores, mode);
        if (mode === 'readwrite') {
          IDBDatabase.prototype.transaction = transaction;
          window.importAOpen = false;
          tx.commit = () => {
            window.importAOpen = true;
            const keepOpen = () => {
              if (!window.releaseImportA) tx.objectStore(USERDATA_STORE).get('mentationFeedback').onsuccess = keepOpen;
            };
            keepOpen();
          };
        }
        return tx;
      };
    });
    await importInFlight([{ endedAt: 7, stepIndex: 1, verdict: 'accurate' }]);
    await inFlightPage.waitForFunction(() => window.importAOpen);
    await inFlightPage.evaluate(() => setTimeout(() => db.onversionchange()));
    await inFlightPage.waitForFunction(() => databaseClosedReason !== null);
    await importInFlight([{ endedAt: 8, stepIndex: 1, verdict: 'wrong' }]);
    const refusedImport = 'mentationFeedback not saved: database changed in another tab; reload this page';
    await inFlightPage.locator('#training-inspector', { hasText: 'Import failed: ' + refusedImport }).waitFor();
    await inFlightPage.evaluate(() => { window.releaseImportA = true; });
    await inFlightPage.locator('#training-inspector', { hasText: 'Imported 1 feedback entries.' }).waitFor();
    assert.equal(await inFlightPage.locator('#training-status').innerText(), refusedImport,
      'an earlier import finishing late keeps a later import\u2019s refusal');
    assert.equal(await inFlightPage.locator('#training-status-reload').isVisible(), true);
    assert.deepEqual(inFlightErrors, ['database changed in another tab; reload this page']);
    await inFlightPage.close();

    // A launch's failed save after Training loaded holds the status line: a
    // summary arriving later neither replaces it nor hides its reload
    // button. The launch that then saves withdraws it, and the page's own
    // status returns. The page's next read-write transaction aborts.
    const heldContext = await browser.newContext();
    await heldContext.route(onTestOrigin('index.html'), (route) => route.fulfill({ status: 204 }));
    const heldPage = await heldContext.newPage();
    const heldErrors = [];
    heldPage.on('pageerror', (error) => heldErrors.push(error.message));
    await gotoStored(heldPage, ORIGIN + 'training.html');
    const emptyStatus = 'No saved Expert games in this browser for this site yet.';
    await heldPage.waitForFunction((text) => document.getElementById('training-status').textContent === text, emptyStatus);
    await heldPage.evaluate(() => {
      const transaction = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function (stores, mode) {
        const tx = transaction.call(this, stores, mode);
        if (mode === 'readwrite') {
          IDBDatabase.prototype.transaction = transaction;
          tx.commit = () => tx.abort();
        }
        return tx;
      };
      document.querySelector('[data-launch-mode="standard"]').click();
    });
    const failedSave = /^settings save failed: .*reload this page$/;
    await heldPage.waitForFunction(() => /^settings save failed: /.test(document.getElementById('training-status').textContent));
    const laterSummary = 'Computed from 1 saved Expert games at 12:00. Reload after playing to update.';
    await heldPage.evaluate((text) => showTrainingStatus(text, false), laterSummary);
    assert.match(await heldPage.locator('#training-status').innerText(), failedSave);
    assert.equal(await heldPage.locator('#training-status-reload').isVisible(), true,
      'a later summary keeps the failed save and its reload button');
    const launchFromPage = () => Promise.all([heldPage.waitForRequest('**/index.html'),
      heldPage.evaluate(() => document.querySelector('[data-launch-mode="standard"]').click())]);
    await launchFromPage();
    assert.equal(await heldPage.locator('#training-status').innerText(), laterSummary,
      'the launch that saved withdraws the failed save, showing the summary that arrived meanwhile');
    assert.equal(await heldPage.locator('#training-status-reload').isHidden(), true);
    // A launch that saves withdraws only its own failures: an unrelated
    // error held before it stays.
    await heldPage.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      showTrainingStatus('Training worker failed: test', true);
      const transaction = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function (stores, mode) {
        const tx = transaction.call(this, stores, mode);
        if (mode === 'readwrite') {
          IDBDatabase.prototype.transaction = transaction;
          tx.commit = () => tx.abort();
        }
        return tx;
      };
      document.querySelector('[data-launch-mode="standard"]').click();
    });
    await heldPage.waitForFunction(() => /^settings save failed: /.test(document.getElementById('training-status').textContent));
    await launchFromPage();
    assert.equal(await heldPage.locator('#training-status').innerText(), 'Training worker failed: test');
    assert.equal(await heldPage.locator('#training-status-reload').isVisible(), true);
    assert.equal(heldErrors.length, 2);
    for (const message of heldErrors) assert.match(message, failedSave);
    await heldContext.close();

    // A blocked open that then succeeds is not a lasting failure: its
    // message gives way to the page's own status. The page's open reports
    // blocked first, then the real open runs.
    const blockedContext = await browser.newContext();
    await blockedContext.addInitScript(() => {
      const open = IDBFactory.prototype.open;
      IDBFactory.prototype.open = function (name, version) {
        IDBFactory.prototype.open = open;
        const factory = this;
        const held = {};
        // Each on its own task, as the browser fires them: the page's
        // handler throws its failure.
        window.blockThenOpen = () => {
          setTimeout(() => held.onblocked(new Event('blocked')));
          setTimeout(() => {
            const real = open.call(factory, name, version);
            Object.defineProperty(held, 'result', { get: () => real.result });
            Object.defineProperty(held, 'error', { get: () => real.error });
            for (const type of ['upgradeneeded', 'success', 'error', 'blocked']) {
              real.addEventListener(type, (event) => held['on' + type]?.(event));
            }
          });
        };
        return held;
      };
    });
    const blockedPage = await blockedContext.newPage();
    const blockedErrors = [];
    blockedPage.on('pageerror', (error) => blockedErrors.push(error.message));
    await gotoStored(blockedPage, ORIGIN + 'training.html');
    await blockedPage.waitForFunction(() => typeof window.blockThenOpen === 'function' && typeof showTrainingStatus === 'function');
    await blockedPage.evaluate(() => blockThenOpen());
    await blockedPage.waitForFunction(() => /No saved Expert games/.test(document.getElementById('training-status').textContent));
    assert.equal(await blockedPage.locator('#training-status-reload').isHidden(), true, 'the recovered page offers no reload');
    assert.equal(await blockedPage.locator('.page-errors').isHidden(), true, 'the error bar drops the blocked line');
    assert.deepEqual(blockedErrors, ['database update blocked; close the other tabs of this site and reload this page']);
    await blockedContext.close();

    assert.deepEqual(errors, []);
    assert.deepEqual(refused, [], 'no request left the test origin');
    console.log('training page: empty state, worker summary, mind-map diagrams & ranked traits, patterns found, excluded and failed, stages, budget, weeks, states compared, black text, Esc returns, problems drill counts and their failure, feedback import status, launch while saved data opens, stalls, or fails, a late summary after the database closed or a failed launch save, and a blocked open that recovers');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
