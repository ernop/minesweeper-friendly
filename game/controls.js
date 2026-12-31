'use strict';

// Board input and page controls: press preview, mouse and keyboard events,
// the new-game shortcut, the game choice (the three presets, the other modes
// menu, the custom board form), and the see-scores button.

//-------PRESS AND HOVER PREVIEW-------

let hoverPreviewCell = null;
let hoverPreviewState = null;
let shortChordFlexTimer = null;
let shortChordFlexShownAt = 0;

function clearHover() {
  if (hoverPreviewState !== null) {
    hoverPreviewState = BoardUI.clearHover(boardElement, cellElements, hoverPreviewState);
  }
  hoverPreviewCell = null;
}

function clearPresses() {
  if (shortChordFlexTimer !== null) {
    clearTimeout(shortChordFlexTimer);
    shortChordFlexTimer = null;
  }
  shortChordFlexShownAt = 0;
  for (const i of pressedIndices) {
    const el = cellElements[i];
    if (!el) continue;
    if (cells[i].revealed || cells[i].flagged || cells[i].exploded) updateCell(i);
    else {
      el.classList.remove('pressed');
      el.classList.add('hidden');
    }
  }
  pressedIndices = [];
}

function chordFlexTargets(index) {
  if (index === null || gameState === 'won' || gameState === 'lost') return [];
  const cell = cells[index];
  if (!cell || !cell.revealed || cell.adjacent === 0) return [];
  return neighbors(index).filter((n) => !cells[n].revealed && !cells[n].flagged && !cells[n].exploded);
}

// Depresses the unflagged covered neighbors of an unsatisfied open number,
// matching original Minesweeper's chord flex when act-on-press or Ctrl-chord
// attempts a chord whose flag requirement is not yet met.
function applyShortChordFlex(index, keepStart = false) {
  const prevStart = keepStart ? shortChordFlexShownAt : 0;
  clearHover();
  clearPresses();
  const targets = chordFlexTargets(index);
  if (targets.length === 0) return false;
  for (const i of targets) {
    cellElements[i].classList.remove('hidden');
    cellElements[i].classList.add('pressed');
    pressedIndices.push(i);
  }
  shortChordFlexShownAt = prevStart > 0 ? prevStart : performance.now();
  return true;
}

function pulseShortChordFlex(index) {
  if (!applyShortChordFlex(index)) return;
  shortChordFlexTimer = setTimeout(() => {
    shortChordFlexTimer = null;
    clearPresses();
    refreshHoverPreview();
  }, BoardUI.SHORT_CHORD_FLEX_MS);
}

function finishShortChordFlex(index) {
  if (shortChordFlexShownAt === 0 || pressedIndices.length === 0) {
    clearPresses();
    refreshHoverPreview(index);
    return;
  }
  const remaining = BoardUI.SHORT_CHORD_FLEX_MS - (performance.now() - shortChordFlexShownAt);
  if (remaining <= 0) {
    clearPresses();
    refreshHoverPreview(index);
    return;
  }
  if (shortChordFlexTimer !== null) clearTimeout(shortChordFlexTimer);
  shortChordFlexTimer = setTimeout(() => {
    shortChordFlexTimer = null;
    clearPresses();
    refreshHoverPreview();
  }, remaining);
}

function activeHoverStyle() {
  return (settings && settings.hoverStyle) || 'off';
}

function hoverPreviewActive() {
  return activeHoverStyle() !== 'off'
    && !coopActive()
    && !coopHandoffPending
    && !trialBlocksPlay()
    && !boardLabActive()
    && !playLimitBlocksStart()
    && !boardGeneratorBlocked
    && gameState !== 'won'
    && gameState !== 'lost';
}

function pressAt(index) {
  clearHover();
  clearPresses();
  if (gameState === 'won' || gameState === 'lost') return;
  const cell = cells[index];
  let targets = [];
  if (settings && settings.leftClickFlags && !coopActive()) {
    if (rightDown) {
      if (!cell.revealed && !cell.flagged && !cell.exploded) targets = [index];
    } else if (leftDown) {
      if (cell.revealed && cell.adjacent > 0) {
        targets = neighbors(index).filter((n) => !cells[n].revealed && !cells[n].flagged && !cells[n].exploded);
      }
    }
  } else if (!cell.revealed && !cell.flagged && !cell.exploded && !chordGesture) {
    targets = [index];
  } else if (cell.revealed && cell.adjacent > 0) {
    targets = neighbors(index).filter((n) => !cells[n].revealed && !cells[n].flagged && !cells[n].exploded);
  }
  for (const i of targets) {
    cellElements[i].classList.remove('hidden');
    cellElements[i].classList.add('pressed');
    pressedIndices.push(i);
  }
}

