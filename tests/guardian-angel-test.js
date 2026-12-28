'use strict';

// Deterministic policy and correctness tests for Guardian Angel.
// Run: node tests/guardian-angel-test.js

const fs = require('node:fs');
const path = require('node:path');
const GuardianAngel = require('../guardian-angel.js');

let failures = 0;

function check(name, condition) {
  if (condition) console.log('  ok  ' + name);
  else {
    failures++;
    console.log('FAIL  ' + name);
  }
}

function makeBoard(rows) {
  const height = rows.length;
  const width = rows[0].length;
  const mines = [];
  const revealed = [];
  for (const row of rows) {
    if (row.length !== width) throw new Error('ragged fixture');
    for (const char of row) {
      if (!'.#*'.includes(char)) throw new Error('bad fixture char ' + char);
      mines.push(char === '*');
      revealed.push(char === '.');
    }
  }
  const adjacent = mines.map((mine, index) => (mine ? 0
    : GuardianAngel.neighbors(index, width, height).filter((neighbor) => mines[neighbor]).length));
  return {
    view: {
      width,
      height,
      mines: mines.filter(Boolean).length,
      revealed,
      adjacent,
    },
    mines,
    at: (x, y) => y * width + x,
  };
}

function validRedraw(board, redrawn, clicked) {
  if (redrawn[clicked]) return false;
  if (redrawn.filter(Boolean).length !== board.view.mines) return false;
  for (let i = 0; i < redrawn.length; i++) {
    if (!board.view.revealed[i]) continue;
    const count = GuardianAngel.neighbors(i, board.view.width, board.view.height)
      .filter((neighbor) => redrawn[neighbor]).length;
    if (count !== board.view.adjacent[i]) return false;
  }
  return true;
}

// 1. A symmetric 1-in-3 is certified before the witness is consulted.
{
  const minedEntry = makeBoard(['.*', '##']);
  const safeEntry = makeBoard(['.#', '*#']);
  const minedCertificate = GuardianAngel.certifyEntry(minedEntry.view, 1);
  const safeCertificate = GuardianAngel.certifyEntry(safeEntry.view, 1);
  check('1-in-3: certified cardinality pocket',
    minedCertificate !== null && minedCertificate.type === 'cardinality');
  check('1-in-3: qualification independent of hidden layout',
    JSON.stringify(minedCertificate) === JSON.stringify(safeCertificate));
  check('1-in-3: exact entry odds recorded',
    minedCertificate.clearWays === 2 && minedCertificate.totalWays === 3);
  const batched = GuardianAngel.certifyEntries(minedEntry.view, [1, 2, 3]);
  check('1-in-3: batch certification covers every pocket entry',
    batched.size === 3 && [1, 2, 3].every((entry) => batched.has(entry)));
  check('1-in-3: batch reuses one pocket certificate',
    batched.get(1) === batched.get(2) && batched.get(2) === batched.get(3));
  const redrawn = GuardianAngel.redrawEntry(
    minedCertificate, 1, minedEntry.mines, () => 0);
  check('1-in-3: mined entry redrawn clear', validRedraw(minedEntry, redrawn, 1));
  const unchanged = GuardianAngel.redrawEntry(
    safeCertificate, 1, safeEntry.mines, () => 0);
  check('1-in-3: already-safe entry leaves layout unchanged',
    unchanged.every((mine, index) => mine === safeEntry.mines[index]));
}

// 2. A larger cardinality pocket uses direct combinatorial redraw.
{
  const board = makeBoard([
    '*##',
    '#.#',
    '##*',
  ]);
  const certificate = GuardianAngel.certifyEntry(board.view, board.at(0, 0));
  check('2-in-8: certified without layout enumeration',
    certificate !== null
      && certificate.type === 'cardinality'
      && certificate.mineCount === 2
      && certificate.cells.length === 8);
  const redrawn = GuardianAngel.redrawEntry(
    certificate, board.at(0, 0), board.mines, () => 0);
  check('2-in-8: conditioned redraw valid',
    validRedraw(board, redrawn, board.at(0, 0)));
}

// 3. An even alternating chain has exactly two equal-total layouts.
{
  const board = makeBoard(['*.#.*.#']);
  const certificate = GuardianAngel.certifyEntry(board.view, 0);
  check('alternating chain: complement certificate',
    certificate !== null
      && certificate.type === 'complement'
      && certificate.partitionA.length === 2
      && certificate.partitionB.length === 2);
  const redrawn = GuardianAngel.redrawEntry(certificate, 0, board.mines, () => 0);
  check('alternating chain: switches to the clear complement',
    validRedraw(board, redrawn, 0));
}

// 4. Sealed sea remnant behind proven mines.
{
  const board = makeBoard(['.*#**.']);
  const certificate = GuardianAngel.certifyEntry(board.view, 3);
  check('sealed sea: certified k-of-n remnant',
    certificate !== null
      && certificate.type === 'sea'
      && certificate.cells.length === 2
      && certificate.mineCount === 1);
  const redrawn = GuardianAngel.redrawEntry(certificate, 3, board.mines, () => 0);
  check('sealed sea: conditioned redraw valid', validRedraw(board, redrawn, 3));
  check('sealed sea: mine moves to partner', redrawn[2] === true);
}

// 5. Early open-field guesses remain ordinary risk.
{
  const board = makeBoard([
    '.#########',
    '#*########',
    '##########',
    '##########',
    '####*#####',
    '##*###*###',
    '####*###*#',
    '#######*##',
    '##*#######',
    '#####*####',
  ]);
  check('corner 1: sea entry not certified',
    GuardianAngel.certifyEntry(board.view, board.at(5, 9)) === null);
  check('corner 1: neighbor entry not certified',
    GuardianAngel.certifyEntry(board.view, board.at(1, 1)) === null);
}

// 6. A geometrically open flank can reveal which side contains the mine.
{
  const board = makeBoard([
    '..##',
    '..*#',
    '.**#',
    '...#',
  ]);
  check('open-flank pair: not certified',
    GuardianAngel.certifyEntry(board.view, board.at(2, 1)) === null);
}

// 7. Knowable cells are not ambiguous entries.
{
  const board = makeBoard(['.**']);
  check('provable mine: not certified', GuardianAngel.certifyEntry(board.view, 2) === null);
}

