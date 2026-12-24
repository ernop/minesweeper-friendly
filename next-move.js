'use strict';

// Next-move model: the candidate moves of every position in a traced game,
// their features, a conditional logit fit on the player's own games, a model
// of leaving the candidate moves, and the per-move readout. Pure; runs in
// mind-map-worker.js and in Node (analysis/mentation_eval/build-steps.js
// builds its rows with nextMoveGameRows, so the offline harness and the app
// share one candidate definition).
//
// Needs TrainingCore (training-core.js), GuardianAngel (guardian-angel.js),
// and mind-map.js's layout helpers (mindMapLayoutsOf, mindMapLayoutAt,
// mindMapToCell) loaded first.
//
// Feature columns follow analysis/mentation_eval/evaluate.py logit_features
// in name, group, and order; check-next-move.js verifies the match on real
// games. The fit and calibration follow reference/model-calibration-2026-12-10.md:
// no temperature, and an outside share scales every candidate.

const NEXT_MOVE_KIND = Object.freeze({ reveal: 0, flag: 1, chord: 2, unflag: 3 });
const NEXT_MOVE_KINDS = Object.freeze(['reveal', 'flag', 'chord', 'unflag']);
const NEXT_MOVE_LEVEL = Object.freeze({ counting: 0, overlap: 1, allNumbers: 2, mineTotal: 3 });
const NEXT_MOVE_LEVELS = Object.freeze(['counting', 'overlap', 'allNumbers', 'mineTotal']);
const NEXT_MOVE_FACT_MINE = 1;
const NEXT_MOVE_FACT_SAFE = 2;
// Cursor dwell before the previous move took effect, as a gaze proxy known at
// prediction time: [from, to) ms relative to the previous move.
const NEXT_MOVE_PREFIX_DWELL_MS = Object.freeze([[-1000, 0], [-4000, -1000], [-15000, -4000]]);
const NEXT_MOVE_DWELL_LABELS = Object.freeze(['in the last 1 s', '1-4 s before', '4-15 s before']);
const NEXT_MOVE_DIST_BANDS = Object.freeze([[0, 0], [1, 1], [2, 2], [3, 4], [5, 7], [8, 10000]]);
const NEXT_MOVE_AGE_BANDS = Object.freeze([[0, 0], [1, 1], [2, 3], [4, 9], [10, 10000]]);
const NEXT_MOVE_TRAIL_BANDS = Object.freeze([[0, 0], [1, 1], [2, 2], [3, 4], [5, 10000]]);
const NEXT_MOVE_REL_BANDS = NEXT_MOVE_TRAIL_BANDS;
// Moves this many cells (Chebyshev) from the previous one are jumps.
const NEXT_MOVE_JUMP_DIST = 3;
// Moves k-2 .. k-(TRAIL_LEN+1) count as recent work.
const NEXT_MOVE_TRAIL_LEN = 8;
const NEXT_MOVE_NO_TRAIL_DIST = 10000;
const NEXT_MOVE_LOGIT_L2 = 1e-3;
const NEXT_MOVE_LOGISTIC_L2 = 1e-3;
// Newton reaches it in a few steps on mixed labels, and in about twenty when
// every label is the same (each step then moves the log-odds by about 1).
const NEXT_MOVE_OUTSIDE_GRADIENT_TOLERANCE = 1e-9;
// reference/model-calibration-2026-12-10.md: 20,000 recent positions per
// board size lose at most 0.7 top-1 points against all history.
const NEXT_MOVE_POSITION_CAP = 20000;
// The smallest window that study measured: 1,000 recent positions lose at
// most 1.1 top-1 points against all history. Fewer is untested.
const NEXT_MOVE_MIN_POSITIONS = 1000;
// The logit fits on the window's earlier games; the outside model on the
// rest, scored by a logit that never saw them (nextMoveFitSplit).
const NEXT_MOVE_LOGIT_SHARE = 0.8;
const NEXT_MOVE_OUTSIDE_FEATURES = Object.freeze(['log(1+candidates)', 'top probability', 'progress',
  'no-op just before', 'previous action 1', 'previous action 2', 'previous action 3']);

function nextMoveNumberState(view, idx) {
  let flags = 0;
  let covered = 0;
  for (const n of view.around[idx]) {
    if (view.flagged[n]) flags++;
    else if (!view.revealed[n]) covered++;
  }
  return { flags, covered, rem: view.adjacent[idx] - flags };
}

function nextMoveEffectiveKind(kind) {
  if (kind === 'reveal' || kind === 'flag' || kind === 'unflag') return kind;
  if (kind === 'chord-single' || kind === 'chord-multi') return 'chord';
  return null;
}

// Milliseconds the cursor spent over each board cell during [t0, t1): each
// pointer sample holds until the next one. A scroll or resize while the
// cursor holds still moves the board under it, so each sample's span is cut
// at every layout change and each piece maps through its own layout.
function nextMoveDwellByCell(trace, layouts, t0, t1, board) {
  const st = trace.sampleT;
  const out = new Map();
  if (t1 <= t0) return out;
  let lo = 0;
  let hi = st.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (st[mid] <= t0) lo = mid + 1;
    else hi = mid;
  }
  const credit = (layout, i, ms) => {
    const [x, y] = mindMapToCell(layout, trace.sampleX[i], trace.sampleY[i]);
    const cx = Math.floor(x);
    const cy = Math.floor(y);
    if (cx < 0 || cy < 0 || cx >= board.width || cy >= board.height) return;
    const idx = cy * board.width + cx;
    out.set(idx, (out.get(idx) || 0) + ms);
  };
  // layouts[next - 1] is in effect at `from` (mindMapLayoutAt: the last
  // layout at or before it, else the first).
  let next = 1;
  for (let i = Math.max(0, lo - 1); i < st.length && st[i] < t1; i++) {
    let from = Math.max(st[i], t0);
    const to = Math.min(i + 1 < st.length ? st[i + 1] : t1, t1);
    if (to <= from) continue;
    for (;;) {
      while (next < layouts.length && layouts[next].t <= from) next++;
      if (next >= layouts.length || layouts[next].t >= to) break;
      credit(layouts[next - 1], i, layouts[next].t - from);
      from = layouts[next].t;
    }
    credit(layouts[next - 1], i, to - from);
  }
  return out;
}

