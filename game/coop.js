'use strict';

// Shared Co-op mode on the game page: main-page Open games discovery, seamless
// live solo handoff, room lock & kick controls, WebSocket room sync,
// intent-based input forwarding, live teammate cursors, action highlights,
// and team/per-player room results.

const coopBar = document.getElementById('coop-bar');
const coopLobby = document.getElementById('coop-lobby');
const coopLiveRoomsEl = document.getElementById('coop-live-rooms');

const COOP_CODE_RE = /^[A-Z2-9]{4}$/;
const COOP_CURSOR_INTERVAL_MS = 33;
const COOP_PULSE_DURATION_MS = 380;
const COOP_RESTART_CONFIRM_MS = 2500;
const COOP_HANDOFF_TIMEOUT_MS = 4000;
const COOP_LOCKOUT_TICK_MS = 200;
const COOP_PRESENCE_CHANNEL = 'minesweeper-coop-presence';
const COOP_CURSOR_SVG = '<svg viewBox="0 0 14 16" aria-hidden="true"><path d="M1 1 L1 14 L4.6 10.6 L7.6 15 L9.4 13.8 L6.4 9.5 L11.5 9.2 Z" stroke="#000000" stroke-width="1.1" stroke-linejoin="round" fill="currentColor"/></svg>';

// Equal to coop-server.js COOP_PROTOCOL_VERSION (tests/coop-server-test.js).
const COOP_PROTOCOL_VERSION = 3;
const COOP_MISMATCH_SERVER_NEWER = 'The co-op server was updated. Reload the page to play co-op.';
const COOP_MISMATCH_PAGE_NEWER = 'This page is newer than the co-op server, which is still being updated. Reload the page in a minute.';

let coopServerState = 'idle'; // idle | checking | ready | unavailable | mismatch (page and server versions differ)
let coopServerError = '';
// Bumped by each info request and by entering the mismatch state, so a
// reply that arrives after either is dropped instead of overwriting it.
let coopInfoRequest = 0;
let coopServerInfo = null;
let coopSocket = null;
let coopSocketConnected = false;
// Why the last socket closed without the page closing it ('' while none);
// the lobby keeps it on screen with Reconnect until the next attempt.
let coopSocketFailure = '';
// A leave is unanswered: the room and watch messages before the server's
// 'left' belong to the membership the page ended.
let coopAwaitingLeft = false;
// The room or game whose board the page still shows after its socket
// dropped, until the server seats or refuses the page again; no move is
// sent for a seat the page may no longer have.
let coopRejoinCode = null;
let coopRoom = null;
let coopSoloWatch = null;       // { code, hostName, selfId, config, generator, guardianAngel, observers, view }
let coopLanUrls = [];
let coopLiveRooms = [];
let coopSelfPresenceCode = null;
// Only one open tab per browser publishes solo presence to Open games: the
// active tab claims the slot over BroadcastChannel and background tabs
// withdraw theirs so open tabs never double-list one player.
const coopPresenceChannel = new BroadcastChannel(COOP_PRESENCE_CHANNEL);
const coopTabId = Array.from(crypto.getRandomValues(new Uint32Array(2)), (n) => n.toString(36)).join('-');
let coopPresenceOwner = typeof document === 'undefined' || document.visibilityState !== 'hidden';
let coopOwnClaimTs = 0;
let coopLastClaimTs = 0;
let coopSoloObservers = [];     // observers currently watching our solo game
let coopSoloGameSeq = 1;
let coopLastSoloHitMines = [];
let coopLastSoloPresenceSpec = '';
let coopPlayerMap = new Map();  // playerId -> player
let coopCursors = new Map();    // playerId -> { el, label, col, row, inside }
let coopCursorLayer = null;
let coopPulseTimers = new Map();
let coopTimerInterval = null;
let coopTimerAnchor = 0;
let coopLockouts = new Map();   // playerId -> { expiresAtPerfMs, cell, action }
let coopLockoutTimer = null;
let coopExplodedCount = 0;
let coopPendingJoinCode = null;
let coopPendingObserveCode = null;
let coopAutoJoinSingleRoom = false;
let coopSoloReturn = null;
let coopPendingAction = null; // { type: 'create'|'join'|'observe', code? }
let coopJoiningCode = null;
let coopObservingCode = null;
let coopPendingInvite = null; // { code, fromName, fromId, accepting }
let coopHandoffPending = false;
let coopHandoffTimer = null;
let coopSoloPresenceTimer = null;
let coopSoloPresenceDelay = Infinity;
let coopMainNotice = '';
let coopMainNoticeIsError = false;
let coopInFlightPressQueue = [];
let coopLobbyMessage = '';
let coopLiveMessage = '';
let coopLiveIsError = false;
let coopLiveTimer = null;
let coopRestartArmedUntil = 0;
let coopRestartArmTimer = null;
let coopTouchMode = 'open'; // open | flag
let coopLastPointerType = 'mouse';
let coopShowTouchControls = false;
let coopCustomEditing = false;
let coopInspectedGameNumber = null;

let coopLastCursorSentAt = 0;
let coopLastCursorState = { inside: false, col: 0, row: 0 };
let coopPendingCursor = null;
let coopCursorTrailingTimer = null;

function coopNormalizeCode(raw) {
  if (typeof raw !== 'string') return null;
  const code = raw.trim().toUpperCase();
  return COOP_CODE_RE.test(code) ? code : null;
}

function coopIsLanHost() {
  if (typeof location === 'undefined') return false;
  let host = (location.hostname || '').toLowerCase();
  if (!host) return false;
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1') return false;
  const ipv4 = host.split('.');
  if (ipv4.length === 4 && ipv4.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255)) {
    const a = Number(ipv4[0]);
    const b = Number(ipv4[1]);
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    return false;
  }
  if (/^(?:fc|fd)[0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host)) return true;
  if (host.endsWith('.local') || host.endsWith('.lan')) return true;
  return false;
}

function coopRememberSoloReturn() {
  if (coopSoloReturn !== null || coopActive()) return;
  coopSoloReturn = {
    playMode: settings.playMode,
    difficulty: settings.difficulty,
    customBoard: { ...settings.customBoard },
    customBoardDraft: { ...settings.customBoardDraft },
    boardGenerator: settings.boardGenerator,
  };
}

function coopRestoreSoloState() {
  if (coopSoloReturn === null) return null;
  const saved = coopSoloReturn;
  coopSoloReturn = null;
  settings.customBoard = { ...saved.customBoard };
  settings.customBoardDraft = { ...saved.customBoardDraft };
  settings.boardGenerator = saved.boardGenerator;
  document.getElementById('custom-width').value = settings.customBoardDraft.width;
  document.getElementById('custom-height').value = settings.customBoardDraft.height;
  document.getElementById('custom-mines').value = settings.customBoardDraft.mines;
  return { playMode: saved.playMode, difficulty: saved.difficulty };
}

function coopPersistSettingPatch(patch) {
  if (coopSoloReturn === null) {
    updateSettings(patch);
  } else {
    const cloned = structuredClone(patch);
    const validated = settingsFrom({ ...settings, ...cloned });
    for (const field of Object.keys(patch)) settings[field] = validated[field];
    // Storage keeps the solo board choices while a co-op board is on screen.
    saveSettingsFields(settingsFrom({ ...settings, ...coopSoloReturn }));
  }
  if ('coopStatus' in patch || 'coopName' in patch) coopBroadcastPrefs();
}

function coopDetectUrlJoin() {
  if (typeof location === 'undefined' || typeof URLSearchParams === 'undefined') return null;
  const params = new URLSearchParams(location.search);
  if (params.has('replay')) return null;
  const observeCode = coopNormalizeCode(params.get('observe'));
  const code = coopNormalizeCode(params.get('coop'));
  const onLanHost = coopIsLanHost();
  if (code !== null) {
    coopPendingJoinCode = code;
    coopPendingObserveCode = null;
    coopAutoJoinSingleRoom = false;
  } else if (observeCode !== null) {
    coopPendingObserveCode = observeCode;
    coopPendingJoinCode = null;
    coopAutoJoinSingleRoom = false;
  } else if (onLanHost) {
    coopAutoJoinSingleRoom = true;
  } else {
    return null;
  }
  const targetCode = code || observeCode;
  if (!onLanHost && targetCode !== null) coopRememberSoloReturn();
  settings.playMode = 'coop';
  return targetCode;
}

function coopUpdateUrlCode(code, observing = false) {
  if (typeof history === 'undefined' || typeof window === 'undefined' || !window.history || !window.history.replaceState) return;
  const url = new URL(location.href);
  if (url.searchParams.has('replay')) return;
  if (code) {
    url.searchParams.delete(observing ? 'coop' : 'observe');
    url.searchParams.set(observing ? 'observe' : 'coop', code);
  } else {
    url.searchParams.delete('coop');
    url.searchParams.delete('observe');
  }
  window.history.replaceState(null, '', url.pathname + url.search + url.hash);
}

function coopInRoom() {
  return coopActive() && coopRoom !== null;
}

function coopObservingSolo() {
  return coopActive() && coopSoloWatch !== null;
}

function coopViewingBoard() {
  return coopActive() && (coopRoom !== null || coopSoloWatch !== null);
}

function coopIsObserver() {
  if (!coopActive()) return false;
  if (coopSoloWatch !== null) return true;
  return coopRoom !== null && coopRoom.selfRole === 'observer';
}

function coopIsActivePlayer() {
  return coopActive() && coopRoom !== null && coopRoom.selfRole !== 'observer' && coopRejoinCode === null;
}

function coopAllowsOthersToJoin() {
  return settings !== null && settings.coopStatus === 'open';
}

function coopCanConfigureRoom() {
  if (coopIsObserver() || coopRoom === null) return false;
  return coopRoom.selfId === coopRoom.hostId || coopRoom.board.state !== 'playing';
}

function coopRoomGuardianAngel() {
  if (coopRoom !== null) return coopRoom.guardianAngel;
  if (coopSoloWatch !== null) return coopSoloWatch.guardianAngel;
  return settings.guardianAngel;
}

function coopShareUrlForRoom(code) {
  const base = coopLanUrls.length > 0 ? coopLanUrls[0] : (location.origin + '/');
  const url = new URL(location.pathname || '/', base);
  url.searchParams.set('coop', code);
  return url.toString();
}

function coopStopTimer() {
  if (coopTimerInterval !== null) {
    clearInterval(coopTimerInterval);
    coopTimerInterval = null;
  }
}

function coopStartTimer(initialElapsedMs) {
  coopStopTimer();
  coopTimerAnchor = performance.now() - Math.max(0, initialElapsedMs || 0);
  const tick = () => {
    const seconds = Math.floor(Math.max(0, performance.now() - coopTimerAnchor) / 1000);
    setLcd(timerDisplay, Math.min(TIMER_CAP_SECONDS, seconds));
  };
  tick();
  coopTimerInterval = setInterval(tick, 200);
}

function coopStopLockoutTimer() {
  if (coopLockoutTimer !== null) {
    clearInterval(coopLockoutTimer);
    coopLockoutTimer = null;
  }
  coopLockouts.clear();
}

function coopLockoutRemainingMs(playerId, nowPerf = performance.now()) {
  const entry = coopLockouts.get(playerId);
  if (!entry) return 0;
  return entry.expiresAtPerfMs > nowPerf ? entry.expiresAtPerfMs - nowPerf : 0;
}

function coopSelfLockoutRemainingSec() {
  if (!coopIsActivePlayer() || gameState !== 'playing') return 0;
  const rem = coopLockoutRemainingMs(coopRoom.selfId);
  return rem > 0 ? Math.max(1, Math.ceil(rem / 1000)) : 0;
}

function coopSelfLockedOut() {
  return coopSelfLockoutRemainingSec() > 0;
}

function coopSyncBoardStateClasses() {
  if (typeof boardElement === 'undefined' || !boardElement) return;
  boardElement.classList.toggle('coop-board-observing', coopIsObserver());
  boardElement.classList.toggle('coop-board-locked', coopSelfLockedOut());
}

function coopUpdateLockoutDomOnly() {
  const nowPerf = performance.now();
  const expiredIds = [];
  for (const [id, entry] of coopLockouts) {
    if (nowPerf >= entry.expiresAtPerfMs || (coopRoom && !coopPlayerMap.has(id))) {
      expiredIds.push(id);
    }
  }
  const selfWasLocked = Boolean(coopRoom && expiredIds.includes(coopRoom.selfId));
  for (const id of expiredIds) coopLockouts.delete(id);

  coopSyncBoardStateClasses();
  if (coopInRoom() && coopRoom.selfRole !== 'observer') {
    if (coopSelfLockedOut()) setFace('dead');
    else if (gameState === 'playing') setFace('smile');
  }

  if (coopLockouts.size === 0 && coopLockoutTimer !== null) {
    clearInterval(coopLockoutTimer);
    coopLockoutTimer = null;
  }
  if (selfWasLocked && gameState === 'playing') {
    coopSetLiveStatus('Lockout over \u2014 you can play again.', false, 2500);
    return;
  }
  if (expiredIds.length > 0) {
    coopRenderBar();
    return;
  }

  const roster = document.getElementById('coop-roster');
  if (roster) {
    for (const chip of roster.querySelectorAll('.coop-player-chip[data-player-id]')) {
      const pid = chip.dataset.playerId;
      const rem = coopLockoutRemainingMs(pid, nowPerf);
      const badge = chip.querySelector('.coop-lockout-badge');
      if (rem > 0) {
        chip.classList.add('coop-player-locked');
        const text = ` \u00b7 locked ${Math.max(1, Math.ceil(rem / 1000))}s`;
        if (badge && badge.textContent !== text) badge.textContent = text;
      } else {
        chip.classList.remove('coop-player-locked');
        if (badge && badge.textContent !== '') badge.textContent = '';
      }
    }
  }
  const live = document.getElementById('coop-live-status');
  if (live && coopSocketConnected && coopSelfLockedOut()) {
    const msg = `Locked out after hitting a mine \u2014 ${coopSelfLockoutRemainingSec()}s left`;
    if (live.textContent !== msg) {
      live.className = 'coop-status-error';
      live.textContent = msg;
    }
  }
}

function coopSyncLockouts(list) {
  if (!Array.isArray(list) || list.length === 0 || gameState !== 'playing') {
    coopStopLockoutTimer();
    coopSyncBoardStateClasses();
    if (coopInRoom() && coopRoom.selfRole !== 'observer' && gameState === 'playing') setFace('smile');
    return;
  }
  const nowPerf = performance.now();
  coopLockouts.clear();
  for (const item of list) {
    if (!item || typeof item.playerId !== 'string') continue;
    const rem = typeof item.remainingMs === 'number' && item.remainingMs > 0 ? item.remainingMs : 0;
    if (rem <= 0) continue;
    coopLockouts.set(item.playerId, {
      expiresAtPerfMs: nowPerf + rem,
      cell: item.cell,
      action: item.action,
    });
  }
  if (coopLockouts.size === 0) {
    coopStopLockoutTimer();
    coopSyncBoardStateClasses();
    if (coopInRoom() && coopRoom.selfRole !== 'observer' && gameState === 'playing') setFace('smile');
    return;
  }
  if (coopLockoutTimer === null) {
    coopLockoutTimer = setInterval(coopUpdateLockoutDomOnly, COOP_LOCKOUT_TICK_MS);
  }
  coopSyncBoardStateClasses();
  if (coopInRoom() && coopRoom.selfRole !== 'observer') {
    setFace(coopSelfLockedOut() ? 'dead' : 'smile');
  }
}

function coopClearRestartArm() {
  coopRestartArmedUntil = 0;
  if (coopRestartArmTimer !== null) {
    clearTimeout(coopRestartArmTimer);
    coopRestartArmTimer = null;
  }
}

function coopSetLiveStatus(text, isError = false, autoClearMs = 0) {
  coopLiveMessage = text;
  coopLiveIsError = isError;
  if (coopLiveTimer !== null) {
    clearTimeout(coopLiveTimer);
    coopLiveTimer = null;
  }
  if (autoClearMs > 0 && text !== '') {
    coopLiveTimer = setTimeout(() => {
      coopLiveTimer = null;
      coopLiveMessage = '';
      coopLiveIsError = false;
      coopRenderBar();
    }, autoClearMs);
  }
  coopRenderBar();
}

function coopResetGameShell() {
  coopStopTimer();
  coopStopLockoutTimer();
  coopClearRestartArm();
  coopExplodedCount = 0;
  coopInspectedGameNumber = null;
  for (const timer of coopPulseTimers.values()) clearTimeout(timer);
  coopPulseTimers.clear();
  coopInFlightPressQueue = [];
  coopCursors.clear();
  coopCursorLayer = null;
  clearInterval(timerInterval);
  timerInterval = null;
  trace = null;
  renderedResult = null;
  if (typeof resultViewRevision === 'number') resultViewRevision++;
  finalMotion = null;
  lastLiveMetrics = null;
  renderMotionStats();
  duringGameSourceId = null;
  pathCanvas = null;
  replayFinishedCells = null;
  stopReplayPlayback();
  replayPointer = null;
  replayPressedCells = [];
  replayEnabled = false;
  replayStep = 0;
  replayTimeMs = 0;
  replayPreviewReturnTime = null;
  cancelReplayPrecompute();
  replaySolverCache.clear();
  lastPathState = null;
  hidePathTooltip();
  renderPathView();
  guardianAngelDetails = [];
  showGuardianAngelSurvivals(0);
  resultSummary.textContent = '';
  clearResultStats();
  resultAnalysis.textContent = '';
  resultRanks.textContent = '';
  resultRanks.removeAttribute('aria-busy');
  leftDown = false;
  chordGesture = false;
  pendingRightPress = null;
  pressedIndices = [];
  coopSyncBoardStateClasses();
}

function coopHoldPressedUntilReply() {
  if (pressedIndices.length === 0) return;
  coopInFlightPressQueue.push(pressedIndices.slice());
  pressedIndices = [];
}

function coopCellStillPressed(index) {
  if (pressedIndices.includes(index)) return true;
  for (const batch of coopInFlightPressQueue) {
    if (batch.includes(index)) return true;
  }
  return false;
}

function coopReleaseOneInFlightPress() {
  if (coopInFlightPressQueue.length === 0) return;
  const batch = coopInFlightPressQueue.shift();
  if (gameState === 'lost') return;
  for (const idx of batch) {
    if (idx < cells.length && !cells[idx].revealed && !coopCellStillPressed(idx)) {
      updateCell(idx);
    }
  }
}

function coopClearAllInFlightPresses(restore = true) {
  if (coopInFlightPressQueue.length === 0) return;
  const batches = coopInFlightPressQueue;
  coopInFlightPressQueue = [];
  if (!restore || gameState === 'lost') return;
  for (const batch of batches) {
    for (const idx of batch) {
      if (idx < cells.length && !cells[idx].revealed && !coopCellStillPressed(idx)) {
        updateCell(idx);
      }
    }
  }
}

