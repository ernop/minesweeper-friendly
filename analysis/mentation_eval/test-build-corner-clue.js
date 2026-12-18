#!/usr/bin/env node
// Unit tests for build-corner-clue.js on hand-built synthetic boards and traces.
// Never reads real player data.
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const { BOARDS } = require('./build-steps.js');
const cc = require('./build-corner-clue.js');
const TrainingCore = require(path.join(__dirname, '..', '..', 'training-core.js'));

const deps = cc.REPLAY_DEPS;
const MODE = '9x9/10@standard';
const BOARD = BOARDS[MODE];
const W = BOARD.width;
const C = cc.cornerCells(W);

function makeCells(mines) {
  const mineSet = new Set(mines);
  assert.strictEqual(mineSet.size, BOARD.mines, `expected ${BOARD.mines} mines`);
  return Array.from({ length: W * BOARD.height }, (_, i) => ({ mine: mineSet.has(i) }));
}

// Build a valid 9x9/10 mine layout whose top-left 4 reveals (A1, A2, A3, B3)
// show A1=1, A2=1 and the requested (a3, b3) pair from {1/1, 1/2, 2/2, 2/3}.
function layoutForPair(pair) {
  // B1=(1,0)=1, B2=(1,1)=W+1, A4=(0,3)=3W, B4=(1,3)=3W+1, C2=(2,1)=W+2.
  const b2 = W + 1;
  const a4 = 3 * W;
  const c2 = W + 2;
  const far = [80, 79, 78, 77, 76, 75, 74, 73, 72];
  if (pair === '1/1') return makeCells([b2, ...far]);
  if (pair === '1/2') return makeCells([b2, c2, ...far.slice(0, 8)]);
  if (pair === '2/2') return makeCells([b2, a4, ...far.slice(0, 8)]);
  if (pair === '2/3') return makeCells([b2, a4, c2, ...far.slice(0, 7)]);
  throw new Error(`unsupported pair ${pair}`);
}

function makeReveal(tDown, tUp, idx) {
  return [
    { t: tDown, kind: 'ldown', x: 10, y: 10, index: idx },
    { t: tUp, kind: 'lup', x: 10, y: 10, index: idx },
  ];
}

// Build a synthetic trace that plays A1, A2, A3, B3, then extraEvents, and ends
// by hitting a mine at mineIdx (loss) so TrainingCore.replay returns 'replayed'.
function makeTrace(mines, extraEvents, mineIdx, endedAt = 1700000000000) {
  const events = [
    { t: 0, kind: 'layout', left: 0, top: 0, width: 180, height: 180, boardWidth: W, boardHeight: BOARD.height },
    ...makeReveal(100, 140, C.a1),
    ...makeReveal(300, 340, C.a2),
    ...makeReveal(500, 540, C.a3),
    ...makeReveal(720, 760, C.b3),
    ...extraEvents,
    ...makeReveal(2000, 2040, mineIdx),
  ];
  return {
    mode: MODE,
    endedAt,
    outcome: 'loss',
    guardianAngelEnabled: true,
    finalBoard: { cells: mines, hitIndices: [mineIdx] },
    sampleT: [0],
    sampleX: [10],
    sampleY: [10],
    events,
  };
}

