'use strict';

// Coaching practice modes on the game page (pure engine in coach.js):
// mode bar controls (flag cap, bail cue delay, state check-in link), live
// zero-reflow board highlights and cues, Scan shield interception, slow-pattern
// bookmarking, and the post-game coach recap with replay step jumps.

//-------COACH STATE & DOM-------

let coachCounters = null;
let coachMoments = [];
let coachMomentsEndedAt = null;
let coachAnalysisState = null;
let coachPrevKnownFacts = null;
let coachLastActionAtMs = null;
let coachLastFlag = null;
let coachLastAnchors = [];
let coachPendingStateB = null;
let coachPenalizedHighNumbers = new Set();
let coachBailTimer = null;
let coachBlindSpotTimer = null;
let coachScheduleTimer = null;
let coachCueClearTimer = null;
let coachBoardMarks = [];
let coachSoundPlayedInGame = false;

const coachBar = document.getElementById('coach-bar');
const coachFlagBudgetWrap = document.getElementById('coach-flag-budget-wrap');
const coachFlagBudgetSelect = document.getElementById('coach-flag-budget-select');
const coachBailDelayWrap = document.getElementById('coach-bail-delay-wrap');
const coachBailDelaySelect = document.getElementById('coach-bail-delay-select');
const coachShieldPenaltyWrap = document.getElementById('coach-penalty-wrap');
const coachShieldPenaltySelect = document.getElementById('coach-penalty-select');
const coachBudgetStatus = document.getElementById('coach-budget-status');
const coachPenaltyStatus = document.getElementById('coach-penalty-status');
const coachCheckInBtn = document.getElementById('coach-checkin-btn');
const coachStateReadout = document.getElementById('coach-state-readout');
const coachSoundsLink = document.getElementById('coach-sounds-link');
const coachLiveCue = document.getElementById('coach-live-cue');

if (typeof CoachSounds !== 'undefined') {
  CoachSounds.setLivePlayedListener(() => {
    if (gameState === 'playing' || gameState === 'ready') coachSoundPlayedInGame = true;
  });
}

function coachSoundPlayedThisGame() {
  return coachSoundPlayedInGame;
}

function coachUnlockAudio() {
  if (!coachActive() || settings.coachSounds === 'off' || typeof CoachSounds === 'undefined') return;
  CoachSounds.unlock();
}

function coachPlaySound(cueId) {
  if (!coachActive() || settings.coachSounds === 'off' || typeof CoachSounds === 'undefined') return;
  CoachSounds.queueLive(cueId, settings.coachSounds, settings.coachSoundVolume);
}

const COACH_MARK_CLASSES = [
  'coach-noop',
  'coach-warn',
  'coach-wrong-flag',
  'coach-bail-target',
  'coach-easy-local',
  'coach-shield-safe',
];

const COACH_NOOP_LABELS = {
  'chord-short-of-flags': 'chord short of flags',
  'chord-too-many-flags': 'chord has too many flags',
  'chord-nothing-to-open': 'number already finished',
  'chord-over-covered': 'chord on covered square',
  'left-clicked-flag': 'left click on a flag',
  'right-clicked-flag': 'right click on a flag',
  'right-clicked-revealed': 'right click on an open square',
  'flagged-revealed-cell': 'right click on an open square',
};

function coachActive() {
  return settings !== null && Coach.isPlayMode(settings.playMode);
}

function coachFeatures() {
  return Coach.featuresOf(settings.playMode);
}

function coachStopTimers() {
  if (coachBailTimer !== null) { clearTimeout(coachBailTimer); coachBailTimer = null; }
  if (coachBlindSpotTimer !== null) { clearTimeout(coachBlindSpotTimer); coachBlindSpotTimer = null; }
  if (coachScheduleTimer !== null) { clearTimeout(coachScheduleTimer); coachScheduleTimer = null; }
  if (coachCueClearTimer !== null) { clearTimeout(coachCueClearTimer); coachCueClearTimer = null; }
}

function coachClearBoardMarks() {
  if (coachBoardMarks.length === 0) return;
  for (const index of coachBoardMarks) {
    const el = cellElements[index];
    if (el !== undefined) el.classList.remove(...COACH_MARK_CLASSES);
  }
  coachBoardMarks = [];
}

function coachMarkCells(entries, durationMs) {
  clearPresses();
  coachClearBoardMarks();
  // The marks it was set to clear are gone; left running, it would clear these.
  clearTimeout(coachCueClearTimer);
  coachCueClearTimer = null;
  if (gameState !== 'playing' && gameState !== 'ready') return;
  for (const { index, className } of entries) {
    const el = cellElements[index];
    if (el === undefined) continue;
    el.classList.add(className);
    coachBoardMarks.push(index);
  }
  if (durationMs > 0) {
    coachCueClearTimer = setTimeout(() => {
      coachCueClearTimer = null;
      coachClearBoardMarks();
    }, durationMs);
  }
}

