'use strict';
// Turn every traced Standard game into prediction rows: one row per effective
// move after the first reveal, holding what was knowable just before it (the
// candidate moves the visible clues prove, each with its deducible-since age
// and proof level) and what the player did next (cell, action, press-to-press
// gap) plus the reason annotations of that move (mind-map technique class).
//
// Replays use TrainingCore.replay and GuardianAngel.proveLevels exactly as
// mind-map.js does, so ages and technique classes match the training page.
//
// Usage: node build-steps.js DATA_DIR [--workers N]
//   reads DATA_DIR/traces.jsonl.gz (extract_idb.py), writes DATA_DIR/steps.jsonl.gz

const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const vm = require('vm');
const zlib = require('zlib');
const { Worker, isMainThread, parentPort } = require('worker_threads');

const REPO = path.join(__dirname, '..', '..');
const BOARDS = Object.freeze({
  '9x9/10@standard': { width: 9, height: 9, mines: 10 },
  '16x16/40@standard': { width: 16, height: 16, mines: 40 },
  '30x16/99@standard': { width: 30, height: 16, mines: 99 },
});
// Same press-matching window as mind-map.js (matchLdown).
const PRESS_MATCH_MS = 2000;
const KIND_CODE = Object.freeze({ reveal: 0, flag: 1, chord: 2, unflag: 3 });
const LEVEL_CODE = Object.freeze({ counting: 0, overlap: 1, allNumbers: 2, mineTotal: 3 });
const FACT_MINE = 1;
const FACT_SAFE = 2;
// Live-intent horizons: the cursor as seen this long before the press, and
// again HEADING_MS earlier for its direction of travel.
const CURSOR_LEADS_MS = Object.freeze([100, 200, 400]);
const HEADING_MS = 50;
// Cursor dwell before the previous move took effect, as a gaze proxy known at
// prediction time: [from, to) ms relative to the previous move.
const PREFIX_DWELL_WINDOWS_MS = Object.freeze([[-1000, 0], [-4000, -1000], [-15000, -4000]]);

function loadModules() {
  globalThis.GuardianAngel = require(path.join(REPO, 'guardian-angel.js'));
  globalThis.TrainingCore = require(path.join(REPO, 'training-core.js'));
  // mind-map.js exports only its page API; loading the source as a script
  // exposes its pure classifier (mindMapClassifyStep) without editing a
  // shipped file and its worker cache tags.
  vm.runInThisContext(fs.readFileSync(path.join(REPO, 'mind-map.js'), 'utf8'), { filename: 'mind-map.js' });
  return {
    deps: {
      randomPlacement: require(path.join(REPO, 'solver.js')).randomPlacement,
      fromSeed: require(path.join(REPO, 'rng.js')).fromSeed,
      rngVersion: require(path.join(REPO, 'rng.js')).VERSION,
    },
  };
}

function effectiveKind(kind) {
  if (kind === 'reveal' || kind === 'flag' || kind === 'unflag') return kind;
  if (kind === 'chord-single' || kind === 'chord-multi') return 'chord';
  return null;
}

function numberState(view, idx) {
  let flags = 0;
  let covered = 0;
  for (const n of view.around[idx]) {
    if (view.flagged[n]) flags++;
    else if (!view.revealed[n]) covered++;
  }
  return { flags, covered, rem: view.adjacent[idx] - flags };
}

// Cursor in board-cell coordinates (cell (c, r) spans [c, c+1) x [r, r+1)) at
// time t: the last pointer sample at or before t, through the layout active then.
function cursorAt(trace, layouts, t) {
  const st = trace.sampleT;
  let lo = 0;
  let hi = st.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (st[mid] <= t) lo = mid + 1;
    else hi = mid;
  }
  const layout = mindMapLayoutAt(layouts, t);
  // Every stored trace samples the pointer from before its first press and
  // records a layout at t=0; a gap here is a capture bug to surface.
  if (lo === 0 || layout === null) throw new Error(`trace ${trace.endedAt}: no cursor sample or layout at t=${t}`);
  const [x, y] = mindMapToCell(layout, trace.sampleX[lo - 1], trace.sampleY[lo - 1]);
  return [Math.round(x * 100) / 100, Math.round(y * 100) / 100];
}

// Milliseconds the cursor spent over each board cell during [t0, t1): each
// pointer sample holds until the next one.
function dwellByCell(trace, layouts, t0, t1, board) {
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
  for (let i = Math.max(0, lo - 1); i < st.length && st[i] < t1; i++) {
    const from = Math.max(st[i], t0);
    const to = Math.min(i + 1 < st.length ? st[i + 1] : t1, t1);
    if (to <= from) continue;
    const [x, y] = mindMapToCell(mindMapLayoutAt(layouts, from), trace.sampleX[i], trace.sampleY[i]);
    const cx = Math.floor(x);
    const cy = Math.floor(y);
    if (cx < 0 || cy < 0 || cx >= board.width || cy >= board.height) continue;
    const idx = cy * board.width + cx;
    out.set(idx, (out.get(idx) || 0) + (to - from));
  }
  return out;
}

