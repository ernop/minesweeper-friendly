'use strict';

//-------PERSISTENT STORAGE (one IndexedDB database: userdata, records, traces, self-checks, play spans)-------

// Moved out of minesweeper.js on 2026-08-23 so settings.html opens the
// same database through the same code (upgrade path included) instead of
// duplicating it. All storage moved from localStorage into IndexedDB on
// 2026-08-20. One database holds five stores: 'userdata' (settings,
// rankavg sorts, player states, trial, play limits — one entry per kind),
// 'records' (one entry per finished game, keyed [history key, endedAt];
// since 2026-09-26), 'traces' (see game/input-trace.js), 'selfChecks' (one
// record per self-check, see self-check-page.js; since 2026-09-26), and
// 'playSpans' (one entry per board put into play, see play-limits.js; since
// 2026-10-12).
// Userdata and records are RAM-first: each page reads what it needs into
// RAM once at startup and all reads work on RAM synchronously. A userdata
// write is an operation on the stored value (updateUserdata), never this
// page's RAM copy written over it, because another open tab or a page
// restored from the back-forward cache may have stored newer data since
// this page read it. Likewise a change to a saved game record (new
// measurements, normalization) is applied to the stored record
// (updateGameRecords), and a game's completion likewise
// (storeCompletedGame). Only records new to the store are put whole: a
// finished game (storeGame) and an imported one where none is stored
// (addGameRecords). IndexedDB structured-clones a value at put() time, so
// RAM mutations after the call cannot race it.
// Every transaction reports failure from onabort, which fires for a failed
// request and for a failed commit alike.
//
// Each page defines two globals that this file calls late-bound:
//   userdataReady()      — the database is open; read what you need.
//   storageFailure(what) — announce the failure where the player can see
//                          it, and throw.

const DB_NAME = 'minesweeper-friendly';
const TRACE_STORE = 'traces';
const TRACE_BOARD_INDEX = 'boardsByModeAndSize';
const USERDATA_STORE = 'userdata';
const USERDATA_KINDS = ['settings', 'rankavgSort', 'states', 'trial', 'playLimits', 'playLimitPenalty', 'mentationFeedback'];
const RECORD_STORE = 'records';
// Self-checks accumulate for decades, so each is its own record rather than
// part of one userdata value rewritten on every save.
const SELF_CHECK_STORE = 'selfChecks';
// One entry per board put into play, finished or not (see play-limits.js).
// Each tab writes only its own boards' entries, so two open game tabs add
// up their play instead of overwriting each other's. Keyed by a random id,
// as two tabs can start boards in the same millisecond; the start time is
// an index.
const PLAY_SPAN_STORE = 'playSpans';
const PLAY_SPAN_START_INDEX = 'startedAt';

// A new play span's key. getRandomValues works on the LAN origin, which is
// not a secure context (randomUUID needs one).
function newPlaySpanId() {
  return Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => n.toString(16).padStart(8, '0')).join('');
}

let db = null;
// Set once the database is closed for another tab's upgrade: nothing more
// can be read or saved until this page reloads, and pages say so.
let databaseClosedReason = null;

// Fails loudly before opening a transaction when the database never opened
// or was closed (another tab's upgrade, or the browser), instead of throwing
// a raw InvalidStateError.
function requireOpenDatabase(what) {
  const failure = closedDatabaseFailure(what);
  if (failure !== null) storageFailure(failure);
}

function closedDatabaseFailure(what) {
  if (db === null) return what + ': database is not open';
  if (databaseClosedReason !== null) return what + ': ' + databaseClosedReason;
  return null;
}

// Every transaction on this database starts here (tests/storage-transaction-test.js).
// The browser can be closing the connection before its close event arrives
// (site data cleared, a storage failure); creating a transaction then
// throws, and that failure is reported like any other, onFailed(message)
// first.
function storageTransaction(what, storeNames, mode = 'readonly', onFailed = undefined) {
  let failure = closedDatabaseFailure(what);
  if (failure === null) {
    try {
      return db.transaction(storeNames, mode);
    } catch (error) {
      failure = what + ': ' + error + '; reload this page';
    }
  }
  if (onFailed !== undefined) onFailed(failure);
  storageFailure(failure);
}

function transactionAbortError(tx) {
  return tx.error || 'transaction aborted';
}

// Where each preference kind lived before 2026-08-20. The version-2 upgrade
// below carries them over exactly once (the upgrade only ever runs once per
// origin); deletable once every player's origin has upgraded.
const LEGACY_LOCALSTORAGE_KEYS = {
  settings: 'minesweeper-friendly.settings',
  rankavgSort: 'minesweeper-friendly.rankavgSort',
  states: 'minesweeper-friendly.states',
};