function coachSetCue(text) {
  coachLiveCue.textContent = text;
}

function coachCurrentDecisionCount() {
  if (trace === null) return 0;
  let count = 0;
  for (const event of trace.events) {
    if (event.kind === 'decision') count++;
  }
  return count;
}

function coachAddMoment(kind, label, cell, targetCells) {
  coachMoments.push({
    step: coachCurrentDecisionCount(),
    atMs: elapsedMs(),
    kind,
    label,
    cell,
    targetCells: Array.isArray(targetCells) ? targetCells.slice() : [],
  });
}

function coachMarkReplayMoment(moment) {
  coachClearBoardMarks();
  if (!replayEnabled) return;
  const targetClass = moment.kind === 'early-bail' || moment.kind === 'opening-trap'
    ? 'coach-bail-target'
    : moment.kind === 'shield-save' ? 'coach-shield-safe'
      : moment.kind === 'wrong-flag' ? 'coach-wrong-flag'
        : moment.kind === 'blind-spot' ? 'coach-easy-local'
          : 'coach-warn';
  const marks = [];
  if (Number.isInteger(moment.cell)) marks.push({ index: moment.cell, className: 'coach-warn' });
  if (Array.isArray(moment.targetCells)) {
    for (const c of moment.targetCells) {
      if (Number.isInteger(c)) marks.push({ index: c, className: targetClass });
    }
  }
  for (const { index, className } of marks) {
    const el = cellElements[index];
    if (el === undefined) continue;
    el.classList.add(className);
    coachBoardMarks.push(index);
  }
}

function coachJumpToMoment(moment) {
  if (!pathViewAvailable() || replayDecisionCount() === 0) return;
  const timeline = currentReplayTimeline();
  const rawT = replayTimeAtClockMs(moment.atMs);
  // Keep strictly below endT so jumping to a moment always opens replay frame mode.
  const maxFrameT = Math.max(timeline.startT, timeline.endT - 0.5);
  const clampedT = Math.max(timeline.startT, Math.min(maxFrameT, rawT));
  setReplayTime(clampedT);
  coachMarkReplayMoment(moment);
}

function coachBuildControls() {
  coachFlagBudgetSelect.replaceChildren(...Coach.FLAG_BUDGET_CHOICES.map((cap) => {
    const option = document.createElement('option');
    option.value = cap === null ? 'unlimited' : String(cap);
    option.textContent = cap === null ? 'unlimited' : cap === 0 ? '0 (no flags)' : String(cap);
    return option;
  }));
  coachFlagBudgetSelect.addEventListener('change', () => {
    const cap = coachFlagBudgetSelect.value === 'unlimited' ? null : Number(coachFlagBudgetSelect.value);
    updateSettings({ coachFlagBudget: cap });
    newGame();
  });

  coachBailDelaySelect.replaceChildren(...Coach.BAIL_DELAY_CHOICES.map((ms) => {
    const option = document.createElement('option');
    option.value = String(ms);
    option.textContent = ms + ' ms';
    return option;
  }));
  // A game's fast bails are counted against the delay it records, so a new
  // delay starts a new game, as a new flag cap does.
  coachBailDelaySelect.addEventListener('change', () => {
    updateSettings({ coachBailDelayMs: Number(coachBailDelaySelect.value) });
    newGame();
  });

  coachShieldPenaltySelect.replaceChildren(...Coach.SHIELD_PENALTY_CHOICES.map((sec) => {
    const option = document.createElement('option');
    option.value = String(sec);
    option.textContent = sec === 0 ? 'off' : '+' + sec + ' s';
    return option;
  }));
  coachShieldPenaltySelect.addEventListener('change', () => {
    updateSettings({ coachShieldPenaltyS: Number(coachShieldPenaltySelect.value) });
    newGame();
  });

  coachCheckInBtn.addEventListener('click', () => {
    setStatesMenuOpen(true);
  });
}

function renderCoachPenaltyStatus() {
  if (!coachActive() || !coachFeatures().scanShield || coachCounters === null
      || !(coachCounters.shieldPenaltyS > 0)) {
    coachPenaltyStatus.hidden = true;
    coachPenaltyStatus.textContent = '';
    coachPenaltyStatus.classList.remove('coach-penalty-hit');
    return;
  }
  const sec = Math.round(coachCounters.disciplinePenaltyMs / 1000);
  coachPenaltyStatus.hidden = false;
  coachPenaltyStatus.textContent = sec > 0 ? 'penalty +' + sec + ' s' : 'penalty 0 s';
  coachPenaltyStatus.classList.toggle('coach-penalty-hit', sec > 0);
}

