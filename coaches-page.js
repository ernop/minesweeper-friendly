'use strict';

// Host runtime for AI Coaching Programs (docs/product/coaches.md,
// docs/implementation/coaches.md). Owns the minesweeper-coaching IndexedDB,
// loads registered program ES modules lazily from coaches/registry.js, and
// runs cross-DB correlation analysis off the main thread in coaches-worker.js.

const COACHES_REGISTRY_URL = './coaches/registry.js?v=20261230-recover-early-chords';
const COACHES_WORKER_URL = 'coaches-worker.js?v=20261228-coaches';

// Game database constants kept equal to storage.js (tested by tests/coaches-game-db-test.js).
const GAME_DB_NAME = 'minesweeper-friendly';
const GAME_RECORD_STORE = 'records';
const GAME_TRACE_STORE = 'traces';
const OLDEST_GAME_DB_VERSION = 8;

let coachingDb = null;
let coachingDbClosedReason = null;
let programs = [];
let activeProgram = null;
let activeCleanup = null;
let activeProgramCssLink = null;
let mountSeq = 0;
let evalWorker = null;
let evalRequestSeq = 0;
const evalPending = new Map();
const eventListeners = new Set();

const byId = (id) => document.getElementById(id);

function showHostError(message) {
  const statusEl = byId('coaches-status');
  statusEl.hidden = false;
  statusEl.className = 'coaches-error';
  statusEl.textContent = message;
}

function setHostStatus(message) {
  const statusEl = byId('coaches-status');
  if (!message) {
    statusEl.hidden = true;
    statusEl.className = '';
    statusEl.textContent = '';
    return;
  }
  statusEl.hidden = false;
  statusEl.className = '';
  statusEl.textContent = message;
}

function openCoachingDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(COACHING_DB_NAME, COACHING_DB_VERSION);
    request.onupgradeneeded = (event) => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains(COACHING_EVENT_STORE)) {
        const store = db.createObjectStore(COACHING_EVENT_STORE, { keyPath: 'id' });
        store.createIndex(COACHING_INDEX_STARTED, 'startedAt', { unique: false });
        store.createIndex(COACHING_INDEX_PROGRAM_TIME, ['programId', 'startedAt'], { unique: false });
        store.createIndex(COACHING_INDEX_PROGRAM_ACTIVITY_TIME, ['programId', 'activityId', 'startedAt'], { unique: false });
      }
      if (!db.objectStoreNames.contains(COACHING_PREF_STORE)) {
        db.createObjectStore(COACHING_PREF_STORE, { keyPath: 'key' });
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        coachingDbClosedReason = 'another tab upgraded the coaching database; reload this page';
        db.close();
        showHostError(coachingDbClosedReason);
      };
      resolve(db);
    };
    request.onerror = () => reject(new Error('coaching database failed to open: ' + request.error));
  });
}

function requireCoachingDb(what) {
  if (coachingDbClosedReason !== null) throw new Error(what + ': ' + coachingDbClosedReason);
  if (coachingDb === null) throw new Error(what + ': coaching database is not open');
  return coachingDb;
}

function openCoachingTransaction(what, storeName, mode) {
  requireCoachingDb(what);
  try {
    return coachingDb.transaction(storeName, mode);
  } catch (error) {
    throw new Error(what + ': ' + (error && error.message ? error.message : String(error)));
  }
}

function putCoachingEvent(eventInput) {
  const record = buildCoachingEvent(eventInput);
  return new Promise((resolve, reject) => {
    const tx = openCoachingTransaction('saving coaching event', COACHING_EVENT_STORE, 'readwrite');
    // Append-only: .add() refuses overwriting an existing immutable event ID.
    tx.objectStore(COACHING_EVENT_STORE).add(record);
    tx.oncomplete = () => {
      updateDbSummary();
      for (const listener of eventListeners) {
        try {
          listener(record);
        } catch (err) {
          setTimeout(() => { throw err; }, 0);
        }
      }
      resolve(record);
    };
    tx.onabort = () => reject(new Error('saving coaching event failed: ' + (tx.error || 'transaction aborted')));
  });
}

