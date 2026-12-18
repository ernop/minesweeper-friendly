'use strict';

const assert = require('node:assert/strict');
const Metrics = require('../reference/board-metric-searches.js');
const Reference = require('../reference/board-metric-calculators.js');

function bruteModels(unknown, clues) {
  const numerators = new Map(unknown.map((i) => [i, 0n]));
  let total = 0n;
  for (let bits = 0; bits < 2 ** unknown.length; bits++) {
    const mines = new Set(unknown.filter((_, j) => bits & (1 << j)));
    if (!clues.every((c) => c.cells.filter((i) => mines.has(i)).length === c.need)) continue;
    total++;
    for (const i of mines) numerators.set(i, numerators.get(i) + 1n);
  }
  return { total, numerators };
}

for (let bits = 0; bits < 511; bits++) {
  const rows = [0, 1, 2].map((y) => [0, 1, 2].map((x) =>
    bits & (1 << (3 * y + x)) ? '*' : '.').join(''));
  const reference = Reference.boardOf(rows);
  const board = Metrics.board(3, 3, reference.mines);
  assert(Math.abs(board.workSpread - Reference.workGeometry(reference).spreadCells) < 1e-12);
  const want = Reference.minimumChordClicks(reference);
  const exact = Metrics.minimumChordClicks(board, { maxWork: 1000000 });
  assert.equal(exact.status, 'exact');
  assert.equal(exact.lower, want);
  assert.equal(exact.upper, want);
  const bounded = Metrics.minimumChordClicks(board, { maxWork: 0 });
  assert(bounded.lower <= want && want <= bounded.upper);
  assert(Metrics.valid({ version: Metrics.VERSION, workSpread: board.workSpread, chord: exact }));
  assert(Metrics.valid({ version: Metrics.VERSION, workSpread: board.workSpread, chord: bounded }));

  // Check exact integer model weights against raw Boolean enumeration after
  // the prescribed opening, including a known mine hit at upper left.
  const revealed = new Set(board.mines[0] ? [] : board.floods[0]);
  const knownMines = new Set(board.mines[0] ? [0] : []);
  const { unknown, clues } = Metrics.equations(board, revealed, knownMines);
  const models = Metrics.modelCounts(unknown, clues, Metrics.budget(1000000));
  const brute = bruteModels(unknown, clues);
  assert.equal(models.total, brute.total);
  for (const i of unknown) assert.equal(models.numerators.get(i), brute.numerators.get(i));

  const logic = Metrics.canonicalLogic(board, { trace: true });
  assert.equal(logic.status, 'complete');
  assert.equal(logic.remainingSafe, 0);
  assert.equal(logic.lower, logic.upper);
  if (!board.mines[0] && logic.guesses === 0) {
    assert.equal(logic.lower, Reference.logicProfile(reference, 0).requiredClueWidth);
  }
  // Recompute all information visible at each guess; no selected mine may
  // be silently skipped, and equal exact odds must keep row-major order.
  const r = new Set(board.mines[0] ? [] : board.floods[0]);
  const f = new Set(board.mines[0] ? [0] : []);
  for (const choice of logic.choices) {
    let state, worlds;
    while (true) {
      state = Metrics.equations(board, r, f);
      worlds = bruteModels(state.unknown, state.clues);
      let changed = false;
      for (const [i, n] of worlds.numerators) {
        if (n === worlds.total) { f.add(i); changed = true; }
        else if (n === 0n) { board.floods[i].forEach((cell) => r.add(cell)); changed = true; }
      }
      if (!changed) break;
    }
    const sorted = state.unknown.slice().sort((a, b) => {
      const x = worlds.numerators.get(a), y = worlds.numerators.get(b);
      return x < y ? -1 : x > y ? 1 : a - b;
    });
    assert.equal(choice.cell, sorted[0]);
    assert.equal(choice.mine, board.mines[choice.cell]);
    if (choice.mine) f.add(choice.cell);
    else board.floods[choice.cell].forEach((cell) => r.add(cell));
  }
}

