'use strict';

// Reads of the game's saved-game database by the read-only workers
// (training, mind-map, switch-cost, pattern). A game tab's save waits for
// every read transaction on its stores, and a promise resolved in a request's
// success callback runs its continuation before that transaction can finish:
// work done straight after such a read would hold the save back. Every read
// goes through readRequests, which hands results over only once their
// transaction has completed and rejects if it aborts.

// A game tab's save also waits for the read transactions already queued, so
// batches stay small (Firefox, full history, 8 Patterns children, a save
// every 50 ms: 25 traces per transaction gave saves a 120 ms median wait,
// 5 traces 45 ms, 2 traces 30 ms for 1.6 s more load time).
const SAVED_TRACE_BATCH = 5;

// The results of the requests `issue(tx)` queues on one read transaction over
// `storeNames`, in the order it returns them, once that transaction has
// completed. A failed request aborts the transaction, so it rejects too.
function readRequests(db, storeNames, issue) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeNames);
    const requests = issue(tx);
    tx.oncomplete = () => resolve(requests.map((request) => request.result));
    tx.onabort = () => reject(new Error('reading saved games failed: ' + tx.error));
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

// The traces saved under these endedAt keys, in order (undefined where none
// is saved).
async function readTraces(db, database, endedAts) {
  const traces = [];
  for (let start = 0; start < endedAts.length; start += SAVED_TRACE_BATCH) {
    const batch = endedAts.slice(start, start + SAVED_TRACE_BATCH);
    traces.push(...await readRequests(db, database.traceStore,
      (tx) => batch.map((endedAt) => tx.objectStore(database.traceStore).get(endedAt))));
  }
  return traces;
}
