'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const source = require('./game-source.js').source;
const css = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const start = source.indexOf('//-------PERSISTENT BOARD POSITION (pure constraint solver)-------');
const end = source.indexOf('//-------PERSISTENT BOARD POSITION END-------');
if (start < 0 || end < 0 || end <= start) {
  throw new Error('board-position solver span markers not found');
}
vm.runInThisContext(source.slice(start, end), {
  filename: 'board-position-solver-span.js',
});

let failures = 0;
function check(name, ok) {
  if (!ok) failures++;
  console.log((ok ? '  ok  ' : 'FAIL  ') + name);
}

const base = {
  left: 100, top: 100, right: 300, bottom: 300, width: 200, height: 200,
};
const bounds = { left: 0, right: 800, top: 50 };

{
  const beforeScroll = boardPositionLayoutRect(base, 0, 0, false);
  const viewportAfterScroll = {
    left: 60, top: -200, right: 260, bottom: 0, width: 200, height: 200,
  };
  const afterScroll = boardPositionLayoutRect(
    viewportAfterScroll, 40, 300, false);
  check('ordinary layout coordinates do not change when the page scrolls',
    afterScroll.left === beforeScroll.left && afterScroll.top === beforeScroll.top);

  const fixed = boardPositionLayoutRect(base, 40, 300, true);
  check('fixed chrome keeps its scroll-zero exclusion coordinates',
    fixed.left === base.left && fixed.top === base.top);
}

{
  const result = constrainBoardOffset(base, bounds, [], 50, 30);
  check('safe preferred position is unchanged',
    result.x === 50 && result.y === 30 && !result.adjusted);
}

{
  const result = constrainBoardOffset(base, bounds, [], -500, -500);
  check('position is clamped inside the left and top bounds',
    result.x === -100 && result.y === -50 && result.adjusted);
}

{
  const exclusion = {
    left: 250, top: 80, right: 500, bottom: 400, width: 250, height: 320,
  };
  const result = constrainBoardOffset(base, bounds, [exclusion], 0, 0);
  const placed = boardPositionRect(base, result.x, result.y);
  check('nearby fixed chrome pushes the board to its closest clear side',
    result.x === -58 && boardPositionOverlapArea(placed, exclusion) === 0);
}

{
  const exclusion = {
    left: 100, top: 80, right: 500, bottom: 400, width: 400, height: 320,
  };
  const result = constrainBoardOffset(
    base, { left: 100, right: 800, top: 50 }, [exclusion], 0, 0);
  const placed = boardPositionRect(base, result.x, result.y);
  check('board stacks below chrome when neither horizontal side is available',
    result.y === 308 && boardPositionOverlapArea(placed, exclusion) === 0);
}

{
  const wide = {
    left: -50, top: 100, right: 850, bottom: 300, width: 900, height: 200,
  };
  const result = constrainBoardOffset(wide, bounds, [], 75, 0);
  check('an oversized board keeps intentional horizontal overflow',
    result.x === 75);
}

{
  // An oversized board at its natural place, the stage's left edge (0),
  // inside an inset left bound (8): moved left by a saved offset from when
  // it fitted, it stops at its natural place, every column still in reach;
  // moved right it overflows to the right, where the page scrolls.
  const wide = { left: 0, top: 100, right: 900, bottom: 300, width: 900, height: 200 };
  const insetBounds = { left: 8, right: 792, top: 50 };
  check('an oversized board moved left keeps its left edge in reach',
    constrainBoardOffset(wide, insetBounds, [], -300, 0).x === 0);
  check('an oversized board moved right overflows to the right',
    constrainBoardOffset(wide, insetBounds, [], 120, 0).x === 120);
  // Placed right of the bound, it can move left as far as the bound.
  const placedRight = { left: 40, top: 100, right: 940, bottom: 300, width: 900, height: 200 };
  check('an oversized board right of the left bound moves left only to it',
    constrainBoardOffset(placedRight, insetBounds, [], -300, 0).x === -32);
  check('the editor range of an oversized board starts at that bound',
    boardOffsetXRange(wide, insetBounds).minX === 0 && boardOffsetXRange(wide, insetBounds).maxX === Infinity
    && boardOffsetXRange(placedRight, insetBounds).minX === -32);
}

