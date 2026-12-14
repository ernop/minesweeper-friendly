'use strict';

// Play modes: the other modes menu, mode predicates, and labels, then the
// modes that change how boards are dealt or shown: 3BV countdown (the code's
// "pregen", its id pregen-10-3bv-desc), Endgame drill, Board lab, and trials
// on the live board.

//-------PLAY MODES (the other modes menu, mode predicates, labels)-------

// The play mode catalog (PLAY_MODES) lives in settings-core.js with the
// other preference choices.

function boardLabActive() {
  return settings.playMode === 'board-lab';
}

function pregenActive() {
  return settings.playMode === 'pregen-10-3bv-desc';
}

function endgameDrillActive() {
  return settings.playMode === 'endgame-drill';
}

function mineMarkingActive() {
  return settings.playMode === 'mine-marking';
}

function coopActive() {
  return settings !== null && settings.playMode === 'coop';
}

function playModeLabel(id) {
  const modeId = id || settings.playMode;
  const spec = RECORD_PLAY_MODES.find((m) => m.id === modeId);
  if (spec === undefined) throw new Error('unknown play mode ' + modeId);
  return spec.label;
}

// The play-mode menu beside the four size tabs. Every PLAY_MODES entry uses
// its own label (`Normal` for `'standard'`).
function buildPlayModeSwitcher() {
  const entries = PLAY_MODES.map((mode) => {
    const option = document.createElement('option');
    option.value = mode.id;
    option.textContent = mode.label;
    if (mode.description !== undefined) option.title = mode.description;
    return option;
  });
  playModeSelect.replaceChildren(...entries);
  playModeSelect.disabled = false;
  playModeSelect.addEventListener('change', () => chooseGame(settings.difficulty, playModeSelect.value));
}

//-------3BV COUNTDOWN (ten pregenerated boards, highest 3BV first)-------

const PREGEN_BATCH_SIZE = 10;

function pregenBatchKey() {
  return boardKey() + BoardGenerators.keySuffix(gameGenerator);
}

function buildPregenBatch(key) {
  backupStatus.textContent = 'generating and ranking 10 boards by 3BV\u2026';
  const seeds = [];
  for (let i = 0; i < PREGEN_BATCH_SIZE; i++) seeds.push(GameRandom.createSeed());
  let boards;
  try {
    boards = Pregen.rankSeeds({
      seeds,
      width: config.width,
      height: config.height,
      mineCount: config.mines,
      safeIndex: config.width - 1,
      generator: gameGenerator,
      randomFromSeed: GameRandom.fromSeed,
      place: BoardGenerators.place,
    });
  } catch (err) {
    backupStatus.textContent = 'board generation failed: ' + err.message;
    throw err;
  }
  pregenBatch = { key, boards, next: 0, startedAt: Date.now(), results: [] };
  backupStatus.textContent = '';
}

function setupPregenBoard() {
  const key = pregenBatchKey();
  if (pregenBatch === null || pregenBatch.key !== key
      || pregenBatch.next >= pregenBatch.boards.length) {
    buildPregenBatch(key);
  }
  const candidate = pregenBatch.boards[pregenBatch.next];
  pregenBatch.next++;
  pregenCurrent = {
    rank: pregenBatch.next,
    total: pregenBatch.boards.length,
    bv3: candidate.bv3,
  };

  // Regenerate the chosen candidate from its own seed. This consumes exactly
  // the placement portion of the stream, leaving Guardian Angel redraws replayable.
  gameSeed = candidate.seed;
  gameRandom = GameRandom.fromSeed(gameSeed);
  const opening = config.width - 1;
  const mineAt = BoardGenerators.place(
    gameGenerator, config.width, config.height, config.mines, opening, gameRandom);
  if (Pregen.board3BV(config.width, config.height, mineAt) !== candidate.bv3) {
    throw new Error('pregenerated board changed while being dealt');
  }
  applyMineMap(mineAt);
  floodReveal(opening);
  gameState = 'playing';
  guardianAngelEnabledForGame = guardianAngelAppliesToMode() && settings.guardianAngel;
  startTimer();
  checkWin();
}

function renderPregenChrome() {
  const box = document.getElementById('pregen-progress');
  box.hidden = !pregenActive() || pregenCurrent === null;
  box.textContent = box.hidden
    ? ''
    : pregenCurrent.rank + ' / ' + pregenCurrent.total + ' \u00b7 3BV ' + pregenCurrent.bv3;
  syncModeOptionsVisibility();
}

