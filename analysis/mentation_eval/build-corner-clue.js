#!/usr/bin/env node
// Extract games reaching the top-left corner prefix A1 -> A2 -> A3 -> B3
// (columns A..C = x 0..2, rows 1..4 = y 0..3) with A1 = 1 and A2 = 1 for the
// exploratory clue-contrast study (corner_clue.py; BACKLOG "Which clue changes
// the next click?"). Replays every traced Standard game through
// TrainingCore.replay and verifies proven squares before move 5 with
// GuardianAngel.proveLevels, editing no shipped or pinned file.
//
// Usage (from analysis/mentation_eval): node build-corner-clue.js DATA_DIR
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const zlib = require('zlib');

const REPO = path.join(__dirname, '..', '..');
const { BOARDS } = require('./build-steps.js');
const GuardianAngel = require(path.join(REPO, 'guardian-angel.js'));
const TrainingCore = require(path.join(REPO, 'training-core.js'));
const { randomPlacement } = require(path.join(REPO, 'solver.js'));
const { fromSeed, VERSION: rngVersion } = require(path.join(REPO, 'rng.js'));

const REPLAY_DEPS = Object.freeze({ randomPlacement, fromSeed, rngVersion });
const PRESS_MATCH_MS = 2000;
const FACT_MINE = 1;
const FACT_SAFE = 2;
const TARGET_PAIRS = new Set(['1/1', '1/2', '2/2', '2/3']);
const PROVEN_PAIRS = new Set(['1/1', '2/2']);

function cornerCells(width) {
  return {
    a1: 0,
    a2: width,
    a3: 2 * width,
    b3: 2 * width + 1,
    c1: 2,
    c2: width + 2,
    c3: 2 * width + 2,
    c4: 3 * width + 2,
  };
}

// Pair each lup event in trace order with the immediately preceding unconsumed
// ldown within PRESS_MATCH_MS, so neither a noop release nor an earlier move
// can share its ldown with a later release that lacked a press event. A right
// press is its own press. Both-button chords never reach the measured moves:
// the prefix is four reveals, and with no flag standing a move-5 chord is a
// noop. Board input events are recorded in time order (only 'decision'
// events run backwards in stored traces), so a release before its press is
// a broken trace.
function buildPressMap(trace) {
  const pressByEvent = new WeakMap();
  let pendingLdownT = null;
  for (const e of trace.events) {
    if (e.kind === 'ldown') {
      pendingLdownT = e.t;
    } else if (e.kind === 'left-release-unseen') {
      pendingLdownT = null;
    } else if (e.kind === 'lup') {
      if (pendingLdownT !== null && e.t < pendingLdownT) {
        throw new Error(`trace ${trace.endedAt}: left release at ${e.t} precedes its press at ${pendingLdownT}`);
      }
      const matched = pendingLdownT !== null && e.t - pendingLdownT <= PRESS_MATCH_MS ? pendingLdownT : null;
      pressByEvent.set(e, matched);
      pendingLdownT = null;
    } else if (e.kind === 'rdown' && e.chordGesture !== true) {
      pressByEvent.set(e, e.t);
    }
  }
  return pressByEvent;
}

