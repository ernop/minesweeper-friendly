'use strict';

// Board position (a pure constraint solver, its page wiring, and the position
// editor), zoom (cell size), and page layout: the full-width top stage with
// an adaptive details dock, Guardian Angel callout placement, and stage clearance.

//-------PERSISTENT BOARD POSITION (pure constraint solver)-------

function boardPositionRect(rect, x, y) {
  const width = rect.width === undefined ? rect.right - rect.left : rect.width;
  const height = rect.height === undefined ? rect.bottom - rect.top : rect.height;
  return {
    left: rect.left + x,
    top: rect.top + y,
    right: rect.left + x + width,
    bottom: rect.top + y + height,
    width,
    height,
  };
}

function boardPositionOverlapArea(a, b) {
  return Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left))
    * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
}

function boardPositionLayoutRect(rect, scrollX, scrollY, fixedAtViewportOrigin) {
  return boardPositionRect(
    rect,
    fixedAtViewportOrigin ? 0 : scrollX,
    fixedAtViewportOrigin ? 0 : scrollY);
}

function boardPositionPanelRect(board, width, height, bounds) {
  const gap = 10;
  const centerX = board.left + (board.width - width) / 2;
  const candidates = [
    [centerX, board.bottom + gap],
    [centerX, board.top - gap - height],
    [board.right + gap, board.top],
    [board.left - gap - width, board.top],
  ];
  let best = null;
  for (const [x, y] of candidates) {
    const left = Math.max(bounds.left, Math.min(bounds.right - width, x));
    const top = Math.max(bounds.top, Math.min(bounds.bottom - height, y));
    const rect = { left, top, right: left + width, bottom: top + height, width, height };
    const overlap = boardPositionOverlapArea(rect, board);
    const distance = (left - x) ** 2 + (top - y) ** 2;
    if (best === null || overlap < best.overlap
        || (overlap === best.overlap && distance < best.distance)) {
      best = { ...rect, overlap, distance };
    }
  }
  return best;
}

// Find the collision-free offset nearest the player's preference. Horizontal
// bounds keep a board that fits inside the full stage width; an oversized
// board overflows to the right, where the page scrolls, and its left edge
// stays at the left bound or its natural place, whichever is further left,
// since the page cannot scroll to columns left of its edge. There is
// deliberately no lower bound: positive Y expands page flow, so a deeply
// lowered board remains scrollable.
function boardOffsetXRange(base, bounds) {
  const minX = bounds.left - base.left;
  if (base.width <= Math.max(0, bounds.right - bounds.left)) return { minX, maxX: bounds.right - base.right };
  return { minX: Math.min(0, minX), maxX: Infinity };
}

function constrainBoardOffset(base, bounds, exclusions, preferredX, preferredY) {
  const gap = 8;
  const { minX, maxX } = boardOffsetXRange(base, bounds);
  const clampX = (x) => Math.max(minX, Math.min(maxX, x));
  const minY = bounds.top - base.top;
  const clampY = (y) => Math.max(minY, y);
  const xCandidates = [clampX(preferredX)];
  const yCandidates = [clampY(preferredY)];

  for (const exclusion of exclusions) {
    xCandidates.push(clampX(exclusion.left - gap - base.right));
    xCandidates.push(clampX(exclusion.right + gap - base.left));
    yCandidates.push(clampY(exclusion.top - gap - base.bottom));
    yCandidates.push(clampY(exclusion.bottom + gap - base.top));
  }

  let best = null;
  for (const x of new Set(xCandidates.map(Math.round))) {
    for (const y of new Set(yCandidates.map(Math.round))) {
      const placed = boardPositionRect(base, x, y);
      const overlap = exclusions.reduce(
        (sum, exclusion) => sum + boardPositionOverlapArea(placed, exclusion), 0);
      const distance = (x - preferredX) ** 2 + (y - preferredY) ** 2;
      const score = overlap * 1e9 + distance;
      if (best === null || score < best.score) best = { x, y, score, overlap };
    }
  }
  return { x: best.x, y: best.y, adjusted: best.x !== preferredX || best.y !== preferredY };
}

// Choose where the details column docks around the placed board inside the
// full-width top stage: the wider free flank (right on ties) when it holds at
// least `minimum` pixels, otherwise below the board at full stage width.
// Never moves the board.
function detailsDockPlacement(stageWidth, boardLeft, boardRight, minimum, gap, preferredWidth, narrowViewport) {
  const clampedLeft = Math.max(0, Math.min(stageWidth, boardLeft));
  const clampedRight = Math.max(clampedLeft, Math.min(stageWidth, boardRight));
  const leftRoom = Math.floor(clampedLeft - gap);
  const rightRoom = Math.floor(stageWidth - clampedRight - gap);
  const widestFlank = Math.max(leftRoom, rightRoom);
  if (narrowViewport || widestFlank < minimum) {
    return { dock: 'below', minimum, maximum: Math.max(0, Math.floor(stageWidth)), width: Math.max(0, Math.floor(stageWidth)) };
  }
  const dock = rightRoom >= leftRoom ? 'right' : 'left';
  const maximum = dock === 'right' ? rightRoom : leftRoom;
  const width = Math.max(minimum, Math.min(maximum, preferredWidth));
  return { dock, minimum, maximum, width };
}

const POST_GAME_SPLIT_MIN_COLUMN = 400;
const POST_GAME_SPLIT_MIN_FLANK = POST_GAME_SPLIT_MIN_COLUMN * 2 + 18;
const POST_GAME_RAIL_MIN_FLANK = 232;
const POST_GAME_SESSION_MIN_WIDTH = 548;
const POST_GAME_WIN_RATE_MIN_WIDTH = 448;

