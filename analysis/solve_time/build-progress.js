'use strict';
// Progress through every traced Standard win: each time an input opens cells,
// the time since the first reveal and the remaining 3BV (the minimum reveals
// that finish the covered part, EndgameDrill.remaining3BV, the Endgame
// drill's definition). At each checkpoint (the first moment the completed 3BV
// reaches a share of the board's 3BV) it also describes the covered part of
// the board; time_left.py predicts the time left from these checkpoints.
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
const Calc = require(path.join(REPO, 'reference', 'board-metric-calculators.js'));

// Completed-3BV shares 0.05, 0.10, ..., 0.95 (each the double nearest the decimal).
const CHECKPOINTS = Object.freeze(Array.from({ length: 19 }, (_, i) => (i + 1) * 5 / 100));

// points: [elapsedMs, remaining3BV, revealedCells] after every input that
// opened cells, the last one at the winning input (remaining 3BV 0);
// revealedAt: the revealed cells at each point.
function progressOf(trace, board, mineAt, deps) {
  const { width, height } = board;
  const opened = [];
  const revealedAt = [];
  let lastCount = 0;
  let lastT = null;
  const replay = TrainingCore.replay(trace, 'win', board, deps, (event, view) => {
    if (view.revealedCount !== lastCount) {
      opened.push([lastT, EndgameDrill.remaining3BV(width, height, mineAt, view.revealed), view.revealedCount]);
      revealedAt.push(Uint8Array.from(view.revealed));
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
    revealedAt.push(Uint8Array.from(mineAt, (mine) => (mine ? 0 : 1)));
  }
  return { points: opened.map(([t, remaining, cells]) => [t - startT, remaining, cells]), revealedAt };
}

// The covered part of a position: the logic solve from it (forced guesses,
// covered safe cells first proven above the counting level, rounds), the
// RMS distance of covered safe cells from their centroid, and their
// 8-connected clusters.
function remainingBoard(b, revealed) {
  const solve = Boards.logicSolveFrom(b, revealed);
  const covered = b.safes.filter((i) => !revealed[i]);
  const xs = covered.map((i) => i % b.width);
  const ys = covered.map((i) => Math.floor(i / b.width));
  const cx = xs.reduce((sum, x) => sum + x, 0) / covered.length;
  const cy = ys.reduce((sum, y) => sum + y, 0) / covered.length;
  const spreadCells = Math.sqrt(xs.reduce((sum, x, k) => sum + (x - cx) ** 2 + (ys[k] - cy) ** 2, 0) / covered.length);
  const isCovered = new Uint8Array(b.mines.length);
  for (const i of covered) isCovered[i] = 1;
  const seen = new Uint8Array(b.mines.length);
  let clusters = 0;
  for (const start of covered) {
    if (seen[start]) continue;
    clusters++;
    const stack = [start];
    seen[start] = 1;
    while (stack.length > 0) {
      for (const n of b.neighbors[stack.pop()]) {
        if (isCovered[n] && !seen[n]) {
          seen[n] = 1;
          stack.push(n);
        }
      }
    }
  }
  const { overlap, allNumbers, mineTotal } = solve.safeByLevel;
  return { guesses: solve.guesses, hardSafe: overlap + allNumbers + mineTotal, rounds: solve.rounds, spreadCells, clusters };
}

// Per checkpoint share f: the first point whose completed 3BV reaches f of
// the board's 3BV, after the first reveal and before the win.
function checkpointsOf(progress, bv3, b) {
  const { points, revealedAt } = progress;
  const byPoint = new Map();
  const out = [];
  for (const f of CHECKPOINTS) {
    const k = points.findIndex(([elapsed, remaining]) => bv3 - remaining >= f * bv3 && elapsed > 0 && remaining > 0);
    if (k < 0) continue;
    if (!byPoint.has(k)) byPoint.set(k, remainingBoard(b, revealedAt[k]));
    out.push({ f, elapsedMs: points[k][0], remaining3BV: points[k][1], ...byPoint.get(k) });
  }
  return out;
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
    const progress = progressOf(trace, board, mineAt, deps);
    const final = progress.points[progress.points.length - 1];
    if (final[1] !== 0) throw new Error(`trace ${trace.endedAt}: win ends with remaining 3BV ${final[1]}`);
    const b = Calc.boardOf(Boards.boardRows(mineAt, board.width));
    out.push(JSON.stringify({ key: mode, endedAt: trace.endedAt, timeMs: record.timeMs, bv3: record.bv3,
      finalMs: final[0], checkpoints: checkpointsOf(progress, record.bv3, b) }));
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
  module.exports = { CHECKPOINTS, checkpointsOf, progressOf, remainingBoard };
}
