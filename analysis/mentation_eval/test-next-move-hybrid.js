'use strict';
// Known answers for next-move-hybrid.js on a hand-made two-move game, each
// worked out from the Python definition (optional_jumps.build_context_features,
// jump_landing.build_jump_landing_features, two_stage_jumps'
// combination); next_move_hybrid_check.py checks it on real games.
const assert = require('assert');
const path = require('path');
const NextMove = require(path.join(__dirname, '..', '..', 'next-move.js'));
const Hybrid = require('./next-move-hybrid.js');

const board = { width: 9, height: 9, mines: 10 };
const cand = (index, kind, age, level, extra) => [index, kind, age, level, extra, 0, 0, 0];
// Move 1 from (0,0): (1,0) local; (4,4) and (8,8) jumps. Move 2 from (1,0): (2,0) a local chord; (4,4) a jump.
// Move 3 from (4,4), itself a jump: (6,4) local at distance 2, (8,4) a jump in its cluster, and (3,0) a
// jump 2 squares from move 1's square (1,0).
const rows = [
  { k: 1, remSafe: 70, prevIndex: 0, prevKind: 0, index: 1, opened: 5, gapMs: 400, prevOpenedZeros: 1, noopsBefore: 0,
    target: 0, cands: [cand(1, 0, 0, 0, 0), cand(40, 0, 2, 1, 0), cand(80, 1, 0, 0, 0)] },
  { k: 2, remSafe: 69, prevIndex: 1, prevKind: 0, index: 40, opened: 1, gapMs: 250, prevOpenedZeros: 0, noopsBefore: 0,
    target: 1, cands: [cand(2, 2, 0, 0, 3), cand(40, 0, 3, 1, 0)] },
  { k: 3, remSafe: 68, prevIndex: 40, prevKind: 0, index: 42, opened: 1, gapMs: 300, prevOpenedZeros: 0, noopsBefore: 0,
    target: 0, cands: [cand(42, 0, 1, 0, 0), cand(44, 0, 1, 0, 0), cand(3, 0, 1, 0, 0)] },
];
const pos = NextMove.positions([rows], board);
const h = Hybrid.hybridMatrix([rows], pos, board);
const base = pos.featureCount;
const f = Math.fround;
const row = (c) => {
  const out = new Array(Hybrid.GATE_COLUMNS + Hybrid.LANDING_COLUMNS).fill(0);
  for (let j = h.full.indptr[c]; j < h.full.indptr[c + 1]; j++) if (h.full.col[j] >= base) out[h.full.col[j] - base] = h.full.val[j];
  return out;
};

assert.deepStrictEqual(Array.from(h.isJump), [0, 1, 1, 0, 1, 0, 1, 1]);
assert.deepStrictEqual([Array.from(h.hasLocal), Array.from(h.hasFar)], [[1, 1, 1], [1, 1, 1]]);
// Base columns are copied unchanged.
for (let c = 0; c < pos.candidateCount; c++) {
  const baseHere = [];
  for (let j = h.full.indptr[c]; j < h.full.indptr[c + 1]; j++) if (h.full.col[j] < base) baseHere.push([h.full.col[j], h.full.val[j]]);
  const want = [];
  for (let j = pos.indptr[c]; j < pos.indptr[c + 1]; j++) want.push([pos.col[j], pos.val[j]]);
  assert.deepStrictEqual(baseHere, want);
}
// A local candidate has no gate or landing value.
assert.deepStrictEqual(row(0), new Array(53).fill(0));

