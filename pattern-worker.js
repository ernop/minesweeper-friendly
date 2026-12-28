'use strict';

// Pattern finds off the page thread, for two jobs: 'summary', the Training
// page's Patterns section over every judged Standard game, and 'missed', the
// problems page's missed-pattern drill positions from the latest
// PatternFinds.LATEST_GAMES traced ones. The page starts one copy, which
// reads the judged Standard records and splits the games among child copies
// of this file (one game's replay is about 10 ms in Firefox, so the whole
// history on one thread takes a minute and a half). Each child reads its
// games' traces a batch at a time, each read in one of the parent's
// PATTERN_READS_IN_FLIGHT slots (saved-games-read.js: short read
// transactions, so a game tab saving a game hardly waits on this page) and
// replays them
// (pattern-finds.js); the parent sums their progress, merges their results in
// finish order, and posts them. It only reads. The page owning the database
// (or, on the problems page, reading its current version) sends its names
// and version.

// solver.js builds on GuardianAngel, so guardian-angel.js loads first (as in training-worker.js).
importScripts('worker-version.js?v=20261218-release-guards');
stopUnlessPageMatches('pattern-worker.js?v=20261228-guardian-angel-v5');
importScripts('saved-games-read.js?v=20261216-abort-and-result-errors', 'guardian-angel.js?v=20261228-guardian-angel-v5',
  'rng.js', 'solver.js?v=20261218-angelic-redraw', 'training-core.js?v=20261228-input-controls',
  'board-grid.js?v=20261215-closed-reads', 'mind-map.js?v=20261224-mind-map-layouts',
  'next-move.js?v=20261224-dwell-layout', 'pattern-finds.js?v=20261218-pattern-input');

const patternDeps = {
  randomPlacement: Solver.randomPlacement,
  fromSeed: GameRandom.fromSeed,
  rngVersion: GameRandom.VERSION,
};

// Most child workers: past 8 the reads, which also scale, stop shrinking
// the total (Firefox, full history: 1 thread 89 s, 4 threads 25 s, 8 threads 19 s).
const PATTERN_MAX_CHILDREN = 8;
// This file's own URL, cache tag included, for its child copies.
const PATTERN_WORKER_URL = 'pattern-worker.js?v=20261228-guardian-angel-v5';
// Trace reads in flight across all children at once; the parent hands out
// the slots. A game tab's save waits for every read transaction begun before
// it, and the database serves those reads in no fixed order: with all 8
// children reading, a save waited up to 0.46-0.85 s, with 2 slots up to
// 0.32-0.53 s, with no measurable change in load time (headless Firefox,
// full history; docs/implementation/training.md).
const PATTERN_READS_IN_FLIGHT = 2;

// A child holds one of the parent's read slots for each read.
let readSlotGranted = null;
async function withReadSlot(read) {
  self.postMessage({ readSlot: 'take' });
  await new Promise((resolve) => { readSlotGranted = resolve; });
  try {
    return await read();
  } finally {
    self.postMessage({ readSlot: 'free' });
  }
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
  for (let start = 0; start < records.length; start += SAVED_TRACE_BATCH) {
    const batch = records.slice(start, start + SAVED_TRACE_BATCH);
    const traces = await withReadSlot(() => readTraces(db, database, batch.map((record) => record.endedAt)));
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
  const keys = Object.keys(PatternFinds.KEYS);
  const [traced, ...lists] = await readRequests(db, [database.recordStore, database.traceStore], (tx) => [
    tx.objectStore(database.traceStore).getAllKeys(),
    ...keys.map((key) => tx.objectStore(database.recordStore).getAll(IDBKeyRange.bound([key, -Infinity], [key, Infinity]))),
  ]);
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
    let freeSlots = PATTERN_READS_IN_FLIGHT;
    const waitingForSlot = [];
    const fail = (message) => {
      children.forEach((child) => child.terminate());
      reject(new Error(message));
    };
    for (let i = 0; i < n; i++) {
      const child = new Worker(PATTERN_WORKER_URL);
      children.push(child);
      child.onmessage = ({ data }) => {
        if (data.readSlot === 'take') {
          if (freeSlots === 0) waitingForSlot.push(child);
          else {
            freeSlots--;
            child.postMessage({ readSlot: 'granted' });
          }
        } else if (data.readSlot === 'free') {
          const next = waitingForSlot.shift();
          if (next === undefined) freeSlots++;
          else next.postMessage({ readSlot: 'granted' });
        } else if (data.progress !== undefined) {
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
  if (data.readSlot === 'granted') {
    readSlotGranted();
    return;
  }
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
