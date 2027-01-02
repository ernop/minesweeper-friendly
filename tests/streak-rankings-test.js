'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const repo = path.join(__dirname, '..');
const source = require('./game-source.js').source;
const start = source.indexOf('//-------STREAK RANKINGS: COMPUTATION-------');
const end = source.indexOf('//-------STREAK RANKINGS: COMPUTATION END-------');
const { LOSS_RECORDING_STARTED_AT, streakRuns, streakTableHelp, rankedStreaks } = vm.runInThisContext('(() => {'
  + fs.readFileSync(path.join(repo, 'game-data.js'), 'utf8') + '\n'
  + source.slice(start, end) + '; return { LOSS_RECORDING_STARTED_AT, streakRuns, streakTableHelp, rankedStreaks }; })()');
const BASE_MS = LOSS_RECORDING_STARTED_AT;

// Independent exhaustive definition: all nonempty run intervals with at
// most slack intervening losses, then remove strictly contained intervals.
function exhaustive(records, slack) {
  const runs = [[]];
  for (const record of records) {
    if (record.endedAt < LOSS_RECORDING_STARTED_AT) continue;
    if (record.outcome === 'win') runs.at(-1).push(record.endedAt);
    else runs.push([]);
  }
  const candidates = [];
  for (let a = 0; a < runs.length; a++) {
    for (let b = a; b < runs.length && b - a <= slack; b++) {
      if (runs[a].length && runs[b].length) candidates.push({ a, b });
    }
  }
  return candidates.filter((c) => !candidates.some((o) =>
    o !== c && o.a <= c.a && o.b >= c.b)).map(({ a, b }) => ({
    len: runs.slice(a, b + 1).flat().length,
    end: runs[b].at(-1), current: b === runs.length - 1,
  })).sort((a, b) => b.len - a.len || a.end - b.end);
}
// The first to reach a length holds its rank: the current single win ranks
// after the earlier one.
const tie = [
  { endedAt: BASE_MS + 1, outcome: 'win' },
  { endedAt: BASE_MS + 2, outcome: 'loss' },
  { endedAt: BASE_MS + 3, outcome: 'win' },
];
assert.deepEqual(rankedStreaks(streakRuns(tie), 0),
  [{ len: 1, end: BASE_MS + 1, current: false }, { len: 1, end: BASE_MS + 3, current: true }]);

// Wins saved before unified loss recording (2026-08-20 04:34:00 UTC) are
// excluded from streak, near-streak, and near-near-streak runs, while a modern
// player's opening win streak with zero losses still counts in full.
{
  const preWins = Array.from({ length: 85 }, (_, i) => ({
    endedAt: LOSS_RECORDING_STARTED_AT - (85 - i) * 1000, outcome: 'win',
  }));
  assert.deepEqual(rankedStreaks(streakRuns(preWins), 0), []);
  const mixed = [
    ...preWins,
    { endedAt: LOSS_RECORDING_STARTED_AT - 1, outcome: 'win' },
    { endedAt: LOSS_RECORDING_STARTED_AT, outcome: 'loss' },
    { endedAt: LOSS_RECORDING_STARTED_AT + 1000, outcome: 'win' },
    { endedAt: LOSS_RECORDING_STARTED_AT + 2000, outcome: 'win' },
  ];
  assert.deepEqual(rankedStreaks(streakRuns(mixed), 0),
    [{ len: 2, end: LOSS_RECORDING_STARTED_AT + 2000, current: true }]);
  assert.deepEqual(rankedStreaks(streakRuns(mixed), 1),
    [{ len: 2, end: LOSS_RECORDING_STARTED_AT + 2000, current: true }]);
  assert.deepEqual(rankedStreaks(streakRuns(mixed), 2),
    [{ len: 2, end: LOSS_RECORDING_STARTED_AT + 2000, current: true }]);
  // Boundary-exact win at LOSS_RECORDING_STARTED_AT counts, and a modern
  // 15-game opening win streak with zero losses counts in full.
  const modernOpening = Array.from({ length: 15 }, (_, i) => ({
    endedAt: LOSS_RECORDING_STARTED_AT + i * 1000, outcome: 'win',
  }));
  assert.deepEqual(rankedStreaks(streakRuns(modernOpening), 0),
    [{ len: 15, end: LOSS_RECORDING_STARTED_AT + 14000, current: true }]);
  assert.match(streakTableHelp(0, false).join(' '), /2026-08-20 04:34 UTC/);
  assert.match(streakTableHelp(1, true).join(' '), /1 intervening loss.*no-mark/);
}

let cases = 0;
for (let length = 0; length <= 13; length++) {
  for (let bits = 0; bits < 2 ** length; bits++) {
    const records = Array.from({ length }, (_, i) => ({
      endedAt: BASE_MS + i, outcome: bits & (1 << i) ? 'win' : 'loss',
    }));
    for (const slack of [0, 1, 2]) {
      assert.deepEqual(rankedStreaks(streakRuns(records), slack), exhaustive(records, slack));
      cases++;
    }
  }
}
const alternating = Array.from({ length: 100000 }, (_, i) => ({
  endedAt: BASE_MS + i, outcome: i % 2 ? 'loss' : 'win',
}));
assert.equal(rankedStreaks(streakRuns(alternating), 0).length, 50000);
assert.equal(rankedStreaks(streakRuns(alternating), 2).length, 49998);
console.log(`streak rankings: ${cases} exhaustive sequences, loss-recording boundary, and 100,000-game history passed`);
