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
// (updateGameRecords). Only records new to the store are put whole
// (persistGameRecords); IndexedDB structured-clones a value at put() time,
// so RAM mutations after the call cannot race it.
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
// up their play instead of overwriting each other's.
const PLAY_SPAN_STORE = 'playSpans';

let db = null;

// Where each userdata kind lived before 2026-08-20. The version-2 upgrade
// below carries the data over exactly once (the upgrade only ever runs
// once per origin); deletable once every player's origin has upgraded.
const LEGACY_LOCALSTORAGE_KEYS = {
  history: 'minesweeper-friendly.history',
  settings: 'minesweeper-friendly.settings',
  rankavgSort: 'minesweeper-friendly.rankavgSort',
  states: 'minesweeper-friendly.states',
};

// Game record fields renamed on 2026-10-27 to the measurements' names
// (docs/product/measurement-catalog.md) and on 2026-11-23 when "A Just
// Universe" became "Guardian Angel" (docs/product/guardian-angel.md), old
// name first. The version-8 upgrade renames them in saved records (plus
// actionEvaluations[].evidence.justiceProtected -> guardianAngelProtected)
// and the trial session's attempts, and importing an earlier backup renames
// them in its records. Temporary: delete with that upgrade step and the
// import conversion (BACKLOG.md, "Record field names: step 2" and
// "Guardian Angel rename: step 2").
const RENAMED_RECORD_FIELDS = [
  ['clicks', 'boardChangingClicks'],
  ['wastedClicks', 'noOpClicks'],
  ['movesRanOut', 'movesMovedOn'],
  ['justice', 'guardianAngel'],
  ['justiceEnabled', 'guardianAngelEnabled'],
  ['justiceVersion', 'guardianAngelVersion'],
];

// Renames the fields in place; true when the record changed.
function renameRecordFields(record) {
  let changed = false;
  for (const [oldName, newName] of RENAMED_RECORD_FIELDS) {
    if (!(oldName in record)) continue;
    record[newName] = record[oldName];
    delete record[oldName];
    changed = true;
  }
  if (Array.isArray(record.actionEvaluations)) {
    let evalsChanged = false;
    const renamedEvals = record.actionEvaluations.map((evaluation) => {
      const evidence = evaluation && evaluation.evidence;
      if (!evidence || typeof evidence !== 'object' || !('justiceProtected' in evidence)) return evaluation;
      evalsChanged = true;
      const nextEvidence = { ...evidence, guardianAngelProtected: evidence.justiceProtected };
      delete nextEvidence.justiceProtected;
      return { ...evaluation, evidence: nextEvidence };
    });
    if (evalsChanged) {
      record.actionEvaluations = renamedEvals;
      changed = true;
    }
  }
  return changed;
}

