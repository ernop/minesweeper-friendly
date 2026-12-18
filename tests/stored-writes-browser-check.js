'use strict';
// Two open tabs of one profile write the same userdata kinds, each from the
// copy it read at startup, on the permanent test origin with a fresh
// profile. Every write must apply to what is stored, so neither tab erases
// what the other saved (audit 489):
// - replay ratings: both tabs' entries are kept;
// - settings: each tab writes only the fields it changed, and of a field
//   of separate choices (panels) only the members it changed; a save
//   followed at once by a reload is kept;
// - trial: a tab whose session copy is behind is refused, takes the stored
//   session, and says so; a refused step never moves progress backward or
//   replaces the session; two steps in a row in one tab are both kept
//   without a notice, and a step followed at once by a reload is kept; a
//   stale tab's two steps (in one task or two) never overwrite a newer
//   trial; the review reads move evaluations from the game records;
// - import: two overlapping imports add each game once, and a game another
//   tab stored stays as stored;
// - play limits: two limits confirmed in two settings tabs are both kept,
//   and the first tab hears of the second only once it is stored.
//
// Usage: node tests/stored-writes-browser-check.js PLAYWRIGHT_CORE_DIR chromium|firefox EXECUTABLE
const assert = require('node:assert/strict');
const playwright = require(process.argv[2]);
const browserName = process.argv[3];
const { TEST_ORIGIN, assertServesCheckout, confineToTestOrigin } = require('./test-origin.js');

