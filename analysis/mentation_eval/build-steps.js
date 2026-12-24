'use strict';
// Turn every traced Standard game into prediction rows: one row per effective
// move after the first reveal, holding what was knowable just before it (the
// candidate moves the visible clues prove, each with its deducible-since age
// and proof level) and what the player did next (cell, action, press-to-press
// gap) plus the reason annotations of that move (mind-map technique class).
// Every candidate carries its technique class too, so a position shows which
// patterns the board offered as well as the one the player used, and every
// move carries where on the board its deciding button event happened
// (actionXY, cell units) and, for an open or a chord, where its left press
// happened (pressXY): a release on another square than the press means the
// pointer moved while the button was down.
//
// The positions and candidates come from next-move.js (NextMove.gameRows),
// the same code the app's next-move readout fits on; this file adds the
// analysis-only fields (technique class, press-to-press gap, pointer
// annotations, lead-time cursor) through its hooks. Technique classes use
// mind-map.js, so they match the training page.
//
// Usage: node build-steps.js DATA_DIR [--workers N]
//   reads DATA_DIR/traces.jsonl.gz (extract_idb.py), writes DATA_DIR/steps.jsonl.gz
//   and DATA_DIR/steps-games.json: the SHA-256 of those steps bytes, of the
//   traces bytes read, and of each code file that built the rows (STEPS_CODE)
//   and, for every Standard trace read, its key, endedAt, replay status, and
//   row count, so a reader can tell a game that was not replayed from one
//   with no move and these rows from rows of another extract or other code.
//   Every hash is of the bytes the run used: the code files are read once,
//   hashed, and copied into a private snapshot that the run loads instead of
//   the working tree, the traces are hashed as they are read, and the steps
//   as they are written.

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const vm = require('vm');
const zlib = require('zlib');
const { Worker, isMainThread, parentPort } = require('worker_threads');

const REPO = path.join(__dirname, '..', '..');
// Every file whose code decides the rows (coach.js is training-core.js's).
const STEPS_CODE = Object.freeze(['analysis/mentation_eval/build-steps.js', 'next-move.js', 'guardian-angel.js',
  'training-core.js', 'coach.js', 'board-grid.js', 'mind-map.js', 'solver.js', 'rng.js']);
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const NextMove = require(path.join(REPO, 'next-move.js'));
const BOARDS = Object.freeze({
  '9x9/10@standard': { width: 9, height: 9, mines: 10 },
  '16x16/40@standard': { width: 16, height: 16, mines: 40 },
  '30x16/99@standard': { width: 30, height: 16, mines: 99 },
});
// Same press-matching window as mind-map.js (matchLdown).
const PRESS_MATCH_MS = 2000;
// Live-intent horizons: the cursor as seen this long before the press, and
// again HEADING_MS earlier for its direction of travel.
const CURSOR_LEADS_MS = Object.freeze([100, 200, 400]);
const HEADING_MS = 50;