// Dwell over the 3x3 block centred on cell idx.
function dwellAround(dwell, idx, width) {
  const x = idx % width;
  const y = Math.floor(idx / width);
  let ms = 0;
  for (const [cell, cellMs] of dwell) {
    if (Math.abs(cell % width - x) <= 1 && Math.abs(Math.floor(cell / width) - y) <= 1) ms += cellMs;
  }
  return Math.round(ms);
}

function buildGame(trace, board, deps) {
  const cellCount = board.width * board.height;
  const firstProvenStep = new Int32Array(cellCount).fill(-1);
  const chordReadyStep = new Int32Array(cellCount).fill(-1);
  const groupCounts = new Map();
  let proof;
  let lastRevealedCount = -1;
  let eff = 0;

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
      const st = numberState(view, i);
      if (st.rem === 0 && st.covered > 0) {
        if (chordReadyStep[i] === -1) chordReadyStep[i] = eff - 1;
        chordReady[i] = 1;
        // [idx, kind, age, level, extra]: extra = cells the chord opens
        cands.push([i, KIND_CODE.chord, eff - 1 - chordReadyStep[i], LEVEL_CODE.counting, st.covered]);
      }
    }
    for (const [idx, fact] of proof.facts) {
      if (view.revealed[idx] || view.flagged[idx]) continue;
      const age = eff - 1 - firstProvenStep[idx];
      const level = LEVEL_CODE[proof.levelOf.get(idx)];
      if (fact === FACT_SAFE) {
        // extra = 1 when an already chord-ready number could open this cell
        cands.push([idx, KIND_CODE.reveal, age, level, view.around[idx].some((n) => chordReady[n]) ? 1 : 0]);
      } else if (fact === FACT_MINE) {
        // extra = numbers this flag would make chord-ready
        let completes = 0;
        for (const n of view.around[idx]) {
          if (!view.revealed[n] || view.adjacent[n] === 0) continue;
          const st = numberState(view, n);
          if (st.rem === 1 && st.covered > 1) completes++;
        }
        cands.push([idx, KIND_CODE.flag, age, level, completes]);
      }
    }
    const remSafe = view.safeCount - view.revealedCount;
    let willChord = false;
    let tech = null;
    if (willReveal || willFlag) {
      tech = mindMapClassifyStep({ kind: willFlag ? 'flag' : 'reveal', index: event.index }, view, board, proof);
    } else if (event.kind === 'lup' && view.revealed[event.index] && view.adjacent[event.index] > 0) {
      const st = numberState(view, event.index);
      if (st.covered > 0 && st.rem === 0) {
        willChord = true;
        tech = mindMapClassifyStep({ kind: st.covered === 1 ? 'chord-single' : 'chord-multi', index: event.index },
          view, board, proof);
      }
    }
    const before = { cands, remSafe, revealedCount: view.revealedCount, flagCount: view.flagged.reduce((a, b) => a + b, 0),
      techId: tech === null ? null : tech.techId, tier: tech === null ? null : tech.tier,
      lightView: { revealed: new Uint8Array(view.revealed), flagged: new Uint8Array(view.flagged),
        adjacent: view.adjacent, around: view.around } };
    if (willReveal || willFlag || willUnflag || willChord) eff++;
    return before;
  });
  if (replay.status !== 'replayed') return { status: replay.status, rows: [] };

  const ldowns = trace.events.filter((e) => e.kind === 'ldown').map((e) => e.t);
  let ldPtr = 0;
  const pressOf = (step) => {
    if (step.kind === 'flag' || step.kind === 'unflag') return step.t;
    while (ldPtr + 1 < ldowns.length && ldowns[ldPtr + 1] <= step.t) ldPtr++;
    return ldPtr < ldowns.length && ldowns[ldPtr] <= step.t && step.t - ldowns[ldPtr] <= PRESS_MATCH_MS ? ldowns[ldPtr] : null;
  };

  const layouts = mindMapLayoutsOf(trace, board);
  const rows = [];
  let prev = null;
  let noopsBefore = 0;
  let k = 0;
  for (const s of replay.steps) {
    if (s.kind === 'first-reveal') {
      prev = { index: s.index, kind: 'reveal', pressT: pressOf(s), t: s.t };
      continue;
    }
    if (prev === null) continue;
    if (s.kind.startsWith('noop-')) {
      noopsBefore++;
      continue;
    }
    const kind = effectiveKind(s.kind);
    const pressT = pressOf(s);
    const b = s.before;
    const targetCand = b.cands.findIndex((c) => c[0] === s.index && c[1] === KIND_CODE[kind]);
    k++;
    const triggerGap = s.t - prev.t;
    // Post-hoc pointer annotations over the interval, exactly as mind-map.js
    // measures them; they use cursor samples after the previous move, so they
    // explain a move and never feed a prefix-only prediction.
    const dis = triggerGap >= MIND_MAP_MIN_GAP_MS && triggerGap <= MIND_MAP_MAX_GAP_MS
      ? mindMapDissectInterval(trace, layouts, prev.t, s.t, prev.index, s.index, pressT, board, b.lightView, true)
      : null;
    const pointer = dis === null || !dis.valid ? null : {
      preDownHoverMs: dis.preDownHoverMs, departMs: dis.departMs, detourMs: dis.detourMs,
      slowOnClueMs: dis.slowOnClueMs, hoverMs: dis.hoverMs, driftMs: dis.driftMs, fastMs: dis.fastMs,
      pathRatio: dis.pathRatio,
    };
    // Per lead L: [x, y, x', y'] = cursor at press-L and at press-L-HEADING_MS,
    // or null when press-L is not after the previous move took effect (the
    // candidate set would not exist yet) or the press time is unknown.
    const cursorLead = CURSOR_LEADS_MS.map((lead) => {
      if (pressT === null || pressT - lead <= prev.t) return null;
      return [...cursorAt(trace, layouts, pressT - lead), ...cursorAt(trace, layouts, pressT - lead - HEADING_MS)];
    });
    // Appended to each candidate: cursor dwell (ms) over its 3x3 block in each
    // PREFIX_DWELL_WINDOWS_MS window.
    const windows = PREFIX_DWELL_WINDOWS_MS.map(([from, to]) => dwellByCell(trace, layouts, prev.t + from, prev.t + to, board));
    for (const c of b.cands) {
      for (const dwell of windows) c.push(dwellAround(dwell, c[0], board.width));
    }
    rows.push({
      key: trace.mode, endedAt: trace.endedAt, outcome: trace.outcome, k,
      remSafe: b.remSafe, revealedCount: b.revealedCount, flagCount: b.flagCount,
      prevIndex: prev.index, prevKind: KIND_CODE[prev.kind],
      index: s.index, kind: KIND_CODE[kind], opened: s.opened,
      gapMs: pressT !== null && prev.pressT !== null ? pressT - prev.pressT : null,
      noopsBefore, techId: b.techId, tier: b.tier,
      cands: b.cands, target: targetCand, pointer, cursorLead,
    });
    prev = { index: s.index, kind, pressT, t: s.t };
    noopsBefore = 0;
  }
  return { status: 'replayed', rows };
}

