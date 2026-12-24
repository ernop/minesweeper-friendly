'use strict';
// Known-answer checks for the late-input rule in game/input-trace.js: which
// of a finished game's presses and releases it judges, each limit alone, and
// the line a late game shows. The delays named after days are the ones
// recorded in the creator's games (docs/implementation/board-and-layout.md,
// "Late input").
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { source } = require('./game-source.js');

const start = source.indexOf('//-------LATE INPUT');
const end = source.indexOf('//-------STORED TRACE');
assert(start >= 0 && end > start, 'late input span markers not found');
const medianSource = source.match(/function medianOf\([\s\S]*?\n}\n/)[0];
global.document = { createElement: (tag) => ({ tag, children: [], append(...nodes) { this.children.push(...nodes); } }) };
vm.runInThisContext(medianSource + source.slice(start, end)
  + '\nglobalThis.late = { lateInputs, buildLateInputNotice, LATE_INPUT_LIMITS };', { filename: 'late-input-span.js' });
const { lateInputs, buildLateInputNotice, LATE_INPUT_LIMITS } = globalThis.late;

const events = (kind, delays, extra = {}) => delays.map((delay, i) => ({
  kind, t: 1000 * i + delay, sourceT: 1000 * i, isTrusted: true, ...extra }));
const repeat = (n, value) => Array(n).fill(value);
const names = (list) => lateInputs(list).map((late) => late.name);

// 2026-12-19, nothing wrong: every input within 2 ms.
assert.deepEqual(names([...events('ldown', repeat(40, 1)), ...events('lup', repeat(40, 2))]), []);
// 2026-12-08, the mouse driver holding every release 12 ms: presses on time.
assert.deepEqual(lateInputs([...events('ldown', repeat(40, 1)), ...events('lup', repeat(40, 13))]),
  [{ name: 'releases', count: 40, medianMs: 13, slowestTenthMs: 13 }]);
// A normal median with one input in ten far over: the second limit alone.
assert.deepEqual(lateInputs(events('ldown', [...repeat(36, 1), ...repeat(4, 32)])),
  [{ name: 'presses', count: 40, medianMs: 1, slowestTenthMs: 32 }]);
// Fewer than one in ten is not a late game.
assert.deepEqual(names(events('ldown', [...repeat(37, 1), ...repeat(3, 32)])), []);

// Each limit is the last value allowed.
const { medianMs, slowestTenthMs, leastInputs } = LATE_INPUT_LIMITS;
assert.deepEqual(names(events('lup', repeat(20, medianMs))), []);
assert.deepEqual(names(events('lup', repeat(20, medianMs + 1))), ['releases']);
assert.deepEqual(names(events('lup', [...repeat(18, 1), ...repeat(2, slowestTenthMs)])), []);
assert.deepEqual(names(events('lup', [...repeat(18, 1), ...repeat(2, slowestTenthMs + 1)])), ['releases']);
assert.deepEqual(names(events('lup', repeat(leastInputs - 1, 50))), []);
assert.deepEqual(names(events('lup', repeat(leastInputs, 50))), ['releases']);

// Every button counts once: a right press is its right-button-down, and the
// rdown action it also logs is not a second press. A refused release counts.
assert.deepEqual(names([...events('right-button-down', repeat(9, 50)), ...events('rdown', repeat(9, 50))]), []);
assert.deepEqual(names([...events('ldown', repeat(5, 50)), ...events('right-button-down', repeat(5, 50))]), ['presses']);
assert.deepEqual(names([...events('lup', repeat(4, 50)), ...events('left-release-refused', repeat(3, 50)),
  ...events('right-button-up', repeat(3, 50))]), ['releases']);

// A script's own events, and games from before event times were saved.
assert.deepEqual(names(events('lup', repeat(40, 50), { isTrusted: false })), []);
assert.deepEqual(names(repeat(40, 0).map((_, i) => ({ kind: 'lup', t: i }))), []);

assert.equal(buildLateInputNotice(events('lup', repeat(40, 2))), null);
const notice = buildLateInputNotice([...events('ldown', repeat(40, 1)), ...events('lup', [...repeat(36, 13), ...repeat(4, 32)])]);
assert.deepEqual(notice.children.map((line) => line.textContent),
  ['Late mouse input: this game\u2019s 40 button releases reached it a median 13 ms after they were made (limit 8), '
    + 'the slowest tenth after 32 ms or more (limit 16).']);
console.log('late input: limits, input kinds, and the shown line check out');
