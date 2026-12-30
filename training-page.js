'use strict';

// Training page (docs/product/training.md): the measured state of the
// Expert under-60-seconds plan. storage.js opens the saved-game database;
// training-worker.js reads, replays, and summarizes; this file renders.

const TRAINING_INPUT_LABELS = {
  reveal: 'left click on a covered cell',
  'chord-multi': 'chord that opened two or more cells',
  'chord-single': 'chord that opened one cell',
  flag: 'flag placed',
  unflag: 'flag removed',
  'noop-missing-flag': 'click on a number still missing a flag',
  'noop-extra-flag': 'click on a number with too many flags',
  'noop-finished': 'click on a number with nothing left to open',
  'noop-blank': 'click on an open blank cell',
  'noop-on-flag': 'left click on a flag',
  'noop-right-on-open': 'right click on an open cell',
  'noop-chord-on-unopened': 'both-button release over an unopened cell',
};

const trainingStatus = document.getElementById('training-status');
const trainingStatusReload = document.getElementById('training-status-reload');
trainingStatusReload.addEventListener('click', () => location.reload());

let activeDatabaseInfo = null;
let latestMindMapData = null;
let latestPatternFindsData = null;
let latestTrainingSummary = null;
let trainingBoardPrefs = BoardSettings.fromStored(null);
BoardUI.applyLook(document.documentElement, trainingBoardPrefs);
// The saved move ratings once the userdata read completes, null before; the
// scoreboard drawn meanwhile says they are being read and is drawn again
// then, whichever of that read and the mind-map worker finishes first. A
// failed read sets mentationFeedbackReadFailed, and the scoreboard says so
// beside the status line's error and Reload.
let mentationFeedbackState = null;
let mentationFeedbackReadFailed = false;
let inspectorScoreboardSlot = null;
let problemsDrillSummary = { attempts: 0, lastFlagSolved: 0, pointingRuns: 0, skillDrills: {} };
// The drill counts read as 'reading' until loadProblemsDrillProgress
// settles, then 'read' or 'failed' (problemsDrillFailure). Their open waits
// behind another tab's upgrade or deletion of the problems database (a
// versionless open is never reported blocked), so a read still running
// after PROBLEMS_DRILL_WAIT_MS is 'waiting' and says what can hold it up.
const PROBLEMS_DRILL_WAIT_MS = 10000;
let problemsDrillState = 'reading';
let problemsDrillFailure = null;

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !(event.target instanceof HTMLInputElement) && !(event.target instanceof HTMLTextAreaElement)) {
    location.href = 'index.html';
  }
});

// A launch clicked before saved data has opened waits for it, so the
// requested mode is saved before the game page opens. An open reported as
// failed or blocked keeps its message in view (a blocked open can still
// finish, and then the launch goes ahead); an open still waiting after
// TRAINING_LAUNCH_WAIT_MS says what can hold it up.
const TRAINING_LAUNCH_WAIT_MS = 10000;
let pendingLaunch = null;
let launchWaitTimer = null;
// Set while a launch is saving its mode: the game page opens next, so a
// second click starts nothing; a failed save allows another try.
let launching = false;
// Set once Training has read its data and started its workers. A launch
// clicked before storage opened goes ahead in place of that, so the page
// loads Training when it comes back (a failed save leaves it unloaded too).
let trainingLoaded = false;

// Restored from the back-forward cache after its launch opened the game,
// the page launches again.
window.addEventListener('pageshow', (event) => {
  if (!event.persisted) return;
  launching = false;
  if (db !== null && !trainingLoaded) loadTraining();
});

function launchGameMode(playMode, difficulty = 'expert') {
  if (launching) return;
  if (db === null) {
    pendingLaunch = [playMode, difficulty];
    if (storageOpenFailureShown) return;
    showTrainingStatus('Opening saved data before starting the game\u2026', false);
    clearTimeout(launchWaitTimer);
    launchWaitTimer = setTimeout(() => {
      if (storageOpenFailureShown) return;
      showTrainingStatus('Saved data has not opened after ' + TRAINING_LAUNCH_WAIT_MS / 1000
        + ' s, so the game has not started: another tab of this site may be holding it. '
        + 'Close the other tabs of this site, then reload this page.', true);
    }, TRAINING_LAUNCH_WAIT_MS);
    return;
  }
  launching = true;
  const attempt = launchModeSaves.attempt();
  persistSettingsEntries([[['difficulty'], difficulty], [['playMode'], playMode]], () => {
    attempt.saved();
    location.href = 'index.html';
  }, () => {
    launching = false;
    attempt.failed();
  });
}

for (const btn of document.querySelectorAll('[data-launch-mode]')) {
  btn.addEventListener('click', () => {
    launchGameMode(btn.dataset.launchMode, btn.dataset.launchDiff || 'expert');
  });
}

function trainingReloadButton() {
  const reload = trainingElement('button', 'ui-button', 'Reload the page');
  reload.type = 'button';
  reload.addEventListener('click', () => location.reload());
  return reload;
}

// The status line shows the newest error that still holds, with the reload
// button, else the page's own status (what it is reading or waiting for, or
// the summary's counts). An error holds until its operation succeeds: one
// reported while the database opened (a blocked open, a launch still
// waiting) until the open succeeds, a launch's failed save until a launch
// saves, any other (a closed database, a failed read, a failed worker) until
// the page reloads. So a summary arriving late never hides a failure.
const trainingReadingStatus = trainingStatus.textContent;
let trainingPageStatus = trainingReadingStatus;
let heldStatusErrors = [];

function renderTrainingStatus() {
  const isError = heldStatusErrors.length > 0;
  trainingStatus.textContent = isError ? heldStatusErrors.at(-1).text : trainingPageStatus;
  trainingStatus.classList.toggle('training-error', isError);
  trainingStatusReload.hidden = !isError;
}

// The save attempt whose failure storage.js reports next: onFailed runs just
// before storageFailure, so the held error records which attempt it is.
let failingSaveAttempt = null;

function showTrainingStatus(text, isError) {
  if (isError) {
    heldStatusErrors.push({ text, whileOpening: db === null, saveAttempt: failingSaveAttempt });
    failingSaveAttempt = null;
  } else trainingPageStatus = text;
  renderTrainingStatus();
}

function releaseTrainingStatusErrors(released) {
  heldStatusErrors = heldStatusErrors.filter((held) => !released(held));
  renderTrainingStatus();
}

// One kind of save that can be tried again. An attempt that saves withdraws
// the failures of the attempts of its kind that started before it; one that
// started later failed after it (say, once the database closed) and stays.
function retriedSave() {
  const kind = Symbol('retried save');
  let started = 0;
  return {
    attempt() {
      const attempt = { kind, order: ++started };
      return {
        failed: () => { failingSaveAttempt = attempt; },
        saved: () => releaseTrainingStatusErrors((held) => held.saveAttempt !== null
          && held.saveAttempt.kind === attempt.kind && held.saveAttempt.order < attempt.order),
      };
    },
  };
}
const launchModeSaves = retriedSave();
const feedbackImportSaves = retriedSave();

function storageFailure(what) {
  showTrainingStatus(what, true);
  throw new Error(what);
}

