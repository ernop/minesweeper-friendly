'use strict';
// Self-check page in a real browser: a database below version 8 (records
// under field names retired in 2026) is refused and left exactly as it was,
// the version-9 upgrade moves play spans to a store keyed by id (two boards
// started in one millisecond included) from version 8, check-in answers,
// frame-timed stimuli with event-timed responses, early presses, a stop, one
// complete 10-counter test, storage, history, and backup round trip.
//
// The page is served by request routing under the exact test origin
// http://127.0.0.1:8099/, straight from this working tree; every other
// request is aborted, so no server is needed and nothing leaves the browser.
//
// Usage: node tests/self-check-browser-check.js PLAYWRIGHT_CORE_DIR CHROMIUM
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.argv[2]);

const ORIGIN = 'http://127.0.0.1:8099';
const repo = path.join(__dirname, '..');
async function serveWorkingTree(context) {
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== ORIGIN) return route.abort();
    if (url.pathname === '/__seed.html') {
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>seed</title>' });
    }
    const file = path.join(repo, decodeURIComponent(url.pathname));
    if (!file.startsWith(repo + path.sep) || !fs.existsSync(file)) {
      return route.fulfill({ status: 404, body: 'not found' });
    }
    return route.fulfill({ path: file });
  });
}

// The databases that exist in the wild before version 8: version 3,
// the two different version-4 builds of 2026-09-26 (the local player
// origin's added selfChecks; the public one moved history into records),
// version 6 (before measurement renames), and version 7 (before Guardian
// Angel). All hold the retired names; version 8 holds the current ones.
const RETIRED_DATABASE_TEXT = 'saved games from before 2026-11-23 use field names this version no longer converts; '
  + 'they were left unopened and unchanged';
const LEGACY_HISTORY_TEXT = 'saved games from before 2026-08-20, kept in this browser\'s older storage, '
  + 'are no longer converted by this version; they were left where they are';
const SEEDED_RECORD = {
  endedAt: 1, outcome: 'win', clicks: 3, wastedClicks: 1, movesRanOut: 2,
  justice: 1, justiceEnabled: true, justiceVersion: 'guardian-angel-v4',
  actionEvaluations: [{ version: 'action-evaluation-v1', action: 'reveal', result: 'continued',
    mistakes: [], evidence: { justiceProtected: true } }],
};
const RENAMED_RECORD = {
  endedAt: 1, outcome: 'win', boardChangingClicks: 3, noOpClicks: 1, movesMovedOn: 2,
  guardianAngel: 1, guardianAngelEnabled: true, guardianAngelVersion: 'guardian-angel-v4',
  actionEvaluations: [{ version: 'action-evaluation-v1', action: 'reveal', result: 'continued',
    mistakes: [], evidence: { guardianAngelProtected: true } }],
};
const SEEDED_TRIAL = { playMode: 'trial', endedHow: 'done',
  results: [{ identityIndex: 0, endedAt: 2, outcome: 'loss', clicks: 4, wastedClicks: 0,
    justice: 0, justiceEnabled: false }] };
const RENAMED_TRIAL = { playMode: 'trial', endedHow: 'done',
  results: [{ identityIndex: 0, endedAt: 2, outcome: 'loss', boardChangingClicks: 4, noOpClicks: 0,
    guardianAngel: 0, guardianAngelEnabled: false }] };
// Two boards started in the same millisecond can only be stored as one
// span before version 9, so the seeded spans differ in start time.
const SEEDED_SPANS = [
  { startedAt: 1000, lastSeenAt: 61000, endedAt: 61000, width: 9, height: 9, mines: 10, playMode: 'standard',
    ending: 'finished', safeRevealed: 71 },
  { startedAt: 2000, lastSeenAt: 7000, endedAt: null, width: 30, height: 16, mines: 99, playMode: 'standard',
    generator: { id: 'no-guess', params: {} }, ending: null, safeRevealed: 12 },
];
const SEEDED_CHECK = {
  startedAt: 5, endedAt: 6, timeZone: 'UTC', utcOffsetMin: 0, occasion: 'routine',
  sleepiness: { scale: 'kss-9-v1', rating: 3 },
  environment: { devicePixelRatio: 1, screenWidth: 800, screenHeight: 600,
    viewportWidth: 800, viewportHeight: 600, userAgent: 'seed' },
  vigilance: { protocol: 'alertness-10-v1', status: 'interrupted', interruption: { type: 'escape', t: 0 },
    timeOriginMs: 1, startT: 0, endT: 0, trials: [], earlyPresses: [], frameCount: 0 },
};

