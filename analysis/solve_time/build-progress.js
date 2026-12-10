'use strict';
// Progress through every traced Standard win: each time an input opens cells,
// the time since the first reveal and the remaining 3BV (the minimum reveals
// that finish the covered part, EndgameDrill.remaining3BV, the Endgame
// drill's definition). time_left.py predicts the time left from these points.
//
// Usage: node build-progress.js DATA_DIR
//   reads DATA_DIR/traces.jsonl.gz and DATA_DIR/history.json
//   (analysis/mentation_eval/extract_idb.py), writes DATA_DIR/solve-progress.jsonl

const fs = require('fs');
const path = require('path');

const REPO = path.join(__dirname, '..', '..');
const Steps = require(path.join(REPO, 'analysis', 'mentation_eval', 'build-steps.js'));
const EndgameDrill = require(path.join(REPO, 'endgame.js'));
const Boards = require('./build-boards.js');

// [elapsedMs, remaining3BV, revealedCells] after every input that opened
// cells, the last one at the winning input (remaining 3BV 0).
function progressOf(trace, board, mineAt, deps) {
  const { width, height } = board;
  const opened = [];
  let lastCount = 0;
  let lastT = null;
  const replay = TrainingCore.replay(trace, 'win', board, deps, (event, view) => {
    if (view.revealedCount !== lastCount) {
      opened.push([lastT, EndgameDrill.remaining3BV(width, height, mineAt, view.revealed), view.revealedCount]);
      lastCount = view.revealedCount;
    }
    lastT = event.t;
  });
  if (replay.status !== 'replayed') throw new Error(`trace ${trace.endedAt}: replay ${replay.status}`);
  const startT = replay.steps.find((s) => s.kind === 'first-reveal').t;
  // The callback sees a state only before the next input, so the winning
  // input's state is added here unless an input followed it.
  const safeCount = width * height - board.mines;
  if (lastCount !== safeCount) {
    opened.push([replay.steps.findLast((s) => s.opened > 0).t, 0, safeCount]);
  }
  return opened.map(([t, remaining, cells]) => [t - startT, remaining, cells]);
}

async function main() {
  const dataDir = process.argv[2];
  if (dataDir === undefined) throw new Error('usage: node build-progress.js DATA_DIR');
  const { deps } = Steps.loadModules();
  const out = [];
  for await (const { mode, trace, record, board } of Boards.tracedWins(dataDir, deps)) {
    const mineAt = trace.finalBoard.cells.map((cell) => cell.mine === true);
    const startBv3 = EndgameDrill.remaining3BV(board.width, board.height, mineAt, new Array(mineAt.length).fill(false));
    if (startBv3 !== record.bv3) throw new Error(`trace ${trace.endedAt}: remaining 3BV at start ${startBv3} != record ${record.bv3}`);
    const points = progressOf(trace, board, mineAt, deps);
    const final = points[points.length - 1];
    if (final[1] !== 0) throw new Error(`trace ${trace.endedAt}: win ends with remaining 3BV ${final[1]}`);
    out.push(JSON.stringify({ key: mode, endedAt: trace.endedAt, timeMs: record.timeMs, bv3: record.bv3,
      finalMs: final[0], points }));
  }
  fs.writeFileSync(path.join(dataDir, 'solve-progress.jsonl'), out.join('\n') + '\n');
  console.log(JSON.stringify({ wins: out.length }));
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
} else {
  module.exports = { progressOf };
}