function readAllCoachingEvents(filter) {
  return new Promise((resolve, reject) => {
    const tx = openCoachingTransaction('reading coaching events', COACHING_EVENT_STORE, 'readonly');
    const store = tx.objectStore(COACHING_EVENT_STORE);
    let req;
    if (filter && filter.programId && filter.activityId) {
      const idx = store.index(COACHING_INDEX_PROGRAM_ACTIVITY_TIME);
      req = idx.getAll(IDBKeyRange.bound(
        [filter.programId, filter.activityId, -Infinity],
        [filter.programId, filter.activityId, Infinity],
      ));
    } else if (filter && filter.programId) {
      const idx = store.index(COACHING_INDEX_PROGRAM_TIME);
      req = idx.getAll(IDBKeyRange.bound(
        [filter.programId, -Infinity],
        [filter.programId, Infinity],
      ));
    } else {
      req = store.index(COACHING_INDEX_STARTED).getAll();
    }
    tx.oncomplete = () => resolve(req.result || []);
    tx.onabort = () => reject(new Error('reading coaching events failed: ' + (tx.error || 'transaction aborted')));
  });
}

function readCoachingPref(key, defaultValue) {
  return new Promise((resolve, reject) => {
    const tx = openCoachingTransaction('reading coaching preference', COACHING_PREF_STORE, 'readonly');
    const req = tx.objectStore(COACHING_PREF_STORE).get(key);
    tx.oncomplete = () => resolve(req.result !== undefined ? req.result.value : defaultValue);
    tx.onabort = () => reject(new Error('reading preference failed: ' + (tx.error || 'transaction aborted')));
  });
}

function writeCoachingPref(key, value) {
  return new Promise((resolve, reject) => {
    const tx = openCoachingTransaction('saving coaching preference', COACHING_PREF_STORE, 'readwrite');
    tx.objectStore(COACHING_PREF_STORE).put({ key, value, updatedAt: Date.now() });
    tx.oncomplete = () => resolve(value);
    tx.onabort = () => reject(new Error('saving preference failed: ' + (tx.error || 'transaction aborted')));
  });
}

// Probes minesweeper-friendly game DB version without creating or upgrading it.
function probeGameDatabase() {
  return new Promise((resolve, reject) => {
    let existed = true;
    const request = indexedDB.open(GAME_DB_NAME);
    request.onupgradeneeded = (event) => {
      if (event.oldVersion === 0) {
        existed = false;
        event.target.transaction.abort();
      }
    };
    request.onerror = () => {
      if (existed) reject(new Error('game database failed to open: ' + request.error));
      else resolve(null);
    };
    request.onsuccess = () => {
      const gameDb = request.result;
      gameDb.onversionchange = () => gameDb.close();
      const info = {
        name: GAME_DB_NAME,
        version: gameDb.version,
        recordStore: GAME_RECORD_STORE,
        traceStore: GAME_TRACE_STORE,
      };
      gameDb.close();
      if (info.version < OLDEST_GAME_DB_VERSION) {
        reject(new Error('saved games from before 2026-11-23 use retired field names; open the game page once to upgrade'));
        return;
      }
      resolve(info);
    };
  });
}

function ensureEvalWorker() {
  if (evalWorker !== null) return evalWorker;
  evalWorker = new Worker(COACHES_WORKER_URL);
  evalWorker.onmessage = ({ data }) => {
    const pending = evalPending.get(data.requestId);
    if (!pending) return;
    evalPending.delete(data.requestId);
    if (data.type === 'result') pending.resolve(data.report);
    else pending.reject(new Error(data.message || 'coaching evaluation worker failed'));
  };
  evalWorker.onerror = (event) => {
    const msg = 'coaches-worker failed: ' + (event.message || 'worker error');
    for (const pending of evalPending.values()) pending.reject(new Error(msg));
    evalPending.clear();
    evalWorker.terminate();
    evalWorker = null;
  };
  return evalWorker;
}

async function evaluateProgram(programSpec, options) {
  const gameDatabase = await probeGameDatabase();
  const worker = ensureEvalWorker();
  const requestId = ++evalRequestSeq;
  return new Promise((resolve, reject) => {
    evalPending.set(requestId, { resolve, reject });
    worker.postMessage({
      type: 'evaluate',
      requestId,
      gameDatabase,
      programSpec,
      options: options || {},
    });
  });
}

async function updateDbSummary() {
  const el = byId('coaches-db-summary');
  if (!el || coachingDb === null) return;
  const all = await readAllCoachingEvents();
  const mine = activeProgram ? all.filter((e) => e.programId === activeProgram.id) : all;
  el.textContent = mine.length + ' saved events for this program (' + all.length + ' total in DB)';
}

let coachesBoardPrefs = BoardSettings.fromStored(null);

