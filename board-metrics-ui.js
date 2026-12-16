'use strict';

// Results belong to the captured record, never the game active at worker reply.
const boardMetricJobs = new WeakMap();
const boardMetricQueue = [];
let boardMetricWorkerBusy = false;
let boardMetricJobId = 0;
const boardMetricBackfills = new Set();
const boardMetricPausedBackfills = new Set();
const boardMetricSources = new Map();

function loadBoardMetricSources(key) {
  if (boardMetricSources.has(key)) return boardMetricSources.get(key);
  const shape = /^(\d+)x(\d+)\//.exec(key);
  const state = { status: 'loading' };
  boardMetricSources.set(key, state);
  const fail = (why, refresh) => {
    state.status = 'error';
    state.error = 'Could not check saved boards: ' + why;
    boardMetricBackfills.delete(key);
    if (refresh) refreshBoardMetricStatus();
    return state;
  };
  if (db === null || databaseClosedReason !== null) return fail(databaseClosedReason ?? 'database is not open', false);
  let tx;
  try {
    tx = db.transaction(TRACE_STORE);
  } catch (error) {
    // The browser is closing the connection before its close event
    // (storage.js, storageTransaction).
    return fail(error, false);
  }
  const request = tx.objectStore(TRACE_STORE).index(TRACE_BOARD_INDEX)
    .getAllKeys([key, Number(shape[1]) * Number(shape[2])]);
  request.onsuccess = () => { state.endedAts = new Set(request.result); };
  tx.oncomplete = () => {
    if (boardMetricSources.get(key) !== state) return;
    state.status = 'ready';
    for (const record of history[key] || []) {
      if (state.endedAts.has(record.endedAt)
          && boardMetricJobs.get(record)?.status === 'unavailable') boardMetricJobs.delete(record);
    }
    continueBoardMetricBackfill(key);
    refreshBoardMetricStatus();
  };
  tx.onabort = () => {
    if (boardMetricSources.get(key) === state) fail(tx.error || 'transaction aborted', true);
  };
  return state;
}

function boardMetricSourcesChanged(key) {
  if (!boardMetricSources.has(key)) return;
  boardMetricSources.delete(key);
  refreshBoardMetricStatus();
}

// The finished game's own trace committed. A read catalog gains its key and
// nothing shown changes: that game's board measurements have their own job,
// so the key moves no count. A catalog still being read may have missed the
// write and is read again.
function boardMetricSourceSaved(key, endedAt) {
  const state = boardMetricSources.get(key);
  if (state?.status === 'ready') state.endedAts.add(endedAt);
  else if (state?.status === 'loading') boardMetricSourcesChanged(key);
}

function boardMetricHistoryKey(record) {
  return Object.keys(history || {}).find((key) => history[key].includes(record));
}

function hasBoardMeasurements(record) {
  return record.boardMetrics?.version === BoardMetrics.VERSION
    && Number.isFinite(record.boardMetrics.workSpread) && Number.isSafeInteger(record.hzini)
    && BoardMetrics.hasFractions(record.boardMetrics);
}

function eligibleBoardWins(key) {
  return (history[key] || []).filter((record) => record.outcome === 'win'
    && record.playMode !== 'endgame-drill'
    && (!record.boardMetrics || record.boardMetrics.version === BoardMetrics.VERSION));
}

function unmeasuredBoardWins(key) {
  const sources = boardMetricSources.get(key);
  if (sources?.status !== 'ready') return [];
  return eligibleBoardWins(key).filter((record) => !hasBoardMeasurements(record)
    && sources.endedAts.has(record.endedAt)
    && !boardMetricJobs.has(record));
}