function refreshHoverPreview(index) {
  if (!hoverPreviewActive() || leftDown || rightDown || pendingLeftChord !== null || pressedIndices.length > 0) {
    clearHover();
    return;
  }
  const target = index === undefined ? hoveredBoardCell() : index;
  if (target === null) {
    clearHover();
    return;
  }
  hoverPreviewCell = target;
  hoverPreviewState = BoardUI.applyHover(boardElement, cellElements, hoverPreviewState, {
    style: activeHoverStyle(),
    index: target,
    width: config.width,
    getCell: (i) => cells[i],
    neighbors,
  });
}

function trackPointerPosition(event) {
  if (Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
    lastPointerClientX = event.clientX;
    lastPointerClientY = event.clientY;
  }
}

function clearPointerPosition() {
  lastPointerClientX = null;
  lastPointerClientY = null;
  if (!coopActive() && !leftDown && !rightDown) clearHover();
}

function hoveredBoardCell() {
  if (lastPointerClientX === null || lastPointerClientY === null) return null;
  if (typeof document.elementFromPoint !== 'function') return null;
  const hit = document.elementFromPoint(lastPointerClientX, lastPointerClientY);
  if (hit === null) return null;
  const el = hit.closest('.cell');
  if (el === null || !boardElement.contains(el)) return null;
  return Number(el.dataset.index);
}

//-------EVENTS-------

function cellIndexFromEvent(event) {
  const target = event.target;
  if (target && typeof target.closest === 'function') {
    const el = target.closest('.cell');
    if (el !== null) {
      const idx = Number(el.dataset.index);
      if (cellElements[idx] === el) return idx;
    }
  }
  // At fractional browser zoom or display scale, a pointer on a sub-pixel seam
  // between grid cells can hit #board itself instead of either .cell. Resolve
  // coordinates strictly inside the inner cell grid (leaving the outer bevel null).
  if (target === boardElement && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)
      && config && settings && settings.cellSize > 0) {
    const rect = boardElement.getBoundingClientRect();
    const borderX = (rect.width - config.width * settings.cellSize) / 2;
    const borderY = (rect.height - config.height * settings.cellSize) / 2;
    const gx = event.clientX - (rect.left + borderX);
    const gy = event.clientY - (rect.top + borderY);
    const gridW = config.width * settings.cellSize;
    const gridH = config.height * settings.cellSize;
    if (gx >= 0 && gx < gridW && gy >= 0 && gy < gridH) {
      return Math.floor(gy / settings.cellSize) * config.width + Math.floor(gx / settings.cellSize);
    }
  }
  return null;
}

// Ordinarily the queued timer completes before another human input. If it
// does not, finalize while the just-finished board/config are still intact,
// before that next input can change them.
document.addEventListener('pointerdown', flushPendingResult, true);
document.addEventListener('keydown', flushPendingResult, true);
// A tab hidden or unloaded inside the deferral window must not lose the
// finished game: persist immediately rather than waiting on a frame that
// may never come.
document.addEventListener('visibilitychange', (event) => {
  tracePageEvent(event);
  if (document.visibilityState === 'hidden') {
    flushPendingResult();
    savePlaySpanProgress();
    cancelMetricsUpdate();
    return;
  }
  // Before startup has loaded the limits there is nothing to refresh.
  if (playLimits !== null) refreshPlayLimitsInBackground();
  if (tracing()) scheduleMetricsUpdate({ elapsed: true });
});
window.addEventListener('pagehide', (event) => {
  tracePageEvent(event);
  flushPendingResult();
  savePlaySpanProgress();
});
window.addEventListener('pageshow', (event) => {
  tracePageEvent(event);
  if (event.persisted) refreshPlayLimitsInBackground();
});
window.addEventListener('focus', tracePageEvent);
window.addEventListener('blur', (event) => {
  clearPointerPosition();
  tracePageEvent(event);
});
document.addEventListener('mouseleave', clearPointerPosition);
document.addEventListener('mousedown', traceRightButton, true);
document.addEventListener('mouseup', traceRightButton, true);

//-------CHORDING: LEFT CLICK, BOTH BUTTONS, AND THE 1.5 CLICK-------

// Chording works the way the official game does it and the way this clone
// always has: a left click on a satisfied number, or both buttons held
// together over it. A right press flags at once (the press, not the release),
// so the 1.5 click — right press to flag, keep holding, slide onto the number,
// press left, release — flags and chords in one motion. Once both buttons have
// been down together the gesture is a chord: its left release never reveals.

function joinChordGesture() {
  chordGesture = true;
  if (pendingRightPress !== null) {
    if (pendingRightPress.logged !== null) pendingRightPress.logged.chordGesture = true;
    pendingRightPress = null;
  }
}