// Full post-game spatial placement around the already-placed board, decided
// strictly from stage/board geometry (never outcome or content height) so
// ready, play, win, loss, and restart never shift the board.
// 1. both: opposite flank >= minimum -> Game data in primary, ranks + live charts opposite.
// 2. split: opposite < minimum, primary >= 818 -> split primary into Game data (outer) + ranks/charts (inner).
// 3. single: primary docked (< 818) -> Game data in primary, ranks + live charts under replay.
// 4. rail: no flank >= minimum, left flank >= 232 -> ranks alone in left rail; Game data + charts below.
// 5. below: narrow/tight -> ranks under replay; Game data + charts below.
function postGameDockPlacement(stageWidth, boardLeft, boardRight, minimum, gap, preferredWidth, narrowViewport) {
  const primary = detailsDockPlacement(stageWidth, boardLeft, boardRight, minimum, gap, preferredWidth, narrowViewport);
  const clampedLeft = Math.max(0, Math.min(stageWidth, boardLeft));
  const clampedRight = Math.max(clampedLeft, Math.min(stageWidth, boardRight));
  const leftRoom = Math.floor(clampedLeft - gap);
  const rightRoom = Math.floor(stageWidth - clampedRight - gap);
  const footprint = Math.max(0, Math.round(clampedRight - clampedLeft));
  const fullStage = Math.max(0, Math.floor(stageWidth));

  if (!narrowViewport && primary.dock !== 'below') {
    const primarySide = primary.dock;
    const oppositeSide = primarySide === 'right' ? 'left' : 'right';
    const primaryRoom = primarySide === 'right' ? rightRoom : leftRoom;
    const oppositeRoom = oppositeSide === 'right' ? rightRoom : leftRoom;

    if (oppositeRoom >= minimum) {
      const sideWidth = Math.max(minimum, Math.min(oppositeRoom, preferredWidth));
      const corridor = Math.max(0, Math.floor(fullStage - primary.width - sideWidth - 2 * gap));
      const sessionSlot = footprint >= POST_GAME_SESSION_MIN_WIDTH
        ? 'under-board'
        : sideWidth >= POST_GAME_SESSION_MIN_WIDTH ? 'side' : 'below';
      const winRateSlot = corridor >= POST_GAME_WIN_RATE_MIN_WIDTH
        ? 'under-board'
        : sideWidth > corridor ? 'side' : 'under-board';
      return {
        mode: 'both',
        dock: primarySide,
        minimum,
        maximum: primary.maximum,
        width: primary.width,
        sideDock: oppositeSide,
        sideMinimum: minimum,
        sideMaximum: oppositeRoom,
        sideWidth,
        sideOffset: 0,
        liftLeftDock: false,
        leftDockTotalWidth: 0,
        underBoardWidth: Math.max(footprint, 460),
        ranksSlot: 'side',
        duringGameSlot: 'side',
        winRateSlot,
        sessionSlot,
      };
    }

    if (primaryRoom >= POST_GAME_SPLIT_MIN_FLANK) {
      const primaryMax = primaryRoom - POST_GAME_SPLIT_MIN_COLUMN - gap;
      const primaryWidth = Math.max(POST_GAME_SPLIT_MIN_COLUMN, Math.min(primaryMax, preferredWidth));
      const sideWidth = primaryRoom - primaryWidth - gap;
      const corridor = Math.max(0, Math.floor(fullStage - primaryWidth - sideWidth - 2 * gap));
      const sessionSlot = footprint >= POST_GAME_SESSION_MIN_WIDTH
        ? 'under-board'
        : sideWidth >= POST_GAME_SESSION_MIN_WIDTH ? 'side' : 'below';
      const winRateSlot = corridor >= POST_GAME_WIN_RATE_MIN_WIDTH
        ? 'under-board'
        : sideWidth > corridor ? 'side' : 'under-board';
      return {
        mode: 'split',
        dock: primarySide,
        minimum: POST_GAME_SPLIT_MIN_COLUMN,
        maximum: primaryMax,
        width: primaryWidth,
        sideDock: primarySide === 'right' ? 'split-right' : 'split-left',
        sideMinimum: POST_GAME_SPLIT_MIN_COLUMN,
        sideMaximum: primaryMax,
        sideWidth,
        sideOffset: primaryWidth + gap,
        liftLeftDock: primarySide === 'left',
        leftDockTotalWidth: primarySide === 'left' ? primaryRoom : 0,
        underBoardWidth: Math.max(footprint, 460),
        ranksSlot: 'side',
        duringGameSlot: 'side',
        winRateSlot,
        sessionSlot,
      };
    }

    return {
      mode: 'single',
      dock: primarySide,
      minimum,
      maximum: primary.maximum,
      width: primary.width,
      sideDock: 'none',
      sideMinimum: 0,
      sideMaximum: 0,
      sideWidth: 0,
      sideOffset: 0,
      liftLeftDock: primarySide === 'left',
      leftDockTotalWidth: primarySide === 'left' ? primary.width : 0,
      underBoardWidth: Math.min(Math.max(0, fullStage - primary.width - gap), Math.max(footprint, 680)),
      ranksSlot: 'under-board',
      duringGameSlot: 'under-board',
      winRateSlot: 'under-board',
      sessionSlot: 'below',
    };
  }

  if (!narrowViewport && leftRoom >= POST_GAME_RAIL_MIN_FLANK) {
    return {
      mode: 'rail',
      dock: 'below',
      minimum,
      maximum: fullStage,
      width: fullStage,
      sideDock: 'rail',
      sideMinimum: POST_GAME_RAIL_MIN_FLANK,
      sideMaximum: leftRoom,
      sideWidth: leftRoom,
      sideOffset: 0,
      liftLeftDock: false,
      leftDockTotalWidth: 0,
      underBoardWidth: footprint,
      ranksSlot: 'side',
      duringGameSlot: 'primary',
      winRateSlot: 'under-board',
      sessionSlot: 'below',
    };
  }

  return {
    mode: 'below',
    dock: 'below',
    minimum,
    maximum: fullStage,
    width: fullStage,
    sideDock: 'none',
    sideMinimum: 0,
    sideMaximum: 0,
    sideWidth: 0,
    sideOffset: 0,
    liftLeftDock: false,
    leftDockTotalWidth: 0,
    underBoardWidth: Math.min(fullStage, Math.max(footprint, POST_GAME_SESSION_MIN_WIDTH)),
    ranksSlot: 'under-board',
    duringGameSlot: 'primary',
    winRateSlot: 'under-board',
    sessionSlot: 'below',
  };
}

//-------PERSISTENT BOARD POSITION END-------

//-------PAGE LAYOUT (applied position, adaptive details dock, clearance)-------

const boardPositionButton = document.getElementById('board-position-btn');
const boardPositionPanel = document.getElementById('board-position-panel');
const boardPositionX = document.getElementById('board-position-x');
const boardPositionXNumber = document.getElementById('board-position-x-number');
const boardPositionY = document.getElementById('board-position-y');
const boardPositionYNumber = document.getElementById('board-position-y-number');
const boardPositionXTicks = [...boardPositionX.parentElement.querySelectorAll('.board-position-ticks > span')];
const boardPositionYTicks = [...boardPositionY.parentElement.querySelectorAll('.board-position-ticks > span')];
const boardPositionDragSurface = document.getElementById('board-position-drag-surface');

const BOARD_OFFSET_X_LIMIT = 2000;
const BOARD_OFFSET_Y_MIN_LIMIT = -1000;
const BOARD_OFFSET_Y_MAX_LIMIT = 2000;
const DETAILS_DOCK_GAP = 18;
const REPLAY_CONTROLS_MIN_WIDTH = 340;
const REPLAY_COMPACT_WIDE_MIN_WIDTH = 620;
const UNDER_BOARD_TWO_COLUMN_MIN_WIDTH = 680;
const BELOW_TWO_COLUMN_MIN_WIDTH = 900;

// Current renderRanks post-game blocks routed reactively across #result-stats,
// #side-results, #under-board, and the below-stage overview band whenever
// viewport size or board position changes. Null during ready/play, immediate
// game-end shell, Trial, and Co-op so those views keep direct ownership of
// #result-stats untouched.
let postGameBlocks = null;
let lastPostGameFit = null;

const POST_GAME_BLOCK_KEYS = ['profile', 'gameStats', 'placements', 'duringGame', 'winRateStretches', 'summary'];

function setPostGameBlocks(blocks) {
  // Remove managed nodes belonging to any previous result before routing new ones.
  if (postGameBlocks !== null) {
    for (const key of POST_GAME_BLOCK_KEYS) {
      const old = postGameBlocks[key];
      if (old && old !== blocks?.[key]) old.remove();
    }
  }
  // Replacing the immediate-end final-time shell once the real result starts arriving.
  const immediate = resultStats.querySelector(':scope > #stats-grid.immediate-stats');
  if (immediate !== null) immediate.remove();
  postGameBlocks = blocks;
  if (lastPostGameFit !== null) routePostGameBlocks(lastPostGameFit);
}