function buildPregenProgressTable(rows) {
  const panel = document.createElement('section');
  panel.className = 'pregen-progress-panel';
  const heading = document.createElement('h4');
  heading.textContent = 'challenge progress';
  const table = document.createElement('table');
  const head = document.createElement('thead');
  const headRow = document.createElement('tr');
  for (const label of ['run', '3BV', 'time']) {
    const cell = document.createElement('th');
    cell.textContent = label;
    headRow.appendChild(cell);
  }
  head.appendChild(headRow);
  const body = document.createElement('tbody');
  for (const row of rows) {
    const tr = document.createElement('tr');
    if (row.outcome === 'loss') tr.classList.add('loss');
    if (row.latest) tr.classList.add('me');
    const run = document.createElement('td');
    run.textContent = String(row.run);
    const bv3 = document.createElement('td');
    bv3.textContent = String(row.bv3);
    const time = document.createElement('td');
    time.textContent = (row.timeMs / 1000).toFixed(3) + 's';
    if (row.outcome === 'loss') {
      const outcome = document.createElement('span');
      outcome.className = 'pregen-progress-outcome';
      outcome.textContent = ' loss';
      time.appendChild(outcome);
    }
    tr.append(run, bv3, time);
    body.appendChild(tr);
  }
  table.append(head, body);
  panel.append(heading, table);
  return panel;
}

function buildPregenChartPanel(label, wins, referenceMs) {
  const panel = document.createElement('section');
  panel.className = 'pregen-chart-panel';
  const heading = document.createElement('h4');
  heading.textContent = label;
  panel.appendChild(heading);
  if (wins.length < 2) {
    const waiting = document.createElement('p');
    waiting.className = 'pregen-chart-waiting';
    waiting.textContent = wins.length + ' / 2 wins needed';
    panel.appendChild(waiting);
    return panel;
  }

  const latest = wins.reduce((a, b) => a.endedAt > b.endedAt ? a : b);
  const byTimeThenEnd = [...wins]
    .sort((a, b) => a.timeMs - b.timeMs || a.endedAt - b.endedAt);
  const rank = byTimeThenEnd.indexOf(latest) + 1;
  const pairs = wins.map((record) => [record.bv3, secondsOf(record)]);
  panel.appendChild(buildScatter(
    wins,
    latest,
    (record) => record.bv3,
    secondsOf,
    '3BV',
    'time',
    rank + ' ' + label,
    (record) => ageInfo(referenceMs, record.endedAt),
    {
      trimY: true,
      trendLines: trendLinesFor([], pairs),
    },
  ));
  return panel;
}

function renderPregenCharts() {
  pregenCharts.textContent = '';
  const visible = pregenActive() && pregenBatch !== null && history !== null;
  pregenCharts.hidden = !visible;
  if (!visible) {
    syncResultClearance();
    return;
  }
  const records = history[modeKey()] || [];
  const scoped = Pregen.chartWins(
    records, pregenBatch.startedAt, startOfDay(Date.now()));
  const progress = Pregen.progressRows(pregenBatch.results);
  const referenceMs = Date.now();
  pregenCharts.append(
    buildPregenProgressTable(progress),
    buildPregenChartPanel('this challenge', scoped.challenge, referenceMs),
    buildPregenChartPanel('whole day', scoped.today, referenceMs),
  );
  syncResultClearance();
}

//-------ENDGAME DRILL MODE (dealing logic in endgame.js)-------

// The live drill's presentation facts: the remnant's remaining 3BV (the
// record's bv3 — the minimum clicks to finish what is actually left) and
// its covered-safe count for the chrome line.
let drillCurrent = null;

function setupEndgameDrill() {
  backupStatus.textContent = 'dealing an endgame position\u2026';
  let deal;
  try {
    deal = EndgameDrill.deal({
      width: config.width,
      height: config.height,
      mines: config.mines,
      generator: gameGenerator,
      place: BoardGenerators.place,
      createSeed: GameRandom.createSeed,
      randomFromSeed: GameRandom.fromSeed,
      classifyCells: Solver.classifyCells,
    });
  } catch (err) {
    backupStatus.textContent = 'endgame deal failed: ' + err.message;
    throw err;
  }
  // The deal's seed replays the board and the window search alike; the
  // fresh stream is never drawn from again (Guardian Angel is off in drills).
  gameSeed = deal.seed;
  gameRandom = GameRandom.fromSeed(deal.seed);
  applyMineMap(deal.mineAt);
  for (let i = 0; i < deal.revealed.length; i++) {
    if (!deal.revealed[i]) continue;
    cells[i].revealed = true;
    revealedCount++;
    updateCell(i);
  }
  drillCurrent = { remaining3BV: deal.remaining3BV, safeLeft: deal.safeLeft };
  backupStatus.textContent = '';
  // gameState stays 'ready' with mines placed: the timer starts on the
  // player's first input (reveal, flag, or chord).
}