function coopFlashCell(index, color) {
  const el = cellElements[index];
  if (el === undefined) return;
  const prev = coopPulseTimers.get(index);
  if (prev !== undefined) clearTimeout(prev);
  el.style.setProperty('--coop-actor-color', color || '#1976d2');
  el.classList.add('coop-pulse');
  const timer = setTimeout(() => {
    coopPulseTimers.delete(index);
    const node = cellElements[index];
    if (node !== undefined) {
      node.classList.remove('coop-pulse');
      node.style.removeProperty('--coop-actor-color');
    }
  }, COOP_PULSE_DURATION_MS);
  coopPulseTimers.set(index, timer);
}

function coopSyncBoardVisibility() {
  const viewing = coopViewingBoard();
  const hide = coopActive() && !viewing;
  document.getElementById('game-frame').hidden = hide;
  gameArea.classList.toggle('coop-no-board', hide);
  document.body.classList.toggle('coop-offboard', hide);
  coopLobby.hidden = !hide;
  coopBar.hidden = !viewing;
  coopSyncBoardStateClasses();
  coopRenderLiveRooms();
}

function coopSyncConfigUI(room) {
  const match = Object.entries(DIFFICULTIES).find(([, d]) =>
    d.width === room.config.width && d.height === room.config.height && d.mines === room.config.mines);
  const targetDiff = match ? match[0] : 'custom';
  if (!coopCustomEditing && settings.difficulty !== targetDiff) {
    settings.difficulty = targetDiff;
    if (targetDiff === 'custom') {
      settings.customBoard = { ...room.config };
      settings.customBoardDraft = {
        width: String(room.config.width),
        height: String(room.config.height),
        mines: String(room.config.mines),
      };
      document.getElementById('custom-width').value = settings.customBoardDraft.width;
      document.getElementById('custom-height').value = settings.customBoardDraft.height;
      document.getElementById('custom-mines').value = settings.customBoardDraft.mines;
    }
  }
  config = { ...room.config };
  if (room.generator && settings.boardGenerator !== room.generator.id) {
    settings.boardGenerator = room.generator.id;
  }
  if (room.generator && room.generator.id !== BoardGenerators.DEFAULT_ID) {
    settings.boardGeneratorParams[room.generator.id] = { ...room.generator.params };
  }
  gameGenerator = {
    id: room.generator.id,
    params: BoardGenerators.paramsFrom(room.generator.id, room.generator.params),
  };
  syncGameChoice();
  syncLabChrome();
}

function coopBuildBoardGrid(width, height) {
  const size = width * height;
  cells = [];
  for (let i = 0; i < size; i++) {
    cells.push({ mine: false, revealed: false, flagged: false, exploded: false, adjacent: 0 });
  }
  document.documentElement.style.setProperty('--board-width', width);
  boardElement.textContent = '';
  cellElements = [];
  for (let i = 0; i < size; i++) {
    const el = document.createElement('div');
    el.className = 'cell hidden';
    el.dataset.index = i;
    boardElement.appendChild(el);
    cellElements.push(el);
  }
  coopCursorLayer = document.createElement('div');
  coopCursorLayer.id = 'coop-cursors';
  coopCursorLayer.setAttribute('aria-hidden', 'true');
  boardElement.appendChild(coopCursorLayer);
  coopCursors.clear();
  coopPulseTimers.clear();
  leftDown = false;
  chordGesture = false;
  pendingRightPress = null;
  pressedIndices = [];
}

function coopEnsureCursorLayer() {
  if (coopCursorLayer === null || !coopCursorLayer.isConnected) {
    coopCursorLayer = document.createElement('div');
    coopCursorLayer.id = 'coop-cursors';
    coopCursorLayer.setAttribute('aria-hidden', 'true');
    boardElement.appendChild(coopCursorLayer);
    coopCursors.clear();
  }
}

function coopPositionCursor(entry) {
  if (!entry.inside || config.width <= 0) {
    entry.el.hidden = true;
    return;
  }
  const cellPx = boardElement.clientWidth > 0 ? boardElement.clientWidth / config.width : settings.cellSize;
  const x = entry.col * cellPx;
  const y = entry.row * cellPx;
  entry.el.hidden = false;
  entry.el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
}

function coopRepositionAllCursors() {
  for (const entry of coopCursors.values()) coopPositionCursor(entry);
}

function coopApplyRemoteCursor(msg) {
  if (!coopViewingBoard()) return;
  if (coopRoom !== null && msg.playerId === coopRoom.selfId) return;
  coopEnsureCursorLayer();
  let entry = coopCursors.get(msg.playerId);
  if (!entry) {
    const el = document.createElement('div');
    el.className = 'coop-cursor';
    el.style.color = msg.color || '#1976d2';
    const icon = document.createElement('span');
    icon.innerHTML = COOP_CURSOR_SVG;
    const label = document.createElement('span');
    label.className = 'coop-cursor-label';
    label.textContent = msg.name;
    el.append(icon, label);
    coopCursorLayer.appendChild(el);
    entry = { el, label, col: 0, row: 0, inside: false };
    coopCursors.set(msg.playerId, entry);
  }
  entry.el.style.color = msg.color || '#1976d2';
  entry.label.textContent = msg.name;
  entry.col = msg.col;
  entry.row = msg.row;
  entry.inside = Boolean(msg.inside);
  coopPositionCursor(entry);
}

function coopPruneMissingCursors() {
  for (const [id, entry] of coopCursors) {
    if (coopObservingSolo() && id === 'solo-host') {
      if (coopSoloWatch && entry.label.textContent !== coopSoloWatch.hostName) {
        entry.label.textContent = coopSoloWatch.hostName;
      }
      continue;
    }
    if (!coopPlayerMap.has(id) || id === coopRoom?.selfId) {
      entry.el.remove();
      coopCursors.delete(id);
    } else {
      const p = coopPlayerMap.get(id);
      entry.el.style.color = p.color;
      entry.label.textContent = p.name;
    }
  }
}

function coopApplyFinishedBoard(finalMines, hitMines) {
  const mine = mineSvg(settings.mineStyle);
  const wrongFlag = wrongFlagSvg(settings.mineStyle);
  const hitSet = new Set(hitMines || []);
  for (let i = 0; i < cells.length; i++) {
    cells[i].mine = Boolean(finalMines[i]);
    const el = cellElements[i];
    if (hitSet.has(i) || cells[i].exploded) {
      cells[i].exploded = true;
      el.className = 'cell revealed mine-hit';
      el.innerHTML = mine;
    } else if (cells[i].mine && !cells[i].flagged) {
      el.className = 'cell revealed';
      el.innerHTML = mine;
    } else if (!cells[i].mine && cells[i].flagged) {
      el.className = 'cell revealed';
      el.innerHTML = wrongFlag;
    }
  }
}

function coopRebuildPlayerMap() {
  coopPlayerMap.clear();
  if (coopRoom === null) return;
  for (const p of coopRoom.players) coopPlayerMap.set(p.id, p);
  coopPruneMissingCursors();
}

function coopBoardLabel(width, height, mines, generator) {
  const name = difficultyNameOf({ width, height, mines });
  const base = name !== undefined
    ? name[0].toUpperCase() + name.slice(1) + ` (${width}\u00d7${height}, ${mines})`
    : `${width}\u00d7${height} (${mines} mines)`;
  if (generator && generator.id !== BoardGenerators.DEFAULT_ID) {
    return base + ' \u00b7 ' + BoardGenerators.displayLabel(generator);
  }
  return base;
}

function coopNumTd(text) {
  const td = document.createElement('td');
  td.className = 'num';
  td.textContent = String(text);
  return td;
}

function coopFormatBvs(bv3, ms) {
  return ms > 0 ? (bv3 / (ms / 1000)).toFixed(2) : '\u2014';
}

function coopFormatEff(bv3, clicks) {
  return clicks > 0 ? Math.round((bv3 / clicks) * 100) + '%' : '\u2014';
}

function coopPlayerChipCell(p, selfId, suffix = '', departed = false) {
  const td = document.createElement('td');
  const chip = document.createElement('span');
  chip.className = 'coop-player-chip'
    + (p.id === selfId ? ' coop-self' : '')
    + (departed ? ' coop-player-departed' : '');
  const dot = document.createElement('span');
  dot.className = 'coop-dot';
  dot.style.setProperty('--coop-color', p.color || '#1976d2');
  chip.append(dot, p.name + suffix);
  td.appendChild(chip);
  return td;
}

function coopCreateTableShell(titleText, cols, blockId = null) {
  const wrap = document.createElement('div');
  wrap.className = 'coop-result-block';
  if (blockId) wrap.id = blockId;
  const title = document.createElement('h4');
  title.className = 'coop-result-title';
  title.textContent = titleText;
  const scroll = document.createElement('div');
  scroll.className = 'coop-table-wrap';
  const table = document.createElement('table');
  table.className = 'coop-table';
  const thead = document.createElement('thead');
  const hrow = document.createElement('tr');
  for (const [label, num, tip] of cols) {
    const th = document.createElement('th');
    th.textContent = label;
    if (num) th.className = 'num';
    if (tip) th.title = tip;
    hrow.appendChild(th);
  }
  thead.appendChild(hrow);
  table.appendChild(thead);
  scroll.appendChild(table);
  wrap.append(title, scroll);
  return { wrap, table };
}

function coopAppendFooterRow(table, values) {
  const tfoot = document.createElement('tfoot');
  const tr = document.createElement('tr');
  tr.className = 'coop-total-row';
  const th = document.createElement('th');
  th.textContent = 'Team';
  tr.appendChild(th);
  for (const v of values) tr.appendChild(coopNumTd(v));
  tfoot.appendChild(tr);
  table.appendChild(tfoot);
}

function coopBuildLivePlayersTable() {
  const board = coopRoom.board;
  const departed = Array.isArray(board.departedPlayers) ? board.departedPlayers : [];
  const activeIds = new Set(coopRoom.players.map((p) => p.id));
  const list = [
    ...coopRoom.players.map((p) => ({
      id: p.id,
      name: p.name,
      color: p.color,
      departed: false,
      stats: p.gameStats,
    })),
    ...departed
      .filter((p) => !activeIds.has(p.id))
      .map((p) => ({
        id: p.id,
        name: p.name,
        color: p.color,
        departed: true,
        stats: p.gameStats,
      })),
  ].sort((a, b) =>
    b.stats.openedSafe - a.stats.openedSafe || b.stats.clicks - a.stats.clicks || a.name.localeCompare(b.name));

  let teamClicks = 0;
  let teamFlags = 0;
  let teamChords = 0;
  let teamHits = 0;
  for (const entry of list) {
    teamClicks += entry.stats.clicks || 0;
    teamFlags += entry.stats.flagsPlaced || 0;
    teamChords += entry.stats.chords || 0;
    teamHits += entry.stats.mineHits || 0;
  }
  const showHits = teamHits > 0 || coopExplodedCount > 0;
  const cols = [
    ['Player', false],
    ['Clears', true, 'Safe squares opened in the current game'],
    ['Share', true, 'Share of squares opened so far'],
    ['3BV', true, 'Exact per-player 3BV is calculated when the game finishes'],
    ['Clicks', true],
    ['Flags', true],
    ['Chords', true],
  ];
  if (showHits) cols.push(['Hits', true]);

  const title = gameState === 'playing' ? 'Current game (live)' : 'Current game';
  const { wrap, table } = coopCreateTableShell(title, cols, 'coop-live-game-block');
  const tbody = document.createElement('tbody');
  for (const p of list) {
    const tr = document.createElement('tr');
    const g = p.stats;
    const suffix = p.departed ? ' (left)' : '';
    const shareText = revealedCount > 0 ? Math.round((g.openedSafe / revealedCount) * 100) + '%' : '\u2014';
    tr.append(
      coopPlayerChipCell(p, coopRoom.selfId, suffix, p.departed),
      coopNumTd(g.openedSafe),
      coopNumTd(shareText),
      coopNumTd('\u2014'),
      coopNumTd(g.clicks),
      coopNumTd(g.flagsPlaced),
      coopNumTd(g.chords),
    );
    if (showHits) tr.appendChild(coopNumTd(g.mineHits || 0));
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);

  const totalSafe = Math.max(0, coopRoom.config.width * coopRoom.config.height - coopRoom.config.mines);
  const footerVals = [
    `${revealedCount}/${totalSafe}`,
    revealedCount > 0 ? '100%' : '\u2014',
    '\u2014',
    teamClicks,
    teamFlags,
    teamChords,
  ];
  if (showHits) footerVals.push(teamHits);
  coopAppendFooterRow(table, footerVals);
  return wrap;
}

function coopBuildPlayerContributionTable(summary, headingText = 'Current game \u2014 Players') {
  const showHits = (summary.teamMineHits || 0) > 0;
  const cols = [
    ['Player', false],
    ['Clears', true, 'Safe squares opened'],
    ['Share', true, 'Share of safe squares on this board'],
    ['3BV', true, 'Board 3BV components opened first by this player'],
    ['3BV/s', true],
    ['Clicks', true],
    ['Eff', true, '3BV divided by clicks'],
    ['Flags', true],
    ['Chords', true],
  ];
  if (showHits) cols.push(['Hits', true]);
  const { wrap, table } = coopCreateTableShell(headingText, cols);
  const selfId = coopRoom ? coopRoom.selfId : null;
  const tbody = document.createElement('tbody');
  for (const p of summary.players) {
    const tr = document.createElement('tr');
    const pBv3 = p.bv3 || 0;
    const pBvs = p.bvs !== undefined ? (p.bvs > 0 ? p.bvs.toFixed(2) : '\u2014') : coopFormatBvs(pBv3, summary.timeMs);
    tr.append(
      coopPlayerChipCell(p, selfId),
      coopNumTd(p.openedSafe),
      coopNumTd(Math.round(p.share * 100) + '%'),
      coopNumTd(pBv3),
      coopNumTd(pBvs),
      coopNumTd(p.clicks),
      coopNumTd(coopFormatEff(pBv3, p.clicks)),
      coopNumTd(p.flagsPlaced),
      coopNumTd(p.chords),
    );
    if (showHits) tr.appendChild(coopNumTd(p.mineHits || 0));
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);

  const solvedBv3 = summary.solvedBv3 !== undefined
    ? summary.solvedBv3
    : summary.players.reduce((sum, p) => sum + (p.bv3 || 0), 0);
  const teamClearsText = summary.outcome === 'win'
    ? String(summary.revealedCount)
    : `${summary.revealedCount}/${summary.totalSafe}`;
  const teamShareText = summary.totalSafe > 0
    ? Math.round((summary.revealedCount / summary.totalSafe) * 100) + '%'
    : '0%';
  const teamBv3Text = summary.outcome === 'win'
    ? String(summary.bv3)
    : `${solvedBv3}/${summary.bv3}`;
  const footerVals = [
    teamClearsText,
    teamShareText,
    teamBv3Text,
    coopFormatBvs(solvedBv3, summary.timeMs),
    summary.teamClicks,
    coopFormatEff(solvedBv3, summary.teamClicks),
    summary.teamFlagsPlaced,
    summary.teamChords,
  ];
  if (showHits) footerVals.push(summary.teamMineHits || 0);
  coopAppendFooterRow(table, footerVals);
  return wrap;
}

// team: the room's wins, losses, and summed game time over every finished
// game (the room history list keeps only the latest games).
function coopBuildSessionTotalsTable(totals, team) {
  const count = team.wins + team.losses;
  const showHits = totals.some((p) => (p.mineHits || 0) > 0);
  const cols = [
    ['Player', false],
    ['W\u2013L', true, 'Wins and losses across finished games in this room'],
    ['Clears', true, 'Total safe squares opened'],
    ['3BV', true, 'Total 3BV credited across finished games'],
    ['3BV/s', true],
    ['Clicks', true],
    ['Eff', true, 'Total 3BV divided by total clicks'],
    ['Flags', true],
    ['Chords', true],
  ];
  if (showHits) cols.push(['Hits', true]);
  const title = `Session total (${count} ${count === 1 ? 'game' : 'games'})`;
  const { wrap, table } = coopCreateTableShell(title, cols);
  const selfId = coopRoom ? coopRoom.selfId : null;
  const tbody = document.createElement('tbody');
  let sumClears = 0;
  let sumBv3 = 0;
  let sumClicks = 0;
  let sumFlags = 0;
  let sumChords = 0;
  let sumHits = 0;
  for (const p of totals) {
    sumClears += p.openedSafe || 0;
    sumBv3 += p.bv3 || 0;
    sumClicks += p.clicks || 0;
    sumFlags += p.flagsPlaced || 0;
    sumChords += p.chords || 0;
    sumHits += p.mineHits || 0;

    const tr = document.createElement('tr');
    const suffix = p.active === false ? ' (left)' : '';
    const bvsText = p.totalTimeMs > 0
      ? coopFormatBvs(p.bv3 || 0, p.totalTimeMs)
      : (p.bvs > 0 ? p.bvs.toFixed(2) : '\u2014');
    tr.append(
      coopPlayerChipCell(p, selfId, suffix, p.active === false),
      coopNumTd(`${p.wins}\u2013${p.losses}`),
      coopNumTd(p.openedSafe),
      coopNumTd(p.bv3),
      coopNumTd(bvsText),
      coopNumTd(p.clicks),
      coopNumTd(coopFormatEff(p.bv3, p.clicks)),
      coopNumTd(p.flagsPlaced),
      coopNumTd(p.chords),
    );
    if (showHits) tr.appendChild(coopNumTd(p.mineHits || 0));
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);

  const footerVals = [
    `${team.wins}\u2013${team.losses}`,
    sumClears,
    sumBv3,
    coopFormatBvs(sumBv3, team.totalTimeMs),
    sumClicks,
    coopFormatEff(sumBv3, sumClicks),
    sumFlags,
    sumChords,
  ];
  if (showHits) footerVals.push(sumHits);
  coopAppendFooterRow(table, footerVals);
  return wrap;
}

