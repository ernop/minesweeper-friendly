'use strict';

// Unit tests for coaches-storage.js, coaches-eval-core.js, and Program #1 data integrity.

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');

const repo = path.join(__dirname, '..');

// Load coaches-storage.js into a clean VM context with WebCrypto getRandomValues.
const storageCtx = vm.createContext({
  crypto: {
    getRandomValues: (arr) => crypto.randomFillSync(arr),
  },
});
vm.runInContext(fs.readFileSync(path.join(repo, 'coaches-storage.js'), 'utf8'), storageCtx, { filename: 'coaches-storage.js' });
const { buildCoachingEvent, COACHING_EVENT_SCHEMA_VERSION } = vm.runInContext(
  '({ buildCoachingEvent, COACHING_EVENT_SCHEMA_VERSION })', storageCtx);

const evalCore = require(path.join(repo, 'coaches-eval-core.js'));

let checks = 0;
function check(name, fn) {
  try {
    fn();
  } catch (err) {
    err.message = name + ': ' + err.message;
    throw err;
  }
  checks++;
}

check('buildCoachingEvent validates and normalizes fields', () => {
  const ev = buildCoachingEvent({
    programId: '2026-12-27-gemini-neon-xhigh',
    programVersion: '1.0.0',
    activityId: 'drill-1-pipeline',
    kind: 'run',
    startedAt: 1798400000000,
    endedAt: 1798400045000,
    status: 'target-met',
    metrics: { medianGapMs: 148.5, emptyVal: null },
    tags: ['drill-1', ' mode:pipeline1 '],
    detail: { mode: 'pipeline1' },
  });
  assert.equal(ev.schemaVersion, COACHING_EVENT_SCHEMA_VERSION);
  assert.match(ev.id, /^[0-9a-f]{32}$/);
  assert.deepEqual(JSON.parse(JSON.stringify(ev.metrics)), { medianGapMs: 148.5 });
  assert.deepEqual(JSON.parse(JSON.stringify(ev.tags)), ['drill-1', 'mode:pipeline1']);
});

check('buildCoachingEvent fails loudly on bad inputs', () => {
  assert.throws(() => buildCoachingEvent({ programId: 'BAD ID', programVersion: '1', activityId: 'a', kind: 'run', startedAt: 1000 }));
  assert.throws(() => buildCoachingEvent({ programId: 'ok-id', programVersion: '1', activityId: 'a', kind: 'bogus', startedAt: 1000 }));
  assert.throws(() => buildCoachingEvent({ programId: 'ok-id', programVersion: '1', activityId: 'a', kind: 'run', startedAt: 2000, endedAt: 1000 }));
  assert.throws(() => buildCoachingEvent({ programId: 'ok-id', programVersion: '1', activityId: 'a', kind: 'run', startedAt: 1000, metrics: { x: NaN } }));
});

check('Mann-Whitney U handles ties and matches known direction/p-value', () => {
  const a = [100, 102, 102, 105, 108, 110, 112];
  const b = [82, 84, 86, 86, 89, 91, 93];
  const res = evalCore.evalMannWhitney(a, b);
  assert.equal(res.n1, 7);
  assert.equal(res.n2, 7);
  assert.ok(res.pValue < 0.005, 'expected p < 0.005, got ' + res.pValue);
  assert.equal(res.cliffsDelta, -1);

  const small = evalCore.evalMannWhitney([1, 2, 3], [4, 5, 6]);
  assert.equal(small.pValue, null);
  assert.equal(small.cliffsDelta, 1);
});

check('strict >180s AFK exclusion and endgame 80-100% interpolation', () => {
  const cleanWin = {
    endedAt: 1000,
    outcome: 'win',
    timeMs: 100000,
    bv3: 180,
    boardChangingClicks: 220,
    noOpClicks: 30,
    hzini: 130,
    flagChordGapMs: 170,
    unusedCorrectFlags: 5,
    actionEvaluations: [
      { atMs: 40000, evidence: { boardProgress: 0.5 } },
      { atMs: 70000, evidence: { boardProgress: 0.75 } },
      { atMs: 90000, evidence: { boardProgress: 0.95 } },
      { action: 'no-op', atMs: 50000, evidence: { reason: 'chord-short-of-flags' } },
    ],
  };
  const afkWin = { ...cleanWin, endedAt: 2000, timeMs: 180001 };
  const exact180 = { ...cleanWin, endedAt: 3000, timeMs: 180000 };

  // At 70s progress is 0.75, at 90s progress is 0.95 => 0.80 occurs at 75s => endgame = 25s
  const eg = evalCore.evalEndgameTime80to100(cleanWin);
  assert.ok(Math.abs(eg - 25.0) < 1e-9, 'expected 25.0, got ' + eg);
  assert.equal(evalCore.evalEndgameTime80to100(afkWin), null);

  const sum = evalCore.summarizeExpertSlice([cleanWin, afkWin, exact180]);
  assert.equal(sum.nWinsAll, 3);
  assert.equal(sum.nWinsClean, 2);
  assert.equal(sum.afkExcluded, 1);
  assert.equal(sum.medians.chordShortOfFlags, 1);

  // Empty actionEvaluations must NEVER fabricate 20% endgame time or 0 premature chords.
  const noEvalWin = { ...cleanWin, endedAt: 4000, actionEvaluations: [] };
  assert.equal(evalCore.evalEndgameTime80to100(noEvalWin), null);
  const noEvalSum = evalCore.summarizeExpertSlice([noEvalWin]);
  assert.equal(noEvalSum.counts.endgame80to100s, 0);
  assert.equal(noEvalSum.counts.chordShortOfFlags, 0);
  assert.equal(noEvalSum.counts.gwsPerWin, 0);
});

