'use strict';

// The archive folder, page side (docs/product/storage-and-history.md
// "Archive folder"): the chosen folder's handle, stored as userdata kind
// 'archive', its write permission, and syncs run by archive-worker.js, which
// does all reading and writing. Shared by the game, settings, and self-check
// pages; each page renders the status its own way.

const ARCHIVE_USERDATA_KIND = 'archive';

const archiveState = {
  folder: null,       // { handle, chosenAt } once chosen
  status: 'loading',  // loading | not-chosen | needs-permission | syncing | up-to-date | error
  detail: '',         // progress, the last counts, or the error message
  worker: null,
  openNotice: null,   // the timer naming a database open that keeps the sync waiting
  waitingForOpen: false,  // that notice is showing: the sync waits on a database another tab holds
  folderChoiceError: null,  // the last folder choice's failure, apart from the sync's status
  running: false,
  syncAgain: false,
  recheckNext: false,  // the player asked for a sync that reads every archived file's size again
  suspended: false,
  folderGeneration: 0,
  render: null,
};

function archiveCanChooseFolder() {
  return typeof window.showDirectoryPicker === 'function';
}

function setArchiveStatus(status, detail) {
  archiveState.status = status;
  archiveState.detail = detail;
  archiveState.render();
}

function archiveFolderName() {
  const name = archiveState.folder.handle.name;
  return name === '' ? 'the chosen folder' : '"' + name + '"';
}

// Full-sentence status for any page. Counts cover everything the folder
// holds after the last sync, new files included.
function archiveStatusText() {
  const detail = archiveState.detail;
  switch (archiveState.status) {
    case 'loading': return 'Checking the archive folder.';
    case 'not-chosen': return archiveCanChooseFolder()
      ? 'No archive folder chosen.'
      : 'No archive folder chosen, and this browser cannot write to folders.';
    case 'needs-permission': return 'Paused: the browser needs your permission to write to '
      + archiveFolderName() + (detail === '' ? '.' : ' (' + detail + ').');
    case 'syncing': return 'Writing to ' + archiveFolderName() + (detail === '' ? '.' : ': ' + detail + '.');
    case 'up-to-date': return 'Up to date in ' + archiveFolderName() + ': ' + detail + '.';
    case 'error': return 'Archive failed: ' + detail;
  }
  throw new Error('unknown archive status ' + archiveState.status);
}

function describeArchiveCounts(counts) {
  const amount = (entry, singular, plural) => {
    const total = entry.written + entry.present;
    return total + ' ' + (total === 1 ? singular : plural);
  };
  const written = Object.values(counts).reduce((sum, entry) => sum + entry.written, 0);
  // Secondary pages' kinds appear once the folder holds any of them.
  const extraKinds = [['problemAttempts', 'problem attempt', 'problem attempts'],
    ['pointingRuns', 'pointing run', 'pointing runs'], ['drillAttempts', 'drill attempt', 'drill attempts'],
    ['coachingEvents', 'coaching event', 'coaching events']]
    .filter(([kind]) => counts[kind] && counts[kind].written + counts[kind].present > 0)
    .map(([kind, singular, plural]) => ', ' + amount(counts[kind], singular, plural));
  return amount(counts.records, 'game record', 'game records') + ', '
    + amount(counts.traces, 'trace', 'traces') + ', '
    + amount(counts.selfChecks, 'self-check', 'self-checks') + extraKinds.join('')
    + ' (' + written + ' newly archived)';
}

