'use strict';

// Read-only evaluation and correlation worker for AI Coaching Programs
// (docs/implementation/coaches.md). Reads Expert (30x16/99@standard) games
// from the game database via saved-games-read.js and coaching events from
// minesweeper-coaching independently, never holding a game transaction during
// coaching reads or computation.

importScripts('worker-version.js?v=20261218-release-guards');
stopUnlessPageMatches('coaches-worker.js?v=20261228-coaches');
importScripts('saved-games-read.js?v=20261216-abort-and-result-errors', 'coaches-storage.js?v=20261228-coaches', 'coaches-eval-core.js?v=20261228-coaches');

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// Opens minesweeper-coaching read-only without creating it if absent.
async function openCoachingDatabaseReadOnly() {
  const request = indexedDB.open(COACHING_DB_NAME);
  let existed = true;
  request.onupgradeneeded = (event) => {
    if (event.oldVersion === 0) {
      existed = false;
      event.target.transaction.abort();
    }
  };
  let db;
  try {
    db = await requestResult(request);
  } catch (error) {
    if (!existed && error && error.name === 'AbortError') return null;
    throw error;
  }
  db.onversionchange = () => db.close();
  return db;
}

async function readCoachingEvents() {
  const db = await openCoachingDatabaseReadOnly();
  if (db === null) return [];
  try {
    if (!db.objectStoreNames.contains(COACHING_EVENT_STORE)) return [];
    const [events] = await readRequests(db, COACHING_EVENT_STORE,
      (tx) => [tx.objectStore(COACHING_EVENT_STORE).getAll()]);
    return events;
  } finally {
    db.close();
  }
}

async function readExpertRecords(database) {
  if (!database) return [];
  const db = await openSavedDatabase(database);
  try {
    const range = IDBKeyRange.bound(
      [COACH_EVAL_EXPERT_KEY, -Infinity],
      [COACH_EVAL_EXPERT_KEY, Infinity],
    );
    const [records] = await readRequests(db, database.recordStore,
      (tx) => [tx.objectStore(database.recordStore).getAll(range)]);
    return records.filter((r) => r && r.evaluationPending !== true);
  } finally {
    db.close();
  }
}

async function handleEvaluate(data) {
  const [expertRecords, coachingEvents] = await Promise.all([
    readExpertRecords(data.gameDatabase),
    readCoachingEvents(),
  ]);
  return evaluateProgramCorrelation(
    expertRecords,
    coachingEvents,
    data.programSpec,
    data.options || {},
  );
}

self.onmessage = ({ data }) => {
  if (!data || data.type !== 'evaluate') {
    throw new Error('coaches worker: unknown message ' + (data && data.type));
  }
  const requestId = data.requestId;
  handleEvaluate(data).then(
    (report) => postMessage({ type: 'result', requestId, report }),
    (error) => {
      postMessage({
        type: 'error',
        requestId,
        message: error && error.message ? error.message : String(error),
      });
    },
  );
};