// A release made outside the window, or while another window had focus,
// reaches no page, and the press would stay held: a later right press would
// chord instead of flag, and a left press begun off the board would act
// where it is released. Every mouse event reports the buttons held, so the
// first one showing the left button up, or a new left press, ends the press
// there, before any handler (co-op's included) reads it. Only the browser's
// own events report the buttons; a script's event reports none held.
function endUnseenButtonRelease(event) {
  if (!event.isTrusted) return;
  if (leftDown) {
    const newLeftPress = event.type === 'mousedown' && event.button === 0;
    const leftRelease = event.type === 'mouseup' && event.button === 0;
    if (newLeftPress || (!leftRelease && (event.buttons & 1) === 0)) {
      traceUnseenLeftRelease(event);
      leftDown = false;
      chordGesture = !(settings && settings.leftClickFlags) && chordGesture && (event.buttons & 2) !== 0;
      clearPresses();
    }
  }
  if (rightDown) {
    const newRightPress = event.type === 'mousedown' && event.button === 2;
    const rightRelease = event.type === 'mouseup' && event.button === 2;
    if (newRightPress || (!rightRelease && (event.buttons & 2) === 0)) {
      traceUnseenRightRelease(event);
      rightDown = false;
      clearPresses();
    }
  }
  if (pendingRightPress !== null) {
    const newRightPress = event.type === 'mousedown' && event.button === 2;
    const rightRelease = event.type === 'mouseup' && event.button === 2;
    if (newRightPress || (!rightRelease && (event.buttons & 2) === 0)) {
      settlePendingRightPress();
    }
  }
  if (pendingLeftChord !== null) {
    const newLeftPress = event.type === 'mousedown' && event.button === 0;
    const leftRelease = event.type === 'mouseup' && event.button === 0;
    if (newLeftPress || (!leftRelease && (event.buttons & 1) === 0)) {
      settlePendingLeftChord();
      clearPresses();
    }
  }
}
for (const type of ['mousedown', 'mouseover', 'mousemove', 'mouseup']) {
  document.addEventListener(type, endUnseenButtonRelease, true);
}

function recordNoOp(index, reason) {
  noOpClicks++;
  recordActionEvaluation(captureNoOpAction(index, reason), 'continued');
  coachOnNoOp(index, reason);
}

// A right press on an open cell that ended without a left press joining it
// or a covered-square flag on release changed nothing: count it as the no-op
// it was, at the time it happened.
function settlePendingRightPress() {
  if (pendingRightPress === null) return;
  const { evaluation } = pendingRightPress;
  pendingRightPress = null;
  if (evaluation === null) return;
  inputActionCount++;
  evaluation.actionNumber = inputActionCount;
  noOpClicks++;
  recordActionEvaluation(evaluation, 'continued');
  coachOnNoOp(evaluation.selected[0], evaluation.evidence.reason);
}

// An early left press on a non-chording square under actOnPress that ended
// without releasing over a ready number settles as the press-time no-op it was;
// a border-started press (evaluation === null) simply clears with zero input.
function settlePendingLeftChord() {
  if (pendingLeftChord === null) return;
  const { logged, evaluation, reason } = pendingLeftChord;
  pendingLeftChord = null;
  if (evaluation === null || gameState === 'won' || gameState === 'lost') return;
  if (logged !== null) logged.actedOnDown = true;
  inputActionCount++;
  evaluation.actionNumber = inputActionCount;
  noOpClicks++;
  recordActionEvaluation(evaluation, 'continued');
  coachOnNoOp(evaluation.selected[0], reason);
}

// Common refusal path when a recovered right-release flag is refused by a
// daily limit or Coach mode: keep the physical button trace intact while
// marking any pending board rdown non-acting so replay, training, and
// inputActionCount record zero phantom inputs.
function refusePendingRightPress() {
  if (pendingRightPress === null) return;
  const { logged } = pendingRightPress;
  pendingRightPress = null;
  if (logged !== null) logged.kind = 'right-press-refused';
}

function flagCell(index) {
  const wasFlagged = cells[index].flagged;
  if (!wasFlagged && coachActive()) coachBeforeAction('flag', index);
  const actionEvaluation = captureFlagAction(index, wasFlagged);
  toggleFlag(index, actionEvaluation);
  if (mineMarkingActive() && gameState === 'playing') {
    const candidates = neighbors(index).filter((n) => cells[n].revealed && cells[n].adjacent > 0);
    const auto = runMineMarkingAutoChords(candidates, actionEvaluation);
    if (auto.lost) return;
  }
  recordActionEvaluation(actionEvaluation, 'continued');
  if (mineMarkingActive() && gameState === 'playing') checkWin();
  if (wasFlagged) coachOnFlagRemoved(index);
  else coachOnFlagPlaced(index);
}