// Dwell over the 3x3 block centred on cell idx.
function nextMoveDwellAround(dwell, idx, width) {
  const x = idx % width;
  const y = Math.floor(idx / width);
  let ms = 0;
  for (const [cell, cellMs] of dwell) {
    if (Math.abs(cell % width - x) <= 1 && Math.abs(Math.floor(cell / width) - y) <= 1) ms += cellMs;
  }
  return Math.round(ms);
}

// One position per effective move after the first reveal: what was knowable
// just before it (the candidate moves the visible clues prove, each
// [index, kind, age, level, extra, dwell ms per prefix window]) and what the
// player did; input is the index in trace.events of the move's input event,
// the one its replay decision event answers. hooks (analysis fields; the app passes NEXT_MOVE_NO_HOOKS):
//   before(event, view, ctx) -> fields kept with the position's state;
//   start(step) -> sees the first reveal;
//   row(step, prevStep, before) -> fields added to the row.
// Returns { status, rows }; status is the replay's when it did not replay.
function nextMoveGameRows(trace, board, deps, hooks) {
  const cellCount = board.width * board.height;
  const firstProvenStep = new Int32Array(cellCount).fill(-1);
  const chordReadyStep = new Int32Array(cellCount).fill(-1);
  const groupCounts = new Map();
  let proof;
  let lastRevealedCount = -1;
  let eff = 0;
  const ordinalOf = new Map(trace.events.map((e, i) => [e, i]));

  const replay = TrainingCore.replay(trace, trace.outcome, board, deps, (event, view) => {
    if ((event.kind !== 'lup' && event.kind !== 'rdown') || !Number.isInteger(event.index)) return null;
    const willReveal = event.kind === 'lup' && event.chordGesture !== true
      && !view.revealed[event.index] && !view.flagged[event.index];
    const willFlag = event.kind === 'rdown' && !view.revealed[event.index] && !view.flagged[event.index];
    const willUnflag = event.kind === 'rdown' && !view.revealed[event.index] && view.flagged[event.index];
    if (view.revealedCount === 0) {
      if (willReveal || willFlag || willUnflag) eff++;
      return null;
    }
    if (view.revealedCount !== lastRevealedCount) {
      const proofView = { width: board.width, height: board.height, mines: board.mines,
        revealed: Array.from(view.revealed, Boolean), adjacent: view.adjacent };
      proof = GuardianAngel.proveLevels(proofView, GuardianAngel.rawClues(proofView), proof, groupCounts);
      lastRevealedCount = view.revealedCount;
      const stamp = eff - 1;
      for (const idx of proof.facts.keys()) {
        if (!view.revealed[idx] && firstProvenStep[idx] === -1) firstProvenStep[idx] = stamp;
      }
    }
    const cands = [];
    const chordReady = new Uint8Array(cellCount);
    for (let i = 0; i < cellCount; i++) {
      if (!view.revealed[i] || view.adjacent[i] === 0) continue;
      const st = nextMoveNumberState(view, i);
      if (st.rem === 0 && st.covered > 0) {
        if (chordReadyStep[i] === -1) chordReadyStep[i] = eff - 1;
        chordReady[i] = 1;
        // extra = cells the chord opens
        cands.push([i, NEXT_MOVE_KIND.chord, eff - 1 - chordReadyStep[i], NEXT_MOVE_LEVEL.counting, st.covered]);
      }
    }
    for (const [idx, fact] of proof.facts) {
      if (view.revealed[idx] || view.flagged[idx]) continue;
      const age = eff - 1 - firstProvenStep[idx];
      const level = NEXT_MOVE_LEVEL[proof.levelOf.get(idx)];
      if (fact === NEXT_MOVE_FACT_SAFE) {
        // extra = 1 when an already chord-ready number could open this cell
        cands.push([idx, NEXT_MOVE_KIND.reveal, age, level, view.around[idx].some((n) => chordReady[n]) ? 1 : 0]);
      } else if (fact === NEXT_MOVE_FACT_MINE) {
        // extra = numbers this flag would make chord-ready
        let completes = 0;
        for (const n of view.around[idx]) {
          if (!view.revealed[n] || view.adjacent[n] === 0) continue;
          const st = nextMoveNumberState(view, n);
          if (st.rem === 1 && st.covered > 1) completes++;
        }
        cands.push([idx, NEXT_MOVE_KIND.flag, age, level, completes]);
      }
    }
    let willChord = false;
    let chordCovered = 0;
    if (!willReveal && !willFlag && event.kind === 'lup' && view.revealed[event.index] && view.adjacent[event.index] > 0) {
      const st = nextMoveNumberState(view, event.index);
      if (st.covered > 0 && st.rem === 0) {
        willChord = true;
        chordCovered = st.covered;
      }
    }
    const before = { cands, remSafe: view.safeCount - view.revealedCount, input: ordinalOf.get(event),
      ...hooks.before(event, view, { proof, willReveal, willFlag, willChord, chordCovered }) };
    if (willReveal || willFlag || willUnflag || willChord) eff++;
    return before;
  });
  if (replay.status !== 'replayed') return { status: replay.status, rows: [] };

  const layouts = mindMapLayoutsOf(trace, board);
  const rows = [];
  let prev = null;
  let noopsBefore = 0;
  let k = 0;
  for (const s of replay.steps) {
    if (s.kind === 'first-reveal') {
      prev = s;
      hooks.start(s);
      continue;
    }
    if (prev === null) continue;
    if (s.kind.startsWith('noop-')) {
      noopsBefore++;
      continue;
    }
    const kind = nextMoveEffectiveKind(s.kind);
    const b = s.before;
    const target = b.cands.findIndex((c) => c[0] === s.index && c[1] === NEXT_MOVE_KIND[kind]);
    k++;
    const windows = NEXT_MOVE_PREFIX_DWELL_MS.map(([from, to]) => nextMoveDwellByCell(trace, layouts, prev.t + from, prev.t + to, board));
    for (const c of b.cands) {
      for (const dwell of windows) c.push(nextMoveDwellAround(dwell, c[0], board.width));
    }
    const prevKind = prev.kind === 'first-reveal' ? 'reveal' : nextMoveEffectiveKind(prev.kind);
    rows.push({ k, input: b.input, remSafe: b.remSafe, prevIndex: prev.index, prevKind: NEXT_MOVE_KIND[prevKind],
      index: s.index, kind: NEXT_MOVE_KIND[kind], opened: s.opened, noopsBefore, cands: b.cands, target,
      ...hooks.row(s, prev, b) });
    prev = s;
    noopsBefore = 0;
  }
  return { status: 'replayed', rows };
}

