'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
vm.runInThisContext(fs.readFileSync(path.join(__dirname, '../board-grid.js'), 'utf8'));
const source = fs.readFileSync(path.join(__dirname, '../game/trace-metrics.js'), 'utf8');
const model = vm.runInThisContext('(() => {' + source
  + ';return { computeAllTraceMetrics, createTraceMetricComputer, sampleTravelPx, storedMergedObservations }; })()');
const fixtures = JSON.parse(fs.readFileSync(path.join(__dirname, '../analysis/biometrics/synthetic-trace.json'), 'utf8'));
let comparisons = 0;
for (const fixture of fixtures) {
  const compute = model.createTraceMetricComputer();
  const t = Float64Array.from(fixture.sampleT), x = Float64Array.from(fixture.sampleX), y = Float64Array.from(fixture.sampleY);
  const merged = model.storedMergedObservations(fixture);
  const travel = model.sampleTravelPx(x, y, merged);
  const events = [];
  let sampleCount = 0, eventCount = 0;
  for (let at = 0; at <= fixture.endedAt - fixture.startedAt; at += 50) {
    while (sampleCount < t.length && t[sampleCount] <= at) sampleCount++;
    while (eventCount < fixture.events.length && fixture.events[eventCount].t <= at) events.push(fixture.events[eventCount++]);
    const args = [t.subarray(0, sampleCount), x.subarray(0, sampleCount), y.subarray(0, sampleCount),
      travel.subarray(0, sampleCount), merged, events, at];
    assert.deepEqual(compute(...args), model.computeAllTraceMetrics(...args));
    comparisons++;
  }
}
// Instrument only the expensive segment function; elapsed/input snapshots
// between clicks must share it, while the next completed click invalidates.
const context = vm.createContext({ calls: 0 });
vm.runInContext(source + `
const hev = computeHevelius;
computeHevelius = (...args) => { calls++; return hev(...args); };
const compute = createTraceMetricComputer();
const events = [];
compute([], [], [], [], NO_MERGED_OBSERVATIONS, events, 0);
for (let i = 1; i < 100; i++) compute([], [], [], [], NO_MERGED_OBSERVATIONS, events, i);
`, context);
assert.equal(context.calls, 1);
vm.runInContext("events.push({kind:'rdown',t:100,x:1,y:2,index:null}); compute([],[],[],[],NO_MERGED_OBSERVATIONS,events,100);", context);
assert.equal(context.calls, 2);
// The last sample at or before the latest click can be replaced by a later
// observation at its instant, and another sample can arrive at the click's
// own instant: no count of clicks changes, but the movement measured does.
{
  const compute = model.createTraceMetricComputer();
  const layout = { t: 0, kind: 'layout', left: -3.75, top: -3.75, width: 277.5, height: 277.5,
    boardWidth: 9, boardHeight: 9 };
  const t = [], x = [], y = [];
  for (let ms = 0; ms <= 90; ms += 10) { t.push(ms); x.push(ms); y.push(135); }
  const events = [layout, { t: 100, kind: 'ldown', x: 100, y: 135, index: 39 },
    { t: 100, kind: 'lup', x: 100, y: 135, index: 39 }];
  const check = (label) => {
    const empty = model.storedMergedObservations({});
    const args = [Float64Array.from(t), Float64Array.from(x), Float64Array.from(y),
      model.sampleTravelPx(Float64Array.from(x), Float64Array.from(y), empty),
      empty, events, 100];
    assert.deepEqual(compute(...args), model.computeAllTraceMetrics(...args), label);
  };
  check('before any change');
  y[y.length - 1] = 160;
  check('the last sample before the click replaced');
  t.push(100); x.push(100); y.push(150);
  check('a sample at the click instant');
  comparisons += 3;
}
console.log(`trace metric cache: ${comparisons} snapshots match full computation; completed-click invalidation and replaced or same-instant samples passed`);