// Completed records are the source of truth, so reload/resume needs no saved
// cursor or all-or-nothing batch commit. Source availability comes from the
// trace index on every page load, never a permanent unavailable marker.
function boardMetricBackfillProgress(key) {
  const wins = eligibleBoardWins(key);
  const sources = boardMetricSources.get(key);
  const progress = { total: wins.length, measured: 0, unavailable: 0, failed: 0, active: 0 };
  for (const record of wins) {
    const state = boardMetricJobs.get(record);
    if (hasBoardMeasurements(record)) progress.measured++;
    else if (state?.status === 'error') progress.failed++;
    else if (state && ['loading', 'running'].includes(state.status)) progress.active++;
    else if (state?.status === 'unavailable'
        || (sources?.status === 'ready' && !sources.endedAts.has(record.endedAt))) progress.unavailable++;
  }
  progress.checked = progress.measured + progress.unavailable + progress.failed;
  progress.remaining = progress.total - progress.checked;
  return progress;
}

function continueBoardMetricBackfill(key) {
  if (!boardMetricBackfills.has(key)) {
    if (boardMetricPausedBackfills.has(key) && boardMetricSources.get(key)?.status === 'ready'
        && !boardMetricBackfillProgress(key).remaining) boardMetricPausedBackfills.delete(key);
    return;
  }
  // At most one backfill job per mode is in flight, even when a foreground
  // result completes while an older trace is being loaded.
  if ((history[key] || []).some((record) => {
    const state = boardMetricJobs.get(record);
    return state && ['loading', 'running'].includes(state.status);
  })) return;
  if (loadBoardMetricSources(key).status === 'loading') return;
  const next = unmeasuredBoardWins(key)[0];
  if (next) requestBoardMetrics(next);
  else {
    boardMetricBackfills.delete(key);
    boardMetricPausedBackfills.delete(key);
  }
}

// A record's new board measurements change the result's tables and charts.
function refreshBoardMetricView(record) {
  if (renderedResult === null || !renderedResult.modeRecords.includes(record)) return;
  const { record: shown, modeRecords, options } = renderedResult;
  const x = window.scrollX, y = window.scrollY;
  renderResult(shown, modeRecords, options);
  window.scrollTo(x, y);
}

// Only the status box reads the saved-board check, the backfill's progress,
// and a measurement job's state, so their changes refill it in place and
// never render the result again.
function refreshBoardMetricStatus() {
  const box = renderedResult?.metricStatus;
  if (!box) return;
  fillBoardMetricStatus(box, renderedResult.record);
  const section = box.closest('.result-chart-section');
  if (section) syncResultSectionShown(section);
  syncBoardLayout();
}

function runBoardMetricQueue() {
  if (boardMetricWorkerBusy || !boardMetricQueue.length) return;
  const job = boardMetricQueue.shift();
  boardMetricWorkerBusy = true;
  let worker;
  let finished = false;
  const finish = (result, error) => {
    if (finished) return;
    finished = true;
    if (worker) worker.terminate();
    const failSave = (reason) => {
      job.state.status = 'error'; job.state.error = reason;
      boardMetricBackfills.delete(job.key);
      refreshBoardMetricStatus();
    };
    let saveFailure = null;
    if (result) {
      // Preserve previously recorded research measurements in exports, but
      // only the selected board characteristics drive the live display.
      const measure = (target) => Object.assign(target,
        { boardMetrics: { ...target.boardMetrics, ...result.boardMetrics }, hzini: result.hzini });
      const apply = () => {
        measure(job.record);
        job.state.status = 'done';
        continueBoardMetricBackfill(job.key);
        refreshBoardMetricView(job.record);
      };
      if (history[job.key] && history[job.key].includes(job.record)) {
        // Apply measurements to RAM only once the write commits, so a failed
        // or aborted save never counts the win as measured or hides the
        // backfill alert. A closed database throws here (storageFailure has
        // shown why); the worker is still freed for the queue before throwing
        // again for the error bar.
        try {
          updateGameRecord(job.key, job.record.endedAt, measure, apply, failSave);
        } catch (failure) {
          saveFailure = failure;
          failSave(failure.message);
        }
      } else {
        apply();
      }
    } else {
      job.state.status = 'error'; job.state.error = error;
      continueBoardMetricBackfill(job.key);
      refreshBoardMetricStatus();
    }
    boardMetricWorkerBusy = false;
    runBoardMetricQueue();
    if (saveFailure !== null) throw saveFailure;
  };
  try {
    worker = new Worker('board-metrics-worker.js?v=20261020-no-left-panel');
    worker.onmessage = ({ data }) => {
      if (data.id === job.id) finish(data.result, data.error);
    };
    worker.onerror = (event) => { event.preventDefault(); finish(null, event.message); };
    worker.postMessage({ id: job.id, ...job.board });
  } catch (error) { finish(null, error.message); }
}

