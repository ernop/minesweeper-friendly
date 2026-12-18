'use strict';

// Archive sync off the page thread (docs/product/storage-and-history.md
// "Archive folder"): reads the databases directly and writes every record,
// trace, self-check, and problems-page attempt and run the chosen folder does
// not hold yet. A Web Lock
// serializes syncs from every open tab, and each sync lists the folder after
// taking the lock, so a file another tab just wrote is seen. The game
// database is read through saved-games-read.js, which hands results over
// only once their transaction has completed, so preparing files never holds
// a game tab's save back.

importScripts('worker-version.js?v=20261218-release-guards');
stopUnlessPageMatches('archive-worker.js?v=20261218-release-guards');
importScripts('saved-games-read.js?v=20261216-abort-and-result-errors', 'archive-format.js?v=20261215-archive-sizes',
  'problems-storage.js?v=20260927-archive');

const ARCHIVE_PROGRESS_EVERY = 25;

// Directory listings outlive a sync, so the sync after one game touches only
// that game's files instead of re-listing years of months. A listing made in
// an earlier sync may miss a file another tab wrote since, so a name absent
// from it is checked on disk. Any failure drops every listing.
//
// A listing holds only non-empty files. The browser writes each file through
// a swap file, so a write cut off after creating its file leaves it empty,
// never partial, and every cut-off write either ends this worker (a closed
// tab, a timed self-check stopping the sync, a worker error) or fails its
// sync. The next listing, in a new worker or after the failure, reads every
// file's size, finds the empty one, and writes it again. A file another
// browser profile left empty is found the same way by any browser holding
// that item.
let listedFolder = null;
const listings = new Map();  // directory path -> { directory, complete, syncNumber }
let syncNumber = 0;