const NEXT_MOVE_NO_HOOKS = Object.freeze({ before: () => ({}), start: () => {}, row: () => ({}) });

function nextMoveBand(value, bands) {
  for (let b = 0; b < bands.length; b++) {
    if (value >= bands[b][0] && value <= bands[b][1]) return b;
  }
  throw new Error(`value ${value} outside every band`);
}

function nextMoveBandLabel(bands, b) {
  const [lo, hi] = bands[b];
  return lo === hi ? String(lo) : (hi >= 10000 ? `${lo}+` : `${lo}-${hi}`);
}

// Feature names and groups, in evaluate.py logit_features order.
function nextMoveFeatureNames() {
  const names = [];
  const groups = [];
  const add = (group, name) => {
    groups.push(group);
    names.push(name);
  };
  for (let kind = 0; kind < 3; kind++) {
    const k = NEXT_MOVE_KINDS[kind];
    for (let b = 0; b < NEXT_MOVE_DIST_BANDS.length; b++) {
      add('distance from previous move', `${k} at distance ${nextMoveBandLabel(NEXT_MOVE_DIST_BANDS, b)}`);
    }
    for (let b = 0; b < NEXT_MOVE_AGE_BANDS.length; b++) {
      add('deducible-since age', `${k} deducible for ${nextMoveBandLabel(NEXT_MOVE_AGE_BANDS, b)} moves`);
    }
    for (let p = 0; p < 4; p++) add('action transition', `${NEXT_MOVE_KINDS[p]} -> ${k}`);
    for (let b = 0; b < NEXT_MOVE_TRAIL_BANDS.length; b++) {
      const label = nextMoveBandLabel(NEXT_MOVE_TRAIL_BANDS, b);
      add('return to recent work', `${k} at distance ${label} from move k-2`);
      add('return to recent work', `${k} at distance ${label} from moves k-3..k-${NEXT_MOVE_TRAIL_LEN + 1}`);
    }
  }
  for (let lv = 1; lv < 4; lv++) add('proof level and payoff', `proof level ${NEXT_MOVE_LEVELS[lv]}`);
  add('proof level and payoff', 'chord opens log(1+cells)');
  add('proof level and payoff', 'flag completes a number');
  add('proof level and payoff', 'reveal also reachable by a ready chord');
  for (const name of ['right of previous', 'left of previous', 'below previous', 'above previous', 'on board edge']) {
    add('direction and edge', name);
  }
  add('distance from previous move', 'log(1+euclidean distance)');
  for (let b = 1; b < NEXT_MOVE_REL_BANDS.length; b++) {
    add('distance relative to nearest option', `${nextMoveBandLabel(NEXT_MOVE_REL_BANDS, b)} farther than the nearest option`);
  }
  add('distance relative to nearest option', `nearest option when nothing is within ${NEXT_MOVE_JUMP_DIST - 1}`);
  for (const name of ['reverses the last hop', 'continues the last hop']) {
    add('direction of travel', name);
    add('direction of travel', `${name}, ${NEXT_MOVE_JUMP_DIST}+ cells away`);
  }
  NEXT_MOVE_DWELL_LABELS.forEach((label, w) => {
    add('recent cursor dwell', `log(1+cursor seconds around it ${label})`);
    if (w > 0) add('recent cursor dwell', `log(1+cursor seconds around it ${label}), ${NEXT_MOVE_JUMP_DIST}+ cells away`);
  });
  add('work density', 'log(1+other options touching it)');
  add('work density', 'log(1+other options two cells away)');
  return { names, groups };
}

