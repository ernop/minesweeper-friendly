'use strict';
// Archive folder in a real browser: a game pending its judgment left out,
// automatic writes once it is judged, file contents equal to the stored
// record and trace, write-once on reload, a file emptied by an interrupted
// write written again, a deleted month folder made again by the next sync,
// files another tab archived found rather than
// rewritten through a cached listing, the paused-permission chip and resume,
// a stalled database open waited out without the lock, a visible failure when
// the folder disappears or its stored entry fails to load, suspension during a self-check test and the write
// after it, the settings page status, a real upgrade from another tab
// during a sync, and the browser closing the database itself.
//
// A headless browser cannot show a folder picker, so the archive folder is a
// directory of the origin-private file system: the same handle interface the
// picker returns. Pages are served from the working tree by request routing
// under the exact test origin; every other request is aborted.
//
// Usage: node tests/archive-browser-check.js PLAYWRIGHT_CORE_DIR CHROMIUM
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { chromium } = require(process.argv[2]);

const { TEST_ORIGIN, serveCheckout, gotoStored, reloadStored, onTestOrigin } = require('./test-origin.js');

const ORIGIN = new URL(TEST_ORIGIN).origin;
const repo = path.join(__dirname, '..');
vm.runInThisContext(fs.readFileSync(path.join(repo, 'archive-format.js'), 'utf8'));

const refused = [];
const serveWorkingTree = (context) => serveCheckout(context, refused);

// Reads one archived item back through gunzip, inside the page.
function readArchived(page, folderName, parts) {
  return page.evaluate(async ({ folderName, parts }) => {
    let directory = await (await navigator.storage.getDirectory()).getDirectoryHandle(folderName);
    for (const name of parts.slice(0, -1)) directory = await directory.getDirectoryHandle(name);
    const file = await (await directory.getFileHandle(parts.at(-1))).getFile();
    return JSON.parse(await new Response(file.stream().pipeThrough(new DecompressionStream('gzip'))).text());
  }, { folderName, parts });
}

function useFolder(page, folderName) {
  return page.evaluate(async (name) => {
    const root = await navigator.storage.getDirectory();
    useArchiveFolder(await root.getDirectoryHandle(name, { create: true }));
  }, folderName);
}

function waitForStatus(page, status, detailIncludes = '') {
  return page.waitForFunction(({ status, detailIncludes }) => archiveState.status === status
    && archiveState.detail.includes(detailIncludes), { status, detailIncludes }, { timeout: 15000 });
}

async function waitForGame(page) {
  await page.waitForFunction(() => typeof preferenceUIReady !== 'undefined' && preferenceUIReady);
}

// A page with saved games opens on the last finished board; the face button
// starts a fresh one, as a player would.
async function playLosingGame(page) {
  await page.evaluate(() => { settings.guardianAngel = false; });
  if (await page.evaluate(() => gameState === 'won' || gameState === 'lost')) {
    await page.locator('#face-button').click();
  }
  await page.locator('#board .cell').first().click();
  const mine = await page.evaluate(() => cells.findIndex((cell) => cell.mine));
  await page.locator('#board .cell').nth(mine).click();
}

// A finished game joins the history once the reports worker has judged it.
async function loseGame(page, gamesAfter) {
  await playLosingGame(page);
  await page.waitForFunction((count) => Object.values(history).flat().length === count, gamesAfter);
}

