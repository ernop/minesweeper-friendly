'use strict';
// Coach board marks: a later marking replaces earlier marks and cancels the
// timer that would have cleared them, so a persistent marking (duration 0:
// Early bail, blind spots) is not erased by an earlier timed warning's timer.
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
const classesStart = source.indexOf('const COACH_MARK_CLASSES = [');
const classes = source.slice(classesStart, source.indexOf('];', classesStart) + 2);

const timers = new Map();
let now = 0;
let nextTimer = 1;
const context = {
  setTimeout: (fn, ms) => { timers.set(nextTimer, { fn, at: now + ms }); return nextTimer++; },
  clearTimeout: (id) => { timers.delete(id); },
  clearPresses: () => {},
  gameState: 'playing',
  cellElements: Array.from({ length: 4 }, () => ({ marks: new Set(),
    classList: { add(c) { this.owner.marks.add(c); }, remove(...cs) { for (const c of cs) this.owner.marks.delete(c); } } })),
};
for (const el of context.cellElements) el.classList.owner = el;
vm.createContext(context);
vm.runInContext(`${classes}\nlet coachCueClearTimer = null;\nlet coachBoardMarks = [];\n`
  + functionSource('coachClearBoardMarks') + '\n' + functionSource('coachMarkCells'), context);
const advance = (ms) => {
  now += ms;
  for (const [id, timer] of [...timers]) {
    if (timer.at <= now) { timers.delete(id); timer.fn(); }
  }
};
const marked = () => context.cellElements.map((el) => [...el.marks]);

context.coachMarkCells([{ index: 0, className: 'coach-warn' }], 900);
assert.deepEqual(marked(), [['coach-warn'], [], [], []]);
context.coachMarkCells([{ index: 2, className: 'coach-bail-target' }], 0);
advance(900);
assert.deepEqual(marked(), [[], [], ['coach-bail-target'], []], 'a persistent marking outlives the earlier timer');
context.coachMarkCells([{ index: 1, className: 'coach-warn' }], 500);
advance(499);
assert.deepEqual(marked(), [[], ['coach-warn'], [], []]);
advance(1);
assert.deepEqual(marked(), [[], [], [], []], 'a timed marking clears after its own duration');
console.log('coach-marks-test: ok');
