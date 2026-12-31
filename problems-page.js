'use strict';

// Minesweeper problems page (docs/product/problems.md), a subpage of the game
// site. It keeps its own IndexedDB database (names in problems-storage.js),
// independent of the game database's versions; it loads the problem bank,
// runs sets of problems and the pointing test, saves every attempt and run,
// and shows the ladders, the history, and the backup.

const PROBLEM_DB_VERSION = 3;
const PROBLEMS_OPEN_NOTICE_MS = 10000;
const PROBLEM_BANK_URL = 'problems-bank.json?v=20260927-bank-3498';
// The game's database, read here and never created or upgraded: its stores
// are named as in storage.js (tests/problems-game-db-test.js keeps them equal).
const GAME_DB_NAME = 'minesweeper-friendly';
const GAME_RECORD_STORE = 'records';
const GAME_TRACE_STORE = 'traces';
const OLDEST_GAME_DB_VERSION = 8;
// Replays the player's games for the missed-pattern drill's positions.
const PATTERN_WORKER_URL = 'pattern-worker.js?v=20261228-flag-on-release';
// The start ring's dot in a missed-pattern position: the middle of the square.
const MISSED_RING_AT = Object.freeze([0.5, 0.5]);
const HISTORY_ROWS = 30;
const SVG_NS = 'http://www.w3.org/2000/svg';
// Vertical distance between ladder labels, px.
const LADDER_GAP_PX = 22;
const OUTCOME_TEXT = {
  solved: 'Solved',
  mine: 'Opened a mine',
  timeout: 'Out of time',
  guessed: 'Opened a square nothing proved',
  abandoned: 'Stopped',
  interrupted: 'Interrupted (tab or window changed)',
};
const PLAY_INSTRUCTIONS = Object.freeze({
  waiting: 'Rest the cursor on the ringed square.',
  waitingMissed: 'Rest the cursor on the ringed square, where your cursor was in that game.',
  runningProblem: 'Open every square the new number proves safe.',
  runningDrill: 'Open the boxed number\'s squares: flag its missing mine and chord in one motion.',
  runningMissed: 'No number can be counted out here. Find the pattern and open a square it proves safe.',
  pointingReady: 'Press the ringed square to begin, then each blue square as fast as you can.',
  pointingRunning: 'Press each blue square as fast as you can.',
  pointingDone: 'Done',
});
const OUTCOME_TEXTS = Object.freeze(Object.values(OUTCOME_TEXT));

let boardPrefs = BoardSettings.fromStored(null);
BoardUI.applyLook(document.documentElement, boardPrefs);
let pressedSquares = [];
let problemHoverState = null;

let problemDb = null;
let problemDbClosedReason = null;
let bank = null;
let attempts = [];
let cellPx = PROBLEM_DEFAULT_CELL_PX;
let gameCellPx = null;
// The set being played: its problems, position, and start time.
let run = null;
// The problem on screen. phase: waiting (cursor not yet on the start square),
// preview (board shown, start square about to open), running, done.
let live = null;
let squareElements = [];
// The board's grid in page coordinates (measureGrid).
let boardGrid = null;
// The latest mousemove's viewport point, null once the pointer leaves the
// window: the board can move under a still cursor, which sends no mousemove.
let cursorClient = null;
let pointingRuns = [];
let drillAttempts = [];
let skillDrillStats = {};
// The missed-pattern drill's positions. status: loading (progress null until
// the first batch), none (no game database on this site), ready, error.
let missed = { status: 'loading', progress: null };
// The board on screen: { width, height }.
let boardShape = null;
// The pointing test on screen. phase: ready (waiting for the start square's
// press), showing (a target is drawn), between (pressed; next target not yet
// drawn), done.
let pointing = null;

const byId = (id) => document.getElementById(id);

function reloadButton() {
  const reload = document.createElement('button');
  reload.type = 'button';
  reload.textContent = 'Reload the page';
  reload.addEventListener('click', () => location.reload());
  return reload;
}

function showFailure(message) {
  const status = byId('problems-status');
  status.replaceChildren(message + ' ', reloadButton());
  status.classList.add('problems-error');
  status.hidden = false;
  throw new Error(message);
}

// One saved attempt or run as fuseki-stats.js game fields
// (docs/product/hosting.md, "Play statistics"). Play statistics must never
// interrupt the page (creator decision 2026-10-11): a failure is logged,
// never raised.
function reportPlayStatistics(mode, outcome, startT, endT) {
  try {
    if (window.FusekiStats) window.FusekiStats.game({ m: mode, r: outcome, d: (endT - startT) / 1000 });
  } catch (error) {
    console.error(error);
  }
}

function openProblemTransaction(storeNames, what, mode = 'readonly') {
  if (problemDbClosedReason !== null) showFailure(what + ': ' + problemDbClosedReason);
  return problemDb.transaction(storeNames, mode);
}

function showTransactionAbort(what, tx) {
  showFailure(what + ': ' + (problemDbClosedReason !== null ? problemDbClosedReason : (tx.error || 'transaction aborted')));
}

// A startup read's result once its transaction has completed: one that
// aborts after the request succeeded rejects too (a failed request aborts
// its transaction). Each read has a transaction of its own.
function requestResult(request, what) {
  const tx = request.transaction;
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(new Error(what + ': '
      + (problemDbClosedReason !== null ? problemDbClosedReason : (tx.error || 'transaction aborted'))));
  });
}

function openProblemDb() {
  return new Promise((resolve, reject) => {
    let settled = false;
    const request = indexedDB.open(PROBLEM_DB_NAME, PROBLEM_DB_VERSION);
    request.onupgradeneeded = (event) => {
      if (settled) {
        event.target.transaction.abort();
        return;
      }
      if (event.oldVersion < 1) {
        request.result.createObjectStore(ATTEMPT_STORE, { keyPath: 'startedAt' });
        request.result.createObjectStore(PREFERENCE_STORE);
      }
      if (event.oldVersion < 2) request.result.createObjectStore(POINTING_STORE, { keyPath: 'startedAt' });
      if (event.oldVersion < 3) request.result.createObjectStore(DRILL_STORE, { keyPath: 'startedAt' });
    };
    // Installed before anything else can run: a versionchange missed while
    // the bank still loads would leave this connection blocking the upgrade
    // and every open queued behind it (the archive sync's among them).
    request.onsuccess = () => {
      const db = request.result;
      if (settled) {
        db.close();
        return;
      }
      settled = true;
      db.onversionchange = () => {
        db.close();
        problemDbClosedReason = 'the problem database changed in another tab; reload this page';
        showFailure(problemDbClosedReason);
      };
      db.onclose = () => {
        problemDbClosedReason = 'the browser closed the problem database (site data cleared or a storage failure); reload this page';
        showFailure(problemDbClosedReason);
      };
      resolve(db);
    };
    request.onerror = () => {
      if (settled) return;
      settled = true;
      reject(new Error('problem database failed to open: ' + request.error));
    };
    request.onblocked = () => {
      if (settled) return;
      settled = true;
      reject(new Error('problem database update blocked; close the other tabs of this site and reload'));
    };
  });
}

async function loadBank() {
  const response = await fetch(PROBLEM_BANK_URL);
  if (!response.ok) throw new Error('problem bank failed to load: HTTP ' + response.status + ' ' + (await response.text()));
  return readProblemBank(await response.json());
}

// Reads the player's visual and input preferences (including regular game
// cellSize) from minesweeper-friendly via BoardSettings.readExisting().
async function readGameBoardSettings() {
  return BoardSettings.readExisting();
}

async function startProblemsPage() {
  // An open never reports being blocked when it only queues behind another
  // tab's pending upgrade (a game tab's upgrade held by a third tab), so a
  // wait this long says what can hold it up; a failure shown meanwhile stays.
  const status = byId('problems-status');
  const loadingText = status.textContent;
  const openWait = setTimeout(() => {
    if (status.classList.contains('problems-error')) return;
    status.replaceChildren('Saved data has not opened after ' + PROBLEMS_OPEN_NOTICE_MS / 1000
      + ' s: another tab of this site may be holding it. Close the other tabs of this site, then reload this page. ',
    reloadButton());
  }, PROBLEMS_OPEN_NOTICE_MS);
  let opensPending = 2;
  const opened = (promise) => promise.finally(() => {
    opensPending -= 1;
    if (opensPending > 0) return;
    clearTimeout(openWait);
    if (!status.classList.contains('problems-error')) status.textContent = loadingText;
  });
  try {
    const [db, loaded, loadedPrefs] = await Promise.all([opened(openProblemDb()), loadBank(), opened(readGameBoardSettings())]);
    problemDb = db;
    boardPrefs = loadedPrefs;
    BoardUI.applyLook(document.documentElement, boardPrefs);
    gameCellPx = PROBLEM_CELL_SIZES.includes(boardPrefs.savedCellSize) ? boardPrefs.savedCellSize : null;
    bank = loaded;
    const stored = await requestResult(
      openProblemTransaction(ATTEMPT_STORE, 'attempts failed to load').objectStore(ATTEMPT_STORE).getAll(),
      'attempts failed to load',
    );
    for (const attempt of stored) {
      if (!validProblemAttempt(attempt, bank.width, bank.height)) throw new Error('stored attempt ' + attempt.startedAt + ' is malformed');
    }
    attempts = stored;
    const runs = await requestResult(
      openProblemTransaction(POINTING_STORE, 'pointing runs failed to load').objectStore(POINTING_STORE).getAll(),
      'pointing runs failed to load',
    );
    for (const saved of runs) {
      if (!validPointingRun(saved, bank.width, bank.height)) throw new Error('stored pointing run ' + saved.startedAt + ' is malformed');
    }
    pointingRuns = runs;
    const drills = await requestResult(
      openProblemTransaction(DRILL_STORE, 'drill attempts failed to load').objectStore(DRILL_STORE).getAll(),
      'drill attempts failed to load',
    );
    for (const saved of drills) {
      if (!validDrillAttempt(saved, bank.width, bank.height)) throw new Error('stored drill attempt ' + saved.startedAt + ' is malformed');
    }
    drillAttempts = drills;
    const size = await requestResult(
      openProblemTransaction(PREFERENCE_STORE, 'preferences failed to load').objectStore(PREFERENCE_STORE).get('cellPx'),
      'preferences failed to load',
    );
    const seenGameSize = await requestResult(
      openProblemTransaction(PREFERENCE_STORE, 'preferences failed to load').objectStore(PREFERENCE_STORE).get('gameCellPxSeen'),
      'preferences failed to load',
    );
    if (size !== undefined && !PROBLEM_CELL_SIZES.includes(size)) {
      throw new Error('stored square size ' + size + ' is not offered');
    }
    if (gameCellPx !== null && seenGameSize !== gameCellPx) {
      cellPx = gameCellPx;
      // Startup goes on only once the game's size is saved, so a failed save
      // stops it with its reason like every other startup failure (startup's
      // end would otherwise hide the message).
      await new Promise((resolve, reject) => {
        const syncTx = openProblemTransaction(PREFERENCE_STORE, 'square size not saved', 'readwrite');
        syncTx.objectStore(PREFERENCE_STORE).put(gameCellPx, 'cellPx');
        syncTx.objectStore(PREFERENCE_STORE).put(gameCellPx, 'gameCellPxSeen');
        syncTx.oncomplete = resolve;
        syncTx.onabort = () => reject(new Error(
          'square size not saved: ' + (problemDbClosedReason !== null ? problemDbClosedReason : (syncTx.error || 'transaction aborted')),
        ));
        syncTx.commit();
      });
    } else if (size !== undefined) {
      cellPx = size;
    } else if (gameCellPx !== null) {
      cellPx = gameCellPx;
    }
    const storedSkills = await requestResult(
      openProblemTransaction(PREFERENCE_STORE, 'skill drills failed to load').objectStore(PREFERENCE_STORE).get('skillDrills'),
      'skill drills failed to load',
    );
    if (storedSkills && typeof storedSkills === 'object') {
      skillDrillStats = storedSkills;
    }
    if (problemDbClosedReason !== null) throw new Error(problemDbClosedReason);
  } catch (error) {
    showFailure(error.message);
  }
  byId('problems-status').hidden = true;
  renderHome();
  // The home cards were hidden when the browser looked for a linked one
  // (training.html links to drills by #id).
  const linked = location.hash === '' ? null : document.getElementById(location.hash.slice(1));
  if (linked !== null) linked.scrollIntoView();
  loadMissedPositions();
}

