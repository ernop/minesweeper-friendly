'use strict';
// Prototype, not loaded by the app: the hybrid two-stage next-move model
// (reference/two-stage-confirm-result-2026-12-24.md) on next-move.js's
// positions, to measure its fit in JS and check it against the Python
// harness before the replay readout is moved to it
// (reference/two-stage-readout-bench-2026-12-24.md). Every feature follows
// the Python definition named beside it, value for value:
// - the jump gate: optional_jumps.build_context_features and
//   build_jump_gate_matrix (each row's context copied onto its jump
//   candidates);
// - the landing features: jump_landing.build_jump_landing_features, with
//   the frontier clusters of jump_area.build_jump_area_features;
// - the three fits and their combination: two_stage_confirm.score_size,
//   two_stage_jumps.fit_local_only_logit, jump_landing.fit_jump_only_logit,
//   two_stage_jumps.extract_joint_gate_log_probs and
//   combine_two_stage_log_probs.
// Rows need, beyond what NextMove.positions reads, `opened`, `gapMs` and
// `prevOpenedZeros` (build-steps.js adds the last two; NextMove.gameRows does
// not).

const path = require('path');

const NextMove = require(path.join(__dirname, '..', '..', 'next-move.js'));

const JUMP_DIST = 3; // evaluate.JUMP_DIST, NEXT_MOVE_JUMP_DIST
const MIN_GAP_MS = 35; // evaluate.MIN_GAP_MS
const MAX_GAP_MS = 15000; // evaluate.MAX_GAP_MS
const CLUSTER_RADIUS = JUMP_DIST - 1; // jump_area.CLUSTER_RADIUS
const SWEEP_LAG = 4; // jump_landing.SWEEP_LAG
const LONG_MEMORY_MOVES = 10; // jump_landing.LONG_MEMORY_MOVES
const KIND = NextMove.KIND;
// optional_jumps.PREV_CONTEXT_FEATURES + LOCAL_FAR_CONTEXT_FEATURES (22), then
// jump_landing's payoff/rank (12), frontier/memory (9) and trajectory/scan (10).
const GATE_COLUMNS = 22;
const LANDING_COLUMNS = 31;

// Cells within Chebyshev `radius` of each cell, the cell itself included
// (jump_area.neighbors_within_radius).
function neighborsWithinRadius(width, height, radius) {
  const out = [];
  for (let idx = 0; idx < width * height; idx++) {
    const x = idx % width;
    const y = Math.floor(idx / width);
    const cells = [];
    for (let ny = Math.max(0, y - radius); ny <= Math.min(height - 1, y + radius); ny++) {
      for (let nx = Math.max(0, x - radius); nx <= Math.min(width - 1, x + radius); nx++) cells.push(ny * width + nx);
    }
    out.push(cells);
  }
  return out;
}

const cheb = (a, b, width) => Math.max(Math.abs((a % width) - (b % width)),
  Math.abs(Math.floor(a / width) - Math.floor(b / width)));

