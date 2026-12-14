'use strict';
// Two open tabs of one profile write the same userdata kinds, each from the
// copy it read at startup, on the permanent test origin with a fresh
// profile. Every write must apply to what is stored, so neither tab erases
// what the other saved (audit 489):
// - replay ratings: both tabs' entries are kept;
// - settings: each tab writes only the fields it changed, and a save
//   followed at once by a reload is kept;
// - trial: a tab whose session copy is behind is refused, takes the stored
//   session, and says so; a refused step never moves progress backward or
//   replaces the session; review details saved by one tab survive the
//   other tab's next step;
// - play limits: two limits confirmed in two settings tabs are both kept,
//   and the first tab hears of the second only once it is stored.
//
// Usage: node tests/stored-writes-browser-check.js PLAYWRIGHT_CORE_DIR chromium|firefox EXECUTABLE
const assert = require('node:assert/strict');
const playwright = require(process.argv[2]);
const browserName = process.argv[3];
const ORIGIN = 'http://127.0.0.1:8099';

// Read in a new transaction of the same page: it runs after that page's
// earlier writes, so their onStored callbacks have run too.
const readStored = (page, kind) => page.evaluate((k) => new Promise((resolve, reject) => {
  const tx = db.transaction(USERDATA_STORE);
  const request = tx.objectStore(USERDATA_STORE).get(k);
  tx.oncomplete = () => resolve(request.result);
  tx.onabort = () => reject(tx.error);
}), kind);

// The settings every page reads: readAllUserdata's merge of field entries.
const readSettings = (page) => page.evaluate(() => new Promise((resolve) => readAllUserdata((got) => resolve(got.settings))));

async function openGame(context, errors) {
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(ORIGIN + '/index.html');
  await page.waitForFunction(() => !document.documentElement.classList.contains('game-booting'));
  return page;
}

async function openSettings(context, errors) {
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(ORIGIN + '/settings.html');
  await page.waitForSelector('#play-limit-table [data-limit="games"]');
  return page;
}

(async () => {
  const browser = await playwright[browserName].launch({ executablePath: process.argv[4], headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const errors = [];
    const a = await openGame(context, errors);
    const b = await openGame(context, errors);

    // Replay ratings: each tab merges its entry into the stored map.
    const rate = (page, endedAt) => page.evaluate((e) => new Promise((resolve) => {
      updateUserdata('mentationFeedback', (stored) => mentationFeedbackWith(stored,
        [{ endedAt: e, stepIndex: 2, verdict: 'accurate' }]), (stored) => {
        replayFeedback = stored;
        resolve();
      });
    }), endedAt);
    await rate(a, 1000);
    await rate(b, 2000);
    assert.deepEqual(Object.keys((await readStored(a, 'mentationFeedback')).entries).sort(), ['1000:2', '2000:2']);
    assert.deepEqual(Object.keys(await b.evaluate(() => replayFeedback.entries)).sort(), ['1000:2', '2000:2'],
      'the tab takes the merged ratings');

    // Settings: each tab writes only the fields it changed.
    await a.evaluate(() => { settings.boardOffsetX = 33; saveSettings(); });
    await readSettings(a);
    await b.evaluate(() => updateSettings({ coopStatus: 'private' }));
    const stored = await readSettings(b);
    assert.deepEqual([stored.boardOffsetX, stored.coopStatus], [33, 'private'], 'both tabs\' fields are kept');
    assert.equal(await b.evaluate(() => settings.boardOffsetX), 0, 'the other tab keeps its own copy on screen');
    // A save is committed at once: reloading straight after it keeps it.
    await b.evaluate(() => { settings.boardOffsetY = 21; saveSettings(); });
    await b.reload();
    await b.waitForFunction(() => !document.documentElement.classList.contains('game-booting'));
    assert.deepEqual(await b.evaluate(() => [settings.boardOffsetX, settings.boardOffsetY, settings.coopStatus]),
      [33, 21, 'private'], 'a save followed at once by a reload is kept');

    // Trial: tab A starts a session; tab B, still holding none, tries to
    // start its own and is refused.
    const startTrial = (page) => page.evaluate(() => {
      settings.playMode = 'trial';
      const before = trialProgressOf(trialSession);
      trialSession = Trial.createSession(boardKey(), config.width, config.height, config.mines,
        GameRandom.fromSeed(GameRandom.createSeed()), 'trial');
      saveTrialStep(before);
      return trialSession.startedAt;
    });
    const startedA = await startTrial(a);
    assert.equal((await readStored(a, 'trial')).startedAt, startedA);
    await b.waitForTimeout(5);
    const startedB = await startTrial(b);
    assert.notEqual(startedB, startedA);
    assert.equal((await readStored(b, 'trial')).startedAt, startedA, 'a stale tab cannot replace the session');
    assert.equal(await b.evaluate(() => trialSession.startedAt), startedA, 'the stale tab takes the stored session');
    assert.equal(await b.locator('#trial-notice').isVisible(), true);
    assert.match(await b.locator('#trial-notice').innerText(), /moved on in another tab/);

    const record = (page, endedAt) => page.evaluate((e) => {
      const before = trialProgressOf(trialSession);
      Trial.recordResult(trialSession, { identityIndex: 0, transform: 'id', endedAt: e, outcome: 'win' });
      saveTrialStep(before);
    }, endedAt);
    await record(a, 100);
    await readStored(a, 'trial');
    await record(b, 200);  // B is still at the start: refused
    let session = await readStored(b, 'trial');
    assert.deepEqual([session.nextIndex, session.results.map((r) => r.endedAt)], [1, [100]],
      'progress never moves backward');
    assert.deepEqual(await b.evaluate(() => [trialSession.nextIndex, trialSession.results.map((r) => r.endedAt)]),
      [1, [100]]);
    await b.evaluate(() => saveTrialReviewDetails(100, [{ step: 1 }]));
    await readStored(b, 'trial');
    await record(a, 300);
    session = await readStored(a, 'trial');
    assert.deepEqual(session.results.map((r) => r.endedAt), [100, 300]);
    assert.deepEqual(session.results[0].actionEvaluations, [{ step: 1 }], 'the other tab\'s review details survive');
    await b.locator('#trial-notice button').click();
    assert.equal(await b.locator('#trial-notice').isVisible(), false, 'OK dismisses the notice');

    // Play limits: two settings tabs confirm different limits.
    const c = await openSettings(context, errors);
    const d = await openSettings(context, errors);
    const confirm = (page, id, value) => page.evaluate(([k, v]) => {
      playLimitEdit = { kind: playLimitKind(k), step: 'confirm', value: v, error: null };
      applyPlayLimit();
    }, [id, value]);
    await confirm(c, 'games', 20);
    await readStored(c, 'playLimits');
    await confirm(d, 'playMinutes', 90);
    assert.deepEqual(await readStored(d, 'playLimits'), { games: 20, playMinutes: 90 }, 'both limits are kept');
    await c.waitForFunction(() => playLimits.playMinutes === 90);
    assert.deepEqual(await c.evaluate(() => playLimits), { games: 20, playMinutes: 90 },
      'the first tab hears the stored limits');
    assert.deepEqual(await d.evaluate(() => playLimits), { games: 20, playMinutes: 90 });

    assert.deepEqual(errors, []);
    console.log(`stored-writes (${browserName}): ratings, settings fields, trial steps, and play limits keep both tabs' writes`);
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