function coachApplyDisciplinePenalty() {
  if (!coachActive() || coachCounters === null || !coachFeatures().scanShield) return 0;
  const sec = coachCounters.shieldPenaltyS || 0;
  if (sec <= 0) return 0;
  coachCounters.disciplinePenaltyMs += sec * 1000;
  renderCoachPenaltyStatus();
  return sec;
}

function renderCoachBudgetStatus() {
  if (!coachActive() || !coachFeatures().noWaste || settings.coachFlagBudget === null) {
    coachBudgetStatus.hidden = true;
    coachBudgetStatus.textContent = '';
    coachBudgetStatus.classList.remove('coach-budget-hit');
    return;
  }
  const cap = settings.coachFlagBudget;
  coachBudgetStatus.hidden = false;
  coachBudgetStatus.textContent = 'flags ' + flagsPlaced + '/' + cap;
  coachBudgetStatus.classList.toggle('coach-budget-hit', flagsPlaced >= cap);
}

function renderCoachStatePrompt() {
  if (!coachActive()) {
    coachCheckInBtn.hidden = true;
    coachStateReadout.hidden = true;
    return;
  }
  const sample = freshStateCheckIn(Date.now());
  if (sample === null) {
    coachCheckInBtn.hidden = false;
    coachStateReadout.hidden = true;
    coachStateReadout.textContent = '';
    return;
  }
  const ageMs = Date.now() - sample.sampledAt;
  const stale = ageMs >= Coach.STATE_SAMPLE_REMIND_AGE_MS;
  coachCheckInBtn.hidden = !stale;
  coachStateReadout.hidden = false;
  coachStateReadout.textContent = 'state: ' + formatStateCheckIn(sample);
}

function renderCoachBar() {
  const active = coachActive();
  if (!active) {
    if (!coachBar.hidden) {
      coachBar.hidden = true;
      coachLiveCue.textContent = '';
    }
    return;
  }
  coachBar.hidden = false;
  const features = coachFeatures();
  coachFlagBudgetWrap.hidden = !features.noWaste;
  if (features.noWaste) {
    coachFlagBudgetSelect.value = settings.coachFlagBudget === null ? 'unlimited' : String(settings.coachFlagBudget);
  }
  coachBailDelayWrap.hidden = !features.earlyBail;
  if (features.earlyBail) {
    coachBailDelaySelect.value = String(settings.coachBailDelayMs);
  }
  coachShieldPenaltyWrap.hidden = !features.scanShield;
  if (features.scanShield) {
    coachShieldPenaltySelect.value = String(settings.coachShieldPenaltyS);
  }
  renderCoachBudgetStatus();
  renderCoachPenaltyStatus();
  renderCoachStatePrompt();
  if (coachSoundsLink !== null) {
    coachSoundsLink.textContent = settings.coachSounds === 'all'
      ? 'sounds: all'
      : settings.coachSounds === 'corrections' ? 'sounds: corrections' : 'sounds: off';
  }
}

function coachReset() {
  coachSoundPlayedInGame = false;
  if (typeof CoachSounds !== 'undefined') CoachSounds.resetLive();
  if (!coachActive() && coachCounters === null && coachBar.hidden && coachBoardMarks.length === 0) return;
  coachStopTimers();
  coachClearBoardMarks();
  coachAnalysisState = null;
  coachPrevKnownFacts = null;
  coachLastActionAtMs = null;
  coachLastFlag = null;
  coachLastAnchors = [];
  coachPendingStateB = null;
  coachPenalizedHighNumbers = new Set();
  coachMoments = [];
  coachMomentsEndedAt = null;
  coachCounters = coachActive()
    ? Coach.emptyCounters(settings.playMode, {
      flagBudget: settings.coachFlagBudget,
      bailDelayMs: settings.coachBailDelayMs,
      shieldPenaltyS: settings.coachShieldPenaltyS,
      coachSounds: settings.coachSounds,
    })
    : null;
  coachSetCue('');
  renderCoachBar();
}