function testTargetPairsAndProofs() {
  for (const pair of ['1/1', '1/2', '2/2', '2/3']) {
    const [a3, b3] = pair.split('/').map(Number);
    const cells = layoutForPair(pair);
    const hitMine = 80;
    // Move 5 = C1 reveal (survives), move 6 = C2 reveal (survives on 1/1 & 2/2; hits mine on 1/2 & 2/3 if c2 is mine).
    const move6Idx = pair === '1/2' || pair === '2/3' ? C.c3 : C.c2;
    const tr = makeTrace(cells, [
      ...makeReveal(1020, 1060, C.c1),
      ...makeReveal(1350, 1390, move6Idx),
    ], hitMine);
    const res = cc.extractCornerGame(tr, BOARD, deps);
    assert.strictEqual(res.status, 'matched');
    const r = res.record;
    assert.strictEqual(r.a1, 1);
    assert.strictEqual(r.a2, 1);
    assert.strictEqual(r.a3, a3);
    assert.strictEqual(r.b3, b3);
    assert.strictEqual(r.pair, pair);
    assert.strictEqual(r.isC1Reveal, true);
    assert.strictEqual(r.isC234Reveal, false);
    assert.strictEqual(r.isProvenSafeReveal, false);
    assert.strictEqual(r.move5Survived, true);
    assert.strictEqual(r.move6PlaysC234, true);
    assert.strictEqual(r.gapMs, 300); // 1020 - 720
    assert.strictEqual(r.preGapMs, 220); // 720 - 500
    assert.strictEqual(r.triggerGapMs, 300); // 1060 - 760
    assert.strictEqual(r.revealToPressMs, 260); // 1020 - 760
    assert.strictEqual(r.noopsInPrefix, 0);
    assert.strictEqual(r.noopsBefore5, 0);
    if (pair === '1/1' || pair === '2/2') {
      assert.deepStrictEqual(r.provenSafe, [C.c2, C.c3, C.c4].sort((u, v) => u - v));
    } else {
      assert.deepStrictEqual(r.provenSafe, []);
    }
    assert.deepStrictEqual(r.provenMine, []);
  }
}

function testProvenSafeMove5AndLossOnMove5() {
  // Move 5 opens C2 on 1/1 -> proven safe reveal.
  const cells11 = layoutForPair('1/1');
  const trSafe = makeTrace(cells11, makeReveal(1100, 1140, C.c2), 80);
  const rSafe = cc.extractCornerGame(trSafe, BOARD, deps).record;
  assert.strictEqual(rSafe.isC1Reveal, false);
  assert.strictEqual(rSafe.isC234Reveal, true);
  assert.strictEqual(rSafe.isProvenSafeReveal, true);
  assert.strictEqual(rSafe.move5Survived, true);

  // Move 5 opens C2 on 1/2 -> C2 is a mine! Ends on move 5 -> isC234Reveal true, isProvenSafeReveal false, move5Survived false.
  const cells12 = layoutForPair('1/2');
  const trMine = {
    mode: MODE,
    endedAt: 1700000000001,
    outcome: 'loss',
    guardianAngelEnabled: true,
    finalBoard: { cells: cells12, hitIndices: [C.c2] },
    sampleT: [0],
    sampleX: [10],
    sampleY: [10],
    events: [
      { t: 0, kind: 'layout', left: 0, top: 0, width: 180, height: 180, boardWidth: W, boardHeight: BOARD.height },
      ...makeReveal(100, 140, C.a1),
      ...makeReveal(300, 340, C.a2),
      ...makeReveal(500, 540, C.a3),
      ...makeReveal(720, 760, C.b3),
      ...makeReveal(980, 1020, C.c2),
    ],
  };
  const rMine = cc.extractCornerGame(trMine, BOARD, deps).record;
  assert.strictEqual(rMine.isC234Reveal, true);
  assert.strictEqual(rMine.isProvenSafeReveal, false);
  assert.strictEqual(rMine.move5Survived, false);
  assert.strictEqual(rMine.move6Kind, null);
  assert.strictEqual(rMine.gapMs, 260);
}