function coopBuildTeamStatsTable(summary, titleText = 'Team game') {
  const wrap = document.createElement('div');
  wrap.className = 'coop-result-block';
  const title = document.createElement('h4');
  title.className = 'coop-result-title';
  title.textContent = titleText;
  const scroll = document.createElement('div');
  scroll.className = 'coop-table-wrap';
  const table = document.createElement('table');
  table.className = 'coop-table';
  const tbody = document.createElement('tbody');
  const sec = summary.timeMs / 1000;
  const solvedBv3 = summary.solvedBv3 !== undefined ? summary.solvedBv3 : summary.bv3;
  const rows = [
    ['Time', sec.toFixed(3) + 's'],
    ['3BV', summary.outcome === 'win' ? String(summary.bv3) : `${solvedBv3} / ${summary.bv3}`],
  ];
  if (summary.outcome === 'win' && sec > 0) {
    rows.push(['3BV/s', (summary.bv3 / sec).toFixed(2)]);
  } else {
    rows.push(['Clears', `${summary.revealedCount} / ${summary.totalSafe}`]);
  }
  rows.push(['Clicks', String(summary.teamClicks)]);
  if (summary.outcome === 'win' && summary.teamClicks > 0) {
    rows.push(['Efficiency', Math.round((summary.bv3 / summary.teamClicks) * 100) + '%']);
  }
  rows.push(['Flags', String(summary.teamFlagsPlaced)]);
  rows.push(['Chords', String(summary.teamChords)]);
  if ((summary.teamMineHits || 0) > 0) {
    rows.push(['Mine hits', String(summary.teamMineHits)]);
  }
  if (summary.guardianAngelCount > 0) {
    rows.push(['Guardian Angel', String(summary.guardianAngelCount)]);
  }
  for (const [label, val] of rows) {
    const tr = document.createElement('tr');
    const th = document.createElement('th');
    th.textContent = label;
    const td = document.createElement('td');
    td.className = 'num';
    td.textContent = val;
    tr.append(th, td);
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  scroll.appendChild(table);
  wrap.append(title, scroll);
  return wrap;
}

function coopBuildHistoryTable(historyList, highlightGameNumber, inspectedGameNumber = null) {
  const wrap = document.createElement('div');
  wrap.className = 'coop-result-block';
  const wins = historyList.filter((g) => g.outcome === 'win').length;
  const title = document.createElement('h4');
  title.className = 'coop-result-title';
  title.textContent = `Room session (${wins} / ${historyList.length} won)`;
  const scroll = document.createElement('div');
  scroll.className = 'coop-table-wrap';
  const table = document.createElement('table');
  table.className = 'coop-table';
  const thead = document.createElement('thead');
  const hrow = document.createElement('tr');
  for (const [label, num] of [['#', true], ['Board', false], ['Result', false], ['Time', true], ['3BV', true], ['3BV/s', true], ['Clicks', true], ['Players', false]]) {
    const th = document.createElement('th');
    th.textContent = label;
    if (num) th.className = 'num';
    hrow.appendChild(th);
  }
  thead.appendChild(hrow);
  const tbody = document.createElement('tbody');
  const ordered = [...historyList].reverse();
  for (const g of ordered) {
    const tr = document.createElement('tr');
    tr.className = 'coop-history-row ' + (g.outcome === 'win' ? 'coop-row-win' : 'coop-row-loss');
    if (g.gameNumber === highlightGameNumber) tr.classList.add('coop-row-latest');
    if (g.gameNumber === inspectedGameNumber) tr.classList.add('coop-row-selected');
    tr.dataset.gameNumber = String(g.gameNumber);
    tr.title = 'Click to inspect per-player stats for game #' + g.gameNumber;
    const toggleInspect = () => {
      coopInspectedGameNumber = coopInspectedGameNumber === g.gameNumber ? null : g.gameNumber;
      coopRenderResults();
    };
    tr.addEventListener('click', toggleInspect);

    const numTd = document.createElement('td');
    numTd.className = 'num';
    const numBtn = document.createElement('button');
    numBtn.type = 'button';
    numBtn.className = 'ui-button coop-history-btn';
    numBtn.textContent = '#' + g.gameNumber;
    numBtn.setAttribute('aria-pressed', g.gameNumber === inspectedGameNumber ? 'true' : 'false');
    numBtn.setAttribute('aria-label', 'Inspect game ' + g.gameNumber);
    numBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleInspect();
    });
    numTd.appendChild(numBtn);

    const boardTd = document.createElement('td');
    boardTd.textContent = `${g.width}\u00d7${g.height}/${g.mines}`;

    const resTd = document.createElement('td');
    resTd.className = 'coop-outcome-cell';
    resTd.textContent = g.outcome;

    const timeTd = document.createElement('td');
    timeTd.className = 'num';
    timeTd.textContent = (g.timeMs / 1000).toFixed(3) + 's';

    const bv3Td = document.createElement('td');
    bv3Td.className = 'num';
    bv3Td.textContent = String(g.bv3);

    const bvsTd = document.createElement('td');
    bvsTd.className = 'num';
    bvsTd.textContent = g.outcome === 'win' && g.timeMs > 0
      ? (g.bv3 / (g.timeMs / 1000)).toFixed(2)
      : '\u2014';

    const clicksTd = document.createElement('td');
    clicksTd.className = 'num';
    clicksTd.textContent = String(g.teamClicks);

    const playersTd = document.createElement('td');
    playersTd.textContent = g.players.map((p) => {
      const bv3Text = p.bv3 !== undefined ? `${p.bv3} 3BV (${p.openedSafe})` : `${p.openedSafe}`;
      return `${p.name}: ${bv3Text}`;
    }).join(', ');

    tr.append(numTd, boardTd, resTd, timeTd, bv3Td, bvsTd, clicksTd, playersTd);
    tbody.appendChild(tr);
  }
  table.append(thead, tbody);
  scroll.appendChild(table);
  wrap.append(title, scroll);
  return wrap;
}

function coopLossSummaryText(lossDetail, width) {
  if (!lossDetail) return 'Mine hit.';
  const row = Math.floor(lossDetail.cell / width) + 1;
  const col = (lossDetail.cell % width) + 1;
  const coord = `row ${row}, col ${col}`;
  if (lossDetail.action === 'chord') {
    const wrong = lossDetail.wrongFlagOwners || [];
    if (wrong.length > 0) {
      const names = [...new Set(wrong.map((w) => w.ownerName))].join(', ');
      return `${lossDetail.actorName} chorded at ${coord} (wrong flag by ${names}).`;
    }
    return `${lossDetail.actorName} chorded onto a mine at ${coord}.`;
  }
  return `${lossDetail.actorName} clicked a mine at ${coord}.`;
}

function coopSyncInviteFromRoomObservers() {
  if (!coopRoom || coopRoom.selfRole !== 'observer') {
    coopPendingInvite = null;
    return;
  }
  const obsList = Array.isArray(coopRoom.observers) ? coopRoom.observers : [];
  const me = obsList.find((o) => o.id === coopRoom.selfId);
  if (me && me.invitedBy) {
    const accepting = Boolean(coopPendingInvite && coopPendingInvite.code === coopRoom.code && coopPendingInvite.accepting);
    coopPendingInvite = {
      code: coopRoom.code,
      fromName: me.invitedBy.playerName || 'Player',
      fromId: me.invitedBy.playerId || null,
      accepting,
    };
  } else {
    coopPendingInvite = null;
  }
}

function coopRenderResults() {
  if (!coopViewingBoard()) return;
  if (coopObservingSolo()) {
    const w = coopSoloWatch;
    const v = w ? w.view : null;
    if (v && (v.state === 'won' || v.state === 'lost')) {
      const sec = (v.elapsedMs / 1000).toFixed(3);
      setResultSummary(v.state === 'won' ? 'Observed win' : 'Observed loss', `${w.hostName} \u00b7 ${sec}s`);
    } else {
      resultSummary.textContent = '';
    }
    clearResultStats();
    resultAnalysis.textContent = '';
    resultRanks.textContent = '';
    resultRanks.removeAttribute('aria-busy');
    syncGameSidebar();
    syncResultClearance();
    return;
  }
  if (!coopInRoom()) return;
  const board = coopRoom.board;
  const finished = board.state === 'won' || board.state === 'lost';
  const sessionTotals = Array.isArray(coopRoom.sessionTotals) ? coopRoom.sessionTotals : [];
  const inspected = coopInspectedGameNumber !== null
    ? coopRoom.history.find((g) => g.gameNumber === coopInspectedGameNumber) || null
    : null;
  if (coopInspectedGameNumber !== null && inspected === null) {
    coopInspectedGameNumber = null;
  }

  if (inspected !== null) {
    const banner = document.createElement('div');
    banner.id = 'coop-inspect-banner';
    banner.className = 'coop-inspect-banner';
    const label = document.createElement('span');
    const secText = (inspected.timeMs / 1000).toFixed(3) + 's';
    label.textContent = `Game #${inspected.gameNumber} \u00b7 ${inspected.outcome} \u00b7 ${secText}`;
    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.id = 'coop-inspect-back-btn';
    backBtn.className = 'ui-button';
    backBtn.textContent = 'Back to current game';
    backBtn.addEventListener('click', () => {
      coopInspectedGameNumber = null;
      coopRenderResults();
    });
    banner.append(label, backBtn);

    setResultSummary(
      `Game #${inspected.gameNumber} (${inspected.outcome})`,
      `${inspected.width}\u00d7${inspected.height}/${inspected.mines} \u00b7 ${inspected.bv3} 3BV \u00b7 ${secText}`,
    );
    const blocks = [
      banner,
      coopBuildTeamStatsTable(inspected, 'Team \u2014 Game #' + inspected.gameNumber),
      coopBuildPlayerContributionTable(inspected, 'Players \u2014 Game #' + inspected.gameNumber),
    ];
    if (sessionTotals.length > 0 && coopRoom.history.length > 0) {
      blocks.push(coopBuildSessionTotalsTable(sessionTotals, coopRoom.sessionTeam));
    }
    resultStats.replaceChildren(...blocks);
  } else if (finished && board.summary) {
    const s = board.summary;
    const lead = s.outcome === 'win' ? 'Team win' : 'Team loss';
    const hitsNote = s.outcome === 'win' && (s.teamMineHits || 0) > 0
      ? ` \u00b7 ${s.teamMineHits} mine ${s.teamMineHits === 1 ? 'hit' : 'hits'}`
      : '';
    const note = s.outcome === 'win'
      ? `${(s.timeMs / 1000).toFixed(3)}s \u00b7 ${s.bv3} 3BV${hitsNote}`
      : coopLossSummaryText(s.lossDetail, s.width);
    setResultSummary(lead, note);
    const blocks = [
      coopBuildTeamStatsTable(s),
      coopBuildPlayerContributionTable(s, 'Current game \u2014 Players'),
    ];
    if (sessionTotals.length > 0 && coopRoom.history.length > 0) {
      blocks.push(coopBuildSessionTotalsTable(sessionTotals, coopRoom.sessionTeam));
    }
    resultStats.replaceChildren(...blocks);
  } else {
    resultSummary.textContent = '';
    const blocks = [coopBuildLivePlayersTable()];
    if (sessionTotals.length > 0 && coopRoom.history.length > 0) {
      blocks.push(coopBuildSessionTotalsTable(sessionTotals, coopRoom.sessionTeam));
    }
    resultStats.replaceChildren(...blocks);
  }

  resultAnalysis.textContent = '';
  if (coopRoom.history.length > 0) {
    const highlightGame = finished && board.summary ? board.summary.gameNumber : -1;
    resultRanks.classList.remove('sectioned-results');
    resultRanks.replaceChildren(coopBuildHistoryTable(coopRoom.history, highlightGame, coopInspectedGameNumber));
  } else {
    resultRanks.textContent = '';
  }
  resultRanks.removeAttribute('aria-busy');
  syncGameSidebar();
  syncResultClearance();
}

function coopUpdateLiveStatsOnly() {
  if (!coopInRoom() || coopInspectedGameNumber !== null) return;
  if (gameState !== 'ready' && gameState !== 'playing') return;
  const existing = document.getElementById('coop-live-game-block');
  if (!existing) {
    coopRenderResults();
    return;
  }
  existing.replaceWith(coopBuildLivePlayersTable());
}

function coopApplyRoomState(room, lanUrls) {
  const prevBoard = coopRoom ? coopRoom.board : null;
  const prevSoloWatch = coopSoloWatch !== null;
  const sameBoardDimensions = !prevSoloWatch
    && prevBoard !== null
    && config.width === room.config.width
    && config.height === room.config.height
    && cellElements.length === room.config.width * room.config.height;

  coopSoloWatch = null;
  coopObservingCode = null;
  if (prevBoard === null || prevBoard.gameNumber !== room.board.gameNumber) {
    coopInspectedGameNumber = null;
  }
  coopRoom = room;
  if (Array.isArray(lanUrls)) coopLanUrls = lanUrls;
  coopPendingJoinCode = null;
  coopPendingObserveCode = null;
  coopUpdateUrlCode(room.code, room.selfRole === 'observer');
  coopClearRestartArm();
  coopSyncInviteFromRoomObservers();

  coopSyncBoardVisibility();
  coopSyncConfigUI(room);

  if (!sameBoardDimensions || prevBoard === null || prevBoard.gameNumber !== room.board.gameNumber) {
    coopBuildBoardGrid(room.config.width, room.config.height);
  } else {
    for (let i = 0; i < cells.length; i++) {
      cells[i].mine = false;
      cells[i].revealed = false;
      cells[i].flagged = false;
      cells[i].exploded = false;
      cells[i].adjacent = 0;
      updateCell(i);
    }
  }

  coopRebuildPlayerMap();

  for (const [idx, adj] of room.board.revealedCells) {
    cells[idx].revealed = true;
    cells[idx].adjacent = adj;
    updateCell(idx);
  }
  for (const [idx] of room.board.flags) {
    cells[idx].flagged = true;
    updateCell(idx);
  }
  for (const idx of (room.board.explodedMines || [])) {
    cells[idx].exploded = true;
    cells[idx].mine = true;
    updateCell(idx);
  }

  revealedCount = room.board.revealedCount;
  flagsCount = room.board.flagsCount;
  coopExplodedCount = room.board.explodedCount || 0;
  gameState = room.board.state;
  finalTimeMs = room.board.elapsedMs || 0;

  setLcd(mineCounter, room.config.mines - flagsCount - coopExplodedCount);
  if (gameState === 'playing') {
    coopStartTimer(room.board.elapsedMs);
  } else {
    coopStopTimer();
    setLcd(timerDisplay, Math.min(TIMER_CAP_SECONDS, Math.floor(finalTimeMs / 1000)));
  }

  coopSyncLockouts(room.board.lockouts);
  if (gameState !== 'playing') {
    setFace(gameState === 'won' ? 'cool' : gameState === 'lost' ? 'dead' : 'smile');
  }

  if (gameState === 'lost') {
    coopApplyFinishedBoard(room.board.finalMines, room.board.hitMines);
  } else if (gameState === 'won' && Array.isArray(room.board.finalMines)) {
    for (let i = 0; i < cells.length; i++) cells[i].mine = Boolean(room.board.finalMines[i]);
  }
  showGuardianAngelSurvivals(room.board.guardianAngelCount || 0);
  coopRenderBar();
  coopRenderResults();
  applyBoardPosition();
  syncBoardLayout();
}

function coopApplyPatch(patch) {
  if (!coopInRoom() || patch.gameNumber !== coopRoom.board.gameNumber) return;
  const board = coopRoom.board;
  board.seq = patch.seq;
  if (Array.isArray(patch.players)) {
    coopRoom.players = patch.players;
    coopRebuildPlayerMap();
  }
  if (Array.isArray(patch.sessionTotals)) {
    coopRoom.sessionTotals = patch.sessionTotals;
  }
  if (patch.sessionTeam !== undefined) coopRoom.sessionTeam = patch.sessionTeam;

  if (patch.startedAt !== null && gameState === 'ready') {
    gameState = 'playing';
    board.state = 'playing';
    coopStartTimer(0);
  }

  if (patch.opened && patch.opened.length > 0) {
    for (const [idx, adj] of patch.opened) {
      cells[idx].revealed = true;
      cells[idx].flagged = false;
      cells[idx].adjacent = adj;
      updateCell(idx);
    }
    if (patch.actorId !== coopRoom.selfId) {
      coopFlashCell(patch.focusCell, patch.actorColor);
    }
  }

  if (patch.flagChange !== null) {
    const fc = patch.flagChange;
    cells[fc.cell].flagged = fc.flagged;
    updateCell(fc.cell);
    if (patch.actorId !== coopRoom.selfId) {
      coopFlashCell(fc.cell, patch.actorColor);
    }
  }

  if (Array.isArray(patch.exploded) && patch.exploded.length > 0) {
    for (const idx of patch.exploded) {
      cells[idx].exploded = true;
      cells[idx].mine = true;
      updateCell(idx);
      if (patch.actorId !== coopRoom.selfId) {
        coopFlashCell(idx, patch.actorColor);
      }
    }
  }

  revealedCount = patch.revealedCount;
  flagsCount = patch.flagsCount;
  coopExplodedCount = patch.explodedCount || 0;
  board.revealedCount = patch.revealedCount;
  board.flagsCount = patch.flagsCount;
  board.explodedCount = coopExplodedCount;
  board.guardianAngelCount = patch.guardianAngelCount;
  setLcd(mineCounter, coopRoom.config.mines - flagsCount - coopExplodedCount);

  if (patch.guardianAngelSaved) {
    coopSetLiveStatus(`Guardian Angel saved ${patch.actorName}`, false, 3000);
  }

  if (patch.finish !== null) {
    coopClearAllInFlightPresses(true);
    coopSyncLockouts([]);
    const fin = patch.finish;
    coopStopTimer();
    coopClearRestartArm();
    gameState = fin.state;
    board.state = fin.state;
    board.summary = fin.summary;
    board.lossDetail = fin.lossDetail;
    board.hitMines = fin.hitMines;
    board.finalMines = fin.finalMines;
    finalTimeMs = fin.summary.timeMs;
    setLcd(timerDisplay, Math.min(TIMER_CAP_SECONDS, Math.floor(finalTimeMs / 1000)));
    setFace(fin.state === 'won' ? 'cool' : 'dead');
    if (fin.state === 'lost') {
      coopApplyFinishedBoard(fin.finalMines, fin.hitMines);
    } else if (Array.isArray(fin.finalMines)) {
      for (let i = 0; i < cells.length; i++) cells[i].mine = Boolean(fin.finalMines[i]);
    }
    coopRoom.history.push(fin.summary);
    if (coopRoom.history.length > 200) coopRoom.history.shift();
    coopInspectedGameNumber = null;
    showGuardianAngelSurvivals(board.guardianAngelCount);
    coopRenderResults();
  } else {
    if (Array.isArray(patch.lockouts)) coopSyncLockouts(patch.lockouts);
    if (patch.mineHit && !patch.mineHit.fatal) {
      const hit = patch.mineHit;
      const sec = Math.max(1, Math.ceil((hit.lockoutMs || 10000) / 1000));
      if (hit.actorId === coopRoom.selfId) {
        coopSetLiveStatus(`You hit a mine \u2014 locked out for ${sec}s`, true);
      } else if (hit.action === 'chord' && Array.isArray(hit.wrongFlagOwners) && hit.wrongFlagOwners.length > 0) {
        const names = [...new Set(hit.wrongFlagOwners.map((w) => w.ownerName))].join(', ');
        coopSetLiveStatus(`${hit.actorName} chorded a wrong flag (${names}) \u2014 locked out ${sec}s`, false, 4500);
      } else {
        coopSetLiveStatus(`${hit.actorName} hit a mine (locked out ${sec}s) \u2014 keep going!`, false, 4500);
      }
    }
    if (patch.actorId === coopRoom.selfId && patch.flagChange === null) {
      coopReleaseOneInFlightPress();
    }
    coopUpdateLiveStatsOnly();
  }
  coopRenderBar();
}