// The full model's matrix (NextMove.positions' features, then the 22 gate and
// 31 landing columns, both zero on local candidates) on the same positions,
// with per candidate whether it is a jump and per position whether it offers
// a local and a jump candidate. `games` are the row arrays given to
// NextMove.positions for `pos`.
function hybridMatrix(games, pos, board) {
  const { width, height } = board;
  const nCells = width * height;
  const safeTotal = nCells - board.mines;
  const base = pos.featureCount;
  const nbrsCluster = neighborsWithinRadius(width, height, CLUSTER_RADIUS);
  const nbrsTouch = neighborsWithinRadius(width, height, 1);
  const isJump = new Uint8Array(pos.candidateCount);
  const hasLocal = new Uint8Array(pos.positionCount);
  const hasFar = new Uint8Array(pos.positionCount);
  let cap = pos.indptr[pos.candidateCount] + pos.candidateCount * 8;
  let col = new Int32Array(cap);
  let val = new Float32Array(cap);
  const indptr = new Int32Array(pos.candidateCount + 1);
  let nnz = 0;
  const push = (j, v) => {
    if (v === 0) return;
    if (nnz === cap) {
      cap *= 2;
      const c2 = new Int32Array(cap); c2.set(col); col = c2;
      const v2 = new Float32Array(cap); v2.set(val); val = v2;
    }
    col[nnz] = j;
    val[nnz] = v;
    nnz++;
  };
  const present = new Int32Array(nCells).fill(-1);
  const visited = new Int32Array(nCells).fill(-1);
  const cellComp = new Int32Array(nCells).fill(-1);
  const ctx = new Float64Array(GATE_COLUMNS);
  const land = new Float64Array(LANDING_COLUMNS);
  let p = 0;
  for (const rows of games) {
    const lastAreaStep = new Int32Array(nCells).fill(-1);
    const prevHistory = [];
    rows.forEach((r, ri) => {
      if (ri === 0 ? r.k !== 1 : r.k !== rows[ri - 1].k + 1) throw new Error(`game rows are not consecutive from move 1 at k=${r.k}`);
      if (ri > 0 && r.prevIndex !== rows[ri - 1].index) throw new Error(`move ${r.k}: prevIndex is not the previous move's square`);
      if (!(r.prevOpenedZeros >= 0)) throw new Error(`move ${r.k}: prevOpenedZeros ${r.prevOpenedZeros}`);
      const a = pos.posOffsets[p];
      const b = pos.posOffsets[p + 1];
      if (b - a !== r.cands.length) throw new Error(`move ${r.k}: positions do not line up with these rows`);
      const prev = r.prevIndex;
      const px = prev % width;
      const py = Math.floor(prev / width);
      // optional_jumps.build_context_features, row context at move k-1.
      const k2 = ri > 0 ? rows[ri - 1].prevIndex : -1;
      const prevOpened = ri > 0 ? rows[ri - 1].opened : -1;
      const prevGap = ri > 0 && rows[ri - 1].gapMs !== null ? rows[ri - 1].gapMs : NaN;
      const hasPrevGap = Number.isFinite(prevGap) && prevGap >= MIN_GAP_MS;
      const clipped = Math.min(MAX_GAP_MS, Math.max(MIN_GAP_MS, Number.isNaN(prevGap) ? 1000 : prevGap));
      ctx.fill(0);
      ctx[0] = r.prevKind === 1 ? 1 : 0;
      ctx[1] = r.prevKind === 2 ? 1 : 0;
      ctx[2] = r.prevKind === 3 ? 1 : 0;
      ctx[3] = k2 >= 0 && cheb(prev, k2, width) >= JUMP_DIST ? 1 : 0;
      ctx[4] = prevOpened < 0 ? 1 : 0;
      ctx[5] = prevOpened >= 2 && prevOpened <= 5 ? 1 : 0;
      ctx[6] = prevOpened >= 6 ? 1 : 0;
      ctx[7] = r.prevOpenedZeros > 0 ? 1 : 0;
      ctx[8] = hasPrevGap ? Math.log(clipped / 1000) : 0;
      ctx[9] = hasPrevGap ? 0 : 1;
      ctx[10] = 1 - r.remSafe / safeTotal;
      let locN = 0;
      let farN = 0;
      let locMinDist = Infinity;
      let locChord = false, locFresh = false, locAllProven = true, locAllFlag = true, locAllBareFlag = true;
      let farFresh = false, farChord = false, farCounting = false;
      for (const c of r.cands) {
        const d = cheb(c[0], prev, width);
        if (d < JUMP_DIST) {
          locN++;
          locMinDist = Math.min(locMinDist, d);
          if (c[1] === KIND.chord) locChord = true;
          if (c[2] === 0) locFresh = true;
          if (!(c[3] > 0)) locAllProven = false;
          if (c[1] !== KIND.flag) locAllFlag = false;
          if (!(c[1] === KIND.flag && c[4] === 0)) locAllBareFlag = false;
        } else {
          farN++;
          if (c[2] === 0) farFresh = true;
          if (c[1] === KIND.chord) farChord = true;
          if (c[3] === 0) farCounting = true;
        }
      }
      hasLocal[p] = locN > 0 ? 1 : 0;
      hasFar[p] = farN > 0 ? 1 : 0;
      if (locN > 0) {
        ctx[11] = Math.log1p(locN);
        ctx[12] = locMinDist === 2 ? 1 : 0;
        ctx[13] = locChord ? 1 : 0;
        ctx[14] = locFresh ? 1 : 0;
        ctx[15] = locAllProven ? 1 : 0;
        ctx[16] = locAllFlag ? 1 : 0;
        ctx[17] = locAllBareFlag ? 1 : 0;
      }
      if (farN > 0) {
        ctx[18] = Math.log1p(farN);
        ctx[19] = farFresh ? 1 : 0;
        ctx[20] = farChord ? 1 : 0;
        ctx[21] = farCounting ? 1 : 0;
      }

      // jump_area.build_jump_area_features: frontier clusters of the
      // candidate squares (Chebyshev <= CLUSTER_RADIUS links them).
      const compCells = [];
      const compChord = [];
      const compFresh = [];
      const compMinDist = [];
      if (b > a) {
        const uniq = [];
        for (const c of r.cands) {
          if (present[c[0]] !== p) {
            present[c[0]] = p;
            uniq.push(c[0]);
          }
        }
        for (const seed of uniq) {
          if (visited[seed] === p) continue;
          const cid = compCells.length;
          const queue = [seed];
          visited[seed] = p;
          cellComp[seed] = cid;
          for (let qi = 0; qi < queue.length; qi++) {
            for (const v of nbrsCluster[queue[qi]]) {
              if (present[v] === p && visited[v] !== p) {
                visited[v] = p;
                cellComp[v] = cid;
                queue.push(v);
              }
            }
          }
          compCells.push(queue.length);
          compChord.push(false);
          compFresh.push(false);
          compMinDist.push(10000);
        }
        for (const c of r.cands) {
          const cid = cellComp[c[0]];
          if (c[1] === KIND.chord) compChord[cid] = true;
          if (c[2] === 0) compFresh[cid] = true;
          compMinDist[cid] = Math.min(compMinDist[cid], cheb(c[0], prev, width));
        }
      }

      // jump_landing.build_jump_landing_features over this row's jump candidates.
      let sx = 0;
      let sy = 0;
      let sweepNorm = 0;
      if (prevHistory.length > 0) {
        const anchor = prevHistory[Math.max(0, prevHistory.length - SWEEP_LAG)];
        sx = px - (anchor % width);
        sy = py - Math.floor(anchor / width);
        sweepNorm = Math.hypot(sx, sy);
      }
      let minFarCheb = Infinity, minFarEuclid = Infinity, minFarAge = Infinity, maxFarVisited = -1;
      for (const c of r.cands) {
        const d = cheb(c[0], prev, width);
        if (d < JUMP_DIST) continue;
        minFarCheb = Math.min(minFarCheb, d);
        minFarEuclid = Math.min(minFarEuclid, Math.hypot((c[0] % width) - px, Math.floor(c[0] / width) - py));
        minFarAge = Math.min(minFarAge, c[2]);
        if (lastAreaStep[c[0]] >= 0) maxFarVisited = Math.max(maxFarVisited, lastAreaStep[c[0]]);
      }
      const openedZero = r.prevOpenedZeros > 0;
      for (let i = 0; i < r.cands.length; i++) {
        const cand = a + i;
        indptr[cand] = nnz;
        for (let j = pos.indptr[cand]; j < pos.indptr[cand + 1]; j++) push(pos.col[j], pos.val[j]);
        const c = r.cands[i];
        const cell = c[0];
        const cx = cell % width;
        const cy = Math.floor(cell / width);
        const dx = cx - px;
        const dy = cy - py;
        const dCheb = Math.max(Math.abs(dx), Math.abs(dy));
        if (dCheb < JUMP_DIST) continue;
        isJump[cand] = 1;
        for (let j = 0; j < GATE_COLUMNS; j++) push(base + j, Math.fround(ctx[j]));
        const [kd, ag, lv, ex] = [c[1], c[2], c[3], c[4]];
        const dEuc = Math.hypot(dx, dy);
        let touching = 0;
        for (const v of nbrsTouch[cell]) if (v !== cell && present[v] === p) touching++;
        land.fill(0);
        land[0] = dCheb === minFarCheb ? 1 : 0;
        land[1] = Math.log1p(dCheb - minFarCheb);
        land[2] = Math.log1p(Math.max(0, dEuc - minFarEuclid));
        land[3] = ag === minFarAge ? 1 : 0;
        land[4] = ag === 0 ? 1 : 0;
        land[5] = ag === 0 && openedZero ? 1 : 0;
        land[6] = Math.log1p(ag);
        land[7] = lv >= 1 ? 1 : 0;
        land[8] = kd === KIND.chord ? Math.log1p(ex) : 0;
        land[9] = kd === KIND.flag && ex > 0 ? 1 : 0;
        land[10] = kd === KIND.reveal && ex > 0 ? 1 : 0;
        land[11] = Math.log1p(touching);
        const cid = cellComp[cell];
        land[12] = compMinDist[cid] <= CLUSTER_RADIUS ? 1 : 0;
        land[13] = Math.log1p(compCells[cid]);
        land[14] = compCells[cid] <= 2 ? 1 : 0;
        land[15] = compChord[cid] ? 1 : 0;
        land[16] = compFresh[cid] ? 1 : 0;
        const lastStep = lastAreaStep[cell];
        if (lastStep < 0) {
          land[17] = 1;
        } else {
          const movesAgo = r.k - lastStep;
          land[18] = Math.log1p(movesAgo);
          land[19] = movesAgo >= LONG_MEMORY_MOVES ? 1 : 0;
          land[20] = lastStep === maxFarVisited ? 1 : 0;
        }
        const cos = sweepNorm > 0 && dEuc > 0 ? (sx * dx + sy * dy) / (sweepNorm * dEuc) : 0;
        const xn = cx / (width - 1) - 0.5;
        const yn = cy / (height - 1) - 0.5;
        land[21] = cos;
        land[22] = cos >= 0.5 ? 1 : 0;
        land[23] = cos <= -0.5 ? 1 : 0;
        land[24] = xn;
        land[25] = yn;
        land[26] = xn * yn;
        land[27] = Math.hypot(xn, yn);
        land[28] = cx === 0 || cy === 0 || cx === width - 1 || cy === height - 1 ? 1 : 0;
        land[29] = Math.sign(dx);
        land[30] = Math.sign(dy);
        for (let j = 0; j < LANDING_COLUMNS; j++) push(base + GATE_COLUMNS + j, Math.fround(land[j]));
      }
      // Record move k-1 so later rows see moves 0 .. k-2.
      for (const v of nbrsCluster[prev]) lastAreaStep[v] = r.k - 1;
      prevHistory.push(prev);
      p++;
    });
  }
  if (p !== pos.positionCount) throw new Error(`${p} rows for ${pos.positionCount} positions`);
  indptr[pos.candidateCount] = nnz;
  return {
    full: { ...pos, featureCount: base + GATE_COLUMNS + LANDING_COLUMNS, indptr, col: col.subarray(0, nnz), val: val.subarray(0, nnz) },
    isJump, hasLocal, hasFar,
  };
}