function updatePostGameBlock(key, node) {
  if (postGameBlocks === null) return;
  const old = postGameBlocks[key];
  if (old && old !== node) old.remove();
  postGameBlocks[key] = node;
  if (lastPostGameFit !== null) routePostGameBlocks(lastPostGameFit);
}

function replacePostGameBlock(key, oldNode, newNode) {
  if (postGameBlocks !== null && postGameBlocks[key] === oldNode) {
    postGameBlocks[key] = newNode;
  }
  oldNode.replaceWith(newNode);
  scheduleBoardLayout();
}

function clearPostGameBlocks() {
  if (postGameBlocks !== null) {
    for (const key of POST_GAME_BLOCK_KEYS) {
      postGameBlocks[key]?.remove();
    }
    postGameBlocks = null;
  }
  sideResults.textContent = '';
  sideResults.hidden = true;
  underBoard.textContent = '';
  underBoard.hidden = true;
  delete underBoard.dataset.underColumns;
  sideResize.hidden = true;
}

// Reconcile only managed nodes inside `container` without clobbering unrelated
// children or churning the DOM when order already matches (preserving focus,
// scrollTop, and ResizeObservers).
function placeManagedNodes(container, desired, managedSet) {
  let matches = true;
  const currentManaged = [...container.children].filter((child) => managedSet.has(child));
  if (currentManaged.length !== desired.length) matches = false;
  else {
    for (let i = 0; i < desired.length; i++) {
      if (currentManaged[i] !== desired[i]) { matches = false; break; }
    }
  }
  if (matches) return;
  for (const child of currentManaged) {
    if (!desired.includes(child)) child.remove();
  }
  // Keep unmanaged children (e.g. test fixtures) after managed nodes.
  const firstUnmanaged = [...container.children].find((child) => !managedSet.has(child)) || null;
  for (const node of desired) {
    container.insertBefore(node, firstUnmanaged);
  }
}

function routePostGameBlocks(fit) {
  if (postGameBlocks === null) {
    const hideSide = sideResults.childElementCount === 0;
    if (sideResults.hidden !== hideSide) sideResults.hidden = hideSide;
    const hideUnder = underBoard.childElementCount === 0;
    if (underBoard.hidden !== hideUnder) underBoard.hidden = hideUnder;
    return;
  }
  const { profile, gameStats, placements, duringGame, winRateStretches, summary, overviewBand } = postGameBlocks;
  const managed = new Set([profile, gameStats, placements, duringGame, winRateStretches, summary].filter(Boolean));
  const primaryNodes = [];
  const sideNodes = [];
  const underNodes = [];
  const belowNodes = [];

  const mainDetail = profile || gameStats;
  if (mainDetail) primaryNodes.push(mainDetail);

  if (placements) {
    if (fit.ranksSlot === 'side') sideNodes.push(placements);
    else if (fit.ranksSlot === 'under-board') underNodes.push(placements);
    else belowNodes.push(placements);
  }

  if (winRateStretches) {
    if (fit.winRateSlot === 'side') sideNodes.push(winRateStretches);
    else if (fit.winRateSlot === 'under-board') underNodes.push(winRateStretches);
    else belowNodes.push(winRateStretches);
  }

  if (duringGame) {
    if (fit.duringGameSlot === 'side') sideNodes.push(duringGame);
    else if (fit.duringGameSlot === 'under-board') underNodes.push(duringGame);
    else primaryNodes.push(duringGame);
  }

  if (summary) {
    if (fit.sessionSlot === 'under-board') underNodes.push(summary);
    else if (fit.sessionSlot === 'side') sideNodes.push(summary);
    else belowNodes.push(summary);
  }

  placeManagedNodes(resultStats, primaryNodes, managed);
  placeManagedNodes(sideResults, sideNodes, managed);
  placeManagedNodes(underBoard, underNodes, managed);
  if (overviewBand) {
    placeManagedNodes(overviewBand, belowNodes, managed);
    overviewBand.hidden = overviewBand.childElementCount === 0;
  }

  const hideSide = sideResults.childElementCount === 0;
  if (sideResults.hidden !== hideSide) sideResults.hidden = hideSide;
  const hideUnder = underBoard.childElementCount === 0;
  if (underBoard.hidden !== hideUnder) underBoard.hidden = hideUnder;
  const underCols = fit.mode === 'single' && underBoard.childElementCount >= 2
    && fit.underBoardWidth >= UNDER_BOARD_TWO_COLUMN_MIN_WIDTH ? '2' : '';
  if (underCols === '') {
    if ('underColumns' in underBoard.dataset) delete underBoard.dataset.underColumns;
  } else if (underBoard.dataset.underColumns !== underCols) {
    underBoard.dataset.underColumns = underCols;
  }
}

let appliedBoardOffsetX = 0;
let appliedBoardOffsetY = 0;
let boardPositionRange = {
  minX: -BOARD_OFFSET_X_LIMIT,
  maxX: BOARD_OFFSET_X_LIMIT,
  minY: BOARD_OFFSET_Y_MIN_LIMIT,
  maxY: BOARD_OFFSET_Y_MAX_LIMIT,
};
let boardLayoutFrame = null;
let stopBoardPositionDrag = null;
let cachedLayoutConstants = null;

function readLayoutConstants() {
  if (cachedLayoutConstants === null) {
    const style = getComputedStyle(pageLayout);
    cachedLayoutConstants = {
      inset: parseFloat(style.getPropertyValue('--board-edge-inset')),
      sidebarMin: parseFloat(style.getPropertyValue('--game-sidebar-min-width')),
    };
  }
  return cachedLayoutConstants;
}

function setStyleProp(element, name, value) {
  if (element.style.getPropertyValue(name) !== value) {
    if (value === '') element.style.removeProperty(name);
    else element.style.setProperty(name, value);
  }
}

function setAttrIfChanged(element, name, value) {
  if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}

// Board layout uses document coordinates so scrolling cannot move content.
function boardPageRect(element) {
  return boardPositionLayoutRect(
    element.getBoundingClientRect(), window.scrollX, window.scrollY, false);
}

function syncAxisSlider(rangeInput, numberInput, tickSpans, min, max, value) {
  const locked = min >= max;
  const minStr = String(min);
  const maxStr = String(max);
  const valStr = String(value);
  if (rangeInput.min !== minStr) rangeInput.min = minStr;
  if (rangeInput.max !== maxStr) rangeInput.max = maxStr;
  if (numberInput.min !== minStr) numberInput.min = minStr;
  if (numberInput.max !== maxStr) numberInput.max = maxStr;
  if (rangeInput.disabled !== locked) rangeInput.disabled = locked;
  if (numberInput.disabled !== locked) numberInput.disabled = locked;
  if (rangeInput.value !== valStr) rangeInput.value = valStr;
  if (numberInput.value !== valStr) numberInput.value = valStr;
  if (tickSpans.length === 5) {
    const labels = locked
      ? [minStr, '', '', '', maxStr]
      : [min, Math.round(min + (max - min) * 0.25), Math.round((min + max) / 2),
          Math.round(min + (max - min) * 0.75), max].map(String);
    tickSpans.forEach((span, i) => {
      if (span.textContent !== labels[i]) span.textContent = labels[i];
    });
  }
}

