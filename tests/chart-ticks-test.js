'use strict';
// Axis tick labels of the scatter and average-time charts (game/charts.js
// chartTickFormat): every tick reads as its own value, with no more
// decimals than that needs, and an axis of one value labels that value.
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { source } = require('./game-source.js');

function functionSource(name) {
  const start = source.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`game source has no function ${name}`);
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`function ${name} does not close`);
}
const context = vm.createContext({});
vm.runInContext(functionSource('niceTicks') + functionSource('chartTickFormat')
  + '\nthis.niceTicks = niceTicks; this.chartTickFormat = chartTickFormat;', context);
const { niceTicks, chartTickFormat } = context;
const labels = (ticks) => Array.from(ticks, chartTickFormat(ticks));

// One value: the axis is that value, written as it is.
assert.deepEqual(labels(niceTicks(1.25, 1.25, 7)), ['1.25']);
assert.deepEqual(labels(niceTicks(7, 7, 7)), ['7']);
// Ticks 0.002 apart: three decimals, each label its own.
const fine = niceTicks(0.1003, 0.1125, 7);
assert.deepEqual(labels(fine), ['0.102', '0.104', '0.106', '0.108', '0.110', '0.112']);
// Sums of the step carry float error (0.1 + 0.2); labels stay round.
assert.deepEqual(labels(niceTicks(0, 0.62, 7)), ['0.0', '0.1', '0.2', '0.3', '0.4', '0.5', '0.6']);
assert.deepEqual(labels(niceTicks(0, 24, 6)), ['0', '5', '10', '15', '20']);
assert.deepEqual(labels([0, 2.5, 5, 7.5]), ['0.0', '2.5', '5.0', '7.5']);
// Every label distinct across scales.
for (const [min, max] of [[0, 0.0001], [3.2, 3.2004], [-1, 1], [100, 100000], [0.5, 0.5007]]) {
  const shown = labels(niceTicks(min, max, 7));
  assert.equal(new Set(shown).size, shown.length, `ticks over [${min}, ${max}] share a label: ${shown}`);
}

console.log('chart-ticks: each tick labeled as its own value, a one-value axis as that value');