// Intercepts new flag placements in Coach modes (flag cap in No-waste / Strict
// hybrid / Full mix; pure visible-geometry low-value flag refusal in Strict
// hybrid). Refused flags are never traced.
function coachInterceptFlag(index) {
  if (!coachActive() || coachCounters === null) return false;
  const features = coachFeatures();
  if (features.noWaste && settings.coachFlagBudget !== null && flagsPlaced >= settings.coachFlagBudget) {
    coachCounters.flagBudgetRefusals++;
    renderCoachBudgetStatus();
    coachSetCue('flag cap reached (' + flagsPlaced + '/' + settings.coachFlagBudget + ')');
    coachPlaySound('refused');
    return true;
  }
  if (features.strictFlags && minesPlaced && gameState === 'playing') {
    const strict = Coach.checkStrictFlagPlacement(playerView(), cells.map((c) => c.flagged), index);
    if (strict.block) {
      coachCounters.blockedLowValueFlags++;
      coachMarkCells([{ index, className: 'coach-warn' }], 900);
      const cue = strict.reason === 'no-chord-target'
        ? 'dead flag blocked (no chord target \u00b7 ' + coachCounters.blockedLowValueFlags + ')'
        : '1-cell flag blocked (nearby numbers open at most 1 square \u00b7 ' + coachCounters.blockedLowValueFlags + ')';
      coachSetCue(cue);
      coachPlaySound('refused');
      coachAddMoment('blocked-flag', cue, index, [index]);
      return true;
    }
  }
  return false;
}

function coachOnNoOp(index, reason) {
  if (!coachActive() || coachCounters === null || !coachFeatures().noWaste) return;
  coachCounters.noOpCues++;
  const label = COACH_NOOP_LABELS[reason] || reason;
  coachMarkCells([{ index, className: 'coach-noop' }], 700);
  coachSetCue('no-op: ' + label + ' (' + coachCounters.noOpCues + ')');
  coachPlaySound('wasted');
}

function coachInterceptReveal(index) {
  if (!coachActive() || coachCounters === null) return false;
  const features = coachFeatures();
  if (!features.scanShield && !features.openingDiscipline) return false;
  if (!minesPlaced || gameState !== 'playing') return false;
  const view = playerView();

  if (features.openingDiscipline) {
    const trap = Coach.checkOpeningTrap(view, index, cells.map((c) => c.flagged));
    if (trap.block) {
      coachStopTimers();
      coachCounters.openingTrapBlocks++;
      const penaltyS = coachApplyDisciplinePenalty();
      const marks = [{ index, className: 'coach-warn' },
        ...trap.suggestedCorners.map((cell) => ({ index: cell, className: 'coach-bail-target' }))];
      coachMarkCells(marks, 1500);
      const suffix = penaltyS > 0 ? ' \u00b7 +' + penaltyS + ' s' : '';
      const cue = 'opening trap blocked: adjacent to numbered start (' + coachCounters.openingTrapBlocks + ')' + suffix;
      coachSetCue(cue);
      coachPlaySound('refused');
      coachAddMoment('opening-trap', cue, index, trap.suggestedCorners);
      return true;
    }
  }

  if (!features.scanShield) return false;
  const shield = Coach.checkScanShield(view, index);
  if (!shield.block) return false;
  coachStopTimers();
  coachCounters.shieldSaves++;
  if (shield.clickedWasMine) coachCounters.shieldMineSaves++;
  const penaltyS = coachApplyDisciplinePenalty();
  const marks = [{ index, className: 'coach-warn' },
    ...shield.safeCells.map((cell) => ({ index: cell, className: 'coach-shield-safe' }))];
  coachMarkCells(marks, 1500);
  const tierLabel = shield.tier === 'counting' ? 'easy' : shield.tier;
  const suffix = penaltyS > 0 ? ' \u00b7 +' + penaltyS + ' s' : '';
  const cue = (shield.reason === 'missed-safe'
    ? 'shield saved: ' + tierLabel + ' safe move elsewhere (' + coachCounters.shieldSaves + ')'
    : 'shield saved: that square is a proven mine (' + coachCounters.shieldSaves + ')') + suffix;
  coachSetCue(cue);
  coachPlaySound('refused');
  coachAddMoment('shield-save', cue, index, shield.safeCells);
  return true;
}