async function main() {
  const args = process.argv.slice(2);
  const dataDir = args[0];
  if (dataDir === undefined) throw new Error('usage: node build-steps.js DATA_DIR [--workers N]');
  const wi = args.indexOf('--workers');
  const workerCount = wi === -1 ? Math.max(1, os.cpus().length - 2) : Number(args[wi + 1]);
  const out = zlib.createGzip();
  const sink = fs.createWriteStream(path.join(dataDir, 'steps.jsonl.gz'));
  out.pipe(sink);
  const status = {};
  let rowCount = 0;
  const queue = [];
  const lines = readline.createInterface({ input: fs.createReadStream(path.join(dataDir, 'traces.jsonl.gz')).pipe(zlib.createGunzip()) });
  for await (const line of lines) {
    const mode = /"mode":"([^"]*)"/.exec(line)[1];
    if (Object.hasOwn(BOARDS, mode)) queue.push(line);
  }
  let next = 0;
  await Promise.all(Array.from({ length: workerCount }, () => new Promise((resolve, reject) => {
    const worker = new Worker(__filename);
    const feed = () => {
      if (next >= queue.length) {
        worker.postMessage(null);
        return;
      }
      worker.postMessage(queue[next++]);
    };
    worker.on('message', (msg) => {
      status[msg.status] = (status[msg.status] || 0) + 1;
      for (const row of msg.rows) out.write(row + '\n');
      rowCount += msg.rows.length;
      feed();
    });
    worker.on('error', reject);
    worker.on('exit', (code) => (code === 0 ? resolve() : reject(new Error('worker exit ' + code))));
    feed();
  })));
  out.end();
  await new Promise((resolve, reject) => { sink.on('finish', resolve); sink.on('error', reject); });
  console.log(JSON.stringify({ games: queue.length, status, rows: rowCount }));
}

if (isMainThread && require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
} else if (isMainThread) {
  module.exports = { BOARDS, KIND_CODE, LEVEL_CODE, CURSOR_LEADS_MS, HEADING_MS, PREFIX_DWELL_WINDOWS_MS, loadModules, buildGame };
} else {
  const { deps } = loadModules();
  parentPort.on('message', (line) => {
    if (line === null) {
      process.exit(0);
    }
    const trace = JSON.parse(line);
    const result = buildGame(trace, BOARDS[trace.mode], deps);
    parentPort.postMessage({ status: result.status, rows: result.rows.map((r) => JSON.stringify(r)) });
  });
}