function syncBoardPositionInputs() {
  const xVal = Math.max(boardPositionRange.minX, Math.min(boardPositionRange.maxX, appliedBoardOffsetX));
  const yVal = Math.max(boardPositionRange.minY, Math.min(boardPositionRange.maxY, appliedBoardOffsetY));
  syncAxisSlider(boardPositionX, boardPositionXNumber, boardPositionXTicks,
    boardPositionRange.minX, boardPositionRange.maxX, xVal);
  syncAxisSlider(boardPositionY, boardPositionYNumber, boardPositionYTicks,
    boardPositionRange.minY, boardPositionRange.maxY, yVal);
}

// Keep the editor beside the board without constraining the position being
// chosen. At screen edges, another side or an overlap keeps Done reachable.
function placeBoardPositionPanel() {
  if (boardPositionPanel.hidden) return;
  const margin = 12;
  const viewport = window.visualViewport;
  const bounds = {
    left: viewport.offsetLeft + margin,
    top: viewport.offsetTop + margin,
    right: viewport.offsetLeft + viewport.width - margin,
    bottom: viewport.offsetTop + viewport.height - margin,
  };
  boardPositionPanel.style.maxWidth = Math.max(0, bounds.right - bounds.left) + 'px';
  boardPositionPanel.style.maxHeight = Math.max(0, bounds.bottom - bounds.top) + 'px';
  const frame = gameFrame.getBoundingClientRect();
  let anchor = frame;
  if (!replayControls.hidden) {
    const replay = replayControls.getBoundingClientRect();
    const left = Math.min(frame.left, replay.left);
    const top = Math.min(frame.top, replay.top);
    const right = Math.max(frame.right, replay.right);
    const bottom = Math.max(frame.bottom, replay.bottom);
    anchor = { left, top, right, bottom, width: right - left, height: bottom - top };
  }
  const placed = boardPositionPanelRect(anchor,
    boardPositionPanel.offsetWidth, boardPositionPanel.offsetHeight, bounds);
  boardPositionPanel.style.left = placed.left + 'px';
  boardPositionPanel.style.top = placed.top + 'px';
}

// Measure the top stage once so board placement and adaptive details docking
// share one geometry snapshot without triggering interleaved reflows.
function measureTopStage() {
  const scrollX = window.scrollX;
  const scrollY = window.scrollY;
  const pageLayoutTop = pageLayout.getBoundingClientRect().top + scrollY;
  const stageClientRect = topStage.getBoundingClientRect();
  const stageRect = boardPositionLayoutRect(stageClientRect, scrollX, scrollY, false);
  const trialNoBoard = gameArea.classList.contains('trial-no-board')
    || gameArea.classList.contains('coop-no-board');
  const frameClientRect = trialNoBoard ? null : gameFrame.getBoundingClientRect();
  const frameRect = frameClientRect === null ? null
    : boardPositionLayoutRect(frameClientRect, scrollX, scrollY, false);
  const setupBottom = Math.max(...[pageHead, modeOptions, coopBar, boardLabPanel]
    .filter((row) => !row.hidden)
    .map((row) => row.getBoundingClientRect().bottom + scrollY));
  return { scrollX, scrollY, pageLayoutTop, stageClientRect, stageRect, trialNoBoard, frameClientRect, frameRect, setupBottom };
}

// A trial's lobby and review show no board, so nothing is placed: the hidden
// frame measures as an empty box at the page origin, and constraining that
// box would push the offset further on every layout pass.
function boardPositionOffset(snapshot = measureTopStage()) {
  if (snapshot.trialNoBoard) {
    return { x: 0, y: 0, range: boardPositionRange, snapshot };
  }
  const { inset } = readLayoutConstants();
  const base = boardPositionRect(snapshot.frameRect, -appliedBoardOffsetX, -appliedBoardOffsetY);
  const viewportRight = Math.max(inset, window.innerWidth - inset);
  let left = Math.max(inset, snapshot.stageRect.left + inset);
  let right = Math.min(viewportRight, snapshot.stageRect.right - inset);
  if (right < left) {
    left = snapshot.stageRect.left;
    right = snapshot.stageRect.right;
  }
  const bounds = { left, right, top: snapshot.setupBottom + inset };
  const placed = constrainBoardOffset(base, bounds, [], settings.boardOffsetX, settings.boardOffsetY);
  const xRange = boardOffsetXRange(base, bounds);
  let minX = Math.max(-BOARD_OFFSET_X_LIMIT, Math.ceil(xRange.minX));
  let maxX = Math.min(BOARD_OFFSET_X_LIMIT, Math.floor(xRange.maxX));
  if (minX > maxX) {
    minX = placed.x;
    maxX = placed.x;
  }
  const minY = Math.max(BOARD_OFFSET_Y_MIN_LIMIT, Math.min(0, Math.ceil(bounds.top - base.top)));
  return {
    ...placed,
    range: { minX, maxX, minY, maxY: BOARD_OFFSET_Y_MAX_LIMIT },
    snapshot,
  };
}

function applyBoardPosition(snapshot = measureTopStage()) {
  if (settings === null) return null;
  const placed = boardPositionOffset(snapshot);
  const prevX = appliedBoardOffsetX;
  appliedBoardOffsetX = placed.x;
  appliedBoardOffsetY = placed.y;
  boardPositionRange = placed.range;
  setStyleProp(gameArea, '--board-position-applied-x', placed.x === 0 ? '' : placed.x + 'px');
  setStyleProp(gameArea, '--board-position-applied-y', placed.y === 0 ? '' : placed.y + 'px');
  setStyleProp(gameArea, '--board-position-flow-clearance', placed.y <= 0 ? '' : placed.y + 'px');

  if (!boardPositionDragSurface.hidden) {
    boardPositionDragSurface.style.left = gameFrame.offsetLeft + 'px';
    boardPositionDragSurface.style.top = gameFrame.offsetTop + 'px';
    boardPositionDragSurface.style.width = gameFrame.offsetWidth + 'px';
    boardPositionDragSurface.style.height = gameFrame.offsetHeight + 'px';
  }
  if (!boardPositionPanel.hidden) {
    syncBoardPositionInputs();
    placeBoardPositionPanel();
  }
  return { ...placed, deltaX: placed.x - prevX };
}

function syncReplayBounds(snapshot) {
  // Keep transport sizing variables directly on #replay-controls so changing
  // them never invalidates the board's cell grid.
  setStyleProp(replayControls, '--stage-width', Math.round(snapshot.stageClientRect.width) + 'px');
  if (snapshot.frameClientRect !== null) {
    setStyleProp(replayControls, '--board-frame-width', Math.round(snapshot.frameClientRect.width) + 'px');
  }
}

function syncBoardLayout() {
  if (settings === null) return;
  const snapshot = measureTopStage();
  syncReplayBounds(snapshot);
  const placed = applyBoardPosition(snapshot);
  syncGameSidebar(snapshot, placed ? placed.deltaX : 0);
  syncGuardianAngelPlacement();
  syncResultClearance();
  recordLayoutIfMoved();
}

function scheduleBoardLayout() {
  if (boardLayoutFrame !== null) return;
  boardLayoutFrame = requestAnimationFrame(() => {
    boardLayoutFrame = null;
    syncBoardLayout();
  });
}

// Game data's chart takes the docked column height left below the summary,
// controls, and live perf charts, so the options row under it stays in view.
// Each open side keeps a readable plot's height; a column too short for that
// scrolls instead of crushing them. Below the board, game data flows at full
// readable height (matching live perf charts when side by side).
const GAME_DATA_SIDE_MIN_HEIGHT = 240;
const GAME_DATA_SUBVIEW_MIN_HEIGHT = 480;

