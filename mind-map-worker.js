'use strict';

// Cross-size trace mind-map off the page thread: reads recent traced Standard
// wins across Beginner, Intermediate, and Expert from IndexedDB, runs exact
// level-by-level proof analysis and pointer-trace reconstruction (mind-map.js),
// and posts the highlights, ranked traits, visual technique catalog, and
// recent Expert game thinking traces. Read-only.
//
// On the game page it also computes the replay's next-move readout
// (next-move.js): action 'next-move'.

importScripts('guardian-angel.js?v=20261210-coop-observe', 'rng.js',
  'solver.js?v=20261123-guardian-angel', 'coach.js?v=20261125-coach-m1',
  'game-data.js?v=20261125-rank-r1', 'training-core.js?v=20261125-mindmap-1',
  'mind-map.js?v=20261127-mentation-nav', 'next-move.js?v=20261213-next-move-overlap');

const mindMapDeps = {
  randomPlacement: Solver.randomPlacement,
  fromSeed: GameRandom.fromSeed,
  rngVersion: GameRandom.VERSION,
};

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
      request.transaction.abort();
      reject(new Error('the saved-game database disappeared while this page was loading; reload the game'));
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function readMindMapInput(database) {
  const db = await openSavedDatabase(database);
  try {
    const entries = Object.entries(MindMap.KEYS);
    const recordStore = db.transaction(database.recordStore).objectStore(database.recordStore);
    const recordLists = await Promise.all(entries.map(([key]) =>
      requestResult(recordStore.getAll(IDBKeyRange.bound([key, -Infinity], [key, Infinity])))));

    const picks = [];
    const lossPicks = [];
    let expertRecords = [];
    entries.forEach(([, spec], idx) => {
      const records = recordLists[idx].filter((r) => r.evaluationPending !== true);
      if (spec.level === 'Expert') {
        expertRecords = records;
        const lateLosses = records
          .filter((r) => r.outcome === 'loss' && r.timeMs >= MindMap.LOSS_MIN_MS)
          .sort((a, b) => a.endedAt - b.endedAt)
          .slice(-MindMap.SAMPLE_CAPS.ExpertLoss);
        for (const record of lateLosses) {
          lossPicks.push({ record, spec });
        }
      }
      const wins = records.filter((r) => r.outcome === 'win')
        .sort((a, b) => a.endedAt - b.endedAt)
        .slice(-MindMap.SAMPLE_CAPS[spec.level]);
      const cap = wins.length;
      wins.forEach((record, i) => {
        picks.push({
          record,
          spec,
          isRecentExpert: spec.level === 'Expert' && (cap - i <= MindMap.RECENT_EXPERT_TRACES),
        });
      });
    });

    if (picks.length === 0 && lossPicks.length === 0) {
      return { picks: [], traces: [], lossPicks: [], lossTraces: [], expertRecords };
    }
    const traceStore = db.transaction(database.traceStore).objectStore(database.traceStore);
    const [traces, lossTraces] = await Promise.all([
      Promise.all(picks.map((p) => requestResult(traceStore.get(p.record.endedAt)))),
      Promise.all(lossPicks.map((p) => requestResult(traceStore.get(p.record.endedAt)))),
    ]);
    return { picks, traces, lossPicks, lossTraces, expertRecords };
  } finally {
    db.close();
  }
}

async function readSingleTrace(database, endedAt) {
  const db = await openSavedDatabase(database);
  try {
    const traceStore = db.transaction(database.traceStore).objectStore(database.traceStore);
    return await requestResult(traceStore.get(endedAt));
  } finally {
    db.close();
  }
}

// Traces of one board size read per transaction while gathering the fit window.
const NEXT_MOVE_TRACE_BATCH = 25;
// Candidate rows by endedAt (null: the game has no saved trace) of the last
// finished request's games: an adjacent game's window shares nearly all of
// them. Each request reads and fills the map it started with, so a request
// finishing meanwhile cannot drop rows from under another.
let nextMoveRows = new Map();

