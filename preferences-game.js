'use strict';

// The schema owns values; this module binds them to game controls. Restoring
// the UI never counts as an edit, and unavailable controls keep their choices.
let preferenceUIReady = false;
let restoringPreferenceView = false;
let preferenceScrollTimer = null;
let restoredAnalysisReady = Promise.resolve();
let waitingForRestoredLayout = false;

function rememberPreference(field, value) {
  if (!preferenceUIReady || restoringPreferenceView) return;
  if (JSON.stringify(settings[field]) !== JSON.stringify(value)) updateSettings({ [field]: value });
}

function rememberPanel(key, open) {
  rememberPreference('panels', { ...settings.panels, [key]: open });
}

function boardFromPreferences() {
  return { ...(settings.difficulty === 'custom' ? settings.customBoard : DIFFICULTIES[settings.difficulty]) };
}

function rememberCustomBoard() {
  updateSettings({ difficulty: 'custom', customBoard: { ...config },
    customBoardDraft: Object.fromEntries(Object.entries(config).map(([k, v]) => [k, String(v)])) });
}

function bindTrialSection(element, key, initiallyOpen) {
  element.open = Object.hasOwn(settings.trialSections, key) ? settings.trialSections[key] : initiallyOpen;
  element.addEventListener('toggle', () => {
    if (!element.isConnected) return;
    rememberPreference('trialSections', { ...settings.trialSections, [key]: element.open });
  });
}

function flushViewPosition() {
  clearTimeout(preferenceScrollTimer);
  preferenceScrollTimer = null;
  if (!preferenceUIReady || restoringPreferenceView || waitingForRestoredLayout || databaseClosedReason !== null) return;
  const active = document.activeElement;
  rememberPreference('viewPosition', {
    pageX: Math.max(0, window.scrollX), pageY: Math.max(0, window.scrollY),
    focusId: active && active.id ? active.id : null,
  });
}

function initGamePreferences() {
  restoringPreferenceView = true;
  const saved = structuredClone(settings.viewPosition);
  setBoardPositionEditing(settings.panels.boardPosition);
  setStatesMenuOpen(settings.panels.states);
  showBackupPanel(importPanel, importButton, settings.panels.importHistory);
  showBackupPanel(formatPanel, formatButton, settings.panels.dataFormat);
  importText.value = settings.drafts.historyImport;
  statesAddInput.value = settings.drafts.stateName;
  for (const [element, field] of [[statesAddInput, 'stateName'], [importText, 'historyImport']]) {
    element.addEventListener('input', () => rememberPreference('drafts', { ...settings.drafts, [field]: element.value }));
  }
  for (const field of ['width', 'height', 'mines']) {
    const element = document.getElementById('custom-' + field);
    element.addEventListener('input', () => rememberPreference('customBoardDraft', { ...settings.customBoardDraft, [field]: element.value }));
  }
  const queueScroll = () => {
    if (!preferenceUIReady || restoringPreferenceView) return;
    clearTimeout(preferenceScrollTimer);
    preferenceScrollTimer = setTimeout(flushViewPosition, 150);
  };
  window.addEventListener('scroll', queueScroll, { passive: true });
  document.addEventListener('focusin', queueScroll);
  window.addEventListener('pagehide', flushViewPosition);
  document.addEventListener('visibilitychange', () => { if (document.hidden) flushViewPosition(); });
  // Controls become available after their own layout. A saved report can
  // finish later; restore its scroll only if the player has not interacted.
  waitingForRestoredLayout = true;
  const inputEvents = ['pointerdown', 'keydown', 'wheel', 'touchstart'];
  const cancelSavedScroll = () => {
    waitingForRestoredLayout = false;
    for (const name of inputEvents) document.removeEventListener(name, cancelSavedScroll, true);
  };
  for (const name of inputEvents) document.addEventListener(name, cancelSavedScroll, { capture: true, passive: true });
  const restoreScroll = () => {
    const focused = saved.focusId === null ? null : document.getElementById(saved.focusId);
    if (focused && focused.checkVisibility()) focused.focus({ preventScroll: true });
    window.scrollTo(saved.pageX, saved.pageY);
  };
  restoredAnalysisReady.then(
    () => new Promise(requestAnimationFrame).then(() => {
      if (waitingForRestoredLayout) restoreScroll();
      cancelSavedScroll();
    }),
    // showSavedGame already reported its failure through analysisFailure.
    () => { cancelSavedScroll(); },
  );
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => {
    restoringPreferenceView = false;
    preferenceUIReady = true;
    resolve();
  })));

}

