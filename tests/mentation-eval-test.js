'use strict';

// Known answers for analysis/mentation_eval/build-steps.js: candidate sets,
// deducible-since ages, press-to-press gaps, no-op counting, unproven moves,
// lead-time cursor positions, and per-candidate cursor dwell on a hand-built
// 9x9 game; build-features.js's feature matrix of those rows; and the
// hashes build-steps.js records of the bytes it used.

const assert = require('assert');
const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const Steps = require(path.join(__dirname, '..', 'analysis', 'mentation_eval', 'build-steps.js'));
const NextMove = require(path.join(__dirname, '..', 'next-move.js'));

const { deps } = Steps.loadModules();
const W = 9;
const at = (x, y) => y * W + x;
// A full mine wall in column 4 plus one mine at (8,0): the first reveal at
// (0,0) opens columns 0-3, whose numbers prove every wall cell a mine at the
// counting level; nothing right of the wall is provable.
// Layout: 20 px cells and a 1/8-cell border, so cell coordinate c sits at
// pixel (c + 0.125) * 20.
const px = (c) => (c + 0.125) * 20;
const mines = new Set([0, 1, 2, 3, 4, 5, 6, 7, 8].map((y) => at(4, y)).concat([at(8, 0)]));
const trace = {
  mode: '9x9/10@standard',
  outcome: 'loss',
  endedAt: 1,
  finalBoard: { cells: Array.from({ length: 81 }, (_, i) => ({ mine: mines.has(i) })), hitIndices: [at(8, 0)] },
  sampleT: [1000, 1250, 1290],
  sampleX: [px(0.5), px(2.5), px(4.5)],
  sampleY: [px(0.5), px(0.5), px(1.5)],
  events: [
    { t: 0, kind: 'layout', left: 0, top: 0, width: 185, height: 185, boardWidth: 9, boardHeight: 9 },
    { t: 1000, kind: 'ldown', index: at(0, 0), x: px(0.5), y: px(0.5) },
    { t: 1060, kind: 'lup', index: at(0, 0), x: px(0.5), y: px(0.5) },
    { t: 1400, kind: 'rdown', index: at(4, 0), x: px(4.5), y: px(0.9) },
    { t: 1700, kind: 'rdown', index: at(4, 1), x: px(4.5), y: px(1.5) },
    { t: 1990, kind: 'ldown', index: at(0, 0), x: px(0.5), y: px(0.5) },
    { t: 2000, kind: 'lup', index: at(0, 0), x: px(0.5), y: px(0.5) },
    { t: 2500, kind: 'ldown', index: at(7, 0), x: px(7.6), y: px(0.5) },
    { t: 2570, kind: 'lup', index: at(8, 0), x: px(8.2), y: px(0.5) },
  ],
};

const result = Steps.buildGame(trace, Steps.BOARDS['9x9/10@standard'], deps);
assert.strictEqual(result.status, 'replayed');
assert.deepStrictEqual(result.rows.map((r) => r.k), [1, 2, 3], 'one row per effective move after the first reveal');

const [flag1, flag2, guess] = result.rows;
const wallFlags = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((y) => at(4, y));
assert.deepStrictEqual(flag1.cands.map((c) => c[0]).sort((a, b) => a - b), wallFlags, 'every wall cell is a flag candidate');
assert(flag1.cands.every((c) => c[1] === NextMove.KIND.flag && c[2] === 0 && c[3] === NextMove.LEVEL.counting),
  'freshly proven counting flags have age 0');
assert.strictEqual(flag1.cands[flag1.target][0], at(4, 0), 'target points at the actual flag');
assert.strictEqual(flag1.gapMs, 400, 'press-to-press: ldown of the first reveal to rdown of the flag');
assert.strictEqual(flag1.techId, 'flag-exh-1-3');
assert.deepStrictEqual(flag1.candTech, flag1.cands.map(() => 'flag-exh-1-3'), 'every wall flag is classed as the move playing it');
assert.deepStrictEqual(result.rows.map((r) => r.actionXY), [[4.5, 0.9], [4.5, 1.5], [8.2, 0.5]],
  'where the deciding button event happened: the right press of a flag, the release of an open');
assert.deepStrictEqual(result.rows.map((r) => r.pressXY), [null, null, [7.6, 0.5]],
  'where an open\'s left press happened (pressed one square left, released on the mine); flags have none');