// 8. Disconnected complement pockets are certified and redrawn separately.
{
  const board = makeBoard(['*.#.*.#*.**.#.*.#']);
  const first = GuardianAngel.certifyEntry(board.view, 0);
  const second = GuardianAngel.certifyEntry(board.view, 10);
  check('disconnected pockets: first independently certified',
    first !== null && first.type === 'complement' && first.cells.includes(0));
  check('disconnected pockets: second independently certified',
    second !== null && second.type === 'complement' && second.cells.includes(10));
  const redrawn = GuardianAngel.redrawEntry(first, 0, board.mines, () => 0);
  check('disconnected pockets: first redraw leaves second untouched',
    second.cells.every((cell) => redrawn[cell] === board.mines[cell]));
}

// 8b. Two 50/50s seen by one shared number (creator report 2026-10-21: a
// loss on this board). The shared 2 and 5 join the four cells into one
// component with four layouts; each 50/50 still qualifies on its own.
{
  const board = makeBoard([
    '.*..*...',
    '*..*....',
    '.*****..',
    '.*#.*.*.',
    '..*.#...',
  ]);
  const clicked = board.at(2, 4);
  const left = GuardianAngel.certifyEntry(board.view, clicked);
  const right = GuardianAngel.certifyEntry(board.view, board.at(4, 4));
  check('shared-number 50/50s: the clicked pair certified alone',
    left !== null && left.cells.length === 2 && left.cells.includes(board.at(2, 3))
      && left.clearWays === 1 && left.totalWays === 2);
  check('shared-number 50/50s: the other pair certified alone',
    right !== null && right.cells.length === 2 && right.cells.includes(board.at(4, 3)));
  const redrawn = GuardianAngel.redrawEntry(left, clicked, board.mines, () => 0);
  check('shared-number 50/50s: mined entry redrawn clear', validRedraw(board, redrawn, clicked));
  check('shared-number 50/50s: the other pair untouched',
    right.cells.every((cell) => redrawn[cell] === board.mines[cell]));
}

// 8c. A 50/50 with no number of its own: the 2s see it and the right-hand
// pair together, and the right-hand 1 pins that pair, so subtraction pins
// this one.
{
  const board = makeBoard([
    '****',
    '#.#.',
    '*.*.',
  ]);
  const certificate = GuardianAngel.certifyEntry(board.view, board.at(0, 2));
  check('subtracted 50/50: certified',
    certificate !== null && certificate.mineCount === 1
      && certificate.cells.length === 2 && certificate.cells.includes(board.at(0, 1)));
  const redrawn = GuardianAngel.redrawEntry(certificate, board.at(0, 2), board.mines, () => 0);
  check('subtracted 50/50: conditioned redraw valid',
    validRedraw(board, redrawn, board.at(0, 2)));
}

// 8d. The corner 50/50 (creator report 2026-10-26: a loss on this shape at
// a board's top edge). The 1 and the 2 on the right see C and A, the 4 and
// the 3 below see C and B: C alone, or A and B. The corner square D touches
// no number, and the mine count leaves 2 mines for the four squares, so the
// layouts are C and D, or A and B: one coin over all four.
{
  const board = makeBoard([
    '.**#..',
    '.*#*..',
    '.*..*.',
    '...*..',
  ]);
  const [a, b, c, d] = [board.at(3, 0), board.at(2, 1), board.at(3, 1), board.at(2, 0)];
  const certificate = GuardianAngel.certifyEntry(board.view, c);
  const sides = (cells) => cells.slice().sort((x, y) => x - y).join();
  check('corner 50/50: the clicked square certified with the corner square',
    certificate !== null && certificate.type === 'complement'
      && certificate.cells.length === 4 && certificate.clearWays === 1 && certificate.totalWays === 2
      && [sides(certificate.partitionA), sides(certificate.partitionB)].sort().join('|')
        === [sides([a, b]), sides([c, d])].sort().join('|'));
  const batched = GuardianAngel.certifyEntries(board.view, [a, b, c, d]);
  check('corner 50/50: every square shares the one certificate, the corner square included',
    batched.size === 4 && [a, b, c, d].every((cell) => batched.get(cell) === batched.get(c)));
  const redrawn = GuardianAngel.redrawEntry(certificate, c, board.mines, () => 0);
  check('corner 50/50: mined entry redrawn clear', validRedraw(board, redrawn, c)
    && redrawn[a] && redrawn[b] && !redrawn[d]);

  // The same corner twice: coupled by the mine count into 6 layouts over all
  // 8 squares, every square 50% mined, and nothing outside them can settle it.
  const mirrored = (row) => row.split('').reverse().join('');
  const twice = makeBoard([
    '.**#..', '.*#*..', '.*..*.', '...*..',
  ].map((row) => row + '.' + mirrored(row)));
  const twiceCells = [
    twice.at(2, 0), twice.at(3, 0), twice.at(2, 1), twice.at(3, 1),
    twice.at(9, 0), twice.at(10, 0), twice.at(9, 1), twice.at(10, 1),
  ];
  const twiceCert = GuardianAngel.certifyEntry(twice.view, twice.at(3, 1));
  const twiceBatch = GuardianAngel.certifyEntries(twice.view, twiceCells);
  check('two corners coupled by mine total: certified together as one equal-odds region',
    twiceCert !== null && twiceCert.type === 'region'
      && twiceCert.cells.length === 8 && twiceCert.mineCount === 4
      && twiceCert.clearWays === 1 && twiceCert.totalWays === 2
      && twiceBatch.size === 8 && twiceCells.every((cell) => twiceBatch.get(cell) === twiceBatch.get(twiceCells[0])));
  const twiceRedrawn = GuardianAngel.redrawEntry(twiceCert, twice.at(3, 1), twice.mines, () => 0);
  check('two corners coupled by mine total: mined entry redrawn clear',
    validRedraw(twice, twiceRedrawn, twice.at(3, 1)));

  // A corner group and a balanced 50/50 chain that distinguish each other:
  // neither is sealed alone, but together they have 4 equal-odds layouts
  // that nothing outside the 8 squares can settle.
  const seen = makeBoard(['....*#', '**..#*', '..#*..', '..*#..']);
  const seenCells = [
    seen.at(4, 0), seen.at(5, 0), seen.at(4, 1), seen.at(5, 1),
    seen.at(2, 2), seen.at(3, 2), seen.at(2, 3), seen.at(3, 3),
  ];
  const seenCert = GuardianAngel.certifyEntry(seen.view, seen.at(4, 0));
  const seenBatch = GuardianAngel.certifyEntries(seen.view, seenCells);
  check('mutually observing corner and chain: certified together as one compound pocket',
    seenCert !== null && seenCert.type === 'compound'
      && seenCert.cells.length === 8 && seenCert.mineCount === 4
      && seenCert.clearWays === 1 && seenCert.totalWays === 2
      && seenCert.factors.length === 2
      && seenBatch.size === 8 && seenCells.every((cell) => seenBatch.get(cell) === seenBatch.get(seenCells[0])));
  const seenRedrawn = GuardianAngel.redrawEntry(seenCert, seen.at(4, 0), seen.mines, () => 0);
  check('mutually observing corner and chain: mined entry redrawn clear',
    validRedraw(seen, seenRedrawn, seen.at(4, 0)));
}