function coachBeforeAction(kind, index, extraTargets, isChordGesture) {
  if (!coachActive() || coachCounters === null) return;
  const features = coachFeatures();
  const nowMs = elapsedMs();
  const gapMs = coachLastActionAtMs === null ? null : Math.max(0, nowMs - coachLastActionAtMs);
  coachStopTimers();
  coachClearBoardMarks();

  if (kind === 'chord' && features.noWaste && coachLastFlag !== null) {
    if (squareDistance(config.width, coachLastFlag.index, index) <= 2
        && (nowMs - coachLastFlag.atMs) <= 1500) {
      coachCounters.flagChordPairs++;
      if (isChordGesture) {
        coachCounters.flagChord15Clicks++;
        coachSetCue('1.5-click (' + coachCounters.flagChord15Clicks + '/' + coachCounters.flagChordPairs + ')');
        coachPlaySound('good');
      }
    }
  }
  if (kind !== 'flag') coachLastFlag = null;

  // Fast is before the game's cue delay has passed, whether or not the cue
  // showed: a Scan shield save cancels its timer. Only reveals and chords
  // execute a remote easy move (never a flag placement, which can be wrong).
  if (features.earlyBail && coachPendingStateB !== null) {
    if (kind === 'reveal' || kind === 'chord') {
      const hitRemote = coachPendingStateB.remoteSet.has(index)
        || (Array.isArray(extraTargets) && extraTargets.some((c) => coachPendingStateB.remoteSet.has(c)));
      if (hitRemote && nowMs - coachPendingStateB.startedAtMs < coachCounters.bailDelayMs) {
        coachCounters.earlyBailFastJumps++;
        const bailMs = Math.round(nowMs - coachPendingStateB.startedAtMs);
        coachSetCue('fast bail (' + bailMs + ' ms \u00b7 '
          + coachCounters.earlyBailFastJumps + '/' + coachCounters.earlyBailOpportunities + ')');
        coachPlaySound('good');
      }
    }
    coachPendingStateB = null;
  }

  if (features.earlyBail && coachPrevKnownFacts !== null) {
    let wasQueued = false;
    if (kind === 'reveal') {
      wasQueued = coachPrevKnownFacts.countingSafe.has(index);
    } else if (kind === 'flag') {
      wasQueued = coachPrevKnownFacts.countingMines.has(index);
    } else if (kind === 'chord') {
      wasQueued = coachPrevKnownFacts.readyChords.has(index)
        || (Array.isArray(extraTargets) && extraTargets.length > 0
          && extraTargets.every((c) => coachPrevKnownFacts.countingSafe.has(c)));
    }
    if (wasQueued) {
      coachCounters.queuedMoves++;
      if (gapMs !== null && gapMs <= Coach.LOOKAHEAD_FAST_MS) coachCounters.fastQueuedMoves++;
    }
  }

  if (features.scanShield && minesPlaced && coachLastAnchors.length > 0) {
    const flagsProhibited = features.strictFlags
      || (typeof flagPlacementBlocked === 'function' && flagPlacementBlocked())
      || (features.noWaste && settings.coachFlagBudget !== null && flagsPlaced >= settings.coachFlagBudget);
    const skippedList = Coach.findSkippedHighNumbers(
      playerView(),
      cells.map((c) => c.flagged),
      coachLastAnchors,
      index,
      extraTargets,
      coachPenalizedHighNumbers,
      { flagsProhibited },
    );
    if (skippedList.length > 0) {
      let totalPenaltyS = 0;
      const marked = [];
      for (const skipped of skippedList) {
        coachPenalizedHighNumbers.add(skipped.highNumber);
        coachCounters.skippedHighNumbers++;
        const pen = coachApplyDisciplinePenalty();
        totalPenaltyS += pen;
        marked.push({ index: skipped.highNumber, className: 'coach-warn' });
        const itemSuffix = pen > 0 ? ' \u00b7 +' + pen + ' s' : '';
        coachAddMoment(
          'skipped-high-number',
          'skipped ready ' + skipped.adjacent + ' (' + coachCounters.skippedHighNumbers + ')' + itemSuffix,
          skipped.highNumber,
          [skipped.highNumber],
        );
      }
      coachMarkCells(marked, 1200);
      const suffix = totalPenaltyS > 0 ? ' \u00b7 +' + totalPenaltyS + ' s' : '';
      const nums = skippedList.map((s) => s.adjacent).join('/');
      coachSetCue('skipped ready ' + nums + ' (' + coachCounters.skippedHighNumbers + ')' + suffix);
      coachPlaySound('mistake');
    }
  }

  if (coachAnalysisState !== null && gapMs !== null && gapMs >= Coach.SLOW_PATTERN_MIN_MS) {
    const candidates = kind === 'chord' && Array.isArray(extraTargets) ? extraTargets : [index];
    const overlapCell = candidates.find((c) =>
      coachAnalysisState.overlapFacts.has(c) && !coachAnalysisState.countingFacts.has(c));
    if (overlapCell !== undefined) {
      const family = Coach.classifyPatternAt(playerView(), overlapCell,
        coachAnalysisState.countingFacts, coachAnalysisState.overlapFacts);
      if (family !== null) {
        coachCounters.slowPatterns[family]++;
        coachAddMoment('slow-pattern',
          'slow ' + Coach.PATTERN_LABELS[family] + ' (' + Math.round(gapMs) + ' ms)',
          overlapCell, [overlapCell]);
      }
    }
  }

  coachLastActionAtMs = nowMs;
  if (coachAnalysisState !== null) {
    coachPrevKnownFacts = {
      countingSafe: new Set(coachAnalysisState.countingSafe),
      countingMines: new Set(coachAnalysisState.countingMines),
      readyChords: new Set(coachAnalysisState.readyChords),
    };
  }
}