// A mine at the mandated start is observed and counted; it is never moved.
const cornerMine = Metrics.board(2, 2, [true, false, false, false]);
const corner = Metrics.canonicalLogic(cornerMine);
assert.equal(corner.openingMine, true);
assert.equal(corner.mineHits, 1);
assert.equal(corner.guesses, 0);
assert.equal(corner.lower, 1);
const unfinished = Metrics.canonicalLogic(cornerMine, { maxWork: 0 });
assert.equal(unfinished.status, 'incomplete');
assert.equal(unfinished.remainingSafe, 3);

// Independent definition of phase width: rerun fixed-k closures from the
// phase's initial observation until one matches complete logical closure.
function bruteClosure(board, fromR, fromF, width) {
  const r = new Set(fromR), f = new Set(fromF);
  while (r.size < board.safe.length) {
    const { unknown, clues } = Metrics.equations(board, r, f);
    const facts = new Map();
    const subsets = width === Infinity ? [clues] : [];
    if (width !== Infinity) for (let bits = 0; bits < 2 ** clues.length; bits++) {
      const q = clues.filter((_, i) => bits & (1 << i));
      if (q.length <= width) subsets.push(q);
    }
    for (const q of subsets) {
      const worlds = bruteModels(unknown, q);
      for (const [cell, n] of worlds.numerators) {
        if (n === 0n || n === worlds.total) facts.set(cell, n === 0n ? 0 : 1);
      }
    }
    if (!facts.size) break;
    for (const [i, mine] of facts) {
      if (mine) f.add(i); else board.floods[i].forEach((cell) => r.add(cell));
    }
  }
  return { r, f };
}

for (let bits = 0; bits < 63; bits++) {
  const board = Metrics.board(3, 2, Array.from({ length: 6 }, (_, i) => !!(bits & (1 << i))));
  let r = new Set(board.mines[0] ? [] : board.floods[0]);
  let f = new Set(board.mines[0] ? [0] : []);
  let required = 0;
  while (r.size < board.safe.length) {
    const full = bruteClosure(board, r, f, Infinity);
    for (let width = 0; width <= 7; width++) {
      const limited = bruteClosure(board, r, f, width);
      if (limited.r.size === full.r.size
          && (full.r.size === board.safe.length || limited.f.size === full.f.size)) {
        required = Math.max(required, width); break;
      }
    }
    r = full.r; f = full.f;
    if (r.size === board.safe.length) break;
    const state = Metrics.equations(board, r, f);
    const worlds = bruteModels(state.unknown, state.clues);
    let next = state.unknown[0];
    for (const i of state.unknown) {
      if (worlds.numerators.get(i) < worlds.numerators.get(next)) next = i;
    }
    if (board.mines[next]) f.add(next); else board.floods[next].forEach((cell) => r.add(cell));
  }
  assert.equal(Metrics.canonicalLogic(board).lower, required);
}

const center = Metrics.analyze(3, 3, [false, false, false, false, true, false, false, false, false]);
assert(Metrics.valid(center));
assert.equal(center.chord.upper, 5);
assert.equal(center.logic.upper, 2);
assert.equal(center.logic.guesses, 0);
for (const broken of [
  { ...center, workSpread: Infinity },
  { ...center, chord: { status: 'exact', lower: 2, upper: 5 } },
  { ...center, logic: { ...center.logic, remainingSafe: 2 } },
  { ...center, logic: { ...center.logic, mineHits: 1 } },
]) assert.equal(Metrics.valid(broken), false);
assert(Metrics.valid({ version: 2, futureData: 'preserved' }));