//-------MISSED-PATTERN POSITIONS (from the player's own games)-------

// The game database as pattern-worker.js opens it, at its current version, or
// null when this site has none (opening never creates it). Below
// OLDEST_GAME_DB_VERSION (storage.js's OLDEST_DB_VERSION) its records use
// retired field names, so it is refused here as the game page refuses it.
function readGameDatabase() {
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
      if (existed) reject(new Error('the game database failed to open: ' + request.error));
      else resolve(null);
    };
    request.onsuccess = () => {
      const gameDb = request.result;
      gameDb.onversionchange = () => gameDb.close();
      const database = { name: GAME_DB_NAME, version: gameDb.version, recordStore: GAME_RECORD_STORE, traceStore: GAME_TRACE_STORE };
      gameDb.close();
      if (database.version < OLDEST_GAME_DB_VERSION) {
        reject(new Error('saved games from before 2026-11-23 use field names this version no longer converts; they were not read'));
        return;
      }
      resolve(database);
    };
  });
}

// Shown on the drill's card with a reload, then thrown for the error bar.
function missedFailed(message) {
  missed = { status: 'error', message };
  renderMissedHome();
  throw new Error(message);
}

async function loadMissedPositions() {
  // Like startup's reads, this open can queue behind another tab's pending
  // upgrade without a blocked event.
  const openWait = setTimeout(() => {
    missed = { status: 'waiting' };
    renderMissedHome();
  }, PROBLEMS_OPEN_NOTICE_MS);
  let database;
  try {
    database = await readGameDatabase();
  } catch (error) {
    missedFailed('Your games could not be read: ' + error.message);
  } finally {
    clearTimeout(openWait);
  }
  if (missed.status === 'waiting') {
    missed = { status: 'loading', progress: null };
    renderMissedHome();
  }
  if (database === null) {
    missed = { status: 'none' };
    renderMissedHome();
    return;
  }
  const worker = new Worker(PATTERN_WORKER_URL);
  worker.onmessage = ({ data }) => {
    if (data.progress !== undefined) {
      missed = { status: 'loading', progress: data.progress };
      renderMissedHome();
      return;
    }
    worker.terminate();
    if (data.error !== undefined) missedFailed('Your missed patterns could not be read: ' + data.error);
    for (const position of data.missed.positions) {
      const problem = missedPatternPositionProblem(position);
      if (problem !== null) missedFailed('Position ' + position.id + ' ' + problem);
    }
    missed = { status: 'ready', ...data.missed };
    renderMissedHome();
  };
  worker.onerror = (event) => {
    event.preventDefault();
    worker.terminate();
    missedFailed('Your missed patterns could not be read: ' + event.message);
  };
  worker.postMessage({ database, job: 'missed' });
}

function renderMissedHome() {
  const start = byId('missed-start');
  const status = byId('missed-status');
  start.hidden = true;
  status.classList.remove('problems-error');
  if (missed.status === 'loading') {
    status.replaceChildren(missed.progress === null ? 'Reading your latest games\u2026'
      : 'Reading your latest traced games: ' + missed.progress.done.toLocaleString() + ' of '
        + missed.progress.total.toLocaleString() + '\u2026');
  } else if (missed.status === 'waiting') {
    status.replaceChildren('Your games have not opened after ' + PROBLEMS_OPEN_NOTICE_MS / 1000
      + ' s: another tab of this site may be holding them. Close the other tabs of this site, then reload this page. ',
    reloadButton());
  } else if (missed.status === 'none') {
    status.replaceChildren('No games saved on this site yet: the positions come from your own Standard games.');
  } else if (missed.status === 'error') {
    status.classList.add('problems-error');
    status.replaceChildren(missed.message + ' ', reloadButton());
  } else {
    const count = (family) => missed.positions.filter((position) => position.family === family).length;
    const skipped = Object.entries(missed.notReplayed).map(([why, n]) => n.toLocaleString() + ' could not be replayed (' + why + ')');
    const source = 'your latest ' + missed.games.toLocaleString() + ' traced Standard games'
      + (missed.from === null ? '' : ' (since ' + new Date(missed.from).toLocaleDateString() + ')')
      + (skipped.length === 0 ? '' : '; ' + skipped.join(', '));
    status.replaceChildren(missed.positions.length === 0
      ? 'No missed 1-1 or 1-2 in ' + source + '.'
      : missed.positions.length.toLocaleString() + ' positions from ' + source + ': ' + count('1-1').toLocaleString()
        + ' with a 1-1, ' + count('1-2').toLocaleString() + ' with a 1-2.');
    start.hidden = missed.positions.length === 0;
  }
  const profile = missedPatternProfile(drillAttempts);
  byId('missed-stats').textContent = profile.tried === 0 ? 'Not tried yet.'
    : profile.tried.toLocaleString() + ' positions tried, ' + profile.found.toLocaleString() + ' found ('
      + Math.round(100 * profile.found / profile.tried) + '%)'
      + (profile.findMs === null ? '.' : '; median time to find ' + seconds(profile.findMs) + ', from ' + profile.found.toLocaleString()
        + (profile.found === 1 ? ' find.' : ' finds.'));
}

//-------HOME: start, profile, history, backup-------

function renderHome() {
  run = null;
  live = null;
  pointing = null;
  document.body.classList.remove('problems-running');
  byId('problems-play').hidden = true;
  byId('problems-summary').hidden = true;
  for (const id of HOME_SECTIONS) byId(id).hidden = false;
  byId('problems-start-set').textContent = 'Start ' + PROBLEM_SET_SIZE + ' problems';
  renderCellSizes();
  renderProfile();
  renderDrillHome();
  renderMissedHome();
  renderSkillDrillsHome();
  renderPointingHome();
  renderHistory();
}

const HOME_SECTIONS = ['problems-start', 'problems-profile', 'problems-drill', 'problems-missed', 'mentation-drills', 'problems-pointing', 'problems-history', 'problems-backup'];

function hideHome() {
  for (const id of [...HOME_SECTIONS, 'problems-summary']) byId(id).hidden = true;
}

function renderCellSizes() {
  const field = byId('problems-cell-size');
  for (const old of field.querySelectorAll('label')) old.remove();
  const playSelect = byId('problems-play-cell-size');
  if (playSelect) playSelect.replaceChildren();
  for (const size of PROBLEM_CELL_SIZES) {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'problems-cell-size';
    input.value = String(size);
    input.checked = size === cellPx;
    input.addEventListener('change', () => saveCellSize(size));
    label.append(input, ' ' + size + ' px');
    field.append(label);
    if (playSelect) {
      const opt = document.createElement('option');
      opt.value = String(size);
      opt.textContent = size + ' px' + (size === gameCellPx ? ' (game)' : '');
      opt.selected = size === cellPx;
      playSelect.append(opt);
    }
  }
  if (playSelect && !playSelect.dataset.bound) {
    playSelect.dataset.bound = '1';
    playSelect.addEventListener('change', () => {
      const next = Number(playSelect.value);
      if (PROBLEM_CELL_SIZES.includes(next)) saveCellSize(next);
    });
  }
}

function applyLiveCellSize() {
  const boardElement = byId('board');
  if (!boardElement || squareElements.length === 0) return;
  boardElement.style.setProperty('--cell-size', cellPx + 'px');
  measureGrid();
  if (live !== null) {
    if (live.phase === 'preview') cancelPreview();
    const problem = live.problem;
    if (!byId('problems-start-ring').hidden) placeRing(problem);
    const boxProblem = (live.mode === 'drill' || problem.isLastFlagStyle)
      ? { ...problem, start: problem.number }
      : problem.isTrapBail
        ? { ...problem, freshSafe: problem.primaryOverlapSafe }
        : problem.isEyesAhead
          ? { ...problem, start: problem.freshSafe[0] }
          : problem;
    if (!byId('problems-focus-box').hidden) placeFocusBox(boxProblem);
    if (problem.isTrapBail && problem.easyElsewhereCells && problem.easyElsewhereCells.length > 0 && !byId('problems-bail-box').hidden) {
      placeBailBox(problem.easyElsewhereCells);
    }
  }
}

function showCellSizeControls(size) {
  for (const input of byId('problems-cell-size').querySelectorAll('input[name="problems-cell-size"]')) {
    input.checked = Number(input.value) === size;
  }
  const playSelect = byId('problems-play-cell-size');
  if (playSelect) playSelect.value = String(size);
}

let cellSizeSavesSent = 0;

function saveCellSize(size) {
  // A closed database refuses the change: the controls go back to the size
  // still in use.
  if (problemDbClosedReason !== null) showCellSizeControls(cellPx);
  const tx = openProblemTransaction(PREFERENCE_STORE, 'square size not saved', 'readwrite');
  const saveNumber = ++cellSizeSavesSent;
  // Both controls show the choice at once; the size itself applies once
  // stored, so a failed save leaves the size in use, and the controls go
  // back to it. Saves commit in the order sent; the newest one's commit
  // shows its size again, after an earlier save's failure put the controls
  // back.
  showCellSizeControls(size);
  const store = tx.objectStore(PREFERENCE_STORE);
  store.put(size, 'cellPx');
  if (gameCellPx !== null) store.put(gameCellPx, 'gameCellPxSeen');
  tx.oncomplete = () => {
    cellPx = size;
    if (saveNumber === cellSizeSavesSent) showCellSizeControls(size);
    if (!byId('problems-play').hidden) applyLiveCellSize();
  };
  tx.onabort = () => {
    showCellSizeControls(cellPx);
    showTransactionAbort('square size not saved', tx);
  };
  tx.commit();
}

function seconds(ms) {
  return ms === null ? '\u2013' : (ms / 1000).toFixed(2) + ' s';
}

function cellText(row, text, className) {
  const td = document.createElement('td');
  td.textContent = text;
  if (className) td.className = className;
  row.append(td);
  return td;
}

// textColumns: indexes of the columns that hold words, aligned left.
function headerRow(table, labels, textColumns) {
  table.replaceChildren();
  const head = table.createTHead().insertRow();
  labels.forEach((label, i) => {
    const th = document.createElement('th');
    th.textContent = label;
    if (textColumns.includes(i)) th.className = 'problems-text';
    head.append(th);
  });
  return table.createTBody();
}

function levelLabel(level) {
  return level.endsWith('-') ? level.slice(0, -1) + '+' : level.replace('-', '\u2013');
}

// The skill levels of a class as ladder entries, and the levels left out
// because too few corpus moves stand behind their median.
function levelEntries(classId) {
  const entries = [];
  const missing = [];
  for (const level of bank.levels) {
    const ms = levelThinkMs(bank, classId, level);
    if (ms === null) {
      missing.push(levelLabel(level));
      continue;
    }
    entries.push({ ms, kind: 'level', label: levelLabel(level) + ' 3BV/s',
      title: 'Median of ' + bank.classes[classId].byLevel[level].freshMoves + ' moves in real games' });
  }
  return { entries, missing };
}

