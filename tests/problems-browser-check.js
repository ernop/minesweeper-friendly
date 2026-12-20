'use strict';
// Minesweeper problems page, only on the permanent test origin in an isolated
// profile: the start ring, the preview and its cancel (also by a scroll
// under a still cursor, away or away and back, and by leaving the window),
// the start square
// opening by itself after one second, solving by opening the answer squares,
// a mine, the 1.5 click (flag with the right button, chord with the left while
// it is held), an interruption, Esc, the saved attempts, the profile and
// history, the square size preference, the backup round trip, and a board
// that keeps its place through every run at eight widths.
//
// Usage: node tests/problems-browser-check.js PLAYWRIGHT_CORE_DIR CHROMIUM [SCREENSHOT_DIR]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.argv[2]);

const { TEST_ORIGIN: ORIGIN, assertServesCheckout, confineToTestOrigin, gotoStored, reloadStored } = require('./test-origin.js');
const screenshots = process.argv[4];

(async () => {
  await assertServesCheckout();
  const browser = await chromium.launch({ executablePath: process.argv[3], headless: true, args: ['--no-sandbox'] });
  const refused = [];
  await confineToTestOrigin(browser, refused);
  try {
    const context = await browser.newContext({ viewport: { width: 1400, height: 1000 }, acceptDownloads: true });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    const shot = async (name) => {
      if (screenshots) await page.screenshot({ path: path.join(screenshots, 'problems-' + name + '.png'), fullPage: true });
    };

    await gotoStored(page, ORIGIN + 'problems.html');
    await page.waitForSelector('#problems-start:not([hidden])');
    assert.equal(await page.textContent('#problems-start-set'), 'Start 20 problems');
    const classCount = await page.evaluate(() => Object.keys(bank.classes).length);
    assert.equal(await page.locator('#problems-profile-ladders .problems-ladder').count(), classCount, 'one ladder per rule');
    assert.equal(await page.locator('#problems-profile-ladders .problems-ladder-label[data-kind="you"]').count(), 0,
      'no mark of yours before any attempt');
    await shot('home-empty');

    await page.check('#problems-cell-size input[value="16"]');
    await page.waitForFunction(() => new Promise((resolve) => {
      const request = problemDb.transaction(PREFERENCE_STORE).objectStore(PREFERENCE_STORE).get('cellPx');
      request.onsuccess = () => resolve(request.result === 16);
    }));
    await reloadStored(page);
    await page.waitForSelector('#problems-start:not([hidden])');
    assert.equal(await page.isChecked('#problems-cell-size input[value="16"]'), true, 'the square size is kept');
    await page.check('#problems-cell-size input[value="24"]');

    const center = (cell) => page.evaluate((i) => {
      const r = squareElements[i].getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, cell);
    const moveTo = async (cell) => {
      const p = await center(cell);
      await page.mouse.move(p.x, p.y, { steps: 4 });
    };
    const phase = () => page.evaluate(() => (live === null ? null : live.phase));
    const waitPhase = (wanted) => page.waitForFunction((w) => live !== null && live.phase === w, wanted);
    const openStart = async () => {
      const start = await page.evaluate(() => live.problem.start);
      await moveTo(start);
      await waitPhase('preview');
      const shownAt = Date.now();
      await waitPhase('running');
      assert.ok(Date.now() - shownAt >= 900, 'the start square opens after the one-second preview');
      return start;
    };
    const click = async (cell, button = 'left') => {
      await moveTo(cell);
      await page.mouse.down({ button });
      await page.mouse.up({ button });
    };
    const savedAttempts = () => page.evaluate(() => new Promise((resolve, reject) => {
      const request = problemDb.transaction(ATTEMPT_STORE).objectStore(ATTEMPT_STORE).getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    }));

    await page.click('#problems-start-set');
    await page.waitForSelector('#problems-play:not([hidden])');
    assert.equal(await phase(), 'waiting');
    assert.equal(await page.locator('#problems-start-ring').isVisible(), true, 'the ring shows where to rest');
    assert.equal(await page.locator('#board .cell.revealed').count(), 0, 'the board stays covered until the cursor rests');
    assert.equal(await page.locator('#problems-focus-box').isVisible(), true, 'the focus box shows where to look');
    const boxHolds = await page.evaluate(() => {
      const box = document.getElementById('problems-focus-box').getBoundingClientRect();
      return [live.problem.start, ...live.problem.freshSafe].every((cell) => {
        const r = squareElements[cell].getBoundingClientRect();
        return r.left >= box.left && r.right <= box.right && r.top >= box.top && r.bottom <= box.bottom;
      });
    });
    assert.equal(boxHolds, true, 'the box encloses the start square and every answer square');
    // A size applies once its save commits (problems-page.js saveCellSize),
    // so the board is measured after that, never in the same moment.
    const squareSizeBecomes = (px, what) => page.waitForFunction((size) =>
      squareElements[0].getBoundingClientRect().width === size, px, { timeout: 5000 })
      .catch((error) => { throw new Error(what + ' never sets the board square size to ' + px + ' px', { cause: error }); });
    await page.selectOption('#problems-play-cell-size', '40');
    await squareSizeBecomes(40, 'live resize in play header');
    await page.selectOption('#problems-play-cell-size', '24');
    await squareSizeBecomes(24, 'going back to 24 px in the play header');
    await shot('waiting');

    // The preview starts over when the cursor leaves the start square.
    const firstStart = await page.evaluate(() => live.problem.start);
    await moveTo(firstStart);
    await waitPhase('preview');
    assert.ok(await page.locator('#board .cell.revealed').count() > 0, 'the preview shows the board');
    await page.mouse.move(5, 5);
    assert.equal(await phase(), 'waiting');
    assert.equal(await page.locator('#board .cell.revealed').count(), 0, 'leaving the square covers the board again');
    // The pointer leaving the window straight from the start square sends no
    // mousemove (only mouseout and mouseleave): the preview ends there too.
    await moveTo(firstStart);
    await waitPhase('preview');
    const leftAt = await center(firstStart);
    await page.mouse.move(-20, leftAt.y);
    assert.deepEqual(await page.evaluate((s) => [live.phase, live.board.revealed[s], cursorClient], firstStart),
      ['waiting', false, null], 'leaving the window ends the preview and forgets the cursor\'s point');

    // Problem 1: open every answer square.
    const start = await openStart();
    assert.equal(await page.evaluate((s) => squareElements[s].classList.contains('revealed'), start), true);
    await shot('running');
    for (;;) {
      const next = await page.evaluate(() => (live.phase === 'running'
        ? live.problem.freshSafe.find((c) => !live.board.revealed[c]) : null));
      if (next === null || next === undefined) break;
      await click(next);
    }
    await page.waitForSelector('#problems-result:not([hidden])');
    let saved = await savedAttempts();
    assert.equal(saved.length, 1);
    assert.equal(saved[0].outcome, 'solved');
    assert.equal(saved[0].protocol, 'problems-v2');
    assert.ok(saved[0].startT - saved[0].previewT >= 1000);
    assert.ok(saved[0].samples.t.length > 3 && saved[0].samples.t[0] < 0, 'cursor samples from the preview on');
    const values = await page.locator('#problems-result-values .problems-value-number').allTextContents();
    assert.match(values[0], /^\d+\.\d\d s$/, 'thinking time shown');
    assert.match(values[2], /^\d+\.\d\d s$/, 'total time shown');
    assert.equal(await page.locator('#problems-result-ladder .problems-ladder-label[data-kind="you"]').count(), 1,
      'your time sits in the ladder');
    assert.equal(await page.locator('#problems-result-ladder .problems-ladder-label[data-kind="you"]')
      .evaluate((label) => getComputedStyle(label).backgroundColor), 'rgb(135, 206, 250)',
      'your mark wears the game’s this-game light blue');
    assert.ok(await page.locator('#problems-result-ladder .problems-ladder-label[data-kind="level"]').count() > 0,
      'the skill levels sit in the ladder');
    const ladderOrder = await page.$$eval('#problems-result-ladder .problems-ladder-label',
      (labels) => labels.map((l) => ({ top: parseFloat(l.style.top), value: parseFloat(l.firstChild.textContent) }))
        .sort((a, b) => a.top - b.top).map((l) => l.value));
    assert.deepEqual(ladderOrder, [...ladderOrder].sort((a, b) => a - b), 'fastest at the top');
    assert.equal(await page.locator('#board .cell.problems-answer-safe').count(),
      await page.evaluate(() => live.problem.freshSafe.length), 'the answer squares are shown');
    await shot('result');

    // Problem 2: a mine ends the attempt.
    await page.keyboard.press('Enter');
    await waitPhase('waiting');
    assert.equal(await page.textContent('#problems-play-count'), 'Problem 2 of 20');
    await openStart();
    const mine = await page.evaluate(() => live.board.mine.findIndex((m, i) => m && !live.board.revealed[i] && !live.board.flagged[i]));
    await click(mine);
    await page.waitForSelector('#problems-result:not([hidden])');
    assert.equal(await page.textContent('#problems-play-instruction'), 'Opened a mine');

    // Problem 3: the 1.5 click. Flag the start number's last unflagged mine
    // with the right button, keep holding it, press and release the left
    // button on the number: the chord opens the number's other squares.
    await page.keyboard.press('Enter');
    await waitPhase('waiting');
    const third = await openStart();
    const plan = await page.evaluate((s) => {
      const around = bank.neighbors[s];
      return {
        mines: around.filter((n) => live.board.mine[n] && !live.board.flagged[n]),
        safe: around.filter((n) => !live.board.mine[n] && !live.board.revealed[n]),
      };
    }, third);
    for (const m of plan.mines.slice(0, -1)) await click(m, 'right');
    if (plan.mines.length > 0) {
      await moveTo(plan.mines[plan.mines.length - 1]);
      await page.mouse.down({ button: 'right' });
      assert.equal(await page.evaluate((m) => live.board.flagged[m], plan.mines[plan.mines.length - 1]), true,
        'the right press flags at once');
      await moveTo(third);
      await page.mouse.down({ button: 'left' });
      await page.mouse.up({ button: 'left' });
      await page.mouse.up({ button: 'right' });
    } else {
      await click(third);
    }
    const chordState = await page.evaluate((cells) => ({
      opened: cells.every((c) => live.board.revealed[c]),
      kinds: live.actions.map((a) => a.kind),
    }), plan.safe);
    assert.equal(chordState.opened, true, 'the chord opened the number\'s other squares');
    assert.equal(chordState.kinds[chordState.kinds.length - 1], 'chord');
    if (await phase() === 'running') {
      await page.evaluate(() => window.dispatchEvent(new FocusEvent('blur')));
    }
    await page.waitForSelector('#problems-result:not([hidden])');

    // Problem 4: switching away interrupts a running attempt.
    await page.keyboard.press('Enter');
    await waitPhase('waiting');
    await openStart();
    await page.evaluate(() => window.dispatchEvent(new FocusEvent('blur')));
    await page.waitForSelector('#problems-result:not([hidden])');
    assert.equal(await page.textContent('#problems-play-instruction'), 'Interrupted (tab or window changed)');

    // Problem 5: Esc stops the set; the stopped attempt is saved as such.
    await page.keyboard.press('Enter');
    await waitPhase('waiting');
    await openStart();
    await page.keyboard.press('Escape');
    await page.waitForSelector('#problems-summary:not([hidden])');
    assert.equal(await page.locator('#problems-summary-table tbody tr').count(), 5);
    saved = await savedAttempts();
    assert.deepEqual(saved.map((a) => a.outcome).slice(0, 2), ['solved', 'mine']);
    assert.equal(saved[3].outcome, 'interrupted');
    assert.equal(saved[4].outcome, 'abandoned');
    await shot('summary');

    await page.click('#problems-summary-done');
    await page.waitForSelector('#problems-profile:not([hidden])');
    assert.match(await page.textContent('#problems-history-count'), /^5 attempts saved/);
    assert.equal(await page.locator('#problems-history-table tbody tr').count(), 5);
    const timedRules = await page.evaluate(() => problemProfile(bank, attempts).filter((r) => r.medianThinkMs !== null).length);
    assert.ok(timedRules >= 1);
    assert.equal(await page.locator('#problems-profile-ladders .problems-ladder-label[data-kind="you"]').count(), timedRules,
      'every rule with a timed solve shows your median among the levels');
    await shot('home-history');

    // Last-flag drill: rest on the ring, the board appears, then the 1.5 click
    // (right press on the missing mine, hold, left press on the number).
    assert.equal(await page.textContent('#drill-stats'), 'Not tried yet.');
    await page.click('#drill-start');
    await page.waitForSelector('#problems-play:not([hidden])');
    assert.match(await page.textContent('#problems-play-count'), /^Last-flag drill 1 of 10$/);
    const drill = await page.evaluate(() => ({ start: live.problem.start, mine: live.problem.mineCell, number: live.problem.number }));
    await moveTo(drill.start);
    await waitPhase('running');
    await moveTo(drill.mine);
    await page.mouse.down({ button: 'right' });
    await moveTo(drill.number);
    await page.mouse.down({ button: 'left' });
    await page.mouse.up({ button: 'left' });
    await page.mouse.up({ button: 'right' });
    await page.waitForSelector('#problems-result:not([hidden])');
    const drillValues = await page.locator('#problems-result-values .problems-value-number').allTextContents();
    assert.equal(drillValues[1], '2', 'flag and chord: two clicks');
    assert.equal(drillValues[2], 'yes', 'the 1.5 click was used');
    const drills = await page.evaluate(() => new Promise((resolve, reject) => {
      const request = problemDb.transaction(DRILL_STORE).objectStore(DRILL_STORE).getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    }));
    assert.equal(drills.length, 1);
    assert.equal(drills[0].outcome, 'solved');
    assert.deepEqual(drills[0].actions.map((a) => [a.kind, a.gesture === true]), [['flag', false], ['chord', true]]);
    await shot('drill-result');
    await page.click('#problems-stop');
    await page.waitForSelector('#problems-summary:not([hidden])');
    await page.click('#problems-summary-done');
    await page.waitForSelector('#problems-drill:not([hidden])');
    assert.match(await page.textContent('#drill-stats'), /^1 positions tried, 1 solved; median time \d+\.\d\d s; 1\.5 click in 100% of solved positions\.$/);

    // Pointing test: press the start square, then 24 targets, missing once.
    assert.equal(await page.textContent('#pointing-count'), 'Not taken yet.');
    await page.click('#pointing-start');
    await page.waitForSelector('#problems-play:not([hidden])');
    assert.equal(await page.locator('#problems-focus-box').isVisible(), false, 'no focus box in the pointing test');
    await click(await page.evaluate(() => POINTING_START[1] * bank.width + POINTING_START[0]));
    for (let i = 0; i < 24; i++) {
      await page.waitForFunction(() => pointing !== null && pointing.phase === 'showing');
      const target = await page.evaluate(() => pointing.route[pointing.index].cell);
      assert.equal(await page.evaluate((cell) => squareElements[cell].classList.contains('pointing-target'), target), true);
      if (i === 0) await click(0);
      await click(target);
    }
    await page.waitForSelector('#problems-result:not([hidden])');
    assert.equal(await page.locator('#problems-result-ladder .problems-ladder').count(), 3, 'one travel ladder per move length');
    assert.equal(await page.locator('#problems-answer-key').isVisible(), false);
    const runs = await page.evaluate(() => new Promise((resolve, reject) => {
      const request = problemDb.transaction(POINTING_STORE).objectStore(POINTING_STORE).getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    }));
    assert.equal(runs.length, 1);
    assert.equal(runs[0].outcome, 'complete');
    assert.equal(runs[0].targets.length, 24);
    assert.equal(runs[0].targets[0].misses.length, 1);
    await shot('pointing-result');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#problems-pointing:not([hidden])');
    assert.match(await page.textContent('#pointing-count'), /^1 complete run\. Latest:$/);
    assert.equal(await page.locator('#pointing-latest .problems-ladder').count(), 3);
    assert.match(await page.textContent('#pointing-latest'), /All runs so far at \d+ px squares\./);
    // A run at a second square size turns the hint into the comparison table.
    const sizeRows = await page.evaluate(() => {
      pointingRuns.push({ ...pointingRuns[0], startedAt: pointingRuns[0].startedAt + 1, cellPx: 16 });
      renderPointingHome();
      return [...document.querySelectorAll('#pointing-latest table tbody tr')].map((tr) => tr.cells[0].textContent);
    });
    assert.deepEqual(sizeRows, ['16 px', (await page.evaluate(() => pointingRuns[0].cellPx)) + ' px']);
    if (screenshots) await page.locator('#problems-pointing').screenshot({ path: path.join(screenshots, 'problems-pointing-sizes.png') });
    await page.evaluate(() => {
      pointingRuns.pop();
      renderPointingHome();
    });

    // Backup: export, empty the stores, import.
    const downloaded = page.waitForEvent('download');
    await page.click('#problems-export');
    const file = await (await downloaded).path();
    const exported = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(exported.format, 'minesweeper-problems-attempts');
    assert.equal(exported.attempts.length, 5);
    assert.equal(exported.pointingRuns.length, 1);
    assert.equal(exported.drillAttempts.length, 1);
    await page.evaluate(() => new Promise((resolve, reject) => {
      const tx = problemDb.transaction([ATTEMPT_STORE, POINTING_STORE, DRILL_STORE], 'readwrite');
      tx.objectStore(ATTEMPT_STORE).clear();
      tx.objectStore(POINTING_STORE).clear();
      tx.objectStore(DRILL_STORE).clear();
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    }));
    await reloadStored(page);
    await page.waitForSelector('#problems-history:not([hidden])');
    assert.equal(await page.textContent('#problems-history-count'), 'No attempts yet.');
    await page.setInputFiles('#problems-import', file);
    await page.waitForSelector('#problems-backup-status:not([hidden])');
    assert.match(await page.textContent('#problems-backup-status'),
      /^Imported 5 new attempts, 1 pointing runs, and 1 drill attempts; 0 were already here\.$/);
    assert.equal((await savedAttempts()).length, 5);

    // Multi-tab import: another tab stores one of the exported attempts while
    // this tab holds an empty store in RAM. Importing the full export adds the
    // remaining items instead of aborting on ConstraintError, and keeps both.
    await page.evaluate(() => new Promise((resolve, reject) => {
      const tx = problemDb.transaction([ATTEMPT_STORE, POINTING_STORE, DRILL_STORE], 'readwrite');
      tx.objectStore(ATTEMPT_STORE).clear();
      tx.objectStore(POINTING_STORE).clear();
      tx.objectStore(DRILL_STORE).clear();
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    }));
    await reloadStored(page);
    await page.waitForSelector('#problems-history:not([hidden])');
    await page.evaluate((firstAttempt) => new Promise((resolve, reject) => {
      const tx = problemDb.transaction(ATTEMPT_STORE, 'readwrite');
      tx.objectStore(ATTEMPT_STORE).put(firstAttempt);
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    }), exported.attempts[0]);
    await page.setInputFiles('#problems-import', file);
    await page.waitForSelector('#problems-backup-status:not([hidden])');
    assert.match(await page.textContent('#problems-backup-status'),
      /^Imported 4 new attempts, 1 pointing runs, and 1 drill attempts; 1 were already here\.$/);
    assert.equal((await savedAttempts()).length, 5);

    // Multi-tab skill drill stats: another tab writes a different drill's
    // progress directly to storage after this tab loaded; recording a stat on
    // this tab preserves both drills in IndexedDB.
    await page.evaluate(() => new Promise((resolve, reject) => {
      const tx = problemDb.transaction(PREFERENCE_STORE, 'readwrite');
      tx.objectStore(PREFERENCE_STORE).put(
        { 'eyes-ahead': { attempts: 2, solved: 2, firstTimes: [310, 330], medianMs: 320, lastPlayedAt: 1000 } },
        'skillDrills',
      );
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    }));
    await page.evaluate(() => recordSkillDrillStat('anti-drift', true, 420, 2000));
    await page.waitForFunction(() => Boolean(skillDrillStats['anti-drift'] && skillDrillStats['eyes-ahead']));
    const mergedSkills = await page.evaluate(() => new Promise((resolve, reject) => {
      const tx = problemDb.transaction(PREFERENCE_STORE);
      const req = tx.objectStore(PREFERENCE_STORE).get('skillDrills');
      tx.oncomplete = () => resolve(req.result);
      tx.onabort = () => reject(tx.error);
    }));
    assert.equal(mergedSkills['eyes-ahead'].attempts, 2, 'other tab drill stats kept');
    assert.equal(mergedSkills['anti-drift'].attempts, 1, 'this tab drill stat added');

    // The game's database exists but fails to open: the square size cannot
    // be read, so the page stops with the reason and a reload button rather
    // than using its own size.
    const openErrors = [];
    const failedOpenPage = await context.newPage();
    failedOpenPage.on('pageerror', (error) => openErrors.push(error.message));
    await failedOpenPage.addInitScript(() => {
      const open = IDBFactory.prototype.open;
      IDBFactory.prototype.open = function (name, ...rest) {
        if (name !== 'minesweeper-friendly') return open.call(this, name, ...rest);
        const req = { error: new DOMException('the disk is unreadable', 'UnknownError') };
        queueMicrotask(() => req.onerror(new Event('error')));
        return req;
      };
    });
    await gotoStored(failedOpenPage, ORIGIN + 'problems.html');
    await failedOpenPage.locator('#problems-status button', { hasText: 'Reload the page' }).waitFor();
    assert.match(await failedOpenPage.locator('#problems-status').innerText(),
      /the game database failed to open: UnknownError: the disk is unreadable/);
    assert.equal(openErrors.length, 1);
    await failedOpenPage.close();

    // The game's square size differs from the one last seen, so startup saves
    // it; when that save fails, startup stops there with the reason and a
    // reload button instead of going on and hiding them.
    const syncContext = await browser.newContext();
    const syncErrors = [];
    const syncPage = await syncContext.newPage();
    syncPage.on('pageerror', (error) => syncErrors.push(error.message));
    await gotoStored(syncPage, ORIGIN + 'guardian-angel-help.html');
    await syncPage.evaluate(() => new Promise((resolve, reject) => {
      const request = indexedDB.open('minesweeper-friendly', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('userdata');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const tx = request.result.transaction('userdata', 'readwrite');
        tx.objectStore('userdata').put(32, ['settings', 'cellSize']);
        tx.oncomplete = () => { request.result.close(); resolve(); };
        tx.onabort = () => reject(tx.error);
      };
    }));
    await syncPage.addInitScript(() => {
      const transaction = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function (stores, mode) {
        const tx = transaction.call(this, stores, mode);
        if (this.name === 'minesweeper-problems' && mode === 'readwrite') tx.commit = () => tx.abort();
        return tx;
      };
    });
    await gotoStored(syncPage, ORIGIN + 'problems.html');
    await syncPage.locator('#problems-status', { hasText: 'square size not saved: transaction aborted' }).waitFor();
    // A read queued now completes after any read startup still had queued.
    await syncPage.evaluate(() => new Promise((resolve, reject) => {
      const request = problemDb.transaction(PREFERENCE_STORE).objectStore(PREFERENCE_STORE).get('skillDrills');
      request.onsuccess = resolve;
      request.onerror = () => reject(request.error);
    }));
    assert.equal(await syncPage.locator('#problems-status').isVisible(), true, 'the failure stays in view');
    assert.equal(await syncPage.locator('#problems-status button', { hasText: 'Reload the page' }).count(), 1);
    assert.equal(await syncPage.locator('#problems-start').isVisible(), false, 'startup stopped at the failed save');
    assert.equal(syncErrors.length, 1);
    await syncContext.close();

    // A blocked problem-database upgrade asks to close the other tabs of this
    // site (Training and archive sync can hold it too) and, if the blocker
    // closes before reload, neither upgrades in the background nor leaks an
    // open handle that blocks a later upgrade.
    const blockedContext = await browser.newContext();
    const holderPage = await blockedContext.newPage();
    await gotoStored(holderPage, ORIGIN + 'guardian-angel-help.html');
    await holderPage.evaluate(() => new Promise((resolve, reject) => {
      const request = indexedDB.open('minesweeper-problems', 2);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains('attempts')) {
          request.result.createObjectStore('attempts', { keyPath: 'startedAt' });
          request.result.createObjectStore('preferences');
        }
        if (!request.result.objectStoreNames.contains('pointingRuns')) {
          request.result.createObjectStore('pointingRuns', { keyPath: 'startedAt' });
        }
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        window.heldProblemDb = request.result;
        resolve();
      };
    }));
    const blockedErrors = [];
    const blockedPage = await blockedContext.newPage();
    blockedPage.on('pageerror', (error) => blockedErrors.push(error.message));
    await gotoStored(blockedPage, ORIGIN + 'problems.html');
    const blockedMessage = 'problem database update blocked; close the other tabs of this site and reload';
    await blockedPage.locator('#problems-status', { hasText: blockedMessage }).waitFor();
    assert.equal(await blockedPage.locator('#problems-status button', { hasText: 'Reload the page' }).count(), 1);
    assert.equal(await blockedPage.locator('#problems-start').isVisible(), false, 'blocked startup stays stopped');
    assert.deepEqual(blockedErrors, [blockedMessage]);
    await holderPage.close();
    const probePage = await blockedContext.newPage();
    await gotoStored(probePage, ORIGIN + 'guardian-angel-help.html');
    const postUnblock = await probePage.evaluate(() => new Promise((resolve, reject) => {
      const request = indexedDB.open('minesweeper-problems', 4);
      setTimeout(() => reject(new Error('the version-4 probe did not reach its upgrade in 5 s')), 5000);
      request.onblocked = () => reject(new Error('the blocked page left a connection open after the unblock'));
      request.onupgradeneeded = (event) => {
        resolve(event.oldVersion);
        event.target.transaction.abort();
      };
      request.onerror = () => {
        if (request.error.name !== 'AbortError') reject(request.error);
      };
    }));
    assert.equal(postUnblock, 2, 'blocked page did not run its upgrade in the background');
    await blockedContext.close();

    // Forced close by the browser (site data cleared via DevTools): the page
    // reports it immediately with a reload button, and a later save fails with
    // that reason instead of a raw InvalidStateError or changing cellPx.
    const clearContext = await browser.newContext();
    const clearedErrors = [];
    const clearedPage = await clearContext.newPage();
    clearedPage.on('pageerror', (error) => clearedErrors.push(error.message));
    await gotoStored(clearedPage, ORIGIN + 'problems.html');
    await clearedPage.waitForSelector('#problems-start:not([hidden])');
    const devtools = await clearContext.newCDPSession(clearedPage);
    await devtools.send('Storage.clearDataForOrigin', { origin: ORIGIN.slice(0, -1), storageTypes: 'indexeddb' });
    const forcedReason = 'the browser closed the problem database (site data cleared or a storage failure); reload this page';
    await clearedPage.locator('#problems-status', { hasText: forcedReason }).waitFor();
    assert.equal(await clearedPage.locator('#problems-status button', { hasText: 'Reload the page' }).count(), 1);
    await clearedPage.click('#problems-cell-size input[value="16"]');
    await clearedPage.locator('#problems-status', { hasText: 'square size not saved: ' + forcedReason }).waitFor();
    assert.equal(await clearedPage.evaluate(() => cellPx), 24, 'closed database save does not mutate cellPx');
    assert.equal(await clearedPage.locator('#problems-cell-size input[value="24"]').isChecked(), true,
      'the size controls go back to the size in use');
    assert.deepEqual(clearedErrors, [forcedReason, 'square size not saved: ' + forcedReason]);
    await clearContext.close();

    // A square-size save that aborts leaves the size in use, and the
    // controls go back to it.
    const abortSizeContext = await browser.newContext();
    const abortSizeErrors = [];
    const abortSizePage = await abortSizeContext.newPage();
    abortSizePage.on('pageerror', (error) => abortSizeErrors.push(error.message));
    await gotoStored(abortSizePage, ORIGIN + 'problems.html');
    await abortSizePage.waitForSelector('#problems-start:not([hidden])');
    await abortSizePage.evaluate(() => {
      const original = problemDb.transaction;
      problemDb.transaction = function (stores, mode, ...rest) {
        const tx = original.call(this, stores, mode, ...rest);
        // saveCellSize commits at once, so the abort takes its place.
        if (mode === 'readwrite') {
          problemDb.transaction = original;
          tx.commit = () => tx.abort();
        }
        return tx;
      };
    });
    await abortSizePage.click('#problems-cell-size input[value="16"]');
    await abortSizePage.locator('#problems-status', { hasText: 'square size not saved: transaction aborted' }).waitFor();
    assert.deepEqual(await abortSizePage.evaluate(() => new Promise((resolve, reject) => {
      const tx = problemDb.transaction(PREFERENCE_STORE);
      const request = tx.objectStore(PREFERENCE_STORE).get('cellPx');
      tx.oncomplete = () => resolve({ cellPx, stored: request.result ?? null,
        checked: document.querySelector('#problems-cell-size input:checked')?.value ?? null,
        reload: document.querySelector('#problems-status button')?.textContent ?? null });
      tx.onabort = () => reject(tx.error);
    })), { cellPx: 24, stored: null, checked: '24', reload: 'Reload the page' });
    // A later choice sent while the failing save is pending applies once it
    // commits, and the controls show it again.
    await abortSizePage.evaluate(() => {
      const original = problemDb.transaction;
      problemDb.transaction = function (stores, mode, ...rest) {
        const tx = original.call(this, stores, mode, ...rest);
        if (mode === 'readwrite') {
          problemDb.transaction = original;
          tx.commit = () => tx.abort();
        }
        return tx;
      };
      document.querySelector('#problems-cell-size input[value="16"]').click();
      document.querySelector('#problems-cell-size input[value="20"]').click();
    });
    await abortSizePage.waitForFunction(() => cellPx === 20);
    assert.deepEqual(await abortSizePage.evaluate(() => new Promise((resolve, reject) => {
      const tx = problemDb.transaction(PREFERENCE_STORE);
      const request = tx.objectStore(PREFERENCE_STORE).get('cellPx');
      tx.oncomplete = () => resolve({ stored: request.result,
        checked: document.querySelector('#problems-cell-size input:checked').value });
      tx.onabort = () => reject(tx.error);
    })), { stored: 20, checked: '20' });
    assert.deepEqual(abortSizeErrors, ['square size not saved: transaction aborted', 'square size not saved: transaction aborted']);
    await abortSizeContext.close();

    // A startup read whose transaction aborts after its request succeeded
    // stops startup with its reason, never going on with that read.
    const abortReadContext = await browser.newContext();
    await abortReadContext.addInitScript(() => {
      const get = IDBObjectStore.prototype.get;
      IDBObjectStore.prototype.get = function (key) {
        const request = get.call(this, key);
        if (key === 'skillDrills') {
          IDBObjectStore.prototype.get = get;
          request.addEventListener('success', () => request.transaction.abort());
        }
        return request;
      };
    });
    const abortReadErrors = [];
    const abortReadPage = await abortReadContext.newPage();
    abortReadPage.on('pageerror', (error) => abortReadErrors.push(error.message));
    await gotoStored(abortReadPage, ORIGIN + 'problems.html');
    await abortReadPage.locator('#problems-status', { hasText: 'skill drills failed to load: transaction aborted' }).waitFor();
    assert.deepEqual(await abortReadPage.evaluate(() => ({
      reload: document.querySelector('#problems-status button')?.textContent ?? null,
      home: !byId('problems-start').hidden,
    })), { reload: 'Reload the page', home: false });
    assert.deepEqual(abortReadErrors, ['skill drills failed to load: transaction aborted']);
    await abortReadContext.close();

    // Another tab upgrades the problem database: this tab closes its handle,
    // shows the reload prompt, and guards later saves with the same reason.
    const upgradeContext = await browser.newContext();
    const upgradeErrors = [];
    const upgradePage = await upgradeContext.newPage();
    upgradePage.on('pageerror', (error) => upgradeErrors.push(error.message));
    await gotoStored(upgradePage, ORIGIN + 'problems.html');
    await upgradePage.waitForSelector('#problems-start:not([hidden])');
    const upgraderPage = await upgradeContext.newPage();
    await gotoStored(upgraderPage, ORIGIN + 'guardian-angel-help.html');
    await upgraderPage.evaluate(() => new Promise((resolve, reject) => {
      const request = indexedDB.open('minesweeper-problems', 4);
      setTimeout(() => reject(new Error('the version-4 upgrade did not finish in 5 s')), 5000);
      request.onblocked = () => reject(new Error('the problems tab kept its connection open on versionchange'));
      request.onerror = () => reject(request.error);
      request.onsuccess = () => { request.result.close(); resolve(); };
    }));
    const versionReason = 'the problem database changed in another tab; reload this page';
    await upgradePage.locator('#problems-status', { hasText: versionReason }).waitFor();
    assert.equal(await upgradePage.locator('#problems-status button', { hasText: 'Reload the page' }).count(), 1);
    await upgradePage.click('#problems-cell-size input[value="16"]');
    await upgradePage.locator('#problems-status', { hasText: 'square size not saved: ' + versionReason }).waitFor();
    assert.equal(await upgradePage.evaluate(() => cellPx), 24, 'versionchange-closed save does not mutate cellPx');
    assert.equal(await upgradePage.locator('#problems-cell-size input[value="24"]').isChecked(), true,
      'the size controls go back to the size in use');
    assert.deepEqual(upgradeErrors, [versionReason, 'square size not saved: ' + versionReason]);
    await upgradeContext.close();

    // Another tab's game-database upgrade is held up by a third tab, so the
    // page's game-database read queues behind it and no blocked event fires:
    // after 10 s startup says what can hold it up, and the notice goes once
    // the upgrade lets the read through. In the second page another tab
    // upgrades the problem database meanwhile, closing the connection before
    // startup has kept it; startup then stops with that reason.
    const queuedBehindGameUpgrade = async () => {
      const queuedContext = await browser.newContext();
      const holder = await queuedContext.newPage();
      // The game page creates its database; leaving it closes its connection.
      await gotoStored(holder, ORIGIN);
      await holder.waitForFunction(() => typeof preferenceUIReady !== 'undefined' && preferenceUIReady);
      await gotoStored(holder, ORIGIN + 'guardian-angel-help.html');
      const gameVersion = await holder.evaluate(() => new Promise((resolve, reject) => {
        const request = indexedDB.open('minesweeper-friendly');
        request.onsuccess = () => { window.heldGameDb = request.result; resolve(request.result.version); };
        request.onerror = () => reject(request.error);
      }));
      const upgrader = await queuedContext.newPage();
      await gotoStored(upgrader, ORIGIN + 'guardian-angel-help.html');
      await upgrader.evaluate((version) => new Promise((resolve) => {
        const request = indexedDB.open('minesweeper-friendly', version);
        request.onblocked = resolve;
        // Aborted so the database the queued read finally opens is unchanged.
        request.onupgradeneeded = (event) => event.target.transaction.abort();
        request.onerror = () => {};
      }), gameVersion + 1);
      const queuedErrors = [];
      const queued = await queuedContext.newPage();
      queued.on('pageerror', (error) => queuedErrors.push(error.message));
      await gotoStored(queued, ORIGIN + 'problems.html');
      return { queuedContext, holder, queued, queuedErrors };
    };
    const recovering = await queuedBehindGameUpgrade();
    const closing = await queuedBehindGameUpgrade();
    const waitText = 'Saved data has not opened after 10 s: another tab of this site may be holding it. '
      + 'Close the other tabs of this site, then reload this page.';
    await recovering.queued.locator('#problems-status', { hasText: waitText }).waitFor();
    assert.equal(await recovering.queued.locator('#problems-status button', { hasText: 'Reload the page' }).count(), 1);
    await recovering.holder.close();
    await recovering.queued.waitForSelector('#problems-start:not([hidden])');
    assert.equal(await recovering.queued.locator('#problems-status').isHidden(), true);
    assert.equal(await recovering.queued.locator('#problems-status').textContent(), 'Loading the problems\u2026');
    assert.deepEqual(recovering.queuedErrors, []);
    await recovering.queuedContext.close();
    await closing.queued.locator('#problems-status', { hasText: waitText }).waitFor();
    await closing.holder.evaluate(() => new Promise((resolve, reject) => {
      const request = indexedDB.open('minesweeper-problems', 4);
      setTimeout(() => reject(new Error('the version-4 upgrade did not finish in 5 s')), 5000);
      request.onblocked = () => reject(new Error('the problems tab kept its connection open on versionchange'));
      request.onerror = () => reject(request.error);
      request.onsuccess = () => { request.result.close(); resolve(); };
    }));
    await closing.queued.locator('#problems-status', { hasText: versionReason }).waitFor();
    await closing.holder.close();
    await closing.queued.locator('#problems-status', { hasText: 'attempts failed to load: ' + versionReason }).waitFor();
    assert.equal(await closing.queued.locator('#problems-status button', { hasText: 'Reload the page' }).count(), 1);
    assert.equal(await closing.queued.locator('#problems-start').isVisible(), false, 'startup stays stopped');
    assert.deepEqual(closing.queuedErrors, [versionReason, 'attempts failed to load: ' + versionReason]);
    await closing.queuedContext.close();

    // The missed-pattern loader's game-database open queues the same way:
    // its card says so after 10 s and goes on once the upgrade lets it through.
    const missedContext = await browser.newContext();
    const missedPage = await missedContext.newPage();
    const missedErrors = [];
    missedPage.on('pageerror', (error) => missedErrors.push(error.message));
    await gotoStored(missedPage, ORIGIN);
    await missedPage.waitForFunction(() => typeof preferenceUIReady !== 'undefined' && preferenceUIReady);
    await gotoStored(missedPage, ORIGIN + 'problems.html');
    await missedPage.waitForSelector('#problems-start:not([hidden])');
    await missedPage.waitForFunction(() => missed.status !== 'loading');
    const missedHolder = await missedContext.newPage();
    await gotoStored(missedHolder, ORIGIN + 'guardian-angel-help.html');
    const missedGameVersion = await missedHolder.evaluate(() => new Promise((resolve, reject) => {
      const request = indexedDB.open('minesweeper-friendly');
      request.onsuccess = () => { window.heldGameDb = request.result; resolve(request.result.version); };
      request.onerror = () => reject(request.error);
    }));
    const missedUpgrader = await missedContext.newPage();
    await gotoStored(missedUpgrader, ORIGIN + 'guardian-angel-help.html');
    await missedUpgrader.evaluate((version) => new Promise((resolve) => {
      const request = indexedDB.open('minesweeper-friendly', version);
      request.onblocked = resolve;
      request.onupgradeneeded = (event) => event.target.transaction.abort();
      request.onerror = () => {};
    }), missedGameVersion + 1);
    await missedPage.evaluate(() => { loadMissedPositions(); });
    const missedWait = 'Your games have not opened after 10 s: another tab of this site may be holding them. '
      + 'Close the other tabs of this site, then reload this page.';
    await missedPage.locator('#missed-status', { hasText: missedWait }).waitFor();
    assert.equal(await missedPage.locator('#missed-status button', { hasText: 'Reload the page' }).count(), 1);
    await missedHolder.close();
    await missedPage.waitForFunction(() => missed.status !== 'waiting' && missed.status !== 'loading');
    assert.doesNotMatch(await missedPage.locator('#missed-status').innerText(), /have not opened/);
    assert.deepEqual(missedErrors, []);
    await missedContext.close();

    // On a narrow screen the board area scrolls sideways: the square under
    // the cursor is the one acted on and recorded, wherever the area has
    // scrolled since the board was measured.
    const narrowContext = await browser.newContext({ viewport: { width: 420, height: 900 } });
    const narrowPage = await narrowContext.newPage();
    const narrowErrors = [];
    narrowPage.on('pageerror', (error) => narrowErrors.push(error.message));
    await gotoStored(narrowPage, ORIGIN + 'problems.html');
    await narrowPage.waitForSelector('#problems-start:not([hidden])');
    await narrowPage.click('#problems-start-set');
    await narrowPage.waitForSelector('#problems-play:not([hidden])');
    assert.equal(await narrowPage.evaluate(() => {
      const area = document.getElementById('problems-board-area');
      return area.scrollWidth > area.clientWidth + 2 * squareElements[0].getBoundingClientRect().width;
    }), true, 'the board is wider than the narrow screen');
    // Scrolled at least one square, or to put the square mid-area, keeping
    // it in view (unscrolled for the first column); the cursor at that
    // square's middle.
    const scrollTo = (cell) => narrowPage.evaluate((i) => {
      const area = document.getElementById('problems-board-area');
      const square = squareElements[i];
      area.scrollLeft = square.offsetLeft >= square.offsetWidth
        ? Math.max(square.offsetWidth, square.offsetLeft - area.clientWidth / 2) : 0;
      const r = square.getBoundingClientRect();
      return { scrolled: area.scrollLeft, x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, cell);
    const narrowStart = await narrowPage.evaluate(() => live.problem.start);
    const restOnStart = async () => {
      const at = await scrollTo(narrowStart);
      await narrowPage.mouse.move(at.x + 3, at.y + 3);
      await narrowPage.mouse.move(at.x, at.y, { steps: 4 });
      await narrowPage.waitForFunction(() => live.phase === 'preview', null, { timeout: 5000 })
        .catch((error) => { throw new Error('resting on the start square starts no preview', { cause: error }); });
      return at;
    };
    // The area scrolled one square under a still cursor (no mousemove)
    // during the preview: the start square is no longer under it, so the
    // preview ends without opening it.
    const atStart = await restOnStart();
    assert.notEqual(await narrowPage.evaluate(({ x, y }) => {
      const area = document.getElementById('problems-board-area');
      const width = squareElements[0].getBoundingClientRect().width;
      area.scrollLeft += area.scrollLeft >= width ? -width : width;
      return squareAt(gridPosition({ clientX: x, clientY: y }));
    }, atStart), narrowStart, 'the scroll moved another square under the cursor');
    await narrowPage.waitForFunction(() => live.phase !== 'preview');
    assert.deepEqual(await narrowPage.evaluate((start) => [live.phase, live.board.revealed[start]], narrowStart),
      ['waiting', false], 'a preview whose start square scrolled away opens nothing');
    // Scrolled away and back within the preview, still without a mousemove:
    // the frames with another square under the cursor end the preview, so
    // the square does not open when the second would have run out.
    const atStartAgain = await restOnStart();
    assert.equal(await narrowPage.evaluate(async ({ x, y }) => {
      const area = document.getElementById('problems-board-area');
      const width = squareElements[0].getBoundingClientRect().width;
      const step = area.scrollLeft >= width ? -width : width;
      area.scrollLeft += step;
      const away = squareAt(gridPosition({ clientX: x, clientY: y }));
      for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
      area.scrollLeft -= step;
      return away !== live.problem.start;
    }, atStartAgain), true, 'the scroll moved another square under the cursor');
    await narrowPage.waitForFunction(() => live.phase !== 'preview' || performance.now() - live.previewT > 1500);
    assert.deepEqual(await narrowPage.evaluate((start) => [live.phase, live.board.revealed[start]], narrowStart),
      ['waiting', false], 'a preview whose start square scrolled away and back opens nothing');
    await restOnStart();
    await narrowPage.waitForFunction(() => live.phase === 'running');
    // With the area scrolled to its far end (and the running instruction
    // wrapped above the board), each square in view is the one the page
    // finds under a cursor at its middle.
    assert.deepEqual(await narrowPage.evaluate(() => {
      const area = document.getElementById('problems-board-area');
      area.scrollLeft = area.scrollWidth;
      const areaRect = area.getBoundingClientRect();
      const wrong = [];
      squareElements.forEach((square, i) => {
        const r = square.getBoundingClientRect();
        if (r.left < areaRect.left || r.right > areaRect.right) return;
        const clientX = r.left + r.width / 2;
        const clientY = r.top + r.height / 2;
        const at = squareAt(gridPosition({ clientX, clientY, pageX: clientX + scrollX, pageY: clientY + scrollY }));
        if (at !== i) wrong.push([i, at]);
      });
      return [area.scrollLeft > 0, wrong];
    }), [true, []], 'each square in view of the scrolled area is the square under the cursor');
    // The answer square farthest right, so scrolling keeps it in view.
    const answer = await narrowPage.evaluate(() => live.problem.freshSafe.filter((c) => !live.board.revealed[c])
      .sort((a, b) => squareElements[b].offsetLeft - squareElements[a].offsetLeft)[0]);
    const atAnswer = await scrollTo(answer);
    await narrowPage.mouse.move(atAnswer.x, atAnswer.y, { steps: 4 });
    await narrowPage.mouse.down();
    await narrowPage.mouse.up();
    assert.deepEqual(await narrowPage.evaluate((cell) => [live.board.revealed[cell], live.actions[0].cell,
      Math.floor(live.samples.x.at(-1)) + Math.floor(live.samples.y.at(-1)) * boardShape.width], answer),
    [true, answer, answer], 'the square under the cursor is opened and recorded');
    assert.deepEqual(narrowErrors, []);
    await narrowContext.close();

    // The board keeps its place through a run at every width: the head above
    // it reserves, when the run starts, every count, instruction and result
    // line the run can show, so neither a wrapped line nor a rewrapped head
    // row moves it.
    for (const width of [360, 420, 600, 700, 800, 900, 1000, 1400]) {
      // 600 px tall: at 360 and 420 px a round's result and Next sit below the
      // window.
      const steadyContext = await browser.newContext({ viewport: { width, height: 600 } });
      const steadyPage = await steadyContext.newPage();
      const steadyErrors = [];
      steadyPage.on('pageerror', (error) => steadyErrors.push(error.message));
      await gotoStored(steadyPage, ORIGIN + 'problems.html');
      await steadyPage.waitForSelector('#problems-start:not([hidden])');

      // A played round: resting on the start square, the start square
      // opening (at 420 px the running instruction once wrapped onto a
      // second line here and moved the board 18 px), the result and the next
      // round all leave the board where it was in the window.
      if (width <= 420) {
        const top = () => steadyPage.evaluate(() => document.getElementById('board').getBoundingClientRect().top);
        const restOnStart = async () => {
          const at = await steadyPage.evaluate(() => {
            const area = document.getElementById('problems-board-area');
            const square = squareElements[live.problem.start];
            area.scrollLeft = Math.max(0, square.offsetLeft - area.clientWidth / 2);
            const r = square.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
          });
          assert.ok(at.y < 600, 'the start square is in the window');
          await steadyPage.mouse.move(at.x + 3, at.y + 3);
          await steadyPage.mouse.move(at.x, at.y, { steps: 4 });
          await steadyPage.waitForFunction(() => live.phase === 'running', null, { timeout: 5000 });
        };
        const playRound = async (name) => {
          const waiting = await top();
          await restOnStart();
          assert.equal(await top(), waiting, name + ' at ' + width + ' px: the start square opening keeps the board in place');
          await steadyPage.evaluate(() => finishCurrent('timeout', performance.now()));
          await steadyPage.waitForFunction(() => live.phase === 'done' && !live.saving);
          return waiting;
        };
        const nextBelowWindow = async (name) => assert.ok(await steadyPage.evaluate(() =>
          document.getElementById('problems-next').getBoundingClientRect().top > window.innerHeight),
        name + ' at ' + width + ' px: Next is below the window');
        await steadyPage.click('#problems-start-set');
        await steadyPage.waitForSelector('#problems-play:not([hidden])');
        const setTop = await playRound('a problem');
        assert.equal(await top(), setTop, 'a problem at ' + width + ' px: its result keeps the board in place');
        await nextBelowWindow('a problem');
        await steadyPage.keyboard.press('Enter');
        await steadyPage.waitForFunction(() => run.index === 1 && live.phase === 'waiting');
        assert.equal(await top(), setTop, 'a problem at ' + width + ' px: the next problem keeps the board in place');

        // A skill drill note whose count is far past its reserved digits
        // lengthens the head once, after its round (at 360 px a 40-digit
        // count does); the rest of the run keeps that height.
        if (width === 360) {
          await reloadStored(steadyPage);
          await steadyPage.waitForSelector('#problems-start:not([hidden])');
          await steadyPage.evaluate(() => {
            const summarize = summarizeSkillDrillAttempt;
            summarizeSkillDrillAttempt = (...args) => ({ ...summarize(...args), passedRule: false,
              feedbackNote: skillDrillNote('flagsPlaced', '1'.repeat(40)) });
            beginSkillDrill('cluttered-counting');
          });
          const drillTop = await playRound('a skill drill round');
          const resultTop = await top();
          assert.ok(resultTop > drillTop, 'at ' + width + ' px the 40-digit count needs a taller head');
          await steadyPage.keyboard.press('Enter');
          await steadyPage.waitForFunction(() => run.index === 1 && live.phase === 'waiting');
          assert.equal(await top(), resultTop, 'a skill drill at ' + width + ' px: the next round keeps the taller head');
        }
        await reloadStored(steadyPage);
        await steadyPage.waitForSelector('#problems-start:not([hidden])');
      }

      const moved = await steadyPage.evaluate(() => {
        const top = () => document.getElementById('board').getBoundingClientRect().top + window.scrollY;
        const count = document.getElementById('problems-play-count');
        const failures = [];
        const sweep = (name, begin, counts, lines) => {
          begin();
          const at = top();
          for (const text of counts()) {
            count.textContent = text;
            if (top() !== at) failures.push(name + ' count ' + JSON.stringify(text));
          }
          for (const text of lines()) {
            setInstruction(text);
            if (top() !== at) failures.push(name + ': ' + JSON.stringify(text));
          }
        };
        const runCounts = () => {
          const prefix = count.textContent.replace(/\d+ of \d+$/, '');
          return run.problems.map((_, k) => prefix + (k + 1) + ' of ' + run.problems.length);
        };
        const outcomes = Object.values(OUTCOME_TEXT);
        sweep('problems', beginSet, runCounts,
          () => [PLAY_INSTRUCTIONS.waiting, PLAY_INSTRUCTIONS.runningProblem, ...outcomes]);
        sweep('last-flag drill', beginDrill, runCounts,
          () => [PLAY_INSTRUCTIONS.waiting, PLAY_INSTRUCTIONS.runningDrill, ...outcomes]);
        missed.positions = Array.from({ length: MISSED_PATTERN_SET_SIZE }, (_, i) => ({
          id: 'steady-' + i, width: bank.width, height: bank.height, mines: [], opened: [], flags: [], start: i,
        }));
        sweep('missed pattern', beginMissedDrill, runCounts,
          () => [PLAY_INSTRUCTIONS.waitingMissed, PLAY_INSTRUCTIONS.runningMissed, ...outcomes]);
        for (const spec of SKILL_DRILL_SPECS) {
          sweep(spec.id, () => beginSkillDrill(spec.id), runCounts,
            () => [PLAY_INSTRUCTIONS.waiting, spec.instruction, ...skillDrillResultLines(spec)]);
        }
        sweep('pointing test', beginPointing,
          () => ['Pointing test', ...pointing.route.map((_, k) => 'Pointing test: target ' + (k + 1) + ' of ' + pointing.route.length)],
          () => [PLAY_INSTRUCTIONS.pointingReady, PLAY_INSTRUCTIONS.pointingRunning, PLAY_INSTRUCTIONS.pointingDone]);
        return failures;
      });
      assert.deepEqual(moved, [], 'at ' + width + ' px no line the run can show moves the board');
      assert.deepEqual(steadyErrors, []);
      await steadyContext.close();
    }

    // Keys pressed while a finished attempt saves: the result shows once the
    // save commits, Enter meanwhile opens no next problem, and Esc ends the
    // set with the attempt in it, never a screen the save then replaces. The
    // page's completion handler for attempt and drill saves is held until
    // the check releases it.
    const raceContext = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
    const racePage = await raceContext.newPage();
    const raceErrors = [];
    racePage.on('pageerror', (error) => raceErrors.push(error.message));
    await racePage.addInitScript(() => {
      const transaction = IDBDatabase.prototype.transaction;
      window.heldSaves = [];
      window.holdSaves = false;
      IDBDatabase.prototype.transaction = function (stores, mode, ...rest) {
        const tx = transaction.call(this, stores, mode, ...rest);
        if (window.holdSaves && mode === 'readwrite' && [].concat(stores).some((store) => ['attempts', 'drillAttempts', 'pointingRuns'].includes(store))) {
          let handler = null;
          Object.defineProperty(tx, 'oncomplete', { get: () => handler, set: (fn) => { handler = fn; } });
          tx.addEventListener('complete', (event) => window.heldSaves.push(() => handler.call(tx, event)));
        }
        return tx;
      };
    });
    await gotoStored(racePage, ORIGIN + 'problems.html');
    await racePage.waitForSelector('#problems-start:not([hidden])');
    assert.deepEqual(await racePage.evaluate(() => [ATTEMPT_STORE, DRILL_STORE, POINTING_STORE]), ['attempts', 'drillAttempts', 'pointingRuns']);
    const raceCenter = (cell) => racePage.evaluate((i) => {
      const r = squareElements[i].getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, cell);
    const raceMove = async (cell) => {
      const p = await raceCenter(cell);
      await racePage.mouse.move(p.x, p.y, { steps: 4 });
    };
    const raceHeld = async () => {
      await racePage.waitForFunction(() => heldSaves.length === 1);
      // Enter and Esc reach the page while its save is still pending.
      await racePage.keyboard.press('Enter');
      await racePage.keyboard.press('Escape');
      assert.equal(await racePage.locator('#problems-summary').isHidden(), true, 'nothing replaces the board before the save commits');
      await racePage.evaluate(() => { holdSaves = false; heldSaves.shift()(); });
      await racePage.waitForSelector('#problems-summary:not([hidden])');
      assert.equal(await racePage.locator('#problems-result').isHidden(), true, 'the saved attempt draws no result over the summary');
      assert.equal(await racePage.locator('#problems-summary-table tbody tr').count(), 1, 'the summary holds the saved attempt');
    };
    await racePage.click('#problems-start-set');
    await racePage.waitForSelector('#problems-play:not([hidden])');
    await raceMove(await racePage.evaluate(() => live.problem.start));
    await racePage.waitForFunction(() => live.phase === 'running');
    await racePage.evaluate(() => { holdSaves = true; });
    const raceMine = await racePage.evaluate(() => live.board.mine.findIndex((m, i) => m && !live.board.revealed[i] && !live.board.flagged[i]));
    await raceMove(raceMine);
    await racePage.mouse.down();
    await racePage.mouse.up();
    await raceHeld();
    assert.equal(await racePage.evaluate(() => run.results.length), 1);
    await racePage.click('#problems-summary-done');
    await racePage.waitForSelector('#problems-start:not([hidden])');
    await racePage.click('#drill-start');
    await racePage.waitForSelector('#problems-play:not([hidden])');
    const raceDrill = await racePage.evaluate(() => ({ start: live.problem.start, mine: live.problem.mineCell }));
    await raceMove(raceDrill.start);
    await racePage.waitForFunction(() => live.phase === 'running');
    await racePage.evaluate(() => { holdSaves = true; });
    await raceMove(raceDrill.mine);
    await racePage.mouse.down();
    await racePage.mouse.up();
    await raceHeld();
    // An abandoned pointing test's save: Esc and Enter meanwhile go home only
    // once it commits, so no problem started in between has its board taken
    // by the save's return home.
    await racePage.click('#problems-summary-done');
    await racePage.waitForSelector('#problems-start:not([hidden])');
    await racePage.click('#pointing-start');
    await racePage.waitForSelector('#problems-play:not([hidden])');
    await raceMove(await racePage.evaluate(() => POINTING_START[1] * bank.width + POINTING_START[0]));
    await racePage.mouse.down();
    await racePage.mouse.up();
    await racePage.waitForFunction(() => pointing !== null && pointing.phase === 'showing');
    await racePage.evaluate(() => { holdSaves = true; });
    await racePage.keyboard.press('Escape');
    await racePage.waitForFunction(() => heldSaves.length === 1);
    await racePage.keyboard.press('Escape');
    await racePage.keyboard.press('Enter');
    assert.deepEqual(await racePage.evaluate(() => [document.getElementById('problems-start').hidden, pointing !== null]),
      [true, true], 'home waits for the pointing run to save');
    await racePage.evaluate(() => { holdSaves = false; heldSaves.shift()(); });
    await racePage.waitForSelector('#problems-start:not([hidden])');
    assert.equal(await racePage.evaluate(() => pointing), null);
    assert.deepEqual(raceErrors, []);
    await raceContext.close();

    assert.deepEqual(errors, []);
    assert.deepEqual(refused, [], 'no request left the test origin');
    console.log('problems page: ring, preview and cancel, timed opening, solve, mine, 1.5 click, interruption, Esc, '
      + 'saved attempts, profile, history, square size, last-flag drill with the 1.5 click, pointing test, backup, '
      + 'multi-tab import/skill-drills, game database open failure, failed square-size sync, '
      + 'blocked upgrade, forced close, versionchange recovery, startup and missed-pattern reads queued behind another tab\'s upgrade, '
      + 'keys pressed while an attempt or pointing run saves, a sideways-scrolled board on a narrow screen, '
      + 'and a board that keeps its place through every run at eight widths');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