// Inspect one Standard trace. Returns { status, record } where status is one of:
//   'matched'      - clean A1->A2->A3->B3 reveal prefix with A1=1, A2=1 and a 5th move
//   'other-prefix' - replayed cleanly, but did not reach that exact 4-reveal prefix
//   'other-digits' - reached that prefix with a 5th move, but A1 or A2 was not 1
//   'loss-on-prefix' - replayed cleanly, matched prefix cells so far, and ended by move 4
//   or TrainingCore.replay's non-'replayed' status ('no-reveal', 'no-layout', 'diverged').
// isNoop below repeats TrainingCore.replay's noop rules, because move 5's
// board must be read inside the replay; every game checks that both agree.
function extractCornerGame(trace, board, deps = REPLAY_DEPS) {
  if (trace.justiceEnabled === true) {
    throw new Error(`trace ${trace.endedAt}: Guardian Angel trace in Standard mode ${trace.mode}`);
  }
  const cells = cornerCells(board.width);
  const pressByEvent = buildPressMap(trace);
  let move5State = null;
  let fifthInput = null;
  let effectiveSeen = 0;

  const replay = TrainingCore.replay(trace, trace.outcome, board, deps, (event, view) => {
    const pressT = pressByEvent.has(event) ? pressByEvent.get(event) : null;
    const isNoop = (() => {
      if (event.kind === 'lup' && event.chordGesture === true && !view.revealed[event.index]) return true;
      if (event.kind === 'lup') {
        if (!view.revealed[event.index] && !view.flagged[event.index]) return false;
        if (view.flagged[event.index] || view.adjacent[event.index] === 0) return true;
        let flags = 0;
        let covered = 0;
        for (const n of view.around[event.index]) {
          if (view.flagged[n]) flags++;
          else if (!view.revealed[n]) covered++;
        }
        return covered === 0 || flags !== view.adjacent[event.index];
      }
      return Boolean(view.revealed[event.index]);
    })();

    if (isNoop) return { pressT };
    const effIdx = effectiveSeen++;
    if (effIdx !== 4) return { pressT };
    fifthInput = { t: event.t, index: event.index };

    // Capture the exact visible digits, flags, and solver proof right before move 5.
    let flagCount = 0;
    for (let i = 0; i < view.flagged.length; i++) if (view.flagged[i]) flagCount++;
    const a1Rev = Boolean(view.revealed[cells.a1]);
    const a2Rev = Boolean(view.revealed[cells.a2]);
    const a3Rev = Boolean(view.revealed[cells.a3]);
    const b3Rev = Boolean(view.revealed[cells.b3]);
    const exactFour = view.revealedCount === 4 && flagCount === 0 && a1Rev && a2Rev && a3Rev && b3Rev;
    if (!exactFour) return { pressT };

    const a1 = view.adjacent[cells.a1];
    const a2 = view.adjacent[cells.a2];
    const a3 = view.adjacent[cells.a3];
    const b3 = view.adjacent[cells.b3];
    if (a1 !== 1 || a2 !== 1) {
      move5State = { a1, a2, a3, b3, provenSafe: null, provenMine: null };
      return { pressT };
    }

    const proofView = {
      width: board.width,
      height: board.height,
      mines: board.mines,
      revealed: Array.from(view.revealed, Boolean),
      adjacent: view.adjacent,
    };
    const proof = GuardianAngel.proveLevels(proofView, GuardianAngel.rawClues(proofView));
    const provenSafe = [];
    const provenMine = [];
    for (const [idx, fact] of proof.facts) {
      if (view.revealed[idx] || view.flagged[idx]) continue;
      if (fact === FACT_SAFE) provenSafe.push(idx);
      else if (fact === FACT_MINE) provenMine.push(idx);
    }
    provenSafe.sort((u, v) => u - v);
    provenMine.sort((u, v) => u - v);
    move5State = { a1, a2, a3, b3, provenSafe, provenMine };
    return { pressT };
  });

  if (replay.status !== 'replayed') return { status: replay.status, record: null };

  const effective = [];
  const noopsBeforeStep = [];
  let pendingNoops = 0;
  for (const s of replay.steps) {
    if (s.kind.startsWith('noop-')) {
      pendingNoops++;
      continue;
    }
    noopsBeforeStep.push(pendingNoops);
    pendingNoops = 0;
    effective.push(s);
  }

  const fifthAgrees = effective.length < 5 ? fifthInput === null
    : fifthInput !== null && fifthInput.t === effective[4].t && fifthInput.index === effective[4].index;
  if (effectiveSeen !== effective.length || !fifthAgrees) {
    throw new Error(`trace ${trace.endedAt}: noop classification disagrees with TrainingCore.replay`);
  }

  const prefixTargets = [cells.a1, cells.a2, cells.a3, cells.b3];
  const expectedKinds = ['first-reveal', 'reveal', 'reveal', 'reveal'];
  for (let i = 0; i < Math.min(4, effective.length); i++) {
    const s = effective[i];
    if (s.kind !== expectedKinds[i] || s.index !== prefixTargets[i] || s.opened !== 1 || s.openedZeros !== 0) {
      return { status: 'other-prefix', record: null };
    }
  }
  if (effective.length < 5) {
    return { status: 'loss-on-prefix', record: null };
  }
  // Four single-square reveals and no flag leave exactly those four open.
  if (move5State === null) {
    throw new Error(`trace ${trace.endedAt}: prefix matched but move 5's board was not captured`);
  }
  if (move5State.a1 !== 1 || move5State.a2 !== 1) {
    return { status: 'other-digits', record: null };
  }

  const pair = `${move5State.a3}/${move5State.b3}`;
  const expectedC234 = [cells.c2, cells.c3, cells.c4].sort((u, v) => u - v);
  if (TARGET_PAIRS.has(pair)) {
    const expectedSafe = PROVEN_PAIRS.has(pair) ? expectedC234 : [];
    const sameSafe = move5State.provenSafe.length === expectedSafe.length
      && move5State.provenSafe.every((v, i) => v === expectedSafe[i]);
    if (!sameSafe || move5State.provenMine.length !== 0) {
      throw new Error(
        `trace ${trace.endedAt}: unexpected proof for pair ${pair}: `
        + `safe=${JSON.stringify(move5State.provenSafe)} mine=${JSON.stringify(move5State.provenMine)}`,
      );
    }
  }

  const presses = effective.slice(0, 5).map((s) => s.before.pressT);
  const s3 = effective[2];
  const s4 = effective[3];
  const s5 = effective[4];
  const s6 = effective.length >= 6 ? effective[5] : null;
  const move5Survived = s6 !== null || trace.outcome === 'win';
  // No flag stands before move 5, so it is a reveal or a flag; only a reveal
  // can end the game, and only as the last input; a proven-safe square never
  // holds a mine.
  if (s5.kind !== 'reveal' && s5.kind !== 'flag') {
    throw new Error(`trace ${trace.endedAt}: unexpected move-5 kind ${s5.kind}`);
  }
  if (!move5Survived && (s5.kind !== 'reveal' || replay.steps[replay.steps.length - 1] !== s5)) {
    throw new Error(`trace ${trace.endedAt}: move 5 ended the game without being its last reveal`);
  }
  if (!move5Survived && move5State.provenSafe.includes(s5.index)) {
    throw new Error(`trace ${trace.endedAt}: move 5 hit a mine on a square proven safe`);
  }

  const gapMs = presses[4] !== null && presses[3] !== null ? presses[4] - presses[3] : null;
  const preGapMs = presses[3] !== null && presses[2] !== null ? presses[3] - presses[2] : null;
  const triggerGapMs = s5.t - s4.t;
  const revealToPressMs = presses[4] !== null ? presses[4] - s4.t : null;
  const noopsInPrefix = noopsBeforeStep[0] + noopsBeforeStep[1] + noopsBeforeStep[2] + noopsBeforeStep[3];
  const noopsBefore5 = noopsBeforeStep[4];

  const move5Col = s5.index % board.width;
  const move5Row = Math.floor(s5.index / board.width);
  const move6PlaysC234 = s6 !== null && s6.kind === 'reveal' && expectedC234.includes(s6.index);

  return {
    status: 'matched',
    record: {
      key: trace.mode,
      endedAt: trace.endedAt,
      outcome: trace.outcome,
      a1: move5State.a1,
      a2: move5State.a2,
      a3: move5State.a3,
      b3: move5State.b3,
      pair,
      provenSafe: move5State.provenSafe,
      provenMine: move5State.provenMine,
      move5Kind: s5.kind,
      move5Index: s5.index,
      move5Col,
      move5Row,
      isC1Reveal: s5.kind === 'reveal' && s5.index === cells.c1,
      isC234Reveal: s5.kind === 'reveal' && expectedC234.includes(s5.index),
      isProvenSafeReveal: s5.kind === 'reveal' && move5State.provenSafe.includes(s5.index),
      move5Survived,
      move6Kind: s6 === null ? null : s6.kind,
      move6Index: s6 === null ? null : s6.index,
      move6PlaysC234,
      gapMs,
      preGapMs,
      triggerGapMs,
      revealToPressMs,
      noopsInPrefix,
      noopsBefore5,
      b3T: s4.t,
      a3T: s3.t,
    },
  };
}