function tryFlagOnPress(event, index, kind, extra = undefined) {
  // A refused input is never traced, as while a board is closed.
  if (!cells[index].flagged && flagPlacementBlocked()) {
    showFlagRefused();
    return;
  }
  if (!cells[index].flagged && coachInterceptFlag(index)) {
    return;
  }
  settlePendingRightPress();
  settlePendingLeftChord();
  clearHover();
  clearPresses();
  const logged = traceEvent(kind, event, index);
  if (extra !== undefined) Object.assign(logged, extra);
  inputActionCount++;
  flagCell(index);
  refreshHoverPreview(index);
}

function rightPress(event) {
  if (coopHandoffPending) return;
  if (coopActive()) { coopHandleRightPress(event); return; }
  if (trialBlocksPlay() || boardLabActive() || playLimitBlocksStart()
      || boardGeneratorBlocked || gameState === 'won' || gameState === 'lost') return;
  if (pendingLeftChord !== null) {
    settlePendingLeftChord();
    clearPresses();
  }
  const index = cellIndexFromEvent(event);
  if (index === null) {
    // Pressing right on the board's outer bevel border while moving onto an edge
    // square can still place a flag if released on an unmarked covered square.
    if (!leftDown && settings && settings.recoverEarlyMineMarkings) {
      settlePendingRightPress();
      pendingRightPress = { logged: null, evaluation: null };
    }
    return;
  }
  if (leftDown) {
    settlePendingRightPress();
    const logged = traceEvent('rdown', event, index);
    logged.chordGesture = true;
    chordGesture = true;
    if (settings && settings.actOnPress) {
      logged.actedOnDown = true;
      leftDown = false;
      clearHover();
      clearPresses();
      inputActionCount++;
      if (cells[index].revealed) chordFromNumber(index, true);
      else recordNoOp(index, 'chord-over-covered');
      refreshHoverPreview(index);
      return;
    }
    inputActionCount++;
    pressAt(index);
    return;
  }
  if (cells[index].revealed) {
    settlePendingRightPress();
    const logged = traceEvent('rdown', event, index);
    pendingRightPress = { logged, evaluation: captureNoOpAction(index, 'flagged-revealed-cell') };
    return;
  }
  tryFlagOnPress(event, index, 'rdown');
}

function chordFromNumber(index, flexOnShort = false) {
  const targets = chordTargets(index);
  if (targets === null) {
    const reason = chordUnavailableReason(index);
    recordNoOp(index, reason);
    if (flexOnShort && reason !== 'chord-nothing-to-open') pulseShortChordFlex(index);
    return;
  }
  chord(index);
}

// Swapped-mode right click: opens covered unflagged squares only; flagged and
// revealed squares are safe no-ops. Scan shield refusal relabels the logged
// event so no reader replays it as an action.
function performOpenOnlyAction(logged, index, refusedKind) {
  const cell = cells[index];
  logged.openGesture = true;
  if (!cell.revealed && !cell.flagged && coachInterceptReveal(index)) {
    logged.kind = refusedKind;
    delete logged.actedOnDown;
    delete logged.openGesture;
    return;
  }
  clearHover();
  clearPresses();
  inputActionCount++;
  if (!cell.revealed && !cell.flagged) {
    boardChangingClicks++;
    revealCell(index);
  } else if (cell.flagged) {
    recordNoOp(index, 'right-clicked-flag');
  } else {
    recordNoOp(index, 'right-clicked-revealed');
  }
  refreshHoverPreview(index);
}

// Standard left action (or chord-only when both buttons overlapped / swapped
// left-chord): shared by release-acting and actOnPress down-acting paths.
function performClassicLeftAction(logged, index, chordOnly, refusedKind, flexOnShort = false) {
  const cell = cells[index];
  // Scan shield refuses an unproven reveal: the event stays in the trace,
  // relabeled so no reader replays it as a reveal, and ends its press.
  if (!chordOnly && !cell.revealed && !cell.flagged && coachInterceptReveal(index)) {
    logged.kind = refusedKind;
    delete logged.actedOnDown;
    return;
  }
  clearHover();
  clearPresses();
  inputActionCount++;
  if (chordOnly) {
    logged.chordGesture = true;
    if (cell.revealed) chordFromNumber(index, flexOnShort);
    else recordNoOp(index, 'chord-over-covered');
    refreshHoverPreview(index);
    return;
  }
  if (!cell.revealed && !cell.flagged) {
    boardChangingClicks++;
    revealCell(index);
  } else if (cell.revealed) {
    chordFromNumber(index, flexOnShort);
  } else {
    // Left-clicking a flagged cell does nothing.
    recordNoOp(index, 'left-clicked-flag');
  }
  refreshHoverPreview(index);
}