function coopPaintObservedSoloCells(view, prevView = null) {
  const s = view.cellsState;
  const incr = prevView !== null
    && prevView.gameNumber === view.gameNumber
    && prevView.state !== 'lost'
    && view.state !== 'lost'
    && typeof prevView.cellsState === 'string'
    && prevView.cellsState.length === s.length;
  const mine = incr ? null : mineSvg(settings.mineStyle);
  const wrongFlag = incr ? null : wrongFlagSvg(settings.mineStyle);
  for (let i = 0; i < cells.length; i++) {
    const ch = s[i];
    if (incr && prevView.cellsState[i] === ch) continue;
    const c = cells[i];
    if (ch >= '0' && ch <= '8') {
      c.revealed = true;
      c.flagged = false;
      c.exploded = false;
      c.mine = false;
      c.adjacent = Number(ch);
      updateCell(i);
    } else if (ch === 'H') {
      c.revealed = false;
      c.flagged = false;
      c.exploded = true;
      c.mine = true;
      updateCell(i);
    } else if (ch === 'M') {
      c.revealed = false;
      c.flagged = false;
      c.exploded = false;
      c.mine = true;
      const el = cellElements[i];
      el.className = 'cell revealed';
      el.innerHTML = mine;
    } else if (ch === 'W') {
      c.revealed = false;
      c.flagged = true;
      c.exploded = false;
      c.mine = false;
      const el = cellElements[i];
      el.className = 'cell revealed';
      el.innerHTML = wrongFlag;
    } else {
      c.revealed = false;
      c.flagged = ch === 'F';
      c.exploded = false;
      c.mine = false;
      updateCell(i);
    }
  }
}

function coopApplyObservedSolo(watchMsg, prevView = null, isFullEnter = false) {
  const prevWidth = config.width;
  const prevHeight = config.height;
  const w = coopSoloWatch;
  if (!w) return;
  const v = w.view;
  const cfg = (v && v.width) ? { width: v.width, height: v.height, mines: v.mines } : w.config;
  const gen = (v && v.generator) ? v.generator : w.generator;

  coopUpdateUrlCode(w.code, true);
  coopSyncBoardVisibility();
  coopSyncConfigUI({ config: cfg, generator: gen });

  const sameGrid = !isFullEnter
    && prevWidth === cfg.width
    && prevHeight === cfg.height
    && cellElements.length === cfg.width * cfg.height
    && (!prevView || !v || prevView.gameNumber === v.gameNumber);

  if (!sameGrid) {
    coopBuildBoardGrid(cfg.width, cfg.height);
  } else if (v && prevView && prevView.state === 'lost' && v.state !== 'lost') {
    coopBuildBoardGrid(cfg.width, cfg.height);
  }

  coopRebuildPlayerMap();

  if (v) {
    coopPaintObservedSoloCells(v, sameGrid ? prevView : null);
    revealedCount = v.revealedCount;
    flagsCount = v.flagsCount;
    coopExplodedCount = 0;
    gameState = v.state;
    finalTimeMs = v.elapsedMs || 0;
    setLcd(mineCounter, cfg.mines - flagsCount);
    if (gameState === 'playing') {
      if (coopTimerInterval === null || !prevView || prevView.state !== 'playing') {
        coopStartTimer(v.elapsedMs);
      } else {
        coopTimerAnchor = performance.now() - Math.max(0, v.elapsedMs || 0);
      }
    } else {
      coopStopTimer();
      setLcd(timerDisplay, Math.min(TIMER_CAP_SECONDS, Math.floor(finalTimeMs / 1000)));
    }
    setFace(gameState === 'won' ? 'cool' : gameState === 'lost' ? 'dead' : 'smile');
    showGuardianAngelSurvivals(v.guardianAngelCount || 0);
  } else {
    revealedCount = 0;
    flagsCount = 0;
    coopExplodedCount = 0;
    gameState = 'ready';
    finalTimeMs = 0;
    coopStopTimer();
    setLcd(mineCounter, cfg.mines);
    setLcd(timerDisplay, 0);
    setFace('smile');
    showGuardianAngelSurvivals(0);
  }

  coopRenderBar();
  coopRenderResults();
  if (isFullEnter || !sameGrid) {
    applyBoardPosition();
    syncBoardLayout();
  }
}

// coopSocketConnected: the socket is open and the server said hello, so it
// speaks this page's protocol; nothing is sent before that.
function coopSend(obj) {
  if (!coopSocketConnected) return false;
  coopSocket.send(JSON.stringify(obj));
  return true;
}

function coopDisconnectSocket() {
  if (coopSocket !== null) {
    const sock = coopSocket;
    coopSocket = null;
    sock.onopen = null;
    sock.onmessage = null;
    sock.onclose = null;
    sock.onerror = null;
    if (sock.readyState === WebSocket.OPEN || sock.readyState === WebSocket.CONNECTING) {
      sock.close();
    }
  }
  coopSocketConnected = false;
  coopAwaitingLeft = false;
  coopSocketFailure = '';
}

// Ends this socket's room or watch membership, including a join, watch or
// accepted invitation the server has not answered yet (leave cancels each).
function coopSendLeave() {
  if (coopSend({ type: 'leave' })) coopAwaitingLeft = true;
}

function coopCopyShareLink(btn, urlText) {
  const markCopied = () => {
    btn.textContent = 'Copied';
    setTimeout(() => {
      if (btn.isConnected) btn.textContent = 'Copy link';
    }, 1600);
  };
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function' && window.isSecureContext) {
    navigator.clipboard.writeText(urlText).then(markCopied, () => coopFallbackCopy(urlText, markCopied));
    return;
  }
  coopFallbackCopy(urlText, markCopied);
}

function coopFallbackCopy(text, onDone) {
  const tmp = document.createElement('textarea');
  tmp.value = text;
  tmp.setAttribute('readonly', '');
  tmp.style.position = 'fixed';
  tmp.style.left = '-9999px';
  document.body.appendChild(tmp);
  tmp.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  tmp.remove();
  if (ok) onDone();
  else coopSetLiveStatus('Select the link text to copy it.', false, 2500);
}

function coopClearHandoffPending() {
  coopHandoffPending = false;
  if (coopHandoffTimer !== null) {
    clearTimeout(coopHandoffTimer);
    coopHandoffTimer = null;
  }
}

function coopResumeSoloTimerIfNeeded() {
  if (!coopActive() && !coopInRoom() && gameState === 'playing' && timerInterval === null && startTime > 0) {
    let shownSeconds = -1;
    timerInterval = setInterval(() => {
      const seconds = Math.floor((performance.now() - startTime) / 1000);
      if (seconds === shownSeconds) return;
      shownSeconds = seconds;
      setLcd(timerDisplay, Math.min(TIMER_CAP_SECONDS, seconds));
      scheduleMetricsUpdate({ elapsed: true });
    }, 200);
  }
}

function coopSetMainNotice(text, isError = false) {
  coopMainNotice = text;
  coopMainNoticeIsError = isError;
  coopRenderLiveRooms();
}

function coopFormatGameState(state) {
  if (state === 'ready') return 'Ready';
  if (state === 'playing') return 'Playing';
  if (state === 'won') return 'Won';
  if (state === 'lost') return 'Lost';
  return String(state || '');
}

function coopCanPublishSolo() {
  if (coopActive() || coopInRoom() || coopHandoffPending) return false;
  if (typeof urlReplayRequest !== 'undefined' && urlReplayRequest !== null) return false;
  if (settings.resultView === 'scores') return false;
  if (boardLabActive() || gameState === 'lab') return false;
  if (!['ready', 'playing', 'won', 'lost'].includes(gameState)) return false;
  if (boardGeneratorBlocked) return false;
  if (typeof boardDealtClosed !== 'undefined' && boardDealtClosed) return false;
  if (trialBlocksPlay() || playLimitBlocksStart()) return false;
  if (typeof replayFinishedCells !== 'undefined' && replayFinishedCells !== null) return false;
  if (typeof replayPreviewReturnTime !== 'undefined' && replayPreviewReturnTime !== null) return false;
  if (!Array.isArray(cells) || cells.length !== config.width * config.height) return false;
  if (config.width < 2 || config.height < 2 || config.mines < 1 || config.mines >= cells.length) return false;
  if (minesPlaced) {
    let count = 0;
    for (let i = 0; i < cells.length; i++) if (cells[i].mine) count++;
    if (count !== config.mines) return false;
  }
  return true;
}

function coopCurrentSoloPresenceKey() {
  return JSON.stringify({
    name: settings.coopName || '',
    config: { width: config.width, height: config.height, mines: config.mines },
    generator: gameGenerator || activeGenerator(),
    guardianAngel: Boolean(settings.guardianAngel),
    state: gameState,
  });
}

function coopBuildSoloViewPayload() {
  const size = cells.length;
  let hitSet = null;
  if (gameState === 'lost') {
    hitSet = new Set(coopLastSoloHitMines);
    if (hitSet.size === 0 && typeof finishedBoardCells === 'function') {
      const els = finishedBoardCells();
      for (let i = 0; i < size; i++) {
        if (cells[i].mine && els[i] && els[i].classList.contains('mine-hit')) hitSet.add(i);
      }
    }
  }
  let cellsState = '';
  for (let i = 0; i < size; i++) {
    const c = cells[i];
    if (c.revealed) {
      cellsState += String(c.adjacent);
    } else if (gameState === 'lost') {
      if (hitSet && hitSet.has(i)) cellsState += 'H';
      else if (c.mine && !c.flagged) cellsState += 'M';
      else if (!c.mine && c.flagged) cellsState += 'W';
      else if (c.flagged) cellsState += 'F';
      else cellsState += '.';
    } else {
      cellsState += c.flagged ? 'F' : '.';
    }
  }
  const snapElapsedMs = gameState === 'ready'
    ? 0
    : (gameState === 'playing' ? Math.round(elapsedMs()) : Math.round(finalTimeMs));
  const gaCount = Array.isArray(guardianAngelDetails) ? guardianAngelDetails.length : 0;
  return {
    width: config.width,
    height: config.height,
    mines: config.mines,
    generator: gameGenerator || activeGenerator(),
    guardianAngel: Boolean(settings.guardianAngel),
    state: gameState,
    gameNumber: coopSoloGameSeq,
    elapsedMs: Math.max(0, snapElapsedMs),
    flagsCount,
    revealedCount,
    guardianAngelCount: gaCount,
    cellsState,
  };
}

function coopWithdrawSoloPresence() {
  if (coopSoloPresenceTimer !== null) {
    clearTimeout(coopSoloPresenceTimer);
    coopSoloPresenceTimer = null;
    coopSoloPresenceDelay = Infinity;
  }
  coopSoloObservers = [];
  coopLastSoloPresenceSpec = '';
  if (coopSocketConnected && coopSelfPresenceCode !== null) {
    coopSend({ type: 'presence', active: false });
  }
}

function coopClaimPresenceSlot() {
  coopPresenceOwner = true;
  coopOwnClaimTs = Math.max(Date.now(), coopLastClaimTs + 1);
  coopLastClaimTs = coopOwnClaimTs;
  coopPresenceChannel.postMessage({ type: 'claim', tabId: coopTabId, ts: coopOwnClaimTs });
}

function coopClaimSoloPresence() {
  coopClaimPresenceSlot();
  if (!coopActive() && !coopViewingBoard()) {
    coopSendSoloPresence();
  }
}

function coopBroadcastPrefs() {
  if (settings === null) return;
  coopPresenceChannel.postMessage({
    type: 'prefs',
    tabId: coopTabId,
    coopStatus: settings.coopStatus,
    coopName: settings.coopName || '',
  });
}

function coopSendSoloPresence() {
  if (coopViewingBoard() || coopActive()) return;
  coopRenderLiveRooms();
  if (!coopSocketConnected) return;
  if (!coopPresenceOwner || !coopAllowsOthersToJoin() || !coopCanPublishSolo()) {
    coopLastSoloPresenceSpec = '';
    if (coopSelfPresenceCode !== null) {
      coopSend({ type: 'presence', active: false });
    }
    return;
  }
  coopLastSoloPresenceSpec = coopCurrentSoloPresenceKey();
  coopSend({
    type: 'presence',
    active: true,
    name: settings.coopName || '',
    config: { width: config.width, height: config.height, mines: config.mines },
    generator: gameGenerator || activeGenerator(),
    guardianAngel: Boolean(settings.guardianAngel),
    state: gameState,
  });
}

function coopNotifySoloBoardChange(hitIndices = null, isNewBoard = false) {
  if (isNewBoard) {
    coopSoloGameSeq++;
    coopLastSoloHitMines = [];
  } else if (Array.isArray(hitIndices)) {
    coopLastSoloHitMines = hitIndices.slice();
  }
  if (coopSoloObservers.length === 0) return;
  if (coopActive() || coopViewingBoard() || coopHandoffPending) return;
  if (!coopSocketConnected || coopSelfPresenceCode === null) return;
  if (!coopPresenceOwner || !coopAllowsOthersToJoin() || !coopCanPublishSolo()) return;
  if (coopCurrentSoloPresenceKey() !== coopLastSoloPresenceSpec) {
    coopSendSoloPresence();
  }
  coopSend({
    type: 'solo-view',
    code: coopSelfPresenceCode,
    view: coopBuildSoloViewPayload(),
  });
}

function coopScheduleSoloPresence(delayMs = 0) {
  if (typeof document !== 'undefined' && document.visibilityState !== 'hidden' && !coopPresenceOwner) {
    coopClaimPresenceSlot();
  }
  if (coopSoloPresenceTimer !== null) {
    if (delayMs >= coopSoloPresenceDelay) return;
    clearTimeout(coopSoloPresenceTimer);
    coopSoloPresenceTimer = null;
  }
  coopSoloPresenceDelay = delayMs;
  coopSoloPresenceTimer = setTimeout(() => {
    coopSoloPresenceTimer = null;
    coopSoloPresenceDelay = Infinity;
    coopSendSoloPresence();
  }, delayMs);
}

function coopJoinFromMainPage(code) {
  coopJoiningCode = code;
  coopMainNotice = '';
  coopMainNoticeIsError = false;
  coopRenderLiveRooms();
  coopSendOrConnect({
    type: 'join',
    code,
    name: (settings.coopName || '').trim(),
  });
}

function coopObserveFromMainPage(code) {
  coopObservingCode = code;
  coopMainNotice = '';
  coopMainNoticeIsError = false;
  coopRenderLiveRooms();
  coopSendOrConnect({
    type: 'observe',
    code,
    name: (settings.coopName || '').trim(),
  });
}

function coopLiveRowTexts(r) {
  const gen = r.generatorId
    ? { id: r.generatorId, params: r.generatorParams || {} }
    : { id: BoardGenerators.DEFAULT_ID, params: {} };
  const sizeText = coopBoardLabel(r.width, r.height, r.mines, gen);
  const names = Array.isArray(r.players) && r.players.length > 0
    ? r.players.map((p) => p.name).join(', ')
    : (r.hostName || 'Player');
  const playersText = r.playerCount > 1 ? `${names} (${r.playerCount})` : names;
  const watching = r.observerCount > 0 ? ` \u00b7 ${r.observerCount} watching` : '';
  const statusText = coopFormatGameState(r.state) + watching;
  return { sizeText, playersText, statusText };
}

function coopBuildLiveRoomsTable(rooms, onJoin, onObserve) {
  const table = document.createElement('table');
  table.className = 'coop-live-table';
  table.dataset.selfCode = coopSelfPresenceCode || '';
  table.dataset.joiningCode = coopJoiningCode || '';
  table.dataset.observingCode = coopObservingCode || '';
  table.dataset.coopStatus = settings.coopStatus || 'open';
  const thead = document.createElement('thead');
  const hrow = document.createElement('tr');
  for (const label of ['Size', 'Players', 'Status', '']) {
    const th = document.createElement('th');
    th.textContent = label;
    hrow.appendChild(th);
  }
  thead.appendChild(hrow);
  const tbody = document.createElement('tbody');
  for (const r of rooms) {
    const tr = document.createElement('tr');
    tr.dataset.code = r.code || '';
    const { sizeText, playersText, statusText } = coopLiveRowTexts(r);

    const sizeTd = document.createElement('td');
    sizeTd.className = 'coop-live-size';
    sizeTd.textContent = sizeText;

    const playersTd = document.createElement('td');
    playersTd.className = 'coop-live-players';
    playersTd.textContent = playersText;

    const statusTd = document.createElement('td');
    statusTd.className = 'coop-live-status';
    statusTd.textContent = statusText;

    const actTd = document.createElement('td');
    actTd.className = 'coop-live-action';
    if (r.code && r.code === coopSelfPresenceCode) {
      const badge = document.createElement('span');
      badge.className = 'coop-live-self';
      badge.textContent = 'Your game';
      actTd.appendChild(badge);
    } else {
      const wrap = document.createElement('span');
      wrap.className = 'coop-live-actions';
      const busy = coopJoiningCode === r.code || coopObservingCode === r.code;

      const obsBtn = document.createElement('button');
      obsBtn.type = 'button';
      obsBtn.className = 'ui-button coop-live-observe-btn'
        + (settings.coopStatus === 'observe' ? ' coop-observe-primary' : '');
      obsBtn.disabled = busy;
      obsBtn.textContent = coopObservingCode === r.code ? 'Opening\u2026' : 'Observe';
      obsBtn.addEventListener('click', () => onObserve(r.code));

      const joinBtn = document.createElement('button');
      joinBtn.type = 'button';
      joinBtn.className = 'ui-button coop-live-join-btn';
      joinBtn.disabled = busy;
      joinBtn.textContent = coopJoiningCode === r.code ? 'Joining\u2026' : 'Join';
      joinBtn.addEventListener('click', () => onJoin(r.code));

      wrap.append(obsBtn, joinBtn);
      actTd.appendChild(wrap);
    }
    tr.append(sizeTd, playersTd, statusTd, actTd);
    tbody.appendChild(tr);
  }
  table.append(thead, tbody);
  return table;
}

