'use strict';
// Cross-check of next-move.js's fits (the app's next-move readout) against
// the offline harness, step 1 of 2: per board size, the readout model
// NextMove.fit builds from the games before evaluate.py's held-out games.
// Step 2, next_move_check.py, compares it with the scipy fits on the same
// rows and features (build-features.js writes the features both read).
//
// Usage: node next-move-check.js DATA_DIR
//   reads DATA_DIR/steps.jsonl.gz, writes DATA_DIR/next-move-check/

const fs = require('fs');
const path = require('path');

const REPO = path.join(__dirname, '..', '..');
const NextMove = require(path.join(REPO, 'next-move.js'));
const { BOARDS } = require('./build-steps.js');
const { gamesOf } = require('./build-features.js');

// evaluate.py TEST_FRACTION: the latest fifth of games is held out.
const TEST_FRACTION = 0.2;

async function main() {
  const dataDir = process.argv[2];
  if (dataDir === undefined) throw new Error('usage: node next-move-check.js DATA_DIR');
  const outDir = path.join(dataDir, 'next-move-check');
  fs.mkdirSync(outDir, { recursive: true });
  // NextMove.fit splits by game start, which history.json records hold.
  const history = JSON.parse(fs.readFileSync(path.join(dataDir, 'history.json'), 'utf8'));
  const stepsBytes = fs.readFileSync(path.join(dataDir, 'steps.jsonl.gz'));
  const summary = {};
  for (const [key, board] of Object.entries(BOARDS)) {
    const startOf = new Map((history[key] || []).map((r) => [r.endedAt, r.endedAt - r.timeMs]));
    const games = (await gamesOf(stepsBytes, key)).map((g) => {
      if (!startOf.has(g.endedAt)) throw new Error(`${key}: traced game ${g.endedAt} has no history.json record`);
      return { ...g, startedAt: startOf.get(g.endedAt) };
    });
    const slug = key.replace(/[^A-Za-z0-9]/g, '_');
    const trainGames = games.slice(0, Math.floor(games.length * (1 - TEST_FRACTION)));
    // evaluate.check_no_overlap on the same split, before a model is written.
    const lastTrainEnd = trainGames[trainGames.length - 1].endedAt;
    const firstTestStart = Math.min(...games.slice(trainGames.length).map((g) => g.startedAt));
    if (lastTrainEnd > firstTestStart) {
      throw new Error(`${key}: a training game ended at ${lastTrainEnd} after a held-out game started at ${firstTestStart};`
        + ' purge overlapping games from the fit');
    }
    const started = Date.now();
    const model = NextMove.fit(trainGames, board);
    const fitMs = Date.now() - started;
    fs.writeFileSync(path.join(outDir, `${slug}.model.json`), JSON.stringify(model) + '\n');
    summary[key] = { games: games.length, fitGames: model.games, fitPositions: model.positions, fitMs };
    console.log(key, JSON.stringify(summary[key]));
  }
  fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(summary, null, 1) + '\n');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