boardElement.addEventListener('mousedown', (event) => {
  trackPointerPosition(event);
  if (coopHandoffPending) return;
  if (coopActive()) { coopHandleMouseDown(event); return; }
  coachUnlockAudio();
  if (settings && settings.leftClickFlags) {
    if (event.button !== 0 && event.button !== 2) return;
    if (trialBlocksPlay() || boardLabActive() || playLimitBlocksStart() || boardGeneratorBlocked) return;
    if (gameState === 'won' || gameState === 'lost') return;
    if (pendingLeftChord !== null) {
      settlePendingLeftChord();
      clearPresses();
    }
    const index = cellIndexFromEvent(event);
    if (index === null) {
      if (event.button === 0 && settings.recoverEarlyChords) {
        pendingLeftChord = { logged: null, evaluation: null, reason: null };
      }
      return;
    }
    if (event.button === 0) {
      if (!cells[index].revealed) {
        tryFlagOnPress(event, index, 'ldown', { actedOnDown: true, flagGesture: true });
        return;
      }
      if (settings.actOnPress) {
        if (settings.recoverEarlyChords && chordTargets(index) === null) {
          const reason = chordUnavailableReason(index);
          const logged = traceEvent('ldown', event, index);
          logged.chordGesture = true;
          pendingLeftChord = { logged, evaluation: captureNoOpAction(index, reason), reason };
          if (reason !== 'chord-nothing-to-open') applyShortChordFlex(index);
          else clearPresses();
          return;
        }
        clearHover();
        clearPresses();
        const logged = traceEvent('ldown', event, index);
        logged.actedOnDown = true;
        logged.chordGesture = true;
        inputActionCount++;
        chordFromNumber(index, true);
        refreshHoverPreview(index);
        return;
      }
      const logged = traceEvent('ldown', event, index);
      logged.chordGesture = true;
      leftDown = true;
      chordGesture = true;
      pressAt(index);
      return;
    }
    if (settings.actOnPress) {
      const logged = traceEvent('rdown', event, index);
      logged.actedOnDown = true;
      performOpenOnlyAction(logged, index, 'right-press-refused');
      return;
    }
    const logged = traceEvent('rdown', event, index);
    logged.actsOnRelease = true;
    rightDown = true;
    pressAt(index);
    return;
  }
  if (event.button === 2) {
    rightPress(event);
    return;
  }
  if (event.button !== 0) return;
  if (trialBlocksPlay() || boardLabActive() || playLimitBlocksStart() || boardGeneratorBlocked) return;
  if (gameState === 'won' || gameState === 'lost') return;
  if (pendingLeftChord !== null) {
    settlePendingLeftChord();
    clearPresses();
  }
  const rightHeld = (event.buttons & 2) !== 0;
  // With the right button up, a chord or right press still held here ended
  // in a release the page never saw.
  if (!rightHeld) {
    settlePendingRightPress();
    chordGesture = false;
  }
  const index = cellIndexFromEvent(event);
  if (index === null) {
    if (settings && settings.recoverEarlyChords) {
      if (rightHeld) joinChordGesture();
      pendingLeftChord = { logged: null, evaluation: null, reason: null };
    }
    return;
  }
  if (settings && settings.actOnPress) {
    if (rightHeld) joinChordGesture();
    const cell = cells[index];
    const deferReason = settings.recoverEarlyChords
      ? (rightHeld
        ? (cell.revealed
          ? (chordTargets(index) === null ? chordUnavailableReason(index) : null)
          : 'chord-over-covered')
        : (cell.revealed
          ? (chordTargets(index) === null ? chordUnavailableReason(index) : null)
          : (cell.flagged ? 'left-clicked-flag' : null)))
      : null;
    if (deferReason !== null) {
      const logged = traceEvent('ldown', event, index);
      if (rightHeld) logged.chordGesture = true;
      pendingLeftChord = { logged, evaluation: captureNoOpAction(index, deferReason), reason: deferReason };
      if (cell.revealed && deferReason !== 'chord-nothing-to-open') applyShortChordFlex(index);
      else clearPresses();
      return;
    }
    const logged = traceEvent('ldown', event, index);
    logged.actedOnDown = true;
    performClassicLeftAction(logged, index, rightHeld, 'left-press-refused', true);
    return;
  }
  traceEvent('ldown', event, index);
  leftDown = true;
  if (rightHeld) joinChordGesture();
  pressAt(index);
});