// Game records in a database below version 8 use field names retired on
// 2026-10-27 and 2026-11-23 (clicks, justice, ...), and the upgrade that
// renamed them is gone; history still in localStorage (from before
// 2026-08-20) is older yet. Either is refused and left untouched, so an
// earlier build can still convert it and nothing reads it under the wrong
// names. problems-page.js holds the same minimum version.
const OLDEST_DB_VERSION = 8;
const LEGACY_LOCALSTORAGE_HISTORY_KEY = 'minesweeper-friendly.history';
const RETIRED_DATABASE_FAILURE = 'saved games from before 2026-11-23 use field names this version no longer converts; they were left unopened and unchanged';
const LEGACY_HISTORY_FAILURE = 'saved games from before 2026-08-20, kept in this browser\'s older storage, are no longer converted by this version; they were left where they are';
let refusedOpenFailure = null;

const dbRequest = indexedDB.open(DB_NAME, 9);
dbRequest.onupgradeneeded = (event) => {
  if (event.oldVersion > 0 && event.oldVersion < OLDEST_DB_VERSION) refusedOpenFailure = RETIRED_DATABASE_FAILURE;
  if (event.oldVersion === 0 && localStorage.getItem(LEGACY_LOCALSTORAGE_HISTORY_KEY) !== null) {
    refusedOpenFailure = LEGACY_HISTORY_FAILURE;
  }
  if (refusedOpenFailure !== null) {
    event.target.transaction.abort();
    return;
  }
  // Every older database was refused above, so each step below runs either
  // on a new database (version 0) or, for version 9 alone, on version 8.
  const upgraded = event.target.result;
  if (event.oldVersion < 1) upgraded.createObjectStore(TRACE_STORE, { keyPath: 'endedAt' });
  if (event.oldVersion < 2) {
    const store = upgraded.createObjectStore(USERDATA_STORE);
    const moved = [];
    for (const [kind, storageKey] of Object.entries(LEGACY_LOCALSTORAGE_KEYS)) {
      const raw = localStorage.getItem(storageKey);
      if (raw === null) continue;
      store.put(JSON.parse(raw), kind);
      moved.push(storageKey);
    }
    // The old keys disappear only after the carried-over data is committed.
    event.target.transaction.addEventListener('complete', () => {
      for (const storageKey of moved) localStorage.removeItem(storageKey);
    });
  }
  if (event.oldVersion < 3) {
    // Index the source itself: absent final boards have no index entry, and
    // restored/replaced traces update it atomically without skip markers.
    event.target.transaction.objectStore(TRACE_STORE)
      .createIndex(TRACE_BOARD_INDEX, ['mode', 'finalBoard.cells.length']);
  }
  if (event.oldVersion < 5) {
    upgraded.createObjectStore(RECORD_STORE);
    upgraded.createObjectStore(SELF_CHECK_STORE, { keyPath: 'startedAt' });
  }
  if (event.oldVersion < 6) upgraded.createObjectStore(PLAY_SPAN_STORE, { keyPath: 'startedAt' });
  if (event.oldVersion < 9) {
    // Spans were keyed by startedAt, so a second board started in the same
    // millisecond (tabs dealing boards that reopened at the play day's start
    // off one timer) replaced the first's span. The spans move to a store
    // keyed by id inside this upgrade, so none is lost or seen twice.
    const spans = event.target.transaction.objectStore(PLAY_SPAN_STORE).getAll();
    spans.onsuccess = () => {
      upgraded.deleteObjectStore(PLAY_SPAN_STORE);
      const store = upgraded.createObjectStore(PLAY_SPAN_STORE, { keyPath: 'id' });
      store.createIndex(PLAY_SPAN_START_INDEX, 'startedAt');
      for (const span of spans.result) store.add({ id: newPlaySpanId(), ...span });
    };
  }
};
// The open can complete between this script and the page's own script
// (the open races the network fetch of the later deferred scripts). During
// deferred execution readyState is already "interactive", so the callback's
// existence — not readyState — is the exact signal that the page client has
// finished declaring its startup path. DOMContentLoaded supplies the second
// check when the database wins that race.
let readyAnnounced = false;
let pendingStorageOpenFailure = null;
// Set once the page has shown an open failure. Only a blocked upgrade can
// still open afterwards (when the other tab closes), so the error bar drops
// its line and a page's userdataReady clears its notice when this is set.
let storageOpenFailureShown = false;
const BLOCKED_UPGRADE_FAILURE = 'database update blocked; close the other tabs of this site and reload this page';
function maybeAnnounceReady() {
  if (pendingStorageOpenFailure !== null && typeof storageFailure === 'function') {
    const failure = pendingStorageOpenFailure;
    pendingStorageOpenFailure = null;
    storageOpenFailureShown = true;
    storageFailure(failure);
  }
  if (readyAnnounced || db === null || typeof userdataReady !== 'function') return;
  readyAnnounced = true;
  userdataReady();
}