// 8e. Directed observation dependencies (guardian-angel-v5): mutually blocking
// equal-risk groups, one-way dependencies, unequal-odds refusal, proven-safe
// observer refusal, and blind untouched regions (single large sea,
// disconnected walled-off sea islands, and global-mine-count coupling).
{
  // Reported loss (2026-12-26): two diagonally touching 50/50 pairs
  // A=(3,2)/B=(3,3) and C=(4,4)/D=(5,4). Neither pair is sealed alone
  // because B and C are diagonal neighbors; together all 4 squares have
  // 4 equal-odds layouts (AC, AD, BC, BD) that nothing outside can settle.
  const touching = makeBoard([
    '......',
    '..***.',
    '...*..',
    '.*.#..',
    '..***#',
    '...*..',
    '......',
  ]);
  const [cellA, cellB, cellC, cellD] = [
    touching.at(3, 2), touching.at(3, 3), touching.at(4, 4), touching.at(5, 4),
  ];
  const certA = GuardianAngel.certifyEntry(touching.view, cellA);
  const touchingBatch = GuardianAngel.certifyEntries(touching.view, [cellA, cellB, cellC, cellD]);
  check('touching 50/50s (reported board): all four certified as one compound pocket',
    certA !== null && certA.type === 'compound'
      && certA.cells.length === 4 && certA.mineCount === 2
      && certA.clearWays === 1 && certA.totalWays === 2
      && certA.factors.length === 2
      && touchingBatch.size === 4
      && [cellA, cellB, cellC, cellD].every((c) => touchingBatch.get(c) === touchingBatch.get(cellA))
      && [cellA, cellB, cellC, cellD].every((c) =>
        JSON.stringify(GuardianAngel.certifyEntry(touching.view, c)) === JSON.stringify(certA)));

  // Every valid layout x every entry: safe leaves layout untouched, mined redraws
  // validly while leaving every outside mine unchanged.
  const fourLayouts = [
    [cellA, cellC], [cellA, cellD], [cellB, cellC], [cellB, cellD],
  ];
  let allFourValid = true;
  for (const pair of fourLayouts) {
    const mines = touching.mines.slice();
    for (const c of [cellA, cellB, cellC, cellD]) mines[c] = pair.includes(c);
    for (const entry of [cellA, cellB, cellC, cellD]) {
      const redrawn = GuardianAngel.redrawEntry(certA, entry, mines, () => 0);
      if (!mines[entry]) {
        if (!redrawn.every((m, idx) => m === mines[idx])) allFourValid = false;
      } else {
        if (!validRedraw(touching, redrawn, entry)) allFourValid = false;
        for (let i = 0; i < mines.length; i++) {
          if (!certA.cells.includes(i) && redrawn[i] !== mines[i]) allFourValid = false;
        }
      }
    }
  }
  check('touching 50/50s: all four entries and all four layouts redraw validly', allFourValid);

  // Conditional redraw on mined A resamples C/D unconditionally (produces both BC and BD).
  let drawState = 0x12345678;
  const drawRandom = () => {
    drawState = (Math.imul(drawState, 1664525) + 1013904223) >>> 0;
    return drawState / 4294967296;
  };
  let bcCount = 0;
  let bdCount = 0;
  for (let draw = 0; draw < 200; draw++) {
    const r = GuardianAngel.redrawEntry(certA, cellA, touching.mines, drawRandom);
    if (r[cellB] && r[cellC] && !r[cellD]) bcCount++;
    if (r[cellB] && !r[cellC] && r[cellD]) bdCount++;
  }
  check('touching 50/50s: mined A redraw samples both BC and BD evenly (' + bcCount + '/' + bdCount + ')',
    bcCount + bdCount === 200 && bcCount >= 70 && bdCount >= 70);

  // Strategic post-click difference: opening A leaves {C, D} as a second
  // standalone 50/50; opening B settles C and D immediately by counting.
  const afterA = {
    ...touching.view,
    revealed: touching.view.revealed.slice(),
    adjacent: touching.view.adjacent.slice(),
  };
  const minesBC = touching.mines.slice();
  minesBC[cellA] = false; minesBC[cellB] = true; minesBC[cellC] = true; minesBC[cellD] = false;
  afterA.revealed[cellA] = true;
  afterA.adjacent[cellA] = GuardianAngel.neighbors(cellA, 6, 7).filter((n) => minesBC[n]).length;
  const certAfterA = GuardianAngel.certifyEntry(afterA, cellC);
  check('touching 50/50s: after safe A, C/D remains a standalone certified 50/50',
    certAfterA !== null && certAfterA.type === 'cardinality' && certAfterA.cells.length === 2);

  const afterB = {
    ...touching.view,
    revealed: touching.view.revealed.slice(),
    adjacent: touching.view.adjacent.slice(),
  };
  afterB.revealed[cellB] = true;
  afterB.adjacent[cellB] = GuardianAngel.neighbors(cellB, 6, 7).filter((n) => touching.mines[n]).length;
  const factsAfterB = GuardianAngel.proveFacts(afterB, GuardianAngel.rawClues(afterB));
  check('touching 50/50s: after safe B, C and D are both proven',
    factsAfterB.get(cellC) === 1 && factsAfterB.get(cellD) === 2);

  // One-way observation dependency: {A,B} -> {C,D} (C and D distinguish B from A,
  // while B sees both C and D together and A sees neither). Only {C,D} qualifies.
  const oneWay = makeBoard([
    '.*.',
    '.#*',
    '*#*',
    '..*',
  ]);
  const owA = oneWay.at(1, 0);
  const owB = oneWay.at(1, 1);
  const owC = oneWay.at(0, 2);
  const owD = oneWay.at(1, 2);
  const owCertC = GuardianAngel.certifyEntry(oneWay.view, owC);
  check('one-way dependency: lower sealed pair certified alone',
    owCertC !== null && owCertC.type === 'cardinality'
      && owCertC.cells.length === 2 && owCertC.cells.includes(owD));
  check('one-way dependency: upper dependent pair refused',
    GuardianAngel.certifyEntry(oneWay.view, owA) === null
      && GuardianAngel.certifyEntry(oneWay.view, owB) === null);

  // Three mutually touching 50/50 pairs (P1 <-> P2 <-> P3): all 6 squares
  // certified as one 3-factor compound pocket.
  const triple = makeBoard([
    '.........',
    '..***....',
    '...*.....',
    '.*.#..**.',
    '..***#**.',
    '...*..*..',
    '......#..',
    '.....***.',
    '.........',
  ]);
  const tripleCells = [
    triple.at(3, 2), triple.at(3, 3),
    triple.at(4, 4), triple.at(5, 4),
    triple.at(6, 5), triple.at(6, 6),
  ];
  const tripleCert = GuardianAngel.certifyEntry(triple.view, tripleCells[0]);
  const tripleBatch = GuardianAngel.certifyEntries(triple.view, tripleCells);
  check('three touching 50/50s: all six certified as one 3-factor compound pocket',
    tripleCert !== null && tripleCert.type === 'compound'
      && tripleCert.cells.length === 6 && tripleCert.mineCount === 3
      && tripleCert.clearWays === 1 && tripleCert.totalWays === 2
      && tripleCert.factors.length === 3
      && tripleBatch.size === 6
      && tripleCells.every((c) => tripleBatch.get(c) === tripleBatch.get(tripleCells[0])));
  check('three touching 50/50s: mined entry redrawn clear',
    validRedraw(triple, GuardianAngel.redrawEntry(tripleCert, tripleCells[0], triple.mines, () => 0), tripleCells[0]));

  // Unequal-odds mutually observing groups: 1-of-2 touching 1-of-3 -> refused.
  const unequalTouch = makeBoard([
    '......',
    '..***.',
    '...*..',
    '.*.#..',
    '..**##',
    '...*#.',
    '......',
  ]);
  check('unequal-odds touching groups (1-of-2 beside 1-of-3): refused',
    GuardianAngel.certifyEntry(unequalTouch.view, unequalTouch.at(3, 2)) === null
      && GuardianAngel.certifyEntry(unequalTouch.view, unequalTouch.at(4, 4)) === null);

  // Covered proven-safe observer distinguishing a 50/50 -> refused.
  const safeObs = makeBoard([
    '.*...',
    '.#...',
    '**#..',
    '.....',
  ]);
  check('covered proven-safe observer distinguishing a 50/50: refused',
    GuardianAngel.certifyEntry(safeObs.view, safeObs.at(1, 0)) === null
      && GuardianAngel.certifyEntry(safeObs.view, safeObs.at(1, 1)) === null);

  // Blind untouched sea ("Type 2"): corner 3 on a 10x10 board leaves 96 blind
  // squares with 17 mines. Protected on the first entry; after revealing a safe
  // square with a 1 inside it, subsequent clicks are ordinary risk.
  {
    const width = 10;
    const height = 10;
    const mines = new Array(width * height).fill(false);
    mines[1] = true; mines[10] = true; mines[11] = true;
    for (let i = 0; i < 17; i++) mines[20 + i * 4] = true;
    const revealed = new Array(width * height).fill(false);
    revealed[0] = true;
    const adjacent = mines.map((m, idx) => (m ? 0
      : GuardianAngel.neighbors(idx, width, height).filter((n) => mines[n]).length));
    const view = { width, height, mines: 20, revealed, adjacent };
    const cert = GuardianAngel.certifyEntry(view, 55);
    check('corner 3 large blind sea: certified as k-of-n sea without enumeration',
      cert !== null && cert.type === 'sea' && cert.cells.length === 96
        && cert.mineCount === 17 && cert.clearWays === 79 && cert.totalWays === 96);
    const redrawn = GuardianAngel.redrawEntry(cert, 20, mines, () => 0);
    check('corner 3 large blind sea: mined entry redrawn clear',
      validRedraw({ view }, redrawn, 20));
    const afterFirst = { ...view, revealed: revealed.slice(), adjacent: adjacent.slice() };
    afterFirst.revealed[55] = true;
    afterFirst.adjacent[55] = 1;
    check('corner 3 large blind sea: second click after revealing a 1 is not certified',
      GuardianAngel.certifyEntry(afterFirst, 99) === null);
  }

  // Disconnected walled-off blind sea islands sharing a fixed mine count:
  // two isolated 2-square untouched rooms behind proven mine walls, 2 mines total.
  {
    const twoSea = makeBoard([
      '**....**',
      '#*....*#',
      '**....**',
      '........',
    ]);
    const twoSeaCells = [twoSea.at(0, 0), twoSea.at(0, 1), twoSea.at(7, 0), twoSea.at(7, 1)];
    const cert = GuardianAngel.certifyEntry(twoSea.view, twoSeaCells[0]);
    const batch = GuardianAngel.certifyEntries(twoSea.view, twoSeaCells);
    check('disconnected blind sea islands: certified together as one k-of-n sea',
      cert !== null && cert.type === 'sea' && cert.cells.length === 4 && cert.mineCount === 2
        && cert.clearWays === 2 && cert.totalWays === 4
        && batch.size === 4 && twoSeaCells.every((c) => batch.get(c) === batch.get(twoSeaCells[0])));
    check('disconnected blind sea islands: mined entry redrawn clear',
      validRedraw(twoSea, GuardianAngel.redrawEntry(cert, twoSeaCells[0], twoSea.mines, () => 0), twoSeaCells[0]));

    // Same two sea islands, but a covered proven-safe square touches island 2:
    // global mine counting links the two islands, so neither qualifies.
    const twoSeaBlocked = makeBoard([
      '**....#*',
      '#*....**',
      '**....**',
      '........',
    ]);
    check('disconnected sea islands with proven-safe observer on one island: refused',
      GuardianAngel.certifyEntry(twoSeaBlocked.view, twoSeaBlocked.at(0, 0)) === null
        && GuardianAngel.certifyEntry(twoSeaBlocked.view, twoSeaBlocked.at(7, 0)) === null);

    // Blind sea coupled via global mine total to an uneven chain with unequal odds -> refused.
    const seaUnpinned = makeBoard([
      '#*...**#..',
      '#*...*#*..',
      '**...*..*.',
      '........*.',
    ]);
    check('blind sea coupled to unpinned frontier with unequal odds: refused',
      GuardianAngel.certifyEntry(seaUnpinned.view, seaUnpinned.at(0, 0)) === null
        && GuardianAngel.certifyEntry(seaUnpinned.view, seaUnpinned.at(7, 0)) === null);

    // Same shape with one more mine (3 mines across 3 sea + uneven 3-cell chain):
    // all 6 squares have exact 50% mine risk -> certified as one region.
    const seaSym = makeBoard([
      '**...**#..',
      '#*...*#*..',
      '**...*..*.',
      '........*.',
    ]);
    const symCert = GuardianAngel.certifyEntry(seaSym.view, seaSym.at(0, 0));
    check('symmetric sea + uneven chain coupled by mine total (all 50%): certified as one region',
      symCert !== null && symCert.type === 'region' && symCert.cells.length === 6
        && symCert.mineCount === 3 && symCert.clearWays === 1 && symCert.totalWays === 2);
    check('symmetric sea + uneven chain: mined entry redrawn clear',
      validRedraw(seaSym, GuardianAngel.redrawEntry(symCert, seaSym.at(0, 0), seaSym.mines, () => 0), seaSym.at(0, 0)));
  }
}

