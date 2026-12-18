'use strict';
// Known-answer tests for the queue (hover-then-later-click) and pace
// recovery metrics in game/trace-metrics.js: constructed traces whose dwells,
// waits, baselines, and post-mistake gaps are known analytically.
//
// Usage: node tests/metrics-queue-recovery-test.js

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

// ---- Queue metrics ----
// Board 9x9 at (0,0), 90x90px, so cells are 10px. Samples walk the cursor:
// cell 0 from t=0 to t=400 (a 400ms clickless dwell, recorded), cell 2
// from 400 to 600 (200ms, under the 300ms rule), cell 40 from 600 to 1500
// (900ms but a click lands during it, so no dwell), then cell 7.
// Presses: cell 0 at t=700 (dwell ended 400, needs <= 200: too recent, not
// queued), cell 40 at t=1100 (no completed dwell yet), cell 0 at t=2000
// (queued; wait 2000-400=1600), cell 2 at t=2200 (its stay was too short).
{
  // Border box of 10px cells: a 1.25px bevel on each side, grid at 0. It
  // was logged before any cursor observation, though at the first one's time.
  const layout = {
    t: 0, kind: 'layout', left: -1.25, top: -1.25, width: 92.5, height: 92.5,
    boardWidth: 9, boardHeight: 9, cursorObservationsBefore: 0,
  };
  const events = [
    layout,
    { t: 700, kind: 'lup', x: 5, y: 5, index: 0 },
    { t: 1100, kind: 'lup', x: 45, y: 45, index: 40 },
    { t: 2000, kind: 'lup', x: 5, y: 5, index: 0 },
    { t: 2200, kind: 'rdown', x: 25, y: 5, index: 2 },
  ];
  const sampleT = [0, 400, 600, 1500, 5000];
  const sampleX = [5, 25, 45, 75, 75];
  const sampleY = [5, 5, 45, 5, 5];
  const q = queue(sampleT, sampleX, sampleY, NO_MERGED_OBSERVATIONS, events);
  assertEq('queue: one queued click', q.queuedClickCount, 1);
  assertClose('queue: share over 4 cell presses', q.queuedClickShare, 0.25, 1e-9);
  assertClose('queue: wait is leave-to-click', q.queueWaitMedianMs, 1600, 1e-9);
  assertClose('queue: max equals the only wait', q.queueWaitMaxMs, 1600, 1e-9);
}

// No dwells at all: zero queued clicks and no wait values.
{
  const q = queue([], [], [], NO_MERGED_OBSERVATIONS, [
    { t: 100, kind: 'lup', x: 5, y: 5, index: 0 },
  ]);
  assertEq('queue: no samples means no dwells', q.queuedClickCount, 0);
  assertUndefined('queue: no waits means no median', q.queueWaitMedianMs);
}

// ---- Recovery metrics ----
// Actions at t = 0, 1000, 2000, 3000, 6000, 7000, 8000. Gaps sorted:
// [1000 x5, 3000], baseline (median of 6) = 1000. Mistake decisions at
// t=3000 (next gap 3000, ratio 3.0; one gap over 1.5x then back: recovery
// 1) and t=6000 (next gap 1000, ratio 1.0, recovery 0). A death-tagged
// decision and a mistake on the final action must both be excluded.
{
  const action = (t) => ({ t: t, kind: 'lup', x: 0, y: 0, index: 1 });
  const mistake = (t, result) => ({
    t: t, kind: 'decision', x: 0, y: 0,
    evaluation: { mistakes: ['no-op-click'], result: result },
  });
  const events = [
    action(0), action(1000), action(2000), action(3000),
    mistake(3000, 'continued'),
    action(6000),
    mistake(6000, 'continued'),
    action(7000), action(8000),
    mistake(8000, 'continued'), // final action: no next gap, skipped
    mistake(8000, 'death'),     // deaths have no post-pace, excluded
  ];
  const r = computeRecoveryMetrics(events);
  assertEq('recovery: two measurable mistakes', r.measuredMistakes, 2);
  assertClose('recovery: median next-gap ratio', r.postMistakeGapRatio, 2.0, 1e-9);
  assertClose('recovery: median elevated actions', r.recoveryActionsMedian, 0.5, 1e-9);
}