// Positions of whole games (each a list of nextMoveGameRows rows, in time
// order) as a sparse candidate-feature matrix. Within a game, move k-2 and
// earlier come from the rows before.
function nextMovePositions(games, board) {
  const { names, groups } = nextMoveFeatureNames();
  const col = new Map(names.map((n, i) => [n, i]));
  const width = board.width;
  const height = board.height;
  const id = (name) => {
    if (!col.has(name)) throw new Error(`no feature ${name}`);
    return col.get(name);
  };
  const idOf = [0, 1, 2].map((kind) => {
    const k = NEXT_MOVE_KINDS[kind];
    return {
      dist: NEXT_MOVE_DIST_BANDS.map((_, b) => id(`${k} at distance ${nextMoveBandLabel(NEXT_MOVE_DIST_BANDS, b)}`)),
      age: NEXT_MOVE_AGE_BANDS.map((_, b) => id(`${k} deducible for ${nextMoveBandLabel(NEXT_MOVE_AGE_BANDS, b)} moves`)),
      prev: [0, 1, 2, 3].map((p) => id(`${NEXT_MOVE_KINDS[p]} -> ${k}`)),
      k2: NEXT_MOVE_TRAIL_BANDS.map((_, b) => id(`${k} at distance ${nextMoveBandLabel(NEXT_MOVE_TRAIL_BANDS, b)} from move k-2`)),
      older: NEXT_MOVE_TRAIL_BANDS.map((_, b) =>
        id(`${k} at distance ${nextMoveBandLabel(NEXT_MOVE_TRAIL_BANDS, b)} from moves k-3..k-${NEXT_MOVE_TRAIL_LEN + 1}`)),
    };
  });
  const levelId = [null, id('proof level overlap'), id('proof level allNumbers'), id('proof level mineTotal')];
  const relId = NEXT_MOVE_REL_BANDS.map((_, b) => (b === 0 ? null
    : id(`${nextMoveBandLabel(NEXT_MOVE_REL_BANDS, b)} farther than the nearest option`)));
  const ids = {
    chordOpens: id('chord opens log(1+cells)'), flagCompletes: id('flag completes a number'),
    revealByChord: id('reveal also reachable by a ready chord'),
    right: id('right of previous'), left: id('left of previous'), below: id('below previous'), above: id('above previous'),
    edge: id('on board edge'), euclid: id('log(1+euclidean distance)'),
    nearestEmpty: id(`nearest option when nothing is within ${NEXT_MOVE_JUMP_DIST - 1}`),
    reverseNear: id('reverses the last hop'), reverseFar: id(`reverses the last hop, ${NEXT_MOVE_JUMP_DIST}+ cells away`),
    continueNear: id('continues the last hop'), continueFar: id(`continues the last hop, ${NEXT_MOVE_JUMP_DIST}+ cells away`),
    dwell: NEXT_MOVE_DWELL_LABELS.map((label) => id(`log(1+cursor seconds around it ${label})`)),
    dwellFar: NEXT_MOVE_DWELL_LABELS.map((label, w) => (w === 0 ? null
      : id(`log(1+cursor seconds around it ${label}), ${NEXT_MOVE_JUMP_DIST}+ cells away`))),
    touching: id('log(1+other options touching it)'), twoAway: id('log(1+other options two cells away)'),
  };

  let positionCount = 0;
  let candidateCount = 0;
  for (const rows of games) {
    positionCount += rows.length;
    for (const r of rows) candidateCount += r.cands.length;
  }
  const posOffsets = new Int32Array(positionCount + 1);
  const target = new Int32Array(positionCount);
  const remSafe = new Int32Array(positionCount);
  const noops = new Int32Array(positionCount);
  const prevKind = new Int8Array(positionCount);
  const gameOf = new Int32Array(positionCount);
  const candIndex = new Int32Array(candidateCount);
  const candKind = new Int8Array(candidateCount);
  const indptr = new Int32Array(candidateCount + 1);
  let colsOut = new Int32Array(candidateCount * 16);
  let valsOut = new Float32Array(candidateCount * 16);
  let nnz = 0;
  const push = (c, v) => {
    if (v === 0) return;
    if (nnz === colsOut.length) {
      const grownCols = new Int32Array(colsOut.length * 2);
      grownCols.set(colsOut);
      colsOut = grownCols;
      const grownVals = new Float32Array(valsOut.length * 2);
      grownVals.set(valsOut);
      valsOut = grownVals;
    }
    colsOut[nnz] = c;
    valsOut[nnz] = v;
    nnz++;
  };

  let p = 0;
  let c = 0;
  games.forEach((rows, g) => {
    rows.forEach((r, ri) => {
      posOffsets[p] = c;
      target[p] = r.target;
      remSafe[p] = r.remSafe;
      noops[p] = r.noopsBefore;
      prevKind[p] = r.prevKind;
      gameOf[p] = g;
      // trail[j-1] = index of move k-1-j: the previous move of row ri-j.
      const trail = [];
      for (let j = 1; j <= NEXT_MOVE_TRAIL_LEN; j++) trail.push(ri - j >= 0 ? rows[ri - j].prevIndex : -1);
      const prev = r.prevIndex;
      const px = prev % width;
      const py = Math.floor(prev / width);
      const k2 = trail[0];
      const hx = k2 >= 0 ? px - k2 % width : 0;
      const hy = k2 >= 0 ? py - Math.floor(k2 / width) : 0;
      const hop = Math.hypot(hx, hy);
      let minDist = Infinity;
      for (const cand of r.cands) {
        const d = Math.max(Math.abs(cand[0] % width - px), Math.abs(Math.floor(cand[0] / width) - py));
        if (d < minDist) minDist = d;
      }
      const localEmpty = minDist >= NEXT_MOVE_JUMP_DIST;
      const occupied = new Set(r.cands.map((cand) => cand[0]));
      for (const cand of r.cands) {
        const [index, kind, age, level, extra] = cand;
        indptr[c] = nnz;
        candIndex[c] = index;
        candKind[c] = kind;
        const cx = index % width;
        const cy = Math.floor(index / width);
        const dx = cx - px;
        const dy = cy - py;
        const dist = Math.max(Math.abs(dx), Math.abs(dy));
        const far = dist >= NEXT_MOVE_JUMP_DIST;
        const ki = idOf[kind];
        push(ki.dist[nextMoveBand(dist, NEXT_MOVE_DIST_BANDS)], 1);
        push(ki.age[nextMoveBand(age, NEXT_MOVE_AGE_BANDS)], 1);
        push(ki.prev[r.prevKind], 1);
        let k2Dist = NEXT_MOVE_NO_TRAIL_DIST;
        let olderDist = NEXT_MOVE_NO_TRAIL_DIST;
        trail.forEach((cell, j) => {
          if (cell < 0) return;
          const d = Math.max(Math.abs(cell % width - cx), Math.abs(Math.floor(cell / width) - cy));
          if (j === 0) k2Dist = d;
          else if (d < olderDist) olderDist = d;
        });
        push(ki.k2[nextMoveBand(k2Dist, NEXT_MOVE_TRAIL_BANDS)], 1);
        push(ki.older[nextMoveBand(olderDist, NEXT_MOVE_TRAIL_BANDS)], 1);
        if (level >= 1) push(levelId[level], 1);
        if (kind === NEXT_MOVE_KIND.chord) push(ids.chordOpens, Math.log1p(extra));
        if (kind === NEXT_MOVE_KIND.flag && extra > 0) push(ids.flagCompletes, 1);
        if (kind === NEXT_MOVE_KIND.reveal && extra > 0) push(ids.revealByChord, 1);
        if (dx > 0) push(ids.right, 1);
        if (dx < 0) push(ids.left, 1);
        if (dy > 0) push(ids.below, 1);
        if (dy < 0) push(ids.above, 1);
        if (cx === 0 || cy === 0 || cx === width - 1 || cy === height - 1) push(ids.edge, 1);
        const reach = Math.hypot(dx, dy);
        push(ids.euclid, Math.log1p(reach));
        const rel = nextMoveBand(dist - minDist, NEXT_MOVE_REL_BANDS);
        if (rel > 0) push(relId[rel], 1);
        if (localEmpty && rel === 0) push(ids.nearestEmpty, 1);
        if (k2 >= 0 && hop > 0 && reach > 0) {
          const cos = (hx * dx + hy * dy) / (hop * reach);
          if (cos <= -0.5) push(far ? ids.reverseFar : ids.reverseNear, 1);
          if (cos >= 0.5) push(far ? ids.continueFar : ids.continueNear, 1);
        }
        for (let w = 0; w < NEXT_MOVE_DWELL_LABELS.length; w++) {
          // float32 arithmetic, as evaluate.py computes it on a float32 array
          const dwell = Math.fround(Math.log1p(Math.fround(Math.fround(cand[5 + w]) / 1000)));
          push(ids.dwell[w], dwell);
          if (w > 0 && far) push(ids.dwellFar[w], dwell);
        }
        let touching = 0;
        let twoAway = 0;
        for (let oy = -2; oy <= 2; oy++) {
          for (let ox = -2; ox <= 2; ox++) {
            const ring = Math.max(Math.abs(ox), Math.abs(oy));
            if (ring === 0) continue;
            const nx = cx + ox;
            const ny = cy + oy;
            if (nx < 0 || ny < 0 || nx >= width || ny >= height || !occupied.has(ny * width + nx)) continue;
            if (ring === 1) touching++;
            else twoAway++;
          }
        }
        push(ids.touching, Math.log1p(touching));
        push(ids.twoAway, Math.log1p(twoAway));
        c++;
      }
      p++;
    });
  });
  posOffsets[positionCount] = c;
  indptr[candidateCount] = nnz;
  return { names, groups, featureCount: names.length, positionCount, candidateCount, posOffsets, target, remSafe,
    noops, prevKind, gameOf, candIndex, candKind, indptr, col: colsOut.subarray(0, nnz), val: valsOut.subarray(0, nnz),
    safeCells: width * height - board.mines };
}