function testRejectsFlagInPrefixAndZeroCascadeAndMissingLdown() {
  // Flag placed between A2 and A3 changes the board state -> other-prefix.
  const cells11 = layoutForPair('1/1');
  const trFlag = {
    mode: MODE,
    endedAt: 1700000000002,
    outcome: 'loss',
    guardianAngelEnabled: true,
    finalBoard: { cells: cells11, hitIndices: [80] },
    sampleT: [0],
    sampleX: [10],
    sampleY: [10],
    events: [
      { t: 0, kind: 'layout', left: 0, top: 0, width: 180, height: 180, boardWidth: W, boardHeight: BOARD.height },
      ...makeReveal(100, 140, C.a1),
      ...makeReveal(300, 340, C.a2),
      { t: 400, kind: 'rdown', x: 10, y: 10, index: W + 1 },
      ...makeReveal(500, 540, C.a3),
      ...makeReveal(720, 760, C.b3),
      ...makeReveal(1000, 1040, C.c1),
      ...makeReveal(1200, 1240, 80),
    ],
  };
  assert.strictEqual(cc.extractCornerGame(trFlag, BOARD, deps).status, 'other-prefix');

  // Left-click noop between B3 and move 5 consumes its own ldown, so a move 5
  // missing its ldown still gets null gapMs rather than borrowing the noop's press.
  const trNoLdown = makeTrace(cells11, [
    { t: 810, kind: 'ldown', x: 10, y: 10, index: C.a1 },
    { t: 830, kind: 'lup', x: 10, y: 10, index: C.a1 }, // noop-missing-flag on open 1
    { t: 1060, kind: 'lup', x: 10, y: 10, index: C.c1 }, // missing ldown!
  ], 80);
  const rNoLdown = cc.extractCornerGame(trNoLdown, BOARD, deps).record;
  assert.strictEqual(rNoLdown.noopsBefore5, 1);
  assert.strictEqual(rNoLdown.gapMs, null);
  assert.strictEqual(rNoLdown.revealToPressMs, null);
  assert.strictEqual(rNoLdown.triggerGapMs, 300);

  // Capture v5 left-release-unseen clears a prior ldown so a later lup without
  // its own ldown gets null gapMs.
  const trUnseen = makeTrace(cells11, [
    { t: 810, kind: 'ldown', x: 10, y: 10, index: C.c1 },
    { t: 850, kind: 'left-release-unseen' },
    { t: 1060, kind: 'lup', x: 10, y: 10, index: C.c1 },
  ], 80);
  const rUnseen = cc.extractCornerGame(trUnseen, BOARD, deps).record;
  assert.strictEqual(rUnseen.gapMs, null);
  // Capture v8 left-release-refused (Scan shield) clears it the same way.
  const trRefused = makeTrace(cells11, [
    { t: 810, kind: 'ldown', x: 10, y: 10, index: C.c1 },
    { t: 850, kind: 'left-release-refused', x: 10, y: 10, index: C.c1 },
    { t: 1060, kind: 'lup', x: 10, y: 10, index: C.c1 },
  ], 80);
  assert.strictEqual(cc.extractCornerGame(trRefused, BOARD, deps).record.gapMs, null);

  // A1 = A2 = 2 (mines on B1 and B2): the prefix is reached, the digits differ.
  const cells22 = makeCells([1, W + 1, 80, 79, 78, 77, 76, 75, 74, 73]);
  assert.strictEqual(cc.extractCornerGame(makeTrace(cells22, makeReveal(1000, 1040, C.c1), 80), BOARD, deps).status,
    'other-digits');

  // A release recorded before its press is a broken trace, never a gap.
  const trBackwards = makeTrace(cells11, [
    { t: 1000, kind: 'ldown', x: 10, y: 10, index: C.c1 },
    { t: 990, kind: 'lup', x: 10, y: 10, index: C.c1 },
  ], 80);
  assert.throws(() => cc.extractCornerGame(trBackwards, BOARD, deps), /precedes its press/);

  // Traces stored before 2026-11-23 name the Guardian Angel setting
  // justiceEnabled; Guardian Angel was on in every stored Standard game.
  const { guardianAngelEnabled, ...newFormat } = makeTrace(cells11, makeReveal(1000, 1040, C.c1), 80);
  assert.strictEqual(guardianAngelEnabled, true);
  assert.strictEqual(cc.extractCornerGame({ ...newFormat, justiceEnabled: true }, BOARD, deps).status, 'matched');
}