function reportStorageOpenFailure(what) {
  // Open/blocked events can beat the deferred script that owns the visible
  // error surface, just as a successful open can beat userdataReady.
  pendingStorageOpenFailure = what;
  maybeAnnounceReady();
}

dbRequest.onsuccess = (event) => {
  db = event.target.result;
  pendingStorageOpenFailure = null;
  if (storageOpenFailureShown) withdrawPageError(BLOCKED_UPGRADE_FAILURE);
  db.onversionchange = () => {
    db.close();
    databaseClosedReason = 'database changed in another tab; reload this page';
    storageFailure(databaseClosedReason);
  };
  // The browser closed the connection itself (site data cleared, or a
  // storage failure): it aborts the open transactions first, then fires
  // close. Like an upgrade, nothing can be read or saved until a reload, so
  // no abort handler may start another transaction (it would throw before
  // this event arrives).
  db.onclose = () => {
    databaseClosedReason = 'the browser closed the saved-game database (site data cleared or a storage failure); reload this page';
    storageFailure(databaseClosedReason);
  };
  // Browsers may evict a site's storage under disk pressure unless it is
  // persistent. The browser decides (Chrome from site engagement, Firefox by
  // asking); the settings page shows the answer. Plain-HTTP LAN origins are
  // not secure contexts, so navigator.storage is absent there.
  if (navigator.storage && typeof navigator.storage.persist === 'function') {
    navigator.storage.persist().catch((error) => storageFailure('persistent storage request failed: ' + error.message));
  }
  maybeAnnounceReady();
};
dbRequest.onerror = () => reportStorageOpenFailure(refusedOpenFailure
  ?? 'database failed to open: ' + dbRequest.error + '; reload this page');
dbRequest.onblocked = () => reportStorageOpenFailure(BLOCKED_UPGRADE_FAILURE);

document.addEventListener('DOMContentLoaded', maybeAnnounceReady);

// Each preference is its own userdata entry, keyed ['settings', field],
// and each member of a preference made of independent choices (open
// panels, shown columns, drafts) is its own entry, keyed ['settings',
// field, member]. A settings save puts only the changed entries and
// commits at once: it never reads first (an edit just before navigating
// away is kept) and never touches an entry another tab saved. Preferences
// saved before 2026-12-14 sit in the one 'settings' entry until
// moveLegacySettings splits it; until then these entries override it
// (BACKLOG.md, "Single settings entry").
function settingsEntryKeys() {
  return IDBKeyRange.bound(['settings'], ['settings', []], true, true);
}

// Reads every userdata kind and hands them over as one object, settings
// with their entries applied: keys sort a field's entry before its
// members', so a member entry overrides that member of the field. An
// absent kind arrives as undefined — a player who never stored it, not an
// error. onFailed(message), when given, runs just before storageFailure.
function readAllUserdata(onLoaded, onFailed = undefined) {
  const tx = storageTransaction('userdata load failed', USERDATA_STORE, 'readonly', onFailed);
  tx.onabort = () => {
    const failure = 'userdata load failed: ' + transactionAbortError(tx);
    if (onFailed !== undefined) onFailed(failure);
    storageFailure(failure);
  };
  const store = tx.objectStore(USERDATA_STORE);
  const got = {};
  for (const kind of USERDATA_KINDS) {
    const request = store.get(kind);
    request.onsuccess = () => { got[kind] = request.result; };
  }
  const entryKeys = store.getAllKeys(settingsEntryKeys());
  const entryValues = store.getAll(settingsEntryKeys());
  tx.oncomplete = () => {
    if (entryKeys.result.length > 0) {
      const settings = { ...got.settings };
      entryKeys.result.forEach(([, field, member], i) => {
        const value = entryValues.result[i];
        if (member === undefined) {
          settings[field] = value;
          return;
        }
        const base = settings[field];
        settings[field] = { ...(base !== null && typeof base === 'object' && !Array.isArray(base) ? base : {}), [member]: value };
      });
      got.settings = settings;
    }
    onLoaded(got);
  };
}

// Saves settings entries, each [path, value] with path [field] or [field,
// member], and commits at once; an undefined value deletes the entry.
// onStored runs once they are stored; onFailed runs just before the failure
// is reported (storageFailure), so the page can keep what did not reach the
// store and know which save the report belongs to.
function persistSettingsEntries(entries, onStored, onFailed) {
  const tx = storageTransaction('settings not saved', USERDATA_STORE, 'readwrite', onFailed);
  tx.oncomplete = () => onStored();
  tx.onabort = () => {
    onFailed();
    storageFailure('settings save failed: ' + transactionAbortError(tx) + '; change a setting to save again, or reload this page');
  };
  try {
    const store = tx.objectStore(USERDATA_STORE);
    for (const [path, value] of entries) {
      if (value === undefined) store.delete(['settings', ...path]);
      else store.put(value, ['settings', ...path]);
    }
    tx.commit();
  } catch (failure) {
    tx.oncomplete = null;
    tx.onabort = null;
    try { tx.abort(); } finally {
      onFailed();
      storageFailure('settings save failed: ' + failure.message + '; change a setting to save again, or reload this page');
    }
  }
}