// A vertical ladder in the style of the game's 0-100% chart: fastest at the
// top, every entry at its exact time on the band, labels beside it.
function renderLadder(container, spec) {
  const figure = document.createElement('figure');
  figure.className = 'problems-ladder';
  const caption = document.createElement('figcaption');
  const title = document.createElement('span');
  title.className = 'problems-ladder-title';
  title.textContent = spec.title;
  const help = document.createElement('span');
  help.className = 'problems-help';
  help.title = spec.help;
  help.textContent = '(?)';
  caption.append(title, ' ', help);
  figure.append(caption);
  const note = document.createElement('p');
  note.className = 'problems-ladder-note';
  note.textContent = spec.entries.length === 0 ? spec.note + '. No times yet.' : spec.note;
  figure.append(note);
  container.append(figure);
  if (spec.entries.length === 0) return;
  const height = Math.max(200, spec.entries.length * LADDER_GAP_PX + 20);
  const layout = ladderLayout(spec.entries.map((e) => e.ms), height, LADDER_GAP_PX);
  const stage = document.createElement('div');
  stage.className = 'problems-ladder-stage';
  stage.style.height = height + 'px';
  const band = document.createElement('div');
  band.className = 'problems-ladder-band';
  for (const tick of layout.ticks) {
    const mark = document.createElement('span');
    mark.className = 'problems-ladder-tick';
    mark.style.top = tick.y + 'px';
    mark.textContent = (tick.ms / 1000).toFixed(2);
    band.append(mark);
  }
  const leaders = document.createElementNS(SVG_NS, 'svg');
  leaders.setAttribute('class', 'problems-ladder-leaders');
  leaders.setAttribute('viewBox', '0 0 16 ' + height);
  leaders.setAttribute('preserveAspectRatio', 'none');
  leaders.setAttribute('aria-hidden', 'true');
  stage.append(band, leaders);
  spec.entries.forEach((entry, i) => {
    const line = document.createElementNS(SVG_NS, 'line');
    line.setAttribute('x1', '0');
    line.setAttribute('y1', String(layout.dotY[i]));
    line.setAttribute('x2', '16');
    line.setAttribute('y2', String(layout.labelY[i]));
    leaders.append(line);
    const dot = document.createElement('span');
    dot.className = 'problems-ladder-dot';
    dot.dataset.kind = entry.kind;
    dot.style.top = layout.dotY[i] + 'px';
    const label = document.createElement('span');
    label.className = 'problems-ladder-label';
    label.dataset.kind = entry.kind;
    label.style.top = layout.labelY[i] + 'px';
    label.title = entry.title;
    const value = document.createElement('span');
    value.className = 'problems-ladder-value';
    value.textContent = seconds(entry.ms);
    const name = document.createElement('span');
    name.className = 'problems-ladder-name';
    name.textContent = entry.label;
    label.append(value, name);
    stage.append(dot, label);
  });
  figure.append(stage);
  if (spec.missing.length > 0) {
    const missing = document.createElement('p');
    missing.className = 'problems-ladder-note';
    missing.textContent = 'Too few games yet: ' + spec.missing.join(', ');
    figure.append(missing);
  }
}

function renderProfile() {
  const container = byId('problems-profile-ladders');
  container.replaceChildren();
  const earlier = attempts.filter((a) => a.protocol !== PROBLEM_PROTOCOL).length;
  const earlierNote = byId('problems-profile-earlier');
  earlierNote.textContent = earlier + ' earlier attempts, made without the focus box, are in the history but not in the ladders.';
  earlierNote.hidden = earlier === 0;
  for (const row of problemProfile(bank, attempts)) {
    const described = describeProblemClass(bank, row.classId);
    const { entries, missing } = levelEntries(row.classId);
    if (row.medianThinkMs !== null) {
      entries.push({ ms: row.medianThinkMs, kind: 'you', label: 'You',
        title: 'Your median over ' + row.thinkCount + ' solved problems' });
    }
    renderLadder(container, {
      title: described.name,
      help: described.rule,
      note: row.attempts === 0 ? 'Not tried yet' : row.solved + ' of ' + row.attempts + ' solved',
      entries,
      missing,
    });
  }
}

function renderHistory() {
  const recent = [...attempts].sort((a, b) => b.startedAt - a.startedAt).slice(0, HISTORY_ROWS);
  byId('problems-history-count').textContent = attempts.length === 0 ? 'No attempts yet.'
    : attempts.length + ' attempts saved; the latest ' + recent.length + ' are shown.';
  const body = headerRow(byId('problems-history-table'),
    ['When', 'Rule', 'Result', 'Thinking', 'Total', 'Extra clicks'], [0, 1, 2]);
  for (const attempt of recent) {
    const tr = body.insertRow();
    cellText(tr, new Date(attempt.startedAt).toLocaleString(), 'problems-text');
    const problem = bank.byId.get(attempt.problemId);
    if (problem === undefined) {
      cellText(tr, 'a problem not in bank ' + bank.bankId, 'problems-text');
      cellText(tr, OUTCOME_TEXT[attempt.outcome], 'problems-text');
      for (let i = 0; i < 3; i++) cellText(tr, '\u2013');
      continue;
    }
    const summary = summarizeAttempt(bank, attempt);
    cellText(tr, describeProblemClass(bank, problem.classId).name, 'problems-rule-name problems-text');
    cellText(tr, OUTCOME_TEXT[attempt.outcome], 'problems-text');
    cellText(tr, seconds(summary.thinkMs), 'problems-number');
    cellText(tr, seconds(summary.doneMs), 'problems-number');
    cellText(tr, String(summary.otherClicks));
  }
}

function exportAttempts() {
  const file = problemAttemptsFile(attempts, pointingRuns, drillAttempts, Date.now());
  const link = byId('problems-download');
  if (link.href) URL.revokeObjectURL(link.href);
  link.href = URL.createObjectURL(new Blob([JSON.stringify(file)], { type: 'application/json' }));
  link.download = 'minesweeper-problems-' + new Date().toISOString().slice(0, 10) + '.json';
  link.hidden = false;
  link.click();
}

async function importAttempts(fileInput) {
  const status = byId('problems-backup-status');
  const [file] = fileInput.files;
  fileInput.value = '';
  if (file === undefined) return;
  let read;
  try {
    read = readProblemAttemptsFile(JSON.parse(await file.text()), bank.width, bank.height);
  } catch (error) {
    status.textContent = 'Import failed: ' + error.message;
    status.hidden = false;
    return;
  }
  // Dedupe within the file first (first entry wins per startedAt), then check
  // against the stored databases inside the transaction so concurrent tabs
  // never collide on add() or lose existing records.
  const uniqueIncoming = (incoming) => {
    const known = new Set();
    return incoming.filter((item) => !known.has(item.startedAt) && known.add(item.startedAt));
  };
  const incomingAttempts = uniqueIncoming(read.valid);
  const incomingRuns = uniqueIncoming(read.validRuns);
  const incomingDrills = uniqueIncoming(read.validDrills);
  const tx = openProblemTransaction([ATTEMPT_STORE, POINTING_STORE, DRILL_STORE], 'import not saved', 'readwrite');
  const added = { attempts: [], runs: [], drills: [] };
  const kept = { attempts: [], runs: [], drills: [] };
  const mergeStore = (storeName, items, addedList, keptList) => {
    const store = tx.objectStore(storeName);
    for (const item of items) {
      const req = store.get(item.startedAt);
      req.onsuccess = () => {
        if (req.result !== undefined) {
          keptList.push(req.result);
          return;
        }
        store.put(item);
        addedList.push(item);
      };
    }
  };
  mergeStore(ATTEMPT_STORE, incomingAttempts, added.attempts, kept.attempts);
  mergeStore(POINTING_STORE, incomingRuns, added.runs, kept.runs);
  mergeStore(DRILL_STORE, incomingDrills, added.drills, kept.drills);
  tx.onabort = () => showTransactionAbort('import not saved', tx);
  tx.oncomplete = () => {
    const syncRam = (list, items) => {
      const known = new Set(list.map((item) => item.startedAt));
      for (const item of items) {
        if (!known.has(item.startedAt)) {
          known.add(item.startedAt);
          list.push(item);
        }
      }
      list.sort((a, b) => a.startedAt - b.startedAt);
    };
    syncRam(attempts, [...added.attempts, ...kept.attempts]);
    syncRam(pointingRuns, [...added.runs, ...kept.runs]);
    syncRam(drillAttempts, [...added.drills, ...kept.drills]);
    const already = read.valid.length - added.attempts.length + read.validRuns.length - added.runs.length
      + read.validDrills.length - added.drills.length;
    status.textContent = 'Imported ' + added.attempts.length + ' new attempts, ' + added.runs.length + ' pointing runs, and '
      + added.drills.length + ' drill attempts; ' + already + ' were already here'
      + (read.rejected > 0 ? '; ' + read.rejected + ' invalid items were rejected.' : '.');
    status.hidden = false;
    renderProfile();
    renderPointingHome();
    renderDrillHome();
    renderMissedHome();
    renderHistory();
  };
}

//-------PLAYING A SET-------

const cryptoRandom = () => crypto.getRandomValues(new Uint32Array(1))[0] / 4294967296;

// run.mode: 'problems' (a set of problems) or 'drill' (a last-flag drill set).
function beginSet() {
  run = { mode: 'problems', problems: pickProblemSet(bank, attempts, cryptoRandom), index: 0, setStartedAt: Date.now(), results: [] };
  hideHome();
  byId('problems-play').hidden = false;
  document.body.classList.add('problems-running');
  showProblem();
}

function beginDrill() {
  run = { mode: 'drill', problems: pickDrillSet(bank, drillAttempts, cryptoRandom), index: 0, setStartedAt: Date.now(), results: [] };
  hideHome();
  byId('problems-play').hidden = false;
  document.body.classList.add('problems-running');
  showProblem();
}

function beginMissedDrill() {
  run = { mode: 'missed-pattern', problems: pickMissedPatternSet(missed.positions, drillAttempts, cryptoRandom), index: 0,
    setStartedAt: Date.now(), results: [] };
  hideHome();
  byId('problems-play').hidden = false;
  document.body.classList.add('problems-running');
  showProblem();
}

function beginSkillDrill(drillId) {
  const spec = SKILL_DRILL_BY_ID.get(drillId);
  if (!spec) return;
  run = {
    mode: 'skill-drill',
    drillId,
    spec,
    problems: buildSkillDrillSet(bank, drillId, cryptoRandom),
    index: 0,
    setStartedAt: Date.now(),
    results: [],
    resultLines: [],
  };
  hideHome();
  byId('problems-play').hidden = false;
  document.body.classList.add('problems-running');
  showProblem();
}

function buildBoard(width, height) {
  const boardElement = byId('board');
  boardElement.style.setProperty('--cell-size', cellPx + 'px');
  boardElement.style.setProperty('--board-width', String(width));
  if (boardShape === null || boardShape.width !== width || boardShape.height !== height) {
    boardShape = { width, height };
    boardElement.replaceChildren();
    squareElements = [];
    for (let i = 0; i < width * height; i++) {
      const square = document.createElement('div');
      boardElement.append(square);
      squareElements.push(square);
    }
  }
}

function paintSquare(i, showContext) {
  const element = squareElements[i];
  const board = live.board;
  if (showContext && board.revealed[i]) {
    if (board.mine[i]) {
      BoardUI.paintCell(element, { kind: 'mine-hit' }, boardPrefs);
      return;
    }
    BoardUI.paintCell(element, { kind: 'open', adjacent: board.adjacent[i] }, boardPrefs);
    return;
  }
  BoardUI.paintCell(
    element,
    showContext && board.flagged[i] ? { kind: 'flag' } : { kind: 'covered' },
    boardPrefs,
  );
}

let problemChordFlexTimer = null;
let problemChordFlexShownAt = 0;

function clearProblemHover() {
  if (problemHoverState === null) return;
  problemHoverState = BoardUI.clearHover(byId('board'), squareElements, problemHoverState);
}

function clearProblemPresses() {
  if (problemChordFlexTimer !== null) {
    clearTimeout(problemChordFlexTimer);
    problemChordFlexTimer = null;
  }
  problemChordFlexShownAt = 0;
  clearProblemHover();
  if (pressedSquares.length === 0) return;
  const isCoveredUnflagged = (i) => Boolean(live && live.board && !live.board.revealed[i] && !live.board.flagged[i]);
  pressedSquares = BoardUI.setPressed(squareElements, pressedSquares, [], isCoveredUnflagged);
}