function coopPatchLiveRoomsTableInPlace(listEl, rooms) {
  const table = listEl.firstElementChild;
  if (!table || table.tagName !== 'TABLE' || !table.tBodies || table.tBodies.length === 0) return false;
  if (table.dataset.selfCode !== (coopSelfPresenceCode || '')) return false;
  if (table.dataset.joiningCode !== (coopJoiningCode || '')) return false;
  if (table.dataset.observingCode !== (coopObservingCode || '')) return false;
  if (table.dataset.coopStatus !== (settings.coopStatus || 'open')) return false;
  const rows = table.tBodies[0].rows;
  if (rows.length !== rooms.length) return false;
  for (let i = 0; i < rooms.length; i++) {
    if (rows[i].dataset.code !== (rooms[i].code || '')) return false;
  }
  for (let i = 0; i < rooms.length; i++) {
    const tr = rows[i];
    const { sizeText, playersText, statusText } = coopLiveRowTexts(rooms[i]);
    if (tr.cells[0].textContent !== sizeText) tr.cells[0].textContent = sizeText;
    if (tr.cells[1].textContent !== playersText) tr.cells[1].textContent = playersText;
    if (tr.cells[2].textContent !== statusText) tr.cells[2].textContent = statusText;
  }
  return true;
}

function coopSetStatusPreference(nextStatus) {
  if (!['open', 'observe', 'private'].includes(nextStatus)) return;
  updateSettings({ coopStatus: nextStatus });
  coopBroadcastPrefs();
  if (nextStatus !== 'open') {
    coopWithdrawSoloPresence();
  } else {
    if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
      coopClaimPresenceSlot();
    }
    coopScheduleSoloPresence();
  }
  coopRenderLiveRooms();
}

function coopRenderLiveRooms() {
  if (!coopLiveRoomsEl) return;
  if (coopServerState === 'mismatch' && !coopActive() && !coopViewingBoard()) {
    // Replaces the panel; the next ready render rebuilds it.
    coopLiveRoomsEl.hidden = false;
    const notice = document.createElement('div');
    notice.id = 'coop-mismatch-notice';
    notice.setAttribute('role', 'alert');
    notice.textContent = coopServerError + ' ';
    notice.appendChild(coopReloadButton());
    coopLiveRoomsEl.replaceChildren(notice);
    return;
  }
  if (coopServerState !== 'ready' || coopActive() || coopViewingBoard()) {
    coopLiveRoomsEl.hidden = true;
    return;
  }
  coopLiveRoomsEl.hidden = false;

  let head = document.getElementById('coop-live-head');
  let noticeEl = document.getElementById('coop-main-notice');
  let obsEl = document.getElementById('coop-solo-observers');
  let listEl = document.getElementById('coop-live-list');

  if (!head || !noticeEl || !obsEl || !listEl) {
    head = document.createElement('div');
    head.id = 'coop-live-head';

    const title = document.createElement('strong');
    title.id = 'coop-live-title';

    const nameWrap = document.createElement('label');
    nameWrap.className = 'coop-inline-name';
    nameWrap.textContent = 'Name ';
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.id = 'coop-main-name-input';
    nameInput.maxLength = 20;
    nameInput.placeholder = 'Player';
    const commitName = () => {
      const cleaned = nameInput.value.slice(0, 20);
      if (cleaned !== settings.coopName) {
        updateSettings({ coopName: cleaned });
        coopBroadcastPrefs();
        coopScheduleSoloPresence();
      }
    };
    nameInput.addEventListener('input', commitName);
    nameInput.addEventListener('change', commitName);
    nameWrap.appendChild(nameInput);

    const statusGroup = document.createElement('div');
    statusGroup.id = 'coop-status-group';
    statusGroup.className = 'coop-status-group';
    statusGroup.setAttribute('role', 'group');
    statusGroup.setAttribute('aria-label', 'Sharing status');
    const choices = [
      ['open', 'coop-status-open-btn', 'Open to join', 'List your live games in Open games so others can watch or join.'],
      ['observe', 'coop-status-observe-btn', 'I observe', 'Keep your own board hidden while you watch other open games.'],
      ['private', 'coop-status-private-btn', 'Private', 'Keep your games off Open games until you change status.'],
    ];
    for (const [val, id, label, tip] of choices) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = id;
      btn.className = 'ui-button coop-status-btn';
      btn.dataset.status = val;
      btn.textContent = label;
      btn.title = tip;
      btn.addEventListener('click', () => coopSetStatusPreference(val));
      statusGroup.appendChild(btn);
    }

    const reconnectBtn = document.createElement('button');
    reconnectBtn.type = 'button';
    reconnectBtn.id = 'coop-main-reconnect-btn';
    reconnectBtn.className = 'ui-button';
    reconnectBtn.textContent = 'Reconnect';
    reconnectBtn.addEventListener('click', coopOpenWebSocket);

    head.append(title, nameWrap, statusGroup, reconnectBtn);

    noticeEl = document.createElement('div');
    noticeEl.id = 'coop-main-notice';
    noticeEl.setAttribute('role', 'status');

    obsEl = document.createElement('div');
    obsEl.id = 'coop-solo-observers';
    obsEl.hidden = true;

    listEl = document.createElement('div');
    listEl.id = 'coop-live-list';

    coopLiveRoomsEl.replaceChildren(head, noticeEl, obsEl, listEl);
  }

  const titleEl = document.getElementById('coop-live-title');
  if (titleEl) {
    titleEl.textContent = coopLiveRooms.length > 0
      ? `Open games (${coopLiveRooms.length})`
      : 'Open games';
  }

  const mainNameInput = document.getElementById('coop-main-name-input');
  if (mainNameInput && document.activeElement !== mainNameInput) {
    const wanted = settings.coopName || '';
    if (mainNameInput.value !== wanted) mainNameInput.value = wanted;
  }

  const currentStatus = settings.coopStatus || 'open';
  const statusGroup = document.getElementById('coop-status-group');
  if (statusGroup) {
    for (const btn of statusGroup.querySelectorAll('.coop-status-btn')) {
      const active = btn.dataset.status === currentStatus;
      btn.classList.toggle('coop-status-active', active);
      btn.classList.toggle('coop-private-active', active && currentStatus === 'private');
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  }

  const reconnectBtn = document.getElementById('coop-main-reconnect-btn');
  if (reconnectBtn) reconnectBtn.hidden = coopSocketConnected;

  if (coopMainNotice === '') {
    if (!noticeEl.hidden) {
      noticeEl.hidden = true;
      noticeEl.textContent = '';
    }
  } else {
    noticeEl.hidden = false;
    noticeEl.className = coopMainNoticeIsError ? 'coop-main-notice-error' : '';
    const msgSpan = document.createElement('span');
    msgSpan.textContent = coopMainNotice;
    const dismissBtn = document.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'ui-button coop-notice-dismiss';
    dismissBtn.textContent = 'Dismiss';
    dismissBtn.addEventListener('click', () => {
      coopMainNotice = '';
      coopMainNoticeIsError = false;
      coopRenderLiveRooms();
    });
    noticeEl.replaceChildren(msgSpan, dismissBtn);
  }

  const showObs = currentStatus === 'open' && coopSoloObservers.length > 0;
  const obsKey = showObs ? JSON.stringify(coopSoloObservers) : '';
  if (obsEl.dataset.obsKey !== obsKey) {
    obsEl.dataset.obsKey = obsKey;
    if (!showObs) {
      obsEl.hidden = true;
      obsEl.textContent = '';
    } else {
      obsEl.hidden = false;
      const label = document.createElement('span');
      label.className = 'coop-solo-obs-label';
      label.textContent = 'Watching your game:';
      const nodes = [label];
      for (const obs of coopSoloObservers) {
        const chip = document.createElement('span');
        chip.className = 'coop-observer-chip';
        chip.append(obs.name);

        const inviteBtn = document.createElement('button');
        inviteBtn.type = 'button';
        inviteBtn.className = 'ui-button coop-invite-btn';
        inviteBtn.disabled = Boolean(obs.invited);
        inviteBtn.textContent = obs.invited ? 'Invited' : 'Invite';
        inviteBtn.setAttribute('aria-label', 'Invite ' + obs.name);
        inviteBtn.addEventListener('click', () => {
          coopSend({ type: 'invite-observer', observerId: obs.id });
        });

        const kickBtn = document.createElement('button');
        kickBtn.type = 'button';
        kickBtn.className = 'ui-button coop-kick-btn';
        kickBtn.textContent = 'Remove';
        kickBtn.setAttribute('aria-label', 'Remove observer ' + obs.name);
        kickBtn.addEventListener('click', () => {
          coopSend({ type: 'kick-observer', observerId: obs.id });
        });

        chip.append(inviteBtn, kickBtn);
        nodes.push(chip);
      }
      obsEl.replaceChildren(...nodes);
    }
  }

  const listKey = JSON.stringify({
    status: currentStatus,
    self: coopSelfPresenceCode,
    joining: coopJoiningCode,
    observing: coopObservingCode,
    rooms: coopLiveRooms,
  });
  if (listEl.dataset.listKey !== listKey) {
    listEl.dataset.listKey = listKey;
    if (coopLiveRooms.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'coop-live-empty';
      empty.textContent = currentStatus === 'open'
        ? 'No open games right now.'
        : (currentStatus === 'observe'
          ? 'No open games right now. Switch to Open to join when ready to play with others.'
          : 'No open games right now. Your game is private.');
      listEl.replaceChildren(empty);
    } else if (!coopPatchLiveRoomsTableInPlace(listEl, coopLiveRooms)) {
      listEl.replaceChildren(
        coopBuildLiveRoomsTable(coopLiveRooms, coopJoinFromMainPage, coopObserveFromMainPage));
    }
  }
}

function coopHandleHandoffRequest(msg) {
  if (!msg || typeof msg.handoffId !== 'string') return;
  const open = coopAllowsOthersToJoin();
  if (coopViewingBoard() || coopActive() || !open || !coopCanPublishSolo() || coopSelfPresenceCode !== msg.code) {
    coopSend({
      type: 'handoff-decline',
      handoffId: msg.handoffId,
      reason: open ? 'unavailable' : 'room_closed',
    });
    return;
  }

  if (gameState === 'won' || gameState === 'lost') {
    flushPendingResult();
  }

  const size = cells.length;
  let revealedBits = '';
  let flaggedBits = '';
  let minesBits = '';
  for (let i = 0; i < size; i++) {
    revealedBits += cells[i].revealed ? '1' : '0';
    flaggedBits += cells[i].flagged ? '1' : '0';
    if (minesPlaced) minesBits += cells[i].mine ? '1' : '0';
  }

  const hitMines = [];
  if (gameState === 'lost') {
    const els = finishedBoardCells();
    for (let i = 0; i < size; i++) {
      if (cells[i].mine && els[i] && els[i].classList.contains('mine-hit')) hitMines.push(i);
    }
    if (hitMines.length === 0) {
      coopSend({ type: 'handoff-decline', handoffId: msg.handoffId, reason: 'unavailable' });
      return;
    }
  }

  const snapElapsedMs = gameState === 'ready'
    ? 0
    : (gameState === 'playing' ? Math.round(elapsedMs()) : Math.round(finalTimeMs));
  const ownerStats = {
    clicks: boardChangingClicks,
    reveals: Math.max(0, boardChangingClicks - chordClicks - flagsPlaced - flagsRemoved),
    chords: chordClicks,
    flagsPlaced,
    flagsRemoved,
  };
  const gaCount = Array.isArray(guardianAngelDetails) ? guardianAngelDetails.length : 0;

  clearPresses();
  leftDown = false;
  chordGesture = false;
  pendingRightPress = null;
  clearInterval(timerInterval);
  timerInterval = null;
  // The play span ends only when the room is entered (room-state): a
  // handoff the server refuses or that times out goes back to this board.
  coopHandoffPending = true;
  if (coopHandoffTimer !== null) clearTimeout(coopHandoffTimer);
  coopHandoffTimer = setTimeout(() => {
    coopHandoffTimer = null;
    if (coopHandoffPending) {
      coopHandoffPending = false;
      coopResumeSoloTimerIfNeeded();
      coopSetMainNotice('Join request timed out.', true);
      coopScheduleSoloPresence();
    }
  }, COOP_HANDOFF_TIMEOUT_MS);

  coopRememberSoloReturn();
  coopSend({
    type: 'handoff-state',
    handoffId: msg.handoffId,
    name: (settings.coopName || '').trim(),
    allowJoin: coopAllowsOthersToJoin(),
    config: { width: config.width, height: config.height, mines: config.mines },
    generator: gameGenerator || activeGenerator(),
    guardianAngel: Boolean(settings.guardianAngel),
    snapshot: {
      state: gameState,
      minesPlaced: Boolean(minesPlaced),
      revealedBits,
      flaggedBits,
      ...(minesPlaced ? { minesBits } : {}),
      ...(gameState === 'lost' ? { hitMines } : {}),
      elapsedMs: snapElapsedMs,
      guardianAngelCount: gaCount,
      ownerStats,
    },
  });
}

function coopSendSoloViewNow() {
  if (coopActive() || coopViewingBoard() || coopHandoffPending) return;
  if (!coopSocketConnected || coopSelfPresenceCode === null) return;
  if (!coopAllowsOthersToJoin() || !coopCanPublishSolo()) return;
  if (coopCurrentSoloPresenceKey() !== coopLastSoloPresenceSpec) {
    coopSendSoloPresence();
  }
  coopSend({
    type: 'solo-view',
    code: coopSelfPresenceCode,
    view: coopBuildSoloViewPayload(),
  });
}