// render(state) is called on every status change. The page must have opened
// the database: the stored folder is read from userdata.
function loadArchive(render) {
  archiveState.render = render;
  const folderGen = archiveState.folderGeneration;
  // A failed read leaves no folder known: the archive shows the failure, and
  // retryArchive reads the folder again.
  const showFailure = (reason) => {
    if (archiveState.folderGeneration === folderGen) setArchiveStatus('error', reason);
  };
  const tx = storageTransaction('archive folder failed to load', USERDATA_STORE, 'readonly', showFailure);
  const request = tx.objectStore(USERDATA_STORE).get(ARCHIVE_USERDATA_KIND);
  tx.onabort = () => {
    const reason = 'archive folder failed to load: ' + transactionAbortError(tx);
    showFailure(reason);
    storageFailure(reason);
  };
  tx.oncomplete = () => {
    if (archiveState.folderGeneration !== folderGen) return;
    archiveState.folder = request.result === undefined ? null : request.result;
    if (archiveState.folder === null) {
      setArchiveStatus('not-chosen', '');
      return;
    }
    archiveState.folder.handle.queryPermission({ mode: 'readwrite' }).then((permission) => {
      if (archiveState.folderGeneration !== folderGen) return;
      if (permission === 'granted') runArchiveSync();
      else setArchiveStatus('needs-permission', '');
    }, (error) => {
      if (archiveState.folderGeneration !== folderGen) return;
      showArchiveError(error);
    });
  };
}

// An open queued behind another tab's upgrade or deletion waits for as long
// as some tab keeps a connection that ignores versionchange. The worker holds
// no lock while it waits (archive-worker.js) and goes on once the open
// settles; an open still waiting after this says so in the status.
const ARCHIVE_OPEN_NOTICE_MS = 10000;
const ARCHIVE_DATABASE_WORDS = {
  games: 'your saved games',
  problems: 'the problems page\u2019s saved attempts',
  coaching: 'the AI coaches page\u2019s saved events',
};

function stopArchiveWorker() {
  clearTimeout(archiveState.openNotice);
  archiveState.waitingForOpen = false;
  archiveState.worker.terminate();
  archiveState.worker = null;
  archiveState.running = false;
}

function showArchiveError(error) {
  setArchiveStatus('error', error.name + ': ' + error.message);
}

// A sync the player asks for (Archive now, or a failed archive's retry): a
// folder that failed to load is read again, and the sync reads every
// archived file's size again, so a file emptied outside the browser is
// written again.
function retryArchive() {
  archiveState.recheckNext = true;
  if (archiveState.folder !== null) {
    runArchiveSync();
    return;
  }
  setArchiveStatus('loading', '');
  loadArchive(archiveState.render);
}

// New data was saved: archive it if writing is active now. A paused or
// failed archive keeps everything in the database and catches up when the
// player resumes or retries it.
function requestArchiveSync() {
  const status = archiveState.status;
  if (status === 'syncing' || status === 'up-to-date') runArchiveSync();
}

// A request during a running sync queues exactly one more, which picks up
// anything saved meanwhile. A suspended archive (a timed test is running)
// starts nothing until released.
function runArchiveSync() {
  // Another tab's upgrade closed the connection: no sync can start on the
  // replaced version. A running one ends by itself with done or an error,
  // since the worker closes its own connection then (saved-games-read.js).
  if (databaseClosedReason !== null) {
    archiveState.syncAgain = false;
    if (!archiveState.running) setArchiveStatus('error', databaseClosedReason);
    return;
  }
  if (archiveState.running || archiveState.suspended) {
    archiveState.syncAgain = true;
    return;
  }
  archiveState.running = true;
  setArchiveStatus('syncing', '');
  if (archiveState.worker === null) {
    archiveState.worker = new Worker('archive-worker.js?v=20261228-coaching-archive');
    archiveState.worker.onmessage = onArchiveWorkerMessage;
    archiveState.worker.onerror = (event) => {
      event.preventDefault();
      stopArchiveWorker();
      archiveState.syncAgain = false;
      setArchiveStatus('error', 'archive worker: ' + event.message);
    };
  }
  archiveState.worker.postMessage({
    type: 'sync',
    recheck: archiveState.recheckNext,
    handle: archiveState.folder.handle,
    database: { name: DB_NAME, version: db.version, recordStore: RECORD_STORE, traceStore: TRACE_STORE,
      selfCheckStore: SELF_CHECK_STORE },
  });
  archiveState.recheckNext = false;
}

