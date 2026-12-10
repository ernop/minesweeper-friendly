'use strict';
// Per-win play-style measures from the shipped trace mind-map
// (MindMap.analyzeGame), so chunks and detours keep the Training page's
// definitions.
//
// Usage: node build-style.js DATA_DIR
//   reads DATA_DIR/traces.jsonl.gz and DATA_DIR/history.json, writes
//   DATA_DIR/style-wins.jsonl

const fs = require('fs');
const path = require('path');

const REPO = path.join(__dirname, '..', '..');
const Steps = require(path.join(REPO, 'analysis', 'mentation_eval', 'build-steps.js'));
const Boards = require(path.join(REPO, 'analysis', 'solve_time', 'build-boards.js'));
const MindMap = require(path.join(REPO, 'mind-map.js'));

function styleOf(record, trace, spec, deps) {
  // The Training page scans the pointer on Expert only, for speed; the
  // chunk and detour definitions do not depend on the board size.
  const game = MindMap.analyzeGame(record, trace, spec, deps, { scanPointer: true });
  if (game === null) throw new Error(`trace ${trace.endedAt}: mind-map could not analyze the game`);
  const m = game.mentation;
  return {
    endedAt: record.endedAt,
    moves: game.moves.length,
    chunkCount: m.chunks.count,
    chunkMoves: m.chunks.totalMoves,
    detourMoves: m.detour.n,
    detourMs: m.detour.totalMs,
    pointerMs: m.vel.totalMs,
  };
}

async function main() {
  const dataDir = process.argv[2];
  if (dataDir === undefined) throw new Error('usage: node build-style.js DATA_DIR');
  const { deps } = Steps.loadModules();
  const out = [];
  for await (const { mode, trace, record } of Boards.tracedWins(dataDir, deps)) {
    out.push(JSON.stringify({ key: mode, ...styleOf(record, trace, MindMap.KEYS[mode], deps) }));
  }
  fs.writeFileSync(path.join(dataDir, 'style-wins.jsonl'), out.join('\n') + '\n');
  console.log(JSON.stringify({ wins: out.length }));
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
} else {
  module.exports = { styleOf };
}