check('evaluateProgramCorrelation splits exclusive vs mixed exposure and evaluates gates', () => {
  const hour = 3600 * 1000;
  const t0 = Date.UTC(2026, 11, 28, 12, 0, 0);
  const makeWin = (endedAt, timeMs, gapMs, noOps) => ({
    endedAt,
    outcome: 'win',
    timeMs,
    bv3: 175,
    boardChangingClicks: 210,
    noOpClicks: noOps,
    flagChordGapMs: gapMs,
    unusedCorrectFlags: 4,
    actionEvaluations: [],
  });
  const games = [
    makeWin(t0 - 10 * hour, 100000, 212, 40),
    makeWin(t0 - 9 * hour, 98000, 212, 38),
    makeWin(t0 - 8 * hour, 99000, 215, 39),
    makeWin(t0 - 7 * hour, 97000, 210, 37),
    makeWin(t0 - 6 * hour, 101000, 214, 41),
    // Post-study games: first 5 exclusive, 6th mixed with another program within 24h
    makeWin(t0 + 1 * hour, 88000, 165, 22),
    makeWin(t0 + 2 * hour, 89000, 168, 20),
    makeWin(t0 + 3 * hour, 90000, 170, 24),
    makeWin(t0 + 4 * hour, 87000, 160, 19),
    makeWin(t0 + 5 * hour, 91000, 172, 21),
    makeWin(t0 + 30 * hour, 92000, 175, 25),
  ];
  const events = [
    buildCoachingEvent({
      programId: 'prog-a',
      programVersion: '1.0.0',
      activityId: 'drill-1-pipeline',
      kind: 'run',
      startedAt: t0,
      endedAt: t0 + 600000,
      status: 'target-met',
      metrics: { medianGapMs: 150 },
    }),
    buildCoachingEvent({
      programId: 'prog-b',
      programVersion: '1.0.0',
      activityId: 'other-drill',
      kind: 'run',
      startedAt: t0 + 26 * hour,
      endedAt: t0 + 26 * hour + 300000,
      status: 'completed',
      metrics: { score: 1 },
    }),
  ];
  const spec = {
    id: 'prog-a',
    activities: [{ activityId: 'drill-1-pipeline', label: 'Drill 1', primaryMetric: 'medianGapMs', unit: 'ms', lowerIsBetter: true, target: 155 }],
    gates: [
      { id: 'time', tier: 'Primary', label: 'Win time', source: 'series', field: 'timeS', stat: 'median', unit: 's', op: '<=', target: 91.5, minN: 5 },
      { id: 'gap', tier: 'Mech', label: 'Gap', source: 'series', field: 'flagChordGapMs', stat: 'median', unit: 'ms', op: '<=', target: 180, minN: 3 },
    ],
  };
  const report = evalCore.evaluateProgramCorrelation(games, events, spec, { baselineWindow: 1000 });
  assert.equal(report.exposure.preGames, 5);
  assert.equal(report.exposure.postGames, 6);
  assert.equal(report.exposure.postExclusiveGames, 5);
  assert.equal(report.exposure.postMixedGames, 1);
  assert.deepEqual(report.exposure.overlappingPrograms, ['prog-b']);
  assert.equal(report.gates[0].status, 'pass');
  assert.equal(report.gates[1].status, 'pass');
  assert.equal(report.transferWindow12h.afterStudy.nGames, 5);
  assert.equal(report.transferWindow12h.withoutRecentStudy.nGames, 1);
  assert.equal(report.activitySummary.activities[0].latestMedian, 150);

  // Regression: a long event in another program starting >24h before g but ending inside 24h
  // must mark g as mixed; a game ending BEFORE a program event finishes must NOT count in 12h transfer.
  const longOtherEvent = buildCoachingEvent({
    programId: 'prog-c',
    programVersion: '1.0.0',
    activityId: 'long-study',
    kind: 'study',
    startedAt: t0 + 2 * hour,
    endedAt: t0 + 28 * hour,
    status: 'completed',
  });
  const overlappingGame = makeWin(t0 + 29 * hour, 90000, 170, 22);
  const midDrillEvent = buildCoachingEvent({
    programId: 'prog-a',
    programVersion: '1.0.0',
    activityId: 'drill-1-pipeline',
    kind: 'run',
    startedAt: t0 + 28 * hour,
    endedAt: t0 + 31 * hour,
    status: 'completed',
  });
  const report2 = evalCore.evaluateProgramCorrelation(
    [...games, overlappingGame],
    [events[0], longOtherEvent, midDrillEvent],
    spec,
    { baselineWindow: 1000 },
  );
  assert.ok(report2.exposure.overlappingPrograms.includes('prog-c'));
  // overlappingGame ends at t0+29h (>12h after events[0] at t0+10m, and BEFORE midDrillEvent ends at t0+31h)
  assert.equal(report2.transferWindow12h.afterStudy.nGames, 5);
  assert.equal(report2.transferWindow12h.withoutRecentStudy.nGames, 2);
});

check('Program #1 data module parses cleanly with expected deck counts', () => {
  const src = fs.readFileSync(path.join(repo, 'coaches/2026-12-27-gemini-neon-xhigh/player-drill-data.js'), 'utf8');
  const data = vm.runInNewContext(src.replace(/^export const PLAYER_DRILL_DATA =/m, 'const PLAYER_DRILL_DATA =') + '\nPLAYER_DRILL_DATA;');
  assert.equal(data.flashcards.length, 72);
  assert.equal(data.endgames.length, 30);
  assert.equal(data.openings.length, 40);
  for (const fc of data.flashcards) {
    assert.ok(Array.isArray(fc.safes) && fc.safes.length > 0, 'flashcard has safes');
  }
});

console.log(`coaches-eval-core-test: all ${checks} checks passed`);