boardElement.addEventListener('mouseover', (event) => {
  trackPointerPosition(event);
  if (coopActive()) { coopHandleMouseOver(event); return; }
  const index = cellIndexFromEvent(event);
  if (leftDown || rightDown) {
    if (index !== null) pressAt(index);
    return;
  }
  if (pendingLeftChord !== null) {
    if (index !== null && cells[index].revealed && cells[index].adjacent > 0) {
      applyShortChordFlex(index, true);
    } else {
      clearPresses();
    }
    return;
  }
  if (hoverPreviewActive()) refreshHoverPreview(index);
  else if (hoverPreviewState !== null) clearHover();
});

boardElement.addEventListener('mousemove', (event) => {
  if (coopActive() || leftDown || rightDown || pendingLeftChord !== null
      || pressedIndices.length > 0 || !hoverPreviewActive()) return;
  const index = cellIndexFromEvent(event);
  if (index === hoverPreviewCell) return;
  refreshHoverPreview(index);
});

boardElement.addEventListener('mouseleave', () => {
  if (coopActive()) return;
  if (!leftDown && !rightDown && pendingLeftChord === null) clearHover();
});

boardElement.addEventListener('mouseup', (event) => {
  trackPointerPosition(event);
  if (coopHandoffPending) return;
  if (coopActive()) { coopHandleMouseUp(event); return; }
  if (event.button === 2 && rightDown) {
    const index = cellIndexFromEvent(event);
    if (index === null) return;
    if (trialBlocksPlay() || boardLabActive() || playLimitBlocksStart()
        || boardGeneratorBlocked || gameState === 'won' || gameState === 'lost') return;
    const logged = traceEvent('rup', event, index);
    performOpenOnlyAction(logged, index, 'right-release-refused');
    return;
  }
  if (event.button === 2 && pendingRightPress !== null && !leftDown
      && settings && settings.recoverEarlyMineMarkings) {
    const index = cellIndexFromEvent(event);
    if (index !== null
        && !trialBlocksPlay() && !boardLabActive() && !playLimitBlocksStart()
        && !boardGeneratorBlocked && gameState !== 'won' && gameState !== 'lost'
        && !cells[index].revealed && !cells[index].flagged && !cells[index].exploded) {
      if (flagPlacementBlocked()) {
        refusePendingRightPress();
        showFlagRefused();
        return;
      }
      if (coachInterceptFlag(index)) {
        refusePendingRightPress();
        return;
      }
      const pending = pendingRightPress;
      pendingRightPress = null;
      if (pending.logged !== null) pending.logged.flagOnRelease = true;
      inputActionCount++;
      clearHover();
      clearPresses();
      const logged = traceEvent('rup', event, index);
      logged.flagGesture = true;
      flagCell(index);
      refreshHoverPreview(index);
      return;
    }
    return;
  }
  if (event.button === 0 && pendingLeftChord !== null
      && settings && settings.recoverEarlyChords) {
    const index = cellIndexFromEvent(event);
    if (index !== null
        && !trialBlocksPlay() && !boardLabActive() && !playLimitBlocksStart()
        && !boardGeneratorBlocked && gameState === 'playing'
        && cells[index].revealed && chordTargets(index) !== null) {
      const pending = pendingLeftChord;
      pendingLeftChord = null;
      if (pending.logged !== null) pending.logged.chordOnRelease = true;
      clearHover();
      clearPresses();
      const logged = traceEvent('lup', event, index);
      logged.chordGesture = true;
      logged.chordOnRelease = true;
      inputActionCount++;
      chord(index);
      refreshHoverPreview(index);
      return;
    }
    return;
  }
  if (event.button !== 0 || !leftDown) return;
  const index = cellIndexFromEvent(event);
  if (index === null) return;
  if (trialBlocksPlay() || boardLabActive() || playLimitBlocksStart()
      || boardGeneratorBlocked || gameState === 'won' || gameState === 'lost') return;
  // Logged before acting so a game-ending click is inside its own trace.
  const logged = traceEvent('lup', event, index);
  performClassicLeftAction(logged, index, chordGesture, 'left-release-refused');
});