// The fields NextMove.fitLogit and NextMove.scores read, in one object shape
// for every matrix fitted, so the engine keeps one fast path for all of them
// (objects of several shapes passed to the same code slowed every later fit
// by about 1.6 times in Node).
function fitView(m) {
  return { featureCount: m.featureCount, positionCount: m.positionCount, candidateCount: m.candidateCount,
    posOffsets: m.posOffsets, target: m.target, indptr: m.indptr, col: m.col, val: m.val };
}

// The candidates `keep` of the positions `positions` (each with its move among
// them), as a matrix NextMove.fitLogit can fit, its columns mapped by `colMap`
// (-1 drops a column) to `featureCount` columns.
function subsetPositions(m, keep, positions, colMap, featureCount) {
  const posOffsets = [0];
  const target = [];
  const indptr = [0];
  const col = [];
  const val = [];
  for (const p of positions) {
    const a = m.posOffsets[p];
    let t = -1;
    let n = 0;
    for (let c = a; c < m.posOffsets[p + 1]; c++) {
      if (!keep[c]) continue;
      if (c - a === m.target[p]) t = n;
      for (let j = m.indptr[c]; j < m.indptr[c + 1]; j++) {
        const to = colMap[m.col[j]];
        if (to >= 0) {
          col.push(to);
          val.push(m.val[j]);
        }
      }
      indptr.push(col.length);
      n++;
    }
    if (t < 0) throw new Error(`position ${p}: its move is not among the kept candidates`);
    target.push(t);
    posOffsets.push(posOffsets[posOffsets.length - 1] + n);
  }
  return fitView({ featureCount, positionCount: positions.length, candidateCount: indptr.length - 1,
    posOffsets: Int32Array.from(posOffsets), target: Int32Array.from(target), indptr: Int32Array.from(indptr),
    col: Int32Array.from(col), val: Float32Array.from(val) });
}