// Global-only equations and choose() must honor tiny work budgets deterministically.
function assertLimitHit(fn, work) {
  let caught;
  try { fn(); } catch (err) { caught = err; }
  assert.equal(typeof caught, 'symbol');
  assert(work.used > work.limit);
}
{
  const bigMines = Array.from({ length: 100000 }, (_, i) => i % 2 === 0);
  const big = Metrics.board(1000, 100, bigMines);
  const bigLogic = Metrics.canonicalLogic(big, { maxWork: 2 });
  assert.equal(bigLogic.status, 'incomplete');
  assert.equal(bigLogic.openingMine, true);
  assert.equal(bigLogic.mineHits, 1);
  assert.equal(bigLogic.guesses, 0);
  assert.equal(bigLogic.remainingSafe, 50000);
  assert(Metrics.valid({ version: Metrics.VERSION, workSpread: big.workSpread, logic: bigLogic }));

  const eq = Metrics.equations(big, new Set(), new Set([0]));
  for (let run = 0; run < 2; run++) {
    const work = Metrics.budget(2);
    assertLimitHit(() => Metrics.modelCounts(eq.unknown, eq.clues, work), work);
    assert.equal(work.used, 3);
  }

  // Budget large enough to finish building sea (100 cells) stops inside seaWays,
  // and full budget produces exact C(100, 50) / C(99, 49) counts.
  const unknown100 = Array.from({ length: 100 }, (_, i) => i);
  const clues100 = [{ cells: unknown100, need: 50, global: true }];
  const midSeaWork = Metrics.budget(110);
  assertLimitHit(() => Metrics.modelCounts(unknown100, clues100, midSeaWork), midSeaWork);
  assert.equal(midSeaWork.used, 111);
  const full100 = Metrics.modelCounts(unknown100, clues100, Metrics.budget(1000));
  let expectedTotal = 1n;
  for (let i = 1; i <= 50; i++) expectedTotal = expectedTotal * BigInt(50 + i) / BigInt(i);
  assert.equal(full100.total, expectedTotal);
  for (const i of unknown100) assert.equal(full100.numerators.get(i) * 2n, expectedTotal);

  // choose() charges loop iterations on cold cache (aborting mid-loop without
  // caching a partial entry) and charges the same total work on warm cache.
  const largeChooseClues = [
    { cells: [0, 1], need: 1 },
    { cells: Array.from({ length: 200 }, (_, i) => i), need: 100, global: true },
  ];
  const midChooseWork = Metrics.budget(220);
  assertLimitHit(() => Metrics.factsAtWidth(largeChooseClues, 2, midChooseWork), midChooseWork);
  assert.equal(midChooseWork.used, 221);
  // Follow-up with enough budget still succeeds after the cold mid-loop abort.
  const afterAbort = Metrics.budget(1000);
  assert.equal(Metrics.factsAtWidth(largeChooseClues, 2, afterAbort).size, 0);

  const chooseClues = [
    { cells: [0, 1], need: 1 },
    { cells: Array.from({ length: 44 }, (_, i) => i), need: 22, global: true },
  ];
  const cold = Metrics.budget(10000);
  Metrics.factsAtWidth(chooseClues, 2, cold);
  const warm = Metrics.budget(10000);
  Metrics.factsAtWidth(chooseClues, 2, warm);
  assert.equal(warm.used, cold.used);
  assert(cold.used >= 67, 'choose(42, 21) loop work must be charged');
  const exactBudget = Metrics.budget(cold.used);
  Metrics.factsAtWidth(chooseClues, 2, exactBudget);
  assert.equal(exactBudget.used, cold.used);
  const tightBudget = Metrics.budget(cold.used - 1);
  assertLimitHit(() => Metrics.factsAtWidth(chooseClues, 2, tightBudget), tightBudget);
}

// A chain of 50,000 clues is one component of 50,000 groups, deeper than the
// call stack: the count still finishes, and a smaller budget still stops at
// the work limit, never a RangeError.
{
  const n = 99999;
  const chain = Metrics.board(n, 1, Array.from({ length: n }, (_, i) => i % 4 === 0));
  const odd = new Set(Array.from({ length: n }, (_, i) => i).filter((i) => i % 2 === 1));
  const eqChain = Metrics.equations(chain, odd, new Set());
  assert.equal(eqChain.unknown.length, 50000);
  const finished = Metrics.modelCounts(eqChain.unknown, eqChain.clues, Metrics.budget(1000000));
  // Mines on every cell 0 mod 4, or every cell 2 mod 4: 25,000 each.
  assert.equal(finished.total, 2n);
  assert.equal(finished.numerators.get(0), 1n);
  assert.equal(finished.numerators.get(2), 1n);
  const short = Metrics.budget(300000);
  assertLimitHit(() => Metrics.modelCounts(eqChain.unknown, eqChain.clues, short), short);
}

