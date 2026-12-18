'use strict';
// Views of a board's history opened while a finished game is still being
// judged (docs/product/results.md), in a fresh profile on the test origin:
// the worker's judgment of each win is held back until released. High
// scores opened before the first win is judged says "No wins yet" and
// shows that win once it is; an old game opened from High scores while the
// next win is judged is ranked again with that win once it is, also when
// the judgment returns before the old game's own restore does, which then
// still installs the old game's motion stats.
//
//   node tests/judging-views-browser-check.js <playwright-core> <chromium|firefox> <browser executable>
const assert = require('node:assert/strict');

const [playwrightPath, engine, executablePath] = process.argv.slice(2);
if (!['chromium', 'firefox'].includes(engine) || !executablePath) {
  throw new Error('usage: node tests/judging-views-browser-check.js <playwright-core> <chromium|firefox> <browser executable>');
}
const { TEST_ORIGIN: ORIGIN, assertServesCheckout, confineToTestOrigin, gotoStored, reloadStored } = require('./test-origin.js');

(async () => {
  await assertServesCheckout();
  const browser = await require(playwrightPath)[engine].launch({ executablePath, headless: true });
  const refused = [];
  await confineToTestOrigin(browser, refused);
  try {
    const page = await browser.newPage({ viewport: { width: 1680, height: 1000 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.stack));
    const ready = () => page.waitForFunction(() => typeof preferenceUIReady !== 'undefined' && preferenceUIReady
      && !document.documentElement.classList.contains('game-booting'), null, { timeout: 20000 });
    await gotoStored(page, ORIGIN);
    await ready();
    await page.evaluate(() => updateSettings({ difficulty: 'beginner', guardianAngel: false }));
    await reloadStored(page);
    await ready();
    // Each finished game's judgment waits in heldJudgments until released,
    // and while holdRestores is set, each old game's restore reply waits in
    // heldRestores: the restore itself reaches the worker in order, ahead of
    // the old game's later requests, as in play.
    const holdJudgments = () => page.evaluate(() => {
      const judge = analysisTask;
      window.heldJudgments = [];
      window.heldRestores = [];
      window.holdRestores = false;
      analysisTask = (lane, kind, payload) => (kind === 'finished-game'
        ? new Promise((resolve) => heldJudgments.push(resolve)).then(() => judge(lane, kind, payload))
        : kind === 'restore-trace' && holdRestores
          ? judge(lane, kind, payload).then((reply) => new Promise((resolve) => heldRestores.push(() => resolve(reply))))
          : judge(lane, kind, payload));
    });
    await holdJudgments();
    // While sessionStorage asks for it, the next load aborts its first write
    // to the records and traces stores (a pending game's completion), or fails
    // the first restore-trace worker request.
    await page.addInitScript(() => {
      if (sessionStorage.getItem('abortCompletionSave') === '1') {
        sessionStorage.removeItem('abortCompletionSave');
        const original = IDBDatabase.prototype.transaction;
        IDBDatabase.prototype.transaction = function (stores, mode, ...rest) {
          const tx = original.call(this, stores, mode, ...rest);
          if (Array.isArray(stores) && stores.includes('traces') && mode === 'readwrite') {
            IDBDatabase.prototype.transaction = original;
            queueMicrotask(() => tx.abort());
          }
          return tx;
        };
      }
      if (sessionStorage.getItem('failNextRestore') === '1') {
        sessionStorage.removeItem('failNextRestore');
        const post = Worker.prototype.postMessage;
        Worker.prototype.postMessage = function (message, ...rest) {
          if (message && message.kind === 'restore-trace') {
            Worker.prototype.postMessage = post;
            queueMicrotask(() => this.onmessage({
              data: { id: message.id, error: 'deliberate restore failure', stack: new Error('deliberate restore failure').stack },
            }));
            return;
          }
          return post.call(this, message, ...rest);
        };
      }
    });

    // A Beginner win with the mouse.
    const playWin = async () => {
      await page.locator('#face-button').click();
      const press = async (index, button = 'left') => {
        const [x, y] = await page.evaluate((i) => {
          const r = cellElements[i].getBoundingClientRect();
          return [r.left + r.width / 2, r.top + r.height / 2];
        }, index);
        await page.mouse.click(x, y, { button });
      };
      await press(40);
      await press(await page.evaluate(() => cells.findIndex((c) => c.mine)), 'right');
      for (let next = 0; next !== -1;) {
        next = await page.evaluate(() => (gameState === 'playing' ? cells.findIndex((c) => !c.mine && !c.revealed) : -1));
        if (next !== -1) await press(next);
      }
      assert.equal(await page.evaluate(() => gameState), 'won');
    };
    // A win left waiting for its judgment.
    const winHeld = async () => {
      await playWin();
      await page.waitForFunction(() => heldJudgments.length === 1);
      return page.evaluate(() => duringGameSourceId);
    };
    const release = async (endedAt) => {
      await page.evaluate(() => heldJudgments.shift()());
      await page.waitForFunction((ended) => (history[modeKey()] || []).some((r) => r.endedAt === ended)
        && document.querySelector('[aria-busy="true"]') === null, endedAt, { timeout: 30000 });
    };
    const summary = () => page.evaluate(() => document.getElementById('result-summary').textContent.replace(/\s+/g, ' ').trim());
    // The shown game's lifetime table, drawn, holds `rows` wins.
    const lifetimeHolds = (rows) => page.waitForFunction((count) => {
      const table = [...document.querySelectorAll('#result-ranks .rank-list')]
        .find((list) => list.querySelector('h4')?.textContent === 'lifetime');
      return table !== undefined && table.querySelectorAll('.rank-row').length === count
        && document.querySelector('[aria-busy="true"]') === null;
    }, rows, { timeout: 30000 });

    // High scores opened before the first win is judged.
    const firstWin = await winHeld();
    await page.locator('#see-scores-btn').click();
    assert.match(await summary(), /No wins yet/, 'nothing is judged yet');
    await release(firstWin);
    await page.waitForFunction((ended) => renderedResult !== null && renderedResult.record.endedAt === ended
      && renderedResult.options.historyView === true, firstWin, { timeout: 30000 });
    assert.match(await summary(), /Latest win/, 'High scores shows the win once it is judged');

    // An old game opened from High scores while the next win is judged.
    const secondWin = await winHeld();
    await page.locator('#see-scores-btn').click();
    await page.waitForFunction((ended) => renderedResult !== null && renderedResult.record.endedAt === ended
      && document.querySelector('[aria-busy="true"]') === null, firstWin, { timeout: 30000 });
    await page.evaluate(() => [...document.querySelectorAll('#result-ranks .rank-list.opens-list')]
      .find((list) => list.querySelector('h4').textContent === 'lifetime').click());
    await page.waitForFunction(() => document.getElementById('score-list').open);
    await page.evaluate((ended) => {
      const at = scoreListShown.rows.findIndex((row) => row.record.endedAt === ended);
      document.querySelectorAll('#score-list-scroll tbody tr')[at].click();
    }, firstWin);
    await page.waitForFunction((ended) => !document.getElementById('score-list').open && settings.resultView === 'review'
      && renderedResult.record.endedAt === ended, firstWin, { timeout: 30000 });
    await lifetimeHolds(1);
    await release(secondWin);
    await lifetimeHolds(2);
    assert.equal(await page.evaluate(() => renderedResult.record.endedAt), firstWin, 'the old game stays shown');
    assert.match(await summary(), /Old game/);

    // The same while the old game's restore is still out when the judgment
    // returns: the judged win redraws the old game first, and the restore,
    // returning after, installs its motion stats and draws it with them.
    const thirdWin = await winHeld();
    await page.locator('#see-scores-btn').click();
    await page.waitForFunction((ended) => renderedResult !== null && renderedResult.record.endedAt === ended
      && document.querySelector('[aria-busy="true"]') === null, secondWin, { timeout: 30000 });
    await page.evaluate(() => [...document.querySelectorAll('#result-ranks .rank-list.opens-list')]
      .find((list) => list.querySelector('h4').textContent === 'lifetime').click());
    await page.waitForFunction(() => document.getElementById('score-list').open);
    await page.evaluate(() => { holdRestores = true; });
    await page.evaluate((ended) => {
      const at = scoreListShown.rows.findIndex((row) => row.record.endedAt === ended);
      document.querySelectorAll('#score-list-scroll tbody tr')[at].click();
    }, secondWin);
    await page.waitForFunction(() => heldRestores.length === 1, null, { timeout: 30000 });
    await release(thirdWin);
    await page.evaluate(() => { holdRestores = false; heldRestores.shift()(); });
    await page.waitForFunction((ended) => finalMotion !== null && finalMotion.gameId === ended, secondWin, { timeout: 30000 });
    await lifetimeHolds(3);
    assert.equal(await page.evaluate(() => renderedResult.record.endedAt), secondWin, 'the old game stays shown');

    assert.deepEqual(errors, []);

    // The waiting result line, or the failure that replaced it.
    const resultLine = () => page.evaluate(() => ({
      loading: document.querySelectorAll('#result-ranks > .result-loading').length,
      alert: document.querySelector('#result-ranks > [role=alert]')?.textContent ?? null,
      reload: document.querySelector('#result-ranks > [role=alert] button')?.textContent ?? null,
    }));
    // A judged game's save that aborts keeps the game out of history (so
    // history, exports and the archive agree with the disk) and pending on
    // disk, announced with its reload button.
    const abortedWin = await winHeld();
    await page.evaluate(() => {
      const original = db.transaction;
      db.transaction = function (stores, mode, ...rest) {
        const tx = original.call(this, stores, mode, ...rest);
        if (Array.isArray(stores) && stores.includes(TRACE_STORE) && mode === 'readwrite') {
          db.transaction = original;
          queueMicrotask(() => tx.abort());
        }
        return tx;
      };
      heldJudgments.shift()();
    });
    const abortedSave = 'game save failed: transaction aborted';
    await page.waitForFunction((text) => backupStatus.textContent.includes(text), abortedSave, { timeout: 15000 });
    // Read by key: a stopped startup never loads the settings modeKey reads.
    const abortedKey = await page.evaluate(() => modeKey());
    const storedRecord = (ended) => page.evaluate(({ key, endedAt }) => new Promise((resolve, reject) => {
      const tx = db.transaction(RECORD_STORE);
      const request = tx.objectStore(RECORD_STORE).get([key, endedAt]);
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    }), { key: abortedKey, endedAt: ended });
    assert.deepEqual(await page.evaluate((ended) => ({
      inHistory: (history[modeKey()] || []).some((r) => r.endedAt === ended),
      backupText: backupStatus.textContent,
    }), abortedWin), { inHistory: false, backupText: abortedSave + ' Reload the page' });
    assert.deepEqual(await resultLine(), { loading: 0, alert: 'Results not shown: ' + abortedSave + ' Reload the page',
      reload: 'Reload the page' });
    assert.equal((await storedRecord(abortedWin)).evaluationPending, true);
    assert.deepEqual(errors.splice(0).map((stack) => stack.split('\n')[0].replace(/^Error: /, '')), [abortedSave]);

    // The next load judges that pending game again; if that completion
    // aborts too, startup stops on the failure with its reload button and
    // never reaches play with the game in history.
    await page.evaluate(() => sessionStorage.setItem('abortCompletionSave', '1'));
    await reloadStored(page);
    await page.locator('#startup-status.startup-error').waitFor({ timeout: 20000 });
    assert.deepEqual(await page.evaluate(() => ({
      booting: document.documentElement.classList.contains('game-booting'),
      startup: document.getElementById('startup-status').textContent,
      reload: document.querySelector('#startup-status button')?.textContent ?? null,
      history,
    })), {
      booting: true,
      startup: 'Could not load your saved game. ' + abortedSave + ' Reload the page',
      reload: 'Reload the page',
      history: null,
    });
    assert.equal((await storedRecord(abortedWin)).evaluationPending, true);
    assert.deepEqual(errors.splice(0).map((stack) => stack.split('\n')[0].replace(/^Error: /, '')), [abortedSave]);
    await reloadStored(page);
    await ready();
    assert.equal(await page.evaluate((ended) => (history[modeKey()] || []).some((r) => r.endedAt === ended
      && r.evaluationPending === undefined), abortedWin), true);
    assert.equal((await storedRecord(abortedWin)).evaluationPending, undefined);
    assert.deepEqual(errors, []);
    await holdJudgments();

    // Any other failure while filing the judged game still reports through
    // analysisFailure with its reload button, and fails the board measurement
    // the game was waiting for.
    await winHeld();
    await page.evaluate(() => {
      const file = addGameRecord;
      addGameRecord = (key, record) => {
        addGameRecord = file;
        window.unfiledRecord = record;
        throw new Error('deliberate filing failure');
      };
      heldJudgments.shift()();
    });
    await page.waitForFunction(() => backupStatus.textContent.includes('deliberate filing failure'), null, { timeout: 15000 });
    assert.deepEqual(await page.evaluate(() => ({
      job: boardMetricJobs.get(window.unfiledRecord),
      backupText: backupStatus.textContent,
      backupReload: backupStatus.querySelector('button')?.textContent ?? null,
    })), {
      job: { status: 'error', error: 'deliberate filing failure' },
      backupText: 'Analysis failed: deliberate filing failure Reload the page',
      backupReload: 'Reload the page',
    });
    assert.deepEqual(await resultLine(), { loading: 0, alert: 'Results not shown: deliberate filing failure Reload the page',
      reload: 'Reload the page' });
    assert.deepEqual(errors.splice(0).map((stack) => stack.split('\n')[0].replace(/^Error: /, '')),
      ['deliberate filing failure']);

    // If the initial pending save (storeGame) aborts, the waiting result line
    // is replaced at once, the game stays out of history and off disk, and the
    // returning judgment skips storeCompletedGame instead of failing a second
    // time on a missing stored record.
    await page.evaluate(() => {
      const original = db.transaction;
      db.transaction = function (stores, mode, ...rest) {
        const tx = original.call(this, stores, mode, ...rest);
        if (Array.isArray(stores) && stores.includes(TRACE_STORE) && mode === 'readwrite') {
          db.transaction = original;
          queueMicrotask(() => tx.abort());
        }
        return tx;
      };
    });
    const abortedInitialWin = await winHeld();
    await page.waitForFunction((text) => backupStatus.textContent.includes(text), abortedSave, { timeout: 15000 });
    assert.deepEqual(await resultLine(), { loading: 0, alert: 'Results not shown: ' + abortedSave + ' Reload the page',
      reload: 'Reload the page' });
    await page.evaluate(() => heldJudgments.shift()());
    await page.waitForFunction(() => analysisLanes.get('reports').pending.size === 0);
    assert.equal(await page.evaluate((ended) => (history[modeKey()] || []).some((r) => r.endedAt === ended),
      abortedInitialWin), false);
    assert.equal(await storedRecord(abortedInitialWin), undefined);
    assert.deepEqual(errors.splice(0).map((stack) => stack.split('\n')[0].replace(/^Error: /, '')), [abortedSave]);

    // If another tab's upgrade closes the database while a finished game is
    // being judged, storeCompletedGame's failure stays a storage failure with
    // its reload button in #backup-status (never overwritten by analysisFailure),
    // and the unstored game is not added to RAM history.
    const fourthWin = await winHeld();
    await page.evaluate(() => setTimeout(() => db.onversionchange()));
    await page.waitForFunction(() => databaseClosedReason !== null);
    await page.evaluate(() => heldJudgments.shift()());
    const notSaved = 'game not saved: database changed in another tab; reload this page';
    await page.waitForFunction((text) => backupStatus.textContent.includes(text), notSaved, { timeout: 15000 });
    assert.deepEqual(await page.evaluate((ended) => ({
      inHistory: (history[modeKey()] || []).some((r) => r.endedAt === ended),
      backupText: backupStatus.textContent,
      backupReload: backupStatus.querySelector('button')?.textContent ?? null,
    }), fourthWin), {
      inHistory: false,
      backupText: notSaved + ' Reload the page',
      backupReload: 'Reload the page',
    });
    assert.deepEqual(await resultLine(), { loading: 0, alert: 'Results not shown: ' + notSaved + ' Reload the page',
      reload: 'Reload the page' });
    assert.deepEqual(errors.splice(0).map((stack) => stack.split('\n')[0].replace(/^Error: /, '')), [
      'database changed in another tab; reload this page',
      notSaved,
    ]);

    // Reloading onto a saved game whose restore-trace fails replaces its
    // waiting result line with its reason, releases the restored-layout scroll
    // lock, and reports the failure once (never duplicated by initGamePreferences).
    // The load first judges fourthWin (still pending), then restores the
    // shown game.
    await page.evaluate(() => sessionStorage.setItem('failNextRestore', '1'));
    await reloadStored(page);
    await ready();
    await page.waitForFunction(() => backupStatus.textContent.includes('deliberate restore failure'), null, { timeout: 15000 });
    assert.deepEqual(await resultLine(), {
      loading: 0,
      alert: 'Results not shown: deliberate restore failure Reload the page',
      reload: 'Reload the page',
    });
    assert.equal(await page.evaluate(() => waitingForRestoredLayout), false);
    assert.deepEqual(errors.splice(0).map((stack) => stack.split('\n')[0].replace(/^Error: /, '')),
      ['deliberate restore failure']);

    // A synchronous throw from storeCompletedGame's trace put must abort the
    // transaction so the queued record read does not commit the completed
    // record alone (split record/trace state); both stay evaluationPending on
    // disk and the waiting line shows the save failure with its reload button.
    const storedTrace = (ended) => page.evaluate((endedAt) => new Promise((resolve, reject) => {
      const tx = db.transaction(TRACE_STORE);
      const request = tx.objectStore(TRACE_STORE).get(endedAt);
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    }), ended);
    await holdJudgments();
    const syncFailWin = await winHeld();
    await page.evaluate(() => {
      const original = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args) {
        if (this.name === TRACE_STORE) {
          IDBObjectStore.prototype.put = original;
          throw new DOMException('deliberate trace put failure', 'DataCloneError');
        }
        return original.apply(this, args);
      };
      heldJudgments.shift()();
    });
    const syncFailText = 'game save failed: deliberate trace put failure';
    await page.waitForFunction((text) => backupStatus.textContent.includes(text), syncFailText, { timeout: 15000 });
    assert.deepEqual(await resultLine(), {
      loading: 0,
      alert: 'Results not shown: ' + syncFailText + ' Reload the page',
      reload: 'Reload the page',
    });
    assert.equal(await page.evaluate((ended) => (history[modeKey()] || []).some((r) => r.endedAt === ended),
      syncFailWin), false);
    assert.equal((await storedRecord(syncFailWin)).evaluationPending, true,
      'record stays pending when completion trace put throws synchronously');
    assert.equal((await storedTrace(syncFailWin)).evaluationPending, true,
      'trace stays pending when completion trace put throws synchronously');
    assert.deepEqual(errors.splice(0).map((stack) => stack.split('\n')[0].replace(/^Error: /, '')), [syncFailText]);
    await reloadStored(page);
    await ready();
    assert.equal((await storedRecord(syncFailWin)).evaluationPending, undefined);
    assert.equal((await storedTrace(syncFailWin)).evaluationPending, undefined);
    assert.deepEqual(errors, []);

    // A rejected rankings request while rendering a finished game's results
    // replaces the waiting result line with its reason and clears aria-busy.
    await page.evaluate(() => {
      const original = analysisTask;
      analysisTask = (lane, kind, payload) => {
        if (lane === 'rankings' && kind === 'ranks') {
          analysisTask = original;
          return Promise.reject(new Error('deliberate rankings failure'));
        }
        return original(lane, kind, payload);
      };
    });
    await playWin();
    await page.waitForFunction(() => backupStatus.textContent.includes('deliberate rankings failure')
      && document.querySelector('#result-ranks > [role=alert]') !== null, null, { timeout: 15000 });
    assert.deepEqual(await resultLine(), {
      loading: 0,
      alert: 'Results not shown: deliberate rankings failure Reload the page',
      reload: 'Reload the page',
    });
    assert.equal(await page.locator('#result-ranks').getAttribute('aria-busy'), null,
      'rendering failure clears aria-busy on #result-ranks');
    assert.deepEqual(errors.splice(0).map((stack) => stack.split('\n')[0].replace(/^Error: /, '')),
      ['deliberate rankings failure']);

    // A fatal worker error while judging a finished game replaces the waiting
    // result line and reports the failure once (never duplicated between
    // worker.onerror and the finished-game rejection handler).
    await page.evaluate(() => {
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (message, ...rest) {
        if (message && message.kind === 'finished-game') {
          Worker.prototype.postMessage = post;
          queueMicrotask(() => this.onerror(new ErrorEvent('error', { message: 'deliberate fatal worker error' })));
          return;
        }
        return post.call(this, message, ...rest);
      };
    });
    await playWin();
    const fatalText = 'reports worker: deliberate fatal worker error';
    await page.waitForFunction((text) => backupStatus.textContent.includes(text)
      && document.querySelector('#result-ranks > [role=alert]') !== null, fatalText, { timeout: 15000 });
    assert.deepEqual(await resultLine(), {
      loading: 0,
      alert: 'Results not shown: ' + fatalText + ' Reload the page',
      reload: 'Reload the page',
    });
    assert.deepEqual(errors.splice(0).map((stack) => stack.split('\n')[0].replace(/^Error: /, '')), [fatalText]);
    const barMatches = await page.locator('.page-errors li').allTextContents();
    assert.ok(barMatches.some((line) => line.includes(fatalText) && !line.includes('2 times')),
      'fatal worker error appears once in the error bar: ' + JSON.stringify(barMatches));
    await reloadStored(page);
    await ready();
    assert.deepEqual(errors, []);

    // If the database closes between painting the waiting result line and
    // storeGame starting, storeGame's synchronous failure replaces the waiting
    // result line immediately.
    await page.evaluate(() => {
      const original = reportResult;
      reportResult = function (...args) {
        reportResult = original;
        try {
          db.onversionchange();
        } catch (error) {
          window.versionChangeFailure = error.message;
        }
        return original.apply(this, args);
      };
    });
    await playWin();
    // reportResult runs after the ending click's paint (reportResultAfterPaint).
    await page.waitForFunction(() => window.versionChangeFailure !== undefined);
    assert.equal(await page.evaluate(() => window.versionChangeFailure), 'database changed in another tab; reload this page');
    await page.waitForFunction((text) => backupStatus.textContent.includes(text), notSaved, { timeout: 15000 });
    assert.deepEqual(await resultLine(), { loading: 0, alert: 'Results not shown: ' + notSaved + ' Reload the page',
      reload: 'Reload the page' });
    assert.deepEqual(errors.splice(0).map((stack) => stack.split('\n')[0].replace(/^Error: /, '')), [notSaved]);
    assert.deepEqual(refused, [], 'no request left the test origin');
    console.log(`judging views (${engine}): High scores and an old game opened during judgment are drawn again with the judged win, `
      + 'also when the judgment returns before the old game\u2019s restore, which still installs its motion stats; a judged or '
      + 'restored game\u2019s save, rendering, and worker failures (initial abort, closed DB before/during judgment, completion abort, '
      + 'synchronous trace-put throw without split state, filing error, rankings rejection, single-reported fatal worker error, '
      + 'restore failure) replace the waiting line with reload buttons, and an aborted completion of a pending '
      + 'game stops startup until the next load judges it');
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