function coachOnFirstReveal(index) {
  if (!coachActive() || coachCounters === null) return;
  coachLastActionAtMs = elapsedMs();
  coachLastAnchors = [index];
  if (cells[index].adjacent > 0) {
    coachCounters.numberedStartNoted = true;
    const blocksAdjacent = coachFeatures().openingDiscipline
      && Coach.hasNonAdjacentOpeningTarget(playerView(), index, cells.map((c) => c.flagged));
    coachSetCue(blocksAdjacent
      ? 'numbered start (' + cells[index].adjacent + ') \u00b7 adjacent clicks blocked'
      : 'numbered start \u00b7 Space to restart');
  }
  coachScheduleAnalysis([index]);
}

function coachOnFlagPlaced(index) {
  if (!coachActive() || coachCounters === null) return;
  const features = coachFeatures();
  renderCoachBudgetStatus();
  if (!minesPlaced || gameState !== 'playing') return;
  coachLastFlag = { index, atMs: elapsedMs() };
  coachLastAnchors = [index];

  // Strict hybrid enforces flag economy strictly through pre-placement visible
  // geometry and never runs live solver proofs on accepted flags.
  if (features.scanShield || (features.noWaste && !features.strictFlags)) {
    const res = Coach.evaluateFlagPlacement(playerView(), cells.map((c) => c.flagged), index);
    // A flag proven safe is named; a number with too many flags shows only
    // that one of its flags is wrong, so all of them are marked.
    if (features.scanShield && (res.wrongFlag || res.overflaggedNumbers.length > 0)) {
      coachCounters.wrongFlagWarnings++;
      const penaltyS = coachApplyDisciplinePenalty();
      const flags = res.wrongFlag ? [index] : res.conflictingFlags;
      coachMarkCells([...flags, ...res.overflaggedNumbers].map((n) => ({ index: n, className: 'coach-wrong-flag' })), 1600);
      const suffix = penaltyS > 0 ? ' \u00b7 +' + penaltyS + ' s' : '';
      const cue = (res.wrongFlag ? 'wrong flag (' : 'too many flags around a number (')
        + coachCounters.wrongFlagWarnings + ')' + suffix;
      coachSetCue(cue);
      coachPlaySound('mistake');
      coachAddMoment('wrong-flag', cue, res.wrongFlag ? index : res.overflaggedNumbers[0], [...flags, ...res.overflaggedNumbers]);
    } else if (features.scanShield && res.endgamePointless) {
      coachCounters.endgamePointlessFlags++;
      if (features.noWaste) coachCounters.lowValueFlagCues++;
      const penaltyS = coachApplyDisciplinePenalty();
      coachMarkCells([{ index, className: 'coach-warn' }], 1200);
      const suffix = penaltyS > 0 ? ' \u00b7 +' + penaltyS + ' s' : '';
      const cue = 'endgame low-value flag (\u22645 safe left \u00b7 ' + coachCounters.endgamePointlessFlags + ')' + suffix;
      coachSetCue(cue);
      coachPlaySound('mistake');
      coachAddMoment('endgame-pointless-flag', cue, index, [index]);
    } else if (features.noWaste && res.lowValueFlag) {
      coachCounters.lowValueFlagCues++;
      coachMarkCells([{ index, className: 'coach-warn' }], 900);
      const cue = res.lowValueReason === 'no-chord-target'
        ? 'unused flag \u2014 no chord target (' + coachCounters.lowValueFlagCues + ')'
        : '1-cell flag \u2014 nearby numbers open at most 1 square (' + coachCounters.lowValueFlagCues + ')';
      coachSetCue(cue);
      coachPlaySound('wasted');
    }
  }
  coachScheduleAnalysis([index]);
}

function coachOnFlagRemoved(index) {
  if (!coachActive()) return;
  renderCoachBudgetStatus();
  coachAnalysisState = null;
  coachPendingStateB = null;
  if (!minesPlaced || gameState !== 'playing') return;
  const anchors = Number.isInteger(index) ? [index] : coachLastAnchors;
  coachLastAnchors = anchors.slice();
  coachScheduleAnalysis(anchors);
}

function coachOnChordComplete(index, openedTargets) {
  if (!coachActive() || coachCounters === null) return;
  const anchors = [index, ...openedTargets];
  coachLastAnchors = anchors;
  if (coachFeatures().noWaste) {
    const res = Coach.evaluateChordEfficiency(playerView(), index, openedTargets);
    if (res.oneCellChord) {
      coachCounters.oneCellChordCues++;
      if (res.onOpeningRim) coachCounters.openingRimOneCellChords++;
      coachMarkCells([{ index, className: 'coach-warn' }], 900);
      coachSetCue(res.onOpeningRim
        ? '1-cell chord on opening rim (' + coachCounters.oneCellChordCues + ')'
        : '1-cell chord (' + coachCounters.oneCellChordCues + ')');
      coachPlaySound('wasted');
    }
  }
  coachScheduleAnalysis(anchors);
}