// 9. Equal-sized overlapping constraints can prove their one-sided cells.
{
  // Equal-size overlapping clues:
  //   shared + cell 3 = 3
  //   shared + cell 4 = 2
  // therefore cell 3 is mined and cell 4 is safe.
  const view = {
    width: 5,
    height: 1,
    mines: 3,
    revealed: [false, false, false, false, false],
    adjacent: [0, 0, 0, 0, 0],
  };
  const facts = GuardianAngel.proveFacts(view, [
    { covered: [0, 1, 2, 3], count: 3 },
    { covered: [0, 1, 2, 4], count: 2 },
  ]);
  check('overlap subtraction proves the one-sided mine', facts.get(3) === 1);
  check('overlap subtraction proves the one-sided safe', facts.get(4) === 2);
}

// 10. A forced fact that requires combining four constraints, rather than
// matching one local pattern, is found by all-consistent-layout search.
{
  const view = {
    width: 5,
    height: 1,
    mines: 2,
    revealed: [false, false, false, false, false],
    adjacent: [0, 0, 0, 0, 0],
  };
  const clues = [
    { covered: [0, 1, 2], count: 1 },
    { covered: [0, 3, 4], count: 1 },
    { covered: [1, 3], count: 1 },
    { covered: [2, 4], count: 1 },
  ];
  const local = GuardianAngel.proveFacts(view, clues, { global: false, exact: false });
  check('local count/subset rules alone do not find higher-order fact',
    !local.has(0));
  const numbers = GuardianAngel.proveFacts(view, clues, { global: false });
  check('every layout the numbers allow proves it without the mine total',
    numbers.get(0) === 2 && numbers.complete === true && numbers.method === 'all-number-layouts');
  const exact = GuardianAngel.proveFacts(view, clues);
  check('complete solver proves higher-order safe', exact.get(0) === 2);
  check('complete solver labels exhaustive result', exact.complete === true
    && exact.method === 'all-consistent-layouts');
}