document.addEventListener('mouseup', (event) => {
  trackPointerPosition(event);
  if (coopActive()) { coopHandleDocumentMouseUp(event); return; }
  if (event.button === 2) {
    if (rightDown) {
      if (tracing() && cellIndexFromEvent(event) === null) {
        traceEvent('rup', event, null);
      }
      rightDown = false;
      clearPresses();
      refreshHoverPreview(cellIndexFromEvent(event));
      return;
    }
    settlePendingRightPress();
    if (!leftDown) {
      chordGesture = false;
      clearPresses();
      refreshHoverPreview(cellIndexFromEvent(event));
    }
    return;
  }
  if (event.button !== 0) return;
  // Releases on a cell were already logged by the board handler above
  // (it runs first on the bubble path); this catches the rest — a press
  // dragged off the cells and released, still a real input event.
  if (leftDown && tracing() && cellIndexFromEvent(event) === null) {
    traceEvent('lup', event, null);
  }
  const hadPendingFlex = pendingLeftChord !== null && shortChordFlexShownAt > 0;
  settlePendingLeftChord();
  leftDown = false;
  // Still holding right in classic mode: the next left press chords again.
  chordGesture = !(settings && settings.leftClickFlags) && chordGesture && (event.buttons & 2) !== 0;
  if (hadPendingFlex) {
    finishShortChordFlex(cellIndexFromEvent(event));
  } else if (shortChordFlexTimer === null) {
    clearPresses();
    refreshHoverPreview(cellIndexFromEvent(event));
  }
});

document.addEventListener('mousemove', (event) => {
  trackPointerPosition(event);
  if (coopActive()) { coopHandleMouseMove(event); return; }
  if (tracing()) traceMove(event);
  coopHandleSoloMouseMove(event);
});

// The right press already acted; the browser menu never opens on the board.
// (Browsers fire contextmenu on the press on Linux and macOS and on the release
// on Windows, which is why flagging does not wait for it.)
boardElement.addEventListener('contextmenu', (event) => {
  event.preventDefault();
});

// Swallow near misses around the board so an imprecise flag click does not
// open the browser menu. Right-clicks elsewhere on the page remain normal.
document.addEventListener('contextmenu', (event) => {
  const buffer = 20;
  const rect = boardElement.getBoundingClientRect();
  const nearBoard = event.clientX >= rect.left - buffer
    && event.clientX <= rect.right + buffer
    && event.clientY >= rect.top - buffer
    && event.clientY <= rect.bottom + buffer;
  if (nearBoard) event.preventDefault();
});

// The board can shift under the viewport coordinate system; every such
// change gets a fresh layout event so samples stay mappable to cells.
document.addEventListener('scroll', () => {
  placeBoardPositionPanel();
  if (tracing()) recordLayout();
});
window.addEventListener('resize', () => {
  syncBoardLayout();
  if (tracing()) recordLayout();
});

function requestNewGame() {
  if (document.documentElement.classList.contains('game-booting')) return;
  if (coopActive()) { coopHandleRestart(); return; }
  if (trialPhase() === 'lobby' || trialPhase() === 'review') return;
  if (trialIsActive() && trialPresentation !== null
      && gameState !== 'won' && gameState !== 'lost') {
    const before = trialProgressOf(trialSession);
    Trial.skipPresentation(trialSession);
    saveTrialStep(before);
    trialPresentation = null;
    if (trialSession.nextIndex >= Trial.gameCount(trialSession)) {
      endTrial('completed');
      renderTrialChrome();
      return;
    }
  }
  newGame();
}

// Anywhere on the top panel (face button included, since it bubbles) restarts.
document.getElementById('top-panel').addEventListener('click', requestNewGame);
document.getElementById('trial-start-btn').addEventListener('click', startTrial);

// A focused link is not excluded: Space never activates a link, its default
// only scrolls the page, and a difficulty tab keeps focus after its click.
document.addEventListener('keydown', (event) => {
  if (event.key === 'Control') {
    if (!settings || !settings.ctrlChord || event.repeat || event.altKey || event.metaKey) return;
    if (document.documentElement.classList.contains('game-booting')) return;
    if (event.target && typeof event.target.closest === 'function'
        && event.target.closest('input, textarea, select, [contenteditable]')) return;
    if (coopHandoffPending) return;
    const index = hoveredBoardCell();
    if (index === null) return;
    if (coopActive()) {
      if (!coopIsActivePlayer() || gameState !== 'playing' || coopSelfLockedOut()) return;
      if (cells[index].revealed && chordTargets(index) !== null) {
        if (coopSend({ type: 'chord', index, seenSeq: coopRoom.board.seq, gameNumber: coopRoom.board.gameNumber })) {
          coopHoldPressedUntilReply();
        }
      }
      return;
    }
    if (trialBlocksPlay() || boardLabActive() || playLimitBlocksStart() || boardGeneratorBlocked) return;
    if (gameState === 'won' || gameState === 'lost') return;
    if (gameState === 'ready' && !cells[index].revealed) return;
    settlePendingRightPress();
    settlePendingLeftChord();
    clearHover();
    clearPresses();
    traceKeyChordEvent(event, index, lastPointerClientX, lastPointerClientY);
    inputActionCount++;
    if (cells[index].revealed) chordFromNumber(index, true);
    else recordNoOp(index, 'chord-over-covered');
    refreshHoverPreview(index);
    return;
  }
  if (event.code !== 'Space' || ['INPUT', 'TEXTAREA', 'BUTTON'].includes(event.target.tagName)) return;
  event.preventDefault();
  requestNewGame();
});