async function seedDatabase(page, layout) {
  await page.goto(ORIGIN + '/__seed.html');
  await page.evaluate(({ layout, record, check, trial, spans, renamedRecord, renamedTrial }) => new Promise((resolve, reject) => {
    const version = { 'version-3': 3, 'local-version-4': 4, 'public-version-4': 4, 'version-6': 6, 'version-7': 7,
      'version-8': 8 }[layout];
    const since6 = ['version-6', 'version-7', 'version-8'].includes(layout);
    const request = indexedDB.open('minesweeper-friendly', version);
    request.onupgradeneeded = () => {
      const db = request.result;
      const traces = db.createObjectStore('traces', { keyPath: 'endedAt' });
      traces.createIndex('boardsByModeAndSize', ['mode', 'finalBoard.cells.length']);
      const userdata = db.createObjectStore('userdata');
      userdata.put(layout === 'version-8' ? renamedTrial : trial, 'trial');
      if (layout === 'public-version-4' || since6) {
        db.createObjectStore('records').put(layout === 'version-8' ? renamedRecord : record, ['9x9/10@standard', record.endedAt]);
      } else {
        userdata.put({ '9x9/10@standard': [record] }, 'history');
      }
      if (layout === 'local-version-4' || since6) {
        db.createObjectStore('selfChecks', { keyPath: 'startedAt' }).put(check);
      }
      if (since6) {
        const playSpans = db.createObjectStore('playSpans', { keyPath: 'startedAt' });
        for (const span of spans) playSpans.put(span);
      }
    };
    request.onsuccess = () => { request.result.close(); resolve(); };
    request.onerror = () => reject(request.error);
  }), { layout, record: SEEDED_RECORD, check: SEEDED_CHECK, trial: SEEDED_TRIAL, spans: SEEDED_SPANS,
    renamedRecord: RENAMED_RECORD, renamedTrial: RENAMED_TRIAL });
}

function databaseState(page) {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const tx = db.transaction(['userdata', 'records', 'selfChecks', 'playSpans']);
    const spanStore = tx.objectStore('playSpans');
    const spans = spanStore.index('startedAt').getAll();
    const history = tx.objectStore('userdata').get('history');
    const trial = tx.objectStore('userdata').get('trial');
    const recordKeys = tx.objectStore('records').getAllKeys();
    const records = tx.objectStore('records').getAll();
    const checks = tx.objectStore('selfChecks').getAll();
    tx.oncomplete = () => resolve({ version: db.version, stores: [...db.objectStoreNames].sort(),
      userdataHistory: history.result, trial: trial.result, recordKeys: recordKeys.result,
      records: records.result, checks: checks.result, spans: spans.result,
      spanStore: { keyPath: spanStore.keyPath, indexes: [...spanStore.indexNames] } });
    tx.onerror = () => reject(tx.error);
  }));
}

// The seeded database as it stands, opened without a version so nothing upgrades.
function seededState(page) {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('minesweeper-friendly');
    request.onsuccess = () => {
      const seeded = request.result;
      const stores = [...seeded.objectStoreNames].sort();
      const tx = seeded.transaction(stores);
      const trial = tx.objectStore('userdata').get('trial');
      const records = stores.includes('records') ? tx.objectStore('records').getAll() : null;
      const history = tx.objectStore('userdata').get('history');
      tx.oncomplete = () => {
        resolve({ version: seeded.version, stores, trial: trial.result, history: history.result,
          records: records === null ? null : records.result });
        seeded.close();
      };
      tx.onerror = () => reject(tx.error);
    };
    request.onerror = () => reject(request.error);
  }));
}

async function refusedFrom(browser, layout) {
  const context = await browser.newContext();
  await serveWorkingTree(context);
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await seedDatabase(page, layout);
  const before = await seededState(page);
  await page.goto(ORIGIN + '/self-check.html');
  await page.locator('#self-check-status', { hasText: RETIRED_DATABASE_TEXT }).waitFor();
  const after = await seededState(page);
  await context.close();
  return { before, after, pageErrors };
}

async function upgradedFrom(browser, layout) {
  const context = await browser.newContext();
  await serveWorkingTree(context);
  const page = await context.newPage();
  await seedDatabase(page, layout);
  await page.goto(ORIGIN + '/self-check.html');
  await page.locator('#self-check-start').waitFor();
  const state = await databaseState(page);
  await context.close();
  return state;
}

function storedChecks(page) {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const request = db.transaction(SELF_CHECK_STORE).objectStore(SELF_CHECK_STORE).getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }));
}

async function startCheck(page, occasion, rating) {
  await page.locator(occasion === 'routine' ? '#self-check-start-routine' : '#self-check-start-extra').click();
  await page.locator(`.sleepiness-choice[data-rating="${rating}"]`).click();
}

async function beginTest(page) {
  await page.locator('#vigilance-begin').click();
  await page.waitForFunction(() => vigilanceRun !== null);
}

