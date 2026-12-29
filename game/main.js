'use strict';

// Startup: the storage.js hooks (storageFailure, userdataReady), the static
// chrome built at load, and init. Must load last: storage.js starts the page
// as soon as userdataReady exists, so every other game/ script must already
// be loaded.

//-------PERSISTENT STORAGE (shared machinery lives in storage.js)-------

// The database open, upgrade path, readAllUserdata, and updateUserdata
// moved to storage.js on 2026-08-23, shared with the settings page. This
// page supplies the two hooks storage.js calls: storageFailure and
// userdataReady. Traces are far too large for RAM and are written
// straight to their store (see game/input-trace.js).

function gameReloadButton() {
  const reload = document.createElement('button');
  reload.type = 'button';
  reload.textContent = 'Reload the page';
  reload.addEventListener('click', () => location.reload());
  return reload;
}

// A failure to open the database or to persist data is a bug to fix, not a
// mode to tolerate: announce where the player can see it, and throw.
function storageFailure(what) {
  backupStatus.replaceChildren(what + ' ', gameReloadButton());
  showStartupFailure('Could not load your saved game. ' + what);
  throw new Error(what);
}

// Any other error stops startup as a startup bug, not a storage failure,
// rethrown unchanged so the error bar (page-errors.js) names where it was
// thrown. A storage failure inside init has already said what failed.
function startupFailure(error) {
  showStartupFailure('The game failed to start: ' + error.message);
  throw error;
}

const startupPreparing = [...document.getElementById('startup-status').childNodes].map((node) => node.cloneNode(true));

// While the page boots, the startup line replaces the board's loading text;
// the first failure shown there stays.
function showStartupFailure(text) {
  const startupStatus = document.getElementById('startup-status');
  if (!document.documentElement.classList.contains('game-booting')
      || startupStatus.classList.contains('startup-error')) return;
  startupStatus.replaceChildren(text + ' ', gameReloadButton());
  startupStatus.classList.add('startup-error');
  document.body.removeAttribute('aria-busy');
}

// The in-page settings drawer became a full page on 2026-08-23: the
// "settings" link at the right end of the top bar opens settings.html
// (see index.html), which shares this page's schema (settings-core.js)
// and database (storage.js). Changes save straight to the shared
// database; this page reads them fresh on every load, and the return
// trip from settings.html is a load.

// A blocked upgrade that the other tab let through: the notice it showed no
// longer holds, and the startup line must be free for a later failure.
function clearStorageOpenFailure() {
  backupStatus.replaceChildren();
  const startupStatus = document.getElementById('startup-status');
  startupStatus.classList.remove('startup-error');
  startupStatus.replaceChildren(...startupPreparing);
  document.body.setAttribute('aria-busy', 'true');
}

function historyLoadFailure(error) {
  if (document.documentElement.classList.contains('game-booting')) {
    startupFailure(error);
  }
  if (databaseClosedReason === null) {
    backupStatus.replaceChildren('Could not load your saved history: ' + error.message + ' ', gameReloadButton());
    backupStatus.setAttribute('role', 'alert');
  }
  throw error;
}

// Loads the full saved history and older play spans off the critical boot
// path: called once init() clears game-booting (or earlier only when a
// fallback needs full history), so small databases settle almost immediately
// while large ones (16k+ games) never hold up first paint.
async function loadHistoryInBackground() {
  try {
    const [storedHistory, allSpans] = await Promise.all([
      new Promise((resolve) => readGameRecords(resolve)),
      new Promise((resolve) => readPlayLimitState(null, (stored, spans) => resolve(spans))),
    ]);
    await completePendingGames(storedHistory);
    const settledHistory = Object.fromEntries(Object.entries(storedHistory).map(([k, list]) =>
      [k, list.filter((r) => !inFlightGameEnds.has(r.endedAt) && r.evaluationPending !== true)]));
    const loaded = await normalizeHistoryAsync(settledHistory);
    history = loaded.history;
    for (const span of allSpans) {
      if (playSpanFurtherOn(playSpans.get(span.id), span)) playSpans.set(span.id, span);
    }
    const normalized = (stored) => normalizeGameRecord(stored).record;
    if (loaded.moves.length > 0) moveGameRecords(loaded.moves.map((move) => [...move, normalized]));
    if (loaded.rewrites.length > 0) {
      updateGameRecords(loaded.rewrites.map(([key, endedAt]) => [key, endedAt, normalized]));
    }
    if (pregenActive() && pregenBatch !== null) renderPregenCharts();
    if (lastTrialReview !== null && trialPhase() === 'review'
        && resultRanks.querySelector('.trial-session-summary') !== null) {
      renderTrialReview(lastTrialReview);
    }
    // After history is settled, so archive sync never contends with startup reads.
    loadArchive(renderArchiveChip);
  } catch (error) {
    historyLoadFailure(error);
  }
}

// Starts the background history load once and returns its promise. Called
// after init() clears game-booting (or earlier only when a fallback needs
// the full history), so point lookups during startup never queue behind a
// multi-second full-store scan in Firefox's per-database SQLite thread.
function ensureHistoryReady() {
  if (historyReady === null) historyReady = loadHistoryInBackground();
  return historyReady;
}