// What the three fits need, on `positions` (as score_size fits them): the
// full model fits every candidate; the local-only model (base features) the
// stays with at least two local candidates; the jump-only model (base and
// landing features) the jumps with at least two jump candidates.
function hybridFitInputs(pos, h, positions) {
  const base = pos.featureCount;
  const scorable = positions.filter((p) => pos.target[p] >= 0);
  const countIn = (p, want) => {
    let n = 0;
    for (let c = pos.posOffsets[p]; c < pos.posOffsets[p + 1]; c++) if (h.isJump[c] === want) n++;
    return n;
  };
  const stays = scorable.filter((p) => h.isJump[pos.posOffsets[p] + pos.target[p]] === 0 && countIn(p, 0) >= 2);
  const jumps = scorable.filter((p) => h.isJump[pos.posOffsets[p] + pos.target[p]] === 1 && countIn(p, 1) >= 2);
  const localMap = Int32Array.from({ length: h.full.featureCount }, (_, j) => (j < base ? j : -1));
  const jumpMap = Int32Array.from({ length: h.full.featureCount },
    (_, j) => (j < base ? j : j < base + GATE_COLUMNS ? -1 : j - GATE_COLUMNS));
  return {
    positions,
    local: subsetPositions(h.full, h.isJump.map((v) => 1 - v), stays, localMap, base),
    jump: subsetPositions(h.full, h.isJump, jumps, jumpMap, base + LANDING_COLUMNS),
  };
}

