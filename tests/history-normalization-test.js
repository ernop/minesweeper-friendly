'use strict';
// Load-time normalization must name exactly the stored entries it changes, so
// persisting it can never clear a record another open tab saved meanwhile,
// and a legacy copy never replaces a record under its modern key.

const assert = require('node:assert/strict');
const vm = require('node:vm');
const source = require('./game-source.js').source;
const start = source.indexOf('function normalizeHistory(raw)');
const end = source.indexOf('//-------PLAY HISTORY: TRANSFER CLEANING (pure)-------', start);
assert(start >= 0 && end > start, 'normalizeHistory is present');

const context = vm.createContext({
  normalizeHistoryKey: (key) => key.includes('@') ? key : key + '@standard',
  // Records without actionEvaluations are the legacy shape normalization upgrades.
  normalizeGameRecord: (record) => Array.isArray(record.actionEvaluations)
    ? { record: { ...record }, changed: false }
    : { record: { ...record, actionEvaluations: [] }, changed: true },
});
vm.runInContext(source.slice(start, end), context);
const normalize = (raw) => JSON.parse(JSON.stringify(vm.runInContext('normalizeHistory', context)(raw)));

const modern = (endedAt, outcome = 'win') => ({ endedAt, outcome, actionEvaluations: [] });

// Already-normalized records: nothing to rewrite, nothing to move.
const clean = normalize({ '9x9/10@standard': [modern(1), modern(2)] });
assert.deepEqual(clean.rewrites, []);
assert.deepEqual(clean.moves, []);

// One upgraded record is the only rewrite; untouched siblings stay untouched.
const upgraded = normalize({ '9x9/10@standard': [modern(1), { endedAt: 2, outcome: 'loss' }, modern(3)] });
assert.deepEqual(upgraded.rewrites, [['9x9/10@standard', 2]]);
assert.deepEqual(upgraded.moves, []);
assert.deepEqual(upgraded.history['9x9/10@standard'].map((r) => r.endedAt), [1, 2, 3]);
assert.deepEqual(upgraded.history['9x9/10@standard'][1], { endedAt: 2, outcome: 'loss', actionEvaluations: [] });

// A legacy key moves each entry to the normalized key, whichever key comes
// first; a record already under the normalized key is the newer copy and
// stays, in RAM as in storage (moveGameRecords).
for (const raw of [
  { '9x9/10': [modern(5, 'loss'), { endedAt: 7, outcome: 'win' }], '9x9/10@standard': [modern(5, 'win'), modern(6)] },
  { '9x9/10@standard': [modern(5, 'win'), modern(6)], '9x9/10': [modern(5, 'loss'), { endedAt: 7, outcome: 'win' }] },
]) {
  const moved = normalize(raw);
  assert.deepEqual(moved.moves, [['9x9/10', '9x9/10@standard', 5], ['9x9/10', '9x9/10@standard', 7]]);
  assert.deepEqual(moved.rewrites, []);
  assert.deepEqual(moved.history['9x9/10@standard'], [modern(5, 'win'), modern(6), modern(7)]);
  assert.deepEqual(Object.keys(moved.history), ['9x9/10@standard']);
}

console.log('history normalization: exact rewrites and legacy-key moves that keep the modern copy passed');
