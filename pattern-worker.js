'use strict';

// Pattern finds off the page thread, for two jobs: 'summary', the Training
// page's Patterns section over every judged Standard game, and 'missed', the
// problems page's missed-pattern drill positions from the latest
// PatternFinds.LATEST_GAMES traced ones. The page starts one copy, which
// reads the judged Standard records and splits the games among child copies
// of this file (one game's replay is about 10 ms in Firefox, so the whole
// history on one thread takes a minute and a half). Each child reads its
// games' traces in small batches (short read transactions, so a game tab
// saving a game never waits on this page) and replays them
// (pattern-finds.js); the parent sums their progress, merges their results in
// finish order, and posts them. It only reads. The page owning the database
// (or, on the problems page, reading its current version) sends its names
// and version.

// solver.js builds on GuardianAngel, so guardian-angel.js loads first (as in training-worker.js).
importScripts('guardian-angel.js?v=20261210-coop-observe', 'rng.js', 'solver.js?v=20261123-guardian-angel',
  'training-core.js?v=20261125-mindmap-1', 'mind-map.js?v=20261127-mentation-nav',
  'next-move.js?v=20261213-next-move-overlap', 'pattern-finds.js?v=20261214-missed-pattern');

const patternDeps = {
  randomPlacement: Solver.randomPlacement,
  fromSeed: GameRandom.fromSeed,
  rngVersion: GameRandom.VERSION,
};

// Traces read per transaction. A game tab's save waits for the read
// transactions already queued, so batches stay small (Firefox, full history,
// 8 children, a save every 50 ms: 25 traces gave saves a 120 ms median wait,
// 5 traces 45 ms, 2 traces 30 ms for 1.6 s more load time).
const PATTERN_TRACE_BATCH = 5;
// Most child workers: past 8 the reads, which also scale, stop shrinking
// the total (Firefox, full history: 1 thread 89 s, 4 threads 25 s, 8 threads 19 s).
const PATTERN_MAX_CHILDREN = 8;
// This file's own URL, cache tag included, for its child copies.
const PATTERN_WORKER_URL = 'pattern-worker.js?v=20261214-missed-pattern';

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function openSavedDatabase(database) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(database.name, database.version);
    // Reachable only if the database was deleted after the page opened it.
    // Creating an empty one here would hide the game's schema from it.
    request.onupgradeneeded = () => {
      request.transaction.abort();
      reject(new Error('the saved-game database disappeared while this page was loading; reload the game'));
    };
    request.onsuccess = () => {
      const db = request.result;
      // A newer game tab upgrading the database waits for every open
      // connection: close this one at once and stop with an error, rather
      // than hold the game back until the replay ends.
      db.onversionchange = () => {
        db.close();
        self.postMessage({ error: 'a game tab upgraded the saved-game database; reload this page' });
        self.close();
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  });
}

// One batch's traces from one read transaction, resolved once that
// transaction has completed: replaying them inside it would keep a game tab's
// save waiting for the replay.
function readTraces(db, database, batch) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(database.traceStore);
    const store = tx.objectStore(database.traceStore);
    const traces = new Array(batch.length);
    batch.forEach((record, i) => {
      store.get(record.endedAt).onsuccess = (event) => {
        traces[i] = event.target.result;
      };
    });
    tx.oncomplete = () => resolve(traces);
    tx.onabort = () => reject(new Error('reading saved traces failed: ' + tx.error));
  });
}

// One traced game's drill positions (PatternFinds.missedPositions), or the
// replay's status when it did not replay.
function gameMissedPositions(trace, board, record) {
  const replayed = PatternFinds.rows(trace, board, patternDeps);
  if (replayed.status !== 'replayed') return replayed;
  const episodes = PatternFinds.episodes(replayed.rows, board, record.endedAt, record.lost);
  const mine = trainingMineLayout(trace, board, trainingFirstRevealIndex(TrainingCore.boardInputs(trace)), patternDeps);
  return { status: 'replayed', positions: PatternFinds.missedPositions(replayed.rows, episodes, mine, board, record.endedAt) };
}