// 10a. No work limit: a row of numbers between two covered rows, 119 wide,
// mines on the top row's every third square and the bottom row's next one.
// Every number sees 2 mines, so each third column is safe and every other
// column holds one mine, top or bottom: 2^80 + 2 layouts in one group of
// 160 squares. The search before 2026-11-02 listed layouts and stopped here
// at its 2,000,000-visit limit; the count finishes.
{
  const width = 119;
  const rows = [0, 1, 2].map((y) => Array.from({ length: width }, (_, x) =>
    (y === 1 ? '.' : (y === 0 ? x % 3 === 0 : x % 3 === 1) ? '*' : '#')).join(''));
  const strip = makeBoard(rows);
  const startedAt = Date.now();
  const facts = GuardianAngel.proveFacts(strip.view, GuardianAngel.rawClues(strip.view));
  const levels = GuardianAngel.proveLevels(strip.view, GuardianAngel.rawClues(strip.view));
  const elapsedMs = Date.now() - startedAt;
  const safeColumns = (cell) => cell % width % 3 === 2;
  check('a 160-square group with 2^80 + 2 layouts is proved completely',
    facts.complete === true && facts.method === 'all-consistent-layouts'
      && levels.facts.complete === true && levels.facts.size === facts.size);
  check('exactly every third column is proven, safe',
    facts.size === 78 && [...facts].every(([cell, fact]) => fact === 2 && safeColumns(cell)));
  check('the count takes under a second (' + elapsedMs + ' ms)', elapsedMs < 1000);
}

