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

const open = (view, mines, squares, random) => Solver.angelicOpen(view, mines, squares, random);

check('angelic open moves a 50/50 mine onto its partner', (() => {
  const view = { width: 2, height: 1, mines: 1, adjacent: [0, 0], revealed: [false, false] };
  const got = open(view, [true, false], [0], () => 0);
  return got.hit === null && mined(got.mines).join() === '1';
})());

check('angelic open moves two mines when no single move clears the square (audit 894)', (() => {
  // {1,3,5} show 1 with mines {0,4}: clearing 0 leaves only {2,6}.
  const mines = minesAt(7, [0, 4]);
  const got = open(boardView(7, 1, mines, [1, 3, 5]), mines, [0], seeded('0123456789abcdef0123456789abcdef'));
  return got.hit === null && mined(got.mines).join() === '2,6';
})());

check('angelic open: a chord keeps each earlier square clear through successive saves', (() => {
  // Cell 0 shows 1 with its mine at 1; a wrong flag on 3 hides the one
  // layout clearing both chord squares 1 and 2. Square 1 is saved first,
  // and if the draw moves its mine to 2, square 2's save must not move it
  // back.
  const mines = minesAt(4, [1]);
  const view = boardView(2, 2, mines, [0]);
  const random = seeded('9e3779b97f4a7c15f39cc0605cedc834');
  for (let s = 0; s < 32; s++) {
    const got = open(view, mines, [1, 2], random);
    if (got.hit !== null || mined(got.mines).join() !== '3') return false;
  }
  return true;
})());

check('angelic open: a chord square clear from the start stays clear through a later redraw', (() => {
  // Cell 0 shows 1 with its mine at 2: chord square 1 opens as it is, then
  // square 2's redraw must keep 1 clear, leaving only {3}.
  const mines = minesAt(4, [2]);
  const view = boardView(2, 2, mines, [0]);
  const random = seeded('9e3779b97f4a7c15f39cc0605cedc834');
  for (let s = 0; s < 32; s++) {
    const got = open(view, mines, [1, 2], random);
    if (got.hit !== null || mined(got.mines).join() !== '3') return false;
  }
  return true;
})());

check('angelic open: a redraw with one layout left draws nothing', (() => {
  const mines = minesAt(7, [0, 4]);
  const got = open(boardView(7, 1, mines, [1, 3, 5]), mines, [0], () => { throw new Error('drew'); });
  return got.hit === null && mined(got.mines).join() === '2,6';
})());

check('angelic open: a save then a death stops at the square with the layout holding its mine', (() => {
  // [0][1][2] with one mine at 0: square 0 is saved by moving the mine to
  // 2; square 2 then cannot be cleared with 0 clear.
  const mines = minesAt(3, [0]);
  const got = open(boardView(3, 1, mines, [1]), mines, [0, 2], seeded('fedcba9876543210fedcba9876543210'));
  return got.hit === 2 && mined(got.mines).join() === '2';
})());

check('angelic open: a proven mine is hit as it lies', (() => {
  const mines = minesAt(2, [1]);
  const got = open(boardView(2, 1, mines, [0]), mines, [1], seeded('fedcba9876543210fedcba9876543210'));
  return got.hit === 1 && mined(got.mines).join() === '1';
})());

check('angelic open leaves an already clear layout alone without drawing', (() => {
  const mines = minesAt(7, [0, 4]);
  const got = open(boardView(7, 1, mines, [1, 3, 5]), mines, [2, 6], () => { throw new Error('drew'); });
  return got.hit === null && got.mines !== mines && mined(got.mines).join() === '0,4';
})());

check('angelic open: a redraw keeps proven mines and proven-safe squares', (() => {
  // Square 1 shows 1 and square 2 shows 0, so 0 is a proven mine and 3
  // proven safe; the other mine lies in the sea {4..7}.
  const mines = minesAt(8, [0, 5]);
  const view = boardView(8, 1, mines, [1, 2]);
  const random = seeded('9e3779b97f4a7c15f39cc0605cedc834');
  for (let s = 0; s < 32; s++) {
    const got = open(view, mines, [5], random);
    const at = mined(got.mines);
    if (got.hit !== null || at.length !== 2 || at[0] !== 0 || !['4', '6', '7'].includes(String(at[1]))) return false;
  }
  return true;
})());

check('angelic open splits mines by layout counts past 32 bits', (() => {
  // Squares 1 and 3 show 1, so {0,2,4} holds {2} or {0,4}; 18 more mines
  // lie in the sea {5..41}. Clearing mined sea square 5 leaves split weights
  // C(36,18) : C(36,17), both past 2^32, so a draw built from one 32-bit
  // word would always pick the first split.
  const mines = new Array(42).fill(false);
  mines[2] = true;
  for (let i = 5; i < 23; i++) mines[i] = true;
  const view = boardView(42, 1, mines, [1, 3]);
  const random = seeded('5eed5eed5eed5eed5eed5eed5eed5eed');
  const draws = 20000;
  let one = 0;
  for (let d = 0; d < draws; d++) {
    const got = open(view, mines, [5], random);
    if (got.hit !== null || got.mines[5] || !Solver.layoutAgrees(view, got.mines)) return false;
    if (got.mines[2]) one++;
  }
  // P(the group holds one mine) = C(36,18) / (C(36,18) + C(36,17)) = 19/37;
  // five standard deviations either side.
  const p = 19 / 37;
  return Math.abs(one / draws - p) < 5 * Math.sqrt(p * (1 - p) / draws);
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
    const got = open(view, mines, [click], random);
    if (got.hit !== null) return null;
    const key = mined(got.mines).join();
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

check('angelic open draws every layout clearing the square equally often', (() => {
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