function testRightPressTiming() {
  const cells11 = layoutForPair('1/1');
  // A flag timed from its own right press, even when rdown came at release
  // (the context-menu event before 2026-09-26).
  const trRelease = makeTrace(cells11, [
    { t: 1000, kind: 'right-button-down', x: 10, y: 10, index: C.c1 },
    { t: 1080, kind: 'right-button-up', x: 10, y: 10, index: C.c1 },
    { t: 1080, kind: 'rdown', x: 10, y: 10, index: C.c1 },
  ], 80);
  const rRelease = cc.extractCornerGame(trRelease, BOARD, deps).record;
  assert.strictEqual(rRelease.move5Kind, 'flag');
  assert.strictEqual(rRelease.gapMs, 280); // 1000 - 720
  assert.strictEqual(rRelease.revealToPressMs, 240); // 1000 - 760
  assert.strictEqual(rRelease.triggerGapMs, 320); // 1080 - 760

  // No recorded right press: no press time, never the rdown time.
  const trNoPress = makeTrace(cells11, [{ t: 1000, kind: 'rdown', x: 10, y: 10, index: C.c1 }], 80);
  const rNoPress = cc.extractCornerGame(trNoPress, BOARD, deps).record;
  assert.strictEqual(rNoPress.move5Kind, 'flag');
  assert.strictEqual(rNoPress.gapMs, null);
  assert.strictEqual(rNoPress.revealToPressMs, null);

  // A both-button chord's right press is consumed by its own rdown, so a
  // later flag without a press of its own does not borrow it.
  const trChord = makeTrace(cells11, [
    { t: 900, kind: 'right-button-down', x: 10, y: 10, index: C.a1 },
    { t: 900, kind: 'rdown', x: 10, y: 10, index: C.a1, chordGesture: true },
    { t: 1000, kind: 'rdown', x: 10, y: 10, index: C.c1 },
  ], 80);
  assert.strictEqual(cc.extractCornerGame(trChord, BOARD, deps).record.gapMs, null);
}

function testNoopParityPerStep() {
  // Move 5 opens C1, then a click on open A1 does nothing, then the loss.
  const trace = makeTrace(layoutForPair('1/1'), [
    ...makeReveal(1000, 1040, C.c1),
    ...makeReveal(1500, 1540, C.a1),
  ], 80);
  assert.strictEqual(cc.extractCornerGame(trace, BOARD, deps).status, 'matched');
  // Two opposite misclassifications after move 5 keep the count of moves and
  // the fifth move unchanged; the per-step check still stops.
  const replay = TrainingCore.replay;
  TrainingCore.replay = (...args) => {
    const result = replay(...args);
    result.steps[5] = { ...result.steps[5], kind: 'reveal' };
    result.steps[6] = { ...result.steps[6], kind: 'noop-blank' };
    return result;
  };
  try {
    assert.throws(() => cc.extractCornerGame(trace, BOARD, deps), /input 5 \(reveal\) noop classification disagrees/);
  } finally {
    TrainingCore.replay = replay;
  }
}

async function testBuildDatasetEndToEnd() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'corner-clue-test-'));
  try {
    const t1 = makeTrace(layoutForPair('1/1'), makeReveal(1000, 1040, C.c2), 80, 1700000001000);
    const t2 = makeTrace(layoutForPair('1/2'), makeReveal(1000, 1040, C.c1), 80, 1700000002000);
    const t3 = { ...t1, mode: '9x9/10@mine-marking', endedAt: 1700000003000 };
    // A nested "mode" key serialized before the trace's own: still read as Standard.
    const t4 = { note: { mode: 'other' }, ...makeTrace(layoutForPair('2/2'), makeReveal(1000, 1040, C.c1), 80, 1700000004000) };
    fs.writeFileSync(
      path.join(tmp, 'traces.jsonl.gz'),
      zlib.gzipSync([t1, t2, t3, t4].map((t) => JSON.stringify(t)).join('\n') + '\n'),
    );
    const meta = await cc.buildDataset(tmp);
    assert.strictEqual(meta.standardTraces, 3);
    assert.strictEqual(meta.matched, 3);
    assert.deepStrictEqual(meta.pairCounts, { '1/1': 1, '1/2': 1, '2/2': 1 });
    const lines = zlib.gunzipSync(fs.readFileSync(path.join(tmp, 'corner-clue.jsonl.gz'))).toString('utf8').trim().split('\n');
    assert.strictEqual(lines.length, 3);
  } finally {
    fs.rmSync(tmp, { recursive: true });
  }
}

async function main() {
  testTargetPairsAndProofs();
  testProvenSafeMove5AndLossOnMove5();
  testRejectsFlagInPrefixAndZeroCascadeAndMissingLdown();
  testRightPressTiming();
  testNoopParityPerStep();
  await testBuildDatasetEndToEnd();
  console.log('test-build-corner-clue: ok');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