function userdataReady() {
  if (storageOpenFailureShown) clearStorageOpenFailure();
  listenPlayLimits();
  // Read only what the first playable board needs: userdata, then today's play
  // spans last so nothing but microtasks sits between the limits read and init
  // dealing the first board (3BV countdown never starts on limits another tab
  // stored before this read, announced or not). The full game history and older
  // spans load in the background once startup's own reads finish.
  new Promise((resolve) => readAllUserdata(resolve)).then((got) => {
    // An absent kind is a player who never stored it, not an error.
    loadSettings(got);
    trialSession = got.trial === undefined ? null : got.trial;
    loadReplayFeedback(got.mentationFeedback);
    return new Promise((resolve) => readPlayLimitState(playDayStart(Date.now()),
      (stored, spans) => resolve({ stored, spans })));
  }).then(({ stored, spans }) => loadPlayLimits(stored, spans))
    .then(() => init())
    .catch(startupFailure);
}

// A game whose page closed before the reports worker had judged it is still
// pending (reportResult saves it so): it is judged now, from its stored
// trace, by the same job as at its end, before the history loads (a trial
// review reads the evaluations from the record).
async function completePendingGames(storedHistory) {
  for (const [key, records] of Object.entries(storedHistory)) {
    for (const record of records) {
      if (record.evaluationPending !== true) continue;
      if (typeof inFlightGameEnds !== 'undefined' && inFlightGameEnds.has(record.endedAt)) continue;
      const stored = await readStoredTrace(record.endedAt);
      if (stored === undefined) {
        throw new Error('the ' + key + ' game that ended ' + new Date(record.endedAt).toISOString()
          + ' is waiting to be judged, but its saved trace is missing');
      }
      const { width, height } = boardOfKey(key);
      const result = await analysisTask('reports', 'finished-game', {
        width, height, mines: stored.finalBoard.cells.map((cell) => cell.mine),
        revealedAtEnd: stored.finalBoard.cells.map((cell) => cell.revealed),
        drill: record.playMode === 'endgame-drill',
        needZini: true, needBoardMetrics: true, needCadence: true, needMoveHabits: true, needFastclickGap: true,
        needFlagChordGap: true,
        gameId: record.endedAt, timeMs: record.timeMs, outcome: record.outcome,
        guardianAngelEnabled: record.guardianAngelEnabled, guessLedger: guessLedgerAppliesTo(record.playMode),
        trace: { t: stored.sampleT, x: stored.sampleX, y: stored.sampleY, merged: storedMergedObservations(stored),
          events: stringFormatTraceEvents(stored), wallMs: record.endedAt - stored.startedAt,
          initialPageState: stored.initialPageState },
      });
      const complete = completionOf(stored, result);
      // Startup goes on only once the completion is stored. An abort is
      // announced by storageFailure on the startup line and leaves startup
      // stopped there, as an aborted read before it does.
      await new Promise((resolve) => storeCompletedGame(key, record.endedAt, complete, stored, resolve));
      requestArchiveSync();
      complete(record);
    }
  }
}

//-------INIT-------

// Static chrome builds immediately; everything that reads userdata waits
// in init, which userdataReady calls once the RAM copies are filled.
buildLcd(mineCounter);
buildLcd(timerDisplay);
buildFormatPanel();

async function init() {
  config = boardFromPreferences();
  coopDetectUrlJoin();
  lastPlayableMode = (settings.playMode !== 'board-lab' && generatorAppliesToMode(settings.playMode))
    ? settings.playMode : 'standard';
  for (const field of ['width', 'height', 'mines']) {
    document.getElementById('custom-' + field).value = settings.customBoardDraft[field];
  }
  buildPlayModeSwitcher();
  buildBoardGeneratorSwitcher();
  coachBuildControls();
  syncGameChoice();
  BoardUI.applyLook(document.documentElement, settings);
  initCellSizeControl();
  initSessionScopeSelect();
  renderStates();
  initBoardPositionControls();
  initMotionStats();
  if (Trial.isPlayMode(settings.playMode) && trialSession
      && trialSessionPlayMode() === settings.playMode) {
    config = {
      width: trialSession.width,
      height: trialSession.height,
      mines: trialSession.mines,
    };
    if (trialSession.endedHow !== null) lastTrialReview = trialSession;
  }
  const savedResult = await savedResultToShow();
  newGame(savedResult === null);
  await restorePreferredResult(savedResult);
  // A restored finished board is not a ready one, so no closed notice.
  renderPlayLimits();
  await initGamePreferences();
  const startupStatus = document.getElementById('startup-status');
  startupStatus.textContent = 'Ready.';
  faceButton.disabled = false;
  boardElement.removeAttribute('aria-busy');
  boardElement.removeAttribute('aria-describedby');
  document.body.removeAttribute('aria-busy');
  document.documentElement.classList.remove('game-booting');
  ensureHistoryReady();
  setTimeout(coopStartOnPageReady, 0);
}