// The replayed game's per-move readout from a model fit on this player's
// traced games of its board size that ended before it, newest first, up to
// NextMove.POSITION_CAP positions, so the game is never in its own fit.
async function nextMoveReadoutOf(database, endedAt) {
  const db = await openSavedDatabase(database);
  try {
    const ownTrace = await requestResult(db.transaction(database.traceStore).objectStore(database.traceStore).get(endedAt));
    if (ownTrace === undefined) throw new Error(`no saved trace for the game that ended at ${endedAt}`);
    const key = ownTrace.mode;
    const spec = MindMap.KEYS[key];
    if (spec === undefined) return { status: 'other-board' };
    const own = NextMove.gameRows(ownTrace, spec, mindMapDeps, NextMove.NO_HOOKS);
    if (own.status !== 'replayed') throw new Error(`this game's saved trace could not be replayed (${own.status})`);
    const cache = nextMoveRows;
    const used = new Map([[endedAt, own]]);
    const rowsOf = async (endedAts) => {
      const missing = endedAts.filter((e) => !cache.has(e));
      if (missing.length > 0) {
        const store = db.transaction(database.traceStore).objectStore(database.traceStore);
        const traces = await Promise.all(missing.map((e) => requestResult(store.get(e))));
        missing.forEach((e, i) => cache.set(e, traces[i] === undefined ? null
          : NextMove.gameRows(traces[i], spec, mindMapDeps, NextMove.NO_HOOKS)));
      }
      return endedAts.map((e) => {
        const result = cache.get(e);
        used.set(e, result);
        if (result !== null && result.status !== 'replayed') {
          throw new Error(`the saved trace of the game that ended at ${e} could not be replayed (${result.status})`);
        }
        return result;
      });
    };
    const recordStore = db.transaction(database.recordStore).objectStore(database.recordStore);
    const ownRecord = await requestResult(recordStore.get([key, endedAt]));
    if (ownRecord === undefined) throw new Error(`no saved record for the game that ended at ${endedAt}`);
    // Only games that ended before this one started: one finished in another
    // tab while this one was open is not a game before it.
    const startedAt = endedAt - ownRecord.timeMs;
    const earlier = (await requestResult(recordStore.getAll(IDBKeyRange.bound([key, -Infinity], [key, startedAt], false, true))))
      .filter((r) => r.evaluationPending !== true)
      .map((r) => ({ endedAt: r.endedAt, startedAt: r.endedAt - r.timeMs }))
      .sort((a, b) => b.endedAt - a.endedAt);
    const games = [];
    let positions = 0;
    for (let i = 0; i < earlier.length && positions <= NextMove.POSITION_CAP; i += NEXT_MOVE_TRACE_BATCH) {
      const batch = earlier.slice(i, i + NEXT_MOVE_TRACE_BATCH);
      const results = await rowsOf(batch.map((g) => g.endedAt));
      for (let j = 0; j < batch.length && positions <= NextMove.POSITION_CAP; j++) {
        // null: played before this browser saved traces
        if (results[j] === null) continue;
        games.push({ ...batch[j], rows: results[j].rows });
        positions += results[j].rows.length;
      }
    }
    nextMoveRows = used;
    const model = NextMove.fit(games.reverse(), spec);
    if (!model.ready) return { status: 'not-ready', level: spec.level, positions: model.positions, needed: NextMove.MIN_POSITIONS };
    return {
      status: 'ready', level: spec.level,
      fit: { games: model.games, positions: model.positions, firstEndedAt: model.firstEndedAt, lastEndedAt: model.lastEndedAt },
      readout: NextMove.readout(own.rows, spec, model),
    };
  } finally {
    db.close();
  }
}

self.onmessage = async ({ data }) => {
  if (data && data.action === 'next-move') {
    const { database, endedAt, requestId } = data;
    try {
      self.postMessage({ action: 'next-move', requestId, endedAt, ...(await nextMoveReadoutOf(database, endedAt)) });
    } catch (error) {
      self.postMessage({ action: 'next-move', requestId, endedAt, error: error.message, stack: error.stack });
    }
    return;
  }
  if (data && data.action === 'inspect') {
    const { database, record, spec, requestId } = data;
    try {
      const trace = await readSingleTrace(database, record.endedAt);
      if (trace === undefined) {
        self.postMessage({ action: 'inspect', requestId, error: 'No saved trace found for this game.' });
        return;
      }
      const inspection = MindMap.inspectGame(record, trace, spec, mindMapDeps);
      if (inspection === null) {
        self.postMessage({ action: 'inspect', requestId, error: 'Saved trace could not be replayed on this board.' });
        return;
      }
      self.postMessage({ action: 'inspect', requestId, inspection });
    } catch (error) {
      self.postMessage({ action: 'inspect', requestId, error: error.message });
    }
    return;
  }

  try {
    const { database } = data;
    const { picks, traces, lossPicks, lossTraces, expertRecords } = await readMindMapInput(database);
    const analyzed = [];
    const inspectableWins = [];
    for (let i = 0; i < picks.length; i++) {
      const trace = traces[i];
      if (trace === undefined) continue;
      const { record, spec, isRecentExpert } = picks[i];
      const result = MindMap.analyzeGame(record, trace, spec, mindMapDeps, {
        scanPointer: spec.level === 'Expert',
        captureCrops: isRecentExpert,
        buildEpisodes: isRecentExpert,
      });
      if (result !== null) {
        analyzed.push(result);
        inspectableWins.push({
          endedAt: record.endedAt,
          outcome: 'win',
          timeMs: record.timeMs,
          bv3: record.bv3,
          bvs: record.bv3 / (record.timeMs / 1000),
          boardChangingClicks: record.boardChangingClicks,
          noOpClicks: record.noOpClicks,
          seed: record.seed,
          rngVersion: record.rngVersion,
          boardVersion: record.boardVersion,
          spec,
        });
      }
    }

    const analyzedLosses = [];
    const inspectableLosses = [];
    for (let i = 0; i < lossPicks.length; i++) {
      const trace = lossTraces[i];
      if (trace === undefined) continue;
      const { record, spec } = lossPicks[i];
      const lossRes = MindMap.analyzeLoss(record, trace, spec, mindMapDeps);
      if (lossRes !== null) {
        analyzedLosses.push(lossRes);
        inspectableLosses.push({
          endedAt: record.endedAt,
          outcome: 'loss',
          timeMs: record.timeMs,
          bv3: record.bv3,
          bvs: record.bv3 / (record.timeMs / 1000),
          boardChangingClicks: record.boardChangingClicks,
          noOpClicks: record.noOpClicks,
          seed: record.seed,
          rngVersion: record.rngVersion,
          boardVersion: record.boardVersion,
          spec,
        });
      }
    }

    const sortNewest = (a, b) => b.endedAt - a.endedAt;
    const inspectableGames = [
      ...inspectableWins.filter((g) => g.spec.level === 'Expert').sort(sortNewest).slice(0, MindMap.RECENT_EXPERT_TRACES),
      ...inspectableLosses.sort(sortNewest).slice(0, MindMap.RECENT_LOSS_TRACES),
      ...inspectableWins.filter((g) => g.spec.level === 'Intermediate').sort(sortNewest).slice(0, 6),
      ...inspectableWins.filter((g) => g.spec.level === 'Beginner').sort(sortNewest).slice(0, 6),
    ];

    self.postMessage({
      mindMap: analyzed.length === 0 ? null : MindMap.summarize(analyzed, expertRecords, analyzedLosses, inspectableGames),
    });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