async function boxCenter(page) {
  const box = await page.locator('#vigilance-box').boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

// Records the time of every animation frame the browser produces, from a
// loop of its own started before any page script, so the timing below is
// checked against all frames, not only those the page asked for: a page
// that skipped frames would show a stimulus after the first frame due. It
// also records the counter text each frame paints: a ResizeObserver delivers
// in the frame's rendering update after every animation frame callback and
// its microtasks, and after layout, just before paint, so a change made
// between frames (by a timer, say) shows under the next frame. A hidden
// probe changes width every frame so the observer delivers every frame.
function recordFrameTimes() {
  const frames = [];
  const painted = [];
  window.vigilanceCheckFrames = { frames, painted };
  let currentT = null;
  let probe = null;
  const observer = new ResizeObserver(() => {
    const counter = document.getElementById('vigilance-counter');
    const text = counter === null ? null : counter.textContent;
    const last = painted[painted.length - 1];
    if (last !== undefined && last[0] === currentT) last[1] = text;
    else painted.push([currentT, text]);
  });
  const tick = (frameT) => {
    requestAnimationFrame(tick);
    frames.push(frameT);
    currentT = frameT;
    if (probe === null) {
      probe = document.createElement('div');
      probe.style.cssText = 'position: fixed; left: -10px; top: 0; width: 1px; height: 1px; visibility: hidden; pointer-events: none';
      document.documentElement.appendChild(probe);
      observer.observe(probe);
    }
    probe.style.width = probe.style.width === '1px' ? '2px' : '1px';
  };
  requestAnimationFrame(tick);
}

// The released test's timing (alertness-10-v1), read from a run the page
// saved, so a change to how the page times or reads the test fails here and
// not only a change to its constants: each interval runs from the event that
// ended the one before (the start, a response, a timeout, or an early press);
// its stimulus is dated by the first frame once the drawn interval has
// passed, shows (its counter at 0) in that frame, and its next frame is the
// frame after; a stimulus left unanswered before the next one timed out; and
// a complete test ends on the first frame once the last response's feedback
// has shown.
function assertReleasedTiming(vigilance, protocol, { frames, painted }, label) {
  const firstFrameFrom = (t) => frames.find((frameT) => frameT >= t);
  const paintedAt = new Map(painted);
  const early = vigilance.earlyPresses.slice();
  let anchorT = vigilance.startT;
  for (const [i, trial] of vigilance.trials.entries()) {
    while (early.length > 0 && early[0].t < trial.onsetT) anchorT = early.shift().t;
    const dueT = anchorT + trial.isiMs;
    assert.equal(trial.onsetT, firstFrameFrom(dueT),
      `${label}: stimulus ${i} at ${trial.onsetT}, not the first frame once its interval ran out at ${dueT}`);
    const last = i === vigilance.trials.length - 1;
    if (!last || vigilance.status === 'complete') {
      assert.equal(trial.nextFrameT, frames[frames.indexOf(trial.onsetT) + 1], `${label}: stimulus ${i}'s next frame`);
      assert.equal(paintedAt.get(trial.onsetT), '0', `${label}: stimulus ${i} painted in the frame that dates it`);
      assert.equal(trial.responseT !== undefined || trial.timedOut === true, true,
        `${label}: stimulus ${i} was answered or timed out`);
    }
    anchorT = trial.responseT !== undefined ? trial.responseT : trial.onsetT + protocol.timeoutMs;
  }
  if (vigilance.status === 'complete') {
    const doneT = anchorT + protocol.feedbackMs;
    assert.equal(vigilance.endT, firstFrameFrom(doneT),
      `${label}: ended at ${vigilance.endT}, not the first frame once the last feedback ended at ${doneT}`);
  }
}

// Waits for a stimulus, then answers it after a human-like pause.
async function answerStimulus(page, at) {
  await page.waitForFunction(() => vigilanceRun !== null && vigilanceRun.trial !== null,
    null, { timeout: 10000 });
  await page.waitForTimeout(220);
  await page.mouse.click(at.x, at.y);
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.argv[3], headless: true,
    args: ['--no-sandbox'] });
  try {
    const context = await browser.newContext();
    await serveWorkingTree(context);
    await context.addInitScript(recordFrameTimes);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));

    // A database below version 8 is refused with the reason, and stays at its
    // version with its records and trial session under the names it had.
    for (const layout of ['version-3', 'local-version-4', 'public-version-4', 'version-6', 'version-7']) {
      const { before, after, pageErrors } = await refusedFrom(browser, layout);
      assert.deepEqual(after, before, layout + ': left unchanged');
      assert.ok(before.version < 8, layout);
      assert.deepEqual(before.trial, SEEDED_TRIAL, layout);
      assert.deepEqual(before.records ?? before.history['9x9/10@standard'], [SEEDED_RECORD], layout);
      assert.deepEqual(pageErrors, [RETIRED_DATABASE_TEXT], layout);
    }

    // History still in localStorage (before 2026-08-20) is refused on the
    // self-check and game pages; it stays there and no database is created.
    {
      const context = await browser.newContext();
      await serveWorkingTree(context);
      const legacyPage = await context.newPage();
      const pageErrors = [];
      legacyPage.on('pageerror', (error) => pageErrors.push(error.message));
      await legacyPage.goto(ORIGIN + '/__seed.html');
      const legacy = { history: JSON.stringify({ '9x9/10': [{ endedAt: 1, outcome: 'win', clicks: 3 }] }),
        settings: JSON.stringify({ cellSize: 30 }) };
      await legacyPage.evaluate((stored) => {
        localStorage.setItem('minesweeper-friendly.history', stored.history);
        localStorage.setItem('minesweeper-friendly.settings', stored.settings);
      }, legacy);
      await legacyPage.goto(ORIGIN + '/self-check.html');
      await legacyPage.locator('#self-check-status', { hasText: LEGACY_HISTORY_TEXT }).waitFor();
      await legacyPage.goto(ORIGIN + '/index.html');
      await legacyPage.locator('#startup-status', { hasText: LEGACY_HISTORY_TEXT }).waitFor();
      assert.deepEqual(await legacyPage.evaluate(async () => ({
        history: localStorage.getItem('minesweeper-friendly.history'),
        settings: localStorage.getItem('minesweeper-friendly.settings'),
        databases: (await indexedDB.databases()).map(({ name }) => name),
      })), { ...legacy, databases: [] });
      assert.deepEqual(pageErrors, [LEGACY_HISTORY_TEXT, LEGACY_HISTORY_TEXT]);
      await context.close();
    }

    // A version-9 database holding a record under retired names (what
    // 6e739f4 left after moving localStorage history unconverted) stops the
    // game page's load with the record and its names, and stays as it was.
    {
      const context = await browser.newContext();
      await serveWorkingTree(context);
      const retiredPage = await context.newPage();
      const pageErrors = [];
      retiredPage.on('pageerror', (error) => pageErrors.push(error.message));
      await retiredPage.goto(ORIGIN + '/__seed.html');
      await retiredPage.evaluate((record) => new Promise((resolve, reject) => {
        const request = indexedDB.open('minesweeper-friendly', 9);
        request.onupgradeneeded = () => {
          const db = request.result;
          db.createObjectStore('traces', { keyPath: 'endedAt' })
            .createIndex('boardsByModeAndSize', ['mode', 'finalBoard.cells.length']);
          db.createObjectStore('userdata');
          db.createObjectStore('records').put(record, ['9x9/10@standard', record.endedAt]);
          db.createObjectStore('selfChecks', { keyPath: 'startedAt' });
          db.createObjectStore('playSpans', { keyPath: 'id' }).createIndex('startedAt', 'startedAt');
        };
        request.onsuccess = () => { request.result.close(); resolve(); };
        request.onerror = () => reject(request.error);
      }), SEEDED_RECORD);
      const before = await seededState(retiredPage);
      await retiredPage.goto(ORIGIN + '/index.html');
      const stopped = 'game record 1 uses field names this version no longer converts: '
        + 'clicks, wastedClicks, movesRanOut, justice, justiceEnabled, justiceVersion, actionEvaluations[].evidence.justiceProtected';
      await retiredPage.locator('#startup-status', { hasText: 'The game failed to start: ' + stopped }).waitFor();
      assert.deepEqual(await seededState(retiredPage), before, 'version 9 with retired names: left unchanged');
      assert.deepEqual(before.records, [SEEDED_RECORD]);
      assert.deepEqual(pageErrors, [stopped]);
      await context.close();
    }

    // Version 8 ends with the same five stores: its record and trial session
    // as they were, self-checks kept, play spans keyed by id with each one's
    // fields as they were, nothing lost or duplicated.
    {
      const state = await upgradedFrom(browser, 'version-8');
      assert.equal(state.version, 9);
      assert.deepEqual(state.spanStore, { keyPath: 'id', indexes: ['startedAt'] });
      assert.deepEqual(state.spans.map(({ id, ...span }) => span), SEEDED_SPANS);
      assert.equal(state.spans.every(({ id }) => /^[0-9a-f]{32}$/.test(id)), true);
      assert.equal(new Set(state.spans.map(({ id }) => id)).size, state.spans.length);
      assert.deepEqual(state.stores, ['playSpans', 'records', 'selfChecks', 'traces', 'userdata']);
      assert.deepEqual(state.recordKeys, [['9x9/10@standard', 1]]);
      assert.deepEqual(state.records, [RENAMED_RECORD]);
      assert.deepEqual(state.trial, RENAMED_TRIAL);
      assert.deepEqual(state.checks, [SEEDED_CHECK]);
    }

    await page.goto(ORIGIN + '/self-check.html');
    await page.locator('#self-check-start').waitFor();
    assert.equal(await page.locator('#self-check-history').isHidden(), true, 'no history card before any check');

    // Check-in: the rating is required, sleep is range-checked, both optional fields store.
    await page.locator('#self-check-start-routine').click();
    assert.equal(await page.locator('#self-check-checkin-continue').isDisabled(), true);
    await page.locator('.sleepiness-choice[data-rating="4"]').click();
    await page.locator('#self-check-sleep-hours').fill('30');
    await page.locator('#self-check-checkin-continue').click();
    assert.equal(await page.locator('#self-check-checkin-error').isVisible(), true);
    await page.locator('#self-check-sleep-hours').fill('7.5');
    await page.locator('#self-check-note').fill('browser check');
    await page.locator('#self-check-checkin-continue').click();
    await beginTest(page);
    assert.equal(await page.locator('#self-check-header').isHidden(), true, 'the test shows only its box');

    const at = await boxCenter(page);
    for (let i = 0; i < 3; i++) await answerStimulus(page, at);
    // A press during the feedback that follows a response is early, and the
    // next interval runs from it. That stimulus is left to time out (30 s),
    // and the next interval runs from the timeout; once that stimulus shows,
    // the window loses focus. The early press comes 300 ms after the
    // response (intervals are at least 1000 ms), so an interval run from
    // the response instead ends on a different frame.
    await page.waitForTimeout(300);
    await page.mouse.click(at.x, at.y);
    assert.equal(await page.evaluate(() => vigilanceRun.earlyPresses.length), 1,
      'the press 300 ms after the third response came before the next stimulus');
    await page.waitForFunction(() => vigilanceRun.trials.length === 4 && vigilanceRun.trial !== null,
      null, { timeout: 10000 });
    await page.waitForFunction(() => vigilanceRun.trials.length === 5 && vigilanceRun.trial !== null,
      null, { timeout: 45000 });
    await page.evaluate(() => window.dispatchEvent(new FocusEvent('blur')));
    await page.locator('#self-check-result-heading', { hasText: 'Test stopped: window lost focus' }).waitFor();

    let checks = await storedChecks(page);
    assert.equal(checks.length, 1);
    const stopped = checks[0];
    assert.equal(await page.evaluate((check) => validSelfCheck(check), stopped), true);
    assert.equal(stopped.occasion, 'routine');
    assert.deepEqual(stopped.sleepiness, { scale: 'kss-9-v1', rating: 4 });
    assert.equal(stopped.sleepHoursPast24h, 7.5);
    assert.equal(stopped.note, 'browser check');
    assert.equal(typeof stopped.timeZone, 'string');
    assert.equal(stopped.vigilance.status, 'interrupted');
    assert.equal(stopped.vigilance.interruption.type, 'blur');
    assert.equal(stopped.vigilance.earlyPresses.length, 1);
    const answered = stopped.vigilance.trials.filter((trial) => trial.responseT !== undefined);
    assert.equal(answered.length, 3);
    for (const trial of answered) {
      const reactionMs = trial.responseT - trial.onsetT;
      assert(reactionMs > 150 && reactionMs < 3000, 'plausible reaction ' + reactionMs);
      assert.equal(trial.pointerType, 'mouse');
      assert(trial.nextFrameT > trial.onsetT);
      assert(trial.isiMs >= 1000 && trial.isiMs < 4000);
    }
    assert(stopped.vigilance.frameIntervalMedianMs > 0);
    const protocol = await page.evaluate(() => ALERTNESS_PROTOCOL);
    assertReleasedTiming(stopped.vigilance, protocol, await page.evaluate(() => vigilanceCheckFrames), 'stopped test');
    const [, , , timedOut, afterTimeout] = stopped.vigilance.trials;
    assert.equal(stopped.vigilance.trials.length, 5);
    assert(stopped.vigilance.earlyPresses[0].t > answered[2].responseT
      && stopped.vigilance.earlyPresses[0].t < timedOut.onsetT, 'the press during the last feedback is early, not a response');
    assert.equal(timedOut.timedOut, true, 'the unanswered stimulus timed out');
    assert.equal(timedOut.responseT, undefined);
    assert.equal(afterTimeout.timedOut, undefined, 'the stimulus shown at the stop neither timed out');
    assert.equal(afterTimeout.responseT, undefined, 'nor was answered');
    assert.equal(await page.locator('#self-check-history').isVisible(), true);
    const historyRows = page.locator('#self-check-history-table tr');
    assert.equal(await historyRows.count(), 2);
    assert.match(await historyRows.nth(1).innerText(), /stopped: window lost focus/);

    // Cancel stores nothing.
    await startCheck(page, 'extra', 6);
    await page.locator('#self-check-checkin-continue').click();
    await page.locator('#vigilance-cancel').click();
    assert.equal((await storedChecks(page)).length, 1);

    // A complete test, ended by its 10th counter.
    await startCheck(page, 'routine', 3);
    await page.locator('#self-check-checkin-continue').click();
    assert.equal(await page.textContent('#self-check-instructions h2'), 'Alertness test: 10 counters');
    await beginTest(page);
    const shortAt = await boxCenter(page);
    // Only a primary-button press answers: a right click or a key press on a
    // shown stimulus leaves it showing.
    await page.waitForFunction(() => vigilanceRun !== null && vigilanceRun.trial !== null, null, { timeout: 10000 });
    await page.mouse.click(shortAt.x, shortAt.y, { button: 'right' });
    await page.keyboard.press('Space');
    assert.equal(await page.evaluate(() => vigilanceRun !== null && vigilanceRun.trial !== null
      && vigilanceRun.trial.responseT === undefined && vigilanceRun.trials.length === 1), true,
    'a right click or a key is no response');
    for (let i = 0; i < 10; i++) await answerStimulus(page, shortAt);
    await page.locator('#self-check-result-heading', { hasText: 'Result' }).waitFor();
    checks = await storedChecks(page);
    const short = checks.find((check) => check.vigilance.protocol === 'alertness-10-v1'
      && check.vigilance.status === 'complete');
    assert.equal(short.vigilance.trials.length, 10);
    assert.equal(short.vigilance.trials.every((trial) => trial.responseT !== undefined), true);
    assertReleasedTiming(short.vigilance, protocol, await page.evaluate(() => vigilanceCheckFrames), 'complete test');
    assert.equal(short.vigilance.earlyPresses.length, 0, 'the ignored right click and key are no early presses');
    const shortMs = short.vigilance.endT - short.vigilance.startT;
    assert(shortMs > 10000 && shortMs < 60000, 'the short test takes about half a minute: ' + shortMs);
    assert.equal(await page.locator('#self-check-result-table tr').count(), 6);
    assert.match(await page.locator('#self-check-history-table tr').nth(1).innerText(), /complete/);

    // Backup round trip into an emptied store.
    await page.locator('#self-check-export').click();
    const exported = await page.evaluate(async () =>
      (await fetch(document.getElementById('self-check-download').href)).json());
    assert.equal(exported.format, 'minesweeper-friendly-self-checks');
    assert.equal(exported.selfChecks.length, 2);
    await page.evaluate(() => new Promise((resolve, reject) => {
      const tx = db.transaction(SELF_CHECK_STORE, 'readwrite');
      tx.objectStore(SELF_CHECK_STORE).clear();
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    }));
    await page.reload();
    await page.locator('#self-check-start').waitFor();
    assert.equal(await page.locator('#self-check-history').isHidden(), true);
    const file = { name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(exported)) };
    // An unreadable import file reports inline instead of rejecting unhandled,
    // and choosing the same file again succeeds.
    await page.evaluate(() => {
      const readText = File.prototype.text;
      File.prototype.text = function () {
        File.prototype.text = readText;
        return Promise.reject(new DOMException('the file was moved', 'NotReadableError'));
      };
    });
    await page.locator('#self-check-import').setInputFiles(file);
    await page.locator('#self-check-transfer-status', {
      hasText: 'import failed: could not read backup.json (the file was moved); choose the file again',
    }).waitFor();
    assert.deepEqual(await storedChecks(page), []);
    await page.locator('#self-check-import').setInputFiles(file);
    await page.locator('#self-check-transfer-status', { hasText: 'imported' }).waitFor();
    assert.deepEqual(await storedChecks(page), exported.selfChecks);
    await page.locator('#self-check-import').setInputFiles(file);
    await page.locator('#self-check-transfer-status', { hasText: 'imported 0 new' }).waitFor();
    assert.equal(await page.locator('#self-check-history').isVisible(), true);

    // Multi-tab import: another tab stores one of the checks while this tab
    // holds an empty list in RAM. Importing the backup adds only the missing
    // check instead of aborting on ConstraintError.
    await page.evaluate(() => new Promise((resolve, reject) => {
      const tx = db.transaction(SELF_CHECK_STORE, 'readwrite');
      tx.objectStore(SELF_CHECK_STORE).clear();
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    }));
    await page.reload();
    await page.locator('#self-check-start').waitFor();
    await page.evaluate((firstCheck) => new Promise((resolve, reject) => {
      const tx = db.transaction(SELF_CHECK_STORE, 'readwrite');
      tx.objectStore(SELF_CHECK_STORE).put(firstCheck);
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    }), exported.selfChecks[0]);
    await page.locator('#self-check-import').setInputFiles(file);
    await page.locator('#self-check-transfer-status', { hasText: 'imported 1 new; 1 already present' }).waitFor();
    assert.deepEqual(await storedChecks(page), exported.selfChecks);

    // Commit-time abort on finishVigilance reports via tx.onabort with a Reload
    // button and releases archive sync instead of leaving it suspended.
    const abortErrors = [];
    const abortContext = await browser.newContext();
    await serveWorkingTree(abortContext);
    const abortPage = await abortContext.newPage();
    abortPage.on('pageerror', (error) => abortErrors.push(error.message));
    await abortPage.goto(ORIGIN + '/self-check.html');
    await abortPage.locator('#self-check-start').waitFor();
    await startCheck(abortPage, 'routine', 3);
    await abortPage.locator('#self-check-checkin-continue').click();
    await beginTest(abortPage);
    await abortPage.evaluate(() => {
      window.releasedAfterAbort = false;
      const origRelease = releaseArchiveSync;
      releaseArchiveSync = () => {
        window.releasedAfterAbort = true;
        return origRelease();
      };
      const origTx = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function (stores, mode) {
        const tx = origTx.call(this, stores, mode);
        if (mode === 'readwrite') {
          IDBDatabase.prototype.transaction = origTx;
          tx.commit = () => tx.abort();
        }
        return tx;
      };
      window.dispatchEvent(new FocusEvent('blur'));
    });
    await abortPage.locator('#self-check-status button', { hasText: 'Reload the page' }).waitFor();
    assert.match(await abortPage.locator('#self-check-status').innerText(), /self-check not saved: transaction aborted/);
    assert.equal(await abortPage.evaluate(() => window.releasedAfterAbort), true, 'archive sync released on abort');
    assert.equal(abortErrors.length, 1);
    await abortContext.close();

    // A failed archive-folder read shows the archive failed, with its retry,
    // instead of checking the folder for good; the retry reads it again.
    const folderErrors = [];
    const folderContext = await browser.newContext();
    await serveWorkingTree(folderContext);
    await folderContext.addInitScript(() => {
      const get = IDBObjectStore.prototype.get;
      IDBObjectStore.prototype.get = function (key) {
        const request = get.call(this, key);
        if (key === 'archive') {
          IDBObjectStore.prototype.get = get;
          request.addEventListener('success', () => request.transaction.abort());
        }
        return request;
      };
    });
    const folderPage = await folderContext.newPage();
    folderPage.on('pageerror', (error) => folderErrors.push(error.message));
    await folderPage.goto(ORIGIN + '/self-check.html');
    const folderFailure = 'archive folder failed to load: transaction aborted';
    await folderPage.locator('#self-check-archive-status', { hasText: 'Archive: Archive failed: ' + folderFailure }).waitFor();
    assert.equal(await folderPage.locator('#self-check-archive-now').innerText(), 'Try the archive again');
    assert.equal(await folderPage.locator('#self-check-status button', { hasText: 'Reload the page' }).count(), 1);
    assert.deepEqual(folderErrors.splice(0), [folderFailure]);
    await folderPage.locator('#self-check-archive-now').click();
    await folderPage.locator('#self-check-archive-status', { hasText: 'Archive: no folder chosen. Choose one on the settings page.' }).waitFor();
    assert.equal(await folderPage.locator('#self-check-archive-now').isHidden(), true);
    assert.deepEqual(folderErrors, []);
    await folderPage.close();
    // A retry after the database closed fails at once and says why, with its
    // retry still offered, instead of checking the folder for good.
    const closedFolderPage = await folderContext.newPage();
    closedFolderPage.on('pageerror', (error) => folderErrors.push(error.message));
    await closedFolderPage.goto(ORIGIN + '/self-check.html');
    await closedFolderPage.locator('#self-check-archive-status', { hasText: 'Archive: Archive failed: ' + folderFailure }).waitFor();
    const upgradeTab = await folderContext.newPage();
    await upgradeTab.goto(ORIGIN + '/guardian-angel-help.html');
    await upgradeTab.evaluate(() => new Promise((resolve, reject) => {
      const request = indexedDB.open('minesweeper-friendly', 100);
      request.onsuccess = () => { request.result.close(); resolve(); };
      request.onerror = () => reject(request.error);
    }));
    await closedFolderPage.waitForFunction(() => databaseClosedReason !== null);
    await closedFolderPage.locator('#self-check-archive-now').click();
    const closedFailure = 'archive folder failed to load: database changed in another tab; reload this page';
    await closedFolderPage.locator('#self-check-archive-status', { hasText: 'Archive: Archive failed: ' + closedFailure }).waitFor();
    assert.equal(await closedFolderPage.locator('#self-check-archive-now').innerText(), 'Try the archive again');
    assert.deepEqual(folderErrors, [folderFailure, 'database changed in another tab; reload this page', closedFailure]);
    await folderContext.close();

    // Another tab upgrades the database while a check runs: the page reports
    // the closed connection at once (storage.js), and the check's end says it
    // was not saved and why, rather than failing to open a transaction on a
    // closed connection.
    const upgradeErrors = [];
    const upgradeContext = await browser.newContext();
    await serveWorkingTree(upgradeContext);
    const checkPage = await upgradeContext.newPage();
    checkPage.on('pageerror', (error) => upgradeErrors.push(error.message));
    await checkPage.goto(ORIGIN + '/self-check.html');
    await checkPage.locator('#self-check-start').waitFor();
    await startCheck(checkPage, 'routine', 3);
    await checkPage.locator('#self-check-checkin-continue').click();
    await beginTest(checkPage);
    const otherTab = await upgradeContext.newPage();
    await otherTab.goto(ORIGIN + '/guardian-angel-help.html');
    await otherTab.evaluate(() => new Promise((resolve, reject) => {
      const request = indexedDB.open('minesweeper-friendly', 100);
      request.onsuccess = () => { request.result.close(); resolve(); };
      request.onerror = () => reject(request.error);
    }));
    await checkPage.waitForFunction(() => databaseClosedReason !== null);
    await checkPage.evaluate(() => window.dispatchEvent(new FocusEvent('blur')));
    await checkPage.locator('#self-check-status', { hasText: 'self-check not saved: database changed in another tab' }).waitFor();
    assert.equal(await checkPage.locator('#self-check-status button', { hasText: 'Reload the page' }).count(), 1);
    const closedImportError = await checkPage.evaluate(() => {
      try {
        importSelfChecks(JSON.stringify({ format: SELF_CHECK_FILE_FORMAT, formatVersion: SELF_CHECK_FILE_VERSION, selfChecks: [] }));
        return null;
      } catch (error) {
        return error.message;
      }
    });
    assert.equal(closedImportError, 'self-check import failed: database changed in another tab; reload this page');
    await checkPage.locator('#self-check-status', { hasText: 'self-check import failed: database changed in another tab' }).waitFor();
    assert.equal(await checkPage.locator('#self-check-status button', { hasText: 'Reload the page' }).count(), 1);
    assert.deepEqual(upgradeErrors, ['database changed in another tab; reload this page',
      'self-check not saved: database changed in another tab; reload this page']);
    await upgradeContext.close();

    // A tab of an older build holds the database open, so the upgrade waits
    // and the page says why; once that tab closes the upgrade goes through and
    // the notice is gone.
    const blockedErrors = [];
    const blockedContext = await browser.newContext();
    await serveWorkingTree(blockedContext);
    const holder = await blockedContext.newPage();
    await seedDatabase(holder, 'version-8');
    await holder.evaluate(() => new Promise((resolve, reject) => {
      const request = indexedDB.open('minesweeper-friendly', 8);
      request.onsuccess = () => { window.heldDb = request.result; resolve(); };
      request.onerror = () => reject(request.error);
    }));
    const blockedPage = await blockedContext.newPage();
    blockedPage.on('pageerror', (error) => blockedErrors.push(error.message));
    await blockedPage.goto(ORIGIN + '/self-check.html');
    const blockedText = 'database update blocked; close the other tabs of this site and reload this page';
    await blockedPage.locator('#self-check-status', { hasText: blockedText }).waitFor();
    await holder.close();
    await blockedPage.locator('#self-check-start').waitFor();
    assert.equal(await blockedPage.locator('#self-check-status').isHidden(), true);
    assert.equal(await blockedPage.locator('#self-check-status').innerText(), '');
    assert.equal(await blockedPage.locator('.page-errors').isHidden(), true, 'the error bar drops the blocked line');
    assert.equal((await databaseState(blockedPage)).version, 9);
    assert.deepEqual(blockedErrors, [blockedText]);
    await blockedContext.close();

    assert.deepEqual(errors, []);
    console.log('self-check browser check: refusal below version 8 and of localStorage history, retired names in version 9 stopping the load, upgrade, check-in, timed responses, early press, stop, complete 10-counter test, '
      + 'history, backup, multi-tab import, abort recovery, an upgrade during a check, and a blocked upgrade that goes '
      + 'through passed');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
