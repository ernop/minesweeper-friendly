'use strict';

// Training summary off the page thread: reads the saved history and the
// latest Expert wins' traces straight from IndexedDB, replays them, and
// posts the summary. It only reads. The page's storage.js owns opening and
// upgrading the database and sends the names and version it opened.

importScripts('worker-version.js?v=20261218-release-guards');
stopUnlessPageMatches('training-worker.js?v=20261230-recover-early-chords');
importScripts('saved-games-read.js?v=20261216-abort-and-result-errors', 'guardian-angel.js?v=20261228-guardian-angel-v5',
  'coach.js?v=20261229-layout-audio-quiet', 'solver.js?v=20261218-angelic-redraw', 'rng.js',
  'game/evaluation.js?v=20261230-recover-early-chords', 'game-data.js?v=20261125-rank-r1',
  'training-core.js?v=20261228-flag-on-release');

// A game whose evaluation is pending (the game page saves it before judging
// it, and judges it at its next load if it closed first) is not counted
// until it is judged.
async function readTrainingInput(database) {
  const db = await openSavedDatabase(database);
  try {
    const storeName = database.recordStore;
    const [standard, allKeys] = await readRequests(db, storeName, (tx) => [
      tx.objectStore(storeName).getAll(IDBKeyRange.bound([TrainingCore.KEY, -Infinity], [TrainingCore.KEY, Infinity])),
      tx.objectStore(storeName).getAllKeys(),
    ]);
    const records = standard.filter((record) => record.evaluationPending !== true);
    const coachHistoryKeys = [...new Set(allKeys
      .map((entry) => entry[0])
      .filter((historyKey) => typeof historyKey === 'string' && historyKey.includes('@coach-')))];
    const coachLists = await readRequests(db, storeName, (tx) => coachHistoryKeys.map((historyKey) =>
      tx.objectStore(storeName).getAll(IDBKeyRange.bound([historyKey, -Infinity], [historyKey, Infinity]))));
    const coachRecords = coachLists.flat().filter((record) => record.evaluationPending !== true);
    if (records.length === 0 && coachRecords.length === 0) {
      return { records: null, coachRecords: [], traces: [] };
    }
    const recentWins = records.filter((r) => r.outcome === 'win')
      .sort((a, b) => a.endedAt - b.endedAt).slice(-TrainingCore.RECENT_WINS);
    const traces = await readTraces(db, database, recentWins.map((r) => r.endedAt));
    return { records, coachRecords, traces };
  } finally {
    db.close();
  }
}

const trainingDeps = {
  randomPlacement: Solver.randomPlacement,
  fromSeed: GameRandom.fromSeed,
  rngVersion: GameRandom.VERSION,
  fatalKindOf: (record) => {
    const fatal = fatalEvaluationOf(record);
    return fatal === undefined || fatal.legacy ? undefined : fatalActionStatusKind(fatal);
  },
};

self.onmessage = async ({ data: { database } }) => {
  try {
    const { records, coachRecords, traces } = await readTrainingInput(database);
    self.postMessage({
      summary: records === null ? null : TrainingCore.summary(records, traces, trainingDeps, coachRecords),
    });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