function requestBoardMetrics(record, snapshot) {
  if (record.playMode === 'endgame-drill') return;
  const previous = boardMetricJobs.get(record);
  if (previous || hasBoardMeasurements(record)
      || (record.boardMetrics && record.boardMetrics.version !== BoardMetrics.VERSION)) return;
  const key = boardMetricHistoryKey(record);
  if (!key) return; // RAM-only renderer fixtures never write or read history.
  const shape = /^(\d+)x(\d+)\//.exec(key);
  if (!shape) return;
  const state = { status: 'loading' };
  boardMetricJobs.set(record, state);
  const enqueue = (saved) => {
    if (!saved || saved.width * saved.height !== saved.mines.length) {
      state.status = 'unavailable'; continueBoardMetricBackfill(key);
      refreshBoardMetricStatus(); return;
    }
    state.status = 'running';
    boardMetricQueue.push({ id: ++boardMetricJobId, record, key, state, board: saved });
    runBoardMetricQueue();
  };
  if (snapshot) { enqueue(snapshot); return; }
  if (db === null) { state.status = 'unavailable'; return; }
  const fail = (why) => {
    state.status = 'error'; state.error = 'Could not read the saved board: ' + why;
    boardMetricBackfills.delete(key);
    refreshBoardMetricStatus();
  };
  if (databaseClosedReason !== null) { fail(databaseClosedReason); return; }
  let tx;
  try {
    tx = db.transaction(TRACE_STORE);
  } catch (error) {
    // The browser is closing the connection before its close event
    // (storage.js, storageTransaction).
    fail(error);
    return;
  }
  const request = tx.objectStore(TRACE_STORE).get(record.endedAt);
  tx.oncomplete = () => {
    const stored = request.result;
    const saved = stored && stored.mode === key && stored.finalBoard?.cells;
    enqueue(saved ? { width: Number(shape[1]), height: Number(shape[2]),
      mines: saved.map((cell) => cell.mine) } : null);
  };
  // A failed read is a storage failure the next read would meet too, and
  // after a forced close (storage.js) a new transaction throws until the
  // close event arrives: the backfill stops here. Its button starts the
  // other wins again; the failed one is tried again after a reload.
  tx.onabort = () => fail(tx.error || 'transaction aborted');
}

// The result's board measurements status box, hidden while it has nothing to
// say; refreshBoardMetricStatus refills it.
function boardMetricStatusBox(record) {
  if (record.playMode === 'endgame-drill') return null;
  const box = document.createElement('div');
  box.className = 'board-metric-status';
  fillBoardMetricStatus(box, record);
  attachResultHideMenu(box, 'shownThings.boardMetricFacts');
  return box;
}