// Each row carries the empty squares the previous move opened: the first
// reveal at (0,0) opened columns 0-2 (27 empty) and the 9 numbers of column 3.
assert.deepStrictEqual(result.rows.map((r) => r.prevOpenedZeros), [27, 0, 0], 'the first reveal\'s flood reaches move 1');

// A chord opens an empty region: mine (0,1) plus a wall in column 6. The
// first reveal opens only the 1 at (1,0); with (0,1) flagged, a chord on
// (1,0) opens (2,0), an empty square, and the flood opens the 52 other safe
// squares left of the wall, 39 of them empty (53 safe, minus 5 numbers next
// to (0,1) and 9 in column 5). Revealing (8,0) then opens columns 7-8.
const wallMines = new Set([at(0, 1)].concat([0, 1, 2, 3, 4, 5, 6, 7, 8].map((y) => at(6, y))));
const wallBoard = { cells: Array.from({ length: 81 }, (_, i) => ({ mine: wallMines.has(i) })) };
const layoutEvent = { t: 0, kind: 'layout', left: 0, top: 0, width: 185, height: 185, boardWidth: 9, boardHeight: 9 };
const chordTrace = {
  mode: '9x9/10@standard',
  outcome: 'win',
  endedAt: 2,
  finalBoard: { ...wallBoard, hitIndices: [] },
  sampleT: [1000],
  sampleX: [px(1.5)],
  sampleY: [px(0.5)],
  events: [
    layoutEvent,
    { t: 1000, kind: 'ldown', index: at(1, 0), x: px(1.5), y: px(0.5) },
    { t: 1060, kind: 'lup', index: at(1, 0), x: px(1.5), y: px(0.5) },
    { t: 1400, kind: 'rdown', index: at(0, 1), x: px(0.5), y: px(1.5) },
    { t: 1800, kind: 'ldown', index: at(1, 0), x: px(1.5), y: px(0.5) },
    { t: 1860, kind: 'lup', index: at(1, 0), x: px(1.5), y: px(0.5) },
    { t: 2300, kind: 'ldown', index: at(8, 0), x: px(8.5), y: px(0.5) },
    { t: 2360, kind: 'lup', index: at(8, 0), x: px(8.5), y: px(0.5) },
  ],
};
const chordRows = Steps.buildGame(chordTrace, Steps.BOARDS['9x9/10@standard'], deps).rows;
assert.deepStrictEqual(chordRows.map((r) => [r.kind, r.opened, r.prevOpenedZeros]),
  [[NextMove.KIND.flag, 0, 0], [NextMove.KIND.chord, 52, 0], [NextMove.KIND.reveal, 18, 39]],
  'the chord\'s flood reaches the next move');

// Flags placed before the game starts keep a flood to one square: with
// (7,7), (7,8), (8,7) flagged, revealing the empty corner (8,8) opens only
// itself, an empty square.
const flaggedFirstTrace = {
  mode: '9x9/10@standard',
  outcome: 'loss',
  endedAt: 3,
  finalBoard: { ...wallBoard, hitIndices: [at(6, 0)] },
  sampleT: [1000],
  sampleX: [px(8.5)],
  sampleY: [px(8.5)],
  events: [
    layoutEvent,
    { t: 500, kind: 'rdown', index: at(7, 7), x: px(7.5), y: px(7.5) },
    { t: 600, kind: 'rdown', index: at(7, 8), x: px(7.5), y: px(8.5) },
    { t: 700, kind: 'rdown', index: at(8, 7), x: px(8.5), y: px(7.5) },
    { t: 1000, kind: 'ldown', index: at(8, 8), x: px(8.5), y: px(8.5) },
    { t: 1060, kind: 'lup', index: at(8, 8), x: px(8.5), y: px(8.5) },
    { t: 1400, kind: 'rdown', index: at(8, 7), x: px(8.5), y: px(7.5) },
    { t: 1800, kind: 'ldown', index: at(6, 0), x: px(6.5), y: px(0.5) },
    { t: 1860, kind: 'lup', index: at(6, 0), x: px(6.5), y: px(0.5) },
  ],
};
const flaggedFirstRows = Steps.buildGame(flaggedFirstTrace, Steps.BOARDS['9x9/10@standard'], deps).rows;
assert.deepStrictEqual(flaggedFirstRows.map((r) => [r.kind, r.prevOpenedZeros]),
  [[NextMove.KIND.unflag, 1], [NextMove.KIND.reveal, 0]], 'a one-square first reveal can still open an empty square');