// The problems page's drill counts, from its database once the player has
// opened that page (opening it by name here would create an empty one); a
// store that page has not created yet holds nothing.
async function loadProblemsDrillProgress() {
  // Opening without a version aborts the upgrade that would create the
  // database, so an absent one (never opened, or deleted by another tab a
  // moment ago) is never created here empty: the problems page's upgrade
  // would then skip creating its stores.
  let existed = true;
  const pdb = await new Promise((resolve, reject) => {
    const request = indexedDB.open(PROBLEM_DB_NAME);
    request.onupgradeneeded = (event) => {
      if (event.oldVersion === 0) {
        existed = false;
        event.target.transaction.abort();
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      if (existed) reject(request.error);
      else resolve(null);
    };
  });
  if (pdb === null) return;
  pdb.onversionchange = () => pdb.close();
  try {
    const reads = [
      [ATTEMPT_STORE, (store) => store.count()],
      [POINTING_STORE, (store) => store.count()],
      [DRILL_STORE, (store) => store.getAll()],
      [PREFERENCE_STORE, (store) => store.get('skillDrills')],
    ].filter(([name]) => pdb.objectStoreNames.contains(name));
    if (reads.length === 0) return;
    const results = await new Promise((resolve, reject) => {
      const tx = pdb.transaction(reads.map(([name]) => name));
      const requests = reads.map(([name, read]) => [name, read(tx.objectStore(name))]);
      tx.oncomplete = () => resolve(new Map(requests.map(([name, request]) => [name, request.result])));
      tx.onabort = () => reject(new Error('reading the problems page\u2019s drills failed: ' + transactionAbortError(tx)));
    });
    if (results.has(ATTEMPT_STORE)) problemsDrillSummary.attempts = results.get(ATTEMPT_STORE);
    if (results.has(POINTING_STORE)) problemsDrillSummary.pointingRuns = results.get(POINTING_STORE);
    if (results.has(DRILL_STORE)) {
      problemsDrillSummary.lastFlagSolved = results.get(DRILL_STORE)
        .filter((attempt) => attempt.protocol === 'last-flag-v1' && attempt.outcome === 'solved').length;
    }
    // Absent until the problems page first saves a skill drill.
    if (results.get(PREFERENCE_STORE) !== undefined) problemsDrillSummary.skillDrills = results.get(PREFERENCE_STORE);
  } finally {
    pdb.close();
  }
}

function userdataReady() {
  releaseTrainingStatusErrors((held) => held.whileOpening);
  if (pendingLaunch !== null) {
    clearTimeout(launchWaitTimer);
    const [playMode, difficulty] = pendingLaunch;
    pendingLaunch = null;
    launchGameMode(playMode, difficulty);
    return;
  }
  loadTraining();
}

function loadTraining() {
  trainingLoaded = true;
  // Returning from the game, the page last said it was opening saved data.
  showTrainingStatus(trainingReadingStatus, false);
  const database = { name: DB_NAME, version: db.version, recordStore: RECORD_STORE, traceStore: TRACE_STORE };
  activeDatabaseInfo = database;

  // The problems page's drill counts, read whether or not the userdata read
  // below succeeds. A failure shows beside the counts (the status line is
  // the summary's) and is thrown for the error bar.
  const showDrillState = (state) => {
    problemsDrillState = state;
    if (latestMindMapData !== null) renderTrainingMindMap(latestMindMapData);
  };
  const drillWait = setTimeout(() => showDrillState('waiting'), PROBLEMS_DRILL_WAIT_MS);
  loadProblemsDrillProgress().then(() => {
    clearTimeout(drillWait);
    showDrillState('read');
  }, (error) => {
    clearTimeout(drillWait);
    problemsDrillFailure = 'Problems drill counts failed: ' + error.message + '; reload this page to try again.';
    showDrillState('failed');
    throw new Error(problemsDrillFailure);
  });

  const worker = new Worker('training-worker.js?v=20261230-recover-early-chords');
  worker.onmessage = ({ data }) => {
    worker.terminate();
    if (data.error !== undefined) showTrainingStatus('Training summary failed: ' + data.error, true);
    else if (data.summary === null) showTrainingStatus('No saved Expert games in this browser for this site yet.', false);
    else {
      latestTrainingSummary = data.summary;
      renderTraining(data.summary);
    }
  };
  worker.onerror = (event) => {
    worker.terminate();
    showTrainingStatus('Training worker failed: ' + event.message, true);
  };
  worker.postMessage({ database });

  const mindMapWorker = new Worker('mind-map-worker.js?v=20261229-layout-audio-quiet');
  mindMapWorker.onmessage = ({ data }) => {
    mindMapWorker.terminate();
    if (data.error !== undefined) renderTrainingMindMapError('Mind-map failed: ' + data.error);
    else if (data.mindMap !== null) {
      latestMindMapData = data.mindMap;
      renderTrainingMindMap(data.mindMap);
      renderTrainingInspector(data.mindMap);
    }
  };
  mindMapWorker.onerror = (event) => {
    mindMapWorker.terminate();
    renderTrainingMindMapError('Mind-map worker failed: ' + event.message);
  };
  mindMapWorker.postMessage({ database });

  const switchWorker = new Worker('switch-cost-worker.js?v=20261228-flag-on-release');
  switchWorker.onmessage = ({ data }) => {
    switchWorker.terminate();
    if (data.error !== undefined) renderTrainingSwitchCostError('Button switch cost failed: ' + data.error);
    else renderTrainingSwitchCost(data.switchCost);
  };
  switchWorker.onerror = (event) => {
    switchWorker.terminate();
    renderTrainingSwitchCostError('Button switch cost worker failed: ' + event.message);
  };
  switchWorker.postMessage({ database });

  const patternWorker = new Worker('pattern-worker.js?v=20261228-flag-on-release');
  patternWorker.onmessage = ({ data }) => {
    if (data.progress !== undefined) {
      renderTrainingPatternsProgress(data.progress);
      return;
    }
    patternWorker.terminate();
    if (data.error !== undefined) renderTrainingPatternsError('Patterns failed: ' + data.error);
    else {
      latestPatternFindsData = data.patternFinds;
      renderTrainingPatterns(data.patternFinds);
    }
  };
  patternWorker.onerror = (event) => {
    patternWorker.terminate();
    renderTrainingPatternsError('Patterns worker failed: ' + event.message);
  };
  patternWorker.postMessage({ database, job: 'summary' });

  // Last: when the connection is already closing, creating this read's
  // transaction throws, and the drill counts and workers above, which
  // open their own connections, still run.
  readAllUserdata((got) => {
    trainingBoardPrefs = BoardSettings.fromStored(got.settings);
    BoardUI.applyLook(document.documentElement, trainingBoardPrefs);
    mentationFeedbackState = got.mentationFeedback !== undefined ? got.mentationFeedback : mentationFeedbackWith(undefined, []);
    if (latestMindMapData !== null) renderTrainingMindMap(latestMindMapData);
    if (latestPatternFindsData !== null) renderTrainingPatterns(latestPatternFindsData);
    if (inspectorScoreboardSlot !== null) renderInspectorScoreboard(inspectorScoreboardSlot);
  }, () => {
    mentationFeedbackReadFailed = true;
    if (inspectorScoreboardSlot !== null) renderInspectorScoreboard(inspectorScoreboardSlot);
  });
}

function trainingElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function trainingDate(ms) {
  const date = new Date(ms);
  return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0')
    + '-' + String(date.getDate()).padStart(2, '0');
}

function trainingNumber(value, digits) {
  return value === null ? 'not measured' : value.toFixed(digits);
}

function trainingSeconds(value, digits) {
  return value === null ? 'not measured' : value.toFixed(digits) + ' s';
}

function trainingSignedSeconds(value) {
  return (value > 0 ? '+' : value < 0 ? '\u2212' : '') + Math.abs(value).toFixed(1) + ' s';
}

const TRAINING_CHANGE_MAX_DIGITS = 4;
const TRAINING_CHANGE_TINY = '<0.' + '0'.repeat(TRAINING_CHANGE_MAX_DIGITS - 1) + '1%';

function trainingSignedNumber(value, digits) {
  if (!Number.isFinite(value)) throw new Error('trainingSignedNumber requires a finite value, got ' + value);
  const text = Math.abs(value).toFixed(digits);
  return (value < 0 && Number(text) !== 0 ? '\u2212' : '+') + text;
}

function trainingChangePercent(value, digits) {
  if (!Number.isFinite(value)) throw new Error('trainingChangePercent requires a finite value, got ' + value);
  if (value !== 0 && Number(Math.abs(value).toFixed(TRAINING_CHANGE_MAX_DIGITS)) === 0) {
    return (value < 0 ? '\u2212' : '+') + TRAINING_CHANGE_TINY;
  }
  return trainingSignedNumber(value, digits) + '%';
}

// The fewest decimals, from 1 up to TRAINING_CHANGE_MAX_DIGITS, at which no
// value that is non-zero at that cap reads as zero.
function trainingChangeDigits(values) {
  let digits = 1;
  while (digits < TRAINING_CHANGE_MAX_DIGITS && values.some((value) => value !== 0
    && Number(Math.abs(value).toFixed(TRAINING_CHANGE_MAX_DIGITS)) !== 0
    && Number(Math.abs(value).toFixed(digits)) === 0)) {
    digits++;
  }
  return digits;
}

// Decimals for both windows' relative change and its interval ends, shared
// by the verdict and the table so the two show the same values: no non-zero
// value reads as zero and, after a reliable change, the two estimates gain
// decimals until they differ (up to TRAINING_CHANGE_MAX_DIGITS).
function trainingWindowDigits(latest, earlier, changed) {
  const measured = [latest, earlier].filter((fit) => fit.status === 'measured');
  let digits = trainingChangeDigits(measured.flatMap((fit) => [fit.percent, fit.percentLow, fit.percentHigh]));
  while (changed && digits < TRAINING_CHANGE_MAX_DIGITS
    && trainingChangePercent(earlier.percent, digits) === trainingChangePercent(latest.percent, digits)) {
    digits++;
  }
  return digits;
}

function trainingSignedMs(value) {
  return trainingSignedNumber(value, 0) + ' ms';
}

function trainingSignedBoardSeconds(ms) {
  return trainingSignedNumber(ms / 1000, Math.abs(ms) < 9995 ? 2 : 1) + ' s';
}

function trainingPercent(value) {
  return value === null ? 'not measured' : Math.round(value * 100) + '%';
}

function trainingCriterionText(criterion, value) {
  return criterion.percent ? trainingPercent(value) : trainingNumber(value, criterion.digits);
}

function trainingTable(headings, rows, numericColumns) {
  const table = trainingElement('table', 'training-table');
  const head = table.createTHead().insertRow();
  headings.forEach((heading, i) => {
    const cell = trainingElement('th', numericColumns.includes(i) ? 'training-number' : '', heading.text);
    cell.scope = 'col';
    if (heading.help) cell.title = heading.help;
    head.appendChild(cell);
  });
  const body = table.createTBody();
  for (const row of rows) {
    const tr = body.insertRow();
    if (row.className) tr.className = row.className;
    row.cells.forEach((value, i) => {
      tr.appendChild(trainingElement('td', numericColumns.includes(i) ? 'training-number' : '', value));
    });
  }
  return table;
}

function renderTrainingNow(summary) {
  const cards = document.getElementById('training-now-cards');
  const stageIndex = summary.stages.findIndex((stage) => stage.id === summary.currentStageId);
  const items = [
    { label: 'best Expert win', value: summary.best === null ? 'no wins yet' : (summary.best.timeMs / 1000).toFixed(3) + ' s',
      detail: summary.best === null ? '' : '3BV ' + summary.best.bv3 + ', ' + trainingDate(summary.best.endedAt) },
    { label: 'median win', value: trainingSeconds(summary.pace.medianWinS, 1),
      detail: 'latest ' + summary.pace.wins + ' wins' },
    { label: '3BV/s', value: trainingNumber(summary.pace.median3bvPerS, 2), detail: 'median, latest ' + summary.pace.wins + ' wins' },
    { label: 'IOE', value: trainingNumber(summary.pace.medianIoe, 2),
      detail: '3BV per input, median, ' + summary.pace.inputMeasuredWins + ' wins' },
    { label: 'seconds per input', value: trainingNumber(summary.pace.medianSecondsPerInput, 3),
      detail: 'median, ' + summary.pace.inputMeasuredWins + ' wins' },
    { label: 'wins under 60 s', value: String(summary.goalWins), detail: 'of ' + summary.wins + ' wins, ' + summary.games + ' games' },
    { label: 'current stage', value: stageIndex === -1 ? 'all complete' : (stageIndex + 1) + ' of ' + summary.stages.length,
      detail: stageIndex === -1 ? '' : summary.stages[stageIndex].title },
  ];
  cards.replaceChildren(...items.map((item) => {
    const card = trainingElement('div', 'training-card');
    card.append(trainingElement('span', 'training-card-label', item.label),
      trainingElement('span', 'training-card-value', item.value),
      trainingElement('span', 'training-card-detail', item.detail));
    return card;
  }));
}

function renderTrainingStages(summary) {
  const list = document.getElementById('training-stage-list');
  list.replaceChildren(...summary.stages.map((stage, i) => {
    const block = trainingElement('div', 'training-stage');
    const state = stage.complete ? 'complete' : stage.id === summary.currentStageId ? 'current' : 'later';
    block.classList.add('training-stage-' + state);
    const heading = trainingElement('h3', '', (i + 1) + '. ' + stage.title);
    heading.appendChild(trainingElement('span', 'training-stage-state', state === 'later' ? 'not started' : state));
    block.appendChild(heading);
    block.appendChild(trainingTable(
      [{ text: 'measure' }, { text: 'now' }, { text: 'target' }, { text: 'met' }, { text: 'measured over' }],
      stage.criteria.map((c) => ({
        className: c.met ? 'training-met' : 'training-unmet',
        cells: [c.label, trainingCriterionText(c, c.value),
          (c.better === 'lower' ? 'at most ' : 'at least ') + trainingCriterionText(c, c.target),
          c.met ? 'yes' : 'no', c.sampleSize],
      })), [1, 2]));
    return block;
  }));
  for (const block of document.querySelectorAll('.training-plan-block')) {
    block.classList.toggle('training-plan-current', block.id === 'training-plan-' + summary.currentStageId);
  }
}

function renderTrainingBudget(summary) {
  const content = document.getElementById('training-budget-content');
  const budget = summary.budget;
  const coverage = summary.replayStatus;
  const notReplayed = summary.pace.wins - coverage.replayed;
  const coverageText = 'Replayed ' + coverage.replayed + ' of the latest ' + summary.pace.wins + ' wins from their saved inputs'
    + (notReplayed === 0 ? '.' : ' (' + [
      coverage['no-trace'] ? coverage['no-trace'] + ' without a saved trace' : '',
      coverage['no-layout'] ? coverage['no-layout'] + ' without a rebuildable board' : '',
      coverage.diverged ? coverage.diverged + ' changed by Guardian Angel' : '',
      coverage['no-reveal'] ? coverage['no-reveal'] + ' without a recorded reveal' : '',
    ].filter(Boolean).join(', ') + ').');
  if (budget === null) {
    content.replaceChildren(trainingElement('p', '', coverageText));
    return;
  }
  const total = budget.secondsPerWin;
  const rows = budget.kinds.filter((k) => k.countPerWin > 0).map((k) => ({
    className: k.kind.startsWith('noop-') ? 'training-waste' : '',
    cells: [TRAINING_INPUT_LABELS[k.kind], k.countPerWin.toFixed(1), k.secondsPerWin.toFixed(1),
      Math.round(100 * k.secondsPerWin / total) + '%'],
  }));
  rows.push({ className: 'training-total', cells: ['all inputs', budget.inputsPerWin.toFixed(1), total.toFixed(1), '100%'] });
  const table = trainingTable([
    { text: 'input' },
    { text: 'per win' },
    { text: 'seconds per win', help: 'The time before each input, grouped by what the input did.' },
    { text: 'share of time' },
  ], rows, [1, 2, 3]);
  const flags = budget.flagsPerWin;
  const facts = trainingElement('dl', 'training-facts');
  const fact = (term, value, help) => {
    const dt = trainingElement('dt', '', term);
    if (help) dt.title = help;
    facts.append(dt, trainingElement('dd', '', value));
  };
  fact('pauses over 1 s', budget.pausesPerWin.toFixed(1) + ' per win, ' + budget.pauseSecondsPerWin.toFixed(1) + ' s',
    'Gaps longer than one second before an input: reading, deciding, or looking for the next move.');
  fact('flags per win', flags.usedByMultiChord.toFixed(1) + ' used by a chord that opened two or more cells, '
    + flags.usedOnlyBySingleChord.toFixed(1) + ' used only by one-cell chords, ' + flags.neverUsed.toFixed(1)
    + ' never used, ' + flags.removed.toFixed(1) + ' removed again (' + flags.onSafeCell.toFixed(1) + ' on safe cells)');
  fact('removable inputs', budget.removableInputsPerWin.toFixed(1) + ' per win, ' + budget.removableSecondsPerWin.toFixed(1) + ' s',
    'Every no-op click, every flag removed again together with its removal, every flag no chord used, and every flag used only by chords that opened one cell (clicking that cell directly costs the same one input).');
  fact('the same wins without those inputs\u2019 time', 'median ' + budget.medianWithoutRemovableS.toFixed(1) + ' s; '
    + budget.withoutRemovableUnderGoal + ' of ' + budget.wins + ' under 60 s',
    'Each win\u2019s time minus the gaps before its removable inputs. Arithmetic on the recorded games, not a prediction: it assumes nothing else about the game changes.');
  const methodNote = trainingElement('p', 'training-inline-def',
    'How this table relates to the mind-map above: this table partitions 100% of whole-game clock time from input trigger to input trigger (left-button release to right-button press or next left-button release, which includes the ~62 ms mechanical left-button hold). The mind-map above measures press-to-press decision time (button-down to button-down) so left-click reveals and right-click flags are compared without button-hold bias.');
  content.replaceChildren(trainingElement('p', '', coverageText), methodNote, table, facts);
}

const TRAINING_SWITCH_COST_BOARDS = [
  ['Beginner', '9x9/10@standard'],
  ['Intermediate', '16x16/40@standard'],
  ['Expert', '30x16/99@standard'],
];

function renderTrainingSwitchCostError(message) {
  const section = document.getElementById('training-switch-cost');
  const content = document.getElementById('training-switch-cost-content');
  section.dataset.status = 'error';
  content.replaceChildren(trainingElement('p', 'training-error', message), trainingReloadButton());
  section.hidden = false;
}

function trainingSwitchCostVerdict(data) {
  const { latest, earlier, comparison, windowGames, minGames } = data;
  if (latest.status === 'too-few-games') {
    return 'Needs at least ' + minGames + ' flagged standard games with a saved trace and short-range '
      + 'flag/chord pairs before estimating a switch cost (' + latest.games + ' measured so far).';
  }
  if (latest.status === 'not-measurable') {
    return 'The latest ' + latest.games + ' flagged standard games do not have enough varied short-range '
      + 'flag/chord pairs to separate a button switch cost yet.';
  }
  if (comparison.status !== 'compared') {
    return 'Latest ' + latest.games + ' flagged standard games: ' + trainingSignedMs(latest.msPerSwitch)
      + ' per short-range button switch (95% interval ' + trainingSignedNumber(latest.msPerSwitchLow, 0) + ' to '
      + trainingSignedNumber(latest.msPerSwitchHigh, 0) + ' ms). Earlier ' + windowGames + ' needs at least ' + minGames
      + ' older measured games before comparing (' + earlier.games + ' so far).';
  }
  // The test and the change reported are both on the relative change per
  // switch; extra ms per switch also scales with each window's median
  // switched gap, so when the ms shown moved another way the note says why.
  const changeValues = [comparison.factorChangePercent, comparison.factorChangePercentLow, comparison.factorChangePercentHigh];
  // The estimate and both interval ends share one precision, and no non-zero
  // value reads as zero (smaller ones read as +<0.0001% or −<0.0001%), so the
  // signs shown always agree with the verdict. The windows' values come out
  // as in the table (trainingWindowDigits); if they still match at the cap
  // after a reliable change, the sentence says so.
  const changePercent = (value) => trainingChangePercent(value, trainingChangeDigits(changeValues));
  const windowDigits = trainingWindowDigits(latest, earlier, comparison.changed);
  const earlierShown = trainingChangePercent(earlier.percent, windowDigits);
  const latestShown = trainingChangePercent(latest.percent, windowDigits);
  const windows = comparison.changed && earlierShown === latestShown
    ? 'stayed at ' + latestShown + ' to ' + TRAINING_CHANGE_MAX_DIGITS + ' decimal places'
    : 'went from ' + earlierShown + ' to ' + latestShown;
  const outcome = !comparison.changed
    ? 'the interval includes zero, so no reliable change yet.'
    : comparison.direction === 'lower'
      ? 'the interval excludes zero: switching costs less.'
      : 'the interval excludes zero: switching costs more.';
  const verdict = 'Change from earlier ' + earlier.games + ' to latest ' + latest.games + ' games: the relative change per '
    + 'switch ' + windows + ', so a switched press against a '
    + 'same-button press changed by ' + changePercent(changeValues[0]) + ' (95% interval '
    + changePercent(changeValues[1]) + ' to ' + changePercent(changeValues[2]) + ') \u2014 ' + outcome;
  const shownMsChange = Number(latest.msPerSwitch.toFixed(0)) - Number(earlier.msPerSwitch.toFixed(0));
  if (shownMsChange === 0 || Math.sign(shownMsChange) === Math.sign(comparison.deltaBeta)) return verdict;
  return verdict + ' Extra time per switch went from ' + trainingSignedMs(earlier.msPerSwitch) + ' to '
    + trainingSignedMs(latest.msPerSwitch) + ' because it is the relative change applied to each window\'s median '
    + 'switched gap (' + Math.round(earlier.medianSwitchMs) + ' ms earlier, ' + Math.round(latest.medianSwitchMs)
    + ' ms latest); the test compares the relative change.';
}

function renderTrainingSwitchCost(data) {
  const section = document.getElementById('training-switch-cost');
  const content = document.getElementById('training-switch-cost-content');
  if (data.totalFlaggedGames === 0) {
    section.dataset.status = 'empty';
    section.hidden = true;
    return;
  }
  const lead = trainingElement('p', '',
    'Extra time when switching between right-click flags and left-click chords on short-range pairs (at most '
    + data.maxCells + ' squares apart) across standard games that placed at least one flag (no-mark games excluded). '
    + 'Controlled for move type, cursor travel, cells opened, and board progress.');
  const { latest, earlier, windowGames, comparison } = data;
  const cell = (fit, format) => (fit.status === 'measured' ? format(fit) : 'not measured');
  const windowDigits = trainingWindowDigits(latest, earlier, comparison.status === 'compared' && comparison.changed);
  const windowPercent = (fit) => trainingChangePercent(fit.percent, windowDigits) + ' (95% '
    + trainingChangePercent(fit.percentLow, windowDigits) + ' to ' + trainingChangePercent(fit.percentHigh, windowDigits) + ')';
  const boardRow = ([name, key]) => {
    const hasBoard = (latest.perGame !== null && latest.perGame[key] !== undefined)
      || (earlier.perGame !== null && earlier.perGame[key] !== undefined);
    if (!hasBoard) return [];
    const of = (fit) => (fit.perGame !== null && fit.perGame[key] !== undefined
      ? trainingSignedBoardSeconds(fit.perGame[key].meanMs) : '\u2013');
    return [{ cells: ['per ' + name + ' flagged game', of(latest), of(earlier)] }];
  };
  const rows = [
    { cells: ['extra time per switch',
      cell(latest, (f) => trainingSignedMs(f.msPerSwitch) + ' (95% ' + trainingSignedNumber(f.msPerSwitchLow, 0) + ' to ' + trainingSignedNumber(f.msPerSwitchHigh, 0) + ' ms)'),
      cell(earlier, (f) => trainingSignedMs(f.msPerSwitch) + ' (95% ' + trainingSignedNumber(f.msPerSwitchLow, 0) + ' to ' + trainingSignedNumber(f.msPerSwitchHigh, 0) + ' ms)')] },
    { cells: ['relative change', cell(latest, windowPercent), cell(earlier, windowPercent)] },
    { cells: ['median switched gap',
      cell(latest, (f) => Math.round(f.medianSwitchMs) + ' ms'),
      cell(earlier, (f) => Math.round(f.medianSwitchMs) + ' ms')] },
    { cells: ['short-range pairs that switch',
      cell(latest, (f) => Math.round(f.switchShare * 100) + '%'),
      cell(earlier, (f) => Math.round(f.switchShare * 100) + '%')] },
    ...TRAINING_SWITCH_COST_BOARDS.flatMap(boardRow),
    { cells: ['measured flagged games',
      latest.games + ' (' + latest.transitions.toLocaleString() + ' pairs)',
      earlier.games + ' (' + earlier.transitions.toLocaleString() + ' pairs)'] },
  ];
  const table = trainingTable([
    { text: 'measure' },
    { text: 'latest ' + windowGames },
    { text: 'earlier ' + windowGames },
  ], rows, [1, 2]);
  const verdict = trainingElement('p', 'training-switch-cost-verdict', trainingSwitchCostVerdict(data));
  const scopeNote = data.totalStandardGames > data.totalFlaggedGames
    ? [trainingElement('p', '',
      'Counted ' + data.totalFlaggedGames + ' flagged standard games; skipped '
      + (data.totalStandardGames - data.totalFlaggedGames) + ' no-mark or flag-blocked standard games.')]
    : [];
  content.replaceChildren(lead, table, verdict, ...scopeNote);
  section.dataset.status = 'ready';
  section.hidden = false;
}

function renderTrainingPatternsProgress(progress) {
  const section = document.getElementById('training-patterns');
  section.dataset.status = 'loading';
  document.getElementById('training-patterns-content').replaceChildren(trainingElement('p', '',
    'Reading your traced games: ' + progress.done.toLocaleString() + ' of ' + progress.total.toLocaleString() + '…'));
  section.hidden = false;
}

// Shown in the section with a reload, then thrown so the error bar names it too.
function renderTrainingPatternsError(message) {
  const section = document.getElementById('training-patterns');
  section.dataset.status = 'error';
  document.getElementById('training-patterns-content').replaceChildren(
    trainingElement('p', 'training-error', message), trainingReloadButton());
  section.hidden = false;
  throw new Error(message);
}

function trainingPatternRate(stats) {
  return Math.round(stats.foundRate * 100) + '% (' + Math.round(stats.foundRate95[0] * 100) + '–'
    + Math.round(stats.foundRate95[1] * 100) + '%)';
}

function trainingPatternPoints(value) {
  return trainingSignedNumber(value * 100, 1);
}

function renderTrainingPatterns(data) {
  const section = document.getElementById('training-patterns');
  const content = document.getElementById('training-patterns-content');
  if (data.records === 0) {
    section.dataset.status = 'empty';
    content.replaceChildren();
    section.hidden = true;
    return;
  }
  const rows = data.rows.filter((r) => r.all.decided > 0);
  const lead = trainingElement('p', 'training-inline-def',
    'A pattern is the only way forward when no number can be counted out and no chord is ready, but a pattern proves '
    + 'a square safe. Found = you then played a square a pattern proves (opened it, flagged it, or chorded open only '
    + 'proven squares); missed = you opened a square nothing proves, or a mine. Each pattern row counts the positions '
    + 'where it was the only pattern on offer. Time to find is press to press from the move after which a pattern was the only way forward.');
  const table = trainingElement('table', 'training-table');
  const head = table.createTHead().insertRow();
  const latestLabel = 'latest ' + data.latestGames.toLocaleString() + ' games';
  [
    { text: 'shape' },
    { text: 'pattern' },
    { text: 'times only way forward', num: true },
    { text: 'found (95% interval)', num: true },
    { text: 'missed', num: true },
    { text: 'games lost on a miss', num: true },
    { text: 'median time to find (of timed finds)', num: true },
    { text: 'found in ' + latestLabel, num: true },
    { text: 'change from earlier games (points, 95% interval)', num: true },
  ].forEach((col) => {
    const th = trainingElement('th', col.num ? 'training-number' : '', col.text);
    th.scope = 'col';
    head.appendChild(th);
  });
  const body = table.createTBody();
  for (const r of rows) {
    const tr = body.insertRow();
    const shapeTd = trainingElement('td', '');
    if (r.diagram !== null) shapeTd.appendChild(renderTrainingMiniBoard(r.diagram, false));
    const nameTd = trainingElement('td', '');
    nameTd.appendChild(trainingElement('div', 'training-trait-title', r.label));
    const number = (text) => trainingElement('td', 'training-number', text);
    const latest = r.latest.decided === 0 ? '–'
      : Math.round(r.latest.foundRate * 100) + '% of ' + r.latest.decided.toLocaleString();
    const change = r.change !== null
      ? trainingPatternPoints(r.change.points) + ' (' + trainingPatternPoints(r.change.points95[0]) + ' to '
        + trainingPatternPoints(r.change.points95[1]) + ')'
      : 'needs ' + data.minCompare + ' earlier and ' + data.minCompare + ' latest';
    tr.append(shapeTd, nameTd,
      number(r.all.decided.toLocaleString()),
      number(trainingPatternRate(r.all)),
      number((r.all.decided - r.all.found).toLocaleString()),
      number(r.all.lostGames.toLocaleString()),
      number(r.all.findTimeMs === null ? '–'
        : Math.round(r.all.findTimeMs.median) + ' ms of ' + r.all.findTimeMs.n.toLocaleString()),
      number(latest),
      number(change));
  }
  const notCounted = [];
  if (data.untraced > 0) notCounted.push(data.untraced.toLocaleString() + ' without a saved trace');
  for (const [status, n] of Object.entries(data.notReplayed)) {
    notCounted.push(n.toLocaleString() + ' that could not be replayed (' + status + ')');
  }
  const scope = trainingElement('p', '',
    'From ' + data.games.toLocaleString() + ' traced Standard games on all three sizes'
    + (data.latestFrom === null ? '' : '; the latest ' + data.latestGames.toLocaleString() + ' since '
      + trainingDate(data.latestFrom))
    + '.' + (notCounted.length === 0 ? '' : ' Not counted: ' + notCounted.join(', ') + '.'));
  // With games saved but no position decided yet, the scope line still says
  // which games were read and which were not.
  const drill = trainingElement('a', 'training-drill-link', 'Practise the 1-1 and 1-2 positions you missed \u2192');
  drill.href = 'problems.html#problems-missed';
  content.replaceChildren(...(rows.length === 0
    ? [trainingElement('p', '', 'No position yet where a pattern was the only way forward and you then opened a square.')]
    : [lead, table, drill]), scope);
  section.dataset.status = 'ready';
  section.hidden = false;
}

function renderTrainingOpenings(summary) {
  const content = document.getElementById('training-openings-content');
  const o = summary.openings;
  if (o.starts === 0) {
    content.replaceChildren(trainingElement('p', '', 'Games record their first click from 2026-09-27 on; no Expert game here has it yet.'));
    return;
  }
  const share = (part, whole) => (whole === 0 ? 'not measured' : trainingPercent(part / whole));
  const table = trainingTable([{ text: 'measure' }, { text: 'share' }, { text: 'of games' }], [
    { cells: ['first click in a corner', share(o.cornerStarts, o.starts), String(o.starts)] },
    { cells: ['corner first clicks that opened a zero', share(o.cornerOpened, o.cornerStarts), String(o.cornerStarts)] },
    { cells: ['won after an opening', share(o.openedWins, o.openedStarts), String(o.openedStarts)] },
    { cells: ['won after a numbered start', share(o.numberedWins, o.numberedStarts), String(o.numberedStarts)] },
  ], [1, 2]);
  const notes = [
    'A corner click opens a zero about half the time by chance. The plan restarts a numbered start with Space;'
      + ' a restarted game is not recorded, so the ' + o.numberedStarts + ' numbered starts above were played on.',
  ];
  if (o.notRebuildable > 0) notes.push(o.notRebuildable + ' games on boards from other generators are not counted.');
  content.replaceChildren(table, ...notes.map((text) => trainingElement('p', '', text)));
}

function renderTrainingWeeks(summary) {
  const content = document.getElementById('training-weeks-content');
  const table = trainingTable([
    { text: 'week of' }, { text: 'games' }, { text: 'wins' }, { text: 'best' }, { text: 'median win' },
    { text: '3BV/s' }, { text: 'top-3 3BV/s', help: 'Average of the 3 fastest 3BV/s Expert wins in that week (shown when 3+ wins).' },
    { text: 'IOE', help: '3BV divided by all inputs, no-ops included.' }, { text: 'sec/input' },
    { text: '20 s+ runs', help: 'Games lasting at least 20 seconds.' },
    { text: '20 s+ won', help: 'Share of games lasting at least 20 seconds that ended in a win.' },
  ], summary.weeks.map((week) => ({
    cells: [trainingDate(week.weekStartMs), String(week.games), String(week.wins),
      week.bestMs === null ? '' : (week.bestMs / 1000).toFixed(1) + ' s',
      week.medianWinS === null ? '' : week.medianWinS.toFixed(1) + ' s',
      week.median3bvPerS === null ? '' : week.median3bvPerS.toFixed(2),
      week.top3BvPerS === null ? '' : week.top3BvPerS.toFixed(2),
      week.medianIoe === null ? '' : week.medianIoe.toFixed(2),
      week.medianSecondsPerInput === null ? '' : week.medianSecondsPerInput.toFixed(2),
      week.runs === 0 ? '' : String(week.runs),
      week.conversion === null ? '' : Math.round(week.conversion * 100) + '%'],
  })), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  table.classList.add('training-weeks-table');
  content.replaceChildren(table);
}

function trainingRuleText(comparison) {
  const rule = comparison.rule;
  if (rule === null) {
    return 'Block rule: ' + comparison.comparablePairs + ' of the ' + comparison.rulePairs
      + ' block pairs it needs so far (a pair counts when both blocks have a win).';
  }
  const verdict = rule.stateBetter === null ? 'undecided: one side has no game reaching 20 s'
    : rule.stateBetter ? 'better with the state' : 'not better with the state';
  return 'Block rule, decided on the first ' + comparison.rulePairs + ' pairs: faster with the state in '
    + rule.faster + ' of ' + comparison.rulePairs + '; games reaching 20 s won ' + trainingPercent(rule.lateWith)
    + ' with, ' + trainingPercent(rule.lateWithout) + ' without. Result: ' + verdict + '.';
}

function trainingStateUnplacedText(comparison) {
  const games = (count) => count + (count === 1 ? ' game' : ' games');
  const parts = [];
  if (comparison.unplacedWithState > 0) parts.push(games(comparison.unplacedWithState) + ' with this state');
  if (comparison.unplacedWithoutState > 0) {
    parts.push(games(comparison.unplacedWithoutState) + ' without it that may have been played on '
      + (comparison.days === 1 ? 'that day' : 'those days'));
  }
  if (parts.length === 0) return null;
  return 'Not counted, as no time zone was saved with them: ' + parts.join(' and ') + '.';
}

function renderTrainingStates(summary) {
  const list = document.getElementById('training-states-list');
  if (summary.stateComparisons.length === 0) {
    list.replaceChildren(trainingElement('p', '', 'No Expert game carries a state yet.'));
    return;
  }
  list.replaceChildren(...summary.stateComparisons.map((comparison) => {
    const block = trainingElement('div', 'training-state');
    const heading = trainingElement('h3', '', comparison.state);
    heading.appendChild(trainingElement('span', 'training-stage-state',
      comparison.days + (comparison.days === 1 ? ' day, ' : ' days, ') + comparison.blocks + ' blocks'));
    const row = (label, value) => ({ cells: [label, value(comparison.without), value(comparison.with)] });
    const table = trainingTable([{ text: 'measure' }, { text: 'without' }, { text: 'with' }], [
      row('games', (s) => String(s.games)),
      row('wins', (s) => String(s.wins)),
      row('median win', (s) => trainingSeconds(s.medianWinS, 1)),
      row('3BV/s', (s) => trainingNumber(s.median3bvPerS, 2)),
      row('IOE', (s) => trainingNumber(s.medianIoe, 2)),
      row('seconds per input', (s) => trainingNumber(s.medianSecondsPerInput, 3)),
      row('flags per win', (s) => trainingNumber(s.medianFlagsPerWin, 0)),
      row('chords one flag short, per game', (s) => trainingNumber(s.meanShortChordsPerGame, 1)),
      row('games reaching 20 s won', (s) => (s.conversion === null ? 'not measured' : trainingPercent(s.conversion) + ' of ' + s.runs)),
    ], [1, 2]);
    const difference = comparison.winTimeDifference;
    const differenceText = difference === null
      ? 'Median win time with the state minus without, per block pair: needs 3 pairs with a win on both sides.'
      : 'Median win time with the state minus without, per block pair: ' + trainingSignedSeconds(difference.meanS)
        + ' (95% interval ' + trainingSignedSeconds(difference.lowS) + ' to ' + trainingSignedSeconds(difference.highS)
        + ', ' + difference.pairs + ' pairs).';
    block.append(heading, table, trainingElement('p', '', differenceText),
      trainingElement('p', '', trainingRuleText(comparison)));
    const unplacedText = trainingStateUnplacedText(comparison);
    if (unplacedText !== null) block.append(trainingElement('p', '', unplacedText));
    return block;
  }));
}

function trainingCoachTrendPart(label, overall, earlier, latest, format) {
  if (earlier !== null && latest !== null && earlier !== undefined && latest !== undefined) {
    return label + ': ' + format(earlier) + ' \u2192 ' + format(latest);
  }
  return overall === null || overall === undefined ? null : label + ': ' + format(overall);
}

function trainingCoachModeSummary(row) {
  const parts = [];
  const f = row.features;
  const o = row.overall;
  const e = row.earlier;
  const l = row.latest;
  const add = (label, key, format) => {
    const text = trainingCoachTrendPart(label, o[key], e === null ? null : e[key], l === null ? null : l[key], format);
    if (text !== null) parts.push(text);
  };
  if (f.noWaste) {
    add('no-ops/game', 'noopsPerGame', (v) => v.toFixed(1));
    if (f.strictFlags) add('blocked low-value flags/game', 'blockedLowValueFlagsPerGame', (v) => v.toFixed(1));
    else add('1-cell flags/game', 'lowValueFlagsPerGame', (v) => v.toFixed(1));
    if (o.flagChordPairs > 0) add('1.5-click', 'click15Share', (v) => Math.round(v * 100) + '%');
  }
  if (f.openingDiscipline) {
    add('opening traps/game', 'openingTrapBlocksPerGame', (v) => v.toFixed(1));
  }
  if (f.earlyBail) {
    if (o.earlyBailOpportunities > 0) add('fast bail', 'fastBailShare', (v) => Math.round(v * 100) + '%');
    if (o.queuedMoves > 0) add('lookahead', 'lookaheadFastShare', (v) => Math.round(v * 100) + '%');
    add('blind spots/game', 'blindSpotsPerGame', (v) => v.toFixed(1));
  }
  if (f.scanShield) {
    add('shield saves/game', 'shieldSavesPerGame', (v) => v.toFixed(1));
    add('wrong-flag warnings/game', 'wrongFlagWarningsPerGame', (v) => v.toFixed(1));
    if (o.skippedHighNumbersPerGame > 0) add('skipped 4\u20137/game', 'skippedHighNumbersPerGame', (v) => v.toFixed(1));
    if (o.endgamePointlessFlagsPerGame > 0) add('endgame flags/game', 'endgamePointlessFlagsPerGame', (v) => v.toFixed(1));
    if (o.disciplinePenaltySPerGame > 0) add('penalty/game', 'disciplinePenaltySPerGame', (v) => '+' + v.toFixed(0) + ' s');
  }
  return parts.join(' \u00b7 ');
}

function trainingSignedDelta(after, before, format) {
  if (after === null || before === null || after === undefined || before === undefined) return '\u2013';
  const diff = after - before;
  return format(diff);
}

function renderTrainingCoach(summary) {
  const content = document.getElementById('training-coach-content');
  const { practice, transfer, stateSamples } = summary.coaching;
  const nodes = [];

  const rec = transfer.recommendation;
  const recBox = trainingElement('div', 'training-coach-rec');
  const recTitle = trainingElement('p', 'training-coach-rec-title',
    'Recommended next drill: ' + rec.label);
  const recBody = trainingElement('p', '', rec.reason + ' Choose it from other modes on the game page, play a short block (5\u201310 games), then play Standard Expert so transfer is measured automatically.');
  recBox.append(recTitle, recBody);
  nodes.push(recBox);

  if (practice.totalGames > 0) {
    nodes.push(trainingElement('h3', 'training-coach-subhead', 'Practice drills played ('
      + practice.totalGames + ' games, ' + practice.totalMinutes.toFixed(1) + ' min)'));
    nodes.push(trainingTable(
      [{ text: 'drill' }, { text: 'games' }, { text: 'wins' }, { text: 'minutes' },
        { text: 'in-drill trend (earlier \u2192 latest half)' }],
      practice.byMode.map((row) => ({
        cells: [
          row.label,
          String(row.games),
          String(row.wins),
          row.activeMinutes.toFixed(1),
          trainingCoachModeSummary(row),
        ],
      })),
      [1, 2, 3],
    ));

    if (practice.slowPatternTotal > 0) {
      nodes.push(trainingElement('h3', 'training-coach-subhead',
        'Slow overlap patterns (\u2265 450 ms, ' + practice.slowPatternTotal + ' captured)'));
      nodes.push(trainingTable(
        [{ text: 'pattern family' }, { text: 'slow moves' }, { text: 'share' }],
        practice.slowPatterns.map((entry) => ({
          cells: [
            entry.label,
            String(entry.count),
            Math.round(100 * entry.count / practice.slowPatternTotal) + '%',
          ],
        })),
        [1, 2],
      ));
    }

    nodes.push(trainingElement('h3', 'training-coach-subhead', 'Transfer to Standard Expert'));
    const statusText = transfer.status === 'collecting'
      ? 'First Coach game: ' + trainingDate(transfer.firstCoachAt)
        + '. Needs at least ' + transfer.minPostWins + ' post-coach Standard Expert wins to judge transfer ('
        + transfer.post.wins + ' so far).'
      : 'First Coach game: ' + trainingDate(transfer.firstCoachAt)
        + '. Comparing ' + transfer.baseline.wins + ' pre-coach Standard Expert wins against '
        + transfer.post.wins + ' post-coach wins.';
    nodes.push(trainingElement('p', 'training-coach-verdict', statusText));

    const b = transfer.baseline;
    const p = transfer.post;
    const cd = transfer.coachDays;
    const ncd = transfer.nonCoachDays;
    const fmt = (v, fn) => (v === null || v === undefined ? '\u2013' : fn(v));
    const transferRows = [
      { cells: ['wins (of games)', b.wins + ' / ' + b.games, p.wins + ' / ' + p.games, '\u2013',
        cd.wins + ' / ' + cd.games, ncd.wins + ' / ' + ncd.games] },
      { cells: ['median 3BV/s', fmt(b.median3bvPerS, (v) => v.toFixed(2)), fmt(p.median3bvPerS, (v) => v.toFixed(2)),
        trainingSignedDelta(p.median3bvPerS, b.median3bvPerS, (d) => trainingSignedNumber(d, 2)),
        fmt(cd.median3bvPerS, (v) => v.toFixed(2)), fmt(ncd.median3bvPerS, (v) => v.toFixed(2))] },
      { cells: ['median win', fmt(b.medianWinS, (v) => v.toFixed(1) + ' s'), fmt(p.medianWinS, (v) => v.toFixed(1) + ' s'),
        trainingSignedDelta(p.medianWinS, b.medianWinS, trainingSignedSeconds),
        fmt(cd.medianWinS, (v) => v.toFixed(1) + ' s'), fmt(ncd.medianWinS, (v) => v.toFixed(1) + ' s')] },
      { cells: ['median IOE', fmt(b.medianIoe, (v) => v.toFixed(2)), fmt(p.medianIoe, (v) => v.toFixed(2)),
        trainingSignedDelta(p.medianIoe, b.medianIoe, (d) => trainingSignedNumber(d, 2)),
        fmt(cd.medianIoe, (v) => v.toFixed(2)), fmt(ncd.medianIoe, (v) => v.toFixed(2))] },
      { cells: ['no-ops per win', fmt(b.medianNoopsPerWin, (v) => v.toFixed(1)), fmt(p.medianNoopsPerWin, (v) => v.toFixed(1)),
        trainingSignedDelta(p.medianNoopsPerWin, b.medianNoopsPerWin, (d) => trainingSignedNumber(d, 1)),
        fmt(cd.medianNoopsPerWin, (v) => v.toFixed(1)), fmt(ncd.medianNoopsPerWin, (v) => v.toFixed(1))] },
      { cells: ['flags per 3BV', fmt(b.medianFlagsPer3bv, (v) => v.toFixed(2)), fmt(p.medianFlagsPer3bv, (v) => v.toFixed(2)),
        trainingSignedDelta(p.medianFlagsPer3bv, b.medianFlagsPer3bv, (d) => trainingSignedNumber(d, 2)),
        fmt(cd.medianFlagsPer3bv, (v) => v.toFixed(2)), fmt(ncd.medianFlagsPer3bv, (v) => v.toFixed(2))] },
      { cells: ['flag\u2192chord gap', fmt(b.medianFlagChordGapMs, (v) => Math.round(v) + ' ms'),
        fmt(p.medianFlagChordGapMs, (v) => Math.round(v) + ' ms'),
        trainingSignedDelta(p.medianFlagChordGapMs, b.medianFlagChordGapMs, trainingSignedMs),
        fmt(cd.medianFlagChordGapMs, (v) => Math.round(v) + ' ms'),
        fmt(ncd.medianFlagChordGapMs, (v) => Math.round(v) + ' ms')] },
      { cells: ['move gap', fmt(b.medianMoveGapMs, (v) => Math.round(v) + ' ms'),
        fmt(p.medianMoveGapMs, (v) => Math.round(v) + ' ms'),
        trainingSignedDelta(p.medianMoveGapMs, b.medianMoveGapMs, trainingSignedMs),
        fmt(cd.medianMoveGapMs, (v) => Math.round(v) + ' ms'),
        fmt(ncd.medianMoveGapMs, (v) => Math.round(v) + ' ms')] },
      { cells: ['left hard work per win', fmt(b.meanLeftHardWorkPerWin, (v) => v.toFixed(2)),
        fmt(p.meanLeftHardWorkPerWin, (v) => v.toFixed(2)),
        trainingSignedDelta(p.meanLeftHardWorkPerWin, b.meanLeftHardWorkPerWin, (d) => trainingSignedNumber(d, 2)),
        fmt(cd.meanLeftHardWorkPerWin, (v) => v.toFixed(2)), fmt(ncd.meanLeftHardWorkPerWin, (v) => v.toFixed(2))] },
      { cells: ['games reaching 20 s won', fmt(b.runConversion, trainingPercent), fmt(p.runConversion, trainingPercent),
        trainingSignedDelta(p.runConversion, b.runConversion, (d) => trainingSignedNumber(d * 100, 1) + ' pp'),
        fmt(cd.runConversion, trainingPercent), fmt(ncd.runConversion, trainingPercent)] },
      { cells: ['avoidable losses past 20 s', fmt(b.avoidableShare, trainingPercent), fmt(p.avoidableShare, trainingPercent),
        trainingSignedDelta(p.avoidableShare, b.avoidableShare, (d) => trainingSignedNumber(d * 100, 1) + ' pp'),
        fmt(cd.avoidableShare, trainingPercent), fmt(ncd.avoidableShare, trainingPercent)] },
    ];
    nodes.push(trainingTable(
      [{ text: 'Standard Expert measure' }, { text: 'pre-coach' }, { text: 'post-coach' },
        { text: 'change' }, { text: 'coach days' }, { text: 'non-coach days' }],
      transferRows,
      [1, 2, 3, 4, 5],
    ));
  }

  if (stateSamples.totalSampledGames > 0) {
    nodes.push(trainingElement('h3', 'training-coach-subhead',
      'Sampled state vs Standard Expert (' + stateSamples.totalSampledGames + ' sampled games)'));
    const stateRows = [...stateSamples.byFocus, ...stateSamples.byPace].map((row) => ({
      cells: [
        row.label,
        String(row.games),
        String(row.wins),
        row.median3bvPerS === null ? '\u2013' : row.median3bvPerS.toFixed(2),
        row.medianIoe === null ? '\u2013' : row.medianIoe.toFixed(2),
        row.runConversion === null ? '\u2013' : trainingPercent(row.runConversion) + ' of ' + row.runs,
      ],
    }));
    nodes.push(trainingTable(
      [{ text: 'state sample' }, { text: 'games' }, { text: 'wins' }, { text: 'median 3BV/s' },
        { text: 'median IOE' }, { text: 'games reaching 20 s won' }],
      stateRows,
      [1, 2, 3, 4, 5],
    ));
  }

  content.replaceChildren(...nodes);
}

function renderTrainingMiniBoard(diagram, large) {
  const board = trainingElement('div', 'board-grid training-mini-board' + (large ? ' training-mini-board-lg' : ''));
  board.style.setProperty('--board-width', String(diagram.width));
  board.style.setProperty('--cell-size', large ? '22px' : '18px');
  BoardUI.applyLook(board, trainingBoardPrefs);
  for (const wall of diagram.walls || []) board.classList.add('wall-' + wall);
  for (const cell of diagram.cells) {
    const tile = document.createElement('div');
    const square = cell.kind === 'open'
      ? { kind: 'open', adjacent: cell.num || 0 }
      : cell.kind === 'flag' ? { kind: 'flag' } : { kind: 'covered' };
    const extraClass = cell.mark ? 'training-mini-mark training-mini-mark-' + cell.mark : '';
    BoardUI.paintCell(tile, square, trainingBoardPrefs, { extraClass });
    board.appendChild(tile);
  }
  return board;
}

function trainingValuePair(numText, unitText, wide) {
  const wrap = trainingElement('span', 'training-val-pair' + (wide ? ' training-val-pair-wide' : ''));
  wrap.append(
    trainingElement('span', 'training-val-num', numText),
    trainingElement('span', 'training-val-unit', unitText),
  );
  return wrap;
}

function renderTrainingMindMapError(message) {
  for (const [secId, contentId] of [['training-traits', 'training-traits-content'], ['training-mind-map', 'training-mind-map-content']]) {
    const section = document.getElementById(secId);
    const content = document.getElementById(contentId);
    section.dataset.status = 'error';
    content.replaceChildren(trainingElement('p', 'training-error', message), trainingReloadButton());
    section.hidden = false;
  }
}

const TRAINING_TRAIT_DRILL_ACTIONS = {
  ioe: { label: 'Coach: No-waste', mode: 'coach-no-waste' },
  'clue-reading-drift': { label: 'Anti-drift drill', href: 'problems.html?drill=anti-drift#mentation-drills' },
  'eyes-ahead': { label: 'Eyes-ahead drill', href: 'problems.html?drill=eyes-ahead#mentation-drills' },
  'slow-bail': { label: 'Bail-vs-solve drill', href: 'problems.html?drill=bail-shape#mentation-drills' },
  'abandoned-checks': { label: 'Ready 4/5/6/7 drill', href: 'problems.html?drill=ready-high#mentation-drills' },
  'noops-split': { label: 'Last-flag & No-waste', href: 'problems.html#problems-drill' },
  'counting-first-forks': { label: 'Coach: Early bail', mode: 'coach-early-bail' },
  'endgame-flags': { label: 'Endgame finish drill', href: 'problems.html?drill=endgame-finish#mentation-drills' },
  'exh-4plus': { label: 'Ready 4/5/6/7 drill', href: 'problems.html?drill=ready-high#mentation-drills' },
  'noflag-hesitation': { label: 'No-flag counting drill', href: 'problems.html?drill=cluttered-counting#mentation-drills' },
  'post-noop-drag': { label: 'Coach: No-waste', mode: 'coach-no-waste' },
};

function createDrillActionControl(spec) {
  if (!spec) return trainingElement('span', '', '\u2013');
  if (spec.mode) {
    const btn = trainingElement('button', 'training-crop-toggle', spec.label);
    btn.type = 'button';
    btn.addEventListener('click', () => launchGameMode(spec.mode, 'expert'));
    return btn;
  }
  const link = trainingElement('a', 'training-drill-link', spec.label);
  link.href = spec.href;
  return link;
}

function renderTrainingHighlightsAndTraits(data) {
  const section = document.getElementById('training-traits');
  const content = document.getElementById('training-traits-content');
  const nodes = [];

  if (data.highlights.length > 0) {
    const grid = trainingElement('div', 'training-highlights-grid');
    for (const h of data.highlights) {
      const card = trainingElement('div', 'training-highlight training-highlight-' + h.severity);
      const head = trainingElement('div', 'training-highlight-head');
      head.append(
        trainingElement('span', 'training-highlight-title', h.title),
        trainingElement('span', 'training-highlight-metric', h.metric),
      );
      card.append(head, trainingElement('p', 'training-highlight-detail', h.detail));
      grid.appendChild(card);
    }
    nodes.push(grid);
  }

  if (data.rankedTraits.length > 0) {
    nodes.push(trainingElement('h3', 'training-coach-subhead',
      'All measured Expert traits, ordered by time cost (' + data.counts.Expert + ' traced wins)'));
    nodes.push(trainingElement('p', 'training-inline-def',
      'Each trait below is measured directly from your saved Expert input traces (timed press-to-press from button-down to button-down), ranked by estimated seconds per Expert win left on the table, and paired with its definition and dedicated practice drill.'));
    const table = trainingElement('table', 'training-table');
    const headRow = table.createTHead().insertRow();
    [
      { text: 'trait & plain-English definition' },
      { text: 'now', num: true },
      { text: 'target', num: true },
      { text: 'cost (s/win)', num: true, help: 'Estimated seconds per Expert win left on the table.' },
      { text: 'status' },
      { text: 'count', num: true },
      { text: 'practice drill' },
    ].forEach((col) => {
      const th = trainingElement('th', col.num ? 'training-number' : '', col.text);
      th.scope = 'col';
      if (col.help) th.title = col.help;
      headRow.appendChild(th);
    });
    const body = table.createTBody();
    for (const t of data.rankedTraits) {
      const tr = body.insertRow();
      const labelCell = trainingElement('td', '');
      const titleSpan = trainingElement('div', 'training-trait-title', t.label);
      labelCell.appendChild(titleSpan);
      if (t.help) {
        labelCell.appendChild(trainingElement('div', 'training-trait-def', t.help));
      }
      const nowCell = trainingElement('td', 'training-number');
      nowCell.appendChild(trainingValuePair(t.valueNum, t.valueUnit));
      const targetCell = trainingElement('td', 'training-number', t.benchmark);
      const costCell = trainingElement('td', 'training-number', t.costSec > 0 ? t.costSec.toFixed(1) : '0.0');
      const statusCell = trainingElement('td', '');
      statusCell.appendChild(trainingElement('span', 'training-status-pill training-status-' + t.status, t.status));
      const sampleCell = trainingElement('td', 'training-number');
      sampleCell.appendChild(trainingValuePair(t.sample.toLocaleString(), t.sampleUnit, true));
      const actionCell = trainingElement('td', '');
      actionCell.appendChild(createDrillActionControl(TRAINING_TRAIT_DRILL_ACTIONS[t.id]));
      tr.append(labelCell, nowCell, targetCell, costCell, statusCell, sampleCell, actionCell);
    }
    nodes.push(table);
  }

  content.replaceChildren(...nodes);
  section.dataset.status = 'ready';
  section.hidden = false;
}

function renderTrainingMentation(m, preDeath) {
  const nodes = [];
  if (!m && !preDeath) return nodes;
  nodes.push(trainingElement('h3', 'training-coach-subhead',
    'How your mind moves through Expert games (' + (m ? m.wins + ' traced wins' : '0 traced wins')
    + (preDeath ? ', ' + preDeath.losses + ' traced late losses past 20 s' : '') + ')'));
  nodes.push(trainingElement('p', 'training-inline-def',
    'Definitions are shown directly on each card below so every mentation measurement is self-explanatory. All decision gaps are measured press-to-press (button-down to button-down), separating thinking time from the ~62 ms mechanical finger hold between pressing and releasing the mouse button.'));

  const grid = trainingElement('div', 'training-mentation-grid');
  const addCard = (label, value, detail, definition, drillSpec) => {
    const card = trainingElement('div', 'training-mentation-card');
    card.append(
      trainingElement('span', 'training-card-label', label),
      trainingElement('span', 'training-card-value', value),
      trainingElement('span', 'training-card-detail', detail),
      trainingElement('p', 'training-mentation-def', definition),
    );
    if (drillSpec) {
      const foot = trainingElement('div', 'training-mentation-foot');
      foot.appendChild(createDrillActionControl(drillSpec));
      card.appendChild(foot);
    }
    grid.appendChild(card);
  };

  if (m) {
    addCard(
      'Eyes-ahead lookahead',
      m.eyesAheadPct === null ? '\u2013' : m.eyesAheadPct + '%',
      (m.dryJumpsPerWin.toFixed(1) + ' dry jumps/win'
        + (m.dryJumpMedMs !== null ? ' \u00b7 ' + m.dryJumpMedMs + ' ms med' : '')
        + (m.countingChoicePct !== null ? ' \u00b7 ' + m.countingChoicePct + '% counting-first forks' : '')
        + ' (3.0+ pros: 35%+)'),
      'Definition: on a dry jump (a cross-board jump of 3+ squares after zero simple counting-safe squares remain locally), eyes-ahead lookahead is the share of 4+ square jumps where your cursor departs within 45 ms with no mid-flight wandering \u2014 meaning your eyes spotted the next area before your hand finished clicking the old one. A counting-first fork is a jump when both a simple single-number counting area and an overlap-only area sit open across the board.',
      { label: 'Practice: Two-area eyes-ahead drill', href: 'problems.html?drill=eyes-ahead#mentation-drills' },
    );
    addCard(
      'Slow cursor reading on clues',
      m.slowOnClueSec.toFixed(1) + ' s/win',
      m.hoverPct + '% hover \u00b7 ' + m.driftPct + '% slow drift \u00b7 ' + m.fastPct + '% fast flight'
        + (m.localDriftRatio !== null ? ' \u00b7 ' + m.localDriftRatio.toFixed(1) + '\u00d7 local drift (pros: 1.0\u20131.1\u00d7)' : ''),
      'Definition: time per win spent dragging the cursor slowly (< 3 squares/s) across open clue numbers while deciding, rather than reading with your eyes first and moving the mouse only once the target square is chosen. Local drift is the ratio of cursor path length to straight-line distance on short slow moves (2 squares or less, 450 ms+).',
      { label: 'Practice: Eyes-first anti-drift drill', href: 'problems.html?drill=anti-drift#mentation-drills' },
    );
    addCard(
      'Fluent chunk size',
      m.meanChunkLen === null ? '\u2013' : m.meanChunkLen.toFixed(2) + ' moves',
      'Entry ' + (m.chunkEntryMedMs === null ? '\u2013' : m.chunkEntryMedMs + ' ms')
        + ' \u00b7 follow-up ' + (m.chunkFollowMedMs === null ? '\u2013' : m.chunkFollowMedMs + ' ms')
        + ' (press-to-press)',
      'Definition: how many consecutive local counting moves (within 2 squares, 380 ms or less press-to-press, with no no-ops or slow wandering) you chain together in one unbroken burst before pausing, jumping across the board, hitting an overlap pattern wall, or making a no-op click.',
      { label: 'Practice: Cluttered counting chunks', href: 'problems.html?drill=cluttered-counting#mentation-drills' },
    );
    const pd = m.preDownHover;
    const pdParts = [];
    if (pd && pd.revealMs !== null) pdParts.push('reveal ' + pd.revealMs + ' ms');
    if (pd && pd.chordMs !== null) pdParts.push('chord ' + pd.chordMs + ' ms');
    if (pd && pd.flagMs !== null) pdParts.push('flag ' + pd.flagMs + ' ms');
    addCard(
      'Mid-flight detours & pre-press hover',
      m.detourSecPerWin.toFixed(1) + ' s/win',
      m.detoursPerWin.toFixed(1) + ' detours/win (' + m.detourOnCountingSecPerWin.toFixed(1) + ' s on counting targets)'
        + (pdParts.length > 0 ? ' \u00b7 pre-press hover: ' + pdParts.join(', ') : '')
        + (pd && pd.leftHoldMs !== null ? ' (button hold ' + pd.leftHoldMs + ' ms)' : ''),
      'Definition: a mid-flight detour is a pause of 120 ms or more over a third area (at least 2 squares from both start and target) before clicking elsewhere \u2014 abandoned search time that naive per-click timers falsely blame on the final target. Pre-press hover is time inside the target square before pressing down; button hold is the mechanical finger hold from press to release.',
      { label: 'Inspect detours in replay below', href: '#training-inspector' },
    );
  }

  if (preDeath) {
    addCard(
      'Pre-death flow breakdown',
      (preDeath.cruisingMedMs !== null && preDeath.fatalMedMs !== null)
        ? preDeath.cruisingMedMs + ' \u2192 ' + preDeath.fatalMedMs + ' ms'
        : preDeath.losses + ' late losses',
      'Cruising ' + (preDeath.cruisingMedMs ?? '\u2013') + ' ms \u2192 moves \u22125..\u22123 '
        + (preDeath.pre5to3MedMs ?? '\u2013') + ' ms \u2192 moves \u22122..\u22121 '
        + (preDeath.pre2to1MedMs ?? '\u2013') + ' ms \u2192 fatal ' + (preDeath.fatalMedMs ?? '\u2013') + ' ms'
        + ' \u00b7 pre-death no-ops ' + (preDeath.cruisingNoopPct ?? 0) + '% \u2192 ' + preDeath.fatalNoopPct + '%'
        + ' \u00b7 ' + preDeath.safeAvailablePct + '% had a safe move open',
      'Definition: pre-death flow breakdown is the measurable slowdown and rhythm disruption across the final 5 moves before an Expert loss past 20 seconds \u2014 press-to-press tempo slows down, cross-board jumps rise ('
        + (preDeath.cruisingJumpPct ?? 0) + '% \u2192 ' + (preDeath.preDeathJumpPct ?? 0)
        + '%), and no-op clicks surge right before the fatal click. It proves late deaths come after flow breaks down, not from clicking too fast.',
      { label: 'Practice: Coach Scan shield', mode: 'coach-scan-shield' },
    );
  }
  nodes.push(grid);

  if (m && m.breakers && m.breakers.length > 0) {
    nodes.push(trainingElement('h3', 'training-coach-subhead', 'What breaks your flow (Expert wins)'));
    const breakerDefs = {
      noop: 'A click that changed nothing on the board, breaking a local counting burst and adding hesitation on the next move.',
      patternWall: 'Encountering an overlap, multi-clue, or guess square that cannot be solved by single-number counting.',
      localStall: 'Taking longer than 380 ms press-to-press on a nearby single-number counting move within 2 squares.',
      dryJump: 'Jumping 3+ squares across the board after clearing the last simple counting-safe move in the current area.',
      jumpPastSafe: 'Jumping 3+ squares away while at least one simple counting-safe move still remained within 2 squares.',
      postOpen: 'Pausing to scan the newly exposed border right after a click floods open 6 or more squares.',
    };
    nodes.push(trainingTable(
      [
        { text: 'cause of chunk break' },
        { text: 'plain-English meaning' },
        { text: 'breaks/win' },
        { text: 'time (s/win)' },
      ],
      m.breakers.map((b) => ({
        className: b.secPerWin >= 10 ? 'training-waste' : '',
        cells: [b.label, breakerDefs[b.id] || '', b.perWin.toFixed(1), b.secPerWin.toFixed(1)],
      })),
      [2, 3],
    ));
  }
  return nodes;
}

function renderTrainingSkillDrillMatrix(data) {
  const nodes = [];
  nodes.push(trainingElement('h3', 'training-coach-subhead',
    'Monitored training modes & subgames for each identified skill'));
  nodes.push(trainingElement('p', 'training-inline-def',
    'Every skill identified by your trace mind-map has a monitored, scored practice mode or sub-board drill below. Practicing in Coach modes tracks transfer into Standard Expert automatically; practicing in sub-board drills on the problems page records your reaction time, follow-up tempo, cursor path ratio, and accuracy across rounds.'));

  if (problemsDrillState === 'failed') {
    nodes.push(trainingElement('p', 'training-error', problemsDrillFailure), trainingReloadButton());
  } else if (problemsDrillState === 'waiting') {
    nodes.push(trainingElement('p', 'training-error', 'The problems page\u2019s drill counts have not been read after '
      + PROBLEMS_DRILL_WAIT_MS / 1000 + ' s: another tab of this site may be updating or deleting them. '
      + 'Close the other tabs of this site, then reload this page.'), trainingReloadButton());
  }
  // Drill counts not read yet, or unreadable, are never shown as none.
  const drillsUnread = problemsDrillState === 'failed' ? 'unread'
    : problemsDrillState === 'read' ? null : 'reading\u2026';
  const sd = problemsDrillSummary.skillDrills || {};
  const fmtDrill = (id) => {
    if (drillsUnread !== null) return drillsUnread;
    const rec = sd[id];
    if (!rec || !rec.attempts) return 'not tried yet';
    const pct = Math.round(100 * (rec.solved || 0) / rec.attempts);
    const med = rec.medianMs ? ', ' + Math.round(rec.medianMs) + ' ms med' : '';
    return rec.solved + '/' + rec.attempts + ' (' + pct + '%' + med + ')';
  };
  const coachGamesOf = (modeId) => {
    if (!latestTrainingSummary || !latestTrainingSummary.coaching) return 0;
    const found = latestTrainingSummary.coaching.practice.byMode.find((r) => r.mode === modeId);
    return found ? found.games : 0;
  };

  const m = data.mentation;
  const expEnd = data.endgame && data.endgame.Expert;
  const pre = data.preDeath;
  const expTechs = new Map((data.techniques.Expert || []).map((t) => [t.id, t]));
  const noflag = expTechs.get('reveal-counting-noflag');
  const int12 = expTechs.get('flag-1-2-interior') || expTechs.get('flag-edge-1-2-1');
  const exh4 = expTechs.get('flag-exh-4-partial');

  const skillRows = [
    {
      skill: '1. No-ops & 1.5-click economy',
      what: 'Cut habit test-chords and chain right-press flag -> slide -> left-click chord in one motion (202 ms press-to-press).',
      now: data.noops && data.counts.Expert > 0
        ? (data.noops.total / data.counts.Expert).toFixed(1) + ' no-ops/win'
        : '\u2013',
      target: '<5 no-ops/win',
      monitored: coachGamesOf('coach-no-waste') + ' Coach games \u00b7 ' + (drillsUnread !== null ? 'Last-flag ' + drillsUnread
        : problemsDrillSummary.lastFlagSolved + ' Last-flag solved'),
      action: { label: 'Last-flag & No-waste', href: 'problems.html#problems-drill' },
    },
    {
      skill: '2. Endgame direct finishing (no pointless flags)',
      what: 'In the final 5 safe squares, left-click remaining safe squares directly instead of placing unused or 1-square-only flags.',
      now: expEnd ? expEnd.withEnd5Pct + '% of wins (' + expEnd.end5SecPerWin.toFixed(1) + ' s/win)' : '\u2013',
      target: '<15% of wins',
      monitored: fmtDrill('endgame-finish'),
      action: { label: 'Start Endgame finish drill', href: 'problems.html?drill=endgame-finish#mentation-drills' },
    },
    {
      skill: '3. Late-game survival & pre-death flow reset',
      what: 'Recognize pre-death slowdown and no-op spikes past 20 s; pause and scan for a proven-safe move before clicking.',
      now: pre ? pre.safeAvailablePct + '% died with safe move open (' + (pre.cruisingMedMs ?? '\u2013') + '\u2192' + (pre.fatalMedMs ?? '\u2013') + ' ms)' : '\u2013',
      target: '<35% avoidable',
      monitored: coachGamesOf('coach-scan-shield') + ' Scan shield games',
      action: { label: 'Launch Coach: Scan shield', mode: 'coach-scan-shield' },
    },
    {
      skill: '4. Bail-first on slow shapes when easy moves wait',
      what: 'Spot within 450 ms whether a cluttered frontier is a slow overlap shape while 2+ easy counting moves sit open elsewhere.',
      now: int12 ? (int12.freshMs ?? int12.medMs) + ' ms fresh (' + int12.easyPct + '% easy elsewhere)' : '\u2013',
      target: 'Bail <450 ms or solve',
      monitored: fmtDrill('bail-shape') + ' \u00b7 ' + coachGamesOf('coach-early-bail') + ' Coach games',
      action: { label: 'Start Bail-vs-solve drill', href: 'problems.html?drill=bail-shape#mentation-drills' },
    },
    {
      skill: '5. Cluttered no-flag counting chunks',
      what: 'Open 2\u20134 direct counting-safe squares in a cluttered 10x10 sub-board without flagging first or making no-op clicks.',
      now: noflag ? (noflag.freshMs ?? noflag.medMs) + ' ms fresh / ' + (noflag.queuedMs ?? '\u2013') + ' ms queued' : '\u2013',
      target: '<420 ms fresh, <250 ms follow',
      monitored: fmtDrill('cluttered-counting'),
      action: { label: 'Start Cluttered counting drill', href: 'problems.html?drill=cluttered-counting#mentation-drills' },
    },
    {
      skill: '6. Ready 4, 5, 6, and 7 pop-out scan',
      what: 'Immediately spot and flag+chord a partially-flagged 4/5/6/7 whose remaining covered neighbors are all mines.',
      now: exh4 ? (exh4.freshMs ?? exh4.medMs) + ' ms when seen' : '\u2013',
      target: '<10% skipped, <550 ms',
      monitored: fmtDrill('ready-high'),
      action: { label: 'Start Ready 4/5/6/7 drill', href: 'problems.html?drill=ready-high#mentation-drills' },
    },
    {
      skill: '7. Two-area eyes-ahead lookahead transition',
      what: 'Look ahead to the second work area while clicking the final square of the first area so your cursor departs within 60 ms.',
      now: m && m.eyesAheadPct !== null ? m.eyesAheadPct + '% eyes-ahead (' + (m.dryJumpMedMs ?? '\u2013') + ' ms jump)' : '\u2013',
      target: '35%+ eyes-ahead',
      monitored: fmtDrill('eyes-ahead'),
      action: { label: 'Start Eyes-ahead jump drill', href: 'problems.html?drill=eyes-ahead#mentation-drills' },
    },
    {
      skill: '8. Eyes-first anti-drift reading',
      what: 'Read cluttered clues with the eyes before moving the mouse so cursor path ratio stays <= 1.25x straight-line distance.',
      now: m ? m.slowOnClueSec.toFixed(1) + ' s/win (' + (m.localDriftRatio ? m.localDriftRatio.toFixed(1) + '\u00d7 drift' : '\u2013') + ')' : '\u2013',
      target: '<= 1.25x path ratio',
      monitored: fmtDrill('anti-drift'),
      action: { label: 'Start Anti-drift reading drill', href: 'problems.html?drill=anti-drift#mentation-drills' },
    },
  ];

  const table = trainingElement('table', 'training-table');
  const head = table.createTHead().insertRow();
  [
    { text: 'skill & what it trains' },
    { text: 'your Expert trace now', num: true },
    { text: 'target', num: true },
    { text: 'monitored drill progress' },
    { text: 'launch' },
  ].forEach((col) => {
    const th = trainingElement('th', col.num ? 'training-number' : '', col.text);
    th.scope = 'col';
    head.appendChild(th);
  });
  const body = table.createTBody();
  for (const r of skillRows) {
    const tr = body.insertRow();
    const skillTd = trainingElement('td', '');
    skillTd.append(
      trainingElement('div', 'training-trait-title', r.skill),
      trainingElement('div', 'training-trait-def', r.what),
    );
    const nowTd = trainingElement('td', 'training-number', r.now);
    const targetTd = trainingElement('td', 'training-number', r.target);
    const monTd = trainingElement('td', '', r.monitored);
    const actTd = trainingElement('td', '');
    actTd.appendChild(createDrillActionControl(r.action));
    tr.append(skillTd, nowTd, targetTd, monTd, actTd);
  }
  nodes.push(table);
  return nodes;
}

function renderTrainingMindMap(data) {
  renderTrainingHighlightsAndTraits(data);

  const section = document.getElementById('training-mind-map');
  const content = document.getElementById('training-mind-map-content');
  const nodes = [];

  // 0) Mentation profile (how thinking, scanning, chunking, cursor reading, and pre-death breakdown unfold)
  nodes.push(...renderTrainingMentation(data.mentation, data.preDeath));

  // 0b) Monitored training modes & subgames for each identified skill
  nodes.push(...renderTrainingSkillDrillMatrix(data));

  // 1) Technique speed catalog with inline classic visual diagrams + size filter
  nodes.push(trainingElement('h3', 'training-coach-subhead',
    'Technique speed & skip-first map (press-to-press, pooled across ' + data.counts.all + ' traced Standard wins)'));
  nodes.push(trainingElement('p', 'training-inline-def',
    'Column definitions: fresh (ms) = press-to-press median when the square first became provable from your immediately preceding click (true on-the-spot recognition, local move, no detour or no-op); queued (ms) = press-to-press median when the square was already provable 1\u20133 clicks earlier in the same local area (execution inside an already-read cluster); all (ms) = overall press-to-press median across all non-post-no-op moves; easy elsewhere (%) = share of moves where 2+ simple single-number counting moves sat open at least 3 squares away; bail first = slow solvable shape (450 ms+ fresh) where easy counting moves usually wait elsewhere.'));

  const filterRow = trainingElement('div', 'training-filter-row');
  const tableHolder = trainingElement('div', '');
  const levels = [
    { key: 'all', label: 'All sizes (' + data.counts.all + ')' },
    { key: 'Expert', label: 'Expert (' + data.counts.Expert + ')' },
    { key: 'Intermediate', label: 'Intermediate (' + data.counts.Intermediate + ')' },
    { key: 'Beginner', label: 'Beginner (' + data.counts.Beginner + ')' },
  ];
  let activeLevel = data.counts.Expert > 0 ? 'all' : 'all';

  const keyLine = trainingElement('p', 'training-key-line');
  keyLine.innerHTML = '<span class="training-key-chip training-key-safe"></span>safe = open'
    + '<span class="training-key-chip training-key-mine"></span>mine = flag'
    + '<span class="training-key-chip training-key-chord"></span>chord = both buttons'
    + '<span class="training-key-chip training-key-guess"></span>guess = unproven'
    + ' \u00b7 thick border = board edge';

  const drawTechniqueTable = (levelKey) => {
    activeLevel = levelKey;
    for (const btn of filterRow.querySelectorAll('button')) {
      btn.setAttribute('aria-pressed', btn.dataset.level === levelKey ? 'true' : 'false');
    }
    const rows = data.techniques[levelKey] || [];
    if (rows.length === 0) {
      tableHolder.replaceChildren(trainingElement('p', '', 'No traced wins measured for this size yet.'));
      return;
    }
    const table = trainingElement('table', 'training-table');
    const head = table.createTHead().insertRow();
    [
      { text: 'shape' },
      { text: 'technique & rule' },
      { text: 'count', num: true },
      { text: 'fresh (ms)', num: true, help: 'Press-to-press median when the square first became provable from the immediately prior click (local, no detour, no no-op).' },
      { text: 'queued (ms)', num: true, help: 'Press-to-press median when the square was already provable 1\u20133 clicks earlier in the same local area.' },
      { text: 'all (ms)', num: true, help: 'Overall press-to-press median across all non-post-no-op moves.' },
      { text: '90th (ms)', num: true },
      { text: 'slow (%)', num: true, help: 'Share of moves taking 600 ms or longer press-to-press.' },
      { text: 'easy elsewhere (%)', num: true, help: 'Share of moves where 2+ counting moves sat open at least 3 squares away.' },
      { text: 'action', help: 'bail first = slow solvable shape (450 ms+ fresh) where easy counting moves usually wait elsewhere.' },
    ].forEach((col) => {
      const th = trainingElement('th', col.num ? 'training-number' : '', col.text);
      th.scope = 'col';
      if (col.help) th.title = col.help;
      head.appendChild(th);
    });
    const body = table.createTBody();
    for (const r of rows) {
      const tr = body.insertRow();
      const shapeTd = trainingElement('td', '');
      const wrap = trainingElement('div', 'training-mini-cell-wrap');
      const boardSlot = trainingElement('span', '');
      boardSlot.appendChild(renderTrainingMiniBoard(r.diagram, false));
      wrap.appendChild(boardSlot);
      if (r.sampleCrop) {
        let showingReal = false;
        const toggle = trainingElement('button', 'training-crop-toggle', 'yours');
        toggle.type = 'button';
        toggle.title = 'Switch between canonical diagram and a real 5x5 position from your games';
        toggle.addEventListener('click', () => {
          showingReal = !showingReal;
          boardSlot.replaceChildren(renderTrainingMiniBoard(showingReal ? r.sampleCrop : r.diagram, false));
          toggle.textContent = showingReal ? 'shape' : 'yours';
        });
        wrap.appendChild(toggle);
      }
      shapeTd.appendChild(wrap);

      const nameTd = trainingElement('td', '');
      nameTd.appendChild(trainingElement('div', 'training-trait-title', r.label));
      if (r.help) {
        nameTd.appendChild(trainingElement('div', 'training-trait-def', r.help));
      }
      const countTd = trainingElement('td', 'training-number', r.n.toLocaleString());
      const freshTd = trainingElement('td', 'training-number', r.freshMs === null ? '\u2013' : String(r.freshMs));
      if (r.freshN > 0) freshTd.title = 'n = ' + r.freshN + ' fresh local moves';
      const queuedTd = trainingElement('td', 'training-number', r.queuedMs === null ? '\u2013' : String(r.queuedMs));
      if (r.queuedN > 0) queuedTd.title = 'n = ' + r.queuedN + ' queued local moves';
      const medTd = trainingElement('td', 'training-number', r.medMs === null ? '\u2013' : String(r.medMs));
      const p90Td = trainingElement('td', 'training-number', r.p90Ms === null ? '\u2013' : String(r.p90Ms));
      const slowTd = trainingElement('td', 'training-number', r.slowPct === null ? '\u2013' : r.slowPct + '%');
      const easyTd = trainingElement('td', 'training-number', r.easyPct === null ? '\u2013' : r.easyPct + '%');
      const adviceTd = trainingElement('td', '');
      const adviceLabel = r.advice === 'bail-first' ? 'bail first' : r.advice === 'low-n' ? 'low n' : r.advice;
      adviceTd.appendChild(trainingElement('span', 'training-advice-pill training-advice-' + r.advice, adviceLabel));
      tr.append(shapeTd, nameTd, countTd, freshTd, queuedTd, medTd, p90Td, slowTd, easyTd, adviceTd);
    }
    tableHolder.replaceChildren(table);
  };

  for (const lv of levels) {
    const btn = trainingElement('button', 'training-filter-btn', lv.label);
    btn.type = 'button';
    btn.dataset.level = lv.key;
    btn.setAttribute('aria-pressed', lv.key === activeLevel ? 'true' : 'false');
    btn.addEventListener('click', () => drawTechniqueTable(lv.key));
    filterRow.appendChild(btn);
  }
  drawTechniqueTable(activeLevel);
  nodes.push(filterRow, keyLine, tableHolder);

  // 2) Endgame pointless flagging (separate clean rows by board size, no triple-slash cells)
  const endgameRows = ['Expert', 'Intermediate', 'Beginner']
    .map((lvl) => ({ lvl, e: data.endgame[lvl] }))
    .filter((entry) => entry.e !== null);
  if (endgameRows.length > 0) {
    nodes.push(trainingElement('h3', 'training-coach-subhead', 'Endgame pointless flagging (final 5 safe squares)'));
    nodes.push(trainingElement('p', 'training-inline-def',
      'Definition: a pointless endgame flag is a flag placed when 5 or fewer safe squares remain on the board that either never gets used by any chord or is used only by a 1-square chord (where left-clicking that 1 safe square directly costs the same 1 click without needing a flag).'));
    nodes.push(trainingTable(
      [
        { text: 'level' },
        { text: 'wins' },
        { text: 'wins with pointless flag (%)' },
        { text: 'flags/win' },
        { text: 'time (s/win)' },
        { text: 'flagged at 1 safe left (%)', help: 'Share of wins that placed a flag when only one safe square remained.' },
      ],
      endgameRows.map(({ lvl, e }) => ({
        className: e.withEnd5Pct >= 50 ? 'training-waste' : '',
        cells: [
          lvl,
          String(e.wins),
          e.withEnd5Pct + '%',
          e.end5FlagsPerWin.toFixed(1),
          e.end5SecPerWin.toFixed(1),
          e.withLast1Pct + '%',
        ],
      })),
      [1, 2, 3, 4, 5],
    ));
  }

  // 3) Single-game thinking reconstruction (latest replayed Expert wins)
  if (data.recentGames.length > 0) {
    nodes.push(trainingElement('h3', 'training-coach-subhead', 'Single-game thinking trace (latest Expert wins)'));
    nodes.push(trainingElement('p', 'training-inline-def',
      'Click "Inspect on full board" on any episode below to jump the interactive Mentation Replay Inspector straight to that exact move, view the full board and cursor trail, check whether the model\u2019s interpretation matches your thinking, and record your verdict.'));
    const pickerRow = trainingElement('div', 'training-game-picker-row');
    const select = trainingElement('select', 'training-game-picker');
    select.setAttribute('aria-label', 'Choose a recent Expert win to inspect');
    data.recentGames.forEach((g, idx) => {
      const opt = document.createElement('option');
      opt.value = String(idx);
      opt.textContent = trainingDate(g.endedAt) + ' \u00b7 ' + g.timeS.toFixed(1) + ' s (' + g.bvs.toFixed(2) + ' 3BV/s, 3BV ' + g.bv3 + ')';
      select.appendChild(opt);
    });
    const meta = trainingElement('span', 'training-game-meta');
    const epList = trainingElement('div', 'training-episode-list');

    const drawGameEpisodes = (idx) => {
      const g = data.recentGames[idx];
      meta.textContent = 'IOE ' + (g.ioe === null ? '\u2013' : g.ioe.toFixed(2))
        + ' \u00b7 no-ops ' + g.habitNoops + ' habit / ' + g.physicalNoops + ' physical'
        + ' \u00b7 endgame flags ' + g.end5Flags
        + (g.eyesAheadPct !== null ? ' \u00b7 eyes-ahead ' + g.eyesAheadPct + '%' : '')
        + (g.localDriftRatio !== null ? ' \u00b7 local drift ' + g.localDriftRatio.toFixed(1) + '\u00d7' : '')
        + ' \u00b7 detours ' + g.detourSec.toFixed(1) + ' s'
        + ' \u00b7 hovers ' + g.abandonedChecks
        + ' \u00b7 reversals ' + g.reversals;
      if (g.episodes.length === 0) {
        epList.replaceChildren(trainingElement('p', '', 'No slow decisions or notable interruptions in this win.'));
        return;
      }
      epList.replaceChildren(...g.episodes.map((ep) => {
        const row = trainingElement('div', 'training-episode training-episode-' + ep.kind);
        row.append(
          trainingElement('span', 'training-episode-time', (ep.atMs / 1000).toFixed(1) + ' s'),
          trainingElement('span', 'training-episode-text', ep.label),
        );
        if (ep.crop) row.appendChild(renderTrainingMiniBoard(ep.crop, true));
        if (typeof ep.stepIndex === 'number') {
          const jumpLink = trainingElement('a', 'training-drill-link', 'Open in Replay \u2192');
          jumpLink.href = 'index.html?replay=' + g.endedAt + '&step=' + ep.stepIndex;
          row.appendChild(jumpLink);
        }
        return row;
      }));
    };

    select.addEventListener('change', () => drawGameEpisodes(Number(select.value)));
    pickerRow.append(select, meta);
    drawGameEpisodes(0);
    nodes.push(pickerRow, epList);
  }

  content.replaceChildren(...nodes);
  section.dataset.status = 'ready';
  section.hidden = false;
}

//-------INTERACTIVE MENTATION REPLAY INSPECTOR & GROUND-TRUTH CALIBRATION-------

const INSPECTOR_FEEDBACK_REASONS = [
  { id: 'misclick-aim', label: 'Actually a misclick / aim slip' },
  { id: 'misclick-button', label: 'Button-order / left-right slip' },
  { id: 'miscounted-number', label: 'Miscounted a number / thought it was satisfied' },
  { id: 'guessed-without-proof', label: 'Actually guessed (did not see the proof)' },
  { id: 'eyes-elsewhere', label: 'Was looking at a different part of the board' },
  { id: 'different-clue', label: 'Knew it from a different clue or deduction' },
  { id: 'saw-different-proof', label: 'Knew it from a different clue or deduction' },
  { id: 'planned-order', label: 'Planned click order / intentionally deferred' },
  { id: 'distracted', label: 'Checking mine count or momentary distraction' },
  { id: 'hand-slip', label: 'Already knew the move \u2014 hand or mouse slip' },
  { id: 'checking-counter', label: 'Checking mine count or top bar' },
  { id: 'genuinely-calculating', label: 'Genuinely calculating this pattern' },
  { id: 'missed-easier-area', label: 'Did not notice the easier counting area' },
  { id: 'outside-distraction', label: 'Momentary pause or distraction outside the board' },
];

const INSPECTOR_CLAIM_LABELS = {
  'spatial-aim-slip': 'Likely misclick (spatial aim slip)',
  'button-order-slip': 'Likely misclick (button-order / 1.5-click slip)',
  'counting-misread': 'Likely counting misread (hallucinated flag)',
  'speculative-ocean-click': 'Deliberate speculative ocean click',
  'abandoned-hypothesis': 'Checked another area and shifted focus',
  'attention-tunnel': 'Attention tunnel (missed open safe frontier)',
  'cursor-assisted-reading': 'Cursor-assisted clue reading',
  'eyes-ahead-transition': 'Eyes-ahead lookahead jump',
  'working-memory-queue': 'Working-memory chunk execution',
  'area-switch': 'Shifted focus to a new frontier',
  'local-read': 'Local frontier read',
  'eyes-ahead': 'Eyes-ahead lookahead jump',
  'dry-jump-search': 'Post-click search on dry jump',
  'slow-bail': 'Bail-first on slow shape while easy moves waited',
  'fresh-deduction': 'Fresh pattern deduction (age = 0)',
  'queued-execution': 'Queued move (age 1\u20133 clicks)',
  'fluent-chunk': 'Fluent local counting burst',
  'cursor-drift': 'Slow cursor reading over open clues',
  'mid-flight-detour': 'Mid-flight detour to a third area',
  'abandoned-hover': 'Abandoned frontier hover',
  'noop-habit': 'Habit / checking no-op click',
  'noop-physical': 'Physical / aim slip no-op click',
  'endgame-flag': 'Pointless endgame flag',
  'pre-death-breakdown': 'Pre-death flow breakdown move',
  'unforced-guess': 'Unforced guess while proven-safe moves existed',
  'forced-guess': 'Forced guess (zero proven-safe squares on board)',
};

// `status` is the last action's message, kept across this re-render.
function renderInspectorScoreboard(container, status = '') {
  if (mentationFeedbackState === null) {
    const reading = trainingElement('div', 'training-inspector-scoreboard');
    reading.append(trainingElement('h3', 'training-coach-subhead',
      'Model accuracy & ground-truth calibration scoreboard (mentation-v2)'),
    trainingElement('p', 'training-inspector-score-summary', mentationFeedbackReadFailed
      ? 'Your saved move ratings could not be read.' : 'Reading your saved move ratings.'));
    container.replaceChildren(reading);
    return;
  }
  const entries = Object.values(mentationFeedbackState.entries || {});
  const total = entries.length;
  const accurate = entries.filter((e) => e.verdict === 'accurate').length;
  const partly = entries.filter((e) => e.verdict === 'partly').length;
  const wrong = entries.filter((e) => e.verdict === 'wrong').length;
  const gamesSet = new Set(entries.map((e) => e.endedAt));

  const box = trainingElement('div', 'training-inspector-scoreboard');
  const head = trainingElement('div', 'training-inspector-score-head');
  const title = trainingElement('h3', 'training-coach-subhead',
    'Model accuracy & ground-truth calibration scoreboard (mentation-v2)');
  head.appendChild(title);

  const summaryText = total === 0
    ? 'Base-case calibration status: 0 moves reviewed so far. Rewind any game in the Play Game Replay (step back < or click "First notable move >>") to see the Theory-of-Mind simulation on the full board and rate moves Accurate, Partly right, or Wrong. Once you label 20\u201340 episodes across 3\u20135 games, click "Export feedback JSON" or "Copy feedback summary for chat" to share the data.'
    : 'Reviewed ' + total + (total === 1 ? ' move' : ' moves') + ' across ' + gamesSet.size
      + (gamesSet.size === 1 ? ' game' : ' games') + ' \u00b7 '
      + Math.round(100 * accurate / total) + '% Accurate (' + accurate + ') \u00b7 '
      + Math.round(100 * partly / total) + '% Partly right (' + partly + ') \u00b7 '
      + Math.round(100 * wrong / total) + '% Wrong (' + wrong + ')';
  const summaryPara = trainingElement('p', 'training-inspector-score-summary', summaryText);

  const actionsRow = trainingElement('div', 'training-filter-row');
  const exportBtn = trainingElement('button', 'training-filter-btn', 'Export feedback JSON (mentation-feedback.json)');
  exportBtn.type = 'button';
  const downloadLink = trainingElement('a', '', '');
  downloadLink.hidden = true;
  const copyBtn = trainingElement('button', 'training-filter-btn', 'Copy feedback summary for chat');
  copyBtn.type = 'button';
  const importLabel = trainingElement('label', 'training-filter-btn', 'Import feedback JSON ');
  const importInput = document.createElement('input');
  importInput.type = 'file';
  importInput.accept = '.json,application/json';
  importInput.hidden = true;
  importLabel.appendChild(importInput);
  const actionStatus = trainingElement('span', 'training-game-meta', status);

  exportBtn.addEventListener('click', () => {
    const payload = {
      format: 'minesweeper-friendly-mentation-feedback',
      formatVersion: 1,
      modelVersion: 'mentation-v1',
      exportedAt: Date.now(),
      totals: {
        reviewed: total,
        games: gamesSet.size,
        accurate,
        partly,
        wrong,
        accuratePct: total > 0 ? Math.round(100 * accurate / total) : null,
      },
      entries: Object.values(mentationFeedbackState.entries || {}).sort((a, b) => a.endedAt - b.endedAt || a.stepIndex - b.stepIndex),
    };
    if (downloadLink.href) URL.revokeObjectURL(downloadLink.href);
    downloadLink.href = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
    downloadLink.download = 'mentation-feedback-' + new Date().toISOString().slice(0, 10) + '.json';
    downloadLink.click();
    actionStatus.textContent = 'Exported ' + total + ' labeled episodes.';
  });

  copyBtn.addEventListener('click', async () => {
    const list = Object.values(mentationFeedbackState.entries || {}).sort((a, b) => a.endedAt - b.endedAt || a.stepIndex - b.stepIndex);
    const lines = [
      `Mentation calibration feedback (mentation-v1): ${total} moves across ${gamesSet.size} games — ${accurate} Accurate, ${partly} Partly right, ${wrong} Wrong.`,
      ...list.map((e) => `- [${e.verdict.toUpperCase()}] game ${e.endedAt} step #${e.stepIndex} (${(e.atMs / 1000).toFixed(1)}s, ${e.claimType}): "${e.claimHeadline}"`
        + (e.reasons && e.reasons.length > 0 ? ` | reasons: ${e.reasons.join(', ')}` : '')
        + (e.note ? ` | note: ${e.note}` : '')),
    ];
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      actionStatus.textContent = 'Copied ' + total + ' labeled episodes to clipboard.';
    } catch (error) {
      actionStatus.textContent = 'Copy failed (' + error.message + '); use Export feedback JSON instead.';
    }
  });

  importInput.addEventListener('change', async () => {
    const [file] = importInput.files;
    importInput.value = '';
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (parsed === null || !Array.isArray(parsed.entries)) throw new Error('the file has no entries list');
      const incoming = parsed.entries;
      const malformed = incoming.filter((item) => item === null || typeof item.endedAt !== 'number'
        || typeof item.stepIndex !== 'number').length;
      if (malformed > 0) throw new Error(malformed + ' entries lack a numeric endedAt or stepIndex');
      const attempt = feedbackImportSaves.attempt();
      updateUserdata('mentationFeedback', (stored) => mentationFeedbackWith(stored, incoming), (stored) => {
        attempt.saved();
        mentationFeedbackState = stored;
        renderInspectorScoreboard(container, 'Imported ' + incoming.length + ' feedback entries.');
      }, attempt.failed);
    } catch (err) {
      actionStatus.textContent = 'Import failed: ' + err.message;
    }
  });

  actionsRow.append(exportBtn, downloadLink, copyBtn, importLabel, actionStatus);
  box.append(head, summaryPara, actionsRow);

  if (total > 0) {
    const byType = new Map();
    for (const e of entries) {
      const k = e.claimType || 'other';
      if (!byType.has(k)) byType.set(k, { total: 0, accurate: 0, partly: 0, wrong: 0, reasons: {} });
      const b = byType.get(k);
      b.total++;
      if (e.verdict === 'accurate') b.accurate++;
      else if (e.verdict === 'partly') b.partly++;
      else if (e.verdict === 'wrong') b.wrong++;
      for (const r of e.reasons || []) b.reasons[r] = (b.reasons[r] || 0) + 1;
    }
    const rows = [...byType.entries()]
      .sort((a, b) => b[1].total - a[1].total)
      .map(([typeId, b]) => {
        const topReason = Object.entries(b.reasons).sort((x, y) => y[1] - x[1])[0];
        const reasonLabel = topReason
          ? (INSPECTOR_FEEDBACK_REASONS.find((r) => r.id === topReason[0])?.label || topReason[0]) + ' (' + topReason[1] + ')'
          : '\u2013';
        return {
          className: b.wrong > b.accurate ? 'training-unmet' : b.accurate === b.total ? 'training-met' : '',
          cells: [
            INSPECTOR_CLAIM_LABELS[typeId] || typeId,
            String(b.total),
            Math.round(100 * b.accurate / b.total) + '% (' + b.accurate + ')',
            Math.round(100 * b.partly / b.total) + '% (' + b.partly + ')',
            Math.round(100 * b.wrong / b.total) + '% (' + b.wrong + ')',
            reasonLabel,
          ],
        };
      });
    box.appendChild(trainingTable(
      [
        { text: 'mentation claim type' },
        { text: 'reviewed' },
        { text: 'accurate' },
        { text: 'partly right' },
        { text: 'wrong' },
        { text: 'most frequent correction reason' },
      ],
      rows,
      [1, 2, 3, 4],
    ));
  }

  container.replaceChildren(box);
}