// A child's share: [{ key, endedAt, lost }] -> its replayed games (job
// 'summary': episodes; 'missed': drill positions), untraced count, and
// statuses of games that did not replay; progress per batch.
async function replayShare(db, database, job, records) {
  const games = [];
  const notReplayed = {};
  let untraced = 0;
  for (let start = 0; start < records.length; start += PATTERN_TRACE_BATCH) {
    const batch = records.slice(start, start + PATTERN_TRACE_BATCH);
    const traces = await readTraces(db, database, batch);
    batch.forEach((record, i) => {
      const trace = traces[i];
      if (trace === undefined) {
        untraced++;
        return;
      }
      const board = PatternFinds.KEYS[record.key];
      const game = job === 'summary' ? PatternFinds.gameEpisodes(trace, board, patternDeps, record.lost)
        : gameMissedPositions(trace, board, record);
      if (game.status !== 'replayed') notReplayed[game.status] = (notReplayed[game.status] || 0) + 1;
      else if (job === 'summary') games.push({ endedAt: record.endedAt, episodes: game.episodes });
      else games.push({ endedAt: record.endedAt, positions: game.positions });
    });
    self.postMessage({ progress: batch.length });
  }
  return { games, untraced, notReplayed };
}

// Every judged Standard record on the three sizes, oldest first, and the
// finish times of the saved traces.
async function judgedRecords(db, database) {
  const tx = db.transaction([database.recordStore, database.traceStore]);
  const recordStore = tx.objectStore(database.recordStore);
  const keys = Object.keys(PatternFinds.KEYS);
  const [traced, ...lists] = await Promise.all([requestResult(tx.objectStore(database.traceStore).getAllKeys()),
    ...keys.map((key) => requestResult(recordStore.getAll(IDBKeyRange.bound([key, -Infinity], [key, Infinity]))))]);
  const judged = lists.flatMap((list, i) => list
    .filter((r) => r.evaluationPending !== true)
    .map((r) => ({ key: keys[i], endedAt: r.endedAt, lost: r.outcome === 'loss' })))
    .sort((a, b) => a.endedAt - b.endedAt);
  return { judged, traced: new Set(traced) };
}

// Runs the children on records (child i takes every n-th game from i, so each
// gets a mix of sizes and dates) and resolves with their merged results.
function replayInChildren(database, job, records) {
  const n = Math.min(PATTERN_MAX_CHILDREN, navigator.hardwareConcurrency, records.length);
  const children = [];
  return new Promise((resolve, reject) => {
    const parts = [];
    let done = 0;
    let finished = 0;
    const fail = (message) => {
      children.forEach((child) => child.terminate());
      reject(new Error(message));
    };
    for (let i = 0; i < n; i++) {
      const child = new Worker(PATTERN_WORKER_URL);
      children.push(child);
      child.onmessage = ({ data }) => {
        if (data.progress !== undefined) {
          done += data.progress;
          self.postMessage({ progress: { done, total: records.length } });
        } else if (data.error !== undefined) {
          fail(data.error);
        } else {
          child.terminate();
          parts.push(data.share);
          if (++finished === n) resolve(parts);
        }
      };
      child.onerror = (event) => {
        event.preventDefault();
        fail(`a Patterns child worker failed to run: ${event.message}`);
      };
      child.postMessage({ database, job, records: records.filter((_, r) => r % n === i) });
    }
  });
}

// Opens the database, runs work(db), and closes it.
async function withDatabase(database, work) {
  const db = await openSavedDatabase(database);
  try {
    return await work(db);
  } finally {
    db.close();
  }
}

self.onmessage = async ({ data }) => {
  const { database, job, records } = data;
  try {
    if (job !== 'summary' && job !== 'missed') throw new Error(`unknown pattern job ${job}`);
    if (records !== undefined) {
      self.postMessage({ share: await withDatabase(database, (db) => replayShare(db, database, job, records)) });
      return;
    }
    const { judged, traced } = await withDatabase(database, (db) => judgedRecords(db, database));
    const chosen = job === 'summary' ? judged
      : judged.filter((r) => traced.has(r.endedAt)).slice(-PatternFinds.LATEST_GAMES);
    const parts = chosen.length === 0 ? [] : await replayInChildren(database, job, chosen);
    const notReplayed = {};
    for (const part of parts) {
      for (const [status, count] of Object.entries(part.notReplayed)) notReplayed[status] = (notReplayed[status] || 0) + count;
    }
    const games = parts.flatMap((part) => part.games).sort((a, b) => a.endedAt - b.endedAt);
    if (job === 'summary') {
      self.postMessage({ patternFinds: { ...PatternFinds.summary(games), records: judged.length,
        untraced: parts.reduce((sum, part) => sum + part.untraced, 0), notReplayed } });
    } else {
      self.postMessage({ missed: { games: chosen.length, from: chosen.length === 0 ? null : chosen[0].endedAt,
        positions: games.flatMap((game) => game.positions), notReplayed } });
    }
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