function renderDrillChrome() {
  const box = document.getElementById('endgame-drill-info');
  box.hidden = !endgameDrillActive() || drillCurrent === null;
  box.textContent = box.hidden
    ? ''
    : drillCurrent.safeLeft + ' safe cells left \u00b7 remaining 3BV '
      + drillCurrent.remaining3BV;
  syncModeOptionsVisibility();
}

//-------BOARD LAB (the non-play mode for exploring board generation)-------

// The lab shows every board fully known: safe cells open with their
// numbers, every mine flagged, mine counter and timer at 0. No timer
// runs, no input reaches the cells, and nothing is recorded.
function buildLabBoard() {
  applyMineMap(BoardGenerators.place(
    gameGenerator, config.width, config.height, config.mines, null, gameRandom));
  for (let i = 0; i < cells.length; i++) {
    if (cells[i].mine) {
      cells[i].flagged = true;
    } else {
      cells[i].revealed = true;
      revealedCount++;
    }
    updateCell(i);
  }
  flagsCount = config.mines;
  setLcd(mineCounter, 0);
  gameState = 'lab';
}

// The parameter panel rows are rebuilt only when the open state, mode,
// generator, or infeasible dimensions change: a regeneration mid-drag must
// not replace the slider element under the pointer.
let labPanelStateKey = null;

function generatorParamSummaryText(spec, params) {
  return spec.params.map((p) => p.label + ' ' + params[p.key]).join(' \u00b7 ');
}

function buildGeneratorNotice(reason) {
  const spec = BoardGenerators.byId(settings.boardGenerator);
  const notice = document.createElement('div');
  notice.id = 'generator-notice';
  notice.setAttribute('role', 'alert');

  const msg = document.createElement('span');
  msg.textContent = spec.label + ' cannot run on ' + config.width + '\u00d7' + config.height
    + ' with ' + config.mines + ' mines: ' + reason;

  const actions = document.createElement('span');
  actions.className = 'generator-notice-actions';

  const useDefault = document.createElement('button');
  useDefault.type = 'button';
  useDefault.className = 'ui-button';
  useDefault.textContent = 'use Default';
  useDefault.addEventListener('click', () => setBoardGenerator(BoardGenerators.DEFAULT_ID));

  const switchBeginner = document.createElement('button');
  switchBeginner.type = 'button';
  switchBeginner.className = 'ui-button';
  switchBeginner.textContent = 'switch to Beginner';
  switchBeginner.addEventListener('click', () => chooseGame('beginner', settings.playMode));

  actions.append(useDefault, switchBeginner);
  notice.append(msg, actions);
  return notice;
}

function labSliderRow(labelText, title, min, max, step, value, onInput) {
  const row = document.createElement('label');
  row.className = 'lab-row';
  const name = document.createElement('span');
  name.className = 'lab-name';
  name.textContent = labelText;
  if (title !== '') name.title = title;
  const slider = document.createElement('input');
  slider.type = 'range';
  slider.min = String(min);
  slider.max = String(max);
  slider.step = String(step);
  slider.value = String(value);
  const readout = document.createElement('span');
  readout.className = 'lab-value';
  readout.textContent = String(value);
  slider.addEventListener('input', () => {
    readout.textContent = slider.value;
    onInput(Number(slider.value));
  });
  row.append(name, slider, readout);
  return row;
}

