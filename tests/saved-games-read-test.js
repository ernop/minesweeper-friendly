'use strict';

// The read-only analysis workers read the game's saved-game database only
// through saved-games-read.js, whose readRequests hands results over after
// their transaction has completed: a read whose promise resolves inside the
// transaction lets the analysis that follows hold a game tab's save back
// (the Training page's mind-map worker held saves for 3.7 s that way).
// archive-worker.js, which opens the database without a version for the
// archive sync, keeps its own reads of one trace per transaction.

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const repo = path.join(__dirname, '..');
const READERS = ['mind-map-worker.js', 'pattern-worker.js', 'switch-cost-worker.js', 'training-worker.js'];
const OWN_READS = new Set(['archive-worker.js', ...READERS]);

for (const name of READERS) {
  const source = fs.readFileSync(path.join(repo, name), 'utf8');
  assert.match(source, /^importScripts\('saved-games-read\.js\?v=[0-9a-z-]+'/m, `${name} imports saved-games-read.js first`);
  for (const helper of ['requestResult', 'readRequests', 'openSavedDatabase', 'readTraces']) {
    assert.doesNotMatch(source, new RegExp(`function ${helper}\\(`), `${name} uses saved-games-read.js's ${helper}`);
  }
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
const { readRequests, readTraces, SAVED_TRACE_BATCH } = vm.runInNewContext(
  helper + '\n;({ readRequests, readTraces, SAVED_TRACE_BATCH })', {});

function fakeDb(stores, { abort = false, failKey } = {}) {
  const log = [];
  let open = 0;
  let count = 0;
  return {
    log,
    transaction(storeNames) {
      assert.equal(open, 0, 'one read transaction at a time');
      open++;
      const id = ++count;
      log.push('tx ' + id + ' ' + [].concat(storeNames).join('+'));
      const requests = [];
      const tx = {
        error: null,
        objectStore: (name) => ({
          get(key) {
            const request = { result: undefined, onsuccess: null };
            requests.push([request, key, () => stores[name].get(key)]);
            return request;
          },
        }),
      };
      setTimeout(() => {
        // A failed request's error event aborts the transaction unless a
        // handler cancels it, as IndexedDB does.
        let failed = null;
        for (const [request, key, value] of requests) {
          if (key === failKey) {
            request.error = 'DataError: the key could not be read';
            const event = { target: request, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
            log.push('error ' + id);
            if (request.onerror) request.onerror(event);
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
            tx.error = failed !== null ? failed : 'AbortError: the transaction was aborted';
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

  // A transaction that aborts after its requests succeeded rejects.
  await assert.rejects(readRequests(fakeDb({ records }, { abort: true }), 'records', (tx) => [tx.objectStore('records').get(7)]),
    /^Error: reading saved games failed: AbortError: the transaction was aborted$/);
  await assert.rejects(readTraces(fakeDb({ traces }, { abort: true }), database, [1000]), /reading saved games failed/);
  // A failed request is never cancelled, so it aborts its transaction and the read rejects.
  await assert.rejects(readTraces(fakeDb({ traces }, { failKey: 1007 }), database, [1000, 1001, 1002, 1003, 1004, 1005, 1006, 1007]),
    /^Error: reading saved games failed: DataError: the key could not be read$/);
  console.log('saved-games-read-test: ok');
  process.exitCode = 0;
})().catch((error) => { console.error(error); process.exitCode = 1; });
