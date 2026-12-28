'use strict';

// The read-only analysis workers read the game's saved-game database only
// through saved-games-read.js, whose readRequests hands results over after
// their transaction has completed: a read whose promise resolves inside the
// transaction lets the analysis that follows hold a game tab's save back
// (the Training page's mind-map worker held saves for 3.7 s that way).
// archive-worker.js reads through the same helper; it also opens the
// problems page's database, at whatever version that page created.

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const repo = path.join(__dirname, '..');
const READERS = ['mind-map-worker.js', 'pattern-worker.js', 'switch-cost-worker.js', 'training-worker.js'];
const OWN_READS = new Set(['archive-worker.js', 'coaches-worker.js', ...READERS]);

for (const name of READERS) {
  const source = fs.readFileSync(path.join(repo, name), 'utf8');
  assert.match(source, /^importScripts\('saved-games-read\.js\?v=[0-9a-z-]+'/m, `${name} imports saved-games-read.js first`);
  for (const helper of ['requestResult', 'readRequests', 'openSavedDatabase', 'openWatchedDatabase', 'readTraces']) {
    assert.doesNotMatch(source, new RegExp(`function ${helper}\\(`), `${name} uses saved-games-read.js's ${helper}`);
  }
  assert.doesNotMatch(source, /\.onversionchange\b/, `${name} relies on openSavedDatabase's onversionchange handler`);
  // Every transaction comes from readRequests, so no reader sees a result
  // before its transaction has completed.
  assert.doesNotMatch(source, /\.transaction\(|\.onsuccess|requestResult/, `${name} reads only through readRequests`);
  // The trace store is read only for its keys; traces come from readTraces.
  for (const line of source.split('\n').filter((l) => l.includes('database.traceStore'))) {
    assert.ok(/tx\.objectStore\(database\.traceStore\)\.getAllKeys\(\)/.test(line)
      || /readRequests\(db, \[database\.recordStore, database\.traceStore\]/.test(line),
    `${name} reads traces only through readTraces: ${line.trim()}`);
  }
}

// The archive and coaching workers read the game and auxiliary databases only
// through readRequests and readTraces.
for (const name of ['archive-worker.js', 'coaches-worker.js']) {
  const source = fs.readFileSync(path.join(repo, name), 'utf8');
  assert.match(source, /^importScripts\('saved-games-read\.js\?v=[0-9a-z-]+'/m, `${name} imports saved-games-read.js first`);
  assert.doesNotMatch(source, /\.transaction\(/, `${name} opens no transaction of its own`);
}

// Patterns children read traces only inside one of the parent's read slots.
{
  const source = fs.readFileSync(path.join(repo, 'pattern-worker.js'), 'utf8');
  assert.equal((source.match(/readTraces\(/g) || []).length,
    (source.match(/withReadSlot\(\(\) => readTraces\(/g) || []).length,
    'pattern-worker.js reads traces only inside withReadSlot');
}

// Every other worker that touches the saved-game database is one of these.
for (const name of fs.readdirSync(repo).filter((f) => f.endsWith('-worker.js'))) {
  const source = fs.readFileSync(path.join(repo, name), 'utf8');
  if (/database\.(traceStore|recordStore)/.test(source)) {
    assert.ok(OWN_READS.has(name), `${name} reads the saved-game database: add it to READERS and use saved-games-read.js`);
  }
}

// Behaviour, on a fake database that fires each request's success callback
// one task before its transaction completes (as IndexedDB does).
const helper = fs.readFileSync(path.join(repo, 'saved-games-read.js'), 'utf8');
function loadHelper(indexedDB = null) {
  return vm.runInNewContext(
    helper + '\n;({ openSavedDatabase, readRequests, readTraces, SAVED_TRACE_BATCH })',
    { indexedDB });
}
const { readRequests, readTraces, SAVED_TRACE_BATCH } = loadHelper();

function fakeDb(stores, { abort = false, abortError = 'AbortError: the transaction was aborted', failKey, onTransaction } = {}) {
  const log = [];
  let open = 0;
  let count = 0;
  let closed = false;
  const db = {
    log,
    onerror: null,
    onversionchange: null,
    get closed() { return closed; },
    close() {
      closed = true;
      log.push('close');
    },
    transaction(storeNames) {
      assert.equal(open, 0, 'one read transaction at a time');
      open++;
      const id = ++count;
      log.push('tx ' + id + ' ' + [].concat(storeNames).join('+'));
      const requests = [];
      const tx = {
        error: null,
        onerror: null,
        objectStore: (name) => ({
          get(key) {
            const request = { result: undefined, onsuccess: null, onerror: null };
            requests.push([request, key, () => stores[name].get(key)]);
            return request;
          },
        }),
      };
      setTimeout(() => {
        if (onTransaction) onTransaction(db, tx, id);
        // A failed request's error event bubbles request -> transaction ->
        // database and aborts the transaction unless a handler cancels it,
        // as IndexedDB does.
        let failed = null;
        for (const [request, key, value] of requests) {
          if (key === failKey) {
            request.error = 'DataError: the key could not be read';
            const event = {
              target: request,
              defaultPrevented: false,
              propagationStopped: false,
              preventDefault() { this.defaultPrevented = true; },
              stopPropagation() { this.propagationStopped = true; },
            };
            log.push('error ' + id);
            if (request.onerror) request.onerror(event);
            if (!event.propagationStopped && tx.onerror) tx.onerror(event);
            if (!event.propagationStopped && db.onerror) db.onerror(event);
            if (!event.defaultPrevented) {
              failed = request.error;
              break;
            }
            continue;
          }
          request.result = value();
          log.push('success ' + id);
          if (request.onsuccess) request.onsuccess({ target: request });
        }
        setTimeout(() => {
          open--;
          if (abort || failed !== null) {
            tx.error = failed !== null ? failed : abortError;
            log.push('abort ' + id);
            tx.onabort();
          } else {
            log.push('complete ' + id + ' (' + requests.length + ')');
            tx.oncomplete();
          }
        }, 0);
      }, 0);
      return tx;
    },
  };
  return db;
}

// A read that never settles leaves the event loop empty: fail unless the end is reached.
process.exitCode = 1;
(async () => {
  const traces = new Map(Array.from({ length: 12 }, (_, i) => [1000 + i, { endedAt: 1000 + i }]).filter(([k]) => k !== 1003 && k !== 1010));
  const records = new Map([[7, { endedAt: 7 }]]);
  const database = { recordStore: 'records', traceStore: 'traces' };

  // Results arrive only after the transaction completes.
  const db = fakeDb({ records, traces });
  const got = await readRequests(db, ['records', 'traces'], (tx) => [tx.objectStore('records').get(7), tx.objectStore('traces').get(1000)])
    .then((results) => { db.log.push('continued'); return results; });
  assert.deepEqual(Array.from(got), [{ endedAt: 7 }, { endedAt: 1000 }]);
  assert.deepEqual(db.log, ['tx 1 records+traces', 'success 1', 'success 1', 'complete 1 (2)', 'continued']);

  // Traces: batches of SAVED_TRACE_BATCH, one transaction after another, in
  // order, undefined where no trace is saved.
  assert.equal(SAVED_TRACE_BATCH, 5);
  const tdb = fakeDb({ traces });
  const keys = Array.from({ length: 12 }, (_, i) => 1011 - i);
  const read = await readTraces(tdb, database, keys);
  assert.deepEqual(Array.from(read, (t) => (t === undefined ? null : t.endedAt)), keys.map((k) => (k === 1003 || k === 1010 ? null : k)));
  assert.deepEqual(tdb.log.filter((e) => !e.startsWith('success')),
    ['tx 1 traces', 'complete 1 (5)', 'tx 2 traces', 'complete 2 (5)', 'tx 3 traces', 'complete 3 (2)']);
  const edb = fakeDb({ traces });
  assert.deepEqual(Array.from(await readTraces(edb, database, [])), []);
  assert.deepEqual(edb.log, []);

  // A transaction that aborts after its requests succeeded rejects (including when tx.error is null).
  await assert.rejects(readRequests(fakeDb({ records }, { abort: true }), 'records', (tx) => [tx.objectStore('records').get(7)]),
    /^Error: reading saved games failed: AbortError: the transaction was aborted$/);
  await assert.rejects(readRequests(fakeDb({ records }, { abort: true, abortError: null }), 'records', (tx) => [tx.objectStore('records').get(7)]),
    /^Error: reading saved games failed: transaction aborted$/);
  await assert.rejects(readTraces(fakeDb({ traces }, { abort: true }), database, [1000]), /reading saved games failed/);
  // A failed request is never cancelled, so it aborts its transaction and the read rejects.
  await assert.rejects(readTraces(fakeDb({ traces }, { failKey: 1007 }), database, [1000, 1001, 1002, 1003, 1004, 1005, 1006, 1007]),
    /^Error: reading saved games failed: DataError: the key could not be read$/);
  // Error bubbling check: cancelling at tx.onerror or db.onerror suppresses the abort
  // in IndexedDB, so our fake DB exercises those handlers too.
  const txCancelledDb = fakeDb({ records }, { failKey: 7 });
  const txCancelled = await readRequests(txCancelledDb, 'records', (tx) => {
    tx.onerror = (event) => event.preventDefault();
    return [tx.objectStore('records').get(7)];
  });
  assert.deepEqual(Array.from(txCancelled), [undefined]);
  const dbCancelledDb = fakeDb({ records }, { failKey: 7 });
  dbCancelledDb.onerror = (event) => event.preventDefault();
  const dbCancelled = await readRequests(dbCancelledDb, 'records', (tx) => [tx.objectStore('records').get(7)]);
  assert.deepEqual(Array.from(dbCancelled), [undefined]);

  // openSavedDatabase installs onversionchange on every connection so no read-only
  // worker can block a game tab's database upgrade, and any in-flight or later
  // read on that connection rejects.
  function fakeIndexedDB(nextDb, { upgradeNeeded = false } = {}) {
    return {
      open() {
        const request = { result: null, error: null, transaction: null, onupgradeneeded: null, onsuccess: null, onerror: null };
        setTimeout(() => {
          if (upgradeNeeded) {
            let aborted = false;
            request.transaction = { abort() { aborted = true; } };
            request.onupgradeneeded();
            assert.equal(aborted, true, 'upgradeneeded aborts rather than creating an empty database');
            return;
          }
          request.result = nextDb;
          request.onsuccess();
        }, 0);
        return request;
      },
    };
  }
  const upgradeApi = loadHelper(fakeIndexedDB(null, { upgradeNeeded: true }));
  await assert.rejects(upgradeApi.openSavedDatabase({ name: 'ms', version: 4 }),
    /^Error: the saved-game database disappeared while this page was loading; reload the game$/);

  // Version change before a read closes the connection immediately and rejects reads.
  const beforeDb = fakeDb({ records, traces });
  const beforeApi = loadHelper(fakeIndexedDB(beforeDb));
  const openedBefore = await beforeApi.openSavedDatabase({ name: 'ms', version: 4 });
  assert.equal(typeof openedBefore.onversionchange, 'function', 'openSavedDatabase installs onversionchange');
  openedBefore.onversionchange();
  assert.equal(openedBefore.closed, true, 'onversionchange closes the connection immediately');
  await assert.rejects(beforeApi.readRequests(openedBefore, 'records', (tx) => [tx.objectStore('records').get(7)]),
    /^Error: a game tab upgraded the saved-game database; reload this page$/);
  await assert.rejects(beforeApi.readTraces(openedBefore, database, []),
    /^Error: a game tab upgraded the saved-game database; reload this page$/);
  assert.deepEqual(openedBefore.log, ['close'], 'no transaction opens after versionchange');

  // Version change during an in-flight read closes the connection immediately and rejects
  // whether the in-flight transaction completes or aborts.
  for (const abort of [false, true]) {
    const midDb = fakeDb({ records }, {
      abort,
      onTransaction(d) { d.onversionchange(); },
    });
    const midApi = loadHelper(fakeIndexedDB(midDb));
    const openedMid = await midApi.openSavedDatabase({ name: 'ms', version: 4 });
    await assert.rejects(midApi.readRequests(openedMid, 'records', (tx) => [tx.objectStore('records').get(7)]),
      /^Error: a game tab upgraded the saved-game database; reload this page$/);
    assert.equal(openedMid.closed, true, `mid-read versionchange (abort=${abort}) closes connection`);
  }

  console.log('saved-games-read-test: ok');
  process.exitCode = 0;
})().catch((error) => { console.error(error); process.exitCode = 1; });
