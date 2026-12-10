'use strict';
// Board features for every traced Standard win: the finished layout and first
// click come from the trace (as the game's own board-metrics backfill reads
// them), the solve time and 3BV from the matching history record.
//
// Usage: node build-boards.js DATA_DIR
//   reads DATA_DIR/traces.jsonl.gz and DATA_DIR/history.json
//   (analysis/mentation_eval/extract_idb.py), writes DATA_DIR/solve-boards.jsonl

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const zlib = require('zlib');

const REPO = path.join(__dirname, '..', '..');
const Steps = require(path.join(REPO, 'analysis', 'mentation_eval', 'build-steps.js'));
const Calc = require(path.join(REPO, 'reference', 'board-metric-calculators.js'));
const Structure = require(path.join(REPO, 'reference', 'board-structure-metrics.js'));
const Zini = require(path.join(REPO, 'zini.js'));
const GuardianAngel = require(path.join(REPO, 'guardian-angel.js'));

const FACT_MINE = 1;
const FACT_SAFE = 2;
const LEVELS = Object.freeze(['counting', 'overlap', 'allNumbers', 'mineTotal']);
// Press-to-press gaps at least this long are kept per game, so the evaluator
// can separate stalls from flow at any threshold above it.
const LONG_GAP_FLOOR_MS = 1000;

function boardRows(mines, width) {
  const rows = [];
  for (let i = 0; i < mines.length; i += width) {
    rows.push(mines.slice(i, i + width).map((mine) => (mine ? '*' : '.')).join(''));
  }
  return rows;
}

// Logic-only solve from a position (the revealed cells; no flags): each
// round reveals every cell the visible clues prove safe
// (GuardianAngel.proveLevels, as the game's proofs do) and counts it at the
// proof level that first proved it. When nothing is provable it reveals the
// lowest-index safe cell touching the open area and counts a forced guess.
function logicSolveFrom(b, startRevealed) {
  const { width, height, mines, clues, floods, safes, neighbors } = b;
  const revealed = Array.from(startRevealed, Boolean);
  let revealedCount = revealed.filter(Boolean).length;
  const open = (cell) => {
    for (const i of floods[cell]) {
      if (!revealed[i]) {
        revealed[i] = true;
        revealedCount++;
      }
    }
  };
  const safeByLevel = Object.fromEntries(LEVELS.map((l) => [l, 0]));
  const minesByLevel = Object.fromEntries(LEVELS.map((l) => [l, 0]));
  const knownMines = new Set();
  const groupCounts = new Map();
  const mineCount = mines.length - safes.length;
  let proof;
  let guesses = 0;
  let rounds = 0;
  while (revealedCount < safes.length) {
    const view = { width, height, mines: mineCount, revealed: revealed.slice(), adjacent: clues };
    proof = GuardianAngel.proveLevels(view, GuardianAngel.rawClues(view), proof, groupCounts);
    rounds++;
    // Every safe fact covered when the round began counts at its level, even
    // when an earlier opening's flood reveals it first.
    let opened = false;
    for (const [cell, fact] of proof.facts) {
      const level = proof.levelOf.get(cell);
      if (fact === FACT_SAFE && !view.revealed[cell]) {
        if (mines[cell]) throw new Error(`proof marks mine ${cell} safe`);
        safeByLevel[level]++;
        open(cell);
        opened = true;
      } else if (fact === FACT_MINE && !knownMines.has(cell)) {
        if (!mines[cell]) throw new Error(`proof marks safe ${cell} a mine`);
        knownMines.add(cell);
        minesByLevel[level]++;
      }
    }
    if (opened) continue;
    let guess = safes.find((i) => !revealed[i] && neighbors[i].some((j) => revealed[j]));
    if (guess === undefined) guess = safes.find((i) => !revealed[i]);
    guesses++;
    open(guess);
  }
  return { safeByLevel, minesByLevel, guesses, rounds };
}

// The logic-only solve from the first click.
function canonicalSolve(b, first) {
  const revealed = new Array(b.mines.length).fill(false);
  for (const i of b.floods[first]) revealed[i] = true;
  return logicSolveFrom(b, revealed);
}