// A mistake's input is the action logged before its decision, even when
// another action follows in the same millisecond: the release at 2000 is
// the mistake, the right press logged after its decision at 2000 is the
// next action. Gaps [1000, 1000, 0, 3000, 1000], baseline 1000: next gap
// 0 (ratio 0), back to pace at once (recovery 0). By time alone the right
// press would be taken as the input (next gap 3000, recovery 1).
{
  const events = [
    { t: 0, kind: 'lup', x: 0, y: 0, index: 1 },
    { t: 1000, kind: 'lup', x: 0, y: 0, index: 2 },
    { t: 2000, kind: 'lup', x: 0, y: 0, index: 3 },
    { t: 2000, kind: 'decision', x: 0, y: 0, evaluation: { mistakes: ['no-op-click'], result: 'continued' } },
    { t: 2000, kind: 'rdown', x: 0, y: 0, index: 4 },
    { t: 5000, kind: 'lup', x: 0, y: 0, index: 5 },
    { t: 6000, kind: 'lup', x: 0, y: 0, index: 6 },
  ];
  const r = computeRecoveryMetrics(events);
  assertEq('recovery, same millisecond: one measurable mistake', r.measuredMistakes, 1);
  assertEq('recovery, same millisecond: next gap from its own input', r.postMistakeGapRatio, 0);
  assertEq('recovery, same millisecond: back to pace at once', r.recoveryActionsMedian, 0);
}

// A clean game (no mistake decisions) reports zero mistakes and no ratios.
{
  const r = computeRecoveryMetrics([
    { t: 0, kind: 'lup', x: 0, y: 0, index: 1 },
    { t: 500, kind: 'lup', x: 0, y: 0, index: 2 },
    { t: 900, kind: 'rdown', x: 0, y: 0, index: 3 },
  ]);
  assertEq('recovery: clean game has zero measured mistakes', r.measuredMistakes, 0);
  assertUndefined('recovery: no mistakes means no ratio', r.postMistakeGapRatio);
}

// Under three actions nothing is measurable at all.
{
  const r = computeRecoveryMetrics([
    { t: 0, kind: 'lup', x: 0, y: 0, index: 1 },
    { t: 500, kind: 'lup', x: 0, y: 0, index: 2 },
  ]);
  assertUndefined('recovery: two actions measure nothing', r.measuredMistakes);
}

// Truncated slow run cut off by game end: still counts in measuredMistakes and
// postMistakeGapRatio, excluded from recoveryActionsMedian.
{
  const action = (t) => ({ t: t, kind: 'lup', x: 0, y: 0, index: 1 });
  const mistake = (t) => ({
    t: t, kind: 'decision', x: 0, y: 0,
    evaluation: { mistakes: ['no-op-click'], result: 'continued' },
  });
  // Gaps: [1000, 1000, 1000, 3000, 2500] -> baseline = 1000.
  // Mistake at t=3000 is followed by 3000 and 2500 (both > 1500) until game end.
  const rOnlyTruncated = computeRecoveryMetrics([
    action(0), action(1000), action(2000), action(3000),
    mistake(3000),
    action(6000), action(8500),
  ]);
  assertEq('recovery: truncated mistake still measured', rOnlyTruncated.measuredMistakes, 1);
  assertClose('recovery: truncated mistake keeps post-mistake gap ratio', rOnlyTruncated.postMistakeGapRatio, 3.0, 1e-9);
  assertUndefined('recovery: only truncated run leaves recoveryActionsMedian undefined', rOnlyTruncated.recoveryActionsMedian);

  // Mixed game: mistake 1 recovers in 2 elevated actions (gaps 2000, 2000,
  // then 1500 which is exactly 1.5x baseline -> recovered); mistake 2 stays
  // above 1.5x until game end (gap 4000) -> excluded from recovery median.
  // Gaps: [1000, 1000, 1000, 1000, 2000, 2000, 1500, 1000, 4000] -> sorted 9 gaps, baseline = 1000 (index 4 is 1000).
  const rMixed = computeRecoveryMetrics([
    action(0), action(1000), action(2000), action(3000), action(4000),
    mistake(4000),
    action(6000), action(8000), action(9500), action(10500),
    mistake(10500),
    action(14500),
  ]);
  assertEq('recovery: mixed game measures both mistakes', rMixed.measuredMistakes, 2);
  assertClose('recovery: mixed game next-gap ratio median uses both (2.0 and 4.0)', rMixed.postMistakeGapRatio, 3.0, 1e-9);
  assertClose('recovery: mixed game recoveryActionsMedian uses only recovered run (2, exact 1.5x boundary)', rMixed.recoveryActionsMedian, 2, 1e-9);

  // Mistake followed immediately by final action within 1.5x baseline IS recovered (0 elevated actions).
  const rImmediateEnd = computeRecoveryMetrics([
    action(0), action(1000), action(2000),
    mistake(2000),
    action(3500),
  ]);
  assertEq('recovery: immediate recovery on final action measured', rImmediateEnd.measuredMistakes, 1);
  assertClose('recovery: immediate recovery on final action has 0 elevated actions', rImmediateEnd.recoveryActionsMedian, 0, 1e-9);
}

console.log('metrics queue/recovery tests passed (' + checks + ' checks)');