function nextMoveScores(pos, w) {
  const scores = new Float64Array(pos.candidateCount);
  for (let c = 0; c < pos.candidateCount; c++) {
    let s = 0;
    for (let j = pos.indptr[c]; j < pos.indptr[c + 1]; j++) s += pos.val[j] * w[pos.col[j]];
    scores[c] = s;
  }
  return scores;
}

// Conditional-logit loss and gradient over the positions whose actual move
// is a candidate (keep): mean negative log-likelihood plus L2.
function nextMoveLogitLoss(pos, keep, w) {
  const d = pos.featureCount;
  const grad = new Float64Array(d);
  let loss = 0;
  const scores = nextMoveScores(pos, w);
  for (const p of keep) {
    const a = pos.posOffsets[p];
    const b = pos.posOffsets[p + 1];
    let max = -Infinity;
    for (let c = a; c < b; c++) if (scores[c] > max) max = scores[c];
    let z = 0;
    for (let c = a; c < b; c++) z += Math.exp(scores[c] - max);
    const logZ = max + Math.log(z);
    const t = a + pos.target[p];
    loss -= scores[t] - logZ;
    for (let c = a; c < b; c++) {
      const prob = Math.exp(scores[c] - logZ) - (c === t ? 1 : 0);
      if (prob === 0) continue;
      for (let j = pos.indptr[c]; j < pos.indptr[c + 1]; j++) grad[pos.col[j]] += prob * pos.val[j];
    }
  }
  const n = keep.length;
  let l2 = 0;
  for (let j = 0; j < d; j++) {
    grad[j] = grad[j] / n + 2 * NEXT_MOVE_LOGIT_L2 * w[j];
    l2 += w[j] * w[j];
  }
  return { loss: loss / n + NEXT_MOVE_LOGIT_L2 * l2, grad };
}