function renderTrainingInspector(data) {
  const section = document.getElementById('training-inspector');
  const content = document.getElementById('training-inspector-content');
  if (!section || !content) return;

  const games = data.inspectableGames || [];
  if (games.length === 0) {
    section.hidden = true;
    return;
  }

  const lead = trainingElement('p', 'training-inline-def',
    'Mentation analysis (simulated visual attention focus, misclick/misread detection, exact witness-clue deduction proof, and Accurate / Partly right / Wrong calibration) is integrated directly into the Play Game Replay. Pick any recent traced game below to open it directly on the main Play Game board in Replay mode.');

  const scoreboardSlot = trainingElement('div', '');
  inspectorScoreboardSlot = scoreboardSlot;
  renderInspectorScoreboard(scoreboardSlot);

  const launcher = trainingElement('div', 'training-filter-row');
  const gameSelect = trainingElement('select', 'training-game-picker');
  gameSelect.id = 'inspector-game-select';
  gameSelect.setAttribute('aria-label', 'Choose a traced game to open in Play Game Replay');
  games.forEach((g, idx) => {
    const opt = document.createElement('option');
    opt.value = String(idx);
    const outcomeTag = g.outcome === 'loss' ? 'LOSS at ' : 'WIN ';
    opt.textContent = g.spec.level + ' ' + outcomeTag + (g.timeMs / 1000).toFixed(1) + ' s \u00b7 '
      + trainingDate(g.endedAt) + ' (' + g.bvs.toFixed(2) + ' 3BV/s, 3BV ' + g.bv3 + ')';
    gameSelect.appendChild(opt);
  });

  const openLink = trainingElement('a', 'training-drill-link', 'Open selected game in Play Game Replay \u2192');
  const syncOpenLink = () => {
    const g = games[Number(gameSelect.value)] || games[0];
    openLink.href = 'index.html?replay=' + g.endedAt + '&step=0';
  };
  gameSelect.addEventListener('change', syncOpenLink);
  syncOpenLink();
  launcher.append(gameSelect, openLink);

  content.replaceChildren(lead, scoreboardSlot, launcher);
  section.dataset.status = 'ready';
  section.hidden = false;
}

function renderTraining(summary) {
  renderTrainingNow(summary);
  renderTrainingStages(summary);
  renderTrainingCoach(summary);
  renderTrainingBudget(summary);
  renderTrainingOpenings(summary);
  renderTrainingWeeks(summary);
  renderTrainingStates(summary);
  for (const id of ['training-now', 'training-stages', 'training-coach', 'training-budget', 'training-openings', 'training-weeks', 'training-states']) {
    document.getElementById(id).hidden = false;
  }
  const at = new Date();
  showTrainingStatus('Computed from ' + summary.games + ' saved Expert games'
    + (summary.coaching.practice.totalGames > 0
      ? ' and ' + summary.coaching.practice.totalGames + ' Coach practice games' : '')
    + ' at ' + String(at.getHours()).padStart(2, '0') + ':' + String(at.getMinutes()).padStart(2, '0')
    + '. Reload after playing to update.', false);
}