const ORIGIN = new URL(TEST_ORIGIN).origin;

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
  await assertServesCheckout();
  const browser = await playwright[browserName].launch({ executablePath: process.argv[4], headless: true });
  const refused = [];
  await confineToTestOrigin(browser, refused);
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
    // Panels are separate choices: each tab writes only the panel it changed.
    await a.evaluate(() => rememberPanel('states', true));
    await readSettings(a);
    await b.evaluate(() => rememberPanel('dataFormat', true));
    const panels = (await readSettings(b)).panels;
    assert.deepEqual([panels.states, panels.dataFormat], [true, true], 'both tabs\' panels are kept');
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
    await b.locator('#trial-notice button').click();
    assert.equal(await b.locator('#trial-notice').isVisible(), false, 'OK dismisses the notice');
    // Two steps in a row (a last result, then the end): both are kept, and
    // the tab's own first step never reads as another tab's.
    await a.evaluate(() => {
      let before = trialProgressOf(trialSession);
      Trial.recordResult(trialSession, { identityIndex: 0, transform: 'id', endedAt: 300, outcome: 'win' });
      saveTrialStep(before);
      before = trialProgressOf(trialSession);
      Trial.finishSession(trialSession, 'completed');
      saveTrialStep(before);
    });
    session = await readStored(a, 'trial');
    assert.deepEqual([session.results.map((r) => r.endedAt), session.endedHow], [[100, 300], 'completed']);
    assert.equal(await a.locator('#trial-notice').isVisible(), false, 'no notice for the tab\'s own steps');
    // The review reads each attempt's move evaluations from the game's
    // record, under the trial's mode with or without a generator suffix.
    assert.deepEqual(await a.evaluate(() => {
      const key = modeKeyOf(trialSession, playModeOfTrial(trialSession));
      history[key + '+fixture'] = [{ endedAt: 100, actionEvaluations: [{ step: 1 }] }];
      history[boardKey() + '@other'] = [{ endedAt: 300, actionEvaluations: [{ step: 2 }] }];
      const found = [100, 300].map((e) => trialAttemptRecord(trialSession, e)?.actionEvaluations);
      delete history[key + '+fixture'];
      delete history[boardKey() + '@other'];
      return found;
    }), [[{ step: 1 }], undefined]);
    // A step needs no read first, so a reload straight after it keeps it.
    await b.evaluate(() => new Promise((resolve) => {
      const request = db.transaction(USERDATA_STORE).objectStore(USERDATA_STORE).get('trial');
      request.onsuccess = () => { takeStoredTrial(request.result); resolve(); };
    }));
    const restarted = await startTrial(b);
    await b.reload();
    await b.waitForFunction(() => !document.documentElement.classList.contains('game-booting'));
    assert.equal((await readStored(b, 'trial')).startedAt, restarted, 'a step followed at once by a reload is kept');
    // Two steps from a stale tab never claim the state between them: A quits
    // and starts another trial; B, still on the old one, records a result
    // and ends it in one task, then (once synced) records a result and ends
    // it in two tasks after A has moved on. Neither overwrites A's trial.
    const takeStored = (page) => page.evaluate(() => new Promise((resolve) => {
      const request = db.transaction(USERDATA_STORE).objectStore(USERDATA_STORE).get('trial');
      request.onsuccess = () => { takeStoredTrial(request.result); resolve(); };
    }));
    await takeStored(a);
    await a.evaluate(() => {
      const before = trialProgressOf(trialSession);
      Trial.finishSession(trialSession, 'quit');
      saveTrialStep(before);
    });
    await readStored(a, 'trial');
    await a.waitForTimeout(5);
    const newer = await startTrial(a);
    await readStored(a, 'trial');
    await b.evaluate(() => {
      let before = trialProgressOf(trialSession);
      Trial.recordResult(trialSession, { identityIndex: 0, transform: 'id', endedAt: 400, outcome: 'win' });
      saveTrialStep(before);
      before = trialProgressOf(trialSession);
      Trial.finishSession(trialSession, 'completed');
      saveTrialStep(before);
    });
    await b.waitForFunction((started) => trialSession.startedAt === started, newer);
    assert.deepEqual(await readStored(b, 'trial').then((t) => [t.startedAt, t.endedHow]), [newer, null],
      'a same-task pair of steps from a stale tab is one refused claim');
    await record(a, 500);
    await readStored(a, 'trial');
    await b.evaluate(() => new Promise((resolve) => {
      let before = trialProgressOf(trialSession);
      Trial.recordResult(trialSession, { identityIndex: 0, transform: 'id', endedAt: 600, outcome: 'win' });
      saveTrialStep(before);
      setTimeout(() => {
        before = trialProgressOf(trialSession);
        Trial.finishSession(trialSession, 'completed');
        saveTrialStep(before);
        resolve();
      }, 0);
    }));
    await b.waitForFunction(() => trialSession.results.some((r) => r.endedAt === 500));
    await b.waitForTimeout(50);
    const kept = await readStored(b, 'trial');
    assert.deepEqual([kept.startedAt, kept.results.map((r) => r.endedAt), kept.endedHow], [newer, [500], null],
      'a step waiting on a refused one is dropped with it');

    // Import: two imports of one export started together add each game
    // once, and an imported game another tab has stored stays as stored.
    const game = (endedAt, extra = {}) => ({ endedAt, outcome: 'win', timeMs: 5000, bv3: 10,
      boardChangingClicks: 12, mousePathPx: 900, ...extra });
    const mode = '9x9/10@standard';
    await b.evaluate(([m, record]) => new Promise((resolve, reject) => {
      const tx = db.transaction(RECORD_STORE, 'readwrite');
      tx.objectStore(RECORD_STORE).put(record, [m, record.endedAt]);
      tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
    }), [mode, game(1700000000300, { hzini: 7 })]);
    const exported = JSON.stringify({ [mode]: [game(1700000000100), game(1700000000200), game(1700000000300)] });
    await a.evaluate((text) => { importHistory(text); importHistory(text); }, exported);
    await a.waitForFunction(() => /^imported/.test(backupStatus.textContent));
    await a.evaluate(() => new Promise((resolve) => readGameRecords(resolve)));
    const imported = await a.evaluate((m) => history[m].filter((r) => r.endedAt >= 1700000000100)
      .map((r) => [r.endedAt, r.hzini ?? null]), mode);
    assert.deepEqual(imported, [[1700000000100, null], [1700000000200, null], [1700000000300, 7]],
      'each game once, and the stored copy of a game another tab saved');
    const storedCopy = await a.evaluate((m) => new Promise((resolve) => {
      const request = db.transaction(RECORD_STORE).objectStore(RECORD_STORE).get([m, 1700000000300]);
      request.onsuccess = () => resolve(request.result.hzini);
    }), mode);
    assert.equal(storedCopy, 7, 'an import never replaces a stored game');

    // History import UI ownership: text entered while an import commits, an
    // unrelated draft during a file import, and a newer import's error and
    // draft all survive when an earlier import commits; a closed database
    // keeps its reload notice on an invalid history import.
    const holdNextRecordWrite = (page) => page.evaluate(() => {
      const original = db.transaction;
      db.transaction = function (stores, modeArg, ...rest) {
        const tx = original.call(this, stores, modeArg, ...rest);
        if (stores === RECORD_STORE && modeArg === 'readwrite') {
          db.transaction = original;
          let held = true;
          window.releaseRecordWrite = () => { held = false; };
          const store = tx.objectStore(RECORD_STORE);
          const keep = () => { if (held) store.get(['hold', 0]).onsuccess = keep; };
          keep();
        }
        return tx;
      };
    });
    await a.locator('#import-btn').click();
    await holdNextRecordWrite(a);
    const firstHistoryImport = JSON.stringify({ [mode]: [game(1700000000400)] });
    const laterHistoryDraft = JSON.stringify({ [mode]: [game(1700000000450)] });
    await a.locator('#import-text').fill(firstHistoryImport);
    await a.locator('#import-apply').click();
    await a.locator('#import-text').fill(laterHistoryDraft);
    await a.evaluate(() => window.releaseRecordWrite());
    await a.waitForFunction(() => backupStatus.textContent.startsWith('imported 1 new games'));
    assert.equal(await a.locator('#import-text').inputValue(), laterHistoryDraft,
      'text typed while a history import is pending stays');
    assert.equal((await readSettings(a)).drafts.historyImport, laterHistoryDraft,
      'the newer history import draft stays stored');
    assert.equal(await a.locator('#import-panel').isVisible(), true,
      'the import panel stays open when newer text sits in the box');

    // A file import leaves an unrelated draft in #import-text intact.
    const fileImport = JSON.stringify({ [mode]: [game(1700000000500)] });
    await a.locator('#import-file-input').setInputFiles({ name: 'history.json', mimeType: 'application/json',
      buffer: Buffer.from(fileImport) });
    await a.waitForFunction((m) => history[m].some((r) => r.endedAt === 1700000000500), mode);
    assert.equal(await a.locator('#import-text').inputValue(), laterHistoryDraft,
      'a file import preserves an unrelated draft in the import box');
    assert.equal((await readSettings(a)).drafts.historyImport, laterHistoryDraft,
      'a file import preserves the stored draft');
    assert.equal(await a.locator('#import-panel').isVisible(), true,
      'a file import keeps the panel open while a draft sits in the box');

    // An older pending import committing after a newer import fails validation
    // still merges its committed games into history, without overwriting the
    // newer error, draft, or open panel.
    await holdNextRecordWrite(a);
    const olderHistoryImport = JSON.stringify({ [mode]: [game(1700000000600)] });
    await a.locator('#import-text').fill(olderHistoryImport);
    await a.locator('#import-apply').click();
    await a.locator('#import-text').fill('{not valid json');
    await a.locator('#import-apply').click();
    await a.waitForFunction(() => backupStatus.textContent.startsWith('import failed:'));
    await a.evaluate(() => window.releaseRecordWrite());
    await a.waitForFunction((m) => history[m].some((r) => r.endedAt === 1700000000600), mode);
    assert.match(await a.locator('#backup-status').textContent(), /^import failed:/,
      'an older import never overwrites a newer import failure');
    assert.equal(await a.locator('#import-text').inputValue(), '{not valid json');
    assert.equal((await readSettings(a)).drafts.historyImport, '{not valid json');
    assert.equal(await a.locator('#import-panel').isVisible(), true);
    await a.locator('#import-text').fill('');
    await a.locator('#import-btn').click();
    await readSettings(a);

    // History file ownership: an older file read resolving after a newer text
    // import is ignored, and an older pending file rejection never suppresses
    // a newer pending file read's error.
    await a.locator('#import-btn').click();
    await a.evaluate(() => {
      const origText = File.prototype.text;
      window.pendingHistoryReads = [];
      File.prototype.text = function () {
        if (this.name === 'hist-a.json' || this.name === 'hist-b.json') {
          return new Promise((resolve, reject) => {
            window.pendingHistoryReads.push({ name: this.name, resolve, reject });
          });
        }
        return origText.call(this);
      };
      window.restoreHistoryFileText = () => { File.prototype.text = origText; };
    });
    const staleFileGame = JSON.stringify({ [mode]: [game(1700000000700)] });
    await a.locator('#import-file-input').setInputFiles({ name: 'hist-a.json', mimeType: 'application/json',
      buffer: Buffer.from(staleFileGame) });
    await a.waitForFunction(() => window.pendingHistoryReads.length === 1);
    await a.locator('#import-text').fill('{newer invalid');
    await a.locator('#import-apply').click();
    await a.waitForFunction(() => backupStatus.textContent.startsWith('import failed:'));
    await a.evaluate((text) => {
      window.pendingHistoryReads.shift().resolve(text);
      return Promise.resolve().then(() => Promise.resolve());
    }, staleFileGame);
    assert.match(await a.locator('#backup-status').textContent(), /^import failed:/,
      'older history file read must not overwrite newer import failure');
    assert.equal(await a.evaluate((m) => history[m].some((r) => r.endedAt === 1700000000700), mode), false,
      'older history file read must not import after a newer import started');

    await a.locator('#import-file-input').setInputFiles({ name: 'hist-a.json', mimeType: 'application/json',
      buffer: Buffer.from('{}') });
    await a.locator('#import-file-input').setInputFiles({ name: 'hist-b.json', mimeType: 'application/json',
      buffer: Buffer.from('{}') });
    await a.waitForFunction(() => window.pendingHistoryReads.length === 2);
    await a.evaluate(() => {
      window.pendingHistoryReads[0].reject(new Error('first read error'));
      window.pendingHistoryReads[1].reject(new Error('second read error'));
      window.pendingHistoryReads.length = 0;
      window.restoreHistoryFileText();
    });
    await a.waitForFunction(() => backupStatus.textContent.includes('hist-b.json (second read error)'));
    await a.locator('#import-text').fill('');
    await a.locator('#import-btn').click();
    await readSettings(a);

    // Closed database: an invalid history import and a delayed unreadable file
    // callback both keep the closed-DB reload notice in #backup-status.
    const closedTab = await openGame(context, errors);
    await closedTab.locator('#import-btn').click();
    await closedTab.evaluate(() => {
      const origText = File.prototype.text;
      File.prototype.text = function () {
        return new Promise((resolve, reject) => {
          window.rejectClosedHistoryFile = () => reject(new Error('late read failure'));
        });
      };
      window.restoreClosedHistoryFileText = () => { File.prototype.text = origText; };
    });
    await closedTab.locator('#import-file-input').setInputFiles({ name: 'late-hist.json', mimeType: 'application/json',
      buffer: Buffer.from('{}') });
    await closedTab.waitForFunction(() => typeof window.rejectClosedHistoryFile === 'function');
    await closedTab.evaluate(() => {
      try { db.onversionchange(); } catch (error) { /* expected storageFailure throw */ }
      window.rejectClosedHistoryFile();
      window.restoreClosedHistoryFileText();
      try { importHistory('{'); } catch (error) { window.closedImportErr = error.message; }
      return Promise.resolve().then(() => Promise.resolve());
    });
    assert.equal(await closedTab.evaluate(() => window.closedImportErr),
      'games not imported: database changed in another tab; reload this page');
    assert.equal(await closedTab.locator('#backup-status button').textContent(), 'Reload the page',
      'closed-DB history import keeps the reload button in #backup-status');
    await closedTab.close();
    assert.deepEqual(errors, [], 'both closed-database throws were caught in the page');

    // An import that commits after the database closed files its games in
    // history but leaves the closed-database notice, its text and its draft
    // alone; a file read that resolves after closure imports nothing.
    const closedNotice = 'database changed in another tab; reload this page';
    const lateTab = await openGame(context, errors);
    // The panel's open state is remembered across tabs.
    if (await lateTab.locator('#import-panel').isHidden()) await lateTab.locator('#import-btn').click();
    await holdNextRecordWrite(lateTab);
    const lateImport = JSON.stringify({ [mode]: [game(1700000000700)] });
    await lateTab.locator('#import-text').fill(lateImport);
    await lateTab.waitForFunction((text) => settings.drafts.historyImport === text, lateImport);
    // The button lies outside this tab's unscrollable viewport.
    await lateTab.evaluate(() => document.getElementById('import-apply').click());
    await lateTab.evaluate(() => {
      try { db.onversionchange(); } catch (error) { /* storageFailure shows the closed notice */ }
      window.releaseRecordWrite();
    });
    await lateTab.waitForFunction((m) => history[m].some((r) => r.endedAt === 1700000000700), mode);
    assert.deepEqual(await lateTab.evaluate(() => ({
      status: backupStatus.firstChild.textContent, reload: document.querySelector('#backup-status button')?.textContent ?? null,
      text: importText.value, panel: !importPanel.hidden })),
    { status: closedNotice + ' ', reload: 'Reload the page', text: lateImport, panel: true });
    assert.equal(await a.evaluate((key) => new Promise((resolve, reject) => {
      const tx = db.transaction(RECORD_STORE);
      const request = tx.objectStore(RECORD_STORE).get(key);
      tx.oncomplete = () => resolve(request.result?.endedAt ?? null);
      tx.onabort = () => reject(tx.error);
    }), [mode, 1700000000700]), 1700000000700, 'the import committed before the connection closed');
    await lateTab.close();
    const lateFileTab = await openGame(context, errors);
    await lateFileTab.evaluate(() => {
      File.prototype.text = function () {
        return new Promise((resolve) => { window.resolveLateHistoryFile = resolve; });
      };
    });
    await lateFileTab.locator('#import-file-input').setInputFiles({ name: 'late-ok.json', mimeType: 'application/json',
      buffer: Buffer.from('{}') });
    await lateFileTab.waitForFunction(() => typeof window.resolveLateHistoryFile === 'function');
    await lateFileTab.evaluate((text) => {
      try { db.onversionchange(); } catch (error) { /* storageFailure shows the closed notice */ }
      window.resolveLateHistoryFile(text);
    }, JSON.stringify({ [mode]: [game(1700000000800)] }));
    await lateFileTab.locator('#backup-status', { hasText: 'games not imported: ' + closedNotice }).waitFor();
    assert.equal(await lateFileTab.evaluate((m) => history[m].some((r) => r.endedAt === 1700000000800), mode), false);
    assert.equal(await lateFileTab.locator('#backup-status button').textContent(), 'Reload the page');
    await lateFileTab.close();
    assert.deepEqual(errors.splice(0), ['games not imported: ' + closedNotice],
      'only the late file read fails, with the closed reason');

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
    assert.deepEqual(refused, [], 'no request left the test origin');
    console.log(`stored-writes (${browserName}): ratings, settings fields, trial steps, imports, and play limits keep both tabs' writes`);
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