// Reads one saved game record by its [history key, endedAt] key. Startup
// uses it to restore a saved finished board without waiting for the full
// history scan.
function readGameRecord(historyKey, endedAt, onLoaded) {
  const tx = storageTransaction('game record load failed', RECORD_STORE);
  tx.onabort = () => storageFailure('game record load failed: ' + transactionAbortError(tx));
  const request = tx.objectStore(RECORD_STORE).get([historyKey, endedAt]);
  tx.oncomplete = () => onLoaded(request.result);
}

// Reads every saved game record into the RAM history shape: history key to
// records in play order. Keys sort by history key and then endedAt, so each
// list arrives chronological. Reads in batches of 100 with a macrotask yield
// between batches so deserializing tens of thousands of records in the
// background never freezes an active board on the main thread.
const RECORD_READ_BATCH = 100;
function readGameRecords(onLoaded) {
  const history = {};
  let after = null;
  function readBatch() {
    const tx = storageTransaction('game history load failed', RECORD_STORE);
    tx.onabort = () => storageFailure('game history load failed: ' + transactionAbortError(tx));
    const store = tx.objectStore(RECORD_STORE);
    const range = after === null ? undefined : IDBKeyRange.lowerBound(after, true);
    const keys = store.getAllKeys(range, RECORD_READ_BATCH);
    const records = store.getAll(range, RECORD_READ_BATCH);
    tx.oncomplete = () => {
      keys.result.forEach(([historyKey], i) => {
        if (!Object.hasOwn(history, historyKey)) history[historyKey] = [];
        history[historyKey].push(records.result[i]);
      });
      if (keys.result.length < RECORD_READ_BATCH) {
        onLoaded(history);
        return;
      }
      after = keys.result[keys.result.length - 1];
      setTimeout(readBatch, 0);
    };
  }
  readBatch();
}

// Adds imported game records ([history key, record]) in one transaction,
// each only where no record is stored: another tab may have stored the same
// game since this page read the history, with measurements the import
// lacks. onStored gets the entries added and the stored records kept, both
// as [history key, record].
function addGameRecords(entries, onStored) {
  const tx = storageTransaction('games not imported', RECORD_STORE, 'readwrite');
  const added = [];
  const kept = [];
  tx.oncomplete = () => onStored(added, kept);
  tx.onabort = () => storageFailure('game import failed: ' + transactionAbortError(tx));
  try {
    const store = tx.objectStore(RECORD_STORE);
    for (const [historyKey, record] of entries) {
      const request = store.get([historyKey, record.endedAt]);
      request.onsuccess = () => {
        if (request.result !== undefined) {
          kept.push([historyKey, request.result]);
          return;
        }
        store.put(record, [historyKey, record.endedAt]);
        added.push([historyKey, record]);
      };
    }
  } catch (failure) {
    tx.oncomplete = null;
    tx.onabort = null;
    try { tx.abort(); } finally {
      storageFailure('game import failed: ' + failure.message);
    }
  }
}

// Reads recent play spans (started at or after sinceMs) and stored replay
// calibration feedback in one readonly transaction for recent-games export.
function readRecentExportContext(sinceMs, onLoaded, onAborted = undefined) {
  const tx = storageTransaction('recent games export failed', [PLAY_SPAN_STORE, USERDATA_STORE], 'readonly', onAborted);
  tx.onabort = () => {
    const reason = 'recent games export failed: ' + transactionAbortError(tx);
    if (onAborted !== undefined) onAborted(reason);
    storageFailure(reason);
  };
  const spans = tx.objectStore(PLAY_SPAN_STORE).index(PLAY_SPAN_START_INDEX).getAll(IDBKeyRange.lowerBound(sinceMs));
  const feedback = tx.objectStore(USERDATA_STORE).get('mentationFeedback');
  tx.oncomplete = () => onLoaded(spans.result, feedback.result);
}

// Reads one batch of stored traces by endedAt key in one readonly transaction,
// returning them in key order (undefined where a game has no saved trace).
function readStoredTracesBatch(endedAts, onLoaded, onAborted = undefined) {
  const tx = storageTransaction('recent games export failed', TRACE_STORE, 'readonly', onAborted);
  tx.onabort = () => {
    const reason = 'recent games export failed: ' + transactionAbortError(tx);
    if (onAborted !== undefined) onAborted(reason);
    storageFailure(reason);
  };
  const store = tx.objectStore(TRACE_STORE);
  const requests = endedAts.map((endedAt) => store.get(endedAt));
  tx.oncomplete = () => onLoaded(requests.map((request) => request.result));
}