async function buildDataset(dataDir) {
  const deps = REPLAY_DEPS;
  const tracesPath = path.join(dataDir, 'traces.jsonl.gz');
  const outPath = path.join(dataDir, 'corner-clue.jsonl.gz');
  const metaPath = path.join(dataDir, 'corner-clue-meta.json');

  const tracesHash = crypto.createHash('sha256');
  const outHash = crypto.createHash('sha256');
  const gzipOut = zlib.createGzip();
  gzipOut.on('data', (chunk) => outHash.update(chunk));
  const sink = fs.createWriteStream(outPath);
  gzipOut.pipe(sink);

  const statusCounts = {};
  const pairCounts = {};
  let standardTraces = 0;
  let matched = 0;

  const tracesStream = fs.createReadStream(tracesPath);
  tracesStream.on('data', (chunk) => tracesHash.update(chunk));
  const rl = readline.createInterface({ input: tracesStream.pipe(zlib.createGunzip()) });
  // Every line is parsed: a text match on "mode" could pick a nested key.
  for await (const line of rl) {
    if (!line) continue;
    const trace = JSON.parse(line);
    if (!Object.hasOwn(BOARDS, trace.mode)) continue;
    standardTraces++;
    const res = extractCornerGame(trace, BOARDS[trace.mode], deps);
    statusCounts[res.status] = (statusCounts[res.status] || 0) + 1;
    if (res.record !== null) {
      matched++;
      pairCounts[res.record.pair] = (pairCounts[res.record.pair] || 0) + 1;
      gzipOut.write(JSON.stringify(res.record) + '\n');
    }
  }
  gzipOut.end();
  await new Promise((resolve, reject) => {
    sink.on('finish', resolve);
    sink.on('error', reject);
  });

  const meta = {
    standardTraces,
    matched,
    statusCounts,
    pairCounts,
    tracesSha256: tracesHash.digest('hex'),
    outputSha256: outHash.digest('hex'),
  };
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2) + '\n');
  return meta;
}

if (require.main === module) {
  const dataDir = process.argv[2];
  if (!dataDir) {
    console.error('usage: node build-corner-clue.js DATA_DIR');
    process.exit(1);
  }
  buildDataset(dataDir)
    .then((meta) => console.log(JSON.stringify(meta)))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
} else {
  module.exports = { cornerCells, buildPressMap, extractCornerGame, buildDataset, REPLAY_DEPS, TARGET_PAIRS, PROVEN_PAIRS };
}
