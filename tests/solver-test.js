'use strict';

const Solver = require('../solver.js');
const GameRandom = require('../rng.js');

let failures = 0;
function check(name, condition) {
  if (condition) console.log('  ok  ' + name);
  else {
    failures++;
    console.log('FAIL  ' + name);
  }
}

check('certain mine: last two cells, one mine', (() => {
  // 2x1: mine on the right, left revealed as 1? 2x1 with mine at 1, click 0.
  const mines = [false, true];
  const adjacent = Solver.adjacentMap(2, 1, mines);
  const revealed = [true, false];
  const view = { width: 2, height: 1, mines: 1, adjacent: adjacent, revealed: revealed };
  return Solver.isCertainMine(view, 1) && !Solver.isProvenSafe(view, 1);
})());

check('angelic forceSafe moves a 50/50 mine onto its partner', (() => {
  const mines = [true, false];
  const adjacent = [0, 0];
  const revealed = [false, false];
  const view = { width: 2, height: 1, mines: 1, adjacent: adjacent, revealed: revealed };
  const next = Solver.forceSafe(view, mines, [0], () => 0);
  return next !== null && next[0] === false && next[1] === true;
})());

function boardView(width, height, mines, revealedCells) {
  const revealed = new Array(width * height).fill(false);
  for (const cell of revealedCells) revealed[cell] = true;
  return {
    width, height, mines: mines.filter(Boolean).length,
    adjacent: Solver.adjacentMap(width, height, mines), revealed,
  };
}

function minesAt(size, cells) {
  const mines = new Array(size).fill(false);
  for (const cell of cells) mines[cell] = true;
  return mines;
}

const mined = (mines) => mines.flatMap((mine, cell) => (mine ? [cell] : []));
const seeded = (seed) => GameRandom.fromSeed(seed);

check('angelic forceSafe moves two mines when no single move clears the square (audit 894)', (() => {
  // {1,3,5} show 1 with mines {0,4}: clearing 0 leaves only {2,6}.
  const mines = minesAt(7, [0, 4]);
  const view = boardView(7, 1, mines, [1, 3, 5]);
  const next = Solver.forceSafe(view, mines, [0], seeded('0123456789abcdef0123456789abcdef'));
  return next !== null && mined(next).join() === '2,6';
})());

check('angelic forceSafe keeps every earlier chord square clear', (() => {
  // Cell 0 shows 1 with its mine at 1; a wrong flag on 3 hides the one
  // layout clearing both chord squares 1 and 2.
  const mines = minesAt(4, [1]);
  const view = boardView(2, 2, mines, [0]);
  for (let s = 0; s < 32; s++) {
    const next = Solver.forceSafe(view, mines, [1, 2], seeded((s + 1).toString(16).padStart(8, '0').repeat(4)));
    if (next === null || mined(next).join() !== '3') return false;
  }
  return true;
})());

check('angelic forceSafe: null for a proven mine, and for squares that cannot all be clear', (() => {
  const twoCell = minesAt(2, [1]);
  const twoView = boardView(2, 1, twoCell, [0]);
  // [c][1][d] with one mine: each alone can be cleared, both together cannot.
  const row = minesAt(3, [0]);
  const rowView = boardView(3, 1, row, [1]);
  const random = seeded('fedcba9876543210fedcba9876543210');
  return Solver.forceSafe(twoView, twoCell, [1], random) === null
    && Solver.forceSafe(rowView, row, [0, 2], random) === null
    && mined(Solver.forceSafe(rowView, row, [0], random)).join() === '2';
})());

check('angelic forceSafe leaves an already clear layout alone without drawing', (() => {
  const mines = minesAt(7, [0, 4]);
  const view = boardView(7, 1, mines, [1, 3, 5]);
  const next = Solver.forceSafe(view, mines, [2, 6], () => { throw new Error('drew'); });
  return next !== mines && mined(next).join() === '0,4';
})());

// Draws 1000 per layout clearing `click` and returns Pearson's statistic,
// or null when a draw is not one of those layouts or one is never drawn.
function drawSpread(width, height, mineCells, revealedCells, click, seed) {
  const size = width * height;
  const mines = minesAt(size, mineCells);
  const view = boardView(width, height, mines, revealedCells);
  const covered = [];
  for (let i = 0; i < size; i++) if (!view.revealed[i]) covered.push(i);
  const counts = new Map();
  const visit = (at, chosen) => {
    if (chosen.length === view.mines) {
      const layout = minesAt(size, chosen);
      if (!layout[click] && Solver.layoutAgrees(view, layout)) counts.set(chosen.join(), 0);
      return;
    }
    if (at === covered.length) return;
    visit(at + 1, chosen.concat(covered[at]));
    visit(at + 1, chosen);
  };
  visit(0, []);
  const random = seeded(seed);
  for (let d = 0; d < 1000 * counts.size; d++) {
    const key = mined(Solver.forceSafe(view, mines, [click], random)).join();
    if (!counts.has(key)) return null;
    counts.set(key, counts.get(key) + 1);
  }
  let chiSquare = 0;
  for (const count of counts.values()) {
    if (count === 0) return null;
    chiSquare += (count - 1000) ** 2 / 1000;
  }
  return { layouts: counts.size, chiSquare };
}

// Pearson's statistic over n - 1 degrees of freedom has mean n - 1 and
// standard deviation sqrt(2(n - 1)); a part weighed wrongly adds hundreds.
const evenSpread = (spread, layouts) => spread !== null && spread.layouts === layouts
  && spread.chiSquare < layouts - 1 + 6 * Math.sqrt(2 * (layouts - 1));

check('angelic forceSafe draws every layout clearing the square equally often', (() => {
  // Two numbered groups and a sea holding 0, 1, or 2 mines across the
  // layouts with the square clear: the draw must weigh each split of the
  // mines between the groups and the sea, and each box's mine count inside
  // a group, by its layouts. The first board catches a box weighed by
  // anything else, the second a group weighed without the groups after it.
  return evenSpread(drawSpread(6, 3, [0, 1, 6, 10, 17], [3, 11, 12, 16], 6, '0badc0de0badc0de0badc0de0badc0de'), 28)
    && evenSpread(drawSpread(6, 3, [2, 4, 7, 11, 16], [5, 13, 14, 17], 7, 'c0ffee00c0ffee00c0ffee00c0ffee00'), 38);
})());

if (failures) {
  console.log(failures + ' failed');
  process.exit(1);
}
console.log('all ok');