function coopRenderBar() {
  if (!coopViewingBoard()) {
    coopBar.hidden = true;
    coopBar.textContent = '';
    return;
  }
  coopBar.hidden = false;
  const observingSolo = coopObservingSolo();
  const isObserver = coopIsObserver();
  const code = observingSolo ? coopSoloWatch.code : coopRoom.code;
  const shareUrl = observingSolo ? '' : coopShareUrlForRoom(code);
  const roleKey = isObserver ? 'observer' : 'player';
  const controlsKey = (observingSolo ? 'solo' : 'room') + '|' + code + '|' + roleKey + '|' + shareUrl;

  let controls = document.getElementById('coop-controls');
  let inviteBanner = document.getElementById('coop-invite-banner');
  let roster = document.getElementById('coop-roster');
  let live = document.getElementById('coop-live-status');

  if (!controls || !inviteBanner || !roster || !live || controls.dataset.controlsKey !== controlsKey) {
    controls = document.createElement('div');
    controls.id = 'coop-controls';
    controls.dataset.controlsKey = controlsKey;

    if (isObserver) {
      const modeBadge = document.createElement('span');
      modeBadge.id = 'coop-observing-badge';
      modeBadge.className = 'coop-observing-badge';
      modeBadge.textContent = 'Observing';
      controls.appendChild(modeBadge);
    }

    const codeSpan = document.createElement('span');
    codeSpan.className = 'coop-room-code';
    codeSpan.textContent = (observingSolo ? 'Game ' : 'Room ') + code;
    controls.appendChild(codeSpan);

    if (!observingSolo && !isObserver) {
      const urlSpan = document.createElement('span');
      urlSpan.className = 'coop-share-url';
      urlSpan.textContent = shareUrl;
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.id = 'coop-copy-link-btn';
      copyBtn.className = 'ui-button';
      copyBtn.textContent = 'Copy link';
      copyBtn.addEventListener('click', () => coopCopyShareLink(copyBtn, shareUrl));
      controls.append(urlSpan, copyBtn);
    }

    const nameWrap = document.createElement('label');
    nameWrap.className = 'coop-inline-name';
    nameWrap.textContent = 'Name ';
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.id = 'coop-inroom-name';
    nameInput.maxLength = 20;
    const commitRename = () => {
      const val = nameInput.value.trim().slice(0, 20);
      if (val !== settings.coopName) coopPersistSettingPatch({ coopName: val });
      coopSend({ type: 'rename', name: val });
    };
    nameInput.addEventListener('change', commitRename);
    nameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        commitRename();
        nameInput.blur();
      }
    });
    nameWrap.appendChild(nameInput);
    controls.appendChild(nameWrap);

    if (!isObserver) {
      const gaBtn = document.createElement('button');
      gaBtn.type = 'button';
      gaBtn.id = 'coop-ga-btn';
      gaBtn.className = 'ui-button';
      gaBtn.addEventListener('click', () => {
        if (coopRoom) coopSend({ type: 'configure', guardianAngel: !coopRoom.guardianAngel });
      });

      const allowJoinBtn = document.createElement('button');
      allowJoinBtn.type = 'button';
      allowJoinBtn.id = 'coop-allow-join-btn';
      allowJoinBtn.className = 'ui-button';
      allowJoinBtn.addEventListener('click', () => {
        if (!coopRoom || coopRoom.selfId !== coopRoom.hostId) return;
        const next = !coopRoom.allowJoin;
        coopPersistSettingPatch({ coopStatus: next ? 'open' : 'private' });
        coopSend({ type: 'set-allow-join', allowJoin: next });
      });

      const touchBtn = document.createElement('button');
      touchBtn.type = 'button';
      touchBtn.id = 'coop-touch-btn';
      touchBtn.className = 'ui-button';
      touchBtn.addEventListener('click', () => {
        coopTouchMode = coopTouchMode === 'open' ? 'flag' : 'open';
        touchBtn.textContent = 'Tap: ' + coopTouchMode;
      });

      controls.append(gaBtn, allowJoinBtn, touchBtn);
    } else {
      const obsJoinBtn = document.createElement('button');
      obsJoinBtn.type = 'button';
      obsJoinBtn.id = 'coop-observer-join-btn';
      obsJoinBtn.className = 'ui-button';
      obsJoinBtn.textContent = 'Join game';
      obsJoinBtn.addEventListener('click', () => {
        const targetCode = coopSoloWatch ? coopSoloWatch.code : (coopRoom ? coopRoom.code : null);
        if (!targetCode) return;
        coopJoiningCode = targetCode;
        coopRenderBar();
        coopSend({
          type: 'join',
          code: targetCode,
          name: (settings.coopName || '').trim(),
        });
      });
      controls.appendChild(obsJoinBtn);
    }

    const leaveBtn = document.createElement('button');
    leaveBtn.type = 'button';
    leaveBtn.id = 'coop-leave-btn';
    leaveBtn.className = 'ui-button';
    leaveBtn.textContent = isObserver ? 'Stop observing' : 'Leave';
    leaveBtn.addEventListener('click', coopLeaveRoomAction);
    controls.appendChild(leaveBtn);

    inviteBanner = document.createElement('div');
    inviteBanner.id = 'coop-invite-banner';
    inviteBanner.hidden = true;
    inviteBanner.setAttribute('role', 'status');

    roster = document.createElement('div');
    roster.id = 'coop-roster';
    live = document.createElement('div');
    live.id = 'coop-live-status';
    live.setAttribute('aria-live', 'polite');
    coopBar.replaceChildren(controls, inviteBanner, roster, live);
  }

  const nameInput = document.getElementById('coop-inroom-name');
  if (nameInput && document.activeElement !== nameInput) {
    let wantedName = settings.coopName || '';
    if (coopRoom !== null) {
      const list = isObserver ? (coopRoom.observers || []) : coopRoom.players;
      const selfEntry = list.find((p) => p.id === coopRoom.selfId);
      if (selfEntry) wantedName = selfEntry.name;
    } else if (coopSoloWatch !== null) {
      const selfEntry = (coopSoloWatch.observers || []).find((o) => o.id === coopSoloWatch.selfId);
      if (selfEntry) wantedName = selfEntry.name;
    }
    if (nameInput.value !== wantedName) nameInput.value = wantedName;
  }

  if (!isObserver && coopRoom) {
    const gaBtn = document.getElementById('coop-ga-btn');
    if (gaBtn) {
      gaBtn.textContent = 'Guardian Angel: ' + (coopRoom.guardianAngel ? 'on' : 'off');
      gaBtn.disabled = !coopCanConfigureRoom();
      gaBtn.title = gaBtn.disabled
        ? 'Only the room host can change settings while a game is in progress.'
        : 'Toggle Guardian Angel for this co-op room';
    }

    const allowJoinBtn = document.getElementById('coop-allow-join-btn');
    if (allowJoinBtn) {
      const allow = coopRoom.allowJoin !== false;
      allowJoinBtn.textContent = 'Allow others to join: ' + (allow ? 'on' : 'off');
      allowJoinBtn.classList.toggle('coop-private-active', !allow);
      allowJoinBtn.disabled = coopRoom.selfId !== coopRoom.hostId;
      allowJoinBtn.title = allowJoinBtn.disabled
        ? 'Only the room host can change whether others can join.'
        : 'Turn off to hide this room from Open games and block new joins. Current teammates and observers stay in until kicked or they leave.';
    }

    const touchBtn = document.getElementById('coop-touch-btn');
    if (touchBtn) {
      touchBtn.hidden = !(coopShowTouchControls || (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(pointer: coarse)').matches));
      touchBtn.textContent = 'Tap: ' + coopTouchMode;
    }
  } else {
    const obsJoinBtn = document.getElementById('coop-observer-join-btn');
    if (obsJoinBtn) {
      const canJoin = coopSoloWatch !== null
        || (coopRoom !== null && coopRoom.allowJoin !== false && coopRoom.players.length < 8);
      const joiningThis = coopJoiningCode !== null && coopJoiningCode === code;
      obsJoinBtn.hidden = !canJoin;
      obsJoinBtn.disabled = joiningThis;
      obsJoinBtn.textContent = joiningThis ? 'Joining\u2026' : 'Join game';
    }
  }

  if (!isObserver || coopPendingInvite === null) {
    if (!inviteBanner.hidden || inviteBanner.textContent !== '') {
      inviteBanner.hidden = true;
      inviteBanner.textContent = '';
      inviteBanner.dataset.inviteKey = '';
    }
  } else {
    const invKey = coopPendingInvite.code + '|' + coopPendingInvite.fromName + '|' + Boolean(coopPendingInvite.accepting);
    if (inviteBanner.dataset.inviteKey !== invKey) {
      inviteBanner.dataset.inviteKey = invKey;
      inviteBanner.hidden = false;
      const text = document.createElement('span');
      text.textContent = `${coopPendingInvite.fromName} invited you to play along`;
      const acceptBtn = document.createElement('button');
      acceptBtn.type = 'button';
      acceptBtn.id = 'coop-invite-accept-btn';
      acceptBtn.className = 'ui-button coop-invite-accept-btn';
      acceptBtn.disabled = Boolean(coopPendingInvite.accepting);
      acceptBtn.textContent = coopPendingInvite.accepting ? 'Joining\u2026' : 'Accept';
      acceptBtn.addEventListener('click', () => {
        if (!coopPendingInvite || coopPendingInvite.accepting) return;
        coopPendingInvite.accepting = true;
        coopRenderBar();
        coopSend({ type: 'accept-invite' });
      });
      const declineBtn = document.createElement('button');
      declineBtn.type = 'button';
      declineBtn.id = 'coop-invite-decline-btn';
      declineBtn.className = 'ui-button';
      declineBtn.disabled = Boolean(coopPendingInvite.accepting);
      declineBtn.textContent = 'Decline';
      declineBtn.addEventListener('click', () => {
        coopPendingInvite = null;
        coopSend({ type: 'decline-invite' });
        coopRenderBar();
      });
      inviteBanner.replaceChildren(text, acceptBtn, declineBtn);
    }
  }

  const rosterNodes = [];
  const nowPerf = performance.now();
  if (coopRoom !== null) {
    const isSelfHost = !isObserver && coopRoom.selfId === coopRoom.hostId;
    for (const p of coopRoom.players) {
      const remMs = coopLockoutRemainingMs(p.id, nowPerf);
      const chip = document.createElement('span');
      chip.dataset.playerId = p.id;
      chip.className = 'coop-player-chip'
        + (p.id === coopRoom.selfId ? ' coop-self' : '')
        + (remMs > 0 ? ' coop-player-locked' : '');
      const dot = document.createElement('span');
      dot.className = 'coop-dot';
      dot.style.setProperty('--coop-color', p.color);
      const tags = [];
      if (p.id === coopRoom.selfId) tags.push('you');
      if (p.id === coopRoom.hostId) tags.push('host');
      const suffix = tags.length > 0 ? ` (${tags.join(', ')})` : '';
      const opened = gameState !== 'ready' && p.gameStats.openedSafe > 0 ? ` \u00b7 ${p.gameStats.openedSafe}` : '';
      const lockBadge = document.createElement('span');
      lockBadge.className = 'coop-lockout-badge';
      lockBadge.textContent = remMs > 0 ? ` \u00b7 locked ${Math.max(1, Math.ceil(remMs / 1000))}s` : '';
      chip.append(dot, p.name + suffix + opened, lockBadge);
      if (isSelfHost && p.id !== coopRoom.selfId) {
        const kickBtn = document.createElement('button');
        kickBtn.type = 'button';
        kickBtn.className = 'ui-button coop-kick-btn';
        kickBtn.textContent = 'Kick';
        kickBtn.setAttribute('aria-label', 'Kick ' + p.name);
        kickBtn.addEventListener('click', () => {
          coopSend({ type: 'kick', playerId: p.id });
        });
        chip.appendChild(kickBtn);
      }
      rosterNodes.push(chip);
    }

    const observers = Array.isArray(coopRoom.observers) ? coopRoom.observers : [];
    if (observers.length > 0) {
      const obsLabel = document.createElement('span');
      obsLabel.className = 'coop-roster-sep';
      obsLabel.textContent = 'Watching:';
      rosterNodes.push(obsLabel);
      for (const o of observers) {
        const chip = document.createElement('span');
        chip.className = 'coop-observer-chip' + (isObserver && o.id === coopRoom.selfId ? ' coop-self' : '');
        const tag = isObserver && o.id === coopRoom.selfId ? ' (you)' : '';
        chip.append(o.name + tag);
        if (!isObserver) {
          const inviteBtn = document.createElement('button');
          inviteBtn.type = 'button';
          inviteBtn.className = 'ui-button coop-invite-btn';
          inviteBtn.disabled = Boolean(o.invitedBy) || coopRoom.players.length >= 8;
          inviteBtn.textContent = o.invitedBy ? 'Invited' : 'Invite';
          inviteBtn.setAttribute('aria-label', 'Invite ' + o.name);
          inviteBtn.addEventListener('click', () => {
            coopSend({ type: 'invite-observer', observerId: o.id });
          });
          chip.appendChild(inviteBtn);
        }
        if (isSelfHost) {
          const kickBtn = document.createElement('button');
          kickBtn.type = 'button';
          kickBtn.className = 'ui-button coop-kick-btn';
          kickBtn.textContent = 'Kick';
          kickBtn.setAttribute('aria-label', 'Kick observer ' + o.name);
          kickBtn.addEventListener('click', () => {
            coopSend({ type: 'kick-observer', observerId: o.id });
          });
          chip.appendChild(kickBtn);
        }
        rosterNodes.push(chip);
      }
    }
  } else if (coopSoloWatch !== null) {
    const hostChip = document.createElement('span');
    hostChip.className = 'coop-player-chip';
    const dot = document.createElement('span');
    dot.className = 'coop-dot';
    dot.style.setProperty('--coop-color', '#1976d2');
    hostChip.append(dot, coopSoloWatch.hostName + ' (playing)');
    rosterNodes.push(hostChip);

    const observers = Array.isArray(coopSoloWatch.observers) ? coopSoloWatch.observers : [];
    if (observers.length > 0) {
      const obsLabel = document.createElement('span');
      obsLabel.className = 'coop-roster-sep';
      obsLabel.textContent = 'Watching:';
      rosterNodes.push(obsLabel);
      for (const o of observers) {
        const chip = document.createElement('span');
        chip.className = 'coop-observer-chip' + (o.id === coopSoloWatch.selfId ? ' coop-self' : '');
        chip.textContent = o.name + (o.id === coopSoloWatch.selfId ? ' (you)' : '');
        rosterNodes.push(chip);
      }
    }
  }
  roster.replaceChildren(...rosterNodes);

  if (coopServerState === 'mismatch') {
    live.className = 'coop-status-error';
    live.textContent = coopServerError + ' ';
    live.appendChild(coopReloadButton());
  } else if (!coopSocketConnected) {
    live.className = 'coop-status-error';
    live.textContent = 'Disconnected from co-op server. ';
    const reconnectBtn = document.createElement('button');
    reconnectBtn.type = 'button';
    reconnectBtn.className = 'ui-button';
    reconnectBtn.textContent = 'Reconnect';
    reconnectBtn.addEventListener('click', () => {
      if (coopSoloWatch) coopPendingObserveCode = coopSoloWatch.code;
      else if (coopRoom) {
        if (coopRoom.selfRole === 'observer') coopPendingObserveCode = coopRoom.code;
        else coopPendingJoinCode = coopRoom.code;
      }
      coopConnectAndSync();
    });
    live.appendChild(reconnectBtn);
  } else if (coopRejoinCode !== null) {
    live.className = '';
    live.textContent = `Rejoining ${coopRejoinCode}\u2026`;
  } else if (coopSelfLockedOut()) {
    live.className = 'coop-status-error';
    live.textContent = `Locked out after hitting a mine \u2014 ${coopSelfLockoutRemainingSec()}s left`;
  } else {
    live.className = coopLiveIsError ? 'coop-status-error' : '';
    live.textContent = coopLiveMessage;
  }
}

function coopExitToOrigin(noticeText = '', isError = false) {
  coopClearAllInFlightPresses(false);
  coopRejoinCode = null;
  coopRoom = null;
  coopSoloWatch = null;
  coopSoloObservers = [];
  coopPendingInvite = null;
  coopPendingJoinCode = null;
  coopPendingObserveCode = null;
  coopCustomEditing = false;
  coopJoiningCode = null;
  coopObservingCode = null;
  coopClearHandoffPending();
  coopUpdateUrlCode(null);
  coopResetGameShell();
  const saved = coopRestoreSoloState();
  if (saved !== null && saved.playMode !== 'coop') {
    chooseGame(saved.difficulty, saved.playMode);
    if (noticeText) coopSetMainNotice(noticeText, isError);
    return;
  }
  coopSyncBoardVisibility();
  if (coopActive()) {
    if (noticeText) coopLobbyMessage = noticeText;
    coopRenderLobby();
    coopFetchInfoAndRender();
  } else if (noticeText) {
    coopSetMainNotice(noticeText, isError);
  }
  syncGameSidebar();
  syncResultClearance();
}

function coopLeaveRoomAction() {
  coopSendLeave();
  coopExitToOrigin();
}

function coopBackToNormal() {
  const saved = coopRestoreSoloState();
  const targetMode = (saved && saved.playMode && saved.playMode !== 'coop')
    ? saved.playMode : 'standard';
  const targetDiff = saved ? saved.difficulty : settings.difficulty;
  coopPendingJoinCode = null;
  coopPendingObserveCode = null;
  coopAutoJoinSingleRoom = false;
  coopUpdateUrlCode(null);
  if (coopServerState !== 'ready') coopDisconnectSocket();
  chooseGame(targetDiff, targetMode);
}

function coopRenderLobbyRoomsOnly() {
  const listWrap = document.getElementById('coop-lobby-rooms-list');
  if (!listWrap) {
    coopRenderLobby();
    return;
  }
  const rooms = coopLiveRooms;
  if (rooms.length === 0) {
    const empty = document.createElement('span');
    empty.textContent = 'No open games on this server yet.';
    listWrap.replaceChildren(empty);
    return;
  }
  const list = document.createElement('div');
  list.className = 'coop-room-list';
  for (const r of rooms) {
    const row = document.createElement('div');
    row.className = 'coop-room-row';
    const meta = document.createElement('div');
    meta.className = 'coop-room-meta';
    const codeEl = document.createElement('strong');
    codeEl.textContent = r.code;
    const infoEl = document.createElement('span');
    const names = Array.isArray(r.players) && r.players.length > 0
      ? r.players.map((p) => p.name).join(', ')
      : (r.hostName || 'Player');
    const watching = r.observerCount > 0 ? ` \u00b7 ${r.observerCount} watching` : '';
    infoEl.textContent = `${r.width}\u00d7${r.height}/${r.mines} \u00b7 ${r.playerCount} ${r.playerCount === 1 ? 'player' : 'players'} (${names}) \u00b7 ${r.state}${watching}`;
    meta.append(codeEl, infoEl);

    const actions = document.createElement('div');
    actions.className = 'coop-live-actions';
    const obsBtn = document.createElement('button');
    obsBtn.type = 'button';
    obsBtn.className = 'ui-button coop-live-observe-btn';
    obsBtn.textContent = 'Observe';
    obsBtn.addEventListener('click', () => {
      coopLobbyMessage = '';
      const nameEl = document.getElementById('coop-name-input');
      coopSendOrConnect({
        type: 'observe',
        code: r.code,
        name: ((nameEl ? nameEl.value : '') || settings.coopName || '').trim(),
      });
    });

    const joinBtn = document.createElement('button');
    joinBtn.type = 'button';
    joinBtn.className = 'ui-button';
    joinBtn.textContent = 'Join';
    joinBtn.addEventListener('click', () => {
      coopLobbyMessage = '';
      const nameEl = document.getElementById('coop-name-input');
      coopSendOrConnect({
        type: 'join',
        code: r.code,
        name: ((nameEl ? nameEl.value : '') || settings.coopName || '').trim(),
      });
    });
    actions.append(obsBtn, joinBtn);
    row.append(meta, actions);
    list.appendChild(row);
  }
  listWrap.replaceChildren(list);
}

function coopRenderLobby() {
  if (!coopActive() || coopViewingBoard()) return;
  coopSyncBoardVisibility();
  coopLobby.textContent = '';

  const head = document.createElement('h2');
  head.className = 'coop-lobby-head';
  head.textContent = 'Co-op';

  if (coopServerState === 'checking' || coopServerState === 'idle') {
    coopLobby.dataset.mode = coopServerState;
    const p = document.createElement('p');
    p.className = 'coop-lobby-lead';
    p.textContent = 'Connecting to co-op server\u2026';
    coopLobby.append(head, p);
    return;
  }

  if (coopServerState === 'mismatch') {
    coopLobby.dataset.mode = 'mismatch';
    const p = document.createElement('p');
    p.className = 'coop-lobby-lead';
    p.setAttribute('role', 'alert');
    p.textContent = coopServerError;
    const row = document.createElement('div');
    row.className = 'coop-lobby-row';
    const reloadBtn = coopReloadButton();
    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'ui-button';
    backBtn.textContent = 'Back to Normal';
    backBtn.addEventListener('click', coopBackToNormal);
    row.append(reloadBtn, backBtn);
    coopLobby.append(head, p, row);
    return;
  }

  if (coopServerState === 'unavailable') {
    coopLobby.dataset.mode = 'unavailable';
    const p = document.createElement('p');
    p.className = 'coop-lobby-lead';
    p.textContent = 'Co-op requires a Minesweeper co-op server. Start it from the project folder so teammates can join:';
    const cmd = document.createElement('pre');
    cmd.className = 'coop-lobby-code-block';
    cmd.textContent = 'node coop-server.js';
    const detail = document.createElement('p');
    detail.textContent = coopServerError || 'No co-op endpoint answered on this origin.';
    const row = document.createElement('div');
    row.className = 'coop-lobby-row';
    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.className = 'ui-button';
    retryBtn.textContent = 'Retry';
    retryBtn.addEventListener('click', coopConnectAndSync);
    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'ui-button';
    backBtn.textContent = 'Back to Normal';
    backBtn.addEventListener('click', coopBackToNormal);
    row.append(retryBtn, backBtn);
    coopLobby.append(head, p, cmd, detail, row);
    return;
  }

  coopLobby.dataset.mode = 'ready';
  const lead = document.createElement('p');
  lead.className = 'coop-lobby-lead';
  lead.textContent = 'Play together on one shared board, or observe live games.';
  coopLobby.append(head, lead);
  if (coopSocketFailure !== '') {
    const lost = document.createElement('p');
    lost.id = 'coop-lobby-connection';
    lost.className = 'coop-lobby-status';
    lost.setAttribute('role', 'alert');
    lost.textContent = coopSocketFailure + ' ';
    const reconnectBtn = document.createElement('button');
    reconnectBtn.type = 'button';
    reconnectBtn.className = 'ui-button';
    reconnectBtn.textContent = 'Reconnect';
    reconnectBtn.addEventListener('click', coopConnectAndSync);
    lost.appendChild(reconnectBtn);
    coopLobby.appendChild(lost);
  }

  const nameSec = document.createElement('div');
  nameSec.className = 'coop-lobby-section';
  const nameRow = document.createElement('div');
  nameRow.className = 'coop-lobby-row';
  const nameLabel = document.createElement('label');
  nameLabel.textContent = 'Your name ';
  const nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.id = 'coop-name-input';
  nameInput.maxLength = 20;
  nameInput.placeholder = 'Player';
  nameInput.value = settings.coopName || '';
  nameInput.addEventListener('input', () => {
    const cleaned = nameInput.value.slice(0, 20);
    if (cleaned !== settings.coopName) {
      updateSettings({ coopName: cleaned });
      coopBroadcastPrefs();
    }
  });
  nameLabel.appendChild(nameInput);
  nameRow.appendChild(nameLabel);
  nameSec.appendChild(nameRow);
  coopLobby.appendChild(nameSec);

  const createSec = document.createElement('div');
  createSec.className = 'coop-lobby-section';
  const createRow = document.createElement('div');
  createRow.className = 'coop-lobby-row';
  const createBtn = document.createElement('button');
  createBtn.type = 'button';
  createBtn.id = 'coop-create-btn';
  createBtn.className = 'ui-button';
  createBtn.textContent = 'Create room';
  createBtn.addEventListener('click', () => {
    coopLobbyMessage = '';
    const gen = activeGenerator();
    const infeasible = BoardGenerators.infeasibleReason(gen, config.width, config.height, config.mines);
    if (infeasible !== null) {
      coopLobbyMessage = `${BoardGenerators.byId(gen.id).label} cannot run on ${config.width}\u00d7${config.height}: ${infeasible}`;
      coopRenderLobby();
      return;
    }
    coopSendOrConnect({
      type: 'create',
      name: (nameInput.value || settings.coopName || '').trim(),
      allowJoin: coopAllowsOthersToJoin(),
      config: { width: config.width, height: config.height, mines: config.mines },
      generator: gen,
      guardianAngel: settings.guardianAngel,
    });
  });
  const lobbyAllowBtn = document.createElement('button');
  lobbyAllowBtn.type = 'button';
  lobbyAllowBtn.id = 'coop-lobby-allow-join-btn';
  const allowOpen = coopAllowsOthersToJoin();
  lobbyAllowBtn.className = 'ui-button' + (allowOpen ? '' : ' coop-private-active');
  lobbyAllowBtn.textContent = 'Allow others to join: ' + (allowOpen ? 'on' : 'off');
  lobbyAllowBtn.addEventListener('click', () => {
    const next = !coopAllowsOthersToJoin();
    updateSettings({ coopStatus: next ? 'open' : 'private' });
    coopBroadcastPrefs();
    lobbyAllowBtn.textContent = 'Allow others to join: ' + (next ? 'on' : 'off');
    lobbyAllowBtn.classList.toggle('coop-private-active', !next);
  });
  const setupSummary = document.createElement('span');
  setupSummary.textContent = coopBoardLabel(config.width, config.height, config.mines, activeGenerator())
    + ' \u00b7 Guardian Angel ' + (settings.guardianAngel ? 'on' : 'off');
  createRow.append(createBtn, lobbyAllowBtn, setupSummary);
  createSec.appendChild(createRow);
  coopLobby.appendChild(createSec);

  const roomsSec = document.createElement('div');
  roomsSec.className = 'coop-lobby-section';
  const roomsHead = document.createElement('div');
  roomsHead.className = 'coop-lobby-row';
  const roomsTitle = document.createElement('strong');
  roomsTitle.textContent = 'Open games';
  const refreshBtn = document.createElement('button');
  refreshBtn.type = 'button';
  refreshBtn.id = 'coop-refresh-rooms-btn';
  refreshBtn.className = 'ui-button';
  refreshBtn.textContent = 'Refresh';
  refreshBtn.addEventListener('click', coopFetchInfoAndRender);
  roomsHead.append(roomsTitle, refreshBtn);
  const roomsListWrap = document.createElement('div');
  roomsListWrap.id = 'coop-lobby-rooms-list';
  roomsSec.append(roomsHead, roomsListWrap);
  coopLobby.appendChild(roomsSec);
  coopRenderLobbyRoomsOnly();

  const joinSec = document.createElement('div');
  joinSec.className = 'coop-lobby-section';
  const joinForm = document.createElement('form');
  joinForm.className = 'coop-lobby-row';
  const codeLabel = document.createElement('label');
  codeLabel.textContent = 'Room code ';
  const codeInput = document.createElement('input');
  codeInput.type = 'text';
  codeInput.id = 'coop-code-input';
  codeInput.maxLength = 4;
  codeInput.placeholder = 'ABCD';
  codeInput.style.width = '7ch';
  codeInput.style.textTransform = 'uppercase';
  codeLabel.appendChild(codeInput);
  const joinCodeBtn = document.createElement('button');
  joinCodeBtn.type = 'submit';
  joinCodeBtn.id = 'coop-join-code-btn';
  joinCodeBtn.className = 'ui-button';
  joinCodeBtn.textContent = 'Join room';
  joinForm.append(codeLabel, joinCodeBtn);
  joinForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const code = coopNormalizeCode(codeInput.value);
    if (code === null) {
      coopLobbyMessage = 'Enter a 4-character room code.';
      coopRenderLobby();
      return;
    }
    coopLobbyMessage = '';
    coopSendOrConnect({
      type: 'join',
      code,
      name: (nameInput.value || settings.coopName || '').trim(),
    });
  });
  joinSec.appendChild(joinForm);
  coopLobby.appendChild(joinSec);

  if (coopLobbyMessage !== '') {
    const status = document.createElement('p');
    status.id = 'coop-lobby-status';
    status.className = 'coop-lobby-status';
    status.setAttribute('role', 'alert');
    status.textContent = coopLobbyMessage;
    coopLobby.appendChild(status);
  }
}