function coachAfterReveal(openedCells) {
  if (!coachActive() || gameState !== 'playing') return;
  coachLastAnchors = openedCells.slice();
  coachScheduleAnalysis(openedCells);
}

// Runs fast local counting + overlap analysis off the click frame so click
// latency stays untouched even during Coach modes. Skipped in pure
// visible-geometry Strict hybrid (when neither Early bail nor Scan shield runs).
function coachScheduleAnalysis(anchorCells) {
  if (!coachActive() || gameState !== 'playing') return;
  clearTimeout(coachScheduleTimer);
  clearTimeout(coachBailTimer);
  clearTimeout(coachBlindSpotTimer);
  coachBailTimer = null;
  coachBlindSpotTimer = null;
  const features = coachFeatures();
  if (features.strictFlags && !features.earlyBail && !features.scanShield) return;
  const scheduledTrace = trace;
  const anchors = anchorCells.slice();
  coachScheduleTimer = setTimeout(() => {
    coachScheduleTimer = null;
    if (gameState !== 'playing' || !coachActive() || trace !== scheduledTrace) return;
    const state = Coach.analyzeBoardState(playerView(), cells.map((c) => c.flagged), anchors);
    coachAnalysisState = { ...state, anchorCells: anchors, computedAtMs: elapsedMs() };
    if (!coachFeatures().earlyBail || coachCounters === null) return;

    if (state.regime === 'state-b') {
      coachCounters.earlyBailOpportunities++;
      const remoteSet = new Set();
      for (const c of state.countingSafe) {
        if (!cells[c].flagged && anchors.every((a) => squareDistance(config.width, c, a) > 2)) remoteSet.add(c);
      }
      for (const c of state.readyChords) {
        if (anchors.every((a) => squareDistance(config.width, c, a) > 2)) remoteSet.add(c);
      }
      const pending = { startedAtMs: elapsedMs(), remoteSet };
      coachPendingStateB = pending;
      coachBailTimer = setTimeout(() => {
        coachBailTimer = null;
        if (gameState !== 'playing' || trace !== scheduledTrace || coachPendingStateB !== pending) return;
        coachCounters.earlyBailNudges++;
        // Non-spoiling nudge: mark only the lingering local anchor(s), never
        // the remote target square, so the player scans for the easy area.
        coachMarkCells(anchors.slice(0, 3).map((c) => ({ index: c, className: 'coach-warn' })), 0);
        const cue = 'bail: easy move elsewhere (' + coachCounters.earlyBailFastJumps + ' fast / '
          + coachCounters.earlyBailOpportunities + ')';
        coachSetCue(cue);
        coachPlaySound('bail-elsewhere');
        coachAddMoment('early-bail', 'bail cue (easy move elsewhere)', anchors[0],
          state.remoteClusterCells);
      }, coachCounters.bailDelayMs);
    } else if (state.regime === 'easy-local') {
      coachPendingStateB = null;
      coachBlindSpotTimer = setTimeout(() => {
        coachBlindSpotTimer = null;
        if (gameState !== 'playing' || trace !== scheduledTrace) return;
        coachCounters.blindSpotNudges++;
        coachMarkCells(state.localHintCells.map((c) => ({ index: c, className: 'coach-easy-local' })), 0);
        const cue = 'easy move right here (' + coachCounters.blindSpotNudges + ')';
        coachSetCue(cue);
        coachPlaySound('easy-here');
        coachAddMoment('blind-spot', 'easy local move >' + Coach.BLIND_SPOT_DELAY_MS + ' ms',
          state.localHintCells[0], state.localHintCells);
      }, Coach.BLIND_SPOT_DELAY_MS);
    } else {
      coachPendingStateB = null;
    }
  }, 0);
}

function coachRecordForGame(endedAt) {
  if (!coachActive() || coachCounters === null) return undefined;
  coachMomentsEndedAt = endedAt;
  return structuredClone(coachCounters);
}

//-------POST-GAME COACH RECAP (with 1-click replay jumps)-------

