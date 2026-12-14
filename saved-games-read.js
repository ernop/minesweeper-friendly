'use strict';

// Reads of the game's saved-game database by the read-only workers
// (training, mind-map, switch-cost, pattern). A game tab's save waits for
// every read transaction on its stores, and a promise resolved in a request's
// success callback runs its continuation before that transaction can finish:
// work done straight after such a read holds the save back. readTraces hands
// traces over only once their transaction has completed, a few per
// transaction.

// A game tab's save also waits for the read transactions already queued, so
// batches stay small (Firefox, full history, 8 Patterns children, a save
// every 50 ms: 25 traces per transaction gave saves a 120 ms median wait,
// 5 traces 45 ms, 2 traces 30 ms for 1.6 s more load time).
const SAVED_TRACE_BATCH = 5;

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function openSavedDatabase(database) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(database.name, database.version);
    request.onupgradeneeded = () => {
      // Reachable only if the database was deleted after the page opened it.
      // Creating an empty one here would hide the game's schema from it.
      request.transaction.abort();
      reject(new Error('the saved-game database disappeared while this page was loading; reload the game'));
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function readTraceBatch(db, database, endedAts) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(database.traceStore);
    const store = tx.objectStore(database.traceStore);
    const traces = new Array(endedAts.length);
    endedAts.forEach((endedAt, i) => {
      store.get(endedAt).onsuccess = (event) => {
        traces[i] = event.target.result;
      };
    });
    tx.oncomplete = () => resolve(traces);
    tx.onabort = () => reject(new Error('reading saved traces failed: ' + tx.error));
  });
}

// The traces saved under these endedAt keys, in order (undefined where none
// is saved).
async function readTraces(db, database, endedAts) {
  const traces = [];
  for (let start = 0; start < endedAts.length; start += SAVED_TRACE_BATCH) {
    traces.push(...await readTraceBatch(db, database, endedAts.slice(start, start + SAVED_TRACE_BATCH)));
  }
  return traces;
}