// Limited-memory BFGS with a backtracking (Armijo) line search, for the
// smooth convex losses here; stops on a small gradient or loss change, as
// scipy's L-BFGS-B defaults do (pgtol 1e-5, ftol 2.2e-9).
function nextMoveLbfgs(lossAt, w0, maxIterations = 1000) {
  const d = w0.length;
  const memory = 10;
  let w = Float64Array.from(w0);
  let { loss, grad } = lossAt(w);
  const ss = [];
  const ys = [];
  for (let iter = 0; iter < maxIterations; iter++) {
    let gMax = 0;
    for (let j = 0; j < d; j++) gMax = Math.max(gMax, Math.abs(grad[j]));
    if (gMax < 1e-5) return { w, loss, iterations: iter, converged: true };
    const q = Float64Array.from(grad);
    const alphas = [];
    for (let m = ss.length - 1; m >= 0; m--) {
      let sq = 0;
      let sy = 0;
      for (let j = 0; j < d; j++) {
        sq += ss[m][j] * q[j];
        sy += ss[m][j] * ys[m][j];
      }
      const alpha = sq / sy;
      alphas[m] = alpha;
      for (let j = 0; j < d; j++) q[j] -= alpha * ys[m][j];
    }
    if (ss.length > 0) {
      const last = ss.length - 1;
      let sy = 0;
      let yy = 0;
      for (let j = 0; j < d; j++) {
        sy += ss[last][j] * ys[last][j];
        yy += ys[last][j] * ys[last][j];
      }
      for (let j = 0; j < d; j++) q[j] *= sy / yy;
    } else {
      // first step: scale so the step has unit length
      let norm = 0;
      for (let j = 0; j < d; j++) norm += q[j] * q[j];
      norm = Math.sqrt(norm);
      for (let j = 0; j < d; j++) q[j] /= Math.max(norm, 1);
    }
    for (let m = 0; m < ss.length; m++) {
      let yq = 0;
      let sy = 0;
      for (let j = 0; j < d; j++) {
        yq += ys[m][j] * q[j];
        sy += ss[m][j] * ys[m][j];
      }
      const beta = yq / sy;
      for (let j = 0; j < d; j++) q[j] += ss[m][j] * (alphas[m] - beta);
    }
    // direction = -q
    let slope = 0;
    for (let j = 0; j < d; j++) slope -= grad[j] * q[j];
    if (slope >= 0) {
      ss.length = 0;
      ys.length = 0;
      continue;
    }
    let step = 1;
    let next;
    let wNext;
    for (;;) {
      wNext = new Float64Array(d);
      for (let j = 0; j < d; j++) wNext[j] = w[j] - step * q[j];
      next = lossAt(wNext);
      if (next.loss <= loss + 1e-4 * step * slope) break;
      step /= 2;
      if (step < 1e-12) return { w, loss, iterations: iter, converged: false };
    }
    const s = new Float64Array(d);
    const y = new Float64Array(d);
    let sy = 0;
    for (let j = 0; j < d; j++) {
      s[j] = wNext[j] - w[j];
      y[j] = next.grad[j] - grad[j];
      sy += s[j] * y[j];
    }
    if (sy > 1e-12) {
      ss.push(s);
      ys.push(y);
      if (ss.length > memory) {
        ss.shift();
        ys.shift();
      }
    }
    const change = (loss - next.loss) / Math.max(Math.abs(loss), Math.abs(next.loss), 1);
    w = wNext;
    loss = next.loss;
    grad = next.grad;
    if (change <= 2.2e-9) return { w, loss, iterations: iter + 1, converged: true };
  }
  return { w, loss, iterations: maxIterations, converged: false };
}

function nextMoveFitLogit(pos, positions) {
  const keep = positions.filter((p) => pos.target[p] >= 0);
  if (keep.length === 0) throw new Error('no position to fit the next-move model on');
  const fit = nextMoveLbfgs((w) => nextMoveLogitLoss(pos, keep, w), new Float64Array(pos.featureCount));
  if (!fit.converged) throw new Error(`next-move fit did not converge after ${fit.iterations} iterations`);
  return fit.w;
}

// Per position with candidates: softmax top probability and the outside
// features (known before the move).
function nextMoveOutsideRows(pos, scores, positions) {
  const x = [];
  const topP = [];
  const outside = [];
  const rows = [];
  for (const p of positions) {
    const a = pos.posOffsets[p];
    const b = pos.posOffsets[p + 1];
    if (b === a) continue;
    let max = -Infinity;
    for (let c = a; c < b; c++) if (scores[c] > max) max = scores[c];
    let z = 0;
    for (let c = a; c < b; c++) z += Math.exp(scores[c] - max);
    const top = 1 / z;
    topP.push(top);
    outside.push(pos.target[p] < 0 ? 1 : 0);
    rows.push(p);
    const pk = pos.prevKind[p];
    x.push([Math.log1p(b - a), top, 1 - pos.remSafe[p] / pos.safeCells, pos.noops[p] > 0 ? 1 : 0,
      pk === 1 ? 1 : 0, pk === 2 ? 1 : 0, pk === 3 ? 1 : 0]);
  }
  return { x, topP, outside, rows };
}

