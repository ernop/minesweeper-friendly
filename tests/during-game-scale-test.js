'use strict';
// The live perf charts' y scale (game/during-game-chart.js duringGameScale):
// on the log scale a measured zero sits on the floor, so a line whose every
// value is zero (a 600 s game with one no-op, sampled every 2.5 s with a
// 2 s rolling window) still has a scale to draw and hover against, the
// narrowest one; rows with nothing to draw still have none.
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
const constant = (name) => {
  const start = source.indexOf(`const ${name} = `);
  if (start < 0) throw new Error(`game source has no const ${name}`);
  return source.slice(start, source.indexOf(';\n', start) + 2);
};
const context = vm.createContext({});
vm.runInContext([constant('DURING_GAME_RELATIVE_DOUBLINGS'), constant('DURING_GAME_LINEAR_TOP'),
  ...['duringGameScale', 'duringGameRowValues', 'duringGameLineValues', 'duringGameComparable'].map(functionSource),
  'this.duringGameScale = duringGameScale;'].join('\n'), context);
const { duringGameScale } = context;
const relative = { scale: 'relative' };

// One no-op over 600 s: whole-game rate 1/600 per s, every 2 s window
// sampled every 2.5 s misses it.
const zeros = { summary: 1 / 600, line: Array.from({ length: 240 }, (_, k) => ({ atMs: 2500 * (k + 1), value: 0 })) };
const scale = duringGameScale(relative, [zeros], 'log');
assert.notEqual(scale, null, 'a line of measured zeros has a scale');
assert.deepEqual([...scale.ticks], [0.5, 1, 2], 'the narrowest span, one doubling each way');
assert.equal(scale.at(0), 0, 'a zero sits on the floor');
assert.equal(scale.at(1), 0.5);

// Zeros beside a positive value keep the span that value needs.
const mixed = { summary: 1, line: [{ atMs: 0, value: 0 }, { atMs: 1000, value: 8 }] };
const mixedScale = duringGameScale(relative, [mixed], 'log');
assert.deepEqual([...mixedScale.ticks], [0.125, 0.25, 0.5, 1, 2, 4, 8]);
assert.equal(mixedScale.at(0), 0);

// Nothing to draw, or nothing to compare with: no scale.
assert.equal(duringGameScale(relative, [{ summary: 1, line: [] }], 'log'), null);
assert.equal(duringGameScale(relative, [{ summary: 0, line: [{ atMs: 0, value: 0 }] }], 'log'), null);

console.log('during-game-scale: measured zeros keep a log scale, on its floor');