function boardFeatures(mines, width, height, first) {
  const b = Calc.boardOf(boardRows(mines, width));
  if (b.mines[first]) throw new Error('first click on a mine in a won game');
  const geo = Calc.workGeometry(b);
  const desc = Structure.describe(b);
  const one = Structure.deductionClosure(b, 1);
  const two = Structure.deductionClosure(b, 2);
  const clueCounts = new Array(9).fill(0);
  for (const i of b.safes) clueCounts[b.clues[i]]++;
  return {
    bv3: geo.bv3,
    openings: geo.openings,
    isolatedSafes: geo.isolatedSafes,
    spreadCells: geo.spreadCells,
    treeLengthCells: geo.treeLengthCells,
    zini: Zini.zini(width, height, mines),
    hzini: Zini.hzini(width, height, mines),
    ...desc,
    oneClueRemainingSafeCells: one.remainingSafeCells,
    oneClueRounds: one.rounds,
    twoClueRemainingSafeCells: two.remainingSafeCells,
    twoClueRounds: two.rounds,
    clueCounts,
    firstFloodCells: b.floods[first].length,
    solve: canonicalSolve(b, first),
  };
}

// Every traced Standard win with its history record, replay, and first click.
async function* tracedWins(dataDir, deps) {
  const history = JSON.parse(fs.readFileSync(path.join(dataDir, 'history.json'), 'utf8'));
  const lines = readline.createInterface({
    input: fs.createReadStream(path.join(dataDir, 'traces.jsonl.gz')).pipe(zlib.createGunzip()),
  });
  for await (const line of lines) {
    const mode = /"mode":"([^"]*)"/.exec(line)[1];
    if (!Object.hasOwn(Steps.BOARDS, mode) || !line.includes('"outcome":"win"')) continue;
    const trace = JSON.parse(line);
    if (trace.outcome !== 'win') continue;
    const record = history[mode].find((r) => r.endedAt === trace.endedAt);
    if (record === undefined || record.outcome !== 'win') throw new Error(`trace ${trace.endedAt}: no matching won record`);
    const board = Steps.BOARDS[mode];
    const replay = TrainingCore.replay(trace, trace.outcome, board, deps);
    if (replay.status !== 'replayed') throw new Error(`trace ${trace.endedAt}: replay ${replay.status}`);
    const first = replay.steps.find((s) => s.kind === 'first-reveal').index;
    yield { mode, trace, record, board, first };
  }
}

async function main() {
  const dataDir = process.argv[2];
  if (dataDir === undefined) throw new Error('usage: node build-boards.js DATA_DIR');
  const { deps } = Steps.loadModules();
  const out = [];
  for await (const { mode, trace, record, board, first } of tracedWins(dataDir, deps)) {
    const mines = trace.finalBoard.cells.map((cell) => cell.mine === true);
    const features = boardFeatures(mines, board.width, board.height, first);
    if (features.bv3 !== record.bv3) throw new Error(`trace ${trace.endedAt}: board 3BV ${features.bv3} != record ${record.bv3}`);
    const presses = trace.events.filter((e) => e.kind === 'ldown' || e.kind === 'rdown').map((e) => e.t);
    const longPressGapsMs = [];
    for (let i = 1; i < presses.length; i++) {
      if (presses[i] - presses[i - 1] >= LONG_GAP_FLOOR_MS) longPressGapsMs.push(presses[i] - presses[i - 1]);
    }
    out.push(JSON.stringify({ key: mode, endedAt: trace.endedAt, timeMs: record.timeMs, longPressGapsMs,
      firstRevealIndex: first, ...features }));
  }
  fs.writeFileSync(path.join(dataDir, 'solve-boards.jsonl'), out.join('\n') + '\n');
  console.log(JSON.stringify({ wins: out.length }));
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
} else {
  module.exports = { LONG_GAP_FLOOR_MS, boardFeatures, boardRows, canonicalSolve, logicSolveFrom, tracedWins };
}