// Adds one batch of imported game records, traces, and play spans in one
// readwrite transaction, never overwriting an already-stored record or trace
// and replacing a stored play span only when shouldReplaceSpan(stored, span)
// holds. Callers pass distinct keys within a batch.
function importRecentBatch(records, traces, spans, shouldReplaceSpan, onStored, onAborted = undefined) {
  const tx = storageTransaction('games not imported', [RECORD_STORE, TRACE_STORE, PLAY_SPAN_STORE], 'readwrite', onAborted);
  const addedRecords = [];
  const keptRecords = [];
  const addedTraces = [];
  const keptTraces = [];
  const addedSpans = [];
  const keptSpans = [];
  tx.oncomplete = () => onStored({ addedRecords, keptRecords, addedTraces, keptTraces, addedSpans, keptSpans });
  tx.onabort = () => {
    const reason = 'game import failed: ' + transactionAbortError(tx);
    if (onAborted !== undefined) onAborted(reason);
    storageFailure(reason);
  };
  try {
    const recordStore = tx.objectStore(RECORD_STORE);
    const traceStore = tx.objectStore(TRACE_STORE);
    const spanStore = tx.objectStore(PLAY_SPAN_STORE);
    for (const [historyKey, record] of records) {
      const request = recordStore.get([historyKey, record.endedAt]);
      request.onsuccess = () => {
        if (request.result !== undefined) {
          keptRecords.push([historyKey, request.result]);
          return;
        }
        recordStore.put(record, [historyKey, record.endedAt]);
        addedRecords.push([historyKey, record]);
      };
    }
    for (const trace of traces) {
      const request = traceStore.get(trace.endedAt);
      request.onsuccess = () => {
        if (request.result !== undefined) {
          keptTraces.push(request.result.endedAt);
          return;
        }
        traceStore.put(trace);
        addedTraces.push(trace.endedAt);
      };
    }
    for (const span of spans) {
      const request = spanStore.get(span.id);
      request.onsuccess = () => {
        if (request.result !== undefined && !shouldReplaceSpan(request.result, span)) {
          keptSpans.push(request.result);
          return;
        }
        spanStore.put(span);
        addedSpans.push(span);
      };
    }
  } catch (failure) {
    tx.oncomplete = null;
    tx.onabort = null;
    const reason = 'game import failed: ' + failure.message;
    try { tx.abort(); } finally {
      if (onAborted !== undefined) onAborted(reason);
      storageFailure(reason);
    }
  }
}

// Rewrites saved game records in one transaction from what is stored at
// that moment, never this page's copy, because another open tab may have
// added measurements to the same record since this page read it. Each
// update is [historyKey, endedAt, change]; change(stored) returns the
// record to put back. onStored runs once committed; onAborted(reason),
// when given, runs just before storageFailure reports any failure: the
// transaction not opening, a setup throw, or an abort. The first two throw
// from this call, after onAborted.
function updateGameRecords(updates, onStored = undefined, onAborted = undefined) {
  const tx = storageTransaction('game records not saved', RECORD_STORE, 'readwrite', onAborted);
  if (onStored !== undefined) tx.oncomplete = () => onStored();
  tx.onabort = () => {
    const reason = 'game record update failed: ' + transactionAbortError(tx);
    if (onAborted !== undefined) onAborted(reason);
    storageFailure(reason);
  };
  try {
    const store = tx.objectStore(RECORD_STORE);
    for (const [historyKey, endedAt, change] of updates) {
      const request = store.get([historyKey, endedAt]);
      request.onsuccess = () => {
        if (request.result === undefined) throw new Error('game record ' + historyKey + ' ' + endedAt + ' is not stored');
        store.put(change(request.result), [historyKey, endedAt]);
      };
    }
  } catch (failure) {
    tx.oncomplete = null;
    tx.onabort = null;
    const reason = 'game record update failed: ' + failure.message;
    try { tx.abort(); } finally {
      if (onAborted !== undefined) onAborted(reason);
      storageFailure(reason);
    }
  }
}

function updateGameRecord(historyKey, endedAt, change, onStored = undefined, onAborted = undefined) {
  updateGameRecords([[historyKey, endedAt, change]], onStored, onAborted);
}