// GuardianAngel.proveLevels, every level in one pass, against each level's own
// proof: each fact at the first level whose proof proves it, and the facts,
// completeness, and method of the full proof.
function levelsInOnePassAgree(view, clues, proven = GuardianAngel.proveLevels(view, clues)) {
  const proofs = GuardianAngel.DEDUCTION_LEVELS.map((level) => GuardianAngel.proveFacts(view, clues, level.proof));
  const full = proofs[proofs.length - 1];
  const { facts, levelOf } = proven;
  if (facts.size !== full.size || levelOf.size !== full.size
    || facts.complete !== full.complete || facts.method !== full.method) return false;
  for (const [cell, fact] of full) {
    if (facts.get(cell) !== fact) return false;
    const first = proofs.findIndex((proof) => proof.has(cell));
    if (levelOf.get(cell) !== GuardianAngel.DEDUCTION_LEVELS[first].id) return false;
  }
  return true;
}

// 10b. Deduction levels: every fact at the first level that proves it, each
// level keeping every fact of the levels below it.
{
  const levelsOf = (board) => {
    const clues = GuardianAngel.rawClues(board.view);
    const proofs = GuardianAngel.DEDUCTION_LEVELS.map((level) => GuardianAngel.proveFacts(board.view, clues, level.proof));
    const nested = proofs.every((facts, i) => i === 0
      || [...proofs[i - 1]].every(([cell, fact]) => facts.get(cell) === fact))
      && levelsInOnePassAgree(board.view, clues);
    const levels = {};
    board.view.revealed.forEach((open, cell) => {
      if (open) return;
      const first = proofs.findIndex((facts) => facts.has(cell));
      levels[cell] = first === -1 ? null
        : (proofs[first].get(cell) === 1 ? 'mine ' : 'safe ') + GuardianAngel.DEDUCTION_LEVELS[first].id;
    });
    return { nested, levels };
  };
  check('deduction levels: counting, overlap, all numbers, mine total, in that order',
    GuardianAngel.DEDUCTION_LEVELS.map((level) => level.id).join() === 'counting,overlap,allNumbers,mineTotal');

  // A 1 touching one covered square; then a 1 touching that mine, one
  // number at a time.
  const one = levelsOf(makeBoard(['.*#', '...']));
  check('level 1: a 1 beside one covered square, then a 1 beside that mine',
    one.nested && JSON.stringify(one.levels) === JSON.stringify({ 1: 'mine counting', 2: 'safe counting' }));

  // The creator's example (2026-10-26): a 1 2 2 1 wall over zeros on a board
  // four wide resolves as open, mine, mine, open, and only two numbers
  // compared do it.
  const wall = levelsOf(makeBoard(['#**#', '....', '....']));
  check('level 2: the 1 2 2 1 wall',
    wall.nested && JSON.stringify(wall.levels)
      === JSON.stringify({ 0: 'safe overlap', 1: 'mine overlap', 2: 'mine overlap', 3: 'safe overlap' }));

  // 2 a 1 0     The 1 above (a + c = 1) and the 1 at the right (e + f = 1)
  // b c 2 1     each put one mine among the five covered squares of the
  // 2 d e f     middle 2: that is both its mines, so d is safe, which three
  //             numbers prove together and no pair does. Comparing the two
  // top numbers proves b; e and f stay unknown even with the mine total.
  const three = levelsOf(makeBoard(['.#..', '**..', '.#*#']));
  check('level 3: two 1s inside a 2',
    three.nested && JSON.stringify(three.levels) === JSON.stringify({ 1: 'safe allNumbers', 4: 'mine overlap',
      5: 'mine allNumbers', 9: 'safe allNumbers', 10: null, 11: null }));

  // 0 0 1 2 a   Counting proves the mine between the 1s; each 2 then needs
  // 0 0 1 * b   one more: b alone, or a and c both. The board's 2 mines
  // 0 0 1 2 c   allow only b.
  const totalBoard = makeBoard(['....#', '...**', '....#']);
  const total = levelsOf(totalBoard);
  check('level 4: the mine total chooses between one mine and two',
    total.nested && JSON.stringify(total.levels) === JSON.stringify({ 4: 'safe mineTotal', 8: 'mine counting',
      9: 'mine mineTotal', 14: 'safe mineTotal' }));
  // A proof without the mine total does not replace the full proof a click
  // asks for again.
  const clues = GuardianAngel.rawClues(totalBoard.view);
  const full = GuardianAngel.proveFacts(totalBoard.view, clues);
  GuardianAngel.proveFacts(totalBoard.view, clues, { global: false });
  check('the full proof stays cached past a proof without the mine total',
    GuardianAngel.proveFacts(totalBoard.view, clues) === full && full.get(9) === 1);
}

// 11. Random small constraint systems agree with full brute force.
{
  let state = 0x5eed1234;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  let matched = true;
  for (let trial = 0; trial < 100 && matched; trial++) {
    const size = 8;
    const witness = Array.from({ length: size }, () => random() < 0.35);
    if (!witness.some(Boolean)) witness[0] = true;
    const clues = [];
    for (let c = 0; c < 5; c++) {
      const covered = [];
      for (let cell = 0; cell < size; cell++) {
        if (random() < 0.45) covered.push(cell);
      }
      if (covered.length < 2) covered.push(c % size, (c + 3) % size);
      const unique = [...new Set(covered)];
      clues.push({
        covered: unique,
        count: unique.filter((cell) => witness[cell]).length,
      });
    }
    const mineCount = witness.filter(Boolean).length;
    const models = [];
    const numberModels = [];
    for (let mask = 0; mask < (1 << size); mask++) {
      let mines = 0;
      for (let cell = 0; cell < size; cell++) mines += (mask >> cell) & 1;
      if (clues.every((clue) => clue.covered.reduce(
        (sum, cell) => sum + ((mask >> cell) & 1), 0) === clue.count)) {
        numberModels.push(mask);
        if (mines === mineCount) models.push(mask);
      }
    }
    const view = {
      width: size,
      height: 1,
      mines: mineCount,
      revealed: new Array(size).fill(false),
      adjacent: new Array(size).fill(0),
    };
    const facts = GuardianAngel.proveFacts(view, clues);
    const numberFacts = GuardianAngel.proveFacts(view, clues, { global: false });
    if (!facts.complete || !numberFacts.complete || models.length === 0) matched = false;
    const factIn = (layouts, cell) => (layouts.every((mask) => ((mask >> cell) & 1) === 1) ? 1
      : layouts.every((mask) => ((mask >> cell) & 1) === 0) ? 2 : undefined);
    for (let cell = 0; cell < size && matched; cell++) {
      if (facts.get(cell) !== factIn(models, cell)) matched = false;
      if (numberFacts.get(cell) !== factIn(numberModels, cell)) matched = false;
    }
    if (!levelsInOnePassAgree(view, clues)) matched = false;
  }
  check('exact facts, with and without the mine total and every level in one pass, match brute force on random constraint systems', matched);
}