// The replay position is remembered as the action it shows; moving within
// the same action writes nothing.
function rememberReplayPosition() {
  if (!pathViewAvailable() || !renderedResult) return;
  const endedAt = renderedResult.record.endedAt;
  if (settings.replayPosition.endedAt === endedAt && settings.replayPosition.step === replayStep) return;
  rememberPreference('replayPosition', { endedAt, step: replayStep });
}

let urlReplayRequest = null;

function applyReplayBoardFromKey(key) {
  const m = key.match(/^(\d+)x(\d+)\/(\d+)@(.+)$/);
  if (!m) return;
  const w = Number(m[1]);
  const h = Number(m[2]);
  const mines = Number(m[3]);
  config = { width: w, height: h, mines };
  const diff = Object.entries(DIFFICULTIES).find(([, d]) => d.width === w && d.height === h && d.mines === mines);
  settings.difficulty = diff ? diff[0] : 'custom';
  if (!diff) settings.customBoard = { width: w, height: h, mines };
  syncGameChoice();
}

// The finished game a reload shows again, as { record, key, stored? } with the
// key of the history holding it: either an explicit ?replay=<endedAt> link from
// Training & Mentation, of any mode, or the saved view's replayPosition when
// this history holds it. Uses a single-record point lookup while full history
// loads in the background so restoring a finished board never blocks on 16k+
// records; falls back to historyReady if the record is pending or on a legacy key.
async function savedResultToShow() {
  urlReplayRequest = null;
  if (typeof URLSearchParams !== 'undefined') {
    const params = new URLSearchParams(location.search);
    const wantedReplay = params.has('replay') ? Number(params.get('replay')) : NaN;
    if (Number.isFinite(wantedReplay) && wantedReplay > 0) {
      const wantedStep = params.has('step') ? Number(params.get('step')) : 0;
      const step = Number.isInteger(wantedStep) && wantedStep >= 0 ? wantedStep : 0;
      if (history === null) {
        const stored = await readStoredTrace(wantedReplay);
        if (stored !== undefined && typeof stored.mode === 'string') {
          const rawRec = await new Promise((resolve) => readGameRecord(stored.mode, wantedReplay, resolve));
          if (rawRec !== undefined && rawRec.evaluationPending !== true) {
            const key = normalizeHistoryKey(stored.mode);
            applyReplayBoardFromKey(key);
            urlReplayRequest = { step };
            return { record: normalizeGameRecord(rawRec).record, key, stored };
          }
        }
        await ensureHistoryReady();
      }
      for (const [key, list] of Object.entries(history)) {
        if (!Array.isArray(list)) continue;
        const found = list.find((r) => r && r.endedAt === wantedReplay);
        if (found) {
          applyReplayBoardFromKey(key);
          urlReplayRequest = { step };
          return { record: found, key };
        }
      }
    }
  }
  const endedAt = settings.replayPosition.endedAt;
  if (settings.resultView === 'scores' || endedAt === null || trialIsActive() || boardLabActive() || coopActive()) return null;
  // Before the first board froze its generator, the chosen mode's history.
  const key = topScoreKeyOf(config, settings.playMode, activeGenerator());
  if (history === null) {
    const rawRec = await new Promise((resolve) => readGameRecord(key, endedAt, resolve));
    if (rawRec !== undefined && rawRec.evaluationPending !== true) {
      return { record: normalizeGameRecord(rawRec).record, key };
    }
    await ensureHistoryReady();
  }
  const record = (history[key] || []).find((r) => r.endedAt === endedAt);
  if (record === undefined) {
    backupStatus.textContent = 'Saved replay is not present in this game history.';
    return null;
  }
  return { record, key };
}