function buildLabPanel(mode, infeasible) {
  boardLabPanel.textContent = '';

  if (infeasible !== null) {
    boardLabPanel.appendChild(buildGeneratorNotice(infeasible));
  }

  const spec = BoardGenerators.byId(settings.boardGenerator);
  const params = BoardGenerators.paramsFrom(spec.id, settings.boardGeneratorParams[spec.id]);
  const showSliders = mode === 'lab' || Boolean(settings.panels.generatorParams);

  if (mode === 'lab') {
    const note = document.createElement('p');
    note.id = 'board-lab-note';
    note.textContent = 'Every board is shown already solved. Nothing here is timed or recorded.';
    boardLabPanel.appendChild(note);
  }

  if (showSliders) {
    for (const p of spec.params) {
      boardLabPanel.appendChild(labSliderRow(p.label, p.describe, p.min, p.max, p.step, params[p.key], (v) => {
        if (!(spec.id in settings.boardGeneratorParams)) {
          settings.boardGeneratorParams[spec.id] = {};
        }
        settings.boardGeneratorParams[spec.id][p.key] = v;
        saveSettings();
        if (!generatorParamSummary.hidden) {
          const full = BoardGenerators.paramsFrom(spec.id, settings.boardGeneratorParams[spec.id]);
          generatorParamSummary.textContent = generatorParamSummaryText(spec, full);
        }
        if (coopActive() && coopViewingBoard()) {
          if (coopIsActivePlayer()) coopSendConfigureFromUI();
        } else {
          newGame();
        }
      }));
    }
  }

  if (mode === 'lab') {
    const actions = document.createElement('div');
    actions.id = 'board-lab-actions';

    const remake = document.createElement('button');
    remake.type = 'button';
    remake.id = 'board-lab-new';
    remake.className = 'ui-button';
    remake.textContent = 'make new board';
    remake.disabled = infeasible !== null;
    remake.addEventListener('click', () => newGame());

    const play = document.createElement('button');
    play.type = 'button';
    play.id = 'board-lab-play';
    play.className = 'ui-button';
    play.textContent = 'play boards like this';
    play.title = 'Start a playable ' + playModeLabel(lastPlayableMode)
      + ' board with this size and generator';
    play.addEventListener('click', () => chooseGame(settings.difficulty, lastPlayableMode));

    actions.append(remake, play);
    boardLabPanel.appendChild(actions);
  }
}

function syncLabChrome() {
  const lab = boardLabActive();
  const applies = generatorAppliesToMode(settings.playMode);
  const spec = BoardGenerators.byId(settings.boardGenerator);
  const hasParams = spec.params.length > 0;
  const nonDefault = applies && settings.boardGenerator !== BoardGenerators.DEFAULT_ID;
  const playTuneOpen = !lab && nonDefault && hasParams && Boolean(settings.panels.generatorParams);
  const infeasible = applies && boardGeneratorBlocked
    ? BoardGenerators.infeasibleReason(gameGenerator, config.width, config.height, config.mines)
    : null;

  scoresNav.hidden = lab || coopActive();

  generatorPlayControls.hidden = lab || !nonDefault;
  if (!generatorPlayControls.hidden) {
    generatorTuneBtn.hidden = !hasParams;
    generatorTuneBtn.setAttribute('aria-expanded', String(playTuneOpen));
    generatorParamSummary.hidden = !hasParams || playTuneOpen;
    if (!generatorParamSummary.hidden) {
      const params = BoardGenerators.paramsFrom(spec.id, settings.boardGeneratorParams[spec.id]);
      generatorParamSummary.textContent = generatorParamSummaryText(spec, params);
    }
  } else {
    generatorTuneBtn.setAttribute('aria-expanded', 'false');
  }

  const showPanel = lab || playTuneOpen || infeasible !== null;
  boardLabPanel.hidden = !showPanel;
  if (!showPanel) {
    boardLabPanel.textContent = '';
    labPanelStateKey = null;
  } else {
    const mode = lab ? 'lab' : 'play';
    const stateKey = mode + ':' + (playTuneOpen ? 'open' : 'closed') + ':' + spec.id
      + (lab ? ':' + lastPlayableMode : '')
      + (infeasible === null ? '' : ':blocked:' + config.width + 'x' + config.height + '/' + config.mines);
    if (labPanelStateKey !== stateKey) {
      buildLabPanel(mode, infeasible);
      labPanelStateKey = stateKey;
    }
  }
  syncModeOptionsVisibility();
}

//-------TRIALS ON THE LIVE BOARD (setup, phases, chrome)-------

