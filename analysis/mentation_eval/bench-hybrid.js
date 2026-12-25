'use strict';
// Measures the replay readout's fit in JS (Node) for today's model and for
// the hybrid two-stage model (next-move-hybrid.js) on one board size, at the
// window two_stage_outside.py uses: the newest whole games that ended before
// the confirmation's first confirming game started, up to CAP_MULTIPLE times
// NextMove.POSITION_CAP positions, split by NextMove.fitSplit. Then scores
// both readouts on that size's confirming games as two_stage_outside.py does
// (log loss of the moves with candidates, outside moves included), so its numbers can be
// checked against the Python harness, and writes the window's gate and
// landing columns for next_move_hybrid_check.py.
//
// Usage: node bench-hybrid.js DATA_DIR CONFIRM_JSON KEY OUT_DIR uniform|mixed CAP_MULTIPLE
// (CAP_MULTIPLE times NextMove.POSITION_CAP is the window; 1 is the app's.)
// (DATA_DIR as for two_stage_window.py; OUT_DIR gets KEY's bench JSON and dump.
// `mixed` passes today's positions and the full matrix to the fit as they
// are, objects of other shapes than the subsets', to measure what one shape
// (`uniform`, next-move-hybrid.js's fitView) saves.)

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const zlib = require('zlib');
const { performance } = require('perf_hooks');

const REPO = path.join(__dirname, '..', '..');
const NextMove = require(path.join(REPO, 'next-move.js'));
const { BOARDS } = require('./build-steps.js');
const Hybrid = require('./next-move-hybrid.js');

// Odd, so the median is one run.
const REPEATS = 5;
const ROW_FIELDS = ['k', 'remSafe', 'prevIndex', 'prevKind', 'index', 'opened', 'gapMs', 'prevOpenedZeros',
  'noopsBefore', 'cands', 'target'];

async function gamesOf(dataDir, key) {
  const byGame = new Map();
  const lines = readline.createInterface({ input: fs.createReadStream(path.join(dataDir, 'steps.jsonl.gz')).pipe(zlib.createGunzip()) });
  for await (const line of lines) {
    if (!line.startsWith(`{"key":${JSON.stringify(key)},`)) continue;
    const r = JSON.parse(line);
    if (!byGame.has(r.endedAt)) byGame.set(r.endedAt, []);
    byGame.get(r.endedAt).push(Object.fromEntries(ROW_FIELDS.map((f) => {
      if (!Object.hasOwn(r, f)) throw new Error(`step row lacks ${f}: rebuild steps.jsonl.gz`);
      return [f, r[f]];
    })));
  }
  return [...byGame.entries()].sort((a, b) => a[0] - b[0])
    .map(([endedAt, rows]) => ({ endedAt, rows: rows.sort((a, b) => a.k - b.k) }));
}

// The traces of `endedAt`'s games of one board size, as JSON lines.
async function traceLinesOf(dataDir, key, endedAt) {
  const out = new Map();
  const lines = readline.createInterface({ input: fs.createReadStream(path.join(dataDir, 'traces.jsonl.gz')).pipe(zlib.createGunzip()) });
  for await (const line of lines) {
    if (/"mode":"([^"]*)"/.exec(line)[1] !== key) continue;
    const e = Number(/"endedAt":(\d+)/.exec(line)[1]);
    if (endedAt.has(e)) out.set(e, line);
  }
  if (out.size !== endedAt.size) throw new Error(`${endedAt.size - out.size} window games have no trace`);
  return out;
}

// Bytes of every typed array the objects (and the objects one level inside
// them) hold, each underlying buffer counted once, its whole length.
function bytesHeld(objects) {
  const buffers = new Set();
  const visit = (o, depth) => {
    for (const v of Object.values(o)) {
      if (ArrayBuffer.isView(v)) buffers.add(v.buffer);
      else if (depth > 0 && v !== null && typeof v === 'object' && !Array.isArray(v)) visit(v, depth - 1);
    }
  };
  for (const o of objects) visit(o, 1);
  return [...buffers].reduce((sum, b) => sum + b.byteLength, 0);
}