// 11b. Stuck positions on random small boards, against brute force over
// every layout the view allows. Each board opens one safe cell, opens every
// proven-safe cell until none is left, is checked there, then opens one more
// safe cell as a lucky guess and goes on. For every certificate: its family
// holds in every layout, every family member can replace the group in every
// layout, no covered cell outside the group that could still be opened sees
// the members differently, and the redraw of a mined entry is a valid layout
// with the entry clear.
{
  let state = 0x20261021;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const pick = ([low, high]) => low + Math.floor(random() * (high - low + 1));
  const subsets = (cells, k) => {
    if (k === 0) return [[]];
    if (cells.length < k) return [];
    const [first, ...rest] = cells;
    return [...subsets(rest, k - 1).map((tail) => [first, ...tail]), ...subsets(rest, k)];
  };
  const members = (certificate) => {
    if (certificate.type === 'complement') {
      return [certificate.partitionA, certificate.partitionB].map((mined) => new Set(mined));
    }
    if (certificate.type === 'compound') {
      let acc = [new Set()];
      for (const factor of certificate.factors) {
        const next = [];
        const factorMembers = members(factor);
        for (const base of acc) {
          for (const fm of factorMembers) {
            const merged = new Set(base);
            for (const cell of fm) merged.add(cell);
            next.push(merged);
          }
        }
        acc = next;
      }
      return acc;
    }
    if (certificate.type === 'region') {
      return subsets(certificate.cells, certificate.mineCount)
        .map((mined) => new Set(mined))
        .filter((mined) => certificate.components.every((part) =>
          part.clues.every((clue) =>
            clue.covered.filter((cell) => mined.has(cell)).length === clue.count)));
    }
    return subsets(certificate.cells, certificate.mineCount).map((mined) => new Set(mined));
  };
  let failure = null;
  let positions = 0;
  let certified = 0;
  let partOfComponent = 0;
  let seaCompleted = 0;
  let compoundCount = 0;
  let regionCount = 0;
  let zeroCertifiedEqualOdds = 0;
  const checkPosition = (label, view, structure) => {
    const { width, height, revealed, adjacent } = view;
    const neighbors = (cell) => GuardianAngel.neighbors(cell, width, height);
    const covered = [];
    for (let cell = 0; cell < revealed.length; cell++) if (!revealed[cell]) covered.push(cell);
    if (covered.length > 14) return;
    positions++;
    const consistent = (layout) => layout.filter(Boolean).length === view.mines
      && revealed.every((open, cell) => !open || (!layout[cell]
        && neighbors(cell).filter((n) => layout[n]).length === adjacent[cell]));
    const layouts = [];
    for (let mask = 0; mask < (1 << covered.length); mask++) {
      const layout = new Array(revealed.length).fill(false);
      covered.forEach((cell, bit) => { layout[cell] = ((mask >> bit) & 1) === 1; });
      if (consistent(layout)) layouts.push(layout);
    }
    const certMap = GuardianAngel.certifyEntries(view, covered);
    const unproven = covered.filter((cell) =>
      layouts.some((layout) => layout[cell]) && layouts.some((layout) => !layout[cell]));
    if (unproven.length >= 2 && certMap.size === 0) {
      const counts = unproven.map((cell) => layouts.filter((layout) => layout[cell]).length);
      if (counts.every((count) => count === counts[0])) zeroCertifiedEqualOdds++;
    }
    const seen = new Set();
    for (const [entry, certificate] of certMap) {
      if (!layouts.some((layout) => layout[entry]) || !layouts.some((layout) => !layout[entry])) {
        failure = label + ': certified a proven cell ' + entry;
        return;
      }
      const minedLayouts = layouts.filter((layout) => layout[entry]).length;
      if (minedLayouts * certificate.totalWays !== (certificate.totalWays - certificate.clearWays) * layouts.length) {
        failure = label + ': wrong mine odds on ' + entry;
        return;
      }
      for (const layout of layouts.filter((candidate) => candidate[entry])) {
        const redrawn = GuardianAngel.redrawEntry(certificate, entry, layout, random);
        if (!validRedraw({ view }, redrawn, entry)) {
          failure = label + ': invalid redraw of entry ' + entry;
        }
        for (let c = 0; c < layout.length; c++) {
          if (!certificate.cells.includes(c) && redrawn[c] !== layout[c]) {
            failure = label + ': redraw changed outside cell ' + c;
          }
        }
      }
      if (seen.has(certificate)) continue;
      seen.add(certificate);
      certified++;
      const component = structure.components[structure.componentOfCell.get(entry)];
      if (component !== undefined && component.cells.length > certificate.cells.length) partOfComponent++;
      if (certificate.type === 'complement' && certificate.cells.some((cell) => structure.seaSet.has(cell))) seaCompleted++;
      if (certificate.type === 'compound') compoundCount++;
      if (certificate.type === 'region') regionCount++;
      const family = members(certificate);
      const inFamily = (layout) => family.some((mined) => certificate.cells.every((cell) => layout[cell] === mined.has(cell)));
      if (!layouts.every(inFamily)) failure = label + ': a layout outside the ' + certificate.type + ' family';
      for (const layout of layouts) {
        for (const mined of family) {
          const swapped = layout.slice();
          for (const cell of certificate.cells) swapped[cell] = mined.has(cell);
          if (!consistent(swapped)) failure = label + ': a ' + certificate.type + ' member not possible';
        }
      }
      for (const observer of covered) {
        if (certificate.cells.includes(observer) || layouts.every((layout) => layout[observer])) continue;
        const counts = new Set(family.map((mined) => neighbors(observer).filter((n) => mined.has(n)).length));
        if (counts.size > 1) failure = label + ': cell ' + observer + ' could tell the group apart';
      }
    }
  };
  for (let board = 0; board < 800 && failure === null; board++) {
    const width = pick([5, 6]);
    const height = pick([5, 6]);
    const size = width * height;
    const mineTotal = pick([5, 8]);
    const mines = new Array(size).fill(false);
    for (let placed = 0; placed < mineTotal;) {
      const cell = Math.floor(random() * size);
      if (!mines[cell]) { mines[cell] = true; placed++; }
    }
    const neighbors = (cell) => GuardianAngel.neighbors(cell, width, height);
    const adjacent = mines.map((mine, cell) => (mine ? 0 : neighbors(cell).filter((n) => mines[n]).length));
    const revealed = new Array(size).fill(false);
    const open = (start) => {
      const stack = [start];
      while (stack.length > 0) {
        const cell = stack.pop();
        if (revealed[cell]) continue;
        revealed[cell] = true;
        if (adjacent[cell] === 0) stack.push(...neighbors(cell).filter((n) => !revealed[n]));
      }
    };
    const safe = [];
    for (let cell = 0; cell < size; cell++) if (!mines[cell]) safe.push(cell);
    open(safe[Math.floor(random() * safe.length)]);
    while (failure === null) {
      const view = { width, height, mines: mineTotal, revealed: revealed.slice(), adjacent };
      const structure = GuardianAngel.buildStructure(view);
      const provenSafe = [...structure.facts].filter(([cell, status]) => status === 2 && !revealed[cell]);
      if (provenSafe.length > 0) {
        for (const [cell] of provenSafe) open(cell);
        continue;
      }
      const unopened = safe.filter((cell) => !revealed[cell]);
      if (unopened.length === 0) break;
      checkPosition('board ' + board, view, structure);
      open(unopened[Math.floor(random() * unopened.length)]);
    }
  }
  check('stuck positions: every certificate holds against brute force' + (failure ? ' (' + failure + ')' : ''),
    failure === null);
  check('stuck positions: certificates found (' + certified + ' in ' + positions + ' positions)',
    certified >= 200);
  check('stuck positions: groups inside larger components certified (' + partOfComponent + ')',
    partOfComponent >= 15);
  check('stuck positions: uneven chains completed by the squares no number touches certified ('
    + seaCompleted + ')', seaCompleted >= 10);
  check('stuck positions: compound and DP-region certificates exercised ('
    + compoundCount + ' compound, ' + regionCount + ' region)', compoundCount >= 1 && regionCount >= 1);
  check('stuck positions: zero all-equal-odds positions missed (' + zeroCertifiedEqualOdds + ')',
    zeroCertifiedEqualOdds === 0);
}