function applyProblemShortChordFlex(cell, keepStart = false) {
  const prevStart = keepStart ? problemChordFlexShownAt : 0;
  clearProblemPresses();
  if (live === null || live.phase !== 'running' || cell === null) return false;
  if (!live.board.revealed[cell] || live.board.adjacent[cell] <= 0) return false;
  const isCoveredUnflagged = (i) => Boolean(live && live.board && !live.board.revealed[i] && !live.board.flagged[i]);
  const targets = GuardianAngel.neighbors(cell, boardShape.width, boardShape.height).filter(isCoveredUnflagged);
  if (targets.length === 0) return false;
  pressedSquares = BoardUI.setPressed(squareElements, pressedSquares, targets, isCoveredUnflagged);
  problemChordFlexShownAt = prevStart > 0 ? prevStart : performance.now();
  return true;
}

function pulseProblemShortChordFlex(cell) {
  if (!applyProblemShortChordFlex(cell)) return;
  problemChordFlexTimer = setTimeout(() => {
    problemChordFlexTimer = null;
    clearProblemPresses();
    refreshProblemHoverPreview(cursorClient === null ? null : squareAt(gridPosition(cursorClient)));
  }, BoardUI.SHORT_CHORD_FLEX_MS);
}

function finishProblemShortChordFlex(cell) {
  if (problemChordFlexShownAt === 0 || pressedSquares.length === 0) {
    clearProblemPresses();
    refreshProblemHoverPreview(cell);
    return;
  }
  const remaining = BoardUI.SHORT_CHORD_FLEX_MS - (performance.now() - problemChordFlexShownAt);
  if (remaining <= 0) {
    clearProblemPresses();
    refreshProblemHoverPreview(cell);
    return;
  }
  if (problemChordFlexTimer !== null) clearTimeout(problemChordFlexTimer);
  problemChordFlexTimer = setTimeout(() => {
    problemChordFlexTimer = null;
    clearProblemPresses();
    refreshProblemHoverPreview(cursorClient === null ? null : squareAt(gridPosition(cursorClient)));
  }, remaining);
}

function refreshProblemHoverPreview(square) {
  if (live === null || live.phase !== 'running') {
    clearProblemPresses();
    return;
  }
  const isCoveredUnflagged = (i) => Boolean(live && live.board && !live.board.revealed[i] && !live.board.flagged[i]);
  if (live.leftDown || live.rightDown) {
    clearProblemHover();
    if (square === null) {
      clearProblemPresses();
      return;
    }
    let targets = [];
    if (boardPrefs.leftClickFlags) {
      if (live.rightDown) {
        if (isCoveredUnflagged(square)) targets = [square];
      } else if (live.leftDown && live.board.revealed[square] && live.board.adjacent[square] > 0) {
        targets = GuardianAngel.neighbors(square, boardShape.width, boardShape.height).filter(isCoveredUnflagged);
      }
    } else if (!live.chordGesture && isCoveredUnflagged(square)) {
      targets = [square];
    } else if (live.board.revealed[square] && live.board.adjacent[square] > 0) {
      targets = GuardianAngel.neighbors(square, boardShape.width, boardShape.height).filter(isCoveredUnflagged);
    }
    pressedSquares = BoardUI.setPressed(squareElements, pressedSquares, targets, isCoveredUnflagged);
    return;
  }
  if (live.pendingLeftChord) {
    if (square !== null && live.board.revealed[square] && live.board.adjacent[square] > 0) {
      applyProblemShortChordFlex(square, true);
    } else {
      clearProblemPresses();
    }
    return;
  }
  if (pressedSquares.length > 0) {
    clearProblemHover();
    return;
  }
  if (!boardPrefs.hoverStyle || boardPrefs.hoverStyle === 'off' || square === null) {
    clearProblemHover();
    return;
  }
  problemHoverState = BoardUI.applyHover(byId('board'), squareElements, problemHoverState, {
    style: boardPrefs.hoverStyle,
    index: square,
    width: boardShape.width,
    getCell: (i) => ({
      revealed: live.board.revealed[i],
      flagged: live.board.flagged[i],
      exploded: false,
      adjacent: live.board.adjacent[i],
    }),
    neighbors: (i) => GuardianAngel.neighbors(i, boardShape.width, boardShape.height),
  });
}

function paintBoard(showContext) {
  for (let i = 0; i < squareElements.length; i++) paintSquare(i, showContext);
}

// Enter works from Next wherever it sits; scrolling it into view would move
// the board mid-run on a short window.
function focusNext() {
  byId('problems-next').focus({ preventScroll: true });
}

function setInstruction(text) {
  byId('problems-play-instruction').textContent = text;
}

function setSizerTexts(id, texts) {
  const sizer = byId(id);
  sizer.replaceChildren(...texts.map((text) => {
    const span = document.createElement('span');
    span.textContent = text;
    return span;
  }));
}

function setPlayHeadReserve(counts, instructions) {
  setSizerTexts('problems-play-count-sizer', counts);
  setSizerTexts('problems-play-instruction-sizer', instructions);
}

function showProblem() {
  const problem = run.problems[run.index];
  const ownPosition = run.mode === 'missed-pattern';
  live = {
    mode: run.mode,
    problem,
    board: ownPosition ? missedPatternBoard(problem) : problemBoard(bank, problem),
    phase: 'waiting',
    previewT: null,
    startT: null,
    actions: [],
    samples: { t: [], x: [], y: [] },
    leftDown: false,
    rightDown: false,
    pendingRightFlag: false,
    pendingLeftChord: false,
    leftDownT: null,
    chordGesture: false,
    bailedWithSpace: false,
    previewFrame: null,
    timeoutTimer: null,
  };
  byId('problems-result').hidden = true;
  byId('problems-bail-box').hidden = true;
  byId('problems-key-missed-wrap').hidden = !ownPosition;
  const titlePrefix = run.mode === 'drill'
    ? 'Last-flag drill '
    : ownPosition
      ? 'Missed pattern '
      : run.mode === 'skill-drill'
        ? run.spec.title + ' \u2014 Round '
        : 'Problem ';
  const countText = titlePrefix + (run.index + 1) + ' of ' + run.problems.length;
  const maxCountText = titlePrefix + run.problems.length + ' of ' + run.problems.length;
  const waitingText = ownPosition ? PLAY_INSTRUCTIONS.waitingMissed : PLAY_INSTRUCTIONS.waiting;
  const runningText = ownPosition
    ? PLAY_INSTRUCTIONS.runningMissed
    : run.mode === 'drill'
      ? PLAY_INSTRUCTIONS.runningDrill
      : run.mode === 'skill-drill'
        ? run.spec.instruction
        : PLAY_INSTRUCTIONS.runningProblem;
  // A drill note's count or path ratio can outgrow its reserved width, so the
  // run also keeps every result line it has shown: one such line lengthens the
  // head only after its round, and the rest of the run keeps that height.
  const outcomeTexts = run.mode === 'skill-drill'
    ? [...skillDrillResultLines(run.spec), ...run.resultLines]
    : OUTCOME_TEXTS;
  setPlayHeadReserve([countText, maxCountText], [waitingText, runningText, ...outcomeTexts]);
  byId('problems-play-count').textContent = countText;
  setInstruction(waitingText);
  if (ownPosition) buildBoard(problem.width, problem.height);
  else buildBoard(bank.width, bank.height);
  paintBoard(false);
  measureGrid();
  placeRing(problem);
  // The drill is finding the pattern on the whole board: nothing marks where.
  if (ownPosition) {
    byId('problems-focus-box').hidden = true;
    return;
  }
  // A drill's box surrounds the number whose last flag is missing.
  const boxProblem = (run.mode === 'drill' || problem.isLastFlagStyle)
    ? { ...problem, start: problem.number }
    : problem.isTrapBail
      ? { ...problem, freshSafe: problem.primaryOverlapSafe }
      : problem.isEyesAhead
        ? { ...problem, start: problem.freshSafe[0] }
        : problem;
  placeFocusBox(boxProblem);
  if (problem.isTrapBail && problem.easyElsewhereCells && problem.easyElsewhereCells.length > 0) {
    placeBailBox(problem.easyElsewhereCells);
  }
}

// The square size is measured once per problem, pointing run, or size
// change, after layout. Positions are read against the board's rectangle at
// each event, so neither scrolling (the page, or the board area sideways on
// narrow screens) nor the layout moving the board during a run (a longer
// instruction wrapping above it) shifts which square the cursor is over or
// the recorded positions.
function measureGrid() {
  const first = squareElements[0].getBoundingClientRect();
  const last = squareElements[squareElements.length - 1].getBoundingClientRect();
  boardGrid = {
    cellW: (last.right - first.left) / boardShape.width,
    cellH: (last.bottom - first.top) / boardShape.height,
  };
}

// A square's rectangle in the board area's own coordinates (the area scrolls
// sideways on narrow screens, and its overlays scroll with it).
function squareInArea(cell) {
  const area = byId('problems-board-area');
  const areaRect = area.getBoundingClientRect();
  const rect = squareElements[cell].getBoundingClientRect();
  const left = rect.left - areaRect.left + area.scrollLeft;
  const top = rect.top - areaRect.top + area.scrollTop;
  return { left, top, right: left + rect.width, bottom: top + rect.height };
}

function placeRing(problem) {
  placeRingOver(problem.start, live.mode === 'missed-pattern' ? MISSED_RING_AT : problem.startAt);
}

// The ring around a square; its dot at `at` (fractions of the square).
function placeRingOver(cell, at) {
  const ring = byId('problems-start-ring');
  const square = squareInArea(cell);
  const size = cellPx * 1.8;
  ring.style.width = size + 'px';
  ring.style.height = size + 'px';
  ring.style.left = ((square.left + square.right) / 2 - size / 2) + 'px';
  ring.style.top = ((square.top + square.bottom) / 2 - size / 2) + 'px';
  ring.style.setProperty('--dot-x', (50 + (at[0] - 0.5) * cellPx / size * 100) + '%');
  ring.style.setProperty('--dot-y', (50 + (at[1] - 0.5) * cellPx / size * 100) + '%');
  ring.hidden = false;
}

// The area where the answer lies, shown from the start through the result.
function placeFocusBox(problem) {
  const box = problemFocusBox(bank, problem);
  const first = squareInArea(box.row0 * bank.width + box.col0);
  const last = squareInArea(box.row1 * bank.width + box.col1);
  const element = byId('problems-focus-box');
  const pad = 3;
  element.style.left = (first.left - pad) + 'px';
  element.style.top = (first.top - pad) + 'px';
  element.style.width = (last.right - first.left + 2 * pad) + 'px';
  element.style.height = (last.bottom - first.top + 2 * pad) + 'px';
  element.hidden = false;
}

function placeBailBox(cells) {
  const cols = cells.map((c) => c % bank.width);
  const rows = cells.map((c) => Math.floor(c / bank.width));
  const col0 = Math.max(0, Math.min(...cols) - 1);
  const row0 = Math.max(0, Math.min(...rows) - 1);
  const col1 = Math.min(bank.width - 1, Math.max(...cols) + 1);
  const row1 = Math.min(bank.height - 1, Math.max(...rows) + 1);
  const first = squareInArea(row0 * bank.width + col0);
  const last = squareInArea(row1 * bank.width + col1);
  const element = byId('problems-bail-box');
  const pad = 3;
  element.style.left = (first.left - pad) + 'px';
  element.style.top = (first.top - pad) + 'px';
  element.style.width = (last.right - first.left + 2 * pad) + 'px';
  element.style.height = (last.bottom - first.top + 2 * pad) + 'px';
  element.hidden = false;
}

function gridPosition(event) {
  const first = squareElements[0].getBoundingClientRect();
  return {
    x: (event.clientX - first.left) / boardGrid.cellW,
    y: (event.clientY - first.top) / boardGrid.cellH,
  };
}

function squareAt(position) {
  const col = Math.floor(position.x);
  const row = Math.floor(position.y);
  if (col < 0 || row < 0 || col >= boardShape.width || row >= boardShape.height) return null;
  return row * boardShape.width + col;
}