let appliedLeftDockLift = 0;

// Let the docked details column use the full visible viewport height so game
// data fills the screen vertically without crushing rows or leaving empty space.
function syncDetailsDockMaxHeight(stageDocTop = null) {
  const dock = topStage.dataset.detailsDock;
  const docked = dock === 'left' || dock === 'right';
  if (!docked) {
    setStyleProp(gameSidebar, '--details-dock-max-height', '');
    return;
  }
  const lift = dock === 'left' ? appliedLeftDockLift : 0;
  const top = stageDocTop !== null ? stageDocTop : topStage.getBoundingClientRect().top + window.scrollY;
  const viewportRoom = Math.max(480, Math.floor(window.innerHeight - (top - lift) - 16));
  setStyleProp(gameSidebar, '--details-dock-max-height', viewportRoom + 'px');
}

function fitGameDataToSidebar(syncDockHeight = true) {
  const profile = resultStats.querySelector('.board-time-profile');
  if (profile === null || resultsBox.hidden || !profile.checkVisibility()) return;
  const below = topStage.dataset.detailsDock === 'below';
  let targetHeight = '';
  if (below) {
    const sibling = resultStats.querySelector('.during-game');
    const siblingHeight = topStage.dataset.belowColumns === '2' && sibling !== null && sibling.checkVisibility()
      ? Math.floor(sibling.getBoundingClientRect().height) : 0;
    if (profile.dataset.screen !== 'chart') {
      targetHeight = Math.max(GAME_DATA_SUBVIEW_MIN_HEIGHT, siblingHeight) + 'px';
    } else {
      const section = profile.querySelector('.game-data-section.open');
      if (section !== null) {
        const fixed = profile.getBoundingClientRect().height - section.getBoundingClientRect().height;
        const openSides = Number(section.dataset.openSides);
        const needed = Math.ceil(fixed) + openSides * GAME_DATA_SIDE_MIN_HEIGHT;
        targetHeight = (siblingHeight > 0
          ? Math.max(needed, siblingHeight)
          : Math.max(needed, Math.min(620, Math.round(window.innerHeight * 0.65)))) + 'px';
      }
    }
  } else {
    if (syncDockHeight) syncDetailsDockMaxHeight();
    const column = getComputedStyle(gameSidebar);
    const offset = profile.getBoundingClientRect().top - gameSidebar.getBoundingClientRect().top + gameSidebar.scrollTop;
    const bottom = parseFloat(column.maxHeight) - parseFloat(column.paddingBottom) - parseFloat(column.borderBottomWidth);
    const room = Math.floor(bottom - offset);
    if (profile.dataset.screen !== 'chart') {
      targetHeight = Math.max(GAME_DATA_SUBVIEW_MIN_HEIGHT, room) + 'px';
    } else {
      const section = profile.querySelector('.game-data-section.open');
      if (section !== null) {
        const fixed = profile.getBoundingClientRect().height - section.getBoundingClientRect().height;
        const openSides = Number(section.dataset.openSides);
        targetHeight = Math.max(Math.ceil(fixed) + openSides * GAME_DATA_SIDE_MIN_HEIGHT, room) + 'px';
      }
    }
  }
  if (profile.style.height !== targetHeight) profile.style.height = targetHeight;
}

// Adaptive details dock around the placed board inside #top-stage:
// docks into the wider free flank (right on ties) when at least 320 px fits,
// and drops directly below the board at full width otherwise. The footprint
// always reserves the replay transport's minimum width so ending a small
// board never shifts the docked panel.
function detailsColumnFit(snapshot = null, deltaX = 0) {
  const stageRect = snapshot !== null ? snapshot.stageClientRect : topStage.getBoundingClientRect();
  const { sidebarMin: minimum } = readLayoutConstants();
  let boardLeft;
  let boardRight;
  let boardCenter;
  let frameWidth = REPLAY_CONTROLS_MIN_WIDTH;
  if (gameArea.classList.contains('trial-no-board') || gameArea.classList.contains('coop-no-board')) {
    const stageEl = gameArea.classList.contains('coop-no-board')
      ? document.getElementById('coop-lobby')
      : document.getElementById('trial-stage');
    const trialRect = stageEl.getBoundingClientRect();
    frameWidth = trialRect.width;
    const width = Math.max(trialRect.width, REPLAY_CONTROLS_MIN_WIDTH);
    boardCenter = stageRect.width / 2;
    boardLeft = boardCenter - width / 2;
    boardRight = boardCenter + width / 2;
  } else {
    const frame = snapshot !== null && snapshot.frameClientRect !== null
      ? snapshot.frameClientRect : gameFrame.getBoundingClientRect();
    frameWidth = frame.width;
    const footprint = Math.max(frame.width, REPLAY_CONTROLS_MIN_WIDTH);
    boardCenter = (frame.left + frame.right) / 2 + deltaX - stageRect.left;
    boardLeft = boardCenter - footprint / 2;
    boardRight = boardCenter + footprint / 2;
  }
  return {
    ...postGameDockPlacement(
      stageRect.width,
      boardLeft,
      boardRight,
      minimum,
      DETAILS_DOCK_GAP,
      Math.round(settings.detailsColumnShare * window.innerWidth),
      window.innerWidth <= 700),
    stageWidth: stageRect.width,
    boardCenter,
    frameWidth,
  };
}

function detailsColumnWidth(fit, share) {
  return Math.max(fit.minimum, Math.min(fit.maximum, Math.round(share * window.innerWidth)));
}