function onArchiveWorkerMessage({ data }) {
  if (data.type === 'opening') {
    archiveState.openNotice = setTimeout(() => {
      archiveState.waitingForOpen = true;
      setArchiveStatus('syncing', 'waiting for ' + ARCHIVE_DATABASE_WORDS[data.database] + ' to open, over '
        + ARCHIVE_OPEN_NOTICE_MS / 1000 + ' s so far; another tab of this site may be holding them, '
        + 'and closing the other tabs of this site lets the archive go on');
    }, ARCHIVE_OPEN_NOTICE_MS);
    return;
  }
  if (data.type === 'opened') {
    clearTimeout(archiveState.openNotice);
    if (archiveState.waitingForOpen) {
      archiveState.waitingForOpen = false;
      setArchiveStatus('syncing', '');
    }
    return;
  }
  if (data.type === 'progress') {
    setArchiveStatus('syncing', data.written + ' of ' + data.total + ' new files written');
    return;
  }
  // An open that fails reports its error without 'opened'.
  clearTimeout(archiveState.openNotice);
  archiveState.waitingForOpen = false;
  archiveState.running = false;
  if (data.type === 'done') {
    setArchiveStatus('up-to-date', describeArchiveCounts(data.counts));
    if (archiveState.syncAgain) {
      archiveState.syncAgain = false;
      runArchiveSync();
    }
  } else {
    archiveState.syncAgain = false;
    if (data.name === 'NotAllowedError') setArchiveStatus('needs-permission', '');
    else showArchiveError(data);
  }
}

// Called from a click: the picker needs a user gesture. Cancelling the picker
// leaves the archive as it was. A picker that fails leaves the archive's
// folder and sync as they were too, so its failure is kept apart
// (folderChoiceError, shown where the folder is chosen) and no sync's
// outcome replaces it; the next choice clears it.
function chooseArchiveFolder() {
  requireOpenDatabase('archive not saved');
  archiveState.folderChoiceError = null;
  archiveState.render();
  window.showDirectoryPicker({ id: 'minesweeper-friendly-archive', mode: 'readwrite' }).then(
    useArchiveFolder,
    (error) => {
      if (error.name === 'AbortError') return;
      archiveState.folderChoiceError = error.name + ': ' + error.message;
      archiveState.render();
    });
}

function useArchiveFolder(handle) {
  const folder = { handle, chosenAt: Date.now() };
  // The folder just chosen replaces whatever any tab chose before. Keep the
  // previous folder until the new one is stored so a failed save never leaves
  // state and storage disagreeing; once stored, stop any sync still running
  // for the old folder before starting on this one.
  updateUserdata(ARCHIVE_USERDATA_KIND, () => folder, (stored) => {
    archiveState.folderGeneration++;
    if (archiveState.running) stopArchiveWorker();
    archiveState.syncAgain = false;
    archiveState.folder = stored;
    runArchiveSync();
  });
}

// While a frozen timed test runs, no archive work may share the machine: a
// running sync stops and restarts on release in a new worker, whose fresh
// listing finds a file the stopped one left empty and writes it again.
function suspendArchiveSync() {
  archiveState.suspended = true;
  if (!archiveState.running) return;
  stopArchiveWorker();
  archiveState.syncAgain = true;
}

function releaseArchiveSync() {
  archiveState.suspended = false;
  if (!archiveState.syncAgain) return;
  archiveState.syncAgain = false;
  runArchiveSync();
}

// Called from a click: a permission request needs a user gesture.
function resumeArchive() {
  if (databaseClosedReason !== null) {
    setArchiveStatus('error', databaseClosedReason);
    return;
  }
  const folderGen = archiveState.folderGeneration;
  archiveState.folder.handle.requestPermission({ mode: 'readwrite' }).then((permission) => {
    if (archiveState.folderGeneration !== folderGen) return;
    if (permission === 'granted') runArchiveSync();
    else setArchiveStatus('needs-permission', 'permission was not granted');
  }, (error) => {
    if (archiveState.folderGeneration !== folderGen) return;
    showArchiveError(error);
  });
}