function coopSendOrConnect(action) {
  if (coopSocketConnected) {
    coopSend(action);
    return;
  }
  coopPendingAction = action;
  if (coopSocket !== null && coopSocket.readyState !== WebSocket.CLOSING && coopSocket.readyState !== WebSocket.CLOSED) {
    return;
  }
  coopOpenWebSocket();
}

// Server messages about the page's room or watched game, as opposed to the
// lobby's room list and the solo page's own presence.
const COOP_MEMBERSHIP_MESSAGES = new Set(['room-state', 'room-meta', 'patch', 'players', 'cursor', 'noop', 'error',
  'kicked', 'observe-solo-state', 'observe-solo-update', 'observe-solo-observers', 'observe-ended', 'invite-received']);

function coopMismatchText(serverProtocol) {
  return serverProtocol > COOP_PROTOCOL_VERSION ? COOP_MISMATCH_SERVER_NEWER : COOP_MISMATCH_PAGE_NEWER;
}

// The page and the co-op server speak different protocol versions: stop
// talking to it, drop queued intents, and show the reason with Reload page
// wherever the player is (lobby, a board, or the main page's Open games).
function coopEnterMismatch(text) {
  coopInfoRequest++;
  coopServerState = 'mismatch';
  coopServerError = text;
  coopLiveRooms = [];
  coopPendingAction = null;
  coopPendingJoinCode = null;
  coopPendingObserveCode = null;
  coopDisconnectSocket();
  coopClearAllInFlightPresses(true);
  if (coopViewingBoard()) coopRenderBar();
  else if (coopActive()) coopRenderLobby();
  else coopRenderLiveRooms();
}

function coopReloadButton() {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'ui-button';
  btn.textContent = 'Reload page';
  btn.addEventListener('click', () => location.reload());
  return btn;
}

function coopFinishHandshake() {
  coopSocketConnected = true;
  coopServerState = 'ready';
  if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
    coopClaimPresenceSlot();
  }
  if (coopPendingAction !== null) {
    const action = coopPendingAction;
    coopPendingAction = null;
    coopSend(action);
  } else if (coopPendingJoinCode !== null) {
    const code = coopPendingJoinCode;
    coopPendingJoinCode = null;
    coopSend({ type: 'join', code, name: settings.coopName || '' });
  } else if (coopPendingObserveCode !== null) {
    const code = coopPendingObserveCode;
    coopPendingObserveCode = null;
    coopSend({ type: 'observe', code, name: settings.coopName || '' });
  } else if (!coopActive()) {
    coopSendSoloPresence();
  }
  if (coopViewingBoard()) coopRenderBar();
}

function coopOpenWebSocket() {
  const hadFailure = coopSocketFailure !== '';
  coopDisconnectSocket();
  if (hadFailure && coopActive() && !coopViewingBoard()) coopRenderLobby();
  if (typeof location === 'undefined' || !location.host || location.protocol === 'file:') {
    coopServerState = 'unavailable';
    coopServerError = 'No HTTP server host available for WebSocket.';
    coopRenderLobby();
    coopRenderLiveRooms();
    return;
  }
  const proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
  const wsUrl = proto + location.host + '/api/coop/ws?protocol=' + COOP_PROTOCOL_VERSION;
  let sock;
  try {
    sock = new WebSocket(wsUrl);
  } catch (err) {
    coopServerState = 'unavailable';
    coopServerError = err.message;
    coopRenderLobby();
    coopRenderLiveRooms();
    return;
  }
  coopSocket = sock;


  sock.onmessage = (event) => {
    if (sock !== coopSocket) return;
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      coopSetLiveStatus('Received invalid server message.', true);
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    if (!coopSocketConnected) {
      // The first message decides: hello from a server of this protocol, a
      // protocol_mismatch error from a newer or older one, anything else from
      // a server older than the version check.
      if (msg.type === 'hello') coopFinishHandshake();
      else if (msg.type === 'error' && msg.code === 'protocol_mismatch') coopEnterMismatch(coopMismatchText(msg.protocol));
      else coopEnterMismatch(COOP_MISMATCH_PAGE_NEWER);
      return;
    }
    if (coopAwaitingLeft && COOP_MEMBERSHIP_MESSAGES.has(msg.type)) return;
    if (msg.type === 'presence-ack') {
      coopSelfPresenceCode = msg.code || null;
      coopRenderLiveRooms();
    } else if (msg.type === 'rooms') {
      coopLiveRooms = Array.isArray(msg.rooms) ? msg.rooms : [];
      if (coopServerInfo) coopServerInfo.rooms = coopLiveRooms;
      if (coopActive() && !coopViewingBoard()) coopRenderLobbyRoomsOnly();
      else if (!coopActive() && !coopViewingBoard()) coopRenderLiveRooms();
    } else if (msg.type === 'solo-observers') {
      if (!coopActive() && !coopViewingBoard() && (msg.code === coopSelfPresenceCode || coopSelfPresenceCode === null)) {
        coopSoloObservers = Array.isArray(msg.observers) ? msg.observers : [];
        coopRenderLiveRooms();
      }
    } else if (msg.type === 'solo-view-request') {
      coopSendSoloViewNow();
    } else if (msg.type === 'handoff-request') {
      coopHandleHandoffRequest(msg);
    } else if (msg.type === 'observe-solo-state') {
      coopRejoinCode = null;
      coopClearHandoffPending();
      coopJoiningCode = null;
      coopObservingCode = null;
      coopPendingJoinCode = null;
      coopPendingObserveCode = null;
      coopSelfPresenceCode = null;
      coopSoloObservers = [];
      coopLastSoloPresenceSpec = '';
      coopMainNotice = '';
      coopMainNoticeIsError = false;
      coopClearAllInFlightPresses(false);
      if (!coopActive()) {
        flushPendingResult();
        clearInterval(timerInterval);
        timerInterval = null;
        playSpanEnd('restarted');
        coopRememberSoloReturn();
        settings.playMode = 'coop';
        syncGameChoice();
        coopResetGameShell();
      }
      coopRoom = null;
      coopSoloWatch = {
        code: msg.code,
        hostName: msg.hostName || 'Player',
        selfId: msg.selfId,
        config: msg.config,
        generator: msg.generator,
        guardianAngel: Boolean(msg.guardianAngel),
        observers: Array.isArray(msg.observers) ? msg.observers : [],
        view: msg.view || null,
      };
      coopPendingInvite = msg.invited
        ? { code: msg.code, fromName: msg.hostName || 'Player', fromId: null, accepting: false }
        : null;
      coopApplyObservedSolo(msg, null, true);
    } else if (msg.type === 'observe-solo-update') {
      if (coopObservingSolo() && coopSoloWatch.code === msg.code) {
        const prevView = coopSoloWatch.view;
        coopSoloWatch.hostName = msg.hostName || coopSoloWatch.hostName;
        coopSoloWatch.view = msg.view || null;
        if (msg.view) {
          coopSoloWatch.config = { width: msg.view.width, height: msg.view.height, mines: msg.view.mines };
          if (msg.view.generator) coopSoloWatch.generator = msg.view.generator;
          coopSoloWatch.guardianAngel = Boolean(msg.view.guardianAngel);
        }
        coopApplyObservedSolo(msg, prevView, false);
      }
    } else if (msg.type === 'observe-solo-observers') {
      if (coopObservingSolo() && coopSoloWatch.code === msg.code) {
        if (typeof msg.hostName === 'string' && msg.hostName) coopSoloWatch.hostName = msg.hostName;
        coopSoloWatch.observers = Array.isArray(msg.observers) ? msg.observers : [];
        const selfObs = coopSoloWatch.observers.find((o) => o.id === coopSoloWatch.selfId);
        if (selfObs && !selfObs.invited) coopPendingInvite = null;
        coopPruneMissingCursors();
        coopRenderBar();
      }
    } else if (msg.type === 'invite-received') {
      const matchesWatch = coopSoloWatch && coopSoloWatch.code === msg.code;
      const matchesRoom = coopRoom && coopRoom.code === msg.code && coopRoom.selfRole === 'observer';
      if (matchesWatch || matchesRoom) {
        coopPendingInvite = {
          code: msg.code,
          fromName: msg.fromName || 'Player',
          fromId: msg.fromId || null,
          accepting: false,
        };
        coopRenderBar();
      }
    } else if (msg.type === 'invite-declined') {
      if (!coopActive() && !coopViewingBoard() && typeof msg.observerName === 'string') {
        coopSetMainNotice(`${msg.observerName} declined your invite.`, false);
      }
    } else if (msg.type === 'observe-ended') {
      coopExitToOrigin(msg.message || 'That game is no longer open to observe.', true);
    } else if (msg.type === 'room-state') {
      coopRejoinCode = null;
      coopClearHandoffPending();
      coopJoiningCode = null;
      coopObservingCode = null;
      coopSelfPresenceCode = null;
      coopSoloObservers = [];
      coopLastSoloPresenceSpec = '';
      coopMainNotice = '';
      coopMainNoticeIsError = false;
      coopClearAllInFlightPresses(false);
      if (!coopActive()) {
        flushPendingResult();
        clearInterval(timerInterval);
        timerInterval = null;
        playSpanEnd('restarted');
        coopRememberSoloReturn();
        settings.playMode = 'coop';
        syncGameChoice();
        coopResetGameShell();
      }
      coopApplyRoomState(msg.room, msg.lanUrls);
      if (typeof msg.joinedNotice === 'string' && msg.joinedNotice !== '') {
        coopSetLiveStatus(msg.joinedNotice, false, 5000);
      }
    } else if (msg.type === 'room-meta') {
      if (coopRoom) {
        coopRoom.allowJoin = Boolean(msg.allowJoin);
        if (msg.hostId) coopRoom.hostId = msg.hostId;
        coopRenderBar();
      }
    } else if (msg.type === 'patch') {
      coopApplyPatch(msg);
    } else if (msg.type === 'players') {
      if (coopRoom) {
        coopRoom.hostId = msg.hostId;
        coopRoom.players = msg.players;
        if (Array.isArray(msg.observers)) coopRoom.observers = msg.observers;
        if (Array.isArray(msg.sessionTotals)) coopRoom.sessionTotals = msg.sessionTotals;
        if (Array.isArray(msg.departedPlayers)) coopRoom.board.departedPlayers = msg.departedPlayers;
        coopSyncInviteFromRoomObservers();
        coopRebuildPlayerMap();
        for (const id of [...coopLockouts.keys()]) {
          if (!coopPlayerMap.has(id)) coopLockouts.delete(id);
        }
        coopSyncBoardStateClasses();
        coopRenderBar();
        coopRenderResults();
        if (msg.event === 'kicked' && typeof msg.kickedName === 'string' && msg.kickedName !== '') {
          coopSetLiveStatus(`${msg.kickedName} was removed from the room.`, false, 4000);
        } else if (msg.event === 'promoted' && typeof msg.promotedName === 'string' && msg.promotedName !== '') {
          coopSetLiveStatus(`${msg.promotedName} joined the game.`, false, 3500);
        } else if (msg.event === 'invite-declined' && typeof msg.declinedName === 'string' && msg.declinedName !== '') {
          coopSetLiveStatus(`${msg.declinedName} declined the invite.`, false, 3000);
        }
      }
    } else if (msg.type === 'cursor') {
      coopApplyRemoteCursor(msg);
    } else if (msg.type === 'left') {
      coopAwaitingLeft = false;
      coopClearAllInFlightPresses(false);
      coopRoom = null;
      coopSoloWatch = null;
      coopPendingInvite = null;
      coopStopLockoutTimer();
      coopSyncBoardVisibility();
      coopRenderLobby();
    } else if (msg.type === 'kicked') {
      coopExitToOrigin(msg.message || 'You were removed from the room by the host.', true);
    } else if (msg.type === 'noop') {
      // 'other-game' (an action that reached the server after a new board)
      // needs nothing: that board's room-state already dropped held presses.
      if (msg.reason === 'already-restarted') {
        coopClearRestartArm();
      } else if (msg.reason === 'locked-out') {
        coopReleaseOneInFlightPress();
        if (coopRoom && typeof msg.lockoutRemainingMs === 'number' && msg.lockoutRemainingMs > 0) {
          coopSyncLockouts([...coopLockouts.entries()].map(([id, e]) => ({
            playerId: id,
            remainingMs: id === coopRoom.selfId
              ? msg.lockoutRemainingMs
              : Math.max(0, e.expiresAtPerfMs - performance.now()),
          })).concat(coopLockouts.has(coopRoom.selfId) ? [] : [{
            playerId: coopRoom.selfId,
            remainingMs: msg.lockoutRemainingMs,
          }]));
          coopRenderBar();
        }
      } else if (msg.reason === 'game-ended') {
        coopClearAllInFlightPresses(gameState !== 'lost');
      } else if (msg.reason === 'stale-start' || msg.reason === 'occupied' || msg.reason === 'chord-unavailable') {
        coopReleaseOneInFlightPress();
      }
    } else if (msg.type === 'error') {
      // A board shown after a drop whose rejoin the server refused (the room
      // ended or closed to joining): it is no longer the page's to play.
      if (coopRejoinCode !== null && coopViewingBoard()) {
        coopExitToOrigin(`Could not rejoin ${coopRejoinCode}: ${msg.message || 'the co-op server refused.'}`, true);
        return;
      }
      const wasHandoff = coopHandoffPending;
      coopClearHandoffPending();
      const wasJoiningFromMain = coopJoiningCode !== null || coopObservingCode !== null;
      coopJoiningCode = null;
      coopObservingCode = null;
      coopClearAllInFlightPresses(true);
      if (msg.code === 'room_not_found' && !coopViewingBoard()) {
        coopUpdateUrlCode(null);
      }
      if (coopViewingBoard()) {
        if (coopPendingInvite) coopPendingInvite.accepting = false;
        coopSetLiveStatus(msg.message || 'Co-op error.', true, 4000);
        if (coopRoom !== null && coopRoom.selfRole !== 'observer') coopSyncConfigUI(coopRoom);
      } else if (!coopActive()) {
        if (wasHandoff) {
          coopSoloObservers = [];
          coopRestoreSoloState();
          coopResumeSoloTimerIfNeeded();
        }
        coopSetMainNotice(msg.message || 'Could not join game.', true);
        if (wasJoiningFromMain || wasHandoff) coopScheduleSoloPresence();
      } else {
        coopLobbyMessage = msg.message || 'Could not enter co-op room.';
        coopRenderLobby();
      }
    }
  };

  const handleDisconnect = () => {
    coopSocketFailure = coopSocketConnected
      ? 'Lost the connection to the co-op server.'
      : 'Could not connect to the co-op server.';
    coopSocketConnected = false;
    coopAwaitingLeft = false;
    // The server ends this socket's seat, watch and invitation with it; a
    // queued create, join or watch failed and is shown, not kept for later.
    coopPendingAction = null;
    coopPendingInvite = null;
    if (coopViewingBoard()) coopRejoinCode = coopSoloWatch !== null ? coopSoloWatch.code : coopRoom.code;
    coopSelfPresenceCode = null;
    coopSoloObservers = [];
    coopLastSoloPresenceSpec = '';
    coopJoiningCode = null;
    coopObservingCode = null;
    coopStopLockoutTimer();
    coopClearHandoffPending();
    coopClearAllInFlightPresses(true);
    if (coopViewingBoard()) coopRenderBar();
    else if (!coopActive()) {
      coopResumeSoloTimerIfNeeded();
      coopRenderLiveRooms();
    } else {
      coopRenderLobby();
    }
  };

  // A failed socket fires error and then close; the first one decides.
  let sockDown = false;
  const onSocketDown = () => {
    if (sock !== coopSocket || sockDown) return;
    sockDown = true;
    handleDisconnect();
  };
  sock.onclose = onSocketDown;
  sock.onerror = onSocketDown;
}