function loadModules() {
  globalThis.BoardGrid = require(path.join(REPO, 'board-grid.js'));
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

// Field order of a steps.jsonl.gz row.
const ROW_FIELDS = Object.freeze(['key', 'endedAt', 'outcome', 'k', 'remSafe', 'revealedCount', 'flagCount',
  'prevIndex', 'prevKind', 'prevOpenedZeros', 'index', 'kind', 'opened', 'gapMs', 'noopsBefore', 'techId', 'tier', 'cands', 'candTech',
  'target', 'actionXY', 'pressXY', 'pointer', 'cursorLead']);

// A candidate's technique class, as mindMapClassifyStep would name the move
// that plays it in the position it was read from.
function candidateTech(cand, view, board, proof) {
  let kind;
  if (cand[1] === NextMove.KIND.chord) kind = cand[4] === 1 ? 'chord-single' : 'chord-multi';
  else if (cand[1] === NextMove.KIND.flag) kind = 'flag';
  else kind = 'reveal';
  return mindMapClassifyStep({ kind, index: cand[0] }, view, board, proof).techId;
}

function buildGame(trace, board, deps) {
  const ldownEvents = trace.events.filter((e) => e.kind === 'ldown');
  const ldowns = ldownEvents.map((e) => e.t);
  const ldownAt = new Map(ldownEvents.map((e) => [e.t, e]));
  let ldPtr = 0;
  const pressOf = (step) => {
    if (step.kind === 'flag' || step.kind === 'unflag') return step.t;
    while (ldPtr + 1 < ldowns.length && ldowns[ldPtr + 1] <= step.t) ldPtr++;
    return ldPtr < ldowns.length && ldowns[ldPtr] <= step.t && step.t - ldowns[ldPtr] <= PRESS_MATCH_MS ? ldowns[ldPtr] : null;
  };
  // The button event that decided each move (the release for an open or a
  // chord, the right press for a flag): where the pointer was decides the square.
  const actionEvents = new Map(trace.events.filter((e) => (e.kind === 'lup' || e.kind === 'rdown') && Number.isInteger(e.index))
    .map((e) => [e.t + ':' + e.index, e]));
  let layouts = null;
  let prevPressT = null;
  const hooks = {
    before: (event, view, { proof, willReveal, willFlag, willChord, chordCovered }) => {
      let tech = null;
      if (willReveal || willFlag) {
        tech = mindMapClassifyStep({ kind: willFlag ? 'flag' : 'reveal', index: event.index }, view, board, proof);
      } else if (willChord) {
        tech = mindMapClassifyStep({ kind: chordCovered === 1 ? 'chord-single' : 'chord-multi', index: event.index },
          view, board, proof);
      }
      return { revealedCount: view.revealedCount, flagCount: view.flagged.reduce((a, b) => a + b, 0),
        techId: tech === null ? null : tech.techId, tier: tech === null ? null : tech.tier, proof,
        lightView: { revealed: new Uint8Array(view.revealed), flagged: new Uint8Array(view.flagged),
          adjacent: view.adjacent, around: view.around } };
    },
    start: (step) => {
      prevPressT = pressOf(step);
    },
    row: (s, prev, b) => {
      if (layouts === null) layouts = mindMapLayoutsOf(trace, board);
      const pressT = pressOf(s);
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
      const candTech = b.cands.map((c) => candidateTech(c, b.lightView, board, b.proof));
      const action = actionEvents.get(s.t + ':' + s.index);
      if (action === undefined || !Number.isFinite(action.x) || !Number.isFinite(action.y)) {
        throw new Error(`trace ${trace.endedAt}: no button event with a position for the move at t=${s.t}`);
      }
      const cellXY = (e) => {
        if (!Number.isFinite(e.x) || !Number.isFinite(e.y)) {
          throw new Error(`trace ${trace.endedAt}: ${e.kind} at t=${e.t} has no position`);
        }
        return mindMapToCell(mindMapLayoutAt(layouts, e.t), e.x, e.y).map((v) => Math.round(v * 100) / 100);
      };
      const actionXY = cellXY(action);
      // Where the left press that began an open or a chord happened: a release
      // on another square means the pointer moved while the button was down.
      const pressXY = s.kind === 'flag' || s.kind === 'unflag' || pressT === null ? null : cellXY(ldownAt.get(pressT));
      // Empty squares the previous move opened (a reveal or a chord flood; for
      // move 1 the first reveal, which flags placed first can keep to one
      // square): marks when the board first opens up.
      const fields = { key: trace.mode, endedAt: trace.endedAt, outcome: trace.outcome, prevOpenedZeros: prev.openedZeros,
        revealedCount: b.revealedCount, flagCount: b.flagCount, candTech, actionXY, pressXY,
        gapMs: pressT !== null && prevPressT !== null ? pressT - prevPressT : null,
        techId: b.techId, tier: b.tier, pointer, cursorLead };
      prevPressT = pressT;
      return fields;
    },
  };
  const result = NextMove.gameRows(trace, board, deps, hooks);
  for (const r of result.rows) {
    if (r.target >= 0 && r.candTech[r.target] !== r.techId) {
      throw new Error(`trace ${trace.endedAt} move ${r.k}: candidate class ${r.candTech[r.target]} differs from the move's ${r.techId}`);
    }
  }
  return { status: result.status,
    rows: result.rows.map((r) => Object.fromEntries(ROW_FIELDS.map((f) => {
      if (!Object.hasOwn(r, f)) throw new Error(`step row lacks ${f}`);
      return [f, r[f]];
    }))) };
}

// Reads each STEPS_CODE file once, hashes those bytes, and runs main from a
// copy of them, so a file edited (and perhaps restored) in the working tree
// during the run cannot change the rows or be certified as their code.
async function runFromSnapshot(args) {
  const snapshot = fs.mkdtempSync(path.join(os.tmpdir(), 'build-steps-'));
  try {
    const code = {};
    for (const rel of STEPS_CODE) {
      const bytes = fs.readFileSync(path.join(REPO, rel));
      code[rel] = sha256(bytes);
      fs.mkdirSync(path.dirname(path.join(snapshot, rel)), { recursive: true });
      fs.writeFileSync(path.join(snapshot, rel), bytes);
    }
    await require(path.join(snapshot, 'analysis', 'mentation_eval', 'build-steps.js')).main(args, code);
  } finally {
    fs.rmSync(snapshot, { recursive: true });
  }
}

async function main(args, code) {
  const dataDir = args[0];
  if (dataDir === undefined) throw new Error('usage: node build-steps.js DATA_DIR [--workers N]');
  const wi = args.indexOf('--workers');
  const workerCount = wi === -1 ? Math.max(1, os.cpus().length - 2) : Number(args[wi + 1]);
  const out = zlib.createGzip();
  const stepsHash = crypto.createHash('sha256');
  out.on('data', (chunk) => stepsHash.update(chunk));
  const sink = fs.createWriteStream(path.join(dataDir, 'steps.jsonl.gz'));
  out.pipe(sink);
  const status = {};
  const games = [];
  let rowCount = 0;
  const queue = [];
  const tracesFile = fs.createReadStream(path.join(dataDir, 'traces.jsonl.gz'));
  const tracesHash = crypto.createHash('sha256');
  tracesFile.on('data', (chunk) => tracesHash.update(chunk));
  const tracesRead = new Promise((resolve, reject) => { tracesFile.on('close', resolve); tracesFile.on('error', reject); });
  const lines = readline.createInterface({ input: tracesFile.pipe(zlib.createGunzip()) });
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
      games.push({ key: msg.key, endedAt: msg.endedAt, status: msg.status, rows: msg.rows.length });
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
  games.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.endedAt - b.endedAt));
  await tracesRead;
  const tracesSha256 = tracesHash.digest('hex');
  const stepsSha256 = stepsHash.digest('hex');
  fs.writeFileSync(path.join(dataDir, 'steps-games.json'), JSON.stringify({ stepsSha256, tracesSha256, code, games }) + '\n');
  console.log(JSON.stringify({ games: queue.length, status, rows: rowCount }));
}

if (isMainThread && require.main === module) {
  runFromSnapshot(process.argv.slice(2)).catch((error) => {
    console.error(error);
    process.exit(1);
  });
} else if (isMainThread) {
  module.exports = { BOARDS, CURSOR_LEADS_MS, HEADING_MS, loadModules, buildGame, main };
} else {
  const { deps } = loadModules();
  parentPort.on('message', (line) => {
    if (line === null) {
      process.exit(0);
    }
    const trace = JSON.parse(line);
    const result = buildGame(trace, BOARDS[trace.mode], deps);
    parentPort.postMessage({ key: trace.mode, endedAt: trace.endedAt, status: result.status,
      rows: result.rows.map((r) => JSON.stringify(r)) });
  });
}