//-------GAME CHOICE (size tabs, play mode menu, generator menu, custom board) AND THE SCORES BUTTON-------

function syncModeOptionsVisibility() {
  modeOptions.hidden = customForm.hidden
    && generatorPlayControls.hidden
    && document.getElementById('trial-progress').hidden
    && document.getElementById('trial-notice').hidden
    && document.getElementById('pregen-progress').hidden
    && document.getElementById('endgame-drill-info').hidden;
}

// Board size (`Beginner`, `Intermediate`, `Expert`, `Custom`), play mode
// (`Normal` by default), and Generator (`Default` by default) are chosen
// independently in `#difficulty-tabs`. `#mode-options` appears only when
// Custom dimensions, non-default generator play controls, or a mode progress
// readout needs space above the board.
function syncGameChoice() {
  const custom = settings.difficulty === 'custom';
  for (const tab of difficultyTabs.querySelectorAll('a')) {
    tab.classList.toggle('active', tab.dataset.difficulty === settings.difficulty);
  }
  playModeSelect.value = settings.playMode;
  playModeSelect.classList.toggle('active', settings.playMode !== 'standard');
  const description = PLAY_MODES.find((mode) => mode.id === settings.playMode).description;
  if (description === undefined) playModeSelect.removeAttribute('title');
  else playModeSelect.title = description;
  const genApplies = generatorAppliesToMode(settings.playMode);
  boardGeneratorChoice.hidden = !genApplies;
  boardGeneratorSelect.value = settings.boardGenerator;
  boardGeneratorSelect.classList.toggle('active', settings.boardGenerator !== BoardGenerators.DEFAULT_ID);
  boardGeneratorSelect.title = BoardGenerators.byId(settings.boardGenerator).describe;
  customForm.hidden = !custom;
  syncModeOptionsVisibility();
}

// Every game choice goes through here. Leaving a mode ends what it holds (an
// active trial, the pregen batch) before the next board deals.
function chooseGame(difficulty, playMode) {
  if (playMode !== settings.playMode) {
    if (settings.playMode === 'coop') coopExitMode();
    if (playMode === 'board-lab' && settings.playMode !== 'board-lab'
        && generatorAppliesToMode(settings.playMode)) {
      lastPlayableMode = settings.playMode;
    } else if (playMode !== 'board-lab' && generatorAppliesToMode(playMode)) {
      lastPlayableMode = playMode;
    }
    if (Trial.isPlayMode(settings.playMode) && trialIsActive()) abandonTrial();
    if (pregenActive() || playMode === 'pregen-10-3bv-desc') pregenBatch = null;
    lastTrialReview = null;
  } else if (coopActive() && coopViewingBoard()) {
    if (coopHandleDifficultyChoice(difficulty)) return;
  }
  if (playMode === 'coop') {
    coopEnterLobby(difficulty);
    return;
  }
  updateSettings({ difficulty, playMode });
  config = boardFromPreferences();
  syncGameChoice();
  newGame();
}

generatorTuneBtn.addEventListener('click', () => {
  updateSettings({ panels: { ...settings.panels, generatorParams: !settings.panels.generatorParams } });
  syncLabChrome();
  syncBoardLayout();
});

generatorLabBtn.addEventListener('click', () => chooseGame(settings.difficulty, 'board-lab'));

for (const tab of difficultyTabs.querySelectorAll('a')) {
  tab.addEventListener('click', (event) => {
    event.preventDefault();
    chooseGame(tab.dataset.difficulty, settings.playMode);
  });
}

document.getElementById('see-scores-btn').addEventListener('click', showScoresForCurrentMode);

customForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const width = Math.max(8, Math.min(100, Number(document.getElementById('custom-width').value)));
  const height = Math.max(1, Math.min(100, Number(document.getElementById('custom-height').value)));
  // Classic winmine constraint: mines fit with at least a 3x3 opening's worth of space.
  const maxMines = Math.max(1, (width - 1) * (height - 1));
  const mines = Math.max(1, Math.min(maxMines, Number(document.getElementById('custom-mines').value)));
  document.getElementById('custom-width').value = width;
  document.getElementById('custom-height').value = height;
  document.getElementById('custom-mines').value = mines;
  if (coopActive()) {
    coopHandleCustomSubmit({ width, height, mines });
    return;
  }
  config = { width, height, mines };
  rememberCustomBoard();
  newGame();
});