assert.deepStrictEqual(Steps.CURSOR_LEADS_MS, [100, 200, 400]);
assert.deepStrictEqual(flag1.cursorLead, [
  [4.5, 1.5, 2.5, 0.5], // press-100 = 1300 sees the 1290 sample; 50 ms earlier the 1250 one
  [0.5, 0.5, 0.5, 0.5], // press-200 = 1200 still sees the 1000 sample
  null, // press-400 = 1000 precedes the first reveal taking effect at 1060
], 'cursor at each lead before the flag press, then HEADING_MS earlier');

// Dwell appended per candidate over its 3x3 block, in windows [-1000,0),
// [-4000,-1000), [-15000,-4000) relative to the previous move.
assert.deepStrictEqual(NextMove.PREFIX_DWELL_MS, [[-1000, 0], [-4000, -1000], [-15000, -4000]]);
assert(flag1.cands.every((c) => c.length === 8), 'five candidate facts plus three dwell windows');
const dwellOf = (row, x, y) => row.cands.find((c) => c[0] === at(x, y)).slice(5);
// Before the first reveal took effect at 1060 the cursor sat on (0,0), far
// from the wall: no dwell.
assert.deepStrictEqual(dwellOf(flag1, 4, 0), [0, 0, 0]);
// The cursor sits at (0,0) until 1250, (2,0) until 1290, then (4,1). The
// window before the flag at 1400 is [400, 1400): 110 ms on (4,1), which
// touches (4,1) and (4,2) but not (4,3).
assert.deepStrictEqual(dwellOf(flag2, 4, 1), [110, 0, 0]);
assert.deepStrictEqual(dwellOf(flag2, 4, 2), [110, 0, 0]);
assert.deepStrictEqual(dwellOf(flag2, 4, 3), [0, 0, 0], 'two rows away');
// Previous move = flag 2 at 1700: [700, 1700) holds 250 ms on (0,0), 40 on
// (2,0), 410 on (4,1); 1-4 s before is [-2300, 700): no samples yet.
assert.deepStrictEqual(dwellOf(guess, 4, 2), [410, 0, 0]);

assert.strictEqual(flag2.cands.length, 8, 'the placed flag leaves the candidate set');
assert.strictEqual(flag2.cands[flag2.target][2], 1, 'proven one move earlier: age 1');
assert.strictEqual(flag2.gapMs, 300);

assert.strictEqual(guess.target, -1, 'a cell no clue proves is not a candidate');
assert.strictEqual(guess.tier, 'guess');
assert.strictEqual(guess.noopsBefore, 1, 'the click on a blank counts as a no-op before the move');
assert.strictEqual(guess.gapMs, 800, 'press-to-press skips the no-op: flag rdown to the guess ldown');
assert.strictEqual(guess.pointer, null, 'no pointer samples in its interval, no pointer annotation');

// build-features.js writes NextMove.positions's matrix for the rows of
// steps.jsonl.gz in evaluate.load order (games by endedAt, moves by k). Two
// different games, the later one (two moves, one candidate's cursor dwell
// changed) written first and each game's moves reversed.
const featureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'build-features-'));
const laterGame = result.rows.slice(0, 2).map((r, i) => ({ ...r, endedAt: trace.endedAt + 1000,
  cands: r.cands.map((c, j) => (i === 0 && j === 0 ? [...c.slice(0, 5), c[5] + 500, ...c.slice(6)] : c)) }));
const stepsGz = zlib.gzipSync([...laterGame.slice().reverse(), ...result.rows.slice().reverse()]
  .map((r) => JSON.stringify(r) + '\n').join(''));
fs.writeFileSync(path.join(featureDir, 'steps.jsonl.gz'), stepsGz);
execFileSync(process.execPath, [path.join(__dirname, '..', 'analysis', 'mentation_eval', 'build-features.js'), featureDir],
  { stdio: 'pipe' });
const featureOut = path.join(featureDir, 'next-move-features');
const meta = JSON.parse(fs.readFileSync(path.join(featureOut, 'features.json'), 'utf8'));
const expected = NextMove.positions([result.rows, laterGame], Steps.BOARDS['9x9/10@standard']);
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
assert.strictEqual(meta.stepsSha256, sha256(stepsGz));
assert.deepStrictEqual(meta.sources, Object.fromEntries(['next-move.js', 'analysis/mentation_eval/build-features.js',
  'analysis/mentation_eval/build-steps.js'].map((file) => [file, sha256(fs.readFileSync(path.join(__dirname, '..', file)))])));