const dbRequest = indexedDB.open(DB_NAME, 8);
dbRequest.onupgradeneeded = (event) => {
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
  // Version 4 shipped twice on 2026-09-26 with different contents: the public
  // build moved history into 'records', and the local player origin's build
  // added 'selfChecks'. Version 5 completes whichever of the two a database
  // lacks, so every database ends with both, whichever path it took.
  if (event.oldVersion < 5) {
    if (!upgraded.objectStoreNames.contains(RECORD_STORE)) {
      // The whole history was one userdata value, so every finished game
      // rewrote all of it (160 MB of structured clone for 6,400 games). Each
      // record moves to its own key, in stored order; the first of two
      // records sharing a key is kept, as history normalization always did.
      const records = upgraded.createObjectStore(RECORD_STORE);
      const userdata = event.target.transaction.objectStore(USERDATA_STORE);
      const stored = userdata.get('history');
      stored.onsuccess = () => {
        if (stored.result === undefined) return;
        for (const [historyKey, list] of Object.entries(stored.result)) {
          const seen = new Set();
          for (const record of list) {
            if (seen.has(record.endedAt)) continue;
            seen.add(record.endedAt);
            // The version-8 step below runs before these adds.
            renameRecordFields(record);
            records.add(record, [historyKey, record.endedAt]);
          }
        }
        userdata.delete('history');
      };
    }
    if (!upgraded.objectStoreNames.contains(SELF_CHECK_STORE)) {
      upgraded.createObjectStore(SELF_CHECK_STORE, { keyPath: 'startedAt' });
    }
  }
  if (event.oldVersion < 6) upgraded.createObjectStore(PLAY_SPAN_STORE, { keyPath: 'startedAt' });
  if (event.oldVersion < 8) {
    const transaction = event.target.transaction;
    transaction.objectStore(RECORD_STORE).openCursor().onsuccess = (cursorEvent) => {
      const cursor = cursorEvent.target.result;
      if (cursor === null) return;
      const record = cursor.value;
      if (renameRecordFields(record)) cursor.update(record);
      cursor.continue();
    };
    const userdata = transaction.objectStore(USERDATA_STORE);
    const trial = userdata.get('trial');
    trial.onsuccess = () => {
      const session = trial.result;
      if (session === undefined) return;
      if (session.results.map(renameRecordFields).some(Boolean)) userdata.put(session, 'trial');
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
function maybeAnnounceReady() {
  if (pendingStorageOpenFailure !== null && typeof storageFailure === 'function') {
    const failure = pendingStorageOpenFailure;
    pendingStorageOpenFailure = null;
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
  db.onversionchange = () => {
    db.close();
    storageFailure('database changed in another tab; reload this page');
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
dbRequest.onerror = () => reportStorageOpenFailure('database failed to open: ' + dbRequest.error);
dbRequest.onblocked = () => reportStorageOpenFailure('database update blocked; close other game/settings tabs and reload this page');

document.addEventListener('DOMContentLoaded', maybeAnnounceReady);

// Each preference is its own userdata entry, keyed ['settings', field], so
// a settings save puts only the changed fields and commits at once: it
// never reads first (an edit just before navigating away is kept) and
// never touches a field another tab saved. Preferences saved before
// 2026-12-14 sit in the one 'settings' entry until moveLegacySettings
// splits it; until then these entries override it field by field
// (BACKLOG.md, "Single settings entry").
function settingsFieldKeys() {
  return IDBKeyRange.bound(['settings'], ['settings', []], true, true);
}

// Reads every userdata kind and hands them over as one object, settings
// with their field entries applied. An absent kind arrives as undefined —
// a player who never stored it, not an error.
function readAllUserdata(onLoaded) {
  const tx = db.transaction(USERDATA_STORE);
  tx.onabort = () => storageFailure('userdata load failed: ' + tx.error);
  const store = tx.objectStore(USERDATA_STORE);
  const got = {};
  for (const kind of USERDATA_KINDS) {
    const request = store.get(kind);
    request.onsuccess = () => { got[kind] = request.result; };
  }
  const fieldKeys = store.getAllKeys(settingsFieldKeys());
  const fieldValues = store.getAll(settingsFieldKeys());
  tx.oncomplete = () => {
    if (fieldKeys.result.length > 0) {
      got.settings = { ...got.settings, ...Object.fromEntries(fieldKeys.result.map(([, field], i) => [field, fieldValues.result[i]])) };
    }
    onLoaded(got);
  };
}

// Puts each preference in fields ({ field: value }) as its own entry and
// commits at once; onStored runs once they are stored.
function persistSettingsFields(fields, onStored) {
  if (db === null) storageFailure('settings not saved: database is not open');
  const tx = db.transaction(USERDATA_STORE, 'readwrite');
  const store = tx.objectStore(USERDATA_STORE);
  for (const [field, value] of Object.entries(fields)) store.put(value, ['settings', field]);
  tx.oncomplete = () => onStored();
  tx.onabort = () => storageFailure('settings save failed: ' + tx.error);
  tx.commit();
}

// Reads every saved game record into the RAM history shape: history key to
// records in play order. Keys sort by history key and then endedAt, so each
// list arrives chronological.
function readGameRecords(onLoaded) {
  const tx = db.transaction(RECORD_STORE);
  tx.onabort = () => storageFailure('game history load failed: ' + tx.error);
  const store = tx.objectStore(RECORD_STORE);
  const keys = store.getAllKeys();
  const records = store.getAll();
  tx.oncomplete = () => {
    const history = {};
    keys.result.forEach(([historyKey], i) => {
      if (!Object.hasOwn(history, historyKey)) history[historyKey] = [];
      history[historyKey].push(records.result[i]);
    });
    onLoaded(history);
  };
}

// Puts game records new to the store (imported games), each [history key,
// record]. Fire-and-forget, and only these records are cloned.
function persistGameRecords(entries) {
  if (db === null) storageFailure('game record not saved: database is not open');
  const tx = db.transaction(RECORD_STORE, 'readwrite');
  const store = tx.objectStore(RECORD_STORE);
  for (const [historyKey, record] of entries) store.put(record, [historyKey, record.endedAt]);
  tx.onabort = () => storageFailure('game record save failed: ' + tx.error);
  tx.commit();
}

// Rewrites saved game records in one transaction from what is stored at
// that moment, never this page's copy, because another open tab may have
// added measurements to the same record since this page read it. Each
// update is [historyKey, endedAt, change]; change(stored) returns the
// record to put back.
function updateGameRecords(updates) {
  if (db === null) storageFailure('game records not saved: database is not open');
  const tx = db.transaction(RECORD_STORE, 'readwrite');
  const store = tx.objectStore(RECORD_STORE);
  for (const [historyKey, endedAt, change] of updates) {
    const request = store.get([historyKey, endedAt]);
    request.onsuccess = () => {
      if (request.result === undefined) throw new Error('game record ' + historyKey + ' ' + endedAt + ' is not stored');
      store.put(change(request.result), [historyKey, endedAt]);
    };
  }
  tx.onabort = () => storageFailure('game record update failed: ' + tx.error);
}

function updateGameRecord(historyKey, endedAt, change) {
  updateGameRecords([[historyKey, endedAt, change]]);
}

// Moves saved game records off legacy history keys in one transaction.
// Each move is [fromKey, toKey, endedAt, change]: change(stored) goes under
// toKey unless a record is stored there already (it is newer and stays),
// and the entry under fromKey is deleted. Another tab opening at the same
// time may have moved it already; then there is nothing to move.
function moveGameRecords(moves) {
  if (db === null) storageFailure('game records not moved: database is not open');
  const tx = db.transaction(RECORD_STORE, 'readwrite');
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
  tx.onabort = () => storageFailure('game record move failed: ' + tx.error);
}

// Reads the play spans that started at or after fromMs (one play day's).
function readPlaySpansSince(fromMs, onLoaded) {
  const tx = db.transaction(PLAY_SPAN_STORE);
  tx.onabort = () => storageFailure('play time load failed: ' + tx.error);
  const spans = tx.objectStore(PLAY_SPAN_STORE).getAll(IDBKeyRange.lowerBound(fromMs));
  tx.oncomplete = () => onLoaded(spans.result);
}

// Reads every play span: the game page counts abandoned boards over the
// session and lifetime as well as today's use. A span is a few numbers, so
// all of them stay in RAM as the scalar records do.
function readAllPlaySpans(onLoaded) {
  const tx = db.transaction(PLAY_SPAN_STORE);
  tx.onabort = () => storageFailure('play spans load failed: ' + tx.error);
  const spans = tx.objectStore(PLAY_SPAN_STORE).getAll();
  tx.oncomplete = () => onLoaded(spans.result);
}

// Persists one play span; a later call for the same board replaces it.
function persistPlaySpan(span) {
  if (db === null) storageFailure('play time not saved: database is not open');
  const tx = db.transaction(PLAY_SPAN_STORE, 'readwrite');
  tx.objectStore(PLAY_SPAN_STORE).put(span);
  tx.onabort = () => storageFailure('play time save failed: ' + tx.error);
  tx.commit();
}

// Applies change to the stored values of some userdata kinds in one
// readwrite transaction. IndexedDB runs readwrite transactions on a store
// one at a time across every tab, so nothing another tab stored after this
// page read those kinds is lost, and a check change makes against one kind
// still holds when it writes another. change(stored) gets { kind: stored
// value } (undefined when absent) and returns { kind: value } for the kinds
// to write; it must not read this page's RAM copies of them. onStored gets
// { kind: value } of what the store now holds, once committed.
function updateUserdataKinds(kinds, change, onStored) {
  if (db === null) storageFailure(kinds.join(', ') + ' not saved: database is not open');
  const tx = db.transaction(USERDATA_STORE, 'readwrite');
  const store = tx.objectStore(USERDATA_STORE);
  const requests = kinds.map((kind) => store.get(kind));
  let stored;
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
  tx.oncomplete = () => onStored(stored);
  tx.onabort = () => storageFailure(kinds.join(', ') + ' save failed: ' + tx.error);
}

// updateUserdataKinds for one kind: change(stored) returns the value to
// store, or the stored value itself to store nothing; onStored(value).
function updateUserdata(kind, change, onStored) {
  updateUserdataKinds([kind], (stored) => {
    const value = change(stored[kind]);
    return value === stored[kind] ? {} : { [kind]: value };
  }, (stored) => onStored(stored[kind]));
}

// The mentationFeedback value with entries added or replaced by their
// endedAt:stepIndex key, keeping every other stored entry.
function mentationFeedbackWith(stored, entries) {
  const merged = { version: 1, ...stored, entries: { ...(stored === undefined ? {} : stored.entries) } };
  for (const entry of entries) merged.entries[entry.endedAt + ':' + entry.stepIndex] = entry;
  return merged;
}

// Splits the single 'settings' entry into field entries and moves the
// retired 'states' entry into the playerStates entry, in one transaction
// that also reads the field entries: a field another tab already saved as
// its own entry is newer, so it stays. Historical game tags stay on their
// game records. Deleted with the overlay in readAllUserdata (BACKLOG.md,
// "Single settings entry").
function moveLegacySettings() {
  const tx = db.transaction(USERDATA_STORE, 'readwrite');
  const store = tx.objectStore(USERDATA_STORE);
  const legacy = store.get('settings');
  const states = store.get('states');
  const fieldKeys = store.getAllKeys(settingsFieldKeys());
  fieldKeys.onsuccess = () => {
    const saved = new Set(fieldKeys.result.map(([, field]) => field));
    if (legacy.result !== undefined) {
      for (const [field, value] of Object.entries(legacy.result)) {
        if (!saved.has(field)) store.put(value, ['settings', field]);
        saved.add(field);
      }
      store.delete('settings');
    }
    if (states.result !== undefined) {
      if (!saved.has('playerStates')) store.put(states.result, ['settings', 'playerStates']);
      store.delete('states');
    }
  };
  tx.onabort = () => storageFailure('settings move to field entries failed: ' + tx.error);
}