async function coopFetchInfo() {
  const request = ++coopInfoRequest;
  let res;
  let rawText = '';
  try {
    res = await fetch('/api/coop/info', { cache: 'no-store' });
    rawText = await res.text();
  } catch (err) {
    if (request !== coopInfoRequest) return false;
    coopServerState = 'unavailable';
    coopServerError = err && err.message ? err.message : 'Network error contacting co-op server.';
    coopLiveRooms = [];
    if (coopActive() && !coopViewingBoard()) coopRenderLobby();
    else coopRenderLiveRooms();
    return false;
  }
  if (request !== coopInfoRequest) return false;
  if (!res.ok) {
    coopServerState = 'unavailable';
    coopServerError = `Co-op endpoint returned HTTP ${res.status}.`;
    coopLiveRooms = [];
    if (coopActive() && !coopViewingBoard()) coopRenderLobby();
    else coopRenderLiveRooms();
    return false;
  }
  let data;
  try {
    data = JSON.parse(rawText);
  } catch {
    coopServerState = 'unavailable';
    coopServerError = 'Origin returned non-JSON response for /api/coop/info.';
    coopLiveRooms = [];
    if (coopActive() && !coopViewingBoard()) coopRenderLobby();
    else coopRenderLiveRooms();
    return false;
  }
  if (!data || data.ok !== true) {
    coopServerState = 'unavailable';
    coopServerError = 'Unexpected co-op server response.';
    coopLiveRooms = [];
    if (coopActive() && !coopViewingBoard()) coopRenderLobby();
    else coopRenderLiveRooms();
    return false;
  }
  if (data.protocol !== COOP_PROTOCOL_VERSION) {
    coopEnterMismatch(coopMismatchText(data.protocol));
    return false;
  }
  coopServerState = 'ready';
  coopServerError = '';
  coopServerInfo = data;
  coopLanUrls = Array.isArray(data.lanUrls) ? data.lanUrls : [];
  coopLiveRooms = Array.isArray(data.rooms) ? data.rooms : [];
  if (coopActive() && !coopViewingBoard()) coopRenderLobby();
  else if (!coopViewingBoard()) coopRenderLiveRooms();
  return true;
}

async function coopFetchInfoAndRender() {
  if (!coopActive()) return false;
  return coopFetchInfo();
}

async function coopConnectAndSync() {
  if (!coopActive()) return;
  coopSocketFailure = '';
  coopServerState = 'checking';
  coopRenderLobby();
  const ok = await coopFetchInfoAndRender();
  if (!ok || !coopActive()) return;
  if (coopAutoJoinSingleRoom && !coopViewingBoard()
      && coopPendingJoinCode === null && coopPendingObserveCode === null && coopPendingAction === null) {
    coopAutoJoinSingleRoom = false;
    const rooms = coopServerInfo && Array.isArray(coopServerInfo.rooms) ? coopServerInfo.rooms : [];
    if (rooms.length === 1) {
      coopPendingJoinCode = rooms[0].code;
    }
  } else {
    coopAutoJoinSingleRoom = false;
  }
  if (!coopSocketConnected) {
    coopOpenWebSocket();
  } else if (coopPendingJoinCode !== null) {
    const code = coopPendingJoinCode;
    coopPendingJoinCode = null;
    coopSend({ type: 'join', code, name: settings.coopName || '' });
  } else if (coopPendingObserveCode !== null) {
    const code = coopPendingObserveCode;
    coopPendingObserveCode = null;
    coopSend({ type: 'observe', code, name: settings.coopName || '' });
  }
}

function coopOnNewGame() {
  coopResetGameShell();
  document.title = 'Minesweeper - ' + playModeLabel();
  renderTrialChrome();
  renderPregenChrome();
  renderDrillChrome();
  coachReset();
  renderPregenCharts();
  syncLabChrome();
  renderPlayLimits();
  coopSyncBoardVisibility();
  if (!coopViewingBoard()) {
    setLcd(mineCounter, config.mines);
    setLcd(timerDisplay, 0);
    setFace('smile');
    coopRenderLobby();
    syncGameSidebar();
    syncResultClearance();
    if (!document.documentElement.classList.contains('game-booting')) {
      coopConnectAndSync();
    }
  } else {
    coopRenderBar();
    coopRenderResults();
  }
}

function coopStartOnPageReady() {
  if (coopActive() && !coopViewingBoard()) {
    coopConnectAndSync();
    return;
  }
  const probeAndConnect = () => {
    if (coopActive() || coopViewingBoard()) return;
    if (typeof location !== 'undefined' && location.protocol !== 'file:'
        && (typeof urlReplayRequest === 'undefined' || urlReplayRequest === null)) {
      coopFetchInfo().then((ok) => {
        if (ok && !coopActive() && !coopViewingBoard()
            && (coopSocket === null || coopSocket.readyState === WebSocket.CLOSED)) {
          coopOpenWebSocket();
        }
      });
    }
  };
  const scheduleAfterPaint = () => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => setTimeout(probeAndConnect, 0));
    } else {
      setTimeout(probeAndConnect, 0);
    }
  };
  if (typeof document !== 'undefined' && document.readyState === 'complete') {
    scheduleAfterPaint();
  } else if (typeof window !== 'undefined') {
    window.addEventListener('load', scheduleAfterPaint, { once: true });
  } else {
    scheduleAfterPaint();
  }
}

function coopExitMode() {
  // Sent even with no room yet: it cancels a join or watch still unanswered,
  // whose late reply would otherwise pull the page back into Co-op.
  coopSendLeave();
  coopRejoinCode = null;
  coopRoom = null;
  coopSoloWatch = null;
  coopPendingInvite = null;
  coopPendingJoinCode = null;
  coopPendingObserveCode = null;
  coopAutoJoinSingleRoom = false;
  coopPendingAction = null;
  coopSoloReturn = null;
  coopCustomEditing = false;
  coopJoiningCode = null;
  coopObservingCode = null;
  coopClearHandoffPending();
  coopLobbyMessage = '';
  coopLiveMessage = '';
  coopUpdateUrlCode(null);
  coopResetGameShell();
  if (coopServerState !== 'ready') coopDisconnectSocket();
  coopBar.hidden = true;
  coopBar.textContent = '';
  coopLobby.hidden = true;
  coopLobby.textContent = '';
  document.getElementById('game-frame').hidden = false;
  gameArea.classList.remove('coop-no-board');
  document.body.classList.remove('coop-offboard');
}

function coopSendConfigureFromUI(nextConfig = config, nextGen = activeGenerator()) {
  if (!coopIsActivePlayer()) return;
  const infeasible = BoardGenerators.infeasibleReason(nextGen, nextConfig.width, nextConfig.height, nextConfig.mines);
  if (infeasible !== null) {
    coopSetLiveStatus(`${BoardGenerators.byId(nextGen.id).label} cannot run on ${nextConfig.width}\u00d7${nextConfig.height}: ${infeasible}`, true, 4000);
    syncLabChrome();
    return;
  }
  coopCustomEditing = false;
  coopSend({
    type: 'configure',
    config: { width: nextConfig.width, height: nextConfig.height, mines: nextConfig.mines },
    generator: nextGen,
  });
}

function coopHandleDifficultyChoice(difficulty) {
  if (!coopViewingBoard()) return false;
  if (coopIsObserver()) {
    coopSetLiveStatus('Stop observing to change board size.', false, 2500);
    return true;
  }
  if (difficulty === 'custom') {
    coopCustomEditing = true;
    settings.difficulty = 'custom';
    syncGameChoice();
    syncBoardLayout();
    return true;
  }
  const target = DIFFICULTIES[difficulty];
  if (!target) return false;
  coopSendConfigureFromUI({ ...target });
  return true;
}

function coopHandleCustomSubmit(nextConfig) {
  if (!coopViewingBoard()) {
    config = nextConfig;
    rememberCustomBoard();
    coopRenderLobby();
    return;
  }
  if (coopIsObserver()) {
    coopSetLiveStatus('Stop observing to change board size.', false, 2500);
    return;
  }
  coopSendConfigureFromUI(nextConfig);
}

function coopHandleRestart() {
  if (!coopIsActivePlayer() || !coopSocketConnected) return;
  if (coopSelfLockedOut()) {
    coopSetLiveStatus(`Locked out for ${coopSelfLockoutRemainingSec()}s \u2014 wait or let teammates finish.`, true, 2000);
    return;
  }
  if (gameState !== 'playing') {
    coopSend({ type: 'new-game', seenGameNumber: coopRoom.board.gameNumber });
    return;
  }
  const now = performance.now();
  if (now <= coopRestartArmedUntil) {
    coopClearRestartArm();
    coopSetLiveStatus('');
    coopSend({ type: 'new-game', seenGameNumber: coopRoom.board.gameNumber });
    return;
  }
  coopRestartArmedUntil = now + COOP_RESTART_CONFIRM_MS;
  if (coopRestartArmTimer !== null) clearTimeout(coopRestartArmTimer);
  coopRestartArmTimer = setTimeout(() => {
    coopRestartArmTimer = null;
    coopRestartArmedUntil = 0;
    if (coopLiveMessage === 'Press again to restart for everyone') {
      coopSetLiveStatus('');
    }
  }, COOP_RESTART_CONFIRM_MS);
  coopSetLiveStatus('Press again to restart for everyone', false);
}

function coopHandleRightPress(event) {
  if (!coopIsActivePlayer() || gameState === 'won' || gameState === 'lost') return;
  if (coopSelfLockedOut()) {
    coopRenderBar();
    return;
  }
  const index = cellIndexFromEvent(event);
  if (index === null) return;
  if (leftDown) {
    chordGesture = true;
    pressAt(index);
    return;
  }
  if (cells[index].revealed || cells[index].exploded) return;
  coopSend({
    type: 'flag',
    index,
    flagged: !cells[index].flagged,
    seenSeq: coopRoom.board.seq, gameNumber: coopRoom.board.gameNumber,
  });
}

function coopHandleMouseDown(event) {
  if (event.button === 2) {
    coopHandleRightPress(event);
    return;
  }
  if (event.button !== 0) return;
  if (!coopIsActivePlayer() || gameState === 'won' || gameState === 'lost') return;
  if (coopSelfLockedOut()) {
    coopRenderBar();
    return;
  }
  const index = cellIndexFromEvent(event);
  if (index === null) return;
  leftDown = true;
  // With the right button up, a chord still held here ended in a release
  // the page never saw (endUnseenLeftRelease in game/controls.js).
  chordGesture = (event.buttons & 2) !== 0;
  pressAt(index);
}

function coopHandleMouseOver(event) {
  if (!leftDown || !coopIsActivePlayer() || coopSelfLockedOut()) return;
  const index = cellIndexFromEvent(event);
  if (index !== null) pressAt(index);
}

function coopHandleMouseUp(event) {
  if (event.button !== 0 || !leftDown) return;
  const index = cellIndexFromEvent(event);
  if (index === null || !coopIsActivePlayer() || gameState === 'won' || gameState === 'lost') return;
  if (coopSelfLockedOut()) return;
  const cell = cells[index];
  if (chordGesture) {
    if (cell.revealed && chordTargets(index) !== null) {
      if (coopSend({ type: 'chord', index, seenSeq: coopRoom.board.seq, gameNumber: coopRoom.board.gameNumber })) coopHoldPressedUntilReply();
    }
    return;
  }
  if (coopLastPointerType === 'touch' && coopTouchMode === 'flag' && !cell.revealed && !cell.exploded) {
    coopSend({ type: 'flag', index, flagged: !cell.flagged, seenSeq: coopRoom.board.seq, gameNumber: coopRoom.board.gameNumber });
    return;
  }
  if (!cell.revealed && !cell.flagged && !cell.exploded) {
    if (coopSend({ type: 'reveal', index, seenSeq: coopRoom.board.seq, gameNumber: coopRoom.board.gameNumber })) coopHoldPressedUntilReply();
  } else if (cell.revealed && chordTargets(index) !== null) {
    if (coopSend({ type: 'chord', index, seenSeq: coopRoom.board.seq, gameNumber: coopRoom.board.gameNumber })) coopHoldPressedUntilReply();
  }
}

function coopHandleDocumentMouseUp(event) {
  if (event.button === 2) {
    if (!leftDown) {
      chordGesture = false;
      clearPresses();
    }
    return;
  }
  if (event.button !== 0) return;
  leftDown = false;
  chordGesture = chordGesture && (event.buttons & 2) !== 0;
  clearPresses();
}

function coopCursorSocketActive() {
  if (!coopSocketConnected) return false;
  if (coopIsActivePlayer()) return true;
  return !coopActive() && !coopViewingBoard() && coopSoloObservers.length > 0 && coopSelfPresenceCode !== null;
}

function coopFlushCursor() {
  if (coopCursorTrailingTimer !== null) {
    clearTimeout(coopCursorTrailingTimer);
    coopCursorTrailingTimer = null;
  }
  if (coopPendingCursor === null || !coopCursorSocketActive()) {
    coopPendingCursor = null;
    return;
  }
  const c = coopPendingCursor;
  coopPendingCursor = null;
  if (!c.inside && !coopLastCursorState.inside) return;
  coopLastCursorSentAt = performance.now();
  coopLastCursorState = c;
  coopSend({
    type: coopIsActivePlayer() ? 'cursor' : 'solo-cursor',
    col: c.col,
    row: c.row,
    inside: c.inside,
  });
}

function coopSendBoardMouseEvent(event) {
  if (config.width <= 0 || config.height <= 0) return;
  const rect = boardElement.getBoundingClientRect();
  const cw = boardElement.clientWidth;
  const ch = boardElement.clientHeight;
  if (cw <= 0 || ch <= 0) return;
  const borderLeft = (rect.width - cw) / 2;
  const borderTop = (rect.height - ch) / 2;
  const cellPx = cw / config.width;
  const col = (event.clientX - rect.left - borderLeft) / cellPx;
  const row = (event.clientY - rect.top - borderTop) / cellPx;
  const inside = col >= 0 && col <= config.width && row >= 0 && row <= config.height;
  if (!inside && !coopLastCursorState.inside) return;
  coopPendingCursor = {
    inside,
    col: inside ? col : 0,
    row: inside ? row : 0,
  };
  const now = performance.now();
  if (now - coopLastCursorSentAt >= COOP_CURSOR_INTERVAL_MS || !inside) {
    coopFlushCursor();
  } else if (coopCursorTrailingTimer === null) {
    coopCursorTrailingTimer = setTimeout(
      coopFlushCursor,
      Math.max(1, COOP_CURSOR_INTERVAL_MS - (now - coopLastCursorSentAt)));
  }
}

function coopHandleMouseMove(event) {
  if (!coopIsActivePlayer() || !coopSocketConnected) return;
  coopSendBoardMouseEvent(event);
}

function coopHandleSoloMouseMove(event) {
  if (coopSoloObservers.length === 0) return;
  if (coopActive() || coopViewingBoard() || !coopSocketConnected || coopSelfPresenceCode === null) return;
  coopSendBoardMouseEvent(event);
}

boardElement.addEventListener('pointerdown', (event) => {
  coopLastPointerType = event.pointerType || 'mouse';
  if (coopLastPointerType === 'touch' && !coopShowTouchControls) {
    coopShowTouchControls = true;
    const btn = document.getElementById('coop-touch-btn');
    if (btn) btn.hidden = false;
  }
});

boardElement.addEventListener('mouseleave', () => {
  if (!coopCursorSocketActive() || !coopLastCursorState.inside) return;
  coopPendingCursor = { inside: false, col: 0, row: 0 };
  coopFlushCursor();
});

coopPresenceChannel.addEventListener('message', ({ data }) => {
  if (!data || data.tabId === coopTabId) return;
  if (data.type === 'claim') {
    const ts = Number.isFinite(data.ts) ? data.ts : 0;
    if (ts > coopLastClaimTs) coopLastClaimTs = ts;
    if (ts > coopOwnClaimTs || (ts === coopOwnClaimTs && String(data.tabId) > coopTabId)) {
      coopPresenceOwner = false;
      coopWithdrawSoloPresence();
      coopRenderLiveRooms();
    }
  } else if (data.type === 'release') {
    if (document.visibilityState !== 'hidden' && !coopActive() && !coopViewingBoard()
        && coopAllowsOthersToJoin() && coopCanPublishSolo()) {
      coopClaimSoloPresence();
    }
  } else if (data.type === 'prefs') {
    if (settings !== null) {
      if (['open', 'observe', 'private'].includes(data.coopStatus)) {
        settings.coopStatus = data.coopStatus;
      }
      if (typeof data.coopName === 'string') {
        settings.coopName = data.coopName.slice(0, 20);
      }
      if (settings.coopStatus !== 'open') coopWithdrawSoloPresence();
      if (!coopActive() && !coopViewingBoard()) coopRenderLiveRooms();
    }
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') coopClaimSoloPresence();
});

window.addEventListener('focus', () => {
  if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
    coopClaimSoloPresence();
  }
});

window.addEventListener('pagehide', () => {
  if (coopPresenceOwner) {
    coopPresenceChannel.postMessage({ type: 'release', tabId: coopTabId });
  }
  coopDisconnectSocket();
});
