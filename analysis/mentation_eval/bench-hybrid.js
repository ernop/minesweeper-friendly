'use strict';
// Measures the replay readout's fit in JS (Node) for today's model and for
// the hybrid two-stage model (next-move-hybrid.js) on one board size, at the
// window two_stage_outside.py uses: the newest whole games that ended before
// the confirmation's first confirming game started, up to
// NextMove.POSITION_CAP positions, split by NextMove.fitSplit. Then scores
// both readouts on that size's confirming games as two_stage_outside.py does
// (log loss of every move, outside moves included), so its numbers can be
// checked against the Python harness, and writes the window's gate and
// landing columns for next_move_hybrid_check.py.
//
// Usage: node bench-hybrid.js DATA_DIR CONFIRM_JSON KEY OUT_DIR
// (DATA_DIR as for two_stage_window.py; OUT_DIR gets KEY's bench JSON and dump.)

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

const memory = () => {
  const m = process.memoryUsage();
  return { rssMb: m.rss / 2 ** 20, heapUsedMb: m.heapUsed / 2 ** 20, arrayBuffersMb: m.arrayBuffers / 2 ** 20 };
};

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

async function main([dataDir, confirmJson, key, outDir]) {
  if (outDir === undefined) throw new Error('usage: node bench-hybrid.js DATA_DIR CONFIRM_JSON KEY OUT_DIR');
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

  const t = {};
  const mem = {};
  const lap = (name, fn) => {
    const s = performance.now();
    const v = fn();
    t[name] = (performance.now() - s) / 1000;
    mem[name] = memory();
    return v;
  };
  mem.start = memory();
  const window = NextMove.recentWindow(training, NextMove.POSITION_CAP);
  const split = NextMove.fitSplit(window);
  const used = split.logit.concat(split.outside);
  const pos = lap('positions', () => NextMove.positions(used.map((g) => g.rows), board));
  const logitPositions = [];
  const outsidePositions = [];
  for (let p = 0; p < pos.positionCount; p++) (pos.gameOf[p] < split.logit.length ? logitPositions : outsidePositions).push(p);

  // Today's readout (NextMove.fit after its positions).
  // Today's fit gets the same object shape as the hybrid's, so its timing is not
  // slowed by the shapes the hybrid code passes to the same functions.
  const wBase = lap('baseFit', () => NextMove.fitLogit(Hybrid.fitView(pos), logitPositions));
  const baseOutside = lap('baseOutsideFit', () => {
    const out = NextMove.outsideRows(pos, NextMove.scores(pos, wBase), outsidePositions);
    return NextMove.fitOutside(out.x, out.outside);
  });

  // The hybrid on the same positions.
  const h = lap('hybridMatrix', () => Hybrid.hybridMatrix(used.map((g) => g.rows), pos, board));
  const model = lap('hybridFits', () => Hybrid.hybridFit(pos, h, logitPositions));
  const hybridOutside = lap('hybridOutsideFit', () => {
    const lp = Hybrid.hybridLogProbs(h.full, h, model);
    const out = NextMove.outsideRows(pos, lp, outsidePositions);
    return NextMove.fitOutside(out.x, out.outside);
  });

  // Each fit REPEATS times, alternating, on a busy PC: medians.
  const inputs = lap('hybridFitInputs', () => Hybrid.hybridFitInputs(pos, h, logitPositions));
  const runs = { base: [], full: [], local: [], jump: [] };
  const fitOf = { base: () => NextMove.fitLogit(Hybrid.fitView(pos), logitPositions), full: () => Hybrid.fitFull(h, inputs),
    local: () => Hybrid.fitLocal(inputs), jump: () => Hybrid.fitJump(inputs) };
  for (let r = 0; r < REPEATS; r++) {
    for (const name of Object.keys(runs)) {
      const s = performance.now();
      fitOf[name]();
      runs[name].push((performance.now() - s) / 1000);
    }
  }
  const median = (v) => [...v].sort((x, y) => x - y)[Math.floor(v.length / 2)];
  const fitMedians = Object.fromEntries(Object.entries(runs).map(([k, v]) => [k, median(v)]));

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
    key, firstStart, windowGames: window.length, logitGames: split.logit.length, outsideGames: split.outside.length,
    usedGameEndedAt: used.map((g) => g.endedAt),
    positions: pos.positionCount, candidates: pos.candidateCount, baseNonzeros: pos.indptr[pos.candidateCount],
    fullNonzeros: h.full.indptr[h.full.candidateCount], stays: model.stays, jumps: model.jumps,
    seconds: t, fitSeconds: { medians: fitMedians, runs }, memory: mem, scored,
  };
  fs.writeFileSync(path.join(outDir, `${prefix}.bench.json`), JSON.stringify(report, null, 1) + '\n');
  console.log(JSON.stringify({ key, fitMedians, scored }));
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error);
  process.exit(1);
});