function onPointerMove(event) {
  cursorClient = { clientX: event.clientX, clientY: event.clientY };
  if (pointing !== null) {
    onPointingMove(event);
    return;
  }
  if (live === null || live.phase === 'done') return;
  const position = gridPosition(event);
  const square = squareAt(position);
  if (live.phase === 'waiting') {
    if (square !== live.problem.start) return;
    if (live.mode === 'drill' || live.mode === 'missed-pattern' || (live.mode === 'skill-drill' && live.problem.isLastFlagStyle)) {
      startDrillPosition(event.timeStamp, position);
    } else {
      beginPreview(event.timeStamp, position);
    }
    return;
  }
  live.samples.t.push(event.timeStamp);
  live.samples.x.push(position.x);
  live.samples.y.push(position.y);
  if (live.phase === 'preview' && square !== live.problem.start) cancelPreview();
  if (live.phase === 'running') refreshProblemHoverPreview(square);
}

// The pointer leaving the window sends no mousemove, so the last point would
// stay over the start square; a preview needs the cursor resting on it.
function onPointerLeave() {
  cursorClient = null;
  if (live !== null && live.phase === 'preview') cancelPreview();
  clearProblemPresses();
}

// A drill position has nothing to open first: the board appears in the frame
// after the cursor reaches the ring, and that frame's timestamp is time zero.
function startDrillPosition(t, position) {
  live.phase = 'appearing';
  live.samples = { t: [t], x: [position.x], y: [position.y] };
  requestAnimationFrame((frameT) => {
    if (live === null || live.phase !== 'appearing') return;
    paintBoard(true);
    byId('problems-start-ring').hidden = true;
    live.startT = frameT;
    live.phase = 'running';
    if (live.mode === 'missed-pattern') {
      setInstruction(PLAY_INSTRUCTIONS.runningMissed);
      live.timeoutTimer = setTimeout(() => finishCurrent('timeout', performance.now()), MISSED_PATTERN_TIMEOUT_MS);
      return;
    }
    setInstruction(live.mode === 'skill-drill'
      ? run.spec.instruction
      : PLAY_INSTRUCTIONS.runningDrill);
    live.timeoutTimer = setTimeout(() => finishCurrent('timeout', performance.now()), LAST_FLAG_TIMEOUT_MS);
  });
}

function finishCurrent(outcome, t) {
  clearProblemPresses();
  if (live.mode === 'drill') finishDrillAttempt(outcome, t);
  else if (live.mode === 'missed-pattern') finishMissedPatternAttempt(outcome, t);
  else if (live.mode === 'skill-drill') finishSkillDrillAttempt(outcome, t);
  else finishAttempt(outcome, t);
}

function beginPreview(t, position) {
  live.phase = 'preview';
  live.previewT = t;
  live.samples = { t: [t], x: [position.x], y: [position.y] };
  paintBoard(true);
  live.previewFrame = requestAnimationFrame(previewFrame);
}

function cancelPreview() {
  cancelAnimationFrame(live.previewFrame);
  live.phase = 'waiting';
  live.previewT = null;
  live.samples = { t: [], x: [], y: [] };
  paintBoard(false);
}

// Each frame of the preview checks that the start square is still under the
// cursor: the page or the board area can scroll it away from a still cursor,
// and back, which sends no mousemove. The square opens in the first frame at
// or after the preview's end; that frame's timestamp is the attempt's time
// zero (the frame that first draws the new number).
function previewFrame(frameT) {
  if (squareAt(gridPosition(cursorClient)) !== live.problem.start) {
    cancelPreview();
    return;
  }
  if (frameT - live.previewT < PROBLEM_PREVIEW_MS) {
    live.previewFrame = requestAnimationFrame(previewFrame);
    return;
  }
  const effect = applyProblemAction(live.board, 'reveal', live.problem.start);
  for (const cell of effect.opened) paintSquare(cell, true);
  byId('problems-start-ring').hidden = true;
  live.startT = frameT;
  live.phase = 'running';
  setInstruction(live.mode === 'skill-drill'
    ? run.spec.instruction
    : PLAY_INSTRUCTIONS.runningProblem);
  live.timeoutTimer = setTimeout(() => finishCurrent('timeout', performance.now()), PROBLEM_TIMEOUT_MS);
}

// gesture: the chord came from both buttons (the second half of a 1.5 click).
function act(kind, cell, t, gesture) {
  if (live.mode === 'missed-pattern') {
    actOnMissedPattern(kind, cell, t, gesture);
    return;
  }
  const effect = applyProblemAction(live.board, kind, cell);
  live.actions.push({ t: t - live.startT, kind, cell, ...(gesture ? { gesture: true } : {}) });
  for (const opened of effect.opened) paintSquare(opened, true);
  if (effect.flagChanged) paintSquare(cell, true);
  if (effect.mineHit !== null) {
    finishCurrent('mine', t);
    return;
  }
  if (live.mode === 'skill-drill' && live.problem.isTrapBail) {
    const clickedEasy = live.problem.easyElsewhereCells.includes(cell) && effect.opened.length > 0;
    const solvedOverlap = live.problem.primaryOverlapSafe.every((c) => live.board.revealed[c]);
    if (clickedEasy || solvedOverlap) {
      finishCurrent('solved', t);
      return;
    }
  }
  if (problemSolved(live.board, live.problem)) finishCurrent('solved', t);
}

function canChordProblemCell(board, cell) {
  return cell !== null && board.revealed[cell] && problemActionTargets(board, 'chord', cell).length > 0;
}

// Buttons as in the game (respecting leftClickFlags, actOnPress, ctrlChord,
// recoverEarlyMineMarkings, recoverEarlyChords).
function onBoardMouseDown(event) {
  if (pointing !== null) {
    onPointingPress(event);
    return;
  }
  if (live === null || live.phase !== 'running') return;
  // A press made before the board appeared (handled after it) answers nothing on it.
  if (live.mode === 'missed-pattern' && event.timeStamp < live.startT) return;
  const cell = squareAt(gridPosition(event));
  if (boardPrefs.leftClickFlags) {
    if (event.button !== 0 && event.button !== 2) return;
    live.pendingLeftChord = false;
    if (event.button === 0) {
      if (cell === null) {
        if (boardPrefs.recoverEarlyChords) {
          live.pendingLeftChord = true;
          live.leftDownT = event.timeStamp;
        }
        return;
      }
      if (!live.board.revealed[cell]) {
        clearProblemPresses();
        act(live.board.flagged[cell] ? 'unflag' : 'flag', cell, event.timeStamp);
        refreshProblemHoverPreview(cell);
        return;
      }
      if (live.board.revealed[cell]) {
        if (boardPrefs.actOnPress) {
          if (boardPrefs.recoverEarlyChords && !canChordProblemCell(live.board, cell)) {
            live.pendingLeftChord = true;
            live.leftDownT = event.timeStamp;
            applyProblemShortChordFlex(cell);
            return;
          }
          clearProblemPresses();
          const ready = canChordProblemCell(live.board, cell);
          act('chord', cell, event.timeStamp);
          if (!ready) pulseProblemShortChordFlex(cell);
          else refreshProblemHoverPreview(cell);
          return;
        }
        live.leftDown = true;
        live.leftDownT = event.timeStamp;
        live.chordGesture = true;
        refreshProblemHoverPreview(cell);
      }
      return;
    }
    if (boardPrefs.actOnPress) {
      clearProblemPresses();
      if (cell !== null && !live.board.revealed[cell] && !live.board.flagged[cell]) {
        act('reveal', cell, event.timeStamp);
      }
      refreshProblemHoverPreview(cell);
      return;
    }
    live.rightDown = true;
    refreshProblemHoverPreview(cell);
    return;
  }
  if (event.button === 2) {
    if (live.pendingLeftChord) {
      live.pendingLeftChord = false;
      clearProblemPresses();
    }
    if (live.leftDown) {
      live.pendingRightFlag = false;
      live.chordGesture = true;
      if (boardPrefs.actOnPress) {
        live.leftDown = false;
        clearProblemPresses();
        const ready = cell !== null && canChordProblemCell(live.board, cell);
        if (cell !== null && live.board.revealed[cell]) act('chord', cell, event.timeStamp, true);
        if (cell !== null && live.board.revealed[cell] && !ready) pulseProblemShortChordFlex(cell);
        else refreshProblemHoverPreview(cell);
        return;
      }
      refreshProblemHoverPreview(cell);
      return;
    }
    if (cell !== null && !live.board.revealed[cell]) {
      live.pendingRightFlag = false;
      clearProblemPresses();
      act(live.board.flagged[cell] ? 'unflag' : 'flag', cell, event.timeStamp);
      refreshProblemHoverPreview(cell);
    } else if (boardPrefs.recoverEarlyMineMarkings) {
      live.pendingRightFlag = true;
    }
    return;
  }
  if (event.button !== 0) return;
  live.pendingLeftChord = false;
  const rightHeld = (event.buttons & 2) !== 0;
  if (rightHeld) live.pendingRightFlag = false;
  if (cell === null) {
    if (boardPrefs.recoverEarlyChords) {
      live.pendingLeftChord = true;
      live.leftDownT = event.timeStamp;
      live.chordGesture = rightHeld;
    }
    return;
  }
  if (boardPrefs.actOnPress) {
    if (rightHeld) {
      if (canChordProblemCell(live.board, cell)) {
        clearProblemPresses();
        act('chord', cell, event.timeStamp, true);
        refreshProblemHoverPreview(cell);
      } else if (boardPrefs.recoverEarlyChords) {
        live.pendingLeftChord = true;
        live.leftDownT = event.timeStamp;
        live.chordGesture = true;
        if (live.board.revealed[cell]) applyProblemShortChordFlex(cell);
        else clearProblemPresses();
      } else if (live.board.revealed[cell]) {
        clearProblemPresses();
        act('chord', cell, event.timeStamp, true);
        pulseProblemShortChordFlex(cell);
      }
      return;
    }
    if (!live.board.revealed[cell] && !live.board.flagged[cell]) {
      clearProblemPresses();
      act('reveal', cell, event.timeStamp);
      refreshProblemHoverPreview(cell);
      return;
    }
    if (canChordProblemCell(live.board, cell)) {
      clearProblemPresses();
      act('chord', cell, event.timeStamp);
      refreshProblemHoverPreview(cell);
    } else if (boardPrefs.recoverEarlyChords) {
      live.pendingLeftChord = true;
      live.leftDownT = event.timeStamp;
      live.chordGesture = false;
      if (live.board.revealed[cell]) applyProblemShortChordFlex(cell);
      else clearProblemPresses();
    } else if (live.board.revealed[cell]) {
      clearProblemPresses();
      act('chord', cell, event.timeStamp);
      pulseProblemShortChordFlex(cell);
    }
    return;
  }
  live.leftDown = true;
  live.leftDownT = event.timeStamp;
  live.chordGesture = rightHeld;
  refreshProblemHoverPreview(cell);
}