function coachSummaryItems(coach, timeMs) {
  const features = Coach.featuresOf(coach.mode);
  const items = [];
  if (features.noWaste) {
    items.push(['No-op cues', String(coach.noOpCues)]);
    if (features.strictFlags) {
      items.push(['Blocked low-value flags', String(coach.blockedLowValueFlags || 0)]);
    } else {
      items.push(['1-cell / unused flags', String(coach.lowValueFlagCues)]);
    }
    items.push(['1-cell chords', coach.oneCellChordCues + (coach.openingRimOneCellChords > 0
      ? ' (' + coach.openingRimOneCellChords + ' on opening rim)' : '')]);
    if (coach.flagChordPairs > 0) {
      const pct = Math.round(100 * coach.flagChord15Clicks / coach.flagChordPairs);
      items.push(['1.5-clicks', coach.flagChord15Clicks + '/' + coach.flagChordPairs + ' (' + pct + '%)']);
    }
    if (coach.flagBudget !== undefined && coach.flagBudget !== null) {
      items.push(['Flag cap', String(coach.flagBudget) + (coach.flagBudgetRefusals > 0
        ? ' (' + coach.flagBudgetRefusals + ' blocked)' : '')]);
    }
  }
  if (features.openingDiscipline) {
    items.push(['Opening traps blocked', String(coach.openingTrapBlocks || 0)]);
  }
  if (features.earlyBail) {
    if (coach.earlyBailOpportunities > 0) {
      const pct = Math.round(100 * coach.earlyBailFastJumps / coach.earlyBailOpportunities);
      items.push(['Fast bails (<' + coach.bailDelayMs + ' ms)',
        coach.earlyBailFastJumps + '/' + coach.earlyBailOpportunities + ' (' + pct + '%)']);
    } else {
      items.push(['Early bail chances', '0']);
    }
    items.push(['Easy local blind spots', String(coach.blindSpotNudges)]);
    if (coach.queuedMoves > 0) {
      const pct = Math.round(100 * coach.fastQueuedMoves / coach.queuedMoves);
      items.push(['Queued lookahead', coach.fastQueuedMoves + '/' + coach.queuedMoves + ' (' + pct + '%)']);
    }
  }
  if (features.scanShield) {
    items.push(['Shield saves', coach.shieldSaves + (coach.shieldMineSaves > 0
      ? ' (' + coach.shieldMineSaves + ' proven mine)' : '')]);
    items.push(['Wrong-flag warnings', String(coach.wrongFlagWarnings)]);
    if ((coach.skippedHighNumbers || 0) > 0) {
      items.push(['Skipped ready 4/5/6/7', String(coach.skippedHighNumbers)]);
    }
    if ((coach.endgamePointlessFlags || 0) > 0) {
      items.push(['Endgame low-value flags', String(coach.endgamePointlessFlags)]);
    }
    if ((coach.disciplinePenaltyMs || 0) > 0) {
      const penS = Math.round(coach.disciplinePenaltyMs / 1000);
      const effText = typeof timeMs === 'number'
        ? ' (effective ' + ((timeMs + coach.disciplinePenaltyMs) / 1000).toFixed(1) + ' s)'
        : '';
      items.push(['Discipline penalty', '+' + penS + ' s' + effText]);
    }
  }
  const slowParts = Coach.PATTERN_FAMILIES
    .filter((f) => (coach.slowPatterns[f] || 0) > 0)
    .map((f) => Coach.PATTERN_LABELS[f] + ': ' + coach.slowPatterns[f]);
  if (slowParts.length > 0) items.push(['Slow overlap patterns', slowParts.join(', ')]);
  return items;
}

function buildCoachRecap(record) {
  if (record.coach === undefined) return null;
  const wrap = document.createElement('section');
  wrap.className = 'coach-recap';
  wrap.setAttribute('aria-label', 'Coach recap');

  const head = document.createElement('div');
  head.className = 'coach-recap-head';
  const title = document.createElement('h3');
  title.className = 'coach-recap-title';
  title.textContent = Coach.specOf(record.coach.mode).label + ' recap';
  const link = document.createElement('a');
  link.className = 'ui-button coach-recap-training-link';
  link.href = 'training.html#training-coach';
  link.textContent = 'track transfer on training page';
  head.append(title, link);
  wrap.appendChild(head);

  const grid = document.createElement('dl');
  grid.className = 'coach-recap-grid';
  for (const [label, value] of coachSummaryItems(record.coach, record.timeMs)) {
    const dt = document.createElement('dt');
    dt.textContent = label;
    const dd = document.createElement('dd');
    dd.textContent = value;
    grid.append(dt, dd);
  }
  wrap.appendChild(grid);

  if (record.endedAt === coachMomentsEndedAt && coachMoments.length > 0 && pathViewAvailable()) {
    const momentsBox = document.createElement('div');
    momentsBox.className = 'coach-recap-moments';
    const heading = document.createElement('span');
    heading.className = 'coach-recap-moments-label';
    heading.textContent = 'Jump replay to moment:';
    momentsBox.appendChild(heading);
    for (const moment of coachMoments) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ui-button coach-moment-btn';
      btn.textContent = (moment.atMs / 1000).toFixed(1) + 's ' + moment.label;
      btn.addEventListener('click', () => {
        coachJumpToMoment(moment);
      });
      momentsBox.appendChild(btn);
    }
    wrap.appendChild(momentsBox);
  }
  return wrap;
}