// `saved` is savedResultToShow's; init dealt no board when it is a game.
async function restorePreferredResult(saved) {
  if (urlReplayRequest === null && coopActive()) return;
  if (urlReplayRequest === null && settings.resultView === 'scores') {
    restoredAnalysisReady = Promise.resolve(showScoresForCurrentMode());
    return;
  }
  if (saved === null) return;
  const { record, key } = saved;
  const stored = saved.stored !== undefined ? saved.stored : await readStoredTrace(record.endedAt);
  if (!stored || !stored.finalBoard) {
    backupStatus.textContent = 'Saved game has no completed-board replay snapshot.';
    newGame();
    return;
  }
  const initialStep = urlReplayRequest !== null ? urlReplayRequest.step : settings.replayPosition.step;
  restoredAnalysisReady = showSavedGame(record, key, stored, initialStep,
    urlReplayRequest === null && settings.resultView === 'review' ? settings.reviewList : undefined);
}

// Shows a finished game of history `key` from its stored trace on the
// undealt board: the finished board at replay position `step` (clamped to
// its end), the motion stats, and its result. Measurements the restore
// computes are saved to that history, which need not be the chosen mode's
// (a ?replay= link opens a game of any mode). `reviewList`, for an old
// game, is the full list it came from (game/score-list.js). Returns the
// restored analysis and result.
function showSavedGame(record, key, stored, step, reviewList) {
  let modeRecords = history !== null ? history[key] : null;
  clearInterval(timerInterval);
  timerInterval = null;
  cells = structuredClone(stored.finalBoard.cells);
  gameState = record.outcome === 'win' ? 'won' : 'lost';
  finalTimeMs = record.timeMs;
  gameSeed = record.seed;
  gameGenerator = record.generator || BoardGenerators.uniformGenerator();
  boardGeneratorBlocked = false;
  flagsCount = cells.filter((c) => c.flagged).length;
  revealedCount = cells.filter((c) => c.revealed).length;
  const merged = storedMergedObservations(stored);
  trace = { startedAt: stored.startedAt, t0: performance.now() - (stored.endedAt - stored.startedAt),
    t: Array.from(stored.sampleT), x: Array.from(stored.sampleX), y: Array.from(stored.sampleY),
    mergedSample: Array.from(merged.sample), mergedX: Array.from(merged.x), mergedY: Array.from(merged.y),
    inputControls: stored.inputControls,
    events: stringFormatTraceEvents(stored) };
  for (let i = 0; i < cells.length; i++) {
    updateCell(i);
    if (gameState === 'lost' && cells[i].mine && !cells[i].flagged) {
      BoardUI.paintCell(cellElements[i], { kind: 'mine' }, settings);
    } else if (gameState === 'lost' && !cells[i].mine && cells[i].flagged) {
      BoardUI.paintCell(cellElements[i], { kind: 'wrong-flag' }, settings);
    }
  }
  for (const i of stored.finalBoard.hitIndices) {
    BoardUI.paintCell(cellElements[i], { kind: 'mine-hit' }, settings);
  }
  setFace(gameState === 'won' ? 'cool' : 'dead');
  setLcd(timerDisplay, Math.min(TIMER_CAP_SECONDS, Math.floor(record.timeMs / 1000)));
  setLcd(mineCounter, config.mines - flagsCount);
  showGuardianAngelSurvivals(record.guardianAngel || 0);
  beginTraceMetricsSeries();
  const restoredTrace = trace;
  const revision = resultViewRevision;
  renderImmediateGameEnd(record.outcome);
  const options = reviewList === undefined ? {} : { reviewList };
  // Its way back is there before the result's data arrives.
  if (reviewList !== undefined) setOldGameSummary(record, reviewList);
  renderedResult = { record, modeRecords, options };
  const needBoardMetrics = record.playMode !== 'endgame-drill' && !hasBoardMeasurements(record);
  const needZini = record.playMode !== 'endgame-drill' && record.zini === undefined;
  const boardState = { status: 'running' };
  if (needBoardMetrics || needZini) boardMetricJobs.set(record, boardState);
  duringGameSourceId = record.endedAt;
  // Cadence spread costs nothing beyond the motion stats restoring computes,
  // so it is measured again every time: a value stored rounded (before
  // 2026-10-26) gives way to the exact one.
  const analysisReady = analysisTask('reports', 'restore-trace', { ...stored, merged, events: trace.events,
    guardianAngelEnabled: record.guardianAngelEnabled,
    measurementPlan: { width: config.width, height: config.height, mines: cells.map((cell) => cell.mine),
      drill: record.playMode === 'endgame-drill', needBoardMetrics, needZini,
      needCadence: true, needMoveHabits: record.movesMovedOn === undefined,
      needFastclickGap: record.fastclickGapVersion !== GameData.FASTCLICK_GAP_VERSION,
      needFlagChordGap: record.flagChordGapMs === undefined && record.flagsPlaced > 0 && !record.flagsBlocked,
      needGivenOpeningBv3: hadGivenOpening(record) && record.givenOpeningBv3 === undefined,
      timeMs: record.timeMs, outcome: record.outcome },
  }).then(async (restored) => {
    if (history === null) await ensureHistoryReady();
    modeRecords = history[key];
    const canonical = (modeRecords || []).find((r) => r.endedAt === record.endedAt) || record;
    if (canonical !== record) {
      if (boardMetricJobs.has(record)) {
        boardMetricJobs.set(canonical, boardState);
        boardMetricJobs.delete(record);
      }
      if (renderedResult !== null && renderedResult.record === record) {
        renderedResult = { record: canonical, modeRecords, options };
      }
      record = canonical;
    } else if (renderedResult !== null && renderedResult.record === record && renderedResult.modeRecords !== modeRecords) {
      renderedResult = { record, modeRecords, options };
    }
    let saved = true;
    let measured = false;
    if (Object.entries(restored.measurements).some(([field, value]) => record[field] !== value)) {
      // A value of the earlier definition gives way to this one's, which a
      // game without a planned pair leaves absent; preserve historical
      // research fields inside boardMetrics, matching board-metrics-ui.js.
      const measure = (target) => {
        if ('fastclickGapVersion' in restored.measurements) delete target.fastclickGapMs;
        return Object.assign(target, restored.measurements,
          'boardMetrics' in restored.measurements
            ? { boardMetrics: { ...target.boardMetrics, ...restored.measurements.boardMetrics } }
            : null);
      };
      if (history[key]?.includes(record)) {
        // Wait for the write to commit before mutating RAM, and report storage
        // failures through storageFailure alone (never analysisFailure, which
        // would overwrite #backup-status's reload button).
        saved = await new Promise((resolve) => {
          const failSave = (reason) => {
            boardState.status = 'error'; boardState.error = reason;
            boardMetricBackfills.delete(key);
            resolve(false);
          };
          // A save that fails to start throws after failSave ran.
          try {
            updateGameRecord(key, record.endedAt, measure,
              () => { measure(record); measured = true; resolve(true); },
              failSave);
          } catch (failure) {
            queueMicrotask(() => { throw failure; });
          }
        });
      } else {
        measure(record);
        measured = true;
      }
    }
    if (saved) boardState.status = 'done';
    // A backfill that finished a win while this one was measuring waited for
    // it (continueBoardMetricBackfill runs one job per mode at a time).
    continueBoardMetricBackfill(key);
    // Another view drawn meanwhile (the player opened another saved game of
    // this mode while the write committed) counts this game in its charts and
    // backfill progress: new measurements draw it again, and otherwise its
    // status box drops this game's finished or failed job.
    const refreshOtherView = () => {
      if (measured) refreshBoardMetricView(record);
      else refreshBoardMetricStatus();
    };
    if (trace !== restoredTrace) {
      refreshOtherView();
      return;
    }
    // The saved sample times end with the game's end, the whole trace's.
    finalMotion = { gameId: record.endedAt, metrics: restored.metrics, spatial: restored.spatial,
      sampleTimes: stored.metricSampleTimes.slice(0, -1), series: null };
    renderMotionStats();
    if (revision === resultViewRevision) await renderResult(record, modeRecords, options);
    // A view of this game drawn meanwhile (a game judged late redraws it,
    // refreshHistoryViewWith in game/results.js) lacked these measurements.
    else if (renderedResult !== null && renderedResult.record === record) {
      await renderResult(renderedResult.record, renderedResult.modeRecords, renderedResult.options);
    } else {
      refreshOtherView();
    }
  });
  analysisReady.catch((error) => {
    // A failure while drawing results after restore saved leaves measurements done.
    if (boardState.status === 'running') {
      boardState.status = 'error'; boardState.error = error.message;
      continueBoardMetricBackfill(key);
      refreshBoardMetricStatus();
    }
    if (trace === restoredTrace && resultViewRevision === revision) showResultLoadingFailure(error.message);
    analysisFailure(error);
  });
  showReplayStep(step);
  return analysisReady;
}