// Moves saved game records off legacy history keys in one transaction.
// Each move is [fromKey, toKey, endedAt, change]: change(stored) goes under
// toKey unless a record is stored there already (it is newer and stays),
// and the entry under fromKey is deleted. Another tab opening at the same
// time may have moved it already; then there is nothing to move.
function moveGameRecords(moves) {
  const tx = storageTransaction('game records not moved', RECORD_STORE, 'readwrite');
  tx.onabort = () => storageFailure('game record move failed: ' + transactionAbortError(tx));
  try {
    const store = tx.objectStore(RECORD_STORE);
    for (const [fromKey, toKey, endedAt, change] of moves) {
      const source = store.get([fromKey, endedAt]);
      const destination = store.get([toKey, endedAt]);
      destination.onsuccess = () => {
        if (source.result === undefined) return;
        if (destination.result === undefined) store.put(change(source.result), [toKey, endedAt]);
        store.delete([fromKey, endedAt]);
      };
    }
  } catch (failure) {
    tx.onabort = null;
    try { tx.abort(); } finally {
      storageFailure('game record move failed: ' + failure.message);
    }
  }
}

// Reads every play span: the game page counts abandoned boards over the
// session and lifetime as well as today's use. A span is a few numbers, so
// all of them stay in RAM as the scalar records do.
// Persists one play span; a later call for the same board replaces it.
// onStored runs once it is stored.
function persistPlaySpan(span, onStored) {
  const tx = storageTransaction('play time not saved', PLAY_SPAN_STORE, 'readwrite');
  tx.oncomplete = () => onStored();
  tx.onabort = () => storageFailure('play time save failed: ' + transactionAbortError(tx));
  try {
    tx.objectStore(PLAY_SPAN_STORE).put(span);
    tx.commit();
  } catch (failure) {
    tx.oncomplete = null;
    tx.onabort = null;
    try { tx.abort(); } finally {
      storageFailure('play time save failed: ' + failure.message);
    }
  }
}

const PLAY_LIMIT_KINDS_STORED = ['playLimits', 'playLimitPenalty'];

// The stored daily limits and penalty with the play spans that started at
// or after spansFrom (every span when it is null), read in one transaction.
// Returns the transaction, so a caller can tell its own read's failure from
// others'.
function readPlayLimitState(spansFrom, onLoaded) {
  const tx = storageTransaction('daily limits load failed', [USERDATA_STORE, PLAY_SPAN_STORE]);
  tx.onabort = () => storageFailure('daily limits load failed: ' + transactionAbortError(tx) + '; reload this page');
  const requests = PLAY_LIMIT_KINDS_STORED.map((kind) => tx.objectStore(USERDATA_STORE).get(kind));
  const range = spansFrom === null ? null : IDBKeyRange.lowerBound(spansFrom);
  const spans = tx.objectStore(PLAY_SPAN_STORE).index(PLAY_SPAN_START_INDEX).getAll(range);
  tx.oncomplete = () => onLoaded(
    Object.fromEntries(PLAY_LIMIT_KINDS_STORED.map((kind, i) => [kind, requests[i].result])), spans.result);
  return tx;
}

// Applies change to the stored daily limits and penalty, given the play
// spans stored since spansFrom, in one readwrite transaction over both
// stores: a game tab's span write commits wholly before it or after it, so
// a lock checked here counts every board stored when the change applies,
// whatever broadcasts reached this page. change(stored, spans) gets
// { playLimits, playLimitPenalty } and returns the kinds to write;
// onStored gets what the store then holds. Returns the transaction, as
// readPlayLimitState does.
function updatePlayLimitKinds(spansFrom, change, onStored) {
  const tx = storageTransaction('daily limits not saved', [USERDATA_STORE, PLAY_SPAN_STORE], 'readwrite');
  let stored;
  tx.oncomplete = () => onStored(stored);
  tx.onabort = () => storageFailure('daily limits save failed: ' + transactionAbortError(tx) + '; try again, or reload this page');
  try {
    const store = tx.objectStore(USERDATA_STORE);
    const requests = PLAY_LIMIT_KINDS_STORED.map((kind) => store.get(kind));
    const spans = tx.objectStore(PLAY_SPAN_STORE).index(PLAY_SPAN_START_INDEX).getAll(IDBKeyRange.lowerBound(spansFrom));
    // Requests complete in order, so every read is done when the last one is.
    spans.onsuccess = () => {
      stored = Object.fromEntries(PLAY_LIMIT_KINDS_STORED.map((kind, i) => [kind, requests[i].result]));
      for (const [kind, value] of Object.entries(change(stored, spans.result))) {
        if (!PLAY_LIMIT_KINDS_STORED.includes(kind)) throw new Error('userdata ' + kind + ' written as a daily limit');
        store.put(value, kind);
        stored[kind] = value;
      }
      tx.commit();
    };
  } catch (failure) {
    tx.oncomplete = null;
    tx.onabort = null;
    try { tx.abort(); } finally {
      storageFailure('daily limits save failed: ' + failure.message + '; try again, or reload this page');
    }
  }
  return tx;
}