function buildHostApi(programMeta) {
  return Object.freeze({
    program: programMeta,
    boardUI: BoardUI,
    boardPrefs: coachesBoardPrefs,
    recordEvent: (input) => putCoachingEvent({
      ...input,
      programId: programMeta.id,
      programVersion: programMeta.version,
    }),
    listEvents: (activityId) => readAllCoachingEvents(
      activityId ? { programId: programMeta.id, activityId } : { programId: programMeta.id },
    ),
    listAllEvents: () => readAllCoachingEvents(),
    evaluateProgram: (programSpec, options) => evaluateProgram(programSpec, options),
    getPreference: (key, defaultValue) => readCoachingPref(programMeta.id + ':' + key, defaultValue),
    setPreference: (key, value) => writeCoachingPref(programMeta.id + ':' + key, value),
    onEventRecorded: (fn) => {
      eventListeners.add(fn);
      return () => eventListeners.delete(fn);
    },
    launchExpertUrl: 'index.html',
  });
}

function setProgramStylesheet(href) {
  if (activeProgramCssLink !== null) {
    activeProgramCssLink.remove();
    activeProgramCssLink = null;
  }
  if (!href) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.onload = () => resolve();
    link.onerror = () => reject(new Error('failed to load program stylesheet: ' + href));
    document.head.appendChild(link);
    activeProgramCssLink = link;
  });
}

async function mountProgram(programMeta) {
  const seq = ++mountSeq;
  if (activeCleanup !== null) {
    activeCleanup();
    activeCleanup = null;
  }
  activeProgram = programMeta;
  const mountEl = byId('coaches-program-mount');
  mountEl.innerHTML = '';
  setHostStatus('Loading ' + programMeta.title + '\u2026');
  byId('coaches-program-meta').textContent =
    programMeta.model + ' \u00b7 ' + programMeta.date + ' \u00b7 v' + programMeta.version +
    ' \u00b7 Focus: ' + programMeta.targetFocus;

  await setProgramStylesheet(programMeta.css);
  if (seq !== mountSeq) return;
  const mod = await import('./' + programMeta.entry);
  if (seq !== mountSeq) return;
  if (typeof mod.mount !== 'function') {
    throw new Error('coaching program ' + programMeta.id + ' does not export mount(container, host)');
  }
  const cleanup = await mod.mount(mountEl, buildHostApi(programMeta));
  if (seq !== mountSeq) {
    if (typeof cleanup === 'function') cleanup();
    return;
  }
  activeCleanup = typeof cleanup === 'function' ? cleanup : null;
  setHostStatus('');
  await updateDbSummary();
  if (seq !== mountSeq) return;
  await writeCoachingPref('host:lastProgramId', programMeta.id);
  if (seq !== mountSeq) return;

  const url = new URL(location.href);
  url.searchParams.set('program', programMeta.id);
  history.replaceState(null, '', url.toString());
}

async function exportCoachingJson() {
  const events = await readAllCoachingEvents();
  const payload = {
    format: 'minesweeper-coaching-export',
    schemaVersion: COACHING_EVENT_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    eventCount: events.length,
    events,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'minesweeper-coaching-events-' + new Date().toISOString().slice(0, 10) + '.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

async function initCoachesPage() {
  const [db, loadedPrefs] = await Promise.all([openCoachingDatabase(), BoardSettings.readExisting()]);
  coachingDb = db;
  coachesBoardPrefs = loadedPrefs;
  BoardUI.applyLook(document.documentElement, coachesBoardPrefs);
  const registryMod = await import(COACHES_REGISTRY_URL);
  programs = Array.isArray(registryMod.COACH_PROGRAMS) ? registryMod.COACH_PROGRAMS : [];
  if (programs.length === 0) {
    setHostStatus('No coaching programs are registered yet.');
    return;
  }

  const selectEl = byId('coaches-program-select');
  selectEl.innerHTML = '';
  for (const prog of programs) {
    const opt = document.createElement('option');
    opt.value = prog.id;
    opt.textContent = prog.date + ' \u2014 ' + prog.title;
    selectEl.appendChild(opt);
  }

  byId('coaches-export-btn').addEventListener('click', () => {
    exportCoachingJson().catch((err) => showHostError(err.message));
  });

  selectEl.addEventListener('change', () => {
    const chosen = programs.find((p) => p.id === selectEl.value);
    if (chosen) mountProgram(chosen).catch((err) => showHostError(err.message));
  });

  const urlProgram = new URLSearchParams(location.search).get('program');
  const savedProgram = await readCoachingPref('host:lastProgramId', null);
  const initial = programs.find((p) => p.id === urlProgram)
    || programs.find((p) => p.id === savedProgram)
    || programs[0];
  selectEl.value = initial.id;
  await mountProgram(initial);
}

initCoachesPage().catch((err) => {
  showHostError('Failed to start AI Coaches: ' + (err && err.message ? err.message : String(err)));
  throw err;
});