// Every game record in the database, with its stored trace.
function storedGames(page) {
  return page.evaluate(async () => {
    const read = (store, method, query) => new Promise((resolve, reject) => {
      const request = db.transaction(store).objectStore(store)[method](query);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const [keys, records] = await new Promise((resolve, reject) => {
      const tx = db.transaction(RECORD_STORE);
      const store = tx.objectStore(RECORD_STORE);
      const k = store.getAllKeys();
      const r = store.getAll();
      tx.oncomplete = () => resolve([k.result, r.result]);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    return Promise.all(records.map(async (record, i) => {
      const trace = await read(TRACE_STORE, 'get', record.endedAt);
      return { mode: keys[i][0], record, sampleT: Array.from(trace.sampleT), sampleX: Array.from(trace.sampleX),
        events: trace.events, tracePending: trace.evaluationPending === true };
    }));
  });
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.argv[3], headless: true,
    args: ['--no-sandbox'] });
  try {
    const context = await browser.newContext();
    await serveWorkingTree(context);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    // The analysis workers are held at first: a finished game is saved at
    // once, pending the reports worker's judgment, and a sync meanwhile
    // leaves it out.
    let releaseWorkers;
    const workersHeld = new Promise((resolve) => { releaseWorkers = resolve; });
    await page.route(onTestOrigin('analysis-worker.js?*'), async (route) => { await workersHeld; await route.fallback(); });

    await gotoStored(page, ORIGIN + '/');
    await waitForGame(page);
    await page.waitForFunction(() => archiveState.status === 'not-chosen');
    assert.equal(await page.locator('#archive-chip').isHidden(), true, 'no chip without a folder');
    await useFolder(page, 'archive');
    await waitForStatus(page, 'up-to-date', '0 game records');

    await playLosingGame(page);
    let pending = [];
    for (let tries = 0; pending.length === 0 && tries < 100; tries++) {
      pending = await storedGames(page);
      if (pending.length === 0) await page.waitForTimeout(50);
    }
    assert.deepEqual(pending.map((game) => [game.record.evaluationPending, game.tracePending]), [[true, true]]);
    await page.evaluate(() => runArchiveSync());
    await waitForStatus(page, 'up-to-date', '0 game records, 0 traces, 0 self-checks (0 newly archived)');

    // A pending game holds back only its own record and its trace: a judged
    // record of another mode that ended in the same millisecond is archived.
    // The stand-in record is then removed from the database and the folder.
    const sameMoment = { mode: pending[0].mode + '-other', record: { ...pending[0].record } };
    delete sameMoment.record.evaluationPending;
    const putRecord = (change) => page.evaluate(({ mode, record, remove }) => new Promise((resolve, reject) => {
      const tx = db.transaction(RECORD_STORE, 'readwrite');
      if (remove) tx.objectStore(RECORD_STORE).delete([mode, record.endedAt]);
      else tx.objectStore(RECORD_STORE).put(record, [mode, record.endedAt]);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    }), change);
    await putRecord({ ...sameMoment, remove: false });
    await page.evaluate(() => runArchiveSync());
    await waitForStatus(page, 'up-to-date', '1 game record, 0 traces, 0 self-checks (1 newly archived)');
    assert.deepEqual((await readArchived(page, 'archive', archiveRecordPath(sameMoment.mode, sameMoment.record))).record,
      JSON.parse(JSON.stringify(sameMoment.record)));
    await putRecord({ ...sameMoment, remove: true });
    await page.evaluate(async (parts) => {
      let directory = await (await navigator.storage.getDirectory()).getDirectoryHandle('archive');
      for (const name of parts.slice(0, -1)) directory = await directory.getDirectoryHandle(name);
      await directory.removeEntry(parts.at(-1));
    }, archiveRecordPath(sameMoment.mode, sameMoment.record));

    // Judged, the game is archived automatically, exactly as stored.
    releaseWorkers();
    await page.waitForFunction(() => Object.values(history).flat().length === 1);
    await waitForStatus(page, 'up-to-date', '1 game record, 1 trace, 0 self-checks (2 newly archived)');
    assert.equal(await page.evaluate(async () => (await indexedDB.databases()).some((known) => known.name === 'minesweeper-problems')),
      false, 'a sync never creates the problems page\u2019s database');
    const [stored] = await storedGames(page);
    assert.equal(stored.record.evaluationPending, undefined);
    assert.equal(stored.tracePending, false);
    assert.equal(await page.evaluate(() => hasBoardMeasurements(Object.values(history).flat()[0])), true,
      'the record is archived with its board measurements');
    const archivedRecord = await readArchived(page, 'archive', archiveRecordPath(stored.mode, stored.record));
    assert.equal(archivedRecord.format, 'minesweeper-friendly-game-record');
    assert.equal(archivedRecord.mode, stored.mode);
    assert.deepEqual(archivedRecord.record, JSON.parse(JSON.stringify(stored.record)));
    const archivedTrace = await readArchived(page, 'archive', archiveTracePath(stored.record.endedAt));
    assert.equal(archivedTrace.format, 'minesweeper-friendly-trace');
    assert.deepEqual(archivedTrace.trace.sampleT, stored.sampleT);
    assert.deepEqual(archivedTrace.trace.sampleX, stored.sampleX);
    assert.deepEqual(archivedTrace.trace.events, JSON.parse(JSON.stringify(stored.events)));
    const readme = await page.evaluate(async () => {
      const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('archive');
      return (await (await folder.getFileHandle('README.txt')).getFile()).text();
    });
    assert.equal(readme, ARCHIVE_README_TEXT);

    // The stored folder is used again after a reload; nothing is rewritten.
    await reloadStored(page);
    await waitForGame(page);
    await waitForStatus(page, 'up-to-date', '(0 newly archived)');

    // A write cut off after creating its file (a closed tab) leaves it empty;
    // the next page's first sync reads every file's size and writes it again.
    await page.evaluate(async (parts) => {
      let directory = await (await navigator.storage.getDirectory()).getDirectoryHandle('archive');
      for (const name of parts.slice(0, -1)) directory = await directory.getDirectoryHandle(name);
      await (await (await directory.getFileHandle(parts.at(-1))).createWritable()).close();
    }, archiveTracePath(stored.record.endedAt));
    await reloadStored(page);
    await waitForGame(page);
    await waitForStatus(page, 'up-to-date', '1 game record, 1 trace, 0 self-checks (1 newly archived)');
    assert.deepEqual((await readArchived(page, 'archive', archiveTracePath(stored.record.endedAt))).trace.events,
      JSON.parse(JSON.stringify(stored.events)), 'the emptied trace is written again in full');

    // Files another tab archived are found, not rewritten, by this tab's
    // worker, whose directory listings predate them.
    const otherTab = await context.newPage();
    await gotoStored(otherTab, ORIGIN + '/');
    await waitForGame(otherTab);
    await waitForStatus(otherTab, 'up-to-date', '(0 newly archived)');
    await loseGame(otherTab, 2);
    await waitForStatus(otherTab, 'up-to-date', '2 game records, 2 traces, 0 self-checks (2 newly archived)');
    await otherTab.close();
    await page.evaluate(() => runArchiveSync());
    await waitForStatus(page, 'up-to-date', '2 game records, 2 traces, 0 self-checks (0 newly archived)');

    // A file deleted from the folder after this worker listed it is missed by
    // no later sync: each sync lists the folder's names again.
    await page.evaluate(async (parts) => {
      let directory = await (await navigator.storage.getDirectory()).getDirectoryHandle('archive');
      for (const name of parts.slice(0, -1)) directory = await directory.getDirectoryHandle(name);
      await directory.removeEntry(parts.at(-1));
    }, archiveTracePath(stored.record.endedAt));
    await page.evaluate(() => runArchiveSync());
    await waitForStatus(page, 'up-to-date', '2 game records, 2 traces, 0 self-checks (1 newly archived)');
    assert.deepEqual((await readArchived(page, 'archive', archiveTracePath(stored.record.endedAt))).trace.events,
      JSON.parse(JSON.stringify(stored.events)), 'the deleted trace is written again in full');

    // A month's folder deleted outside the browser after this worker listed
    // it is made again, with its files, by the next sync instead of failing.
    const monthFiles = await page.evaluate(async (parts) => {
      let directory = await (await navigator.storage.getDirectory()).getDirectoryHandle('archive');
      for (const name of parts.slice(0, -2)) directory = await directory.getDirectoryHandle(name);
      const names = [];
      for await (const name of (await directory.getDirectoryHandle(parts.at(-2))).keys()) names.push(name);
      await directory.removeEntry(parts.at(-2), { recursive: true });
      return names.length;
    }, archiveTracePath(stored.record.endedAt));
    assert.equal(monthFiles, 2, 'both traces were in that month\'s folder');
    await page.evaluate(() => runArchiveSync());
    await waitForStatus(page, 'up-to-date', '2 game records, 2 traces, 0 self-checks (2 newly archived)');
    assert.deepEqual((await readArchived(page, 'archive', archiveTracePath(stored.record.endedAt))).trace.events,
      JSON.parse(JSON.stringify(stored.events)), 'the trace in the deleted folder is written again in full');
    // Deleted again and made again outside this worker with one of its files
    // left empty (another tab's write cut off): a name gone from the folder
    // means it changed outside the archive, so every size there is read again.
    await page.evaluate(async (parts) => {
      let directory = await (await navigator.storage.getDirectory()).getDirectoryHandle('archive');
      for (const name of parts.slice(0, -2)) directory = await directory.getDirectoryHandle(name);
      await directory.removeEntry(parts.at(-2), { recursive: true });
      const month = await directory.getDirectoryHandle(parts.at(-2), { create: true });
      await (await (await month.getFileHandle(parts.at(-1), { create: true })).createWritable()).close();
    }, archiveTracePath(stored.record.endedAt));
    await page.evaluate(() => runArchiveSync());
    await waitForStatus(page, 'up-to-date', '2 game records, 2 traces, 0 self-checks (2 newly archived)');
    assert.deepEqual((await readArchived(page, 'archive', archiveTracePath(stored.record.endedAt))).trace.events,
      JSON.parse(JSON.stringify(stored.events)), 'the trace left empty in the remade folder is written again in full');

    // Without permission the archive pauses visibly and resumes from the chip.
    const pausedPage = await context.newPage();
    await pausedPage.addInitScript(() => {
      FileSystemHandle.prototype.queryPermission = async () => 'prompt';
      FileSystemHandle.prototype.requestPermission = async () => 'granted';
    });
    await gotoStored(pausedPage, ORIGIN + '/');
    await pausedPage.waitForFunction(() => typeof archiveState !== 'undefined'
      && archiveState.status === 'needs-permission');
    const chip = pausedPage.locator('#archive-chip');
    assert.equal(await chip.innerText(), 'archive paused');
    await chip.click();
    await waitForStatus(pausedPage, 'up-to-date', '(0 newly archived)');
    assert.equal(await chip.isHidden(), true);
    await pausedPage.close();

    // A database open queued behind a blocked upgrade keeps the sync waiting
    // without holding the archive lock, says so after the notice time, and
    // goes on by itself once the open settles: here the problems page's
    // database, whose upgrade by one tab waits on a connection another tab
    // never closes.
    const holder = await context.newPage();
    await gotoStored(holder, ORIGIN + '/README.md');
    await holder.evaluate(() => new Promise((resolve) => {
      const request = indexedDB.open('minesweeper-problems', 1);
      request.onsuccess = () => {
        window.heldConnection = request.result;
        resolve();
      };
    }));
    const upgrader = await context.newPage();
    await gotoStored(upgrader, ORIGIN + '/README.md');
    await upgrader.evaluate(() => new Promise((resolve) => {
      const request = indexedDB.open('minesweeper-problems', 2);
      request.onblocked = () => resolve();
      request.onsuccess = () => request.result.close();
    }));
    const noticeMs = await page.evaluate(() => ARCHIVE_OPEN_NOTICE_MS);
    const waitStarted = Date.now();
    await page.evaluate(() => runArchiveSync());
    await page.waitForFunction(() => archiveState.detail !== '', null, { timeout: noticeMs + 5000 });
    assert.ok(Date.now() - waitStarted >= noticeMs, 'the notice comes after the notice time');
    const waitingText = 'Writing to "archive": waiting for the problems page\u2019s '
      + 'saved attempts to open, over ' + noticeMs / 1000 + ' s so far; another tab of this site may be holding them, '
      + 'and closing the other tabs of this site lets the archive go on.';
    assert.equal(await page.evaluate(() => archiveStatusText()), waitingText);
    // The game page shows the wait: its instructions on the archive line,
    // which an export's message beside it leaves alone, and a chip that
    // brings that line into view without starting another sync.
    const archiveLine = page.locator('#archive-status');
    assert.equal(await archiveLine.innerText(), waitingText);
    await page.locator('#export-btn').click();
    await page.waitForFunction(() => document.getElementById('backup-status').textContent !== '');
    assert.equal(await archiveLine.innerText(), waitingText, 'an export leaves the instructions in view');
    const waitingChip = page.locator('#archive-chip');
    assert.equal(await waitingChip.innerText(), 'archive waiting');
    await page.evaluate(() => window.scrollTo(0, 0));
    await waitingChip.click();
    assert.equal(await page.evaluate(() => {
      const box = document.getElementById('archive-status').getBoundingClientRect();
      return window.scrollY > 0 && box.top >= 0 && box.bottom <= window.innerHeight;
    }), true, 'the chip brings the instructions into view');
    assert.deepEqual(await page.evaluate(() => [archiveState.running, archiveState.syncAgain]), [true, false]);
    assert.deepEqual((await page.evaluate(() => navigator.locks.query())).held, [], 'a waiting sync holds no lock');
    // Once the data opens the instructions go, while the sync goes on (held
    // here at the archive lock it takes to write).
    await page.evaluate(() => {
      window.archiveLockHeld = false;
      navigator.locks.request('minesweeper-friendly-archive-sync', () => new Promise((resolve) => {
        window.releaseArchiveLock = resolve;
        window.archiveLockHeld = true;
      }));
    });
    await page.waitForFunction(() => window.archiveLockHeld === true);
    await holder.evaluate(() => window.heldConnection.close());
    await page.waitForFunction(async () => archiveState.waitingForOpen === false && archiveState.running === true
      && (await navigator.locks.query()).pending.some((lock) => lock.name === 'minesweeper-friendly-archive-sync'));
    assert.equal(await archiveLine.isHidden(), true, 'the instructions go once the data opens');
    assert.equal(await waitingChip.isHidden(), true);
    await page.evaluate(() => window.releaseArchiveLock());
    await waitForStatus(page, 'up-to-date', '(0 newly archived)');
    assert.equal(await archiveLine.isHidden(), true);
    await holder.close();
    await upgrader.close();
    await page.evaluate(() => new Promise((resolve, reject) => {
      const request = indexedDB.deleteDatabase('minesweeper-problems');
      request.onsuccess = resolve;
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('a problems connection is still open'));
    }));

    // A folder that disappeared is a visible failure, never a quiet stop.
    await page.evaluate(async () => {
      await (await navigator.storage.getDirectory()).removeEntry('archive', { recursive: true });
      runArchiveSync();
    });
    await page.waitForFunction(() => archiveState.status === 'error');
    assert.equal(await page.locator('#archive-chip').innerText(), 'archive failed');
    assert.match(await page.locator('#archive-status').innerText(), /^Archive failed: /);

    // Self-check page: a new folder catches up on existing data; the timed
    // test suspends archive work, and the saved check is archived after it.
    await gotoStored(page, ORIGIN + '/self-check.html');
    await page.locator('#self-check-start').waitFor();
    await page.waitForFunction(() => archiveState.status === 'error');
    assert.match(await page.locator('#self-check-archive-status').innerText(), /^Archive: Archive failed: /);
    assert.equal(await page.locator('#self-check-archive-now').isVisible(), true);
    await useFolder(page, 'archive-2');
    // Four data files; the README is documentation and not counted.
    await waitForStatus(page, 'up-to-date', '2 game records, 2 traces, 0 self-checks (4 newly archived)');
    await page.locator('#self-check-start-routine').click();
    await page.locator('.sleepiness-choice[data-rating="5"]').click();
    await page.locator('#self-check-checkin-continue').click();
    await page.locator('#vigilance-begin').click();
    assert.equal(await page.evaluate(() => archiveState.suspended), true, 'no archive work during the test');
    await page.waitForFunction(() => vigilanceRun !== null && vigilanceRun.trial !== null, null, { timeout: 10000 });
    await page.waitForTimeout(200);
    const box = await page.locator('#vigilance-box').boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.keyboard.press('Escape');
    await waitForStatus(page, 'up-to-date', '1 self-check (1 newly archived)');
    assert.equal(await page.evaluate(() => archiveState.suspended), false);
    const check = await page.evaluate(() => selfChecks[0]);
    const archivedCheck = await readArchived(page, 'archive-2', archiveSelfCheckPath(check.startedAt));
    assert.equal(archivedCheck.format, 'minesweeper-friendly-self-check');
    assert.deepEqual(archivedCheck.selfCheck, check);
    assert.match(await page.locator('#self-check-archive-status').innerText(), /^Archive: Up to date in /);

    // Settings page shows the same archive and can run it on demand.
    await gotoStored(page, ORIGIN + '/settings.html');
    await waitForStatus(page, 'up-to-date', '(0 newly archived)');
    assert.match(await page.locator('#archive-status-text').innerText(),
      /^Up to date in "archive-2": 2 game records, 2 traces, 1 self-check \(0 newly archived\)\.$/);
    assert.equal(await page.locator('#archive-choose').innerText(), 'Change folder');
    // The browser's answer to the persistent-storage request, either way.
    await page.waitForFunction(() => document.getElementById('storage-persistence-text').textContent !== '');
    assert.match(await page.locator('#storage-persistence-text').innerText(),
      /^The browser (keeps this site\u2019s saved data until you delete it|may delete this site\u2019s saved data when disk space runs low; the archive folder keeps a copy)\.$/);
    // A file emptied outside the browser after this page's listing keeps its
    // name; Archive now reads every file's size again and writes it again.
    await page.evaluate(async (parts) => {
      let directory = await (await navigator.storage.getDirectory()).getDirectoryHandle('archive-2');
      for (const name of parts.slice(0, -1)) directory = await directory.getDirectoryHandle(name);
      await (await (await directory.getFileHandle(parts.at(-1))).createWritable()).close();
    }, archiveSelfCheckPath(check.startedAt));
    await page.locator('#archive-now').click();
    await waitForStatus(page, 'up-to-date', '2 game records, 2 traces, 1 self-check (1 newly archived)');
    assert.deepEqual((await readArchived(page, 'archive-2', archiveSelfCheckPath(check.startedAt))).selfCheck, check,
      'the emptied self-check is written again');
    await page.evaluate(() => runArchiveSync());
    await waitForStatus(page, 'up-to-date', '(0 newly archived)');

    // The problems page keeps its own database; the next sync archives its
    // attempts and runs, and rewrites a README written for an older layout.
    await gotoStored(page, ORIGIN + '/problems.html');
    await page.waitForFunction(() => problemDb !== null);
    const problemItems = await page.evaluate(() => new Promise((resolve, reject) => {
      const items = {
        problemAttempts: { startedAt: 1790000000001, protocol: 'problems-v2' },
        pointingRuns: { startedAt: 1790000000002, protocol: 'pointing-v1' },
        drillAttempts: { startedAt: 1790000000003, protocol: 'last-flag-v1' },
      };
      const tx = problemDb.transaction([ATTEMPT_STORE, POINTING_STORE, DRILL_STORE], 'readwrite');
      tx.objectStore(ATTEMPT_STORE).put(items.problemAttempts);
      tx.objectStore(POINTING_STORE).put(items.pointingRuns);
      tx.objectStore(DRILL_STORE).put(items.drillAttempts);
      tx.oncomplete = () => resolve(items);
      tx.onerror = () => reject(tx.error);
    }));
    const readmeText = () => page.evaluate(async () => {
      const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('archive-2');
      return (await (await folder.getFileHandle('README.txt')).getFile()).text();
    });
    await page.evaluate(async () => {
      const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('archive-2');
      const writable = await (await folder.getFileHandle('README.txt')).createWritable();
      await writable.write('an older layout');
      await writable.close();
    });
    await gotoStored(page, ORIGIN + '/settings.html');
    await waitForStatus(page, 'up-to-date',
      '1 self-check, 1 problem attempt, 1 pointing run, 1 drill attempt (3 newly archived)');
    for (const [kind, item] of Object.entries(problemItems)) {
      const archived = await readArchived(page, 'archive-2', archiveProblemItemPath(kind, item.startedAt));
      assert.deepEqual(archived, JSON.parse(JSON.stringify(archiveProblemItemDocument(kind, item))));
    }
    assert.equal(await readmeText(), ARCHIVE_README_TEXT, 'an outdated README is rewritten');

    // Switching folders while a sync is in flight stops the old worker before
    // it writes to the abandoned folder and syncs the newly chosen folder.
    await page.evaluate(() => {
      window.releaseArchiveLock = null;
      window.archiveLockHeld = false;
      navigator.locks.request('minesweeper-friendly-archive-sync', () => new Promise((resolve) => {
        window.releaseArchiveLock = resolve;
        window.archiveLockHeld = true;
      }));
    });
    await page.waitForFunction(() => window.archiveLockHeld === true);
    await useFolder(page, 'archive-held');
    await page.waitForFunction(async () => archiveState.folder !== null
      && archiveState.folder.handle.name === 'archive-held'
      && archiveState.running === true
      && (await navigator.locks.query()).pending.some((lock) => lock.name === 'minesweeper-friendly-archive-sync'));
    await useFolder(page, 'archive-switched');
    await page.waitForFunction(async () => archiveState.folder !== null
      && archiveState.folder.handle.name === 'archive-switched'
      && archiveState.running === true
      && (await navigator.locks.query()).pending.some((lock) => lock.name === 'minesweeper-friendly-archive-sync'));
    await page.evaluate(() => window.releaseArchiveLock());
    await waitForStatus(page, 'up-to-date',
      '1 self-check, 1 problem attempt, 1 pointing run, 1 drill attempt (8 newly archived)');
    const abandonedNames = await page.evaluate(async () => {
      const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('archive-held');
      const names = [];
      for await (const name of folder.keys()) names.push(name);
      return names;
    });
    assert.deepEqual(abandonedNames, [], 'the abandoned folder received no files after switching');
    assert.equal(await page.evaluate(() => archiveState.folder.handle.name), 'archive-switched');

    // Stale queryPermission from loadArchive cannot overwrite a folder chosen
    // while that permission check was pending.
    const staleQueryPage = await context.newPage();
    staleQueryPage.on('pageerror', (error) => errors.push(error.message));
    await staleQueryPage.addInitScript(() => {
      const origQuery = FileSystemHandle.prototype.queryPermission;
      let heldOnce = false;
      FileSystemHandle.prototype.queryPermission = function (opts) {
        if (!heldOnce) {
          heldOnce = true;
          window.queryPermCalled = true;
          return new Promise((resolve) => { window.resolveQueryPerm = resolve; });
        }
        return origQuery.call(this, opts);
      };
    });
    await gotoStored(staleQueryPage, ORIGIN + '/settings.html');
    await staleQueryPage.waitForFunction(() => window.queryPermCalled === true);
    await useFolder(staleQueryPage, 'archive-stale-query');
    await waitForStatus(staleQueryPage, 'up-to-date', '(8 newly archived)');
    await staleQueryPage.evaluate(async () => {
      window.resolveQueryPerm('prompt');
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assert.equal(await staleQueryPage.evaluate(() => archiveState.status), 'up-to-date');
    assert.equal(await staleQueryPage.evaluate(() => archiveState.folder.handle.name), 'archive-stale-query');
    await staleQueryPage.close();

    // Stale requestPermission from resumeArchive cannot overwrite a folder
    // chosen while that prompt was pending.
    const staleResumePage = await context.newPage();
    staleResumePage.on('pageerror', (error) => errors.push(error.message));
    await staleResumePage.addInitScript(() => {
      FileSystemHandle.prototype.queryPermission = async () => 'prompt';
      FileSystemHandle.prototype.requestPermission = function () {
        window.requestPermCalled = true;
        return new Promise((resolve) => { window.resolveRequestPerm = resolve; });
      };
    });
    await gotoStored(staleResumePage, ORIGIN + '/settings.html');
    await staleResumePage.waitForFunction(() => typeof archiveState !== 'undefined'
      && archiveState.status === 'needs-permission');
    await staleResumePage.locator('#archive-now').click();
    await staleResumePage.waitForFunction(() => window.requestPermCalled === true);
    await useFolder(staleResumePage, 'archive-stale-resume');
    await waitForStatus(staleResumePage, 'up-to-date', '(8 newly archived)');
    await staleResumePage.evaluate(async () => {
      window.resolveRequestPerm('denied');
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assert.equal(await staleResumePage.evaluate(() => archiveState.status), 'up-to-date');
    assert.equal(await staleResumePage.evaluate(() => archiveState.folder.handle.name), 'archive-stale-resume');
    await staleResumePage.close();

    // A folder choice whose userdata save aborts leaves the previous folder in
    // place and never writes to the unstored folder.
    const abortPage = await context.newPage();
    const abortErrors = [];
    abortPage.on('pageerror', (error) => abortErrors.push(error.message));
    await gotoStored(abortPage, ORIGIN + '/settings.html');
    await waitForStatus(abortPage, 'up-to-date', '(0 newly archived)');
    await abortPage.evaluate(() => {
      const origTx = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function (stores, mode) {
        const tx = origTx.call(this, stores, mode);
        if (mode === 'readwrite') {
          IDBDatabase.prototype.transaction = origTx;
          tx.commit = () => tx.abort();
        }
        return tx;
      };
    });
    await useFolder(abortPage, 'archive-unsaved');
    await abortPage.locator('#settings-status', { hasText: 'archive save failed:' }).waitFor();
    assert.equal(await abortPage.evaluate(() => archiveState.folder.handle.name), 'archive-stale-resume');
    assert.equal(await abortPage.evaluate(() => archiveState.status), 'up-to-date');
    assert.equal(abortErrors.length, 1);
    const unsavedNames = await abortPage.evaluate(async () => {
      const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('archive-unsaved');
      const names = [];
      for await (const name of folder.keys()) names.push(name);
      return names;
    });
    assert.deepEqual(unsavedNames, [], 'an unstored folder is never synced');
    await abortPage.close();

    // A folder read that aborts shows the archive failed, with the page's
    // retry, on Settings and the game page; the retry reads the folder again
    // and syncs.
    const abortFolderRead = () => {
      const get = IDBObjectStore.prototype.get;
      IDBObjectStore.prototype.get = function (key) {
        const request = get.call(this, key);
        if (key === 'archive') {
          IDBObjectStore.prototype.get = get;
          request.addEventListener('success', () => request.transaction.abort());
        }
        return request;
      };
    };
    const folderFailure = 'archive folder failed to load: transaction aborted';
    const readSettings = await context.newPage();
    const readErrors = [];
    readSettings.on('pageerror', (error) => readErrors.push(error.message));
    await readSettings.addInitScript(abortFolderRead);
    await gotoStored(readSettings, ORIGIN + '/settings.html');
    await readSettings.locator('#archive-status-text', { hasText: 'Archive failed: ' + folderFailure }).waitFor();
    assert.equal(await readSettings.locator('#settings-status button', { hasText: 'Reload the page' }).count(), 1);
    await readSettings.locator('#archive-now').click();
    await waitForStatus(readSettings, 'up-to-date', '(0 newly archived)');
    assert.equal(await readSettings.evaluate(() => archiveState.folder.handle.name), 'archive-stale-resume');
    await readSettings.close();
    const readGame = await context.newPage();
    readGame.on('pageerror', (error) => readErrors.push(error.message));
    await readGame.addInitScript(abortFolderRead);
    await gotoStored(readGame, ORIGIN + '/');
    await waitForGame(readGame);
    await readGame.locator('#archive-chip', { hasText: 'archive failed' }).waitFor();
    assert.equal(await readGame.locator('#archive-status').innerText(), 'Archive failed: ' + folderFailure);
    await readGame.locator('#archive-chip').click();
    await waitForStatus(readGame, 'up-to-date', '(0 newly archived)');
    assert.equal(await readGame.locator('#archive-chip').isHidden(), true);
    await readGame.close();
    assert.deepEqual(readErrors, [folderFailure, folderFailure]);

    // A queued sync during a failing sync is cleared instead of immediately
    // rerunning over the error, automatic saves while failed stay on the error,
    // explicit retry runs again, and recovery clears the game page's backup
    // status line without disturbing unrelated messages.
    const errorQueuePage = await context.newPage();
    errorQueuePage.on('pageerror', (error) => errors.push(error.message));
    await gotoStored(errorQueuePage, ORIGIN + '/');
    await waitForGame(errorQueuePage);
    await waitForStatus(errorQueuePage, 'up-to-date', '(0 newly archived)');
    await useFolder(errorQueuePage, 'archive-fail-queue');
    await waitForStatus(errorQueuePage, 'up-to-date', '(8 newly archived)');
    await errorQueuePage.evaluate(() => {
      window.releaseArchiveLock = null;
      window.archiveLockHeld = false;
      navigator.locks.request('minesweeper-friendly-archive-sync', () => new Promise((resolve) => {
        window.releaseArchiveLock = resolve;
        window.archiveLockHeld = true;
      }));
    });
    await errorQueuePage.waitForFunction(() => window.archiveLockHeld === true);
    await errorQueuePage.evaluate(() => runArchiveSync());
    await errorQueuePage.waitForFunction(async () => archiveState.running === true
      && (await navigator.locks.query()).pending.some((lock) => lock.name === 'minesweeper-friendly-archive-sync'));
    await errorQueuePage.evaluate(async () => {
      window.syncPostsAfterQueue = 0;
      const worker = archiveState.worker;
      const origPost = worker.postMessage.bind(worker);
      worker.postMessage = (message, ...rest) => {
        if (message && message.type === 'sync') window.syncPostsAfterQueue++;
        return origPost(message, ...rest);
      };
      await (await navigator.storage.getDirectory()).removeEntry('archive-fail-queue', { recursive: true });
      requestArchiveSync();
    });
    assert.equal(await errorQueuePage.evaluate(() => archiveState.syncAgain), true,
      'a save during a running sync queues one follow-up');
    await errorQueuePage.evaluate(() => window.releaseArchiveLock());
    await errorQueuePage.waitForFunction(() => archiveState.status === 'error' && archiveState.running === false);
    await errorQueuePage.waitForTimeout(150);
    assert.equal(await errorQueuePage.evaluate(() => archiveState.status), 'error');
    assert.equal(await errorQueuePage.evaluate(() => archiveState.syncAgain), false,
      'a failing sync clears any queued follow-up');
    assert.equal(await errorQueuePage.evaluate(() => window.syncPostsAfterQueue), 0,
      'a failing sync does not immediately rerun the queued follow-up');
    assert.equal(await errorQueuePage.locator('#archive-chip').isVisible(), true);
    assert.equal(await errorQueuePage.locator('#archive-chip').innerText(), 'archive failed');
    assert.match(await errorQueuePage.locator('#archive-status').innerText(), /^Archive failed: /);

    // An automatic save trigger while failed does not hide the error either.
    await errorQueuePage.evaluate(() => requestArchiveSync());
    await errorQueuePage.waitForTimeout(100);
    assert.equal(await errorQueuePage.evaluate(() => archiveState.status), 'error');
    assert.equal(await errorQueuePage.evaluate(() => archiveState.running), false);
    assert.equal(await errorQueuePage.evaluate(() => archiveState.syncAgain), false);
    assert.equal(await errorQueuePage.evaluate(() => window.syncPostsAfterQueue), 0,
      'automatic save triggers wait for explicit recovery after a failure');

    // Explicit click on the failed chip retries; the failure stays on the
    // archive line through the retry, a wait for another tab's data
    // included, until a sync succeeds. Here the retry waits on the problems
    // page's database, as above, then is held at the archive lock.
    const failedLine = errorQueuePage.locator('#archive-status');
    const failureText = await failedLine.innerText();
    const retryHolder = await context.newPage();
    await gotoStored(retryHolder, ORIGIN + '/README.md');
    // The upgrade aborts once it runs, so the database keeps its version.
    const problemsExisted = await retryHolder.evaluate(async () =>
      (await indexedDB.databases()).some((database) => database.name === 'minesweeper-problems'));
    await retryHolder.evaluate(() => new Promise((resolve, reject) => {
      const request = indexedDB.open('minesweeper-problems');
      request.onsuccess = () => {
        window.heldConnection = request.result;
        const upgrade = indexedDB.open('minesweeper-problems', request.result.version + 1);
        upgrade.onupgradeneeded = (event) => event.target.transaction.abort();
        upgrade.onblocked = () => resolve();
        upgrade.onerror = (event) => event.preventDefault();
      };
      request.onerror = () => reject(request.error);
    }));
    await errorQueuePage.locator('#archive-chip').click();
    await errorQueuePage.waitForFunction(() => archiveState.waitingForOpen, null, { timeout: 15000 });
    assert.equal(await failedLine.innerText(), failureText + ' ' + await errorQueuePage.evaluate(() => archiveStatusText()),
      'a retry that waits shows the wait beside the failure');
    await errorQueuePage.evaluate(() => {
      window.archiveLockHeld = false;
      navigator.locks.request('minesweeper-friendly-archive-sync', () => new Promise((resolve) => {
        window.releaseArchiveLock = resolve;
        window.archiveLockHeld = true;
      }));
    });
    await errorQueuePage.waitForFunction(() => window.archiveLockHeld === true);
    await retryHolder.evaluate(() => window.heldConnection.close());
    await errorQueuePage.waitForFunction(() => archiveState.waitingForOpen === false && archiveState.status === 'syncing');
    assert.equal(await failedLine.innerText(), failureText, 'the failure stays while the retry goes on');
    // The retry's own failure, a different one (its worker stops), replaces
    // the old one.
    await errorQueuePage.evaluate(() => archiveState.worker.onerror({ preventDefault() {}, message: 'the retry stopped' }));
    assert.deepEqual(await errorQueuePage.evaluate(() => [archiveState.status, archiveState.running, window.syncPostsAfterQueue]),
      ['error', false, 1]);
    assert.equal(await failedLine.innerText(), 'Archive failed: archive worker: the retry stopped');
    assert.equal(await failedLine.isVisible(), true);
    await errorQueuePage.evaluate(() => window.releaseArchiveLock());
    await retryHolder.close();
    if (!problemsExisted) {
      await errorQueuePage.evaluate(() => new Promise((resolve, reject) => {
        const request = indexedDB.deleteDatabase('minesweeper-problems');
        request.onsuccess = resolve;
        request.onerror = () => reject(request.error);
        request.onblocked = () => reject(new Error('a problems connection is still open'));
      }));
    }
    // Choosing a healthy folder recovers and clears the archive line; a
    // message an export put beside it stays.
    await errorQueuePage.locator('#export-btn').click();
    await errorQueuePage.waitForFunction(() => document.getElementById('backup-status').textContent !== '');
    const exportStatusText = await errorQueuePage.locator('#backup-status').innerText();
    assert.equal(await failedLine.innerText(), 'Archive failed: archive worker: the retry stopped',
      'an export leaves the failure in view');
    await useFolder(errorQueuePage, 'archive-recovered');
    await waitForStatus(errorQueuePage, 'up-to-date', '(8 newly archived)');
    assert.equal(await errorQueuePage.locator('#archive-chip').isHidden(), true);
    assert.equal(await failedLine.isHidden(), true, 'recovery clears the archive failure');
    assert.equal(await errorQueuePage.locator('#backup-status').innerText(), exportStatusText,
      'recovery leaves unrelated backup status messages');
    await errorQueuePage.close();

    // A sync that loses write permission while a follow-up is queued pauses
    // the archive and drops the follow-up; saves then wait for the player,
    // and allowing writing recovers. A test folder never loses permission,
    // so a stand-in takes the worker's place and its reply is delivered
    // until the player allows writing.
    const permissionPage = await context.newPage();
    await gotoStored(permissionPage, ORIGIN + '/');
    await waitForGame(permissionPage);
    await waitForStatus(permissionPage, 'up-to-date', '(0 newly archived)');
    await permissionPage.evaluate(() => {
      archiveState.worker.terminate();
      window.syncPosts = 0;
      archiveState.worker = { terminate() {}, postMessage(message) { if (message.type === 'sync') window.syncPosts++; } };
      runArchiveSync();
      requestArchiveSync();
    });
    assert.deepEqual(await permissionPage.evaluate(() => [archiveState.running, archiveState.syncAgain, window.syncPosts]),
      [true, true, 1]);
    await permissionPage.evaluate(() => onArchiveWorkerMessage({ data: { type: 'error', name: 'NotAllowedError',
      message: 'write permission was withdrawn' } }));
    assert.deepEqual(await permissionPage.evaluate(() => [archiveState.status, archiveState.running, archiveState.syncAgain]),
      ['needs-permission', false, false], 'losing permission drops the queued follow-up');
    const permissionChip = permissionPage.locator('#archive-chip');
    assert.equal(await permissionChip.innerText(), 'archive paused');
    await permissionPage.evaluate(() => requestArchiveSync());
    assert.equal(await permissionPage.evaluate(() => window.syncPosts), 1, 'saves wait for the player to allow writing');
    await permissionPage.evaluate(() => {
      archiveState.worker = null;
      FileSystemHandle.prototype.requestPermission = async () => 'granted';
    });
    await permissionChip.click();
    await waitForStatus(permissionPage, 'up-to-date', '(0 newly archived)');
    assert.equal(await permissionChip.isHidden(), true);
    await permissionPage.close();

    // A folder choice that fails while the current folder's sync is held
    // keeps its failure on the settings page after that sync succeeds: the
    // picker's failure is kept apart from the sync's status. The browser's
    // picker is replaced by one that answers with the error set next.
    const choicePage = await context.newPage();
    await choicePage.addInitScript(() => {
      window.showDirectoryPicker = () => Promise.reject(window.nextPickerError);
    });
    await gotoStored(choicePage, ORIGIN + '/settings.html');
    await waitForStatus(choicePage, 'up-to-date', '(0 newly archived)');
    await choicePage.evaluate(() => {
      window.archiveLockHeld = false;
      navigator.locks.request('minesweeper-friendly-archive-sync', () => new Promise((resolve) => {
        window.releaseArchiveLock = resolve;
        window.archiveLockHeld = true;
      }));
    });
    await choicePage.waitForFunction(() => window.archiveLockHeld === true);
    await choicePage.evaluate(() => {
      window.nextPickerError = new DOMException('the folder cannot be used', 'NotAllowedError');
      runArchiveSync();
    });
    await choicePage.waitForFunction(async () => archiveState.running === true
      && (await navigator.locks.query()).pending.some((lock) => lock.name === 'minesweeper-friendly-archive-sync'));
    await choicePage.locator('#archive-choose').click();
    const choiceError = 'The folder was not changed: NotAllowedError: the folder cannot be used. Choose a folder to try again.';
    await choicePage.locator('#archive-choice-error', { hasText: choiceError }).waitFor();
    await choicePage.evaluate(() => window.releaseArchiveLock());
    await waitForStatus(choicePage, 'up-to-date', '(0 newly archived)');
    assert.equal(await choicePage.locator('#archive-choice-error').innerText(), choiceError,
      'the current folder\u2019s sync finishing keeps the failed choice in view');
    assert.match(await choicePage.locator('#archive-status-text').innerText(), /^Up to date in /);
    // The next choice clears it, even one cancelled: the archive is as it was.
    await choicePage.evaluate(() => { window.nextPickerError = new DOMException('cancelled', 'AbortError'); });
    await choicePage.locator('#archive-choose').click();
    await choicePage.locator('#archive-choice-error').waitFor({ state: 'hidden' });
    await choicePage.close();

    // Once another tab upgrades the database and closes this page's connection,
    // retrying or resuming the archive stops immediately with that reason
    // instead of spawning a worker against the replaced database version.
    const closedArchivePage = await context.newPage();
    const closedArchiveErrors = [];
    closedArchivePage.on('pageerror', (error) => closedArchiveErrors.push(error.message));
    await gotoStored(closedArchivePage, ORIGIN + '/');
    await waitForGame(closedArchivePage);
    await waitForStatus(closedArchivePage, 'up-to-date', '(0 newly archived)');
    await closedArchivePage.evaluate(() => {
      window.syncPostsAfterClose = 0;
      const worker = archiveState.worker;
      const origPost = worker.postMessage.bind(worker);
      worker.postMessage = (message, ...rest) => {
        if (message && message.type === 'sync') window.syncPostsAfterClose++;
        return origPost(message, ...rest);
      };
      setTimeout(() => db.onversionchange());
    });
    await closedArchivePage.waitForFunction(() => databaseClosedReason !== null);
    assert.equal(await closedArchivePage.locator('#backup-status button', { hasText: 'Reload the page' }).count(), 1,
      'game page storage failure shows a reload button');
    await closedArchivePage.evaluate(() => {
      runArchiveSync();
      resumeArchive();
    });
    assert.equal(await closedArchivePage.evaluate(() => archiveState.status), 'error');
    assert.equal(await closedArchivePage.evaluate(() => archiveState.detail), 'database changed in another tab; reload this page');
    assert.equal(await closedArchivePage.evaluate(() => window.syncPostsAfterClose), 0,
      'a closed database never starts an archive worker sync');
    assert.equal(await closedArchivePage.locator('#backup-status button', { hasText: 'Reload the page' }).count(), 1,
      'retrying the archive leaves the reload button');
    assert.deepEqual(closedArchiveErrors, ['database changed in another tab; reload this page']);
    await closedArchivePage.close();

    // A real upgrade from another tab while a sync is under way: the worker's
    // own connection closes too, so the upgrade is not blocked; the sync,
    // which read the records before the upgrade and its trace after, ends
    // with the worker's error instead of staying on syncing; and a retry
    // starts nothing on the replaced version. A context of its own, since an
    // upgrade reaches every page of the origin.
    const upgradeContext = await browser.newContext();
    await serveWorkingTree(upgradeContext);
    const syncPage = await upgradeContext.newPage();
    const upgradeErrors = [];
    syncPage.on('pageerror', (error) => upgradeErrors.push(error.message));
    await gotoStored(syncPage, ORIGIN + '/');
    await waitForGame(syncPage);
    await playLosingGame(syncPage);
    await syncPage.waitForFunction(() => {
      const records = Object.values(history).flat();
      return records.length === 1 && records[0].evaluationPending !== true;
    });
    await syncPage.evaluate(() => {
      window.releaseArchiveLock = null;
      navigator.locks.request('minesweeper-friendly-archive-sync', () => new Promise((resolve) => {
        window.releaseArchiveLock = resolve;
      }));
    });
    await syncPage.waitForFunction(() => window.releaseArchiveLock !== null);
    await useFolder(syncPage, 'archive-upgrade');
    await syncPage.waitForFunction(async () => archiveState.running === true
      && (await navigator.locks.query()).pending.some((lock) => lock.name === 'minesweeper-friendly-archive-sync'));
    const oldVersion = await syncPage.evaluate(() => db.version);
    const upgradeTab = await upgradeContext.newPage();
    await gotoStored(upgradeTab, ORIGIN + '/README.md');
    await upgradeTab.evaluate((version) => new Promise((resolve, reject) => {
      const request = indexedDB.open('minesweeper-friendly', version + 1);
      request.onblocked = () => reject(new Error('the upgrade was blocked by an open connection'));
      request.onerror = () => reject(request.error);
      request.onsuccess = () => { request.result.close(); resolve(); };
    }), oldVersion);
    await syncPage.waitForFunction(() => databaseClosedReason !== null);
    assert.equal(await syncPage.evaluate(() => archiveState.status), 'syncing', 'the sync is still waiting for the lock');
    await syncPage.evaluate(() => {
      window.syncPostsAfterUpgrade = 0;
      const worker = archiveState.worker;
      const post = worker.postMessage.bind(worker);
      worker.postMessage = (message, ...rest) => {
        if (message.type === 'sync') window.syncPostsAfterUpgrade++;
        return post(message, ...rest);
      };
      requestArchiveSync();
      window.releaseArchiveLock();
    });
    await syncPage.waitForFunction(() => archiveState.running === false);
    assert.equal(await syncPage.evaluate(() => archiveState.status), 'error');
    assert.equal(await syncPage.evaluate(() => archiveState.detail),
      'Error: a game tab upgraded the saved-game database; reload this page');
    assert.equal(await syncPage.locator('#backup-status button', { hasText: 'Reload the page' }).count(), 1,
      'the sync failure leaves the backup line and its reload button');
    await syncPage.evaluate(() => runArchiveSync());
    assert.equal(await syncPage.evaluate(() => archiveState.detail), 'database changed in another tab; reload this page');
    assert.equal(await syncPage.evaluate(() => window.syncPostsAfterUpgrade), 0,
      'no sync starts after the upgrade, queued or retried');
    assert.deepEqual(upgradeErrors, ['database changed in another tab; reload this page']);
    await upgradeContext.close();

    // The browser closes the database itself (site data cleared, here
    // through the DevTools protocol): the page says so with a reload button,
    // a later save fails with that reason instead of a raw InvalidStateError,
    // and no archive sync starts.
    const clearContext = await browser.newContext();
    await serveWorkingTree(clearContext);
    const clearedPage = await clearContext.newPage();
    const clearedErrors = [];
    clearedPage.on('pageerror', (error) => clearedErrors.push(error.message));
    await gotoStored(clearedPage, ORIGIN + '/');
    await waitForGame(clearedPage);
    const devtools = await clearContext.newCDPSession(clearedPage);
    await devtools.send('Storage.clearDataForOrigin', { origin: ORIGIN, storageTypes: 'indexeddb' });
    const forcedReason = 'the browser closed the saved-game database (site data cleared or a storage failure); reload this page';
    await clearedPage.waitForFunction((reason) => databaseClosedReason === reason, forcedReason);
    assert.equal(await clearedPage.locator('#backup-status button', { hasText: 'Reload the page' }).count(), 1);
    assert.equal(await clearedPage.evaluate(() => {
      try {
        updateUserdataKinds(['archive'], () => ({}), () => {});
        return null;
      } catch (error) {
        return error.message;
      }
    }), 'archive not saved: ' + forcedReason);
    await clearedPage.evaluate(() => runArchiveSync());
    assert.deepEqual(await clearedPage.evaluate(() => [archiveState.status, archiveState.detail, archiveState.running]),
      ['error', forcedReason, false]);
    assert.equal(await clearedPage.locator('#backup-status').innerText(), 'archive not saved: ' + forcedReason + ' Reload the page',
      'the archive failure leaves the backup line and its reload button');
    assert.equal(await clearedPage.locator('#archive-chip').innerText(), 'archive failed');
    assert.deepEqual(clearedErrors, [forcedReason]);
    await clearContext.close();

    assert.deepEqual(refused, [], 'no request left the test origin');
    assert.deepEqual(errors, []);
    console.log('archive browser check: pending games left out, automatic writes, exact contents, write-once reload, other-tab files, a deleted month folder, '
      + 'paused and resumed, a stalled open waited out without the lock, visible failure, self-check suspension, settings status, '
      + 'a real upgrade during a sync, a forced close, '
      + 'problems-page items, folder switch in flight, stale permission races, aborted folder save, and failed-sync queue clearing passed');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