function setupTrialBoard() {
  if (!trialIsActive()) {
    trialPresentation = null;
    return;
  }
  if (trialSession.nextIndex >= Trial.gameCount(trialSession)) {
    endTrial('completed');
    trialPresentation = null;
    return;
  }
  trialPresentation = Trial.presentation(trialSession, gameRandom);
  applyMineMap(trialPresentation.mines);
  // Kept with the board, so a setting changed during play cannot change
  // what its record says it was given.
  trialPresentation.givenOpening = settings.trialGiveOpening;
  if (trialPresentation.givenOpening) {
    floodReveal(trialPresentation.firstClick);
    trialPresentation.openedAtStart = cells.flatMap((cell, index) => cell.revealed ? [index] : []);
    gameState = 'playing';
    startTimer();
    guardianAngelEnabledForGame = settings.guardianAngel;
    checkWin();
  }
}

const TRIAL_START_ARM_MS = 800;
let trialStartArmTimer = null;

function clearTrialStartArm() {
  if (trialStartArmTimer !== null) {
    clearTimeout(trialStartArmTimer);
    trialStartArmTimer = null;
  }
}

function startTrial() {
  if (!Trial.isPlayMode(settings.playMode) || trialIsActive()) return;
  lastTrialReview = null;
  if (gameRandom === null) {
    gameSeed = GameRandom.createSeed();
    gameRandom = GameRandom.fromSeed(gameSeed);
  }
  const before = trialProgressOf(trialSession);
  trialSession = Trial.createSession(
    boardKey(), config.width, config.height, config.mines, gameRandom, settings.playMode);
  saveTrialStep(before);
  newGame();
}

// Which stored session this is and how far it has gone; every trial step
// moves at least one of these.
function trialProgressOf(session) {
  return session === null || session === undefined ? 'none'
    : session.startedAt + ':' + session.nextIndex + ':' + session.endedHow;
}

// Saves one trial step: the stored session moves from before (this tab's
// progress before the step) to this tab's session. All tabs share one
// stored session, and another tab (or this page restored from the
// back-forward cache) may have played on, ended it, or started a new one
// since this tab read it. Then nothing is written and this tab takes the
// stored session, so progress never moves backward and no session is
// replaced unseen. The step's new results are appended to the stored
// ones, which keeps review details saved on earlier results.
function saveTrialStep(before) {
  const session = trialSession;
  let behind = false;
  updateUserdata('trial', (stored) => {
    if (trialProgressOf(stored) !== before) {
      behind = true;
      return stored;
    }
    if (stored === undefined || stored.startedAt !== session.startedAt) return session;
    return { ...stored, results: [...stored.results, ...session.results.slice(stored.results.length)],
      nextIndex: session.nextIndex, endedAt: session.endedAt, endedHow: session.endedHow };
  }, (stored) => {
    if (behind) takeStoredTrial(stored === undefined ? null : stored);
  });
}

// Adds a finished trial game's move evaluations to its stored result, if
// the stored session still holds that game.
function saveTrialReviewDetails(endedAt, actionEvaluations) {
  updateUserdata('trial', (stored) => {
    const at = stored === undefined ? -1 : stored.results.findIndex((result) => result.endedAt === endedAt);
    if (at === -1) return stored;
    const results = stored.results.slice();
    results[at] = { ...results[at], actionEvaluations };
    return { ...stored, results };
  }, () => {});
}

// Set when this tab took the stored session because another tab had moved
// it on; the trial chrome says so until the player dismisses it.
let trialTakenFromStorage = false;

function takeStoredTrial(stored) {
  trialSession = stored;
  trialPresentation = null;
  lastTrialReview = stored !== null && stored.endedHow !== null ? stored : null;
  trialTakenFromStorage = true;
  // An untouched board belongs to the session this tab no longer follows.
  if (gameState === 'ready') newGame();
  renderTrialChrome();
}

function trialKindCopy(id) {
  const kind = Trial.kindOf(id);
  const games = kind.identities * kind.repeats;
  return playModeLabel(id) + '\n\n'
    + kind.identities + ' board' + (kind.identities === 1 ? '' : 's')
    + ', each in ' + kind.repeats + ' orientations (' + games + ' games).\n'
    + 'Same logical maps, different flips and rotations.\n'
    + 'You choose the first click. These games do not count toward Standard.';
}

function playModeOfTrial(session) {
  return session.playMode === undefined ? 'trial' : session.playMode;
}

function trialSessionPlayMode() {
  return playModeOfTrial(trialSession);
}

function trialIsActive() {
  return trialSession !== null && trialSession.endedHow === null
    && trialSessionPlayMode() === settings.playMode;
}