// Applies change to the stored values of some userdata kinds in one
// readwrite transaction. IndexedDB runs readwrite transactions on a store
// one at a time across every tab, so nothing another tab stored after this
// page read those kinds is lost, and a check change makes against one kind
// still holds when it writes another. change(stored) gets { kind: stored
// value } (undefined when absent) and returns { kind: value } for the kinds
// to write; it must not read this page's RAM copies of them. onStored gets
// { kind: value } of what the store now holds, once committed. onFailed,
// when given, runs just before a failure is reported (storageFailure), so
// the page knows which save the report belongs to.
function updateUserdataKinds(kinds, change, onStored, onFailed) {
  const tx = storageTransaction(kinds.join(', ') + ' not saved', USERDATA_STORE, 'readwrite', onFailed);
  let stored;
  tx.oncomplete = () => onStored(stored);
  tx.onabort = () => {
    if (onFailed !== undefined) onFailed();
    storageFailure(kinds.join(', ') + ' save failed: ' + transactionAbortError(tx));
  };
  try {
    const store = tx.objectStore(USERDATA_STORE);
    const requests = kinds.map((kind) => store.get(kind));
    // Requests complete in order, so every read is done when the last one is.
    requests[requests.length - 1].onsuccess = () => {
      stored = Object.fromEntries(kinds.map((kind, i) => [kind, requests[i].result]));
      const writes = change(stored);
      for (const [kind, value] of Object.entries(writes)) {
        if (!kinds.includes(kind)) throw new Error('userdata ' + kind + ' written without being read');
        store.put(value, kind);
        stored[kind] = value;
      }
      // Commit now, so an edit just before navigating away is not lost.
      tx.commit();
    };
  } catch (failure) {
    tx.oncomplete = null;
    tx.onabort = null;
    try { tx.abort(); } finally {
      if (onFailed !== undefined) onFailed();
      storageFailure(kinds.join(', ') + ' save failed: ' + failure.message);
    }
  }
}

// Saves kind's new value as one move of a state that open tabs share: the
// move out of `from` (a string naming the stored state this page last saw)
// is claimed by adding the key ['transition', kind, from], which fails if
// a page has already moved the state on from there; then nothing is written
// and onTaken gets what is stored. No read comes first, which keeps the
// transaction short, so a save made just before a reload may finish before
// the page is discarded (nothing guarantees it). Claims are kept: a page
// restored by the back button may still hold any earlier state.
//
// A page's claims of one kind form a chain, because a later move starts
// from a state only the earlier claim stores: moves made in the same task
// (a game's result, then the end of the trial) are one claim from the first
// move's `from`, sent once the task's code has run (so the state between
// them, never stored, is never claimed); a move made while a claim is in flight waits
// for it and is dropped with it if it is refused. From a refusal until
// onTaken has the stored state, moves start from the refused state and are
// dropped (onTaken's own moves start from the stored state and go on). A
// failed save leaves this page's state unstored, so every later move of
// that kind is a storage failure until the page reloads, and so is a
// transaction that cannot be made (a connection closed for another tab's
// upgrade). A discarded page's unfinished transactions are aborted, even
// those made in pagehide (IndexedDB closes its connections by force), so a
// move whose claim is unfinished or still waiting when the page is closed
// or reloaded is lost, as if made a moment later.
const claimChains = new Map();

function claimUserdata(kind, from, value, onStored, onTaken) {
  if (!claimChains.has(kind)) claimChains.set(kind, { state: 'idle', next: null });
  const chain = claimChains.get(kind);
  if (chain.state === 'failed') storageFailure(kind + ' not saved: an earlier save failed; reload the page');
  if (chain.state === 'resyncing') return;
  const scheduled = chain.next !== null;
  chain.next = { from: scheduled ? chain.next.from : from, value, onStored, onTaken };
  if (!scheduled && chain.state === 'idle') queueMicrotask(() => sendClaim(kind, chain));
}

function failClaims(kind, chain, what) {
  chain.state = 'failed';
  storageFailure(kind + ' ' + what);
}

// No commit() call: Firefox then commits the put even when the add fails
// (tests/stored-writes-browser-check.js).
function sendClaim(kind, chain) {
  const { from, value, onStored, onTaken } = chain.next;
  chain.next = null;
  if (db === null) failClaims(kind, chain, 'not saved: database is not open');
  if (databaseClosedReason !== null) failClaims(kind, chain, 'not saved: ' + databaseClosedReason);
  chain.state = 'sending';
  let tx;
  try {
    tx = db.transaction(USERDATA_STORE, 'readwrite');
    const store = tx.objectStore(USERDATA_STORE);
    store.add(true, ['transition', kind, from]);
    store.put(value, kind);
  } catch (error) {
    // A request already queued (the claim's add) must not commit alone.
    try {
      if (tx !== undefined) tx.abort();
    } finally {
      failClaims(kind, chain, 'save failed: ' + error);
    }
  }
  tx.oncomplete = () => {
    chain.state = 'idle';
    onStored();
    if (chain.next !== null) sendClaim(kind, chain);
  };
  tx.onabort = () => {
    // Moves waiting on this one start from a state that was not stored.
    chain.next = null;
    if (tx.error === null || tx.error.name !== 'ConstraintError') {
      failClaims(kind, chain, 'save failed: ' + transactionAbortError(tx));
    }
    chain.state = 'resyncing';
    if (databaseClosedReason !== null) failClaims(kind, chain, 'load failed: ' + databaseClosedReason);
    try {
      const read = db.transaction(USERDATA_STORE);
      const request = read.objectStore(USERDATA_STORE).get(kind);
      read.oncomplete = () => {
        chain.state = 'idle';
        onTaken(request.result);
      };
      read.onabort = () => failClaims(kind, chain, 'load failed: ' + transactionAbortError(read));
    } catch (error) {
      failClaims(kind, chain, 'load failed: ' + error);
    }
  };
}

