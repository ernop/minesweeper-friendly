'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');
const replies = [];
// Started at the URL the game page creates it with, as its release guard reads.
const workerUrl = new URL(/'(analysis-worker\.js\?v=[^']+)'/.exec(fs.readFileSync(path.join(root, 'analysis-client.js'), 'utf8'))[1],
  'http://127.0.0.1:8099/');
const context = vm.createContext({ self: { location: workerUrl, postMessage: (value) => replies.push(structuredClone(value)) },
  URLSearchParams });
context.importScripts = (...files) => {
  for (const file of files) vm.runInContext(fs.readFileSync(path.join(root, file.split('?')[0]), 'utf8'), context, { filename: file });
};
vm.runInContext(fs.readFileSync(path.join(root, 'analysis-worker.js'), 'utf8'), context);
let id = 0;
const task = (kind, payload) => {
  context.self.onmessage({ data: { id: ++id, kind, payload: structuredClone(payload) } });
  const response = replies.pop();
  assert.equal(response.id, id);
  if (response.error) throw new Error(response.error);
  return response.result;
};
const fixtures = JSON.parse(fs.readFileSync(path.join(root, 'analysis/biometrics/synthetic-trace.json'), 'utf8'));
let snapshots = 0;
// The sample positions sampleTravelPx reads, by index: a live request
// measures travel only into the samples it sent, which reads those and the
// one before them, and a request that only moves the clock reads none.
const positionsRead = new Set();
let clockOnlyRequests = 0;
const measureTravel = context.sampleTravelPx;
context.sampleTravelPx = (x, ...rest) => measureTravel(new Proxy(x, {
  // Read on the array itself: typed-array getters refuse a proxy receiver.
  get(target, key) {
    if (typeof key === 'string' && /^\d+$/.test(key)) positionsRead.add(Number(key));
    return Reflect.get(target, key);
  },
}), ...rest);
for (const [traceId, fixture] of fixtures.entries()) {
  const merged = fixture.captureVersion >= 3
    ? { sample: fixture.mergedSample, x: fixture.mergedX, y: fixture.mergedY } : { sample: [], x: [], y: [] };
  const stored = { ...fixture, sampleT: Float64Array.from(fixture.sampleT),
    sampleX: Float64Array.from(fixture.sampleX), sampleY: Float64Array.from(fixture.sampleY), metricSampleTimes: [],
    merged, measurementPlan: { drill: true, needCadence: false }, finalBoard: { cells: [] } };
  const duration = stored.endedAt - stored.startedAt;
  let samples = 0, events = 0, mergedCount = 0;
  context.reference = structuredClone(stored);
  for (let at = 0; at <= duration; at += 250) {
    let endSample = samples, endEvent = events;
    while (endSample < stored.sampleT.length && stored.sampleT[endSample] <= at) endSample++;
    while (endEvent < stored.events.length && stored.events[endEvent].t <= at) endEvent++;
    let endMerged = mergedCount;
    while (endMerged < merged.sample.length && merged.sample[endMerged] < endSample) endMerged++;
    positionsRead.clear();
    const [actual] = task('live-trace', { traceId, sampleTimes: [at], fromSample: samples,
      t: stored.sampleT.slice(samples, endSample), x: stored.sampleX.slice(samples, endSample),
      y: stored.sampleY.slice(samples, endSample),
      merged: { sample: merged.sample.slice(mergedCount, endMerged), x: merged.x.slice(mergedCount, endMerged),
        y: merged.y.slice(mergedCount, endMerged) },
      events: stored.events.slice(events, endEvent) });
    const sent = [...positionsRead].filter((index) => index >= samples).length;
    assert.ok([...positionsRead].every((index) => index >= samples - 1) && sent === endSample - samples,
      `${traceId} at ${at} ms: travel measured only into the ${endSample - samples} samples sent, `
      + `read sample positions ${[...positionsRead].sort((a, b) => a - b).join(', ')}`);
    if (endSample === samples) {
      clockOnlyRequests++;
      assert.equal(positionsRead.size, 0, `${traceId} at ${at} ms: a request that only moves the clock reads no sample position`);
    }
    context.at = at;
    const expected = structuredClone(vm.runInContext(`(() => {
      const count = reference.sampleT.filter(t => t <= at).length;
      const x = reference.sampleX.slice(0, count), y = reference.sampleY.slice(0, count);
      return computeAllTraceMetrics(reference.sampleT.slice(0, count), x, y,
        sampleTravelPx(x, y, reference.merged), reference.merged, reference.events.filter(e => e.t <= at), at);
    })()`, context));
    assert.deepEqual(actual, expected);
    stored.metricSampleTimes.push(at);
    samples = endSample; events = endEvent; mergedCount = endMerged; snapshots++;
  }
  context.reference = structuredClone(stored);
  const restored = task('restore-trace', stored);
  assert.deepEqual(restored.metrics, structuredClone(vm.runInContext(`computeAllTraceMetrics(reference.sampleT,
    reference.sampleX, reference.sampleY, sampleTravelPx(reference.sampleX, reference.sampleY, reference.merged),
    reference.merged, reference.events, reference.endedAt - reference.startedAt)`, context)));
  // The series comes after, from the game the restore holds, when motion
  // stats asks for it.
  const series = task('motion-series', { gameId: stored.endedAt, sampleTimes: stored.metricSampleTimes });
  const expectedSeries = structuredClone(vm.runInContext(`(() => {
    const result = createMetricSeries();
    for (const at of reference.metricSampleTimes) {
      const count = reference.sampleT.filter(t => t <= at).length;
      const x = reference.sampleX.slice(0,count), y = reference.sampleY.slice(0,count);
      appendMetricSeries(result, computeAllTraceMetrics(reference.sampleT.slice(0,count), x, y,
        sampleTravelPx(x, y, reference.merged), reference.merged, reference.events.filter(e => e.t <= at), at));
    }
    return result;
  })()`, context));
  assert.deepEqual(series, expectedSeries);
}
// A later observation at the last sample's instant replaces it, adding a
// merged observation but no sample or event: the next value at the same
// time must cover the replacement, not reuse the value before it.
{
  const traceId = 'replaced-sample';
  const layout = { t: 0, kind: 'layout', left: -3.75, top: -3.75, width: 277.5, height: 277.5,
    boardWidth: 9, boardHeight: 9 };
  const t = [], x = [], y = [];
  for (let ms = 0; ms <= 100; ms += 10) { t.push(ms); x.push(ms); y.push(135); }
  const events = [layout, { t: 100, kind: 'ldown', x: 100, y: 135, index: 39, buttons: 1, cursorObservationsBefore: 11 },
    { t: 100, kind: 'lup', x: 100, y: 135, index: 39, buttons: 0, cursorObservationsBefore: 11 }];
  const none = { sample: [], x: [], y: [] };
  task('live-trace', { traceId, sampleTimes: [100], fromSample: 0, t, x, y, merged: none, events });
  const last = t.length - 1;
  const [actual] = task('live-trace', { traceId, sampleTimes: [100], fromSample: last,
    t: [100], x: [100], y: [150], merged: { sample: [last], x: [100], y: [135] }, events: [] });
  context.replaced = { t, x: [...x.slice(0, last), 100], y: [...y.slice(0, last), 150],
    merged: { sample: [last], x: [100], y: [135] }, events };
  const expected = structuredClone(vm.runInContext(`computeAllTraceMetrics(replaced.t, replaced.x, replaced.y,
    sampleTravelPx(replaced.x, replaced.y, replaced.merged), replaced.merged, replaced.events, 100)`, context));
  assert.notDeepEqual(expected.hev, task('live-trace', { traceId: 'unreplaced', sampleTimes: [100], fromSample: 0,
    t, x, y, merged: none, events })[0].hev);
  assert.deepEqual(actual, expected);
}
// A click, then movement at the click's own instant: the movement replaces
// the sample the click followed and arrives in a later message. The live
// wander places the click by its observation count, as the whole trace
// does: clicks at x = 0, 100, 200 along a straight line measure 1.00.
{
  const traceId = 'click-then-same-instant-move';
  const layout = { t: 0, kind: 'layout', left: -3.75, top: -3.75, width: 277.5, height: 277.5,
    boardWidth: 9, boardHeight: 9 };
  const click = (t, x, before) => ({ t, kind: 'lup', x, y: 0, index: 0, buttons: 0, cursorObservationsBefore: before });
  const none = { sample: [], x: [], y: [] };
  const [first] = task('live-trace', { traceId, sampleTimes: [30], fromSample: 0,
    t: [10, 20, 30], x: [0, 50, 100], y: [0, 0, 0], merged: none,
    events: [layout, click(10, 0, 1), click(30, 100, 3)] });
  assert.equal(first.waste.wanderRatio, 1);
  // The sample at t 40 was first at x = 180, so the snapshot at t 30 holds a
  // merged observation of a sample after it, which its clicks never reach.
  const merged = { sample: [2, 3], x: [100, 180], y: [0, 0] };
  const [atThirty, actual] = task('live-trace', { traceId, sampleTimes: [30, 40], fromSample: 2,
    t: [30, 40], x: [150, 200], y: [0, 0], merged, events: [click(40, 200, 6)] });
  context.ordered = { t: [10, 20, 30, 40], x: [0, 50, 150, 200], y: [0, 0, 0, 0], merged,
    events: [layout, click(10, 0, 1), click(30, 100, 3), click(40, 200, 6)] };
  const expectedAt = (at) => structuredClone(vm.runInContext(`(() => {
    const count = ordered.t.filter(t => t <= ${at}).length;
    const x = ordered.x.slice(0, count), y = ordered.y.slice(0, count);
    return computeAllTraceMetrics(ordered.t.slice(0, count), x, y, sampleTravelPx(x, y, ordered.merged),
      ordered.merged, ordered.events.filter(e => e.t <= ${at}), ${at});
  })()`, context));
  assert.equal(atThirty.waste.wanderRatio, 1);
  assert.deepEqual(atThirty, expectedAt(30));
  assert.equal(actual.waste.wanderRatio, 1);
  assert.deepEqual(actual, expectedAt(40));
}
// A click before the first cursor sample counts no observation before it.
{
  const traceId = 'click-before-any-sample';
  const click = (t, x, before) => ({ t, kind: 'lup', x, y: 0, index: 0, buttons: 0, cursorObservationsBefore: before });
  const none = { sample: [], x: [], y: [] };
  const [alone] = task('live-trace', { traceId, sampleTimes: [5], fromSample: 0, t: [], x: [], y: [],
    merged: none, events: [click(5, 0, 0)] });
  assert.equal(alone.waste.wanderRatio, undefined);
  const [detour] = task('live-trace', { traceId, sampleTimes: [20], fromSample: 0, t: [10], x: [50], y: [120],
    merged: none, events: [click(20, 100, 1)] });
  assert.equal(detour.waste.wanderRatio, 2.6);
}
// Ranks won reads the mode's records with their losses, so streaks report.
{
  const now = Date.UTC(2026, 9, 1, 12);
  const win = (endedAt) => ({ outcome: 'win', endedAt, timeMs: 9000 });
  const records = [];
  for (let i = 0; i < 9; i++) records.push(win(now - 864e5 + 2 * i), { outcome: 'loss', endedAt: now - 864e5 + 2 * i + 1 });
  records.push(win(now - 2), win(now - 1), win(now));
  const rows = task('recent-placements', { records, referenceMs: now, sourceStartMs: now - 60e3,
    recordEndedAt: now, boardEndedAt: now, otherBoards: false, collapseDuplicates: true });
  const streak = rows.find((row) => row.label === 'streak');
  assert.deepEqual([streak.ranks, streak.total, streak.currentRank], [[1], 10, 1]);
}
// Board categories come from the shown win alone unless other session
// boards are on.
{
  const now = Date.UTC(2026, 9, 1, 12);
  const records = [];
  for (let i = 0; i < 9; i++) {
    records.push({ outcome: 'win', endedAt: now - 864e5 * (i + 2), timeMs: 20000 + i, bv3: 30 },
      { outcome: 'win', endedAt: now - 864e5 * (i + 2) + 1, timeMs: 20000 + i, bv3: 40 });
  }
  records.sort((a, b) => a.endedAt - b.endedAt);
  records.push({ outcome: 'win', endedAt: now - 1, timeMs: 9000, bv3: 30 },
    { outcome: 'win', endedAt: now, timeMs: 9500, bv3: 40 });
  const labels = (otherBoards) => task('recent-placements', { records, referenceMs: now,
    sourceStartMs: now - 60e3, recordEndedAt: now, boardEndedAt: now, otherBoards, collapseDuplicates: true })
    .map((row) => row.label).filter((label) => label.startsWith('3BV '));
  assert.deepEqual(labels(false), ['3BV 40']);
  assert.deepEqual(labels(true), ['3BV 30', '3BV 40']);
}
// Ranks task builds fixed-length win-rate tables, marks stretches ended by the
// just-finished win or loss, hides empty lengths, and respects display toggles.
{
  const now = Date.UTC(2026, 9, 1, 12);
  const records = [];
  // Pre-loss-recording wins (before 2026-08-20 04:34 UTC) must stay in
  // solve-time tables and stay out of streak, win-rate, and winrate-chart stats.
  const preCut = Date.UTC(2026, 7, 20, 4, 34, 0);
  for (let i = 0; i < 25; i++) {
    records.push({ outcome: 'win', endedAt: preCut - (25 - i) * 60e3, timeMs: 11000 + i * 10, bv3: 15 });
  }
  // First 10 post-boundary games are all wins (100% #1), blocking [9..18] so
  // [10..19] (90% #2) legitimately ends on the just-finished loss.
  for (let i = 0; i < 10; i++) records.push({ outcome: 'win', endedAt: now - (30 - i) * 60e3, timeMs: 9000, bv3: 15 });
  for (let i = 0; i < 9; i++) records.push({ outcome: 'win', endedAt: now - (10 - i) * 60e3, timeMs: 8000, bv3: 20 });
  const finalLoss = { outcome: 'loss', endedAt: now, timeMs: 4000, bv3: 15 };
  records.push(finalLoss);
  const latestWin = records[records.length - 2];
  const shown = {
    timeTables: true, lastOneMinute: false, boardShapeTables: false, exact3BV: true,
    streak: true, nearStreak: false, nearNearStreak: false, averageCharts: true,
    winRate10: true, winRate20: true, winRate50: true, winRate100: true, winRate250: true, winRate500: true,
  };
  const prefs = { shownThings: shown, collapseDuplicateCharts: true, perfChartMode: 'average', boardChartMode: 'winrate' };
  const afterLoss = task('ranks', { record: latestWin, records,
    options: { historyView: true, boardRecord: finalLoss }, preferences: prefs, referenceMs: now,
    config: { width: 9, height: 9, mines: 10 } });
  assert.equal(afterLoss.timeTables.find((t) => t.id === 'lifetime').count, 44,
    'solve-time lifetime table keeps all 25 pre-boundary wins plus 19 post-boundary wins');
  assert.equal(afterLoss.streakTables[0].rows[0].len, 19,
    'streak table excludes the 25 pre-boundary wins (true max is 19, not 44)');
  assert.deepEqual(afterLoss.winRateTables.map((t) => t.label), ['10-game win rate', '20-game win rate']);
  assert.equal(afterLoss.winRateTables[0].index, 1, 'just-finished loss highlights the #2 10-game stretch it ended');
  assert.equal(afterLoss.winRateTables[0].rows[0].wins, 10);
  assert.equal(afterLoss.winRateTables[0].rows[1].wins, 9);
  assert.equal(afterLoss.winRateTables[1].index, 0, 'just-finished loss highlights the #1 20-game stretch it ended');
  assert.equal(afterLoss.winRateTables[1].rows[0].wins, 19);
  const bv3Winrate = afterLoss.boardCharts[0];
  assert.equal(bv3Winrate.points.find((p) => p.x === 15).y, 100 * 10 / 11,
    'winrate-mode board chart excludes pre-boundary wins from 3BV=15 bucket');
  const scoresView = task('ranks', { record: latestWin, records,
    options: { historyView: true }, preferences: prefs, referenceMs: now,
    config: { width: 9, height: 9, mines: 10 } });
  assert.equal(scoresView.winRateTables[0].index, -1, 'High scores marks no win-rate stretch');
  const oldGame = task('ranks', { record: latestWin, records,
    options: { reviewList: { table: 'lifetime', referenceMs: now, noMark: false } }, preferences: prefs, referenceMs: now,
    config: { width: 9, height: 9, mines: 10 } });
  assert.equal(oldGame.winRateTables[0].index, -1, 'Old game review marks no win-rate stretch');
  const hidden10 = task('ranks', { record: latestWin, records,
    options: { historyView: true }, preferences: { ...prefs, shownThings: { ...shown, winRate10: false } },
    referenceMs: now, config: { width: 9, height: 9, mines: 10 } });
  assert.deepEqual(hidden10.winRateTables.map((t) => t.label), ['20-game win rate']);

  // win-rate-stretches task computes live trailing standing and session sparkline points,
  // excluding the 25 pre-boundary wins.
  const overview = task('win-rate-stretches', {
    records: records.map((r) => ({ outcome: r.outcome, endedAt: r.endedAt })),
    referenceMs: now, sourceStartMs: now - 5 * 60e3, markCurrent: true,
  });
  assert.deepEqual(overview.rows.map((r) => [r.length, r.currentWins, r.deltaWins, r.rank, r.isThis]), [
    [10, 9, -1, 2, true],
    [20, 19, null, 1, true],
  ]);
  assert.equal(overview.sessionGames, 5);
}
assert.deepEqual(task('trends', { pairs: [[0, 1], [1, 3], [2, 5]], todayPairs: [] }),
  [{ a: 1, b: 2, cls: 'trend-all', xMin: 0, xMax: 2 }]);
assert.throws(() => task('invalid-analysis-kind', {}), /Unknown analysis task/);
assert.ok(clockOnlyRequests > 0, 'some streamed requests only moved the clock');
console.log(`analysis-worker: DOM-free initialization, ${snapshots} streamed snapshots (${clockOnlyRequests} only moving the clock, measuring no travel) (one trace with merged observations), a replaced sample, a click before a same-instant move (also at an earlier time), a click before any sample, restoration and the later motion series against full prefixes, ranks won with streaks and the shown win's board categories, exact trends, and task errors passed`);