{
  const viewport = { left: 12, top: 12, right: 1188, bottom: 888 };
  const board = boardPositionRect(base, 300, 50);
  const panel = boardPositionPanelRect(board, 350, 170, viewport);
  check('editor opens directly beneath the board',
    panel.top === board.bottom + 10
      && panel.left + panel.width / 2 === board.left + board.width / 2);
  const moved = boardPositionPanelRect(boardPositionRect(board, 80, 120), 350, 170, viewport);
  check('editor follows both axes of board movement',
    moved.left - panel.left === 80 && moved.top - panel.top === 120);

  const lowered = boardPositionRect(board, 0, 480);
  const above = boardPositionPanelRect(lowered, 350, 170, viewport);
  check('editor stays next to the board above it near the bottom edge',
    above.bottom === lowered.top - 10 && boardPositionOverlapArea(above, lowered) === 0);

  const narrow = { left: 12, top: 12, right: 378, bottom: 788 };
  const narrowBoard = { left: 55, top: 90, right: 325, bottom: 420, width: 270, height: 330 };
  const narrowPanel = boardPositionPanelRect(narrowBoard, 350, 170, narrow);
  check('narrow screens keep the editor at the board instead of the viewport bottom',
    narrowPanel.top === narrowBoard.bottom + 10
      && narrowPanel.left >= narrow.left && narrowPanel.right <= narrow.right);

  for (const [name, rect] of [
    ['oversized board', { left: -500, top: -500, right: 1500, bottom: 1500, width: 2000, height: 2000 }],
    ['scrolled past board', boardPositionRect(narrowBoard, 0, -1000)],
    ['board below viewport', boardPositionRect(narrowBoard, 0, 1000)],
  ]) {
    const visible = boardPositionPanelRect(rect, 350, 170, narrow);
    check(name + ' keeps the entire editor inside the viewport',
      visible.left >= narrow.left && visible.top >= narrow.top
        && visible.right <= narrow.right && visible.bottom <= narrow.bottom);
  }

  // Adaptive details dock placement around the already-placed board.
  const centeredWide = detailsDockPlacement(2496, 691, 1805, 320, 18, 1178, false);
  check('centered board with equal flanks docks details on the right',
    centeredWide.dock === 'right' && centeredWide.maximum === 673 && centeredWide.width === 673);

  const movedLeft = detailsDockPlacement(2496, 291, 1405, 320, 18, 1178, false);
  check('board moved left widens the right flank dock',
    movedLeft.dock === 'right' && movedLeft.maximum === 1073 && movedLeft.width === 1073);

  const movedRight = detailsDockPlacement(2496, 1091, 2205, 320, 18, 1178, false);
  check('board moved right flips details dock to the left flank',
    movedRight.dock === 'left' && movedRight.maximum === 1073 && movedRight.width === 1073);

  const farRight = detailsDockPlacement(2496, 1374, 2488, 320, 18, 1178, false);
  check('far-right board caps left dock width to the preferred width while exposing full flank maximum',
    farRight.dock === 'left' && farRight.maximum === 1356 && farRight.width === 1178);

  const centeredTooTight = detailsDockPlacement(1440, 163, 1277, 320, 18, 692, false);
  check('neither flank holding the minimum drops details below the board at full width',
    centeredTooTight.dock === 'below' && centeredTooTight.width === 1440);

  const phoneWidth = detailsDockPlacement(650, 155, 495, 320, 18, 320, true);
  check('narrow viewports drop details below the board at full width',
    phoneWidth.dock === 'below' && phoneWidth.width === 650);

  // Full post-game two-flank / split / single / rail / below placement solver.
  const bothExp1080 = postGameDockPlacement(1872, 503, 1369, 320, 18, 883, false);
  check('centered Expert at 1920 uses both flanks and puts session and current win rates under the board',
    bothExp1080.mode === 'both' && bothExp1080.dock === 'right' && bothExp1080.sideDock === 'left'
      && bothExp1080.ranksSlot === 'side' && bothExp1080.duringGameSlot === 'side'
      && bothExp1080.winRateSlot === 'under-board'
      && bothExp1080.sessionSlot === 'under-board' && !bothExp1080.liftLeftDock);

  const bothBeg1080 = postGameDockPlacement(1872, 766, 1106, 320, 18, 883, false);
  check('centered Beginner at 1920 uses both flanks and puts session and current win rates in the wide side column',
    bothBeg1080.mode === 'both' && bothBeg1080.sideWidth >= 548
      && bothBeg1080.winRateSlot === 'side' && bothBeg1080.sessionSlot === 'side');

  const bothInt1080 = postGameDockPlacement(1872, 699, 1173, 320, 18, 883, false);
  check('centered Intermediate at 1920 keeps current win rates under the board',
    bothInt1080.mode === 'both' && bothInt1080.winRateSlot === 'under-board');

  const bothBeg1440 = postGameDockPlacement(1392, 526, 866, 320, 18, 662, false);
  check('centered Beginner at 1440 uses both flanks and falls back session below when narrow',
    bothBeg1440.mode === 'both' && bothBeg1440.sideWidth < 548 && bothBeg1440.sessionSlot === 'below');

  const splitLeft2560 = postGameDockPlacement(2512, 1323, 2189, 320, 18, 1178, false);
  check('Expert moved far right at 2560 splits the wide left flank and lifts both columns',
    splitLeft2560.mode === 'split' && splitLeft2560.dock === 'left' && splitLeft2560.sideDock === 'split-left'
      && splitLeft2560.liftLeftDock && splitLeft2560.leftDockTotalWidth === 1305
      && splitLeft2560.width >= 400 && splitLeft2560.sideWidth >= 400
      && splitLeft2560.sessionSlot === 'under-board');

  const singleRight1440 = postGameDockPlacement(1392, 20, 886, 320, 18, 662, false);
  check('Expert moved left at 1440 docks Game data right and puts ranks + live charts under replay',
    singleRight1440.mode === 'single' && singleRight1440.dock === 'right' && singleRight1440.sideDock === 'none'
      && singleRight1440.ranksSlot === 'under-board' && singleRight1440.duringGameSlot === 'under-board');

  const railExp1440 = postGameDockPlacement(1392, 263, 1129, 320, 18, 662, false);
  check('centered Expert at 1440 puts ranks won in a left rail and drops Game data + charts below',
    railExp1440.mode === 'rail' && railExp1440.dock === 'below' && railExp1440.sideDock === 'rail'
      && railExp1440.ranksSlot === 'side' && railExp1440.duringGameSlot === 'primary');

  const belowExp1280 = postGameDockPlacement(1232, 183, 1049, 320, 18, 589, false);
  check('centered Expert at 1280 drops ranks won under replay and Game data + charts below',
    belowExp1280.mode === 'below' && belowExp1280.dock === 'below' && belowExp1280.sideDock === 'none'
      && belowExp1280.ranksSlot === 'under-board' && belowExp1280.duringGameSlot === 'primary');
}