function onMouseUp(event) {
  if (live === null || live.phase !== 'running') return;
  if (event.button === 2) {
    if (live.rightDown) {
      live.rightDown = false;
      clearProblemPresses();
      const cell = squareAt(gridPosition(event));
      if (cell !== null && !live.board.revealed[cell] && !live.board.flagged[cell]) {
        act('reveal', cell, event.timeStamp);
      }
      refreshProblemHoverPreview(cell);
      return;
    }
    if (live.pendingRightFlag) {
      live.pendingRightFlag = false;
      if (!live.leftDown && boardPrefs.recoverEarlyMineMarkings) {
        const cell = squareAt(gridPosition(event));
        if (cell !== null && !live.board.revealed[cell] && !live.board.flagged[cell]) {
          clearProblemPresses();
          act('flag', cell, event.timeStamp);
          refreshProblemHoverPreview(cell);
        }
      }
    }
    if (!live.leftDown) live.chordGesture = false;
    return;
  }
  if (event.button === 0 && live.pendingLeftChord) {
    const hadFlex = problemChordFlexShownAt > 0;
    live.pendingLeftChord = false;
    const gesture = live.chordGesture;
    live.chordGesture = false;
    const cell = squareAt(gridPosition(event));
    if (boardPrefs.recoverEarlyChords && canChordProblemCell(live.board, cell)) {
      clearProblemPresses();
      act('chord', cell, event.timeStamp, gesture || undefined);
      refreshProblemHoverPreview(cell);
    } else if (hadFlex) {
      finishProblemShortChordFlex(cell);
    } else if (problemChordFlexTimer === null) {
      clearProblemPresses();
      refreshProblemHoverPreview(cell);
    }
    return;
  }
  if (event.button !== 0 || !live.leftDown) return;
  live.leftDown = false;
  const gesture = live.chordGesture;
  live.chordGesture = false;
  clearProblemPresses();
  const cell = squareAt(gridPosition(event));
  if (cell === null) return;
  if (gesture) {
    if (live.board.revealed[cell]) act('chord', cell, event.timeStamp, true);
    refreshProblemHoverPreview(cell);
    return;
  }
  act(live.board.revealed[cell] ? 'chord' : 'reveal', cell, event.timeStamp);
  refreshProblemHoverPreview(cell);
}

function finishAttempt(outcome, endT) {
  clearTimeout(live.timeoutTimer);
  live.phase = 'done';
  const attempt = {
    startedAt: Math.round(performance.timeOrigin + live.startT),
    protocol: PROBLEM_PROTOCOL,
    bankId: bank.bankId,
    problemId: live.problem.id,
    classId: live.problem.classId,
    setStartedAt: run.setStartedAt,
    cellPx,
    timeOriginMs: performance.timeOrigin,
    previewT: live.previewT,
    startT: live.startT,
    endT,
    outcome,
    actions: live.actions,
    samples: {
      t: live.samples.t.map((t) => t - live.startT),
      x: live.samples.x,
      y: live.samples.y,
    },
  };
  if (!validProblemAttempt(attempt, bank.width, bank.height)) showFailure('attempt ' + attempt.startedAt + ' could not be recorded: its record is malformed');
  saveFinishedAttempt(ATTEMPT_STORE, 'attempt not saved', attempt, attempts, 'problem',
    () => (outcome === 'abandoned' ? renderSummary() : renderResult(attempt)));
}

// A finished attempt's save. Its result shows once the save commits, and
// until then Next waits and Stop or Esc ends the set once it commits, so no
// key pressed meanwhile opens a screen the save would then replace, and the
// attempt joins the set it was played in.
function saveFinishedAttempt(store, what, attempt, savedList, statisticsMode, showResult) {
  const finished = live;
  finished.saving = true;
  const tx = openProblemTransaction(store, what, 'readwrite');
  tx.objectStore(store).add(attempt);
  tx.onabort = () => showTransactionAbort(what, tx);
  tx.oncomplete = () => {
    finished.saving = false;
    savedList.push(attempt);
    run.results.push(attempt);
    reportPlayStatistics(statisticsMode, attempt.outcome, attempt.startT, attempt.endT);
    if (finished.stopAfterSave) renderSummary();
    else showResult();
  };
  tx.commit();
}

function valueBlock(number, label) {
  const block = document.createElement('div');
  block.className = 'problems-value';
  const value = document.createElement('span');
  value.className = 'problems-value-number';
  value.textContent = number;
  const caption = document.createElement('span');
  caption.className = 'problems-value-label';
  caption.textContent = label;
  block.append(value, caption);
  return block;
}

function renderResult(attempt) {
  const summary = summarizeAttempt(bank, attempt);
  const problem = live.problem;
  paintBoard(true);
  for (const cell of problem.freshSafe) squareElements[cell].classList.add('problems-answer-safe');
  for (const cell of problem.freshMines) squareElements[cell].classList.add('problems-answer-mine');
  squareElements[problem.start].classList.add('problems-start-square');
  setInstruction(OUTCOME_TEXT[attempt.outcome]);

  const values = byId('problems-result-values');
  values.replaceChildren(valueBlock(seconds(summary.thinkMs), 'thinking'),
    valueBlock(seconds(summary.travelMs), 'moving'), valueBlock(seconds(summary.doneMs), 'total'));
  if (summary.otherClicks > 0) values.append(valueBlock(String(summary.otherClicks), 'extra clicks'));

  const described = describeProblemClass(bank, problem.classId);
  const { entries, missing } = levelEntries(problem.classId);
  if (summary.thinkMs !== null) entries.push({ ms: summary.thinkMs, kind: 'you', label: 'You', title: 'This problem' });
  const first = problem.original.first;
  if (first !== null && first.immediate && first.thinkMs !== undefined) {
    entries.push({ ms: first.thinkMs, kind: 'original', label: 'Original player',
      title: problem.sourceBvs.toFixed(2) + ' 3BV/s in that game' });
  }
  const ladder = byId('problems-result-ladder');
  ladder.replaceChildren();
  renderLadder(ladder, { title: described.name, help: described.rule, note: 'Thinking time by skill level (3BV/s)', entries, missing });

  const last = run.index === run.problems.length - 1;
  byId('problems-answer-key').hidden = false;
  byId('problems-stop').hidden = false;
  byId('problems-next').textContent = last ? 'Finish the set (Enter)' : 'Next problem (Enter)';
  byId('problems-result').hidden = false;
  focusNext();
}

function nextProblem() {
  if (pointing !== null) {
    if (pointing.phase === 'done' && !pointing.saving) renderHome();
    return;
  }
  if (live === null || live.phase !== 'done' || live.saving) return;
  if (run.index === run.problems.length - 1) {
    renderSummary();
    return;
  }
  run.index++;
  showProblem();
}

function stopSet() {
  if (live !== null && live.saving) {
    live.stopAfterSave = true;
    return;
  }
  if (live !== null && live.phase === 'running') {
    finishCurrent('abandoned', performance.now());
    return;
  }
  if (live !== null && live.phase === 'preview') cancelAnimationFrame(live.previewFrame);
  renderSummary();
}

function renderSummary() {
  if (run.results.length === 0) {
    renderHome();
    return;
  }
  live = null;
  document.body.classList.remove('problems-running');
  byId('problems-play').hidden = true;
  byId('problems-summary').hidden = false;
  if (run.mode === 'drill') {
    const body = headerRow(byId('problems-summary-table'), ['#', 'Result', 'Time', 'Clicks', '1.5 click'], [1, 4]);
    run.results.forEach((attempt, i) => {
      const summary = summarizeDrillAttempt(bank, attempt);
      const tr = body.insertRow();
      cellText(tr, String(i + 1));
      cellText(tr, OUTCOME_TEXT[attempt.outcome], 'problems-text');
      cellText(tr, seconds(summary.doneMs), 'problems-number');
      cellText(tr, String(summary.clicks), 'problems-number');
      cellText(tr, summary.usedGesture ? 'yes' : 'no', 'problems-text');
    });
  } else if (run.mode === 'missed-pattern') {
    const body = headerRow(byId('problems-summary-table'), ['#', 'Pattern', 'Result', 'Time to the click'], [1, 2]);
    run.results.forEach((attempt, i) => {
      const summary = replayMissedPatternAttempt(attempt);
      const tr = body.insertRow();
      cellText(tr, String(i + 1));
      cellText(tr, summary.family, 'problems-text');
      cellText(tr, OUTCOME_TEXT[attempt.outcome], 'problems-text');
      cellText(tr, seconds(summary.decideMs), 'problems-number');
    });
  } else if (run.mode === 'skill-drill') {
    const body = headerRow(byId('problems-summary-table'),
      ['#', 'Rule check', 'First action', 'Total', 'Path ratio', 'Feedback'], [1, 5]);
    run.results.forEach((item, i) => {
      const { summary } = item;
      const tr = body.insertRow();
      cellText(tr, String(i + 1));
      cellText(tr, summary.passedRule ? 'Passed' : 'Missed rule', 'problems-text');
      cellText(tr, seconds(summary.firstMs), 'problems-number');
      cellText(tr, seconds(summary.doneMs), 'problems-number');
      cellText(tr, summary.pathRatio !== null ? summary.pathRatio.toFixed(2) + '\u00d7' : '\u2013', 'problems-number');
      cellText(tr, summary.feedbackNote, 'problems-text');
    });
  } else {
    const body = headerRow(byId('problems-summary-table'), ['#', 'Rule', 'Result', 'Thinking', 'Total'], [1, 2]);
    run.results.forEach((attempt, i) => {
      const summary = summarizeAttempt(bank, attempt);
      const tr = body.insertRow();
      cellText(tr, String(i + 1));
      cellText(tr, describeProblemClass(bank, bank.byId.get(attempt.problemId).classId).name, 'problems-rule-name problems-text');
      cellText(tr, OUTCOME_TEXT[attempt.outcome], 'problems-text');
      cellText(tr, seconds(summary.thinkMs), 'problems-number');
      cellText(tr, seconds(summary.doneMs), 'problems-number');
    });
  }
  byId('problems-summary-done').focus();
}

//-------CLUTTERED SUB-BOARD & MENTATION SKILL DRILLS-------

let skillDrillWriteSeq = 0;

function recordSkillDrillStat(id, passedRule, firstMs, playedAt) {
  // Apply the single attempt to the stored value in one readwrite transaction
  // so another open tab's skill drills are never overwritten, and update RAM
  // only once committed.
  const seq = ++skillDrillWriteSeq;
  const tx = openProblemTransaction(PREFERENCE_STORE, 'skill drill progress not saved', 'readwrite');
  const store = tx.objectStore(PREFERENCE_STORE);
  const req = store.get('skillDrills');
  let storedNext = null;
  req.onsuccess = () => {
    const base = req.result;
    const next = base && typeof base === 'object' ? { ...base } : {};
    const prev = next[id] && typeof next[id] === 'object'
      ? { ...next[id], firstTimes: Array.isArray(next[id].firstTimes) ? [...next[id].firstTimes] : [] }
      : { attempts: 0, solved: 0, firstTimes: [] };
    prev.attempts = (prev.attempts || 0) + 1;
    if (passedRule) {
      prev.solved = (prev.solved || 0) + 1;
      if (firstMs !== null) prev.firstTimes = [...prev.firstTimes.slice(-39), firstMs];
    }
    prev.medianMs = problemMedian(prev.firstTimes);
    prev.lastPlayedAt = playedAt;
    next[id] = prev;
    storedNext = next;
    store.put(next, 'skillDrills');
  };
  tx.oncomplete = () => {
    if (seq === skillDrillWriteSeq) {
      skillDrillStats = storedNext;
      if (!byId('problems-start').hidden) renderSkillDrillsHome();
    }
  };
  tx.onabort = () => showTransactionAbort('skill drill progress not saved', tx);
}

function finishSkillDrillAttempt(outcome, endT) {
  clearTimeout(live.timeoutTimer);
  live.phase = 'done';
  const attempt = {
    startedAt: Math.round(performance.timeOrigin + live.startT),
    drillId: live.problem.drillId,
    problemId: live.problem.id,
    startT: live.startT,
    endT,
    outcome,
    bailedWithSpace: live.bailedWithSpace,
    actions: live.actions,
    samples: { t: live.samples.t.map((t) => t - live.startT), x: live.samples.x, y: live.samples.y },
  };
  const summary = summarizeSkillDrillAttempt(bank, live.problem, attempt);
  if (outcome !== 'abandoned' && outcome !== 'interrupted') {
    recordSkillDrillStat(live.problem.drillId, summary.passedRule, summary.firstMs, Date.now());
  }
  run.results.push({ attempt, summary });
  reportPlayStatistics('skill-drill-' + live.problem.drillId, outcome, attempt.startT, endT);
  if (outcome === 'abandoned' && !live.bailedWithSpace) renderSummary();
  else renderSkillDrillResult(attempt, summary);
}