self.onmessage = ({ data }) => {
  if (data.type !== 'sync') throw new Error('archive worker: unknown message ' + data.type);
  syncArchive(data).then(
    (counts) => postMessage({ type: 'done', counts }),
    (error) => {
      listings.clear();
      postMessage({ type: 'error', name: error.name, message: error.message });
    });
};

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// The problems page's database exists once that page has been opened, at
// whatever version it has; a later upgrade from that page closes this
// connection, after which a read fails. Opening without a version aborts an
// oldVersion === 0 upgrade so an absent database is never created (even if
// another tab deletes it before the open settles).
async function openProblemsDatabase() {
  const request = indexedDB.open(PROBLEM_DB_NAME);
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

// The saved games in one transaction, so a game the page saves meanwhile is
// in both lists or in neither. A game whose evaluation is pending (the page
// saves its record and trace before judging it, game/results.js) is left
// for a later sync: an archived file is never written again.
async function readCompleteGames(db, database) {
  const [recordKeys, records, traceKeys] = await readRequests(db, [database.recordStore, database.traceStore], (tx) => {
    const recordStore = tx.objectStore(database.recordStore);
    return [recordStore.getAllKeys(), recordStore.getAll(), tx.objectStore(database.traceStore).getAllKeys()];
  });
  const pending = new Set(records.filter((record) => record.evaluationPending === true)
    .map((record) => record.endedAt));
  const complete = records.flatMap((record, i) => pending.has(record.endedAt) ? [] : [[recordKeys[i][0], record]]);
  return { records: complete, traceKeys: traceKeys.filter((endedAt) => !pending.has(endedAt)) };
}

async function gzipJson(value) {
  const stream = new Blob([JSON.stringify(value)]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Response(stream).blob();
}

async function writeFile(directory, name, blob) {
  const file = await directory.getFileHandle(name, { create: true });
  const writable = await file.createWritable();
  await writable.write(blob);
  await writable.close();
}

async function directoryNames(directory) {
  const names = new Set();
  for await (const name of directory.keys()) names.add(name);
  return names;
}

async function completeNames(directory) {
  const files = [];
  for await (const entry of directory.values()) if (entry.kind === 'file') files.push(entry);
  const sizes = await Promise.all(files.map(async (file) => (await file.getFile()).size));
  return new Set(files.filter((_, i) => sizes[i] > 0).map((file) => file.name));
}

async function listingFor(handle, directoryKey) {
  const cached = listings.get(directoryKey);
  if (cached !== undefined) return cached;
  let directory = handle;
  for (const name of directoryKey.split('/')) {
    directory = await directory.getDirectoryHandle(name, { create: true });
  }
  const listing = { directory, complete: await completeNames(directory), syncNumber };
  listings.set(directoryKey, listing);
  return listing;
}

async function completeFile(directory, name) {
  let file;
  try {
    file = await directory.getFileHandle(name);
  } catch (error) {
    if (error.name === 'NotFoundError') return false;
    throw error;
  }
  return (await file.getFile()).size > 0;
}

// Inside the lock, a listing made by this sync is complete; an older one is
// confirmed per name it lacks.
async function archived(listing, name) {
  if (listing.complete.has(name)) return true;
  if (listing.syncNumber === syncNumber) return false;
  const complete = await completeFile(listing.directory, name);
  if (complete) listing.complete.add(name);
  return complete;
}

// The problems page keeps its own database, which exists only once the player
// has opened that page; openProblemsDatabase aborts creation when absent. A
// store the page's database does not have yet holds nothing to archive.
async function readProblemItems() {
  const items = { problemAttempts: [], pointingRuns: [], drillAttempts: [] };
  postMessage({ type: 'opening', database: 'problems' });
  const db = await openProblemsDatabase();
  postMessage({ type: 'opened' });
  if (db === null) return items;
  try {
    const stores = Object.entries({ problemAttempts: ATTEMPT_STORE, pointingRuns: POINTING_STORE, drillAttempts: DRILL_STORE })
      .filter(([, store]) => db.objectStoreNames.contains(store));
    if (stores.length === 0) return items;
    const lists = await readRequests(db, stores.map(([, store]) => store),
      (tx) => stores.map(([, store]) => tx.objectStore(store).getAll()));
    stores.forEach(([kind], i) => { items[kind] = lists[i]; });
    return items;
  } finally {
    db.close();
  }
}

async function readmeCurrent(handle) {
  if (!(await directoryNames(handle)).has(ARCHIVE_README_NAME)) return false;
  const file = await (await handle.getFileHandle(ARCHIVE_README_NAME)).getFile();
  return (await file.text()) === ARCHIVE_README_TEXT;
}

// The databases are opened and read before the archive lock is taken, and
// the lock covers only folder work. An open queued behind another tab's
// upgrade or deletion waits for as long as some tab keeps a connection that
// ignores versionchange; a sync waiting so holds no other tab's sync back,
// and it goes on once the open settles. Each open is bracketed by 'opening'
// and 'opened', so the page can say what the sync is waiting for.
async function syncArchive({ handle, database }) {
  postMessage({ type: 'opening', database: 'games' });
  const db = await openSavedDatabase(database);
  postMessage({ type: 'opened' });
  try {
    const items = await readItems(db, database);
    return await navigator.locks.request('minesweeper-friendly-archive-sync', () => writeMissing(handle, items));
  } finally {
    db.close();
  }
}

// Every item to archive, each writing its own document when asked; a trace
// is read only then, from the still open database.
async function readItems(db, database) {
  // Record keys are [history key, endedAt], so the key names each record's mode.
  const { records, traceKeys } = await readCompleteGames(db, database);
  const [selfChecks] = await readRequests(db, database.selfCheckStore,
    (tx) => [tx.objectStore(database.selfCheckStore).getAll()]);

  const items = [];
  for (const [mode, record] of records) {
    items.push({ kind: 'records', path: archiveRecordPath(mode, record),
      document: async () => archiveRecordDocument(mode, record) });
  }
  for (const endedAt of traceKeys) {
    items.push({ kind: 'traces', path: archiveTracePath(endedAt),
      document: async () => archiveTraceDocument((await readTraces(db, database, [endedAt]))[0]) });
  }
  for (const selfCheck of selfChecks) {
    items.push({ kind: 'selfChecks', path: archiveSelfCheckPath(selfCheck.startedAt),
      document: async () => archiveSelfCheckDocument(selfCheck) });
  }
  for (const [kind, list] of Object.entries(await readProblemItems())) {
    for (const item of list) {
      items.push({ kind, path: archiveProblemItemPath(kind, item.startedAt),
        document: async () => archiveProblemItemDocument(kind, item) });
    }
  }
  return items;
}

async function writeMissing(handle, items) {
  syncNumber++;
  if (listedFolder === null || !(await handle.isSameEntry(listedFolder))) {
    listings.clear();
    listedFolder = handle;
  }

  // A path claimed twice would overwrite one item with another.
  const claimed = new Set();
  for (const item of items) {
    const key = item.path.join('/');
    if (claimed.has(key)) throw new Error('archive: two items map to ' + key);
    claimed.add(key);
  }

  const counts = {
    records: { written: 0, present: 0 },
    traces: { written: 0, present: 0 },
    selfChecks: { written: 0, present: 0 },
    problemAttempts: { written: 0, present: 0 },
    pointingRuns: { written: 0, present: 0 },
    drillAttempts: { written: 0, present: 0 },
  };
  const missing = [];
  for (const item of items) {
    const listing = await listingFor(handle, item.path.slice(0, -1).join('/'));
    if (await archived(listing, item.path.at(-1))) counts[item.kind].present++;
    else missing.push({ item, listing });
  }
  for (let i = 0; i < missing.length; i++) {
    const { item, listing } = missing[i];
    const name = item.path.at(-1);
    await writeFile(listing.directory, name, await gzipJson(await item.document()));
    listing.complete.add(name);
    counts[item.kind].written++;
    if ((i + 1) % ARCHIVE_PROGRESS_EVERY === 0) {
      postMessage({ type: 'progress', written: i + 1, total: missing.length });
    }
  }
  // The one file that changes: a README that no longer describes the
  // layout would mislead its reader, so a new layout rewrites it.
  if (!(await readmeCurrent(handle))) {
    await writeFile(handle, ARCHIVE_README_NAME, new Blob([ARCHIVE_README_TEXT]));
  }
  return counts;
}