// Logistic regression on standardized features with L2 on the slopes, by
// Newton's method (eight parameters). Stops on the gradient, as
// loss_cue.fit_logistic's L-BFGS does: when every move stayed inside (or
// left) the candidates the unpenalized intercept has no finite optimum, and
// the fit ends at the limiting share instead of stepping forever.
function nextMoveFitOutside(x, y) {
  const n = x.length;
  const d = NEXT_MOVE_OUTSIDE_FEATURES.length;
  if (n === 0) throw new Error('no position to fit the outside model on');
  const mean = new Array(d).fill(0);
  const std = new Array(d).fill(0);
  for (const row of x) row.forEach((v, j) => { mean[j] += v / n; });
  for (const row of x) row.forEach((v, j) => { std[j] += (v - mean[j]) ** 2 / n; });
  for (let j = 0; j < d; j++) std[j] = std[j] === 0 ? 1 : Math.sqrt(std[j]);
  const xs = x.map((row) => [1, ...row.map((v, j) => (v - mean[j]) / std[j])]);
  const w = new Array(d + 1).fill(0);
  for (let iter = 0; iter < 100; iter++) {
    const g = new Array(d + 1).fill(0);
    const h = Array.from({ length: d + 1 }, () => new Array(d + 1).fill(0));
    for (let i = 0; i < n; i++) {
      let z = 0;
      for (let j = 0; j <= d; j++) z += w[j] * xs[i][j];
      const p = 1 / (1 + Math.exp(-z));
      for (let j = 0; j <= d; j++) {
        g[j] += (p - y[i]) * xs[i][j] / n;
        for (let l = 0; l <= d; l++) h[j][l] += p * (1 - p) * xs[i][j] * xs[i][l] / n;
      }
    }
    for (let j = 1; j <= d; j++) {
      g[j] += 2 * NEXT_MOVE_LOGISTIC_L2 * w[j];
      h[j][j] += 2 * NEXT_MOVE_LOGISTIC_L2;
    }
    if (Math.max(...g.map(Math.abs)) < NEXT_MOVE_OUTSIDE_GRADIENT_TOLERANCE) {
      return { features: [...NEXT_MOVE_OUTSIDE_FEATURES], intercept: w[0], coef: w.slice(1), mean, std };
    }
    const delta = nextMoveSolve(h, g);
    for (let j = 0; j <= d; j++) w[j] -= delta[j];
  }
  throw new Error('outside model did not converge');
}

// Solves a x = b by Gaussian elimination with partial pivoting.
function nextMoveSolve(a, b) {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(m[r][col]) > Math.abs(m[pivot][col])) pivot = r;
    if (m[pivot][col] === 0) throw new Error('singular system in the outside model fit');
    [m[col], m[pivot]] = [m[pivot], m[col]];
    for (let r = col + 1; r < n; r++) {
      const f = m[r][col] / m[col][col];
      for (let k = col; k <= n; k++) m[r][k] -= f * m[col][k];
    }
  }
  const out = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = m[r][n];
    for (let k = r + 1; k < n; k++) s -= m[r][k] * out[k];
    out[r] = s / m[r][r];
  }
  return out;
}

function nextMoveOutsideShare(model, row) {
  if (model.features.join('|') !== NEXT_MOVE_OUTSIDE_FEATURES.join('|')) {
    throw new Error('the outside model was fit on other features');
  }
  let z = model.intercept;
  row.forEach((v, j) => { z += (v - model.mean[j]) / model.std[j] * model.coef[j]; });
  return 1 / (1 + Math.exp(-z));
}

// The games of one board size, each { endedAt, rows }, in time order: keep
// the most recent whole games within the position cap.
function nextMoveRecentWindow(games, cap) {
  const kept = [];
  let total = 0;
  for (let g = games.length - 1; g >= 0; g--) {
    if (total + games[g].rows.length > cap) break;
    total += games[g].rows.length;
    kept.push(games[g]);
  }
  return kept.reverse();
}

// Splits a window of games ({ endedAt, startedAt, rows }, finish order): the
// logit's games are the earlier NEXT_MOVE_LOGIT_SHARE; the outside model's
// are the rest that started at or after the last of those ended. A game open
// across that boundary (another tab) is in neither, since the logit scoring
// it would have seen a game that finished while it was being played.
function nextMoveFitSplit(window) {
  for (const g of window) {
    if (!(g.startedAt <= g.endedAt)) throw new Error(`game ${g.endedAt}: startedAt ${g.startedAt} is not a start at or before its end`);
  }
  const logitGames = Math.floor(window.length * NEXT_MOVE_LOGIT_SHARE);
  const lastLogitEnd = window[logitGames - 1].endedAt;
  const outside = window.slice(logitGames).filter((g) => g.startedAt >= lastLogitEnd);
  if (outside.length === 0) {
    throw new Error(`all ${window.length - logitGames} outside-model games started before the last logit game ended`);
  }
  return { logit: window.slice(0, logitGames), outside };
}

