'use strict';
// Writes the candidate features of every position in steps.jsonl.gz, per
// board size, as next-move.js (the app's replay readout) builds them.
// evaluate.logit_features reads them, so the app and every Python next-move
// model share one feature definition.
//
// Usage: node build-features.js DATA_DIR
//   reads DATA_DIR/steps.jsonl.gz, writes DATA_DIR/next-move-features/:
//   features.json (feature names and groups; the sha256 of the steps file
//   and of FEATURE_SOURCES, so a matrix from other data or other feature code
//   is refused; per board size its file prefix and counts) and per board
//   size, in evaluate.load order (games by endedAt, moves by k):
//   <prefix>.indptr.i32, .col.i32, .val.f32 (one sparse row per candidate);
//   .cell.i32 and .kind.i8 (each candidate's square and kind); .pos.i32 (each
//   position's first candidate, then the total); .game.f64 and .move.i32
//   (each position's endedAt and k). logit_features checks the last five
//   against its rows, so the matrix lines up with them exactly.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const zlib = require('zlib');

const REPO = path.join(__dirname, '..', '..');
const NextMove = require(path.join(REPO, 'next-move.js'));
const { BOARDS } = require('./build-steps.js');

const OUT_DIR = 'next-move-features';
// The files whose code decides the matrix, relative to the repo root.
const FEATURE_SOURCES = ['next-move.js', 'analysis/mentation_eval/build-features.js'];

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

// The games of one board size in steps.jsonl.gz, by endedAt, each with its
// rows by k and the fields NextMove reads.
async function gamesOf(file, key) {
  const byGame = new Map();
  const lines = readline.createInterface({ input: fs.createReadStream(file).pipe(zlib.createGunzip()) });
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

function write(file, typed) {
  fs.writeFileSync(file, Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength));
}

async function main() {
  const dataDir = process.argv[2];
  if (dataDir === undefined) throw new Error('usage: node build-features.js DATA_DIR');
  const stepsFile = path.join(dataDir, 'steps.jsonl.gz');
  const outDir = path.join(dataDir, OUT_DIR);
  fs.mkdirSync(outDir, { recursive: true });
  const meta = {
    stepsSha256: sha256(fs.readFileSync(stepsFile)),
    sources: Object.fromEntries(FEATURE_SOURCES.map((file) => [file, sha256(fs.readFileSync(path.join(REPO, file)))])),
    names: null, groups: null, sizes: {},
  };
  for (const [key, board] of Object.entries(BOARDS)) {
    const games = await gamesOf(stepsFile, key);
    const pos = NextMove.positions(games.map((g) => g.rows), board);
    if (meta.names === null) {
      meta.names = pos.names;
      meta.groups = pos.groups;
    }
    const prefix = key.replace(/[^A-Za-z0-9]/g, '_');
    write(path.join(outDir, `${prefix}.indptr.i32`), pos.indptr);
    write(path.join(outDir, `${prefix}.col.i32`), pos.col);
    write(path.join(outDir, `${prefix}.val.f32`), pos.val);
    write(path.join(outDir, `${prefix}.cell.i32`), pos.candIndex);
    write(path.join(outDir, `${prefix}.kind.i8`), pos.candKind);
    write(path.join(outDir, `${prefix}.pos.i32`), pos.posOffsets);
    write(path.join(outDir, `${prefix}.game.f64`), Float64Array.from(games.flatMap((g) => g.rows.map(() => g.endedAt))));
    write(path.join(outDir, `${prefix}.move.i32`), Int32Array.from(games.flatMap((g) => g.rows.map((r) => r.k))));
    meta.sizes[key] = { file: prefix, games: games.length, positions: pos.positionCount,
      candidates: pos.candidateCount, nonzeros: pos.indptr[pos.candidateCount] };
    console.log(key, JSON.stringify(meta.sizes[key]));
  }
  fs.writeFileSync(path.join(outDir, 'features.json'), JSON.stringify(meta, null, 1) + '\n');
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

module.exports = { OUT_DIR, FEATURE_SOURCES, gamesOf };
