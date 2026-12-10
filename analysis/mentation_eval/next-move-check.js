'use strict';
// Cross-check of next-move.js (the app's next-move readout) against the
// offline harness, step 1 of 2: per board size, the candidate features of
// every position in steps.jsonl.gz, and the readout model NextMove.fit
// builds from the games before evaluate.py's held-out games. Step 2,
// next_move_check.py, compares them with evaluate.py logit_features and the
// scipy fits on the same rows.
//
// Usage: node next-move-check.js DATA_DIR
//   reads DATA_DIR/steps.jsonl.gz, writes DATA_DIR/next-move-check/

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const zlib = require('zlib');

const REPO = path.join(__dirname, '..', '..');
const NextMove = require(path.join(REPO, 'next-move.js'));
const { BOARDS } = require('./build-steps.js');

// evaluate.py TEST_FRACTION: the latest fifth of games is held out.
const TEST_FRACTION = 0.2;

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

function write(dir, name, typed) {
  fs.writeFileSync(path.join(dir, name), Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength));
}

async function main() {
  const dataDir = process.argv[2];
  if (dataDir === undefined) throw new Error('usage: node next-move-check.js DATA_DIR');
  const outDir = path.join(dataDir, 'next-move-check');
  fs.mkdirSync(outDir, { recursive: true });
  const summary = {};
  for (const [key, board] of Object.entries(BOARDS)) {
    const games = await gamesOf(path.join(dataDir, 'steps.jsonl.gz'), key);
    const slug = key.replace(/[^A-Za-z0-9]/g, '_');
    let started = Date.now();
    const pos = NextMove.positions(games.map((g) => g.rows), board);
    const featureMs = Date.now() - started;
    write(outDir, `${slug}.indptr.i32`, pos.indptr);
    write(outDir, `${slug}.col.i32`, pos.col);
    write(outDir, `${slug}.val.f32`, pos.val);
    const trainGames = games.slice(0, Math.floor(games.length * (1 - TEST_FRACTION)));
    started = Date.now();
    const model = NextMove.fit(trainGames, board);
    const fitMs = Date.now() - started;
    fs.writeFileSync(path.join(outDir, `${slug}.model.json`), JSON.stringify(model) + '\n');
    summary[key] = { games: games.length, positions: pos.positionCount, candidates: pos.candidateCount,
      nonzeros: pos.indptr[pos.candidateCount], featureMs, fitGames: model.games, fitPositions: model.positions, fitMs };
    console.log(key, JSON.stringify(summary[key]));
  }
  fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(summary, null, 1) + '\n');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