const fitFull = (h, inputs) => NextMove.fitLogit(fitView(h.full), inputs.positions);
const fitLocal = (inputs) => NextMove.fitLogit(inputs.local, Array.from({ length: inputs.local.positionCount }, (_, i) => i));
const fitJump = (inputs) => NextMove.fitLogit(inputs.jump, Array.from({ length: inputs.jump.positionCount }, (_, i) => i));

function hybridFit(pos, h, positions) {
  const inputs = hybridFitInputs(pos, h, positions);
  return { wFull: fitFull(h, inputs), wLocal: fitLocal(inputs), wJump: fitJump(inputs),
    stays: inputs.local.positionCount, jumps: inputs.jump.positionCount };
}

const logSumExp = (s, from, to, take) => {
  let max = -Infinity;
  for (let c = from; c < to; c++) if (take(c) && s[c] > max) max = s[c];
  let z = 0;
  for (let c = from; c < to; c++) if (take(c)) z += Math.exp(s[c] - max);
  return max + Math.log(z);
};

// Per candidate of every position of `m` (the full matrix), the hybrid's log
// probability: the jump chance from the full model's scores, then each
// stage's softmax within its own candidates (a position offering only one
// kind uses that stage alone).
function hybridLogProbs(m, h, model) {
  const base = m.featureCount - GATE_COLUMNS - LANDING_COLUMNS;
  const view = fitView(m);
  const full = NextMove.scores(view, model.wFull);
  const wLocal = new Float64Array(m.featureCount);
  wLocal.set(model.wLocal);
  const local = NextMove.scores(view, wLocal);
  const wJump = new Float64Array(m.featureCount);
  wJump.set(model.wJump.subarray(0, base));
  wJump.set(model.wJump.subarray(base), base + GATE_COLUMNS);
  const jump = NextMove.scores(view, wJump);
  const out = new Float64Array(m.candidateCount).fill(NaN);
  const isJ = (c) => h.isJump[c] === 1;
  const isL = (c) => h.isJump[c] === 0;
  for (let p = 0; p < m.positionCount; p++) {
    const a = m.posOffsets[p];
    const b = m.posOffsets[p + 1];
    if (b === a) continue;
    let gateJ = 0;
    let gateL = 0;
    if (h.hasLocal[p] && h.hasFar[p]) {
      const all = logSumExp(full, a, b, () => true);
      gateJ = logSumExp(full, a, b, isJ) - all;
      gateL = logSumExp(full, a, b, isL) - all;
    } else if (h.hasLocal[p]) {
      gateJ = -Infinity;
    } else {
      gateL = -Infinity;
    }
    const zL = h.hasLocal[p] ? logSumExp(local, a, b, isL) : 0;
    const zJ = h.hasFar[p] ? logSumExp(jump, a, b, isJ) : 0;
    for (let c = a; c < b; c++) out[c] = isJ(c) ? gateJ + jump[c] - zJ : gateL + local[c] - zL;
  }
  return out;
}

module.exports = { GATE_COLUMNS, LANDING_COLUMNS, fitView, hybridMatrix, subsetPositions, hybridFitInputs, fitFull, fitLocal,
  fitJump, hybridFit, hybridLogProbs };