// 11c. A proof as the game's end proves each board, resumed from the game's
// previous position (proveLevels' `earlier`) and reading back the groups
// the game already counted (`groupCounts`), equals every level's own proof
// of the whole board: the same facts, each at the first level that proves
// it. Random games open one safe square at a time, with every proven-safe
// square opened in turn.
{
  let state = 0x20261103;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  let positions = 0;
  let resumed = 0;
  let reused = 0;
  let failure = null;
  for (let board = 0; board < 300 && failure === null; board++) {
    const width = 6 + Math.floor(random() * 5);
    const height = 6 + Math.floor(random() * 5);
    const size = width * height;
    const mineTotal = Math.round(size * (0.12 + random() * 0.08));
    const mines = new Array(size).fill(false);
    for (let placed = 0; placed < mineTotal;) {
      const cell = Math.floor(random() * size);
      if (!mines[cell]) { mines[cell] = true; placed++; }
    }
    const neighbors = (cell) => GuardianAngel.neighbors(cell, width, height);
    const adjacent = mines.map((mine, cell) => (mine ? 0 : neighbors(cell).filter((n) => mines[n]).length));
    const revealed = new Array(size).fill(false);
    const open = (start) => {
      const stack = [start];
      while (stack.length > 0) {
        const cell = stack.pop();
        if (revealed[cell]) continue;
        revealed[cell] = true;
        if (adjacent[cell] === 0) stack.push(...neighbors(cell).filter((n) => !revealed[n]));
      }
    };
    const safe = [];
    for (let cell = 0; cell < size; cell++) if (!mines[cell]) safe.push(cell);
    open(safe[Math.floor(random() * safe.length)]);
    const groupCounts = new Map();
    const read = groupCounts.get.bind(groupCounts);
    groupCounts.get = (key) => {
      const counted = read(key);
      if (counted !== undefined) reused++;
      return counted;
    };
    let earlier;
    while (failure === null) {
      const view = { width, height, mines: mineTotal, revealed: revealed.slice(), adjacent };
      const clues = GuardianAngel.rawClues(view);
      if (earlier !== undefined) resumed++;
      const proven = GuardianAngel.proveLevels(view, clues, earlier, groupCounts);
      if (!levelsInOnePassAgree(view, clues, proven)) failure = 'board ' + board + ' position ' + positions;
      positions++;
      earlier = proven;
      const unopened = safe.filter((cell) => !revealed[cell]);
      if (unopened.length === 0) break;
      const provenSafe = unopened.filter((cell) => proven.facts.get(cell) === 2);
      open((provenSafe.length > 0 ? provenSafe : unopened)[Math.floor(random() * (provenSafe.length || unopened.length))]);
    }
  }
  check('a resumed proof reading back the game\'s counted groups equals every level\'s own proof ('
    + resumed + ' of ' + positions + ' positions resumed, ' + reused + ' groups read back)'
    + (failure ? ' (' + failure + ')' : ''), failure === null && resumed >= 2000 && reused >= 2000);
}

// 12. Chords categorically bypass Guardian Angel in the game integration. This is
// an origin rule, not something the pure cell certifier can infer.
{
  const source = require('./game-source.js').source;
  const chordBody = source.slice(
    source.indexOf('function chord('), source.indexOf('function checkWin('));
  check('chord integration: never calls Guardian Angel', !chordBody.includes('attemptGuardianAngel'));
  check('direct reveal integration: calls Guardian Angel before mine test',
    source.indexOf('attemptGuardianAngel(index)') < source.indexOf('if (cell.mine)', source.indexOf('function revealCell(')));
}

console.log(failures === 0 ? '\nall tests passed' : '\n' + failures + ' FAILURES');
process.exit(failures === 0 ? 0 : 1);