check('game frame stays centered when surrounding result width changes',
  /#game-frame\s*\{[^}]*width:\s*max-content;[^}]*margin-inline:\s*auto;/s.test(css));
check('board layout places the board across the full stage before docking details',
  !css.includes('beside-board') && !source.includes('placeBoardSides')
    && /const placed = applyBoardPosition\(snapshot\);\s*syncGameSidebar\(snapshot,/.test(source));
check('adaptive dock supports right, left, and below-board placement without popover hiding',
  /#top-stage\[data-details-dock="right"\]\s+#game-sidebar/.test(css)
    && /#top-stage\[data-details-dock="left"\]\s+#game-sidebar/.test(css)
    && /#top-stage\[data-details-dock="below"\]\s+#game-sidebar/.test(css)
    && !html.includes('game-sidebar-button'));
// syncResultClearance itself, run on stand-in elements: the space it reserves
// for docked details (or the margin it adds below the board) is what keeps
// the details clear of the sections after them and of a Guardian Angel callout.
{
  const clearanceStart = source.indexOf('function syncResultClearance(');
  const clearanceEnd = source.indexOf('//-------BOARD POSITION EDITOR', clearanceStart);
  if (clearanceStart < 0 || clearanceEnd <= clearanceStart) {
    throw new Error('syncResultClearance source span not found');
  }
  const makeStyle = () => ({
    height: '',
    minHeight: '',
    marginTop: '',
    removeProperty(name) { if (name === 'margin-top') this.marginTop = ''; },
  });
  const runClearance = ({ dock, sideDock = 'none', lift = 0, sidebarHeight = 0, sideHeight = 0,
    sideHidden = true, sideBottom = 0, underHidden = true, measured = null,
    noBoard = false, gaChildCount = 0, gaBottom = 0, stageTop = 100, gameAreaBottom = 400,
    initialMinHeight = '', initialGripHeight = '', initialMarginTop = '', initialUnderMarginTop = '' }) => {
    const topStage = {
      dataset: { detailsDock: dock, sideDock },
      style: Object.assign(makeStyle(), { minHeight: initialMinHeight }),
      getBoundingClientRect: () => ({ top: stageTop }),
    };
    const gameSidebar = {
      offsetHeight: sidebarHeight,
      style: Object.assign(makeStyle(), { marginTop: initialMarginTop }),
    };
    const detailsResize = {
      style: Object.assign(makeStyle(), { height: initialGripHeight }),
    };
    const sideResults = {
      hidden: sideHidden,
      offsetHeight: sideHeight,
      getBoundingClientRect: () => ({ bottom: sideBottom }),
    };
    const sideResize = {
      style: Object.assign(makeStyle(), { height: '' }),
    };
    const underBoard = {
      hidden: underHidden,
      style: Object.assign(makeStyle(), { marginTop: initialUnderMarginTop }),
    };
    const gameArea = {
      classList: { contains: (cls) => noBoard && cls === 'trial-no-board' },
      getBoundingClientRect: () => ({ bottom: gameAreaBottom }),
    };
    const guardianAngelLive = {
      childElementCount: gaChildCount,
      getBoundingClientRect: () => ({ bottom: gaBottom }),
    };
    const ctx = vm.createContext({
      topStage, gameSidebar, detailsResize, sideResults, sideResize, underBoard, gameArea, guardianAngelLive,
      appliedLeftDockLift: lift,
    });
    vm.runInContext(source.slice(clearanceStart, clearanceEnd) + '\nsyncResultClearance(measured);',
      Object.assign(ctx, { measured }));
    return {
      minHeight: topStage.style.minHeight,
      gripHeight: detailsResize.style.height,
      sideGripHeight: sideResize.style.height,
      marginTop: gameSidebar.style.marginTop,
      underMarginTop: underBoard.style.marginTop,
    };
  };

  const rightDock = runClearance({ dock: 'right', sidebarHeight: 620.2, initialMarginTop: '24px' });
  check('right-docked details: the top stage reserves the sidebar height rounded up, the grip matches it, the below-board margin goes',
    rightDock.minHeight === '621px' && rightDock.gripHeight === '621px' && rightDock.marginTop === '');

  const bothFlanks = runClearance({ dock: 'right', sideDock: 'left', sidebarHeight: 620, sideHeight: 810.4, sideHidden: false });
  check('two-flank clearance reserves the taller flank and matches both grips',
    bothFlanks.minHeight === '811px' && bothFlanks.gripHeight === '620px' && bothFlanks.sideGripHeight === '811px');

  const bothWithUnderGa = runClearance({
    dock: 'right', sideDock: 'left', sidebarHeight: 800, sideHeight: 750, sideHidden: false,
    underHidden: false, gaChildCount: 1, stageTop: 100, gameAreaBottom: 680, gaBottom: 742.3,
  });
  check('docked layout with visible under-board pushes under-board clear of a below-board Guardian Angel callout',
    bothWithUnderGa.underMarginTop === '75px');

  const leftDock = runClearance({ dock: 'left', sidebarHeight: 620, lift: 80 });
  check('left-docked details: the reserved height subtracts the left-dock lift, the grip keeps the full sidebar height',
    leftDock.minHeight === '540px' && leftDock.gripHeight === '620px');

  const withGa = runClearance({
    dock: 'right', measured: 500, gaChildCount: 1, stageTop: 100, gaBottom: 785.4,
  });
  check('docked clearance grows to cover a Guardian Angel callout extending past the sidebar',
    withGa.minHeight === '686px' && withGa.gripHeight === '500px');

  const belowNoGa = runClearance({
    dock: 'below', initialMinHeight: '620px', initialGripHeight: '620px', initialMarginTop: '40px',
  });
  check('below-board layout clears docked top-stage min-height and grip height',
    belowNoGa.minHeight === '' && belowNoGa.gripHeight === '' && belowNoGa.marginTop === '');

  const belowWithGa = runClearance({
    dock: 'below', gaChildCount: 1, gameAreaBottom: 400, gaBottom: 445.2,
  });
  check('below-board layout pushes details below an overhanging Guardian Angel callout',
    belowWithGa.minHeight === '' && belowWithGa.marginTop === '62px');

  const railOverhang = runClearance({
    dock: 'below', sideDock: 'rail', sideHidden: false, gameAreaBottom: 600, sideBottom: 685.4,
  });
  check('rail mode pushes below-board details clear of a tall left rail',
    railOverhang.minHeight === '' && railOverhang.marginTop === '102px');
}
check('position editor clears visible replay controls and scrolls off-screen board only on user click',
  source.includes('if (!replayControls.hidden)')
    && source.includes('if (open && options.scrollToBoard'));
check('offset constraints use the same edge inset as the resting frame',
  /#page-layout\s*\{[^}]*--board-edge-inset:\s*8px;/s.test(css)
    && source.includes("getPropertyValue('--board-edge-inset')")
    && !/stageRect\.(left|right) [+-] 8\b/.test(source));
check('position editor exposes independent horizontal and vertical values',
  html.includes('id="board-position-x-number"')
    && html.includes('id="board-position-y-number"'));
check('both position sliders show labeled notch scales',
  (html.match(/class="board-position-ticks"/g) || []).length === 2
    && html.includes('<span>-2000</span>')
    && html.includes('<span>2000</span>'));

console.log(failures === 0
  ? 'board-position: all checks passed'
  : failures + ' FAILURES');
process.exit(failures === 0 ? 0 : 1);