// Move 1, jump (4,4): context (first scored move, opened a zero, no previous gap,
// one local fresh unproven reveal, two jumps, one fresh and one counting), then landing.
const gate1 = [0, 0, 0, 0, 1, 0, 0, 1, 0, 1, 1 - 70 / 71, Math.log1p(1), 0, 0, 1, 0, 0, 0, Math.log1p(2), 1, 0, 1].map(f);
const land44 = [1, 0, 0, 0, 0, 0, Math.log1p(2), 1, 0, 0, 0, 0, // nearest jump; age 2; proven beyond counting
  0, Math.log1p(1), 1, 0, 0, 1, 0, 0, 0, // own one-square cluster, away from the last move; area never visited
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1].map(f); // no sweep yet; board centre; right and down
assert.deepStrictEqual(row(1), gate1.concat(land44));
// Move 1, jump (8,8): 4 squares farther than the nearest jump, fresh flag, on the corner.
const land88 = row(2).slice(22);
assert.deepStrictEqual(land88.slice(0, 8), [0, Math.log1p(4), Math.log1p(Math.hypot(8, 8) - Math.hypot(4, 4)), 1, 1, 1, 0, 0].map(f));
assert.deepStrictEqual(land88.slice(24, 31), [0.5, 0.5, 0.25, Math.hypot(0.5, 0.5), 1, 1, 1].map(f));

// Move 2, jump (4,4) from (1,0): previous move opened 5 with a 400 ms gap; one local
// fresh chord; the 1-move sweep (0,0) -> (1,0) points along x, so cos = 3/5.
const gate2 = [0, 0, 0, 0, 0, 1, 0, 0, Math.log(0.4), 0, 1 - 69 / 71, Math.log1p(1), 0, 1, 1, 0, 0, 0, Math.log1p(1), 0, 0, 0].map(f);
const r2 = row(4);
assert.deepStrictEqual(r2.slice(0, 22), gate2);
assert.deepStrictEqual(r2.slice(22 + 21, 22 + 24), [0.6, 1, 0].map(f));
// Its only jump is the freshest (age 3, not 0), and its area was never visited.
assert.deepStrictEqual([r2[22 + 3], r2[22 + 4], r2[22 + 6], r2[22 + 17]], [1, 0, Math.log1p(3), 1].map(f));

// Move 3, jump (8,4): the previous move was a jump; its two-square cluster
// reaches within 2 of the last move through (6,4).
const r3 = row(6);
assert.deepStrictEqual([r3[3], r3[22 + 12], r3[22 + 13], r3[22 + 14], r3[22 + 17]], [1, 1, Math.log1p(2), 1, 1].map(f));
// Jump (3,0) lies in the area of move 1's square, visited 2 moves ago, the most recent of the jumps.
assert.deepStrictEqual(row(7).slice(22 + 17, 22 + 21), [0, Math.log1p(2), 0, 1].map(f));

// Subsets keep the chosen candidates and find the move among them.
const jumpMap = Int32Array.from({ length: h.full.featureCount }, (_, j) => (j < base ? j : j < base + 22 ? -1 : j - 22));
const sub = Hybrid.subsetPositions(h.full, h.isJump, [1], jumpMap, base + 31);
assert.deepStrictEqual([sub.positionCount, sub.candidateCount, Array.from(sub.target)], [1, 1, [0]]);
assert.throws(() => Hybrid.subsetPositions(h.full, h.isJump, [0], jumpMap, base + 31), /not among the kept candidates/);

// The combination: per position the log probabilities sum to 1, and the jump
// stage's share is the full model's mass on jump candidates.
const weights = (n, seed) => Float64Array.from({ length: n }, (_, j) => Math.sin(seed + j) / 4);
const model = { wFull: weights(h.full.featureCount, 1), wLocal: weights(base, 2), wJump: weights(base + 31, 3) };
const lp = Hybrid.hybridLogProbs(h.full, h, model);
const full = NextMove.scores(Hybrid.fitView(h.full), model.wFull);
for (let p = 0; p < pos.positionCount; p++) {
  const [a, b] = [pos.posOffsets[p], pos.posOffsets[p + 1]];
  let total = 0;
  let jumpShare = 0;
  let fullZ = 0;
  let fullJump = 0;
  for (let c = a; c < b; c++) {
    total += Math.exp(lp[c]);
    if (h.isJump[c]) jumpShare += Math.exp(lp[c]);
    fullZ += Math.exp(full[c]);
    if (h.isJump[c]) fullJump += Math.exp(full[c]);
  }
  assert(Math.abs(total - 1) < 1e-12, `position ${p} sums to ${total}`);
  assert(Math.abs(jumpShare - fullJump / fullZ) < 1e-12, `position ${p}: jump share ${jumpShare}`);
}

console.log('test-next-move-hybrid: ok');
