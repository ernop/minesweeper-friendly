'use strict';
// Writes the candidate features of every position in steps.jsonl.gz, per
// board size, as next-move.js (the app's replay readout) builds them.
// evaluate.logit_features reads them, so the app and every Python next-move
// model share one feature definition.
//
// Usage: node build-features.js DATA_DIR
//   reads DATA_DIR/steps.jsonl.gz, writes DATA_DIR/next-move-features/:
//   features.json (feature names and groups; the sha256 of the steps bytes
//   read and of FEATURE_SOURCES, so a matrix from other data or other feature
//   code is refused; per board size its file prefix, counts, and the sha256
//   of each array file's bytes, so arrays left by another or an interrupted
//   build are refused) and per board
//   size, in evaluate.load order (games by endedAt, moves by k):
//   <prefix>.indptr.i32, .col.i32, .val.f32 (one sparse row per candidate);
//   .cell.i32 and .kind.i8 (each candidate's square and kind); .pos.i32 (each
//   position's first candidate, then the total); .game.f64 and .move.i32
//   (each position's endedAt and k). logit_features checks the last five
//   against its rows, so the matrix lines up with them exactly.
//   The steps file is read once and parsed from those bytes; the code runs
//   from a private snapshot of the FEATURE_SOURCES bytes it hashed; and
//   features.json is removed first and written last.

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const { Readable } = require('stream');
const zlib = require('zlib');

const REPO = path.join(__dirname, '..', '..');
const NextMove = require(path.join(REPO, 'next-move.js'));
const { BOARDS } = require('./build-steps.js');

const OUT_DIR = 'next-move-features';
// The files whose code decides the matrix, relative to the repo root
// (build-steps.js gives the board sizes).
const FEATURE_SOURCES = ['next-move.js', 'analysis/mentation_eval/build-features.js',
  'analysis/mentation_eval/build-steps.js'];

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

// The games of one board size in the steps.jsonl.gz bytes, by endedAt, each
// with its rows by k and the fields NextMove reads.
async function gamesOf(stepsBytes, key) {
  const byGame = new Map();
  const lines = readline.createInterface({ input: Readable.from([stepsBytes]).pipe(zlib.createGunzip()) });
  for await (const line of lines) {
    if (!line.startsWith(`{"key":${JSON.stringify(key)},`)) continue;
    const r = JSON.parse(line);
    if (!byGame.has(r.endedAt)) byGame.set(r.endedAt, []);
    byGame.get(r.endedAt).push({ k: r.k, remSafe: r.remSafe, prevIndex: r.prevIndex, prevKind: r.prevKind,
      noopsBefore: r.noopsBefore, cands: r.cands, target: r.target });
  }
  return [...byGame.entries()].sort((a, b) => a[0] - b[0])
    .map(([endedAt, rows]) => ({ endedAt, rows: rows.sort((a, b) => a.k - b.k) }));
}

// Writes the array's bytes and returns their sha256.
function write(file, typed) {
  const bytes = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
  fs.writeFileSync(file, bytes);
  return sha256(bytes);
}

// Runs main from a copy of the FEATURE_SOURCES bytes it hashes, so a file
// edited in the working tree during the run can neither change the matrix
// nor be recorded as its code.
async function runFromSnapshot(args) {
  const snapshot = fs.mkdtempSync(path.join(os.tmpdir(), 'build-features-'));
  try {
    const sources = {};
    for (const rel of FEATURE_SOURCES) {
      const bytes = fs.readFileSync(path.join(REPO, rel));
      sources[rel] = sha256(bytes);
      fs.mkdirSync(path.dirname(path.join(snapshot, rel)), { recursive: true });
      fs.writeFileSync(path.join(snapshot, rel), bytes);
    }
    await require(path.join(snapshot, 'analysis', 'mentation_eval', 'build-features.js')).main(args, sources);
  } finally {
    fs.rmSync(snapshot, { recursive: true });
  }
}

async function main(args, sources) {
  const dataDir = args[0];
  if (dataDir === undefined) throw new Error('usage: node build-features.js DATA_DIR');
  const stepsBytes = fs.readFileSync(path.join(dataDir, 'steps.jsonl.gz'));
  const outDir = path.join(dataDir, OUT_DIR);
  fs.mkdirSync(outDir, { recursive: true });
  // An interrupted build leaves no manifest, so its arrays are never read.
  fs.rmSync(path.join(outDir, 'features.json'), { force: true });
  const meta = { stepsSha256: sha256(stepsBytes), sources, names: null, groups: null, sizes: {} };
  for (const [key, board] of Object.entries(BOARDS)) {
    const games = await gamesOf(stepsBytes, key);
    const pos = NextMove.positions(games.map((g) => g.rows), board);
    if (meta.names === null) {
      meta.names = pos.names;
      meta.groups = pos.groups;
    }
    const prefix = key.replace(/[^A-Za-z0-9]/g, '_');
    const arrays = {
      'indptr.i32': pos.indptr, 'col.i32': pos.col, 'val.f32': pos.val,
      'cell.i32': pos.candIndex, 'kind.i8': pos.candKind, 'pos.i32': pos.posOffsets,
      'game.f64': Float64Array.from(games.flatMap((g) => g.rows.map(() => g.endedAt))),
      'move.i32': Int32Array.from(games.flatMap((g) => g.rows.map((r) => r.k))),
    };
    const sha256s = Object.fromEntries(Object.entries(arrays)
      .map(([suffix, typed]) => [suffix, write(path.join(outDir, `${prefix}.${suffix}`), typed)]));
    meta.sizes[key] = { file: prefix, games: games.length, positions: pos.positionCount,
      candidates: pos.candidateCount, nonzeros: pos.indptr[pos.candidateCount], sha256: sha256s };
    console.log(key, JSON.stringify({ ...meta.sizes[key], sha256: undefined }));
  }
  fs.writeFileSync(path.join(outDir, 'features.json'), JSON.stringify(meta, null, 1) + '\n');
}

if (require.main === module) {
  runFromSnapshot(process.argv.slice(2)).catch((error) => {
    console.error(error);
    process.exit(1);
  });
} else {
  module.exports = { OUT_DIR, FEATURE_SOURCES, gamesOf, main };
}