function syncGameSidebar(snapshot = null, deltaX = 0) {
  const fit = detailsColumnFit(snapshot, deltaX);
  lastPostGameFit = fit;
  const dock = fit.dock;
  const docked = dock !== 'below';
  const sideDock = fit.sideDock;
  const leftDock = fit.liftLeftDock;
  const wasLeftDock = pageLayout.dataset.leftDock === 'true';
  if (topStage.dataset.detailsDock !== dock) topStage.dataset.detailsDock = dock;
  if (topStage.dataset.sideDock !== sideDock) topStage.dataset.sideDock = sideDock;
  if (topStage.dataset.postGameMode !== fit.mode) topStage.dataset.postGameMode = fit.mode;

  routePostGameBlocks(fit);

  const hideResults = resultStats.childElementCount === 0;
  if (resultsBox.hidden !== hideResults) resultsBox.hidden = hideResults;
  if (leftDock) {
    if (!wasLeftDock) pageLayout.dataset.leftDock = 'true';
    setStyleProp(pageLayout, '--left-dock-width', fit.leftDockTotalWidth + 'px');
    const lift = !wasLeftDock || snapshot === null
      ? Math.max(0, Math.round(topStage.getBoundingClientRect().top - pageLayout.getBoundingClientRect().top))
      : Math.max(0, Math.round(snapshot.stageRect.top - snapshot.pageLayoutTop));
    appliedLeftDockLift = lift;
    setStyleProp(gameSidebar, '--left-dock-top-lift', lift + 'px');
    setStyleProp(detailsResize, '--left-dock-top-lift', lift + 'px');
    setStyleProp(sideResults, '--left-dock-top-lift', fit.mode === 'split' ? lift + 'px' : '');
  } else {
    if (wasLeftDock) delete pageLayout.dataset.leftDock;
    setStyleProp(pageLayout, '--left-dock-width', '');
    appliedLeftDockLift = 0;
    setStyleProp(gameSidebar, '--left-dock-top-lift', '');
    setStyleProp(detailsResize, '--left-dock-top-lift', '');
    setStyleProp(sideResults, '--left-dock-top-lift', '');
  }

  let freeLeft = 0;
  let freeRight = fit.stageWidth;
  if (dock === 'left') {
    freeLeft = (fit.mode === 'split' ? fit.leftDockTotalWidth : fit.width) + DETAILS_DOCK_GAP;
  } else if (dock === 'right') {
    freeRight = fit.stageWidth - (fit.mode === 'split' ? fit.width + DETAILS_DOCK_GAP + fit.sideWidth : fit.width) - DETAILS_DOCK_GAP;
  }
  if (sideDock === 'left' || sideDock === 'rail') {
    freeLeft = Math.max(freeLeft, fit.sideWidth + DETAILS_DOCK_GAP);
  } else if (sideDock === 'right') {
    freeRight = Math.min(freeRight, fit.stageWidth - fit.sideWidth - DETAILS_DOCK_GAP);
  }

  const replayRoom = Math.floor(2 * Math.max(0, Math.min(fit.boardCenter - freeLeft, freeRight - fit.boardCenter)));
  setStyleProp(replayControls, '--replay-room-width', replayRoom + 'px');
  const expectedTransportWidth = Math.min(
    fit.stageWidth,
    Math.max(REPLAY_CONTROLS_MIN_WIDTH, fit.frameWidth, Math.min(REPLAY_COMPACT_WIDE_MIN_WIDTH, replayRoom)));
  const compactMode = expectedTransportWidth >= REPLAY_COMPACT_WIDE_MIN_WIDTH ? 'wide' : 'narrow';
  if (replayControls.dataset.replayCompact !== compactMode) replayControls.dataset.replayCompact = compactMode;

  const corridor = Math.max(0, Math.floor(freeRight - freeLeft));
  const underWidth = Math.min(corridor, Math.max(0, fit.underBoardWidth));
  const underLeft = Math.max(freeLeft, Math.min(freeRight - underWidth, Math.round(fit.boardCenter - underWidth / 2)));
  setStyleProp(underBoard, 'width', underWidth > 0 ? underWidth + 'px' : '');
  setStyleProp(underBoard, 'margin-left', underLeft > 0 ? Math.round(underLeft) + 'px' : '');

  if (docked) {
    const widthVal = fit.width + 'px';
    setStyleProp(gameSidebar, '--details-dock-width', widthVal);
    setStyleProp(detailsResize, '--details-dock-width', widthVal);
    syncDetailsDockMaxHeight(snapshot !== null && wasLeftDock === leftDock ? snapshot.stageRect.top : null);
    if ('belowColumns' in topStage.dataset) delete topStage.dataset.belowColumns;
  } else {
    setStyleProp(gameSidebar, '--details-dock-width', '');
    setStyleProp(detailsResize, '--details-dock-width', '');
    setStyleProp(gameSidebar, '--details-dock-max-height', '');
    if (detailsResize.style.height !== '') detailsResize.style.height = '';
    if (topStage.style.minHeight !== '') topStage.style.minHeight = '';
    const cols = fit.width >= BELOW_TWO_COLUMN_MIN_WIDTH && resultStats.childElementCount >= 2 ? '2' : '1';
    if (topStage.dataset.belowColumns !== cols) topStage.dataset.belowColumns = cols;
  }

  if (sideDock !== 'none') {
    const sideWidthVal = fit.sideWidth + 'px';
    setStyleProp(sideResults, '--side-dock-width', sideWidthVal);
    setStyleProp(sideResize, '--side-dock-width', sideWidthVal);
    setStyleProp(sideResults, '--side-dock-offset', fit.sideOffset > 0 ? fit.sideOffset + 'px' : '');
  } else {
    setStyleProp(sideResults, '--side-dock-width', '');
    setStyleProp(sideResize, '--side-dock-width', '');
    setStyleProp(sideResults, '--side-dock-offset', '');
  }

  if (detailsResize.hidden !== !docked) detailsResize.hidden = !docked;
  setAttrIfChanged(detailsResize, 'aria-valuemin', String(fit.minimum));
  setAttrIfChanged(detailsResize, 'aria-valuemax', String(fit.maximum));
  setAttrIfChanged(detailsResize, 'aria-valuenow', String(fit.width));

  const showSideResize = fit.mode === 'both' && !sideResults.hidden;
  if (sideResize.hidden !== !showSideResize) sideResize.hidden = !showSideResize;
  if (showSideResize) {
    setAttrIfChanged(sideResize, 'aria-valuemin', String(fit.sideMinimum));
    setAttrIfChanged(sideResize, 'aria-valuemax', String(fit.sideMaximum));
    setAttrIfChanged(sideResize, 'aria-valuenow', String(fit.sideWidth));
  } else if (sideResize.style.height !== '') {
    sideResize.style.height = '';
  }

  fitGameDataToSidebar(false);
}

// The docked columns' board-facing edge grips sit in the 18px gap between each
// column and the board (or between split columns), at each column's height.
// Dragging either grip updates the shared detailsColumnShare without moving the board.
const detailsResize = document.getElementById('details-resize');
const DETAILS_RESIZE_KEY_STEP = 10;
let sidebarClearanceFrame = null;
const dockClearanceObserver = new ResizeObserver((entries) => {
  if (settings === null) return;
  let measuredSidebar = null;
  for (const entry of entries) {
    if (entry.target === gameSidebar) {
      const box = entry.borderBoxSize && entry.borderBoxSize[0];
      measuredSidebar = box ? box.blockSize : null;
    }
  }
  // Defer the ancestor min-height update to the next frame so mutating
  // #top-stage (shallower than #game-sidebar and observed for width changes)
  // never triggers a ResizeObserver undelivered-notifications error.
  if (sidebarClearanceFrame !== null) cancelAnimationFrame(sidebarClearanceFrame);
  sidebarClearanceFrame = requestAnimationFrame(() => {
    sidebarClearanceFrame = null;
    syncResultClearance(measuredSidebar);
  });
});
dockClearanceObserver.observe(gameSidebar);
dockClearanceObserver.observe(sideResults);

function setDetailsColumnWidth(fit, width, min = fit.minimum, max = fit.maximum) {
  settings.detailsColumnShare = Math.max(min, Math.min(max, width)) / window.innerWidth;
}

function bindDockResizeGrip(grip, getSpec) {
  grip.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const spec = getSpec();
    if (spec === null) return;
    const step = (event.key === 'ArrowRight' ? 1 : -1) * spec.sign * DETAILS_RESIZE_KEY_STEP;
    setDetailsColumnWidth(spec.fit, spec.startWidth + step, spec.min, spec.max);
    saveSettings();
    syncBoardLayout();
  });

  grip.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    const spec = getSpec();
    if (spec === null) return;
    event.preventDefault();
    grip.setPointerCapture(event.pointerId);
    grip.classList.add('dragging');
    const startX = event.clientX;
    let frame = null;
    const move = (ev) => {
      setDetailsColumnWidth(spec.fit, spec.startWidth + spec.sign * (ev.clientX - startX), spec.min, spec.max);
      if (frame === null) {
        frame = requestAnimationFrame(() => {
          frame = null;
          syncBoardLayout();
        });
      }
    };
    const stop = () => {
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('lostpointercapture', stop);
      grip.classList.remove('dragging');
      if (frame !== null) cancelAnimationFrame(frame);
      saveSettings();
      syncBoardLayout();
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('lostpointercapture', stop);
  });
}

