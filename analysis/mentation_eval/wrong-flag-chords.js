'use strict';
// How often a chord candidate rests on a wrong flag. build-steps.js offers a
// chord on any number whose placed flags match it, proven or not, so a
// chord on a wrong flag counts as a candidate move; this measures how often
// that happens (the positions build-steps.js scores: every left release or
// right press on a cell after the first reveal).
//
// Usage: node wrong-flag-chords.js DATA_DIR   (reads DATA_DIR/traces.jsonl.gz)

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const zlib = require('zlib');

const Steps = require('./build-steps.js');

function chordState(view, i, mine) {
  let flags = 0;
  let covered = 0;
  let wrong = false;
  for (const n of view.around[i]) {
    if (view.flagged[n]) {
      flags++;
      if (!mine[n]) wrong = true;
    } else if (!view.revealed[n]) covered++;
  }
  return { ready: flags === view.adjacent[i] && covered > 0, wrong };
}

async function main() {
  const dataDir = process.argv[2];
  if (dataDir === undefined) throw new Error('usage: node wrong-flag-chords.js DATA_DIR');
  const { deps } = Steps.loadModules();
  const lines = readline.createInterface({
    input: fs.createReadStream(path.join(dataDir, 'traces.jsonl.gz')).pipe(zlib.createGunzip()),
  });
  const counts = {};
  for await (const line of lines) {
    const mode = /"mode":"([^"]*)"/.exec(line)[1];
    if (!Object.hasOwn(Steps.BOARDS, mode)) continue;
    const trace = JSON.parse(line);
    if (trace.finalBoard === undefined) throw new Error(`trace ${trace.endedAt}: no final board`);
    const mine = trace.finalBoard.cells.map((cell) => cell.mine === true);
    const c = counts[mode] ??= { positions: 0, withChordCandidate: 0, withWrongFlagChord: 0, actualChords: 0, actualWrongFlagChords: 0 };
    TrainingCore.replay(trace, trace.outcome, Steps.BOARDS[mode], deps, (event, view) => {
      if ((event.kind !== 'lup' && event.kind !== 'rdown') || !Number.isInteger(event.index) || view.revealedCount === 0) return;
      c.positions++;
      let chord = false;
      let wrongChord = false;
      for (let i = 0; i < view.revealed.length; i++) {
        if (!view.revealed[i] || view.adjacent[i] === 0) continue;
        const st = chordState(view, i, mine);
        if (!st.ready) continue;
        chord = true;
        if (st.wrong) wrongChord = true;
      }
      if (chord) c.withChordCandidate++;
      if (wrongChord) c.withWrongFlagChord++;
      if (event.kind === 'lup' && event.chordGesture !== true && view.revealed[event.index] && view.adjacent[event.index] > 0) {
        const st = chordState(view, event.index, mine);
        if (st.ready) {
          c.actualChords++;
          if (st.wrong) c.actualWrongFlagChords++;
        }
      }
    });
  }
  for (const [mode, c] of Object.entries(counts)) {
    console.log(JSON.stringify({ mode, ...c,
      wrongFlagChordAvailableShare: c.withWrongFlagChord / c.positions,
      wrongFlagChordPlayedShare: c.actualWrongFlagChords / c.positions }));
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