// Fits the readout model on one board size's games ({ endedAt, startedAt,
// rows }, finish order), split by nextMoveFitSplit. Returns { ready: false,
// positions } below NEXT_MOVE_MIN_POSITIONS. A game has at most a few
// hundred positions, so a window that size holds at least three games and
// the logit part is non-empty.
function nextMoveFit(games, board) {
  const window = nextMoveRecentWindow(games, NEXT_MOVE_POSITION_CAP);
  const windowPositions = window.reduce((sum, g) => sum + g.rows.length, 0);
  if (windowPositions < NEXT_MOVE_MIN_POSITIONS) return { ready: false, games: window.length, positions: windowPositions };
  const split = nextMoveFitSplit(window);
  const used = split.logit.concat(split.outside);
  const positions = used.reduce((sum, g) => sum + g.rows.length, 0);
  if (positions < NEXT_MOVE_MIN_POSITIONS) return { ready: false, games: used.length, positions };
  const pos = nextMovePositions(used.map((g) => g.rows), board);
  const logitPositions = [];
  const outsidePositions = [];
  for (let p = 0; p < pos.positionCount; p++) (pos.gameOf[p] < split.logit.length ? logitPositions : outsidePositions).push(p);
  const w = nextMoveFitLogit(pos, logitPositions);
  const scores = nextMoveScores(pos, w);
  const out = nextMoveOutsideRows(pos, scores, outsidePositions);
  const outside = nextMoveFitOutside(out.x, out.outside);
  return {
    ready: true, names: pos.names, groups: pos.groups, weights: Array.from(w), outside,
    games: used.length, positions: pos.positionCount,
    firstEndedAt: used[0].endedAt, lastEndedAt: used[used.length - 1].endedAt,
  };
}

// Per position of one game: the top candidates, plus the actual move when it
// ranks below them, with ranks and probabilities scaled by one minus the
// outside share, each with the feature groups that make it stand out (group
// score minus the position's mean), and the outside share.
function nextMoveReadout(rows, board, model, top = 3, groupsShown = 3) {
  const pos = nextMovePositions([rows], board);
  if (pos.names.join('|') !== model.names.join('|')) throw new Error('the next-move model was fit on other features');
  const w = Float64Array.from(model.weights);
  const scores = nextMoveScores(pos, w);
  const groupNames = [...new Set(model.groups)];
  const groupOf = model.groups.map((g) => groupNames.indexOf(g));
  return rows.map((r, p) => {
    const a = pos.posOffsets[p];
    const b = pos.posOffsets[p + 1];
    if (b === a) return { k: r.k, input: r.input, rank: 0, candidateCount: 0, candidates: [], outsideShare: null };
    const out = nextMoveOutsideRows(pos, scores, [p]);
    const q = nextMoveOutsideShare(model.outside, out.x[0]);
    let max = -Infinity;
    for (let c = a; c < b; c++) if (scores[c] > max) max = scores[c];
    let z = 0;
    for (let c = a; c < b; c++) z += Math.exp(scores[c] - max);
    const contrib = [];
    for (let c = a; c < b; c++) {
      const byGroup = new Array(groupNames.length).fill(0);
      for (let j = pos.indptr[c]; j < pos.indptr[c + 1]; j++) byGroup[groupOf[pos.col[j]]] += pos.val[j] * w[pos.col[j]];
      contrib.push(byGroup);
    }
    const meanContrib = groupNames.map((_, g) => contrib.reduce((sum, row) => sum + row[g], 0) / (b - a));
    const order = Array.from({ length: b - a }, (_, i) => i).sort((i, j) => scores[a + j] - scores[a + i] || i - j);
    const rank = r.target < 0 ? 0 : order.indexOf(r.target) + 1;
    const shown = rank > top ? [...order.slice(0, top), r.target] : order.slice(0, top);
    const candidates = shown.map((i) => {
      const standOut = contrib[i].map((v, g) => v - meanContrib[g]);
      const reasons = groupNames.map((name, g) => ({ group: name, score: standOut[g] }))
        .sort((x, y) => Math.abs(y.score) - Math.abs(x.score)).slice(0, groupsShown);
      return { rank: order.indexOf(i) + 1, index: pos.candIndex[a + i], kind: NEXT_MOVE_KINDS[pos.candKind[a + i]],
        probability: (1 - q) * Math.exp(scores[a + i] - max) / z, isActual: i === r.target, reasons };
    });
    return { k: r.k, input: r.input, rank, candidateCount: b - a, candidates, outsideShare: q };
  });
}

const NextMove = {
  KIND: NEXT_MOVE_KIND,
  KINDS: NEXT_MOVE_KINDS,
  LEVEL: NEXT_MOVE_LEVEL,
  PREFIX_DWELL_MS: NEXT_MOVE_PREFIX_DWELL_MS,
  POSITION_CAP: NEXT_MOVE_POSITION_CAP,
  MIN_POSITIONS: NEXT_MOVE_MIN_POSITIONS,
  LOGIT_SHARE: NEXT_MOVE_LOGIT_SHARE,
  OUTSIDE_FEATURES: NEXT_MOVE_OUTSIDE_FEATURES,
  NO_HOOKS: NEXT_MOVE_NO_HOOKS,
  numberState: nextMoveNumberState,
  effectiveKind: nextMoveEffectiveKind,
  dwellByCell: nextMoveDwellByCell,
  dwellAround: nextMoveDwellAround,
  gameRows: nextMoveGameRows,
  featureNames: nextMoveFeatureNames,
  positions: nextMovePositions,
  scores: nextMoveScores,
  logitLoss: nextMoveLogitLoss,
  lbfgs: nextMoveLbfgs,
  fitLogit: nextMoveFitLogit,
  outsideRows: nextMoveOutsideRows,
  fitOutside: nextMoveFitOutside,
  outsideShare: nextMoveOutsideShare,
  recentWindow: nextMoveRecentWindow,
  fitSplit: nextMoveFitSplit,
  fit: nextMoveFit,
  readout: nextMoveReadout,
};

if (typeof module !== 'undefined' && module.exports) module.exports = NextMove;