function trialReviewMatches() {
  return lastTrialReview !== null
    && lastTrialReview.endedHow
    && playModeOfTrial(lastTrialReview) === settings.playMode
    && lastTrialReview.width === config.width
    && lastTrialReview.height === config.height
    && lastTrialReview.mines === config.mines;
}

function trialPhase() {
  if (!Trial.isPlayMode(settings.playMode)) return 'none';
  if (trialIsActive()) return 'playing';
  if (trialReviewMatches()) return 'review';
  return 'lobby';
}

function trialBlocksPlay() {
  return Trial.isPlayMode(settings.playMode) && trialPhase() !== 'playing';
}

function endTrial(how) {
  if (!trialIsActive()) return;
  const before = trialProgressOf(trialSession);
  Trial.finishSession(trialSession, how);
  saveTrialStep(before);
  lastTrialReview = trialSession;
  clearInterval(timerInterval);
  timerInterval = null;
  playSpanEnd('trial-ended');
}

function abandonTrial() {
  if (!trialIsActive()) return;
  const before = trialProgressOf(trialSession);
  Trial.finishSession(trialSession, 'quit');
  saveTrialStep(before);
  lastTrialReview = null;
}

function syncTrialBoardVisibility(phase) {
  const hide = phase === 'lobby' || phase === 'review';
  document.getElementById('game-frame').hidden = hide;
  gameArea.classList.toggle('trial-no-board', hide);
  document.body.classList.toggle('trial-offboard', hide);
  resultsBox.hidden = hide;
}

function renderTrialTakenNotice(phase) {
  const notice = document.getElementById('trial-notice');
  notice.textContent = '';
  notice.hidden = !trialTakenFromStorage || phase === 'none';
  if (notice.hidden) return;
  const text = document.createElement('span');
  text.textContent = 'This trial moved on in another tab, so this tab now shows where it stands.';
  const ok = document.createElement('button');
  ok.type = 'button';
  ok.className = 'ui-button';
  ok.textContent = 'OK';
  ok.addEventListener('click', () => {
    trialTakenFromStorage = false;
    renderTrialChrome();
  });
  notice.append(text, ok);
}

function renderTrialChrome() {
  const stage = document.getElementById('trial-stage');
  const copy = document.getElementById('trial-copy');
  const verdict = document.getElementById('trial-verdict');
  const btn = document.getElementById('trial-start-btn');
  const box = document.getElementById('trial-progress');
  const phase = trialPhase();
  syncTrialBoardVisibility(phase);
  renderTrialTakenNotice(phase);
  if (phase === 'none') {
    clearTrialStartArm();
    stage.hidden = true;
    verdict.hidden = true;
    box.hidden = true;
    box.textContent = '';
    syncModeOptionsVisibility();
    return;
  }
  if (phase === 'playing') {
    clearTrialStartArm();
    stage.hidden = true;
    verdict.hidden = true;
    box.hidden = false;
    box.textContent = '';
    const label = document.createElement('span');
    label.textContent = trialSession.results.length + ' / ' + Trial.gameCount(trialSession);
    const quit = document.createElement('button');
    quit.type = 'button';
    quit.className = 'ui-button';
    quit.textContent = 'end trial';
    quit.addEventListener('click', () => {
      endTrial('quit');
      renderTrialChrome();
    });
    box.append(label, quit);
    syncModeOptionsVisibility();
    return;
  }
  box.hidden = true;
  box.textContent = '';
  syncModeOptionsVisibility();
  stage.hidden = false;
  if (phase === 'lobby') {
    clearTrialStartArm();
    copy.hidden = false;
    copy.textContent = trialKindCopy(settings.playMode);
    verdict.hidden = true;
    verdict.textContent = '';
    btn.hidden = false;
    btn.disabled = false;
    btn.textContent = 'start trial';
    resultSummary.textContent = '';
    clearResultStats();
    resultAnalysis.textContent = '';
    resultRanks.textContent = '';
    return;
  }
  btn.textContent = 'start another trial';
  btn.hidden = false;
  btn.disabled = true;
  clearTrialStartArm();
  trialStartArmTimer = setTimeout(() => {
    trialStartArmTimer = null;
    if (trialPhase() !== 'review') return;
    btn.disabled = false;
  }, TRIAL_START_ARM_MS);
  if (lastTrialReview) renderTrialReview(lastTrialReview);
}