assert.deepStrictEqual([meta.names, meta.groups], [expected.names, expected.groups]);
const fileSha256s = Object.fromEntries(['indptr.i32', 'col.i32', 'val.f32', 'cell.i32', 'kind.i8', 'pos.i32', 'game.f64',
  'move.i32'].map((suffix) => [suffix, sha256(fs.readFileSync(path.join(featureOut, '9x9_10_standard.' + suffix)))]));
assert.deepStrictEqual(meta.sizes['9x9/10@standard'], { file: '9x9_10_standard', games: 2, positions: 5,
  candidates: expected.candidateCount, nonzeros: expected.indptr[expected.candidateCount], sha256: fileSha256s });
assert.strictEqual(meta.sizes['30x16/99@standard'].candidates, 0, 'a board size with no rows gets empty files');
const written = (suffix, Type) => {
  const bytes = fs.readFileSync(path.join(featureOut, '9x9_10_standard' + suffix));
  return Array.from(new Type(bytes.buffer, bytes.byteOffset, bytes.byteLength / Type.BYTES_PER_ELEMENT));
};
assert.deepStrictEqual(written('.indptr.i32', Int32Array), Array.from(expected.indptr));
assert.deepStrictEqual(written('.col.i32', Int32Array), Array.from(expected.col));
assert.deepStrictEqual(written('.val.f32', Float32Array), Array.from(expected.val));
const inOrder = [...result.rows, ...laterGame];
assert.deepStrictEqual(written('.cell.i32', Int32Array), inOrder.flatMap((r) => r.cands.map((c) => c[0])));
assert.deepStrictEqual(written('.kind.i8', Int8Array), inOrder.flatMap((r) => r.cands.map((c) => c[1])));
assert.deepStrictEqual(written('.pos.i32', Int32Array), Array.from(expected.posOffsets));
assert.deepStrictEqual(written('.game.f64', Float64Array), inOrder.map((r) => r.endedAt));
assert.deepStrictEqual(written('.move.i32', Int32Array), [1, 2, 3, 1, 2]);
assert.notDeepStrictEqual(expected.val.slice(0, expected.indptr[result.rows[0].cands.length]),
  expected.val.slice(expected.indptr[expected.posOffsets[3]], expected.indptr[expected.posOffsets[3] + result.rows[0].cands.length]),
  'the two games\' first moves have different features, so a swapped game order would show');
fs.rmSync(featureDir, { recursive: true });

// The build-steps.js command records the SHA-256 of the traces bytes it read,
// the steps bytes it wrote, and the code it ran (STEPS_CODE, from its private
// snapshot), and writes the same rows as buildGame.
const stepsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'build-steps-'));
const tracesGz = zlib.gzipSync(JSON.stringify(trace) + '\n');
fs.writeFileSync(path.join(stepsDir, 'traces.jsonl.gz'), tracesGz);
execFileSync(process.execPath, [path.join(__dirname, '..', 'analysis', 'mentation_eval', 'build-steps.js'), stepsDir,
  '--workers', '1'], { stdio: 'pipe' });
const stepsGames = JSON.parse(fs.readFileSync(path.join(stepsDir, 'steps-games.json'), 'utf8'));
const builtSteps = fs.readFileSync(path.join(stepsDir, 'steps.jsonl.gz'));
assert.strictEqual(stepsGames.tracesSha256, sha256(tracesGz));
assert.strictEqual(stepsGames.stepsSha256, sha256(builtSteps));
assert.deepStrictEqual(stepsGames.code, Object.fromEntries(['analysis/mentation_eval/build-steps.js', 'next-move.js',
  'guardian-angel.js', 'training-core.js', 'coach.js', 'board-grid.js', 'mind-map.js', 'solver.js', 'rng.js']
  .map((file) => [file, sha256(fs.readFileSync(path.join(__dirname, '..', file)))])));
assert.deepStrictEqual(stepsGames.games, [{ key: '9x9/10@standard', endedAt: 1, status: 'replayed', rows: result.rows.length }]);
assert.deepStrictEqual(zlib.gunzipSync(builtSteps).toString().trim().split('\n').map((line) => JSON.parse(line)),
  JSON.parse(JSON.stringify(result.rows)));
fs.rmSync(stepsDir, { recursive: true });

console.log('mentation-eval-test: ok');