function fillBoardMetricStatus(box, record) {
  box.replaceChildren();
  const job = boardMetricJobs.get(record);
  if (job && ['running', 'loading', 'unavailable'].includes(job.status)) {
    const status = document.createElement('div');
    status.setAttribute('role', 'status');
    status.textContent = job.status === 'unavailable'
      ? 'Saved board unavailable for new measurements.' : 'Calculating board measurements…';
    box.appendChild(status);
  }
  if (job?.status === 'error') {
    const error = document.createElement('div');
    error.setAttribute('role', 'alert');
    // Jobs are session-local: a reload tries the board again.
    error.replaceChildren('Board measurement failed: ' + job.error + ' ', gameReloadButton());
    box.appendChild(error);
  }
  const key = boardMetricHistoryKey(record);
  if (key && eligibleBoardWins(key).some((win) => !hasBoardMeasurements(win))) {
    const sources = settings.shownThings.boardMetricFacts
      ? loadBoardMetricSources(key) : boardMetricSources.get(key);
    if (sources?.status === 'error'
        || (settings.shownThings.boardMetricFacts && sources?.status === 'loading')) {
      const status = document.createElement('div');
      status.setAttribute('role', sources.status === 'error' ? 'alert' : 'status');
      if (sources.status === 'error') status.replaceChildren(sources.error + ' ', gameReloadButton());
      else status.textContent = 'Checking saved boards…';
      box.appendChild(status);
    }
  }
  if (settings.shownThings.boardMetricFacts && key && eligibleBoardWins(key).length) {
    const progress = boardMetricBackfillProgress(key);
    const running = boardMetricBackfills.has(key);
    const count = unmeasuredBoardWins(key).length;
    if (count || running || progress.active) {
      const panel = document.createElement('div');
      panel.className = 'board-metric-backfill-panel';
      const meter = document.createElement('progress');
      meter.max = progress.total; meter.value = progress.checked;
      meter.setAttribute('aria-label', 'Saved wins checked for board measurements');
      const summary = document.createElement('span');
      summary.className = 'board-metric-backfill-summary';
      summary.setAttribute('aria-live', 'polite');
      summary.textContent = progress.checked + '/' + progress.total + ' checked · '
        + progress.measured + ' measured'
        + (progress.unavailable ? ' · ' + progress.unavailable
          + (progress.unavailable === 1 ? ' saved board unavailable' : ' saved boards unavailable') : '')
        + (progress.failed ? ' · ' + progress.failed + ' failed' : '')
        + (progress.remaining ? ' · ' + progress.remaining + ' remaining' : ' · complete');
      const status = document.createElement('span');
      status.className = 'board-metric-backfill-status';
      status.textContent = running ? 'Calculating…'
        : progress.active ? 'Finishing current board…'
        : count && boardMetricPausedBackfills.has(key) ? 'Paused' : '';
      panel.append(meter, summary, status);
      panel.title = 'Each completed win is saved and immediately joins its rank tables. Backfill calculates only missing measurements for wins with saved final boards, including after a reload. Counts cover full-board wins with supported measurement versions in the current mode. Unavailable saved boards stay unmeasured and are excluded from the button count.';
      if (count || running) {
        const button = document.createElement('button');
        button.className = 'board-metric-backfill';
        button.type = 'button';
        button.textContent = running ? 'Stop backfill'
          : (boardMetricPausedBackfills.has(key) ? 'Resume backfill (' : 'Backfill saved wins (') + count + ')';
        button.title = 'Calculate missing board characteristics, including corrected visible 0–1 counts, from saved final-board traces. Stopping saves the current board and pauses before the next.';
        button.addEventListener('click', () => {
          if (boardMetricBackfills.has(key)) {
            boardMetricBackfills.delete(key);
            boardMetricPausedBackfills.add(key);
          } else {
            boardMetricPausedBackfills.delete(key);
            boardMetricBackfills.add(key);
            continueBoardMetricBackfill(key);
          }
          refreshBoardMetricStatus();
        });
        panel.appendChild(button);
      }
      box.appendChild(panel);
    }
    if (progress.failed) {
      const error = document.createElement('div');
      error.className = 'board-metric-backfill-error';
      error.setAttribute('role', 'alert');
      const messages = eligibleBoardWins(key).map((r) => boardMetricJobs.get(r))
        .filter((state) => state?.status === 'error').map((state) => state.error);
      // A failed win leaves the backfill count; a reload tries it again.
      error.replaceChildren('Backfill failed: ' + [...new Set(messages)].join('; ') + ' ', gameReloadButton());
      box.appendChild(error);
    }
  }
  box.hidden = box.childElementCount === 0;
}