// 1,024-cell exact boundary and valid exact/bounded statuses above 1,024 cells.
{
  const zero1025 = Metrics.analyze(1025, 1, Array(1025).fill(false));
  assert.deepEqual(zero1025.chord, { status: 'exact', lower: 1, upper: 1 });
  assert.equal(zero1025.logic.status, 'complete');
  assert(Metrics.valid(zero1025));

  const singleSafe1025 = Array(1025).fill(true);
  singleSafe1025[1024] = false;
  const singleRes = Metrics.analyze(1025, 1, singleSafe1025, { logic: { maxWork: 5000 } });
  assert.deepEqual(singleRes.chord, { status: 'exact', lower: 1, upper: 1 });
  assert(Metrics.valid(singleRes));

  const split1025 = Array(1025).fill(false);
  split1025[512] = true;
  const splitRes = Metrics.analyze(1025, 1, split1025, { logic: { maxWork: 5000 } });
  assert.deepEqual(splitRes.chord, { status: 'bounded', lower: 1, upper: 2 });
  assert(Metrics.valid(splitRes));

  const boundary1024 = Array(1024).fill(false);
  boundary1024[1022] = true;
  const b1024 = Metrics.board(1024, 1, boundary1024);
  const exact1024 = Metrics.minimumChordClicks(b1024);
  assert.deepEqual(exact1024, { status: 'exact', lower: 2, upper: 2 });
  assert(Metrics.valid({ version: Metrics.VERSION, workSpread: b1024.workSpread, chord: exact1024 }));
}

// Bitmasks beyond 31 bits: chord at cell 33 with mine at 36 beats 3BV (4 vs 9).
{
  const mines40 = Array(40).fill(false);
  for (const i of [24, 25, 26, 27, 31, 35, 39, 36]) mines40[i] = true;
  const b40 = Metrics.board(4, 10, mines40);
  assert.equal(b40.units.length, 9);
  const chord40 = Metrics.minimumChordClicks(b40);
  assert.deepEqual(chord40, { status: 'exact', lower: 4, upper: 4 });
  assert(Metrics.valid({ version: Metrics.VERSION, workSpread: b40.workSpread, chord: chord40 }));

  const revealed40 = new Set([...b40.floods[0], 33]);
  const eq40 = Metrics.equations(b40, revealed40, new Set());
  const models40 = Metrics.modelCounts(eq40.unknown, eq40.clues, Metrics.budget(10000));
  // 8 unknown neighbors around cell 33 (clue 1) and 7 remaining mines outside (24..27,31,35,39).
  // Exactly 1 of the 8 neighbors of 33 is a mine, and all 7 other unknowns must be mines.
  assert.equal(models40.total, 8n);
  for (const nb of [28, 29, 30, 32, 34, 36, 37, 38]) assert.equal(models40.numerators.get(nb), 1n);
  for (const forced of [24, 25, 26, 27, 31, 35, 39]) assert.equal(models40.numerators.get(forced), 8n);
}

// Interruption partway through a chord proof tightens lower without claiming exact.
{
  const minesMid = [
    true, false, true, false,
    true, false, true, false,
    false, false, false, true,
    false, true, false, true,
  ];
  const bMid = Metrics.board(4, 4, minesMid);
  const zero = Metrics.minimumChordClicks(bMid, { maxWork: 0 });
  const partial = Metrics.minimumChordClicks(bMid, { maxWork: 100 });
  const exact = Metrics.minimumChordClicks(bMid, { maxWork: 50000 });
  assert.equal(zero.status, 'bounded');
  assert.equal(partial.status, 'bounded');
  assert.equal(exact.status, 'exact');
  assert(partial.lower > zero.lower, 'positive budget must advance the proof past initial packing bound');
  assert(partial.lower < partial.upper);
  assert(partial.lower <= exact.lower && exact.upper <= partial.upper);
  assert(Metrics.valid({ version: Metrics.VERSION, workSpread: bMid.workSpread, chord: partial }));
}

console.log('board-metrics: all 511 non-full 3x3 layouts, budgets, a 50,000-group clue chain, >31-bit masks, 1024 boundary, mid-proof interruption, and validation passed');