bindDockResizeGrip(detailsResize, () => {
  const fit = detailsColumnFit();
  if (fit.dock === 'below') return null;
  return {
    fit,
    sign: fit.dock === 'left' ? 1 : -1,
    min: fit.minimum,
    max: fit.maximum,
    startWidth: detailsColumnWidth(fit, settings.detailsColumnShare),
  };
});

bindDockResizeGrip(sideResize, () => {
  const fit = detailsColumnFit();
  if (fit.mode !== 'both') return null;
  return {
    fit,
    sign: fit.sideDock === 'left' ? 1 : -1,
    min: fit.sideMinimum,
    max: fit.sideMaximum,
    startWidth: Math.max(fit.sideMinimum, Math.min(fit.sideMaximum, Math.round(settings.detailsColumnShare * window.innerWidth))),
  };
});

function syncGuardianAngelPlacement() {
  if (guardianAngelLive.childElementCount === 0) {
    if (guardianAngelLive.classList.contains('guardian-angel-left') || guardianAngelLive.classList.contains('guardian-angel-below')) {
      guardianAngelLive.classList.remove('guardian-angel-left', 'guardian-angel-below');
    }
    return;
  }
  guardianAngelLive.classList.remove('guardian-angel-left', 'guardian-angel-below');
  const mainRect = boardPageRect(mainElement);
  const { inset } = readLayoutConstants();
  const docked = topStage.dataset.detailsDock === 'left' || topStage.dataset.detailsDock === 'right';
  const sideDocked = topStage.dataset.sideDock && topStage.dataset.sideDock !== 'none' && !sideResults.hidden;
  const blockers = [];
  if (docked) blockers.push(boardPageRect(gameSidebar));
  if (sideDocked) blockers.push(boardPageRect(sideResults));
  const collides = (rect) => rect.left < mainRect.left + inset
    || rect.right > mainRect.right - inset
    || blockers.some((dockRect) => boardPositionOverlapArea(rect, {
      left: dockRect.left - inset,
      top: dockRect.top - inset,
      right: dockRect.right + inset,
      bottom: dockRect.bottom + inset,
    }) > 0);

  if (!collides(boardPageRect(guardianAngelLive))) return;
  guardianAngelLive.classList.add('guardian-angel-left');
  if (!collides(boardPageRect(guardianAngelLive))) return;
  guardianAngelLive.classList.remove('guardian-angel-left');
  guardianAngelLive.classList.add('guardian-angel-below');
}

// Keep every section below #top-stage clear of both docked columns and any
// Guardian Angel callout hanging below the board, without moving the board.
// Also keeps each docked resize grip's height matched to its column.
function syncResultClearance(measuredSidebarHeight = null) {
  const dock = topStage.dataset.detailsDock;
  const sideDock = topStage.dataset.sideDock || 'none';
  const docked = dock === 'left' || dock === 'right';
  const hasSide = typeof sideResults !== 'undefined' && !sideResults.hidden && sideDock !== 'none';
  const sideHeight = hasSide ? sideResults.offsetHeight : 0;
  if (docked) {
    const lift = dock === 'left' ? appliedLeftDockLift : 0;
    const sidebarHeight = measuredSidebarHeight !== null ? measuredSidebarHeight : gameSidebar.offsetHeight;
    let needed = Math.max(0, sidebarHeight - lift);
    if (hasSide) {
      const sideLift = sideDock === 'split-left' ? appliedLeftDockLift : 0;
      needed = Math.max(needed, sideHeight - sideLift);
    }
    const noBoard = gameArea.classList.contains('trial-no-board') || gameArea.classList.contains('coop-no-board');
    let gaUnderExtra = 0;
    if (!noBoard && guardianAngelLive.childElementCount > 0) {
      const gaBottom = guardianAngelLive.getBoundingClientRect().bottom;
      needed = Math.max(needed, gaBottom - topStage.getBoundingClientRect().top);
      if (typeof underBoard !== 'undefined' && !underBoard.hidden) {
        gaUnderExtra = Math.max(0, Math.ceil(gaBottom - gameArea.getBoundingClientRect().bottom));
      }
    }
    const gripHeight = Math.ceil(sidebarHeight) + 'px';
    if (detailsResize.style.height !== gripHeight) detailsResize.style.height = gripHeight;
    if (typeof sideResize !== 'undefined') {
      const sideGrip = hasSide && (sideDock === 'left' || sideDock === 'right') ? Math.ceil(sideHeight) + 'px' : '';
      if (sideResize.style.height !== sideGrip) sideResize.style.height = sideGrip;
    }
    if (gameSidebar.style.marginTop !== '') gameSidebar.style.removeProperty('margin-top');
    if (typeof underBoard !== 'undefined') {
      const underMargin = gaUnderExtra > 0 ? (12 + gaUnderExtra) + 'px' : '';
      if (underBoard.style.marginTop !== underMargin) underBoard.style.marginTop = underMargin;
    }
    const target = needed > 0 ? Math.ceil(needed) + 'px' : '';
    if (topStage.style.minHeight !== target) topStage.style.minHeight = target;
  } else {
    if (detailsResize.style.height !== '') detailsResize.style.height = '';
    if (typeof sideResize !== 'undefined' && sideResize.style.height !== '') sideResize.style.height = '';
    if (topStage.style.minHeight !== '') topStage.style.minHeight = '';
    let gaExtra = 0;
    const noBoard = gameArea.classList.contains('trial-no-board') || gameArea.classList.contains('coop-no-board');
    const gameBottom = gameArea.getBoundingClientRect().bottom;
    if (!noBoard && guardianAngelLive.childElementCount > 0) {
      gaExtra = Math.max(0, Math.ceil(guardianAngelLive.getBoundingClientRect().bottom - gameBottom));
    }
    const railBottom = hasSide && sideDock === 'rail' ? sideResults.getBoundingClientRect().bottom : 0;
    const hasUnder = typeof underBoard !== 'undefined' && !underBoard.hidden;
    if (hasUnder) {
      const underMargin = gaExtra > 0 ? (12 + gaExtra) + 'px' : '';
      if (underBoard.style.marginTop !== underMargin) underBoard.style.marginTop = underMargin;
      const underBottom = underBoard.getBoundingClientRect().bottom;
      const railOverhang = railBottom > 0 ? Math.max(0, Math.ceil(railBottom - underBottom)) : 0;
      const sideMargin = railOverhang > 0 ? (16 + railOverhang) + 'px' : '';
      if (gameSidebar.style.marginTop !== sideMargin) gameSidebar.style.marginTop = sideMargin;
    } else {
      if (typeof underBoard !== 'undefined' && underBoard.style.marginTop !== '') underBoard.style.removeProperty('margin-top');
      const extra = Math.max(gaExtra, railBottom > 0 ? Math.ceil(railBottom - gameBottom) : 0);
      const margin = extra > 0 ? (16 + extra) + 'px' : '';
      if (gameSidebar.style.marginTop !== margin) gameSidebar.style.marginTop = margin;
    }
  }
}

//-------BOARD POSITION EDITOR (the position panel controls)-------