// Per scored position (with candidates) of `m`: log probability of the move
// played with the outside share applied, q, and whether it was outside.
function scoreReadout(m, scores, outsideModel) {
  const all = Array.from({ length: m.positionCount }, (_, p) => p);
  const out = NextMove.outsideRows(m, scores, all);
  const logP = [];
  const qs = [];
  out.rows.forEach((p, i) => {
    const q = NextMove.outsideShare(outsideModel, out.x[i]);
    qs.push(q);
    if (out.outside[i] === 1) {
      logP.push(Math.log(q));
      return;
    }
    const a = m.posOffsets[p];
    let max = -Infinity;
    for (let c = a; c < m.posOffsets[p + 1]; c++) if (scores[c] > max) max = scores[c];
    let z = 0;
    for (let c = a; c < m.posOffsets[p + 1]; c++) z += Math.exp(scores[c] - max);
    logP.push(Math.log1p(-q) + scores[a + m.target[p]] - max - Math.log(z));
  });
  const mean = (v) => v.reduce((s, x) => s + x, 0) / v.length;
  return { positions: logP.length, logLoss: -mean(logP), outsidePredicted: mean(qs), outsideObserved: mean(out.outside) };
}

async function main([dataDir, confirmJson, key, outDir, shapes, multipleArg]) {
  const capMultiple = Number(multipleArg);
  if (!['uniform', 'mixed'].includes(shapes) || !(Number.isInteger(capMultiple) && capMultiple >= 1)) {
    throw new Error('usage: node bench-hybrid.js DATA_DIR CONFIRM_JSON KEY OUT_DIR uniform|mixed CAP_MULTIPLE');
  }
  const board = BOARDS[key];
  if (board === undefined) throw new Error(`no board ${key}`);
  const history = JSON.parse(fs.readFileSync(path.join(dataDir, 'history.json')));
  const startOf = (k, endedAt) => {
    const r = history[k].find((h) => h.endedAt === endedAt);
    if (r === undefined) throw new Error(`${k} game ${endedAt} has no history record`);
    return endedAt - r.timeMs;
  };
  const confirming = JSON.parse(fs.readFileSync(confirmJson)).manifest.confirming;
  const firstStart = Math.min(...confirming.map(([k, e]) => startOf(k, e)));
  const confirmingHere = new Set(confirming.filter(([k]) => k === key).map(([, e]) => e));
  const stepsGames = JSON.parse(fs.readFileSync(path.join(dataDir, 'steps-games.json'))).games;
  const emptyTraining = stepsGames.filter((g) => g.key === key && g.endedAt < firstStart && g.rows === 0);
  if (emptyTraining.length > 0) throw new Error(`${emptyTraining.length} training games have no rows; the window here would miss them`);

  const games = (await gamesOf(dataDir, key)).map((g) => ({ ...g, startedAt: startOf(key, g.endedAt) }));
  const training = games.filter((g) => g.endedAt < firstStart);
  const test = games.filter((g) => confirmingHere.has(g.endedAt));
  if (test.length !== confirmingHere.size) throw new Error(`${confirmingHere.size - test.length} confirming games have no rows`);

  // The traces of the window's games, replayed as mind-map-worker.js replays
  // them (parsing included, as the worker parses what it reads).
  const cap = NextMove.POSITION_CAP * capMultiple;
  const window = NextMove.recentWindow(training, cap);
  const split = NextMove.fitSplit(window);
  const used = split.logit.concat(split.outside);
  const traceLines = await traceLinesOf(dataDir, key, new Set(window.map((g) => g.endedAt)));
  const { deps } = require('./build-steps.js').loadModules();
  const replay = () => window.map((g) => {
    const r = NextMove.gameRows(JSON.parse(traceLines.get(g.endedAt)), board, deps, NextMove.NO_HOOKS);
    if (r.status !== 'replayed' || r.rows.length !== g.rows.length) throw new Error(`game ${g.endedAt} replays to other rows`);
    return r.rows;
  });
  const view = (m) => (shapes === 'uniform' ? Hybrid.fitView(m) : m);
  const positionsOf = () => NextMove.positions(used.map((g) => g.rows), board);
  const pos0 = positionsOf();
  const logitPositions = [];
  const outsidePositions = [];
  for (let p = 0; p < pos0.positionCount; p++) (pos0.gameOf[p] < split.logit.length ? logitPositions : outsidePositions).push(p);
  const clock = () => performance.now() / 1000;

  // Today's readout after the replay (NextMove.fit's work).
  const today = () => {
    const s0 = clock();
    const pos = positionsOf();
    const s1 = clock();
    const w = NextMove.fitLogit(view(pos), logitPositions);
    const out = NextMove.outsideRows(pos, NextMove.scores(pos, w), outsidePositions);
    const outsideModel = NextMove.fitOutside(out.x, out.outside);
    const s2 = clock();
    return { w, outsideModel, bytes: bytesHeld([pos]), seconds: { positions: s1 - s0, fit: s2 - s1 } };
  };
  // The hybrid's, on the same games.
  const hybrid = () => {
    const s = [clock()];
    const pos = positionsOf();
    s.push(clock());
    const h = Hybrid.hybridMatrix(used.map((g) => g.rows), pos, board);
    s.push(clock());
    const inputs = Hybrid.hybridFitInputs(pos, h, logitPositions);
    s.push(clock());
    const wFull = NextMove.fitLogit(view(h.full), inputs.positions);
    s.push(clock());
    const wLocal = Hybrid.fitLocal(inputs);
    s.push(clock());
    const wJump = Hybrid.fitJump(inputs);
    s.push(clock());
    const model = { wFull, wLocal, wJump, stays: inputs.local.positionCount, jumps: inputs.jump.positionCount };
    const out = NextMove.outsideRows(pos, Hybrid.hybridLogProbs(h.full, h, model), outsidePositions);
    const outsideModel = NextMove.fitOutside(out.x, out.outside);
    s.push(clock());
    const names = ['positions', 'matrix', 'fitInputs', 'fullFit', 'stayFit', 'jumpFit', 'outsideFit'];
    return { model, h, outsideModel, bytes: bytesHeld([pos, h, inputs]),
      seconds: Object.fromEntries(names.map((n, i) => [n, s[i + 1] - s[i]])) };
  };

  // REPEATS rounds of replay, today's fit, the hybrid's, in that order.
  const runs = { replay: [], today: [], hybrid: [] };
  let last = null;
  for (let r = 0; r < REPEATS; r++) {
    const s = clock();
    replay();
    runs.replay.push(clock() - s);
    const a = today();
    const b = hybrid();
    runs.today.push(a.seconds);
    runs.hybrid.push(b.seconds);
    last = { today: a, hybrid: b };
  }
  const median = (v) => [...v].sort((x, y) => x - y)[Math.floor(v.length / 2)];
  const total = (sec) => Object.values(sec).reduce((x, y) => x + y, 0);
  const medians = {
    replay: median(runs.replay),
    today: median(runs.today.map(total)), hybrid: median(runs.hybrid.map(total)),
    todayParts: Object.fromEntries(Object.keys(runs.today[0]).map((k) => [k, median(runs.today.map((x) => x[k]))])),
    hybridParts: Object.fromEntries(Object.keys(runs.hybrid[0]).map((k) => [k, median(runs.hybrid.map((x) => x[k]))])),
  };
  const wBase = last.today.w;
  const baseOutside = last.today.outsideModel;
  const { model, h } = last.hybrid;
  const hybridOutside = last.hybrid.outsideModel;
  const pos = pos0;

  // Scores on the confirming games.
  const testPos = NextMove.positions(test.map((g) => g.rows), board);
  const testH = Hybrid.hybridMatrix(test.map((g) => g.rows), testPos, board);
  const scored = {
    base: scoreReadout(testPos, NextMove.scores(testPos, wBase), baseOutside),
    hybrid: scoreReadout(testPos, Hybrid.hybridLogProbs(testH.full, testH, model), hybridOutside),
  };

  // The window's gate and landing columns, dense, for next_move_hybrid_check.py.
  const base = pos.featureCount;
  const width = Hybrid.GATE_COLUMNS + Hybrid.LANDING_COLUMNS;
  const dense = new Float32Array(pos.candidateCount * width);
  for (let c = 0; c < pos.candidateCount; c++) {
    for (let j = h.full.indptr[c]; j < h.full.indptr[c + 1]; j++) {
      if (h.full.col[j] >= base) dense[c * width + h.full.col[j] - base] = h.full.val[j];
    }
  }
  const prefix = key.replace(/[^A-Za-z0-9]/g, '_');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, `${prefix}.hybrid-cols.f32`), Buffer.from(dense.buffer));
  fs.writeFileSync(path.join(outDir, `${prefix}.is-jump.u8`), Buffer.from(h.isJump.buffer));
  const report = {
    key, firstStart, cap, windowGames: window.length, logitGames: split.logit.length, outsideGames: split.outside.length,
    usedGameEndedAt: used.map((g) => g.endedAt),
    positions: pos.positionCount, candidates: pos.candidateCount, baseNonzeros: pos.indptr[pos.candidateCount],
    fullNonzeros: h.full.indptr[h.full.candidateCount], stays: model.stays, jumps: model.jumps, shapes, repeats: REPEATS,
    seconds: { medians, runs }, typedArrayBytes: { today: last.today.bytes, hybrid: last.hybrid.bytes },
    testPositions: testPos.positionCount, scored,
  };
  fs.writeFileSync(path.join(outDir, `${prefix}.bench.json`), JSON.stringify(report, null, 1) + '\n');
  console.log(JSON.stringify({ key, shapes, medians, scored }));
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error);
  process.exit(1);
});