function renderSkillDrillResult(attempt, summary) {
  const problem = live.problem;
  paintBoard(true);
  for (const cell of problem.freshSafe) squareElements[cell].classList.add('problems-answer-safe');
  for (const cell of problem.freshMines || []) squareElements[cell].classList.add('problems-answer-mine');
  squareElements[problem.start].classList.add('problems-start-square');
  const line = skillDrillResultLine(summary.passedRule, summary.feedbackNote);
  run.resultLines.push(line);
  setInstruction(line);

  const vals = [
    valueBlock(seconds(summary.firstMs), 'first action'),
    valueBlock(seconds(summary.doneMs), 'total'),
  ];
  if (summary.followMedMs !== null) vals.push(valueBlock(Math.round(summary.followMedMs) + ' ms', 'follow-up'));
  if (summary.departMs !== null) vals.push(valueBlock(summary.departMs + ' ms', 'departure'));
  if (summary.pathRatio !== null) vals.push(valueBlock(summary.pathRatio.toFixed(2) + '\u00d7', 'path ratio'));
  if (summary.hoverMs !== null) vals.push(valueBlock(summary.hoverMs + ' ms', 'pre-press hover'));
  byId('problems-result-values').replaceChildren(...vals);

  const ladder = byId('problems-result-ladder');
  const note = document.createElement('p');
  note.textContent = run.spec.title + ' target: ' + run.spec.targetText + '. ' + summary.feedbackNote;
  ladder.replaceChildren(note);

  byId('problems-answer-key').hidden = false;
  byId('problems-stop').hidden = false;
  const last = run.index === run.problems.length - 1;
  byId('problems-next').textContent = last ? 'Finish the drill (Enter)' : 'Next round (Enter)';
  byId('problems-result').hidden = false;
  focusNext();
}

function renderSkillDrillsHome() {
  const list = byId('mentation-drills-list');
  if (!list) return;
  const requestedDrill = new URLSearchParams(location.search).get('drill');
  list.replaceChildren(...SKILL_DRILL_SPECS.map((spec) => {
    const card = document.createElement('div');
    card.className = 'problems-skill-card' + (requestedDrill === spec.id ? ' problems-skill-card-focus' : '');
    card.id = 'skill-drill-' + spec.id;
    const h3 = document.createElement('h3');
    h3.textContent = spec.title;
    const targetP = document.createElement('p');
    targetP.className = 'problems-skill-target';
    targetP.textContent = 'Target: ' + spec.targetText;
    const descP = document.createElement('p');
    descP.textContent = spec.description;

    const st = skillDrillStats[spec.id];
    const statP = document.createElement('p');
    statP.className = 'problems-skill-stat';
    if (!st || !st.attempts) {
      statP.textContent = 'Monitored status: not tried yet.';
    } else {
      const pct = Math.round(100 * (st.solved || 0) / st.attempts);
      const med = st.medianMs !== null && st.medianMs !== undefined ? ' \u00b7 median first action ' + Math.round(st.medianMs) + ' ms' : '';
      statP.textContent = 'Monitored status: ' + (st.solved || 0) + ' of ' + st.attempts + ' rounds passed (' + pct + '%)' + med + '.';
    }

    const actions = document.createElement('div');
    actions.className = 'problems-actions';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.skillDrill = spec.id;
    btn.textContent = 'Start 8-round drill';
    btn.addEventListener('click', () => beginSkillDrill(spec.id));
    actions.appendChild(btn);

    card.append(h3, targetP, descP, statP, actions);
    return card;
  }));
}

//-------LAST-FLAG DRILL-------

function finishDrillAttempt(outcome, endT) {
  clearTimeout(live.timeoutTimer);
  live.phase = 'done';
  const attempt = {
    startedAt: Math.round(performance.timeOrigin + live.startT),
    protocol: LAST_FLAG_PROTOCOL,
    bankId: bank.bankId,
    positionId: live.problem.id,
    setStartedAt: run.setStartedAt,
    cellPx,
    timeOriginMs: performance.timeOrigin,
    startT: live.startT,
    endT,
    outcome,
    actions: live.actions,
    samples: { t: live.samples.t.map((t) => t - live.startT), x: live.samples.x, y: live.samples.y },
  };
  if (!validDrillAttempt(attempt, bank.width, bank.height)) showFailure('drill attempt ' + attempt.startedAt + ' could not be recorded: its record is malformed');
  saveFinishedAttempt(DRILL_STORE, 'drill attempt not saved', attempt, drillAttempts, 'last-flag-drill',
    () => (outcome === 'abandoned' ? renderSummary() : renderDrillResult(attempt)));
}

function renderDrillResult(attempt) {
  const summary = summarizeDrillAttempt(bank, attempt);
  const position = live.problem;
  paintBoard(true);
  for (const cell of position.freshSafe) squareElements[cell].classList.add('problems-answer-safe');
  squareElements[position.mineCell].classList.add('problems-answer-mine');
  squareElements[position.number].classList.add('problems-start-square');
  setInstruction(OUTCOME_TEXT[attempt.outcome]);
  byId('problems-result-values').replaceChildren(
    valueBlock(seconds(summary.doneMs), 'time'),
    valueBlock(String(summary.clicks), summary.clicks === 1 ? 'click' : 'clicks'),
    valueBlock(summary.usedGesture ? 'yes' : 'no', '1.5 click'),
  );
  const ladder = byId('problems-result-ladder');
  const original = document.createElement('p');
  original.textContent = 'The original player (' + position.sourceBvs.toFixed(2) + ' 3BV/s in that game) flagged and chorded '
    + seconds(position.originalMs) + ' after their previous click.';
  ladder.replaceChildren(original);
  byId('problems-answer-key').hidden = false;
  byId('problems-stop').hidden = false;
  const last = run.index === run.problems.length - 1;
  byId('problems-next').textContent = last ? 'Finish the drill (Enter)' : 'Next position (Enter)';
  byId('problems-result').hidden = false;
  focusNext();
}

function renderDrillHome() {
  const done = drillAttempts.filter((a) => bank.lastFlagById.has(a.positionId)
    && a.outcome !== 'abandoned' && a.outcome !== 'interrupted');
  const stats = byId('drill-stats');
  if (done.length === 0) {
    stats.textContent = 'Not tried yet.';
    return;
  }
  const summaries = done.map((a) => summarizeDrillAttempt(bank, a));
  const solved = summaries.filter((s) => s.outcome === 'solved');
  if (solved.length === 0) {
    stats.textContent = done.length + ' positions tried, none solved yet.';
    return;
  }
  const gestureShare = solved.filter((s) => s.usedGesture).length / solved.length;
  stats.textContent = done.length + ' positions tried, ' + solved.length + ' solved; median time '
    + seconds(problemMedian(solved.map((s) => s.doneMs))) + '; 1.5 click in '
    + Math.round(100 * gestureShare) + '% of solved positions.';
}

//-------MISSED-PATTERN DRILL-------

// The first click that opens anything decides, judged on the board before it.
// An open or a chord keeps its left press time: time to find counts to the
// press, as the Training page's press-to-press times do.
function actOnMissedPattern(kind, cell, t, gesture) {
  // A click handled after the deadline, before the timer ran, comes too late,
  // whenever it was made.
  if (performance.now() >= live.startT + MISSED_PATTERN_TIMEOUT_MS) {
    finishCurrent('timeout', performance.now());
    return;
  }
  const verdict = judgeMissedPatternAction(live.board, live.problem, kind, cell);
  const effect = applyProblemAction(live.board, kind, cell);
  live.actions.push({ t: t - live.startT, kind, cell,
    ...(kind === 'reveal' || kind === 'chord' ? { pressT: live.leftDownT - live.startT } : {}),
    ...(gesture ? { gesture: true } : {}) });
  for (const opened of effect.opened) paintSquare(opened, true);
  if (effect.flagChanged) paintSquare(cell, true);
  if (verdict !== null) finishCurrent(verdict, t);
}

function finishMissedPatternAttempt(outcome, endT) {
  clearTimeout(live.timeoutTimer);
  live.phase = 'done';
  // The drill ends at its deadline: a timer that runs late, or Esc or a blur
  // handled after it, still records a timeout at the deadline. Esc still ends the set.
  const endsSet = outcome === 'abandoned';
  const deadline = live.startT + MISSED_PATTERN_TIMEOUT_MS;
  if (outcome === 'timeout' || endT >= deadline) {
    outcome = 'timeout';
    endT = deadline;
  }
  const attempt = {
    startedAt: Math.round(performance.timeOrigin + live.startT),
    protocol: MISSED_PATTERN_PROTOCOL,
    position: live.problem,
    setStartedAt: run.setStartedAt,
    cellPx,
    timeOriginMs: performance.timeOrigin,
    startT: live.startT,
    endT,
    outcome,
    actions: live.actions,
    samples: { t: live.samples.t.map((t) => t - live.startT), x: live.samples.x, y: live.samples.y },
  };
  if (!validDrillAttempt(attempt, bank.width, bank.height)) showFailure('missed-pattern attempt ' + attempt.startedAt + ' could not be recorded: its record is malformed');
  saveFinishedAttempt(DRILL_STORE, 'missed-pattern attempt not saved', attempt, drillAttempts, 'missed-pattern-drill',
    () => (endsSet ? renderSummary() : renderMissedPatternResult(attempt)));
}

function renderMissedPatternResult(attempt) {
  const summary = replayMissedPatternAttempt(attempt);
  const position = attempt.position;
  paintBoard(true);
  for (const cell of position.safe) squareElements[cell].classList.add('problems-answer-safe');
  for (const cell of position.patternMines) squareElements[cell].classList.add('problems-answer-mine');
  squareElements[position.missed.square].classList.add('problems-original-miss');
  setInstruction(OUTCOME_TEXT[attempt.outcome]);
  byId('problems-result-values').replaceChildren(
    valueBlock(position.family, 'pattern'),
    valueBlock(seconds(summary.decideMs), attempt.outcome === 'solved' ? 'to find it' : 'to the click'),
  );
  // lost: the move was the game's last, so what it opened held a mine.
  const missedMove = position.missed;
  const what = missedMove.kind === 'chord'
    ? ': it opened squares nothing proved safe' + (missedMove.lost ? ', one of them a mine.' : '.')
    : missedMove.result === 'openedMine' ? ': the numbers prove it is a mine.'
      : ': nothing proved it safe' + (missedMove.lost ? ', and it was a mine.' : '.');
  const original = document.createElement('p');
  const flaggedSafe = position.safe.filter((c) => position.flags.includes(c)).length;
  // timeMs runs from the press of the move that left this board, through any
  // flags placed meanwhile, to the press of the move outlined.
  original.textContent = 'In that game (' + new Date(position.endedAt).toLocaleDateString() + ') you '
    + (missedMove.kind === 'chord' ? 'chorded the number' : 'opened the square') + ' outlined in solid red'
    + (missedMove.timeMs === null ? '' : ', ' + seconds(missedMove.timeMs) + ' after the move that left the board as shown')
    + what + (flaggedSafe === 0 ? ' The ' + position.family + ' proved the squares outlined in green safe.'
      : ' The ' + position.family + ' proved the unflagged squares outlined in green safe; the numbers also prove the '
        + (flaggedSafe === 1 ? 'square under your flag' : flaggedSafe + ' squares under your flags') + ' safe.');
  byId('problems-result-ladder').replaceChildren(original);
  byId('problems-answer-key').hidden = false;
  byId('problems-stop').hidden = false;
  const last = run.index === run.problems.length - 1;
  byId('problems-next').textContent = last ? 'Finish the drill (Enter)' : 'Next position (Enter)';
  byId('problems-result').hidden = false;
  focusNext();
}

//-------POINTING TEST-------

const POINTING_BUCKETS = ['2-4', '4-8', '8+'];

