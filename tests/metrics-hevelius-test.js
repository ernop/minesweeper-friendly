'use strict';
// Known-answer tests for the in-page clinical (Hevelius-style) movement
// features and the waste (survey Tier 1/2) metrics in game/trace-metrics.js.
// There is no runnable Hevelius reference implementation (the pipeline was
// never published — reference/hevelius/FEATURES.md "System availability"),
// so verification is against constructed movements whose feature values are
// known analytically.
//
// Usage: node tests/metrics-hevelius-test.js

const fs = require('fs');
const vm = require('vm');
const path = require('path');

const repo = path.join(__dirname, '..');
const source = require('./game-source.js').source;
const startIdx = source.indexOf('//-------TRACE METRICS: COMPUTATION');
const endIdx = source.indexOf('//-------MOTION STATS: SAMPLES AND ROWS');
if (startIdx === -1 || endIdx === -1) throw new Error('section markers not found');
// The displays of catalog measurements read game-data.js, which every page
// and worker loads before them.
vm.runInThisContext(fs.readFileSync(path.join(__dirname, '../game-data.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(__dirname, '../board-grid.js'), 'utf8'));
vm.runInThisContext(source.slice(startIdx, endIdx));

let checks = 0;
// The dwell walk feints and queued clicks share, run as computeAllTraceMetrics does.
const waste = (t, x, y, merged, events) => computeWasteMetrics(t, x, y, merged, events,
  clicklessDwellWalk(t, x, y, merged, events));
const queue = (t, x, y, merged, events) => computeQueueMetrics(clicklessDwellWalk(t, x, y, merged, events), events);
function assertClose(name, actual, want, tol) {
  checks++;
  // Written so NaN and undefined fail: a NaN difference compares false either way.
  if (!(Math.abs(actual - want) <= tol)) {
    throw new Error(`${name}: got ${actual}, want ${want} (tol ${tol})`);
  }
}
function assertEq(name, actual, want) {
  checks++;
  if (actual !== want) throw new Error(`${name}: got ${actual}, want ${want}`);
}
function assertUndefined(name, actual) {
  checks++;
  if (actual !== undefined) throw new Error(`${name}: got ${actual}, want undefined`);
}

// A 9x9 board rect at (0, 0), 30 px cells: cell (col, row) center is at
// (col*30+15, row*30+15).
// The border box of 30px cells: the grid plus a 3.75px bevel (an eighth of a
// cell) on each side, placed so the cell grid starts at 0.
const LAYOUT = { t: 0, kind: 'layout', left: -3.75, top: -3.75, width: 277.5, height: 277.5,
  boardWidth: 9, boardHeight: 9 };

// ---- Test 1: one straight constant-speed movement, clean click ----
// Cursor moves along y=135 (row 4) from x=0 to x=200 at exactly 1 px/ms,
// one sample per 10 ms, pressing and releasing without slipping at
// (200, 135) — inside cell (6, 4), index 4*9+6 = 42, center (195, 135) —
// at the instant of the last sample, so the speed profile is genuinely
// constant. (A still tail before the click would put a step edge into the
// speed series and the 7 Hz FIR's side lobes overshoot ~1.5% there;
// that is the published filter's real behavior, not an error.)
{
  const t = [];
  const x = [];
  const y = [];
  for (let ms = 0; ms <= 200; ms += 10) { t.push(ms); x.push(ms); y.push(135); }
  const events = [
    LAYOUT,
    { t: 200, kind: 'ldown', x: 200, y: 135, index: 42 },
    { t: 200, kind: 'lup', x: 200, y: 135, index: 42 },
  ];
  const h = computeHevelius(t, x, y, events);

  assertEq('t1 movementCount', h.movementCount, 1);
  assertEq('t1 movementTime', h.movementTimeMs, 200);
  // Execution: first (0) to last (200) mousemove; the button interval is
  // zero-length, so nothing is excluded.
  assertEq('t1 execution', h.executionTimeMs, 200);
  assertEq('t1 execNoPauses', h.executionTimeNoPausesMs, 200);
  // Constant speed: the FIR has unity DC gain, so smoothed speed is 1.
  assertClose('t1 peakSpeed', h.peakSpeedPxPerMs, 1, 1e-9);
  // ... and its derivative chain is exactly zero.
  assertClose('t1 peakAccel', h.peakAccelPxPerMs2, 0, 1e-12);
  assertClose('t1 normJerk', h.normalizedJerkNoPauses, 0, 1e-12);
  // One speed pulse above both thresholds.
  assertEq('t1 submovements', h.submovementCount, 1);
  // A perfectly straight path: no deviation, no crossings.
  assertClose('t1 axisDev', h.maxAxisDeviationPx, 0, 1e-9);
  assertClose('t1 movementError', h.movementErrorPx, 0, 1e-9);
  assertEq('t1 axisCrossings', h.axisCrossings, 0);
  // No 100 ms gaps between the 10 ms samples.
  assertEq('t1 pauses', h.pauseCount, 0);
  assertEq('t1 longestPause', h.longestPauseMs, 0);
  // Press and release at the same point.
  assertEq('t1 clickSlip', h.clickSlipPx, 0);
  // The movement ends at (200, 135); cell 42's center is (195, 135). The
  // whole trajectory is one submovement, so its end is the last position.
  assertClose('t1 subEndDist', h.mainSubEndDistPx, 5, 1e-6);
  // Verification: the movement's last sample is the press instant itself,
  // inside cell 42 (x 180..210).
  assertEq('t1 verification', h.verificationTimeMs, 0);
}

// ---- Test 1b: the next press logged at a release's own instant ----
// The cursor moves along row 4 into cell 42 (x 180..210) and stops at
// (190, 135) at 140 ms; the press comes at 150 ms, the release at 200 ms,
// and the next press is logged right after the release at 200 ms. The
// movement's press is its own (150 ms): verification is 150 - 140 = 10 ms,
// not measured from the next press at the release's instant.
{
  const t = [];
  const x = [];
  const y = [];
  for (let ms = 0; ms <= 140; ms += 10) { t.push(ms); x.push(50 + ms); y.push(135); }
  const events = [
    LAYOUT,
    { t: 150, kind: 'ldown', x: 190, y: 135, index: 42 },
    { t: 200, kind: 'lup', x: 190, y: 135, index: 42 },
    { t: 200, kind: 'ldown', x: 190, y: 135, index: 42 },
  ];
  const h = computeHevelius(t, x, y, events);
  assertEq('t1b movementCount', h.movementCount, 1);
  assertEq('t1b verification', h.verificationTimeMs, 10);
}

// ---- Test 2: two pulses separated by a 300 ms stop ----
// Pulse 1: x 0->300 over 0..300 ms; stop at (300, 135) until 600 ms
// (samples at both ends of the gap); pulse 2: x 300->600 over 600..900 ms;
// click at (600, 135) at t=900.
{
  const t = [];
  const x = [];
  const y = [];
  for (let ms = 0; ms <= 300; ms += 10) { t.push(ms); x.push(ms); y.push(135); }
  t.push(600); x.push(300); y.push(135);
  for (let ms = 610; ms <= 900; ms += 10) { t.push(ms); x.push(ms - 300); y.push(135); }
  const events = [
    LAYOUT,
    { t: 900, kind: 'rdown', x: 600, y: 135, index: null },
  ];
  const h = computeHevelius(t, x, y, events);
  assertEq('t2 movementCount', h.movementCount, 1);
  // The 300 ms sample gap is one pause (>= 100 ms).
  assertEq('t2 pauses', h.pauseCount, 1);
  assertEq('t2 longestPause', h.longestPauseMs, 300);
  assertEq('t2 execution', h.executionTimeMs, 900);
  assertEq('t2 execNoPauses', h.executionTimeNoPausesMs, 600);
  // Two distinct speed pulses, each crossing 100 px/s and reaching
  // 500 px/s, separated by a full stop.
  assertEq('t2 submovements', h.submovementCount, 2);
  // No target cell (index null): target-dependent features are absent.
  assertUndefined('t2 subEndDist', h.mainSubEndDistPx);
  assertUndefined('t2 verification', h.verificationTimeMs);

  // The waste system on the same trace: the 300 ms stop also crosses the
  // whole-game 250 ms pause bar.
  const w = waste(t, x, y, NO_MERGED_OBSERVATIONS, events);
  assertEq('t2 waste pauses', w.pauseCount, 1);
  assertEq('t2 waste paused', w.pausedMs, 300);
  assertEq('t2 waste longest', w.longestPauseMs, 300);
  // One click: no click-to-click travel exists, so wander is unmeasurable.
  assertUndefined('t2 wander', w.wanderRatio);
  // Monotone straight path: no turnarounds.
  assertEq('t2 turnarounds', w.dirChanges, 0);
}

// ---- Test 3: out-and-back (a feint plus a turnaround) ----
// The cursor runs from (5, 135) to (95, 135) — into cell (3, 4) — dwells
// there from t=100 to t=500 (samples at both ends), returns to (5, 135)
// by t=600, dwells at (5,135) in cell (0,4) from 600 to 1000, then clicks
// there at t=1000. The first dwell ends clickless (a feint); the second
// ends in a click (not a feint). The reversal is one turnaround.
{
  const t = [];
  const x = [];
  const y = [];
  for (let ms = 0; ms <= 100; ms += 10) { t.push(ms); x.push(5 + ms * 0.9); y.push(135); }
  t.push(500); x.push(95); y.push(135);
  for (let ms = 510; ms <= 600; ms += 10) { t.push(ms); x.push(95 - (ms - 500) * 0.9); y.push(135); }
  t.push(1000); x.push(5); y.push(135);
  const events = [
    LAYOUT,
    { t: 1000, kind: 'lup', x: 5, y: 135, index: 36 },
  ];
  const w = waste(t, x, y, NO_MERGED_OBSERVATIONS, events);
  assertEq('t3 feints', w.feintCount, 1);
  assertEq('t3 turnarounds', w.dirChanges, 1);
  // Out 90 px and back 90 px = 180 px of travel; a single click means
  // wander stays unmeasurable — the travel is still all counted.
  assertClose('t3 path (via bio)', computeTraceMetrics(t, x, y, sampleTravelPx(x, y, NO_MERGED_OBSERVATIONS), events, 1000).totalPathPx,
    180, 1e-9);
}

// ---- Test 4: click slip and empty traces ----
{
  // Slip: press at (100, 100), release at (103, 104) -> slip 5.
  const t = [0, 10, 20, 30, 40];
  const x = [60, 70, 80, 90, 100];
  const y = [100, 100, 100, 100, 100];
  const events = [
    LAYOUT,
    { t: 50, kind: 'ldown', x: 100, y: 100, index: 30 },
    { t: 80, kind: 'lup', x: 103, y: 104, index: 30 },
  ];
  const h = computeHevelius(t, x, y, events);
  assertClose('t4 clickSlip', h.clickSlipPx, 5, 1e-9);

  // Empty and clickless traces measure nothing but do not crash.
  assertEq('t4 empty hev', computeHevelius([], [], [], []).movementCount, 0);
  assertEq('t4 empty waste feints', waste([], [], [], NO_MERGED_OBSERVATIONS, []).feintCount, 0);
  const clickless = computeHevelius([0, 10, 20], [0, 5, 10], [0, 0, 0], [LAYOUT]);
  assertEq('t4 clickless hev', clickless.movementCount, 0);
}

// ---- Test 5: the side of the task axis at every angle ----
{
  // A vertical movement weaving 4 px either side of its axis: signed
  // deviations alternate, so four swings cross it three times, the sideways
  // motion turns four times, and the offset is 0.
  const dev = signedLineDeviation([100, 104, 96, 104, 96, 100], [0, 20, 40, 60, 80, 100]);
  assertEq('t5 vertical sides', dev.map((d) => Math.sign(d)).join(','), '0,-1,1,-1,1,0');
  assertClose('t5 vertical magnitude', Math.abs(dev[1]), 4, 1e-12);
  const t = [0, 10, 20, 30, 40, 50];
  const h = computeHevelius(t, [100, 104, 96, 104, 96, 100], [0, 20, 40, 60, 80, 100], [
    LAYOUT,
    { t: 50, kind: 'ldown', x: 100, y: 100, index: 30 },
    { t: 50, kind: 'lup', x: 100, y: 100, index: 30 },
  ]);
  assertEq('t5 vertical crossings', h.axisCrossings, 3);
  assertClose('t5 vertical offset', h.movementOffsetPx, 0, 1e-12);
  assertEq('t5 vertical direction changes', h.directionChanges, 4);
  // The convention elsewhere: below a level or downward line is positive,
  // above an upward line is positive, whichever way the movement runs.
  const side = (x, y) => Math.sign(signedLineDeviation(x, y)[1]);
  assertEq('t5 rightward, below', side([0, 50, 100], [0, 5, 0]), 1);
  assertEq('t5 leftward, below', side([100, 50, 0], [0, 5, 0]), 1);
  assertEq('t5 down-right, below', side([0, 10, 100], [0, 60, 100]), 1);
  assertEq('t5 down-left, below', side([100, 90, 0], [0, 60, 100]), 1);
  assertEq('t5 up-right, above', side([0, 60, 100], [100, 10, 0]), 1);
  assertEq('t5 up-left, above', side([100, 40, 0], [100, 10, 0]), 1);
  assertEq('t5 vertical down, left', side([100, 96, 100], [0, 50, 100]), 1);
  assertEq('t5 vertical up, left', side([100, 96, 100], [100, 50, 0]), 1);
}

// ---- Test 6: a left release no page saw ends the held-button interval ----
{
  // A press at t 0 whose release no page saw, found at t 100; the cursor
  // then moves to a right press. The movement is not a drag: its execution
  // time is the one measured with no press at all. Without the marker the
  // press would hold through the movement.
  const t = [100, 150, 200, 250, 300];
  const x = [15, 37.5, 60, 82.5, 105];
  const y = [105, 105, 105, 105, 105];
  const click = { t: 300, kind: 'rdown', x: 105, y: 105, index: 30 };
  const press = { t: 0, kind: 'ldown', x: 15, y: 105, index: 27, buttons: 1 };
  const unseen = { t: 100, kind: 'left-release-unseen', buttons: 0 };
  const clean = computeHevelius(t, x, y, [LAYOUT, click]);
  const ended = computeHevelius(t, x, y, [LAYOUT, press, unseen, click]);
  const held = computeHevelius(t, x, y, [LAYOUT, press, click]);
  assertEq('t6 one movement', ended.movementCount, 1);
  assertClose('t6 unseen release: execution time as with no press', ended.executionTimeMs, clean.executionTimeMs, 1e-9);
  assertEq('t6 a press held through the movement shortens it', held.executionTimeMs < clean.executionTimeMs, true);
  // A release Scan shield refused (capture version 8) ends the press as a
  // release does: the movement to the right press after it is not a drag.
  const refused = { t: 100, kind: 'left-release-refused', x: 15, y: 105, index: 27, buttons: 0 };
  const refusedEnded = computeHevelius(t, x, y, [LAYOUT, press, refused, click]);
  assertClose('t6 refused release: execution time as with no press', refusedEnded.executionTimeMs, clean.executionTimeMs, 1e-9);
}

// ---- Test 6b: a press ended by a release marker is no later release's ----
{
  // The cursor reaches square 30 at t 250 and stays; a press there at 260
  // ends at 270 in a release no page saw or one Scan shield refused; then
  // a release at 300 with no press of its own (it began off the cells).
  // That release completes no click: no hold or count, no slip, and no
  // verification time from the ended press.
  const t = [100, 150, 200, 250, 300];
  const x = [15, 45, 75, 105, 105];
  const y = [105, 105, 105, 105, 105];
  const press = { t: 260, kind: 'ldown', x: 105, y: 105, index: 30, buttons: 1 };
  const orphan = { t: 300, kind: 'lup', x: 110, y: 105, index: 30 };
  const alone = computeHevelius(t, x, y, [LAYOUT, orphan]);
  assertEq('t6b an orphan release alone has no verification time', alone.verificationTimeMs, undefined);
  for (const kind of ['left-release-unseen', 'left-release-refused']) {
    const marker = { t: 270, kind, x: 105, y: 105, index: 30, buttons: 0 };
    const events = [LAYOUT, press, marker, orphan];
    const hev = computeHevelius(t, x, y, events);
    assertEq(`t6b ${kind}: no slip`, hev.clickSlipPx, undefined);
    assertEq(`t6b ${kind}: no verification time`, hev.verificationTimeMs, undefined);
    const bio = computeTraceMetrics(t, x, y, sampleTravelPx(x, y, NO_MERGED_OBSERVATIONS), events, 1000);
    assertEq(`t6b ${kind}: no left click`, bio.leftClickCount, 0);
    assertEq(`t6b ${kind}: no hold`, bio.clickDurationMeanMs, undefined);
  }
}

// ---- Test 7: wander ratio excludes pre-click warmup and post-click tail ----
{
  // Large pre-first-click warmup (0 -> 500 -> 100) and post-last-click tail
  // (200 -> 900) around a perfectly straight movement from (100,0) to (200,0).
  const t = [0, 10, 20, 40, 50, 70];
  const x = [0, 500, 100, 150, 200, 900];
  const y = [0, 0, 0, 0, 0, 0];
  const events = [
    LAYOUT,
    { t: 30, kind: 'lup', x: 100, y: 0, index: 0 },
    { t: 60, kind: 'rdown', x: 200, y: 0, index: 1 },
  ];
  const w = waste(t, x, y, NO_MERGED_OBSERVATIONS, events);
  assertClose('t7 straight inter-click with warmup/tail is 1.00', w.wanderRatio, 1.0, 1e-12);

  // Detour between clicks: (0,0) -> (50,120) -> (100,0) = 130 + 130 = 260 px
  // over straight 100 px -> 2.60x, even when pre-click sample was at (-500,0).
  const wDetour = waste([5, 50], [-500, 50], [0, 120], NO_MERGED_OBSERVATIONS, [
    LAYOUT,
    { t: 20, kind: 'lup', x: 0, y: 0, index: 0 },
    { t: 80, kind: 'lup', x: 100, y: 0, index: 1 },
  ]);
  assertClose('t7 inter-click detour anchored at click positions', wDetour.wanderRatio, 2.6, 1e-12);

  // Zero samples between two clicks still has wander 1.00 (never < 1 or 0).
  const wNoSamples = waste([], [], [], NO_MERGED_OBSERVATIONS, [
    LAYOUT,
    { t: 10, kind: 'lup', x: 0, y: 0, index: 0 },
    { t: 50, kind: 'lup', x: 100, y: 0, index: 1 },
  ]);
  assertClose('t7 no intermediate samples gives 1.00', wNoSamples.wanderRatio, 1.0, 1e-12);

  // Merged observations inside (C0.t, C1.t] count; merged observations on a
  // pre-click warmup sample stay out.
  // Sample 0 (t=10, warmup) had merged (999, 999); ignored.
  // Sample 1 (t=50, between C0=20 and C1=80) had merged (50, 120) and final
  // (100, 0) -> (0,0)->(50,120)->(100,0) = 260 px over 100 px = 2.60x.
  const merged = { sample: [0, 1], x: [999, 50], y: [999, 120] };
  const wMerged = waste([10, 50], [0, 100], [0, 0], merged, [
    LAYOUT,
    { t: 20, kind: 'lup', x: 0, y: 0, index: 0 },
    { t: 80, kind: 'lup', x: 100, y: 0, index: 1 },
  ]);
  assertClose('t7 merged observations included in span, warmup excluded', wMerged.wanderRatio, 2.6, 1e-12);

  // Loop out-and-back between two same-pixel clicks counts against later displacement.
  const wLoop = waste([30], [50], [0], NO_MERGED_OBSERVATIONS, [
    LAYOUT,
    { t: 20, kind: 'lup', x: 0, y: 0, index: 0 },
    { t: 40, kind: 'lup', x: 0, y: 0, index: 0 },
    { t: 60, kind: 'lup', x: 100, y: 0, index: 1 },
  ]);
  assertClose('t7 loop between same-pixel clicks raises wander', wLoop.wanderRatio, 2.0, 1e-12);
}

// ---- Test 8: wander orders clicks against movement at their own instant ----
{
  const assert = require('node:assert/strict');
  // Clicks at x = 0, 100, 200 along a straight line. After the middle click,
  // a movement received at the click's own instant (t 30) to x = 150 replaced
  // the sample at x = 100, which became a merged observation. The receipt
  // order is s0 (0), s1 (50), merged (100), s2 (150), s3 (200); the counts
  // put the middle click after the merged observation, so both spans are
  // straight.
  const t = [10, 20, 30, 40];
  const x = [0, 50, 150, 200];
  const y = [0, 0, 0, 0];
  const replaced = { sample: [2], x: [100], y: [0] };
  const click = (time, at, before) => ({ t: time, kind: 'lup', x: at, y: 0, index: 0, cursorObservationsBefore: before });
  const counted = [LAYOUT, click(10, 0, 1), click(30, 100, 3), click(40, 200, 5)];
  assertClose('t8 click before a same-instant move: straight path is 1.00',
    waste(t, x, y, replaced, counted).wanderRatio, 1.0, 1e-12);

  // Without the counts (a trace captured before version 6), the observation
  // at x = 150 shares the middle click's instant, so its side of the click is
  // unknown and the trace has no wander.
  const uncounted = counted.map(({ cursorObservationsBefore, ...ev }) => ev);
  assertEq('t8 unordered same-instant move away from the click: no wander',
    waste(t, x, y, replaced, uncounted).wanderRatio, undefined);

  // Observations at a click's instant that all sit at its position order
  // either way to the same path: (0,0) -> (50,120) -> (100,0) is 260 px, then
  // 100 px to the last click; 360 px over 200 px with or without counts.
  const dT = [10, 20, 30, 40];
  const dX = [0, 50, 100, 150];
  const dY = [0, 120, 0, 0];
  const detour = [LAYOUT, click(10, 0, 1), click(30, 100, 3), click(50, 200, 4)];
  assertClose('t8 counted detour', waste(dT, dX, dY, NO_MERGED_OBSERVATIONS, detour).wanderRatio, 1.8, 1e-12);
  assertClose('t8 same-instant observations at the click position stay measurable',
    waste(dT, dX, dY, NO_MERGED_OBSERVATIONS, detour.map(({ cursorObservationsBefore, ...ev }) => ev)).wanderRatio,
    1.8, 1e-12);

  // Two clicks at one sample's instant (audit 629): the observation at x = 100
  // may come before both middle clicks or between them (300 px over 300 px)
  // or after both (500 px), so an uncounted trace has no wander; counts
  // settle it.
  const pair = [LAYOUT, click(10, 0, 0), click(20, 100, 1), click(20, 200, 1), click(30, 300, 1)];
  assertEq('t8 two same-instant clicks without counts: no wander',
    waste([20], [100], [0], NO_MERGED_OBSERVATIONS,
      pair.map(({ cursorObservationsBefore, ...ev }) => ev)).wanderRatio, undefined);
  assertClose('t8 two same-instant clicks with counts',
    waste([20], [100], [0], NO_MERGED_OBSERVATIONS, pair).wanderRatio, 1.0, 1e-12);
  const late = [LAYOUT, click(10, 0, 0), click(20, 100, 0), click(20, 200, 0), click(30, 300, 1)];
  assertClose('t8 the observation after both same-instant clicks',
    waste([20], [100], [0], NO_MERGED_OBSERVATIONS, late).wanderRatio, 5 / 3, 1e-12);

  // An observation off the click's position whose order does not change the
  // length (audit 629): (0) -> 150 -> (100) -> (0) and (0) -> (100) -> 150 ->
  // (0) are both 300 px over 200 px.
  assertClose('t8 every allowed order gives one length: measured',
    waste([20], [150], [0], NO_MERGED_OBSERVATIONS,
      [LAYOUT, { t: 10, kind: 'lup', x: 0, y: 0, index: 0 }, { t: 20, kind: 'lup', x: 100, y: 0, index: 1 },
        { t: 30, kind: 'rdown', x: 0, y: 0, index: 0 }]).wanderRatio, 1.5, 0);

  // Equal lengths summed in different orders (audit 631): (0,0) -> (4,4) ->
  // (1,1) -> (0,0) and (0,0) -> (1,1) -> (4,4) -> (0,0) are both 8 * sqrt(2),
  // but their float totals differ in the last bit; wander is 8 sqrt 2 over
  // 2 sqrt 2.
  assertClose('t8 equal lengths whose float sums differ: measured',
    waste([20], [4], [4], NO_MERGED_OBSERVATIONS,
      [LAYOUT, { t: 10, kind: 'lup', x: 0, y: 0, index: 0 }, { t: 20, kind: 'lup', x: 1, y: 1, index: 1 },
        { t: 30, kind: 'lup', x: 0, y: 0, index: 0 }]).wanderRatio, 4, 1e-12);

  // A count that disagrees with the trace stops the measurement loudly.
  const wander = (events) => () => waste(t, x, y, replaced, events);
  checks++;
  assert.throws(wander([LAYOUT, click(10, 0, 1), click(30, 100, 1)]), /disagrees with receipt times/);
  checks++;
  assert.throws(wander([LAYOUT, click(10, 0, 1), click(40, 200, 6)]), /more cursor observations than the trace holds/);
  checks++;
  assert.throws(wander([LAYOUT, click(10, 0, 1), click(30, 100, 3), click(30, 100, 2)]), /counts decrease/);
  checks++;
  assert.throws(wander([LAYOUT, click(10, 0, 1), uncounted[2]]), /some clicks carry/);
}

// ---- Test 9: wander of uncounted traces against every order they allow ----
// Small random traces with ties (several clicks at one instant, adjacent
// tied instants, merged observations, collinear points): every global order
// of observations and clicks that receipt times allow is listed, and wander
// must be the common length when all orders agree and absent otherwise.
{
  let seed = 631;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
  const pick = (n) => Math.floor(random() * n);
  const coordinate = () => pick(7);
  let agreeing = 0;
  let disagreeing = 0;
  for (let trial = 0; trial < 3000; trial++) {
    const line = random() < 0.5;
    const point = () => [coordinate(), line ? 0 : coordinate()];
    const sampleT = [10, 20, 30, 40].filter(() => random() < 0.6);
    const sampleX = [], sampleY = [];
    const merged = { sample: [], x: [], y: [] };
    const observations = [];
    sampleT.forEach((t, i) => {
      for (let r = pick(3); r > 0; r--) {
        const [x, y] = point();
        merged.sample.push(i); merged.x.push(x); merged.y.push(y);
        observations.push({ t, x, y, click: false });
      }
      const [x, y] = point();
      sampleX.push(x); sampleY.push(y);
      observations.push({ t, x, y, click: false });
    });
    const clickTimes = Array.from({ length: 2 + pick(3) }, () => 5 * (1 + pick(9))).sort((p, q) => p - q);
    const clickList = clickTimes.map((t) => { const [x, y] = point(); return { t, x, y, click: true }; });
    const events = [LAYOUT, ...clickList.map((c) => ({ t: c.t, kind: 'lup', x: c.x, y: c.y, index: 0 }))];
    const lengths = [];
    const walk = (i, j, order) => {
      if (i === observations.length && j === clickList.length) {
        const first = order.findIndex((e) => e.click);
        const last = order.length - 1 - [...order].reverse().findIndex((e) => e.click);
        let length = 0;
        for (let e = first + 1; e <= last; e++) length += Math.hypot(order[e].x - order[e - 1].x, order[e].y - order[e - 1].y);
        lengths.push(length);
        return;
      }
      if (i < observations.length && (j === clickList.length || observations[i].t <= clickList[j].t)) {
        walk(i + 1, j, [...order, observations[i]]);
      }
      if (j < clickList.length && (i === observations.length || clickList[j].t <= observations[i].t)) {
        walk(i, j + 1, [...order, clickList[j]]);
      }
    };
    walk(0, 0, []);
    let travel = 0;
    for (let c = 1; c < clickList.length; c++) {
      travel += Math.hypot(clickList[c].x - clickList[c - 1].x, clickList[c].y - clickList[c - 1].y);
    }
    const lo = Math.min(...lengths), hi = Math.max(...lengths);
    const wander = waste(sampleT, sampleX, sampleY, merged, events).wanderRatio;
    const label = 't9 trial ' + trial;
    if (travel === 0) {
      assertUndefined(label + ' no click travel', wander);
    } else if (hi - lo <= 1e-9 * hi) {
      assertClose(label + ' orders agree', wander, lo / travel, 1e-9);
      agreeing++;
    } else if (hi - lo > 1e-6 * hi) {
      assertUndefined(label + ' orders disagree', wander);
      disagreeing++;
    } else {
      throw new Error(label + ': orders differ by ' + (hi - lo) + ', too close to tell from rounding in this test');
    }
  }
  assertEq('t9 both outcomes occur', agreeing > 100 && disagreeing > 100, true);
}

console.log(`PASS: ${checks} checks (hevelius-style + waste known answers)`);