function setBoardPositionPreference(x, y, persist) {
  settings.boardOffsetX = Math.max(-BOARD_OFFSET_X_LIMIT, Math.min(BOARD_OFFSET_X_LIMIT, Math.round(x)));
  settings.boardOffsetY = Math.max(BOARD_OFFSET_Y_MIN_LIMIT, Math.min(BOARD_OFFSET_Y_MAX_LIMIT, Math.round(y)));
  syncBoardLayout();
  if (persist) saveSettings();
}

function setBoardPositionEditing(open, options = {}) {
  // Startup restores the saved state through here; only closing an open
  // editor hands focus back to its button, and only a user click from below
  // scrolls an off-screen board into view.
  const wasOpen = !boardPositionPanel.hidden;
  rememberPanel('boardPosition', open);
  if (!open && stopBoardPositionDrag !== null) stopBoardPositionDrag();
  boardPositionPanel.hidden = !open;
  boardPositionDragSurface.hidden = !open;
  boardPositionButton.setAttribute('aria-expanded', String(open));
  const noBoard = gameArea.classList.contains('trial-no-board') || gameArea.classList.contains('coop-no-board');
  if (open && options.scrollToBoard && !noBoard) {
    const rect = gameFrame.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > window.innerHeight) {
      gameFrame.scrollIntoView({ block: 'center', behavior: 'instant' });
    }
  }
  syncBoardLayout();
  if (open) boardPositionDragSurface.focus({ preventScroll: true });
  else if (wasOpen) boardPositionButton.focus({ preventScroll: true });
}

function bindBoardPositionInput(range, number, axis) {
  const apply = (source, persist) => {
    if (source.value === '' || !Number.isFinite(Number(source.value))) return;
    const value = Number(source.value);
    const x = axis === 'x' ? value : appliedBoardOffsetX;
    const y = axis === 'y' ? value : appliedBoardOffsetY;
    setBoardPositionPreference(x, y, persist);
  };
  range.addEventListener('input', () => apply(range, false));
  range.addEventListener('change', () => apply(range, true));
  number.addEventListener('change', () => apply(number, true));
}

function initBoardPositionControls() {
  syncBoardPositionInputs();
  boardPositionButton.addEventListener('click', () => {
    setBoardPositionEditing(boardPositionPanel.hidden, { scrollToBoard: true });
  });
  document.getElementById('board-position-done').addEventListener('click', () => {
    setBoardPositionEditing(false);
  });
  document.getElementById('board-position-reset').addEventListener('click', () => {
    setBoardPositionPreference(0, 0, true);
  });
  bindBoardPositionInput(boardPositionX, boardPositionXNumber, 'x');
  bindBoardPositionInput(boardPositionY, boardPositionYNumber, 'y');

  boardPositionDragSurface.addEventListener('keydown', (event) => {
    const deltas = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    if (!(event.key in deltas)) {
      if (event.key === 'Escape') setBoardPositionEditing(false);
      return;
    }
    event.preventDefault();
    const scale = event.shiftKey ? 10 : 1;
    const [dx, dy] = deltas[event.key];
    const nextX = appliedBoardOffsetX + dx * scale;
    const nextY = appliedBoardOffsetY + dy * scale;
    const clampedX = Math.max(boardPositionRange.minX, Math.min(boardPositionRange.maxX, nextX));
    const clampedY = Math.max(boardPositionRange.minY, Math.min(boardPositionRange.maxY, nextY));
    setBoardPositionPreference(clampedX, clampedY, true);
  });

  boardPositionDragSurface.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || stopBoardPositionDrag !== null) return;
    event.preventDefault();
    boardPositionDragSurface.focus({ preventScroll: true });
    const startX = event.clientX;
    const startY = event.clientY;
    const originX = appliedBoardOffsetX;
    const originY = appliedBoardOffsetY;
    const range = boardPositionRange;
    const move = (ev) => {
      if (ev.pointerId !== event.pointerId) return;
      const nextX = originX + ev.clientX - startX;
      const nextY = originY + ev.clientY - startY;
      const clampedX = Math.max(range.minX, Math.min(range.maxX, nextX));
      const clampedY = Math.max(range.minY, Math.min(range.maxY, nextY));
      setBoardPositionPreference(clampedX, clampedY, false);
    };
    const up = (ev) => {
      if (ev.pointerId !== event.pointerId) return;
      move(ev);
      stopBoardPositionDrag();
    };
    const cancel = (ev) => {
      if (ev.pointerId === event.pointerId) stopBoardPositionDrag();
    };
    const stop = () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      document.removeEventListener('pointercancel', cancel);
      window.removeEventListener('blur', stop);
      stopBoardPositionDrag = null;
      saveSettings();
    };
    stopBoardPositionDrag = stop;
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
    document.addEventListener('pointercancel', cancel);
    window.addEventListener('blur', stop);
  });

  boardPositionPanel.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') setBoardPositionEditing(false);
  });

  window.visualViewport.addEventListener('resize', placeBoardPositionPanel);
  window.visualViewport.addEventListener('scroll', placeBoardPositionPanel);

  if (typeof ResizeObserver !== 'undefined') {
    let lastStageWidth = -1;
    const observer = new ResizeObserver((entries) => {
      let changed = false;
      for (const entry of entries) {
        if (entry.target === topStage) {
          const width = Math.round(entry.contentRect.width);
          if (width !== lastStageWidth) {
            lastStageWidth = width;
            changed = true;
          }
        } else {
          changed = true;
        }
      }
      if (changed) scheduleBoardLayout();
    });
    observer.observe(topStage);
    observer.observe(pageHead);
    observer.observe(modeOptions);
    observer.observe(coopBar);
    observer.observe(boardLabPanel);
    observer.observe(gameFrame);
    observer.observe(guardianAngelLive);
    observer.observe(boardPositionPanel);
  }
}

//-------ZOOM (the persistent cell size) and the pixel ratio beside it-------

// Pages cannot read the browser zoom: devicePixelRatio is the browser zoom
// times the system display scale (2 on a 200%-scaled display at browser
// zoom 100%), so it must not be labeled as the zoom. A media query on the
// current ratio fires once when it changes.
const pixelRatioValue = document.getElementById('pixel-ratio-value');

function renderPixelRatio() {
  const ratio = window.devicePixelRatio;
  pixelRatioValue.textContent = String(Number(ratio.toFixed(2)));
  repaintScatterDots();
  matchMedia('(resolution: ' + ratio + 'dppx)')
    .addEventListener('change', renderPixelRatio, { once: true });
}

function applyCellSize(layout = true) {
  document.getElementById('zoom-select').value = String(settings.cellSize);
  document.documentElement.style.setProperty('--cell-size', settings.cellSize + 'px');
  if (layout) syncBoardLayout();
  if (coopActive() && coopViewingBoard()) coopRepositionAllCursors();
  if (tracing()) recordLayout();
}

function initCellSizeControl() {
  const select = document.getElementById('zoom-select');
  select.replaceChildren();
  const definition = SETTINGS_SCHEMA.find((s) => s.field === 'cellSize');
  for (const size of definition.choices) {
    const option = document.createElement('option');
    option.value = String(size);
    option.textContent = String(size);
    select.appendChild(option);
  }
  applyCellSize(false);
  renderPixelRatio();
  select.disabled = false;
  select.addEventListener('change', () => {
    const size = Number(select.value);
    if (!definition.valid(size)) {
      select.value = String(settings.cellSize);
      return;
    }
    settings.cellSize = size;
    saveSettings();
    applyCellSize();
  });
}