function beginPointing() {
  hideHome();
  byId('problems-play').hidden = false;
  byId('problems-result').hidden = true;
  document.body.classList.add('problems-running');
  live = null;
  const route = pointingTargets(bank.width, bank.height);
  pointing = { route, index: 0, phase: 'ready', startT: null, shownT: null, targets: [], misses: [],
    samples: { t: [], x: [], y: [] }, saving: false, homeAfterSave: false };
  setPlayHeadReserve(
    ['Pointing test', 'Pointing test: target ' + route.length + ' of ' + route.length],
    [PLAY_INSTRUCTIONS.pointingReady, PLAY_INSTRUCTIONS.pointingRunning, PLAY_INSTRUCTIONS.pointingDone],
  );
  byId('problems-play-count').textContent = 'Pointing test';
  setInstruction(PLAY_INSTRUCTIONS.pointingReady);
  buildBoard(bank.width, bank.height);
  for (const square of squareElements) {
    square.className = 'cell hidden';
    square.innerHTML = '';
  }
  measureGrid();
  byId('problems-focus-box').hidden = true;
  placeRingOver(POINTING_START[1] * bank.width + POINTING_START[0], [0.5, 0.5]);
}

// Each target is drawn in the frame after the previous press; that frame's
// timestamp is when it was shown.
function showNextTarget() {
  pointing.phase = 'between';
  const target = pointing.route[pointing.index];
  byId('problems-play-count').textContent = 'Pointing test: target ' + (pointing.index + 1) + ' of ' + pointing.route.length;
  requestAnimationFrame((frameT) => {
    if (pointing === null || pointing.phase !== 'between') return;
    squareElements[target.cell].classList.add('pointing-target');
    pointing.shownT = frameT;
    pointing.phase = 'showing';
  });
}

function onPointingMove(event) {
  if (pointing.phase === 'ready' || pointing.phase === 'done') return;
  const position = gridPosition(event);
  pointing.samples.t.push(event.timeStamp);
  pointing.samples.x.push(position.x);
  pointing.samples.y.push(position.y);
}

// Presses on the target count; presses elsewhere while it shows are misses;
// presses in the frame gap between targets count for nothing.
function onPointingPress(event) {
  if (event.button !== 0) return;
  const position = gridPosition(event);
  const cell = squareAt(position);
  if (pointing.phase === 'ready') {
    if (cell !== POINTING_START[1] * bank.width + POINTING_START[0]) return;
    pointing.startT = event.timeStamp;
    pointing.samples = { t: [event.timeStamp], x: [position.x], y: [position.y] };
    byId('problems-start-ring').hidden = true;
    setInstruction(PLAY_INSTRUCTIONS.pointingRunning);
    showNextTarget();
    return;
  }
  if (pointing.phase !== 'showing') return;
  const target = pointing.route[pointing.index];
  if (cell !== target.cell) {
    pointing.misses.push({ t: event.timeStamp, x: position.x, y: position.y });
    return;
  }
  pointing.targets.push({ shownT: pointing.shownT, pressT: event.timeStamp, x: position.x, y: position.y, misses: pointing.misses });
  pointing.misses = [];
  squareElements[target.cell].classList.remove('pointing-target');
  pointing.index++;
  if (pointing.index === pointing.route.length) finishPointing('complete', event.timeStamp);
  else showNextTarget();
}

// The run's save, like a finished attempt's: Esc or Enter meanwhile goes
// home once it commits, so no screen opened in between is replaced by it.
function finishPointing(outcome, endT) {
  const finished = pointing;
  finished.phase = 'done';
  finished.saving = true;
  const record = {
    startedAt: Math.round(performance.timeOrigin + pointing.startT),
    protocol: POINTING_PROTOCOL,
    cellPx,
    timeOriginMs: performance.timeOrigin,
    startT: pointing.startT,
    endT,
    outcome,
    targets: pointing.targets,
    samples: pointing.samples,
  };
  if (!validPointingRun(record, bank.width, bank.height)) {
    showFailure('pointing run ' + record.startedAt + ' could not be recorded: its record is malformed');
  }
  const tx = openProblemTransaction(POINTING_STORE, 'pointing run not saved', 'readwrite');
  tx.objectStore(POINTING_STORE).add(record);
  tx.onabort = () => showTransactionAbort('pointing run not saved', tx);
  tx.oncomplete = () => {
    finished.saving = false;
    pointingRuns.push(record);
    reportPlayStatistics('pointing-test', outcome, record.startT, endT);
    if (outcome === 'complete' && !finished.homeAfterSave) renderPointingResult(record);
    else renderHome();
  };
  tx.commit();
}

// Ladders for travel by move length: the skill levels' in-game travel and
// this run's.
function pointingLadders(container, summary) {
  container.replaceChildren();
  for (const bucket of POINTING_BUCKETS) {
    const entries = [];
    const missing = [];
    for (const level of bank.levels) {
      const entry = bank.travelByLevel[level][bucket];
      if (entry.moves < PROBLEM_LEVEL_MIN_MOVES) {
        missing.push(levelLabel(level));
        continue;
      }
      entries.push({ ms: entry.medianMs, kind: 'level', label: levelLabel(level) + ' 3BV/s',
        title: 'Median in-game travel over ' + entry.moves + ' moves' });
    }
    const yours = summary.byDistance[bucket].medianTravelMs;
    if (yours !== null) entries.push({ ms: yours, kind: 'you', label: 'You', title: 'This pointing run' });
    renderLadder(container, {
      title: bucket.replace('-', '\u2013') + ' squares',
      help: 'Travel: from the cursor starting to move until it enters the square for the last time before the press. Levels: players\' in-game travel for moves of this length.',
      note: 'Travel by skill level (3BV/s)',
      entries,
      missing,
    });
  }
}

function pointingValues(container, summary) {
  container.replaceChildren(
    valueBlock(seconds(summary.medianMovementMs), 'per target'),
    valueBlock(summary.throughputBitsPerSec.toFixed(1) + ' bits/s', 'throughput'),
    valueBlock(String(summary.misses), summary.misses === 1 ? 'miss' : 'misses'),
  );
}

function renderPointingResult(record) {
  const summary = summarizePointing(record, bank.width, bank.height);
  byId('problems-play-count').textContent = 'Pointing test';
  setInstruction(PLAY_INSTRUCTIONS.pointingDone);
  pointingValues(byId('problems-result-values'), summary);
  pointingLadders(byId('problems-result-ladder'), summary);
  byId('problems-answer-key').hidden = true;
  byId('problems-stop').hidden = true;
  byId('problems-next').textContent = 'Done (Enter)';
  byId('problems-result').hidden = false;
  focusNext();
}

function renderPointingHome() {
  const complete = pointingRuns.filter((r) => r.outcome === 'complete').sort((a, b) => a.startedAt - b.startedAt);
  const latest = byId('pointing-latest');
  latest.replaceChildren();
  byId('pointing-count').textContent = complete.length === 0 ? 'Not taken yet.'
    : complete.length + (complete.length === 1 ? ' complete run. Latest:' : ' complete runs. Latest:');
  if (complete.length === 0) return;
  const summary = summarizePointing(complete[complete.length - 1], bank.width, bank.height);
  const values = document.createElement('div');
  values.className = 'pointing-values';
  pointingValues(values, summary);
  const ladders = document.createElement('div');
  ladders.className = 'pointing-ladders';
  pointingLadders(ladders, summary);
  latest.append(values, ladders, pointingSizeComparison(complete));
}

function pointingSizeComparison(complete) {
  const sizes = pointingBySize(complete, bank.width, bank.height);
  if (sizes.length === 1) {
    const hint = document.createElement('p');
    hint.textContent = 'All runs so far at ' + sizes[0].cellPx + ' px squares. To compare sizes, choose another square size above and take runs there too.';
    return hint;
  }
  const section = document.createElement('div');
  const heading = document.createElement('h3');
  heading.textContent = 'By square size';
  const scroll = document.createElement('div');
  scroll.className = 'problems-table-scroll';
  const table = document.createElement('table');
  table.className = 'problems-table';
  const body = headerRow(table, ['square size', 'runs', 'per target', '2\u20134 squares', '4\u20138 squares', '8+ squares', 'misses per run'], [0]);
  const ms = (value) => (value === null ? '\u2013' : Math.round(value) + ' ms');
  for (const size of sizes) {
    const row = body.insertRow();
    cellText(row, size.cellPx + ' px', 'problems-text');
    cellText(row, String(size.runs), 'problems-number');
    cellText(row, ms(size.medianMovementMs), 'problems-number');
    for (const name of ['2-4', '4-8', '8+']) cellText(row, ms(size.byDistance[name]), 'problems-number');
    cellText(row, size.missesPerRun.toFixed(1), 'problems-number');
  }
  scroll.append(table);
  section.append(heading, scroll);
  return section;
}

// A hidden tab or an unfocused window makes timing meaningless: a running
// attempt ends as interrupted, a preview starts over.
function onInterruption() {
  if (pointing !== null) {
    if (pointing.phase === 'showing' || pointing.phase === 'between') finishPointing('interrupted', performance.now());
    return;
  }
  if (live === null) return;
  if (live.phase === 'running') finishCurrent('interrupted', performance.now());
  else if (live.phase === 'preview') cancelPreview();
}

document.addEventListener('mousemove', onPointerMove);
document.documentElement.addEventListener('mouseleave', onPointerLeave);
document.addEventListener('mouseup', onMouseUp);
byId('board').addEventListener('mousedown', onBoardMouseDown);
byId('problems-board-area').addEventListener('contextmenu', (event) => event.preventDefault());
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') onInterruption();
});
window.addEventListener('blur', onInterruption);
document.addEventListener('keydown', (event) => {
  if (pointing !== null) {
    if (event.key === 'Escape') {
      event.preventDefault();
      if (pointing.phase === 'showing' || pointing.phase === 'between') finishPointing('abandoned', performance.now());
      else if (pointing.saving) pointing.homeAfterSave = true;
      else renderHome();
    } else if ((event.key === 'Enter' || event.key === ' ') && pointing.phase === 'done'
        && !(event.target instanceof HTMLButtonElement)) {
      event.preventDefault();
      if (pointing.saving) pointing.homeAfterSave = true;
      else renderHome();
    }
    return;
  }
  if (run === null) return;
  if (event.key === 'Control' && !event.repeat && boardPrefs.ctrlChord
      && live !== null && live.phase === 'running' && cursorClient !== null) {
    const cell = squareAt(gridPosition(cursorClient));
    if (cell !== null && live.board.revealed[cell]) {
      live.pendingRightFlag = false;
      live.pendingLeftChord = false;
      clearProblemPresses();
      const ready = canChordProblemCell(live.board, cell);
      act('chord', cell, event.timeStamp);
      if (!ready) pulseProblemShortChordFlex(cell);
      else refreshProblemHoverPreview(cell);
    }
    return;
  }
  if (event.key === ' ' && live !== null && live.phase === 'running'
      && live.mode === 'skill-drill' && live.problem.drillId === 'bail-shape') {
    event.preventDefault();
    live.bailedWithSpace = true;
    finishSkillDrillAttempt(live.problem.isTrapBail ? 'solved' : 'abandoned', performance.now());
    return;
  }
  if (event.key === 'Escape') {
    event.preventDefault();
    if (live === null) renderHome();
    else stopSet();
  } else if ((event.key === 'Enter' || event.key === ' ') && live !== null && live.phase === 'done'
      && !(event.target instanceof HTMLButtonElement)) {
    // A focused button already acts on these keys itself.
    event.preventDefault();
    nextProblem();
  }
});
byId('problems-start-set').addEventListener('click', beginSet);
byId('pointing-start').addEventListener('click', beginPointing);
byId('drill-start').addEventListener('click', beginDrill);
byId('missed-start').addEventListener('click', beginMissedDrill);
byId('problems-next').addEventListener('click', nextProblem);
byId('problems-stop').addEventListener('click', stopSet);
byId('problems-summary-done').addEventListener('click', renderHome);
byId('problems-export').addEventListener('click', exportAttempts);
byId('problems-import').addEventListener('change', (event) => importAttempts(event.target));

startProblemsPage();