// updateUserdataKinds for one kind: change(stored) returns the value to
// store, or the stored value itself to store nothing; onStored(value).
function updateUserdata(kind, change, onStored, onFailed) {
  updateUserdataKinds([kind], (stored) => {
    const value = change(stored[kind]);
    return value === stored[kind] ? {} : { [kind]: value };
  }, (stored) => onStored(stored[kind]), onFailed);
}

// The mentationFeedback value with entries added or replaced by their
// endedAt:stepIndex key, keeping every other stored entry.
function mentationFeedbackWith(stored, entries) {
  const merged = { version: 1, ...stored, entries: { ...(stored === undefined ? {} : stored.entries) } };
  for (const entry of entries) merged.entries[entry.endedAt + ':' + entry.stepIndex] = entry;
  return merged;
}

// Adds imported replay-calibration entries whose endedAt:stepIndex key is not
// already stored, never overwriting an existing rating.
function mentationFeedbackWithMissing(stored, entries) {
  const existing = stored === undefined ? {} : (stored.entries || {});
  const next = { ...existing };
  let added = 0;
  let skipped = 0;
  for (const entry of entries) {
    const key = entry.endedAt + ':' + entry.stepIndex;
    if (Object.hasOwn(next, key)) {
      skipped++;
      continue;
    }
    next[key] = entry;
    added++;
  }
  if (added === 0) return { value: stored, added, skipped };
  return { value: { version: 1, ...stored, entries: next }, added, skipped };
}

// Splits the single 'settings' entry into field entries, and each field in
// memberFields (whose members are independent choices) into member
// entries; also splits a whole entry of such a field, as saves before
// member entries wrote it, and moves the retired 'states' entry into the
// playerStates entry. One transaction reads every entry first: an entry
// another tab already saved is newer, so it stays, and a whole field entry
// is newer than the single entry. Historical game tags stay on their game
// records. Deleted with the overlay in readAllUserdata (BACKLOG.md,
// "Single settings entry").
function moveLegacySettings(memberFields) {
  const tx = storageTransaction('settings migration failed', USERDATA_STORE, 'readwrite');
  tx.onabort = () => storageFailure('settings move to field entries failed: ' + transactionAbortError(tx));
  try {
    const store = tx.objectStore(USERDATA_STORE);
    const legacy = store.get('settings');
    const states = store.get('states');
    const entryKeys = store.getAllKeys(settingsEntryKeys());
    const entryValues = store.getAll(settingsEntryKeys());
    entryValues.onsuccess = () => {
      const saved = new Set(entryKeys.result.map((key) => JSON.stringify(key.slice(1))));
      const put = (path, value) => {
        if (saved.has(JSON.stringify(path))) return;
        store.put(value, ['settings', ...path]);
        saved.add(JSON.stringify(path));
      };
      const split = (field, value) => {
        if (value === null || typeof value !== 'object' || Array.isArray(value)) return;
        for (const [member, chosen] of Object.entries(value)) put([field, member], chosen);
      };
      // A whole entry holds every member as of its save, so the older single
      // entry adds nothing to that field (not even a member it lacks).
      const wholeSaved = new Set();
      entryKeys.result.forEach((key, i) => {
        if (key.length !== 2 || !memberFields.has(key[1])) return;
        split(key[1], entryValues.result[i]);
        wholeSaved.add(key[1]);
        store.delete(key);
      });
      if (legacy.result !== undefined) {
        for (const [field, value] of Object.entries(legacy.result)) {
          if (wholeSaved.has(field)) continue;
          if (memberFields.has(field)) split(field, value);
          else put([field], value);
        }
        store.delete('settings');
      }
      if (states.result !== undefined) {
        put(['playerStates'], states.result);
        store.delete('states');
      }
    };
  } catch (failure) {
    tx.onabort = null;
    try { tx.abort(); } finally {
      storageFailure('settings move to field entries failed: ' + failure.message);
    }
  }
}
