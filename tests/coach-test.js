'use strict';
// Unit tests for coach.js: mode registry, flag/chord/bail/shield detectors,
// overlap pattern classification, record validation, and transfer/state analytics.
//
// Usage: node tests/coach-test.js

const assert = require('node:assert/strict');
const GuardianAngel = require('../guardian-angel.js');
const Coach = require('../coach.js');

globalThis.GuardianAngel = GuardianAngel;

// Helper to construct a valid visible board from a mine layout and open/flag
// mask: mineRows uses '*' for mine, '.' for safe; maskRows uses 'o' for
// revealed, 'F' for covered + flagged, '.' for covered.
function buildBoard(mineRows, maskRows) {
  const height = mineRows.length;
  const width = mineRows[0].length;
  const mine = new Array(width * height).fill(false);
  let mines = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (mineRows[y][x] === '*') {
        mine[y * width + x] = true;
        mines++;
      }
    }
  }
  const adjacent = new Array(width * height).fill(0);
  for (let i = 0; i < mine.length; i++) {
    if (mine[i]) continue;
    adjacent[i] = GuardianAngel.neighbors(i, width, height).filter((n) => mine[n]).length;
  }
  const revealed = new Array(width * height).fill(false);
  const flagged = new Array(width * height).fill(false);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const ch = maskRows[y][x];
      const i = y * width + x;
      if (ch === 'o') {
        if (mine[i]) throw new Error('fixture reveals a mine at ' + x + ',' + y);
        revealed[i] = true;
      } else if (ch === 'F') {
        flagged[i] = true;
      }
    }
  }
  return { view: { width, height, mines, revealed, adjacent }, flagged, mine };
}

let checks = 0;
function check(name, condition) {
  checks++;
  if (!condition) throw new Error('FAIL: ' + name);
}

//-------MODES & VALIDATION-------

check('five coach modes exist', Coach.MODES.length === 5);
for (const id of ['coach-no-waste', 'coach-strict-hybrid', 'coach-early-bail', 'coach-scan-shield', 'coach-full']) {
  check('recognizes ' + id, Coach.isPlayMode(id));
}
check('standard is not a coach mode', !Coach.isPlayMode('standard'));
assert.throws(() => Coach.featuresOf('standard'), /unknown coach play mode/);
check('strict hybrid enables noWaste, strictFlags, and openingDiscipline without scanShield',
  Coach.featuresOf('coach-strict-hybrid').noWaste
  && Coach.featuresOf('coach-strict-hybrid').strictFlags
  && Coach.featuresOf('coach-strict-hybrid').openingDiscipline
  && !Coach.featuresOf('coach-strict-hybrid').scanShield);
check('full mix enables noWaste, openingDiscipline, earlyBail, and scanShield',
  Coach.featuresOf('coach-full').noWaste
  && Coach.featuresOf('coach-full').openingDiscipline
  && Coach.featuresOf('coach-full').earlyBail
  && Coach.featuresOf('coach-full').scanShield);

const validRecord = Coach.emptyCounters('coach-full', {
  flagBudget: 35, bailDelayMs: 450, shieldPenaltyS: 20, coachSounds: 'corrections',
});
check('emptyCounters passes validCoachRecord', Coach.validCoachRecord(validRecord));
check('emptyCounters records optional coachSounds', validRecord.coachSounds === 'corrections');
check('validCoachRecord accepts all coachSounds modes',
  ['off', 'corrections', 'all'].every((m) => Coach.validCoachRecord({ ...validRecord, coachSounds: m })));
check('validCoachRecord rejects invalid coachSounds',
  !Coach.validCoachRecord({ ...validRecord, coachSounds: 'loud' })
  && !Coach.validCoachRecord({ ...validRecord, coachSounds: true }));
check('rejects wrong version', !Coach.validCoachRecord({ ...validRecord, version: 2 }));
check('rejects invalid flagBudget', !Coach.validCoachRecord({ ...validRecord, flagBudget: 99 }));
check('rejects invalid shieldPenaltyS', !Coach.validCoachRecord({ ...validRecord, shieldPenaltyS: 15 }));
check('rejects negative count', !Coach.validCoachRecord({ ...validRecord, noOpCues: -1 }));
check('rejects negative blockedLowValueFlags', !Coach.validCoachRecord({ ...validRecord, blockedLowValueFlags: -1 }));
// Legacy v1 Coach records without the newer optional counters stay valid.
const legacyV1 = { ...validRecord };
delete legacyV1.blockedLowValueFlags;
delete legacyV1.openingTrapBlocks;
delete legacyV1.skippedHighNumbers;
delete legacyV1.endgamePointlessFlags;
delete legacyV1.disciplinePenaltyMs;
delete legacyV1.shieldPenaltyS;
delete legacyV1.coachSounds;
check('legacy v1 coach record without newer optional fields stays valid', Coach.validCoachRecord(legacyV1));
check('rejects unknown pattern family', !Coach.validCoachRecord({
  ...validRecord,
  slowPatterns: { ...validRecord.slowPatterns, bogus: 1 },
}));

//-------FLAG EVALUATION (wrong flag & 1-cell flag)-------
{
  // Useful flag: mine at (0,0); '1' at (1,1) touches 3 covered cells (0,0),(1,0),(2,0).
  // Flagging (0,0) leaves 2 openable safe cells around (1,1) -> useful flag!
  const { view, flagged } = buildBoard(
    ['*..', '...', '...'],
    ['F..', 'ooo', 'ooo'],
  );
  const res = Coach.evaluateFlagPlacement(view, flagged, 0);
  check('useful flag (2+ chord targets) is neither wrong nor low-value',
    !res.wrongFlag && !res.lowValueFlag && res.maxChordOpens === 2);
}

{
  // Low-value single-cell flag: mine at (0,0); only (0,0) and (1,0) covered,
  // (0,1)='1' and (1,1)='1' each have 2 covered neighbors -> maxChordOpens === 1.
  const { view, flagged } = buildBoard(
    ['*..', '...', '...'],
    ['F.o', 'ooo', 'ooo'],
  );
  const res = Coach.evaluateFlagPlacement(view, flagged, 0);
  check('1-cell flag is flagged as low-value single-cell-chord',
    !res.wrongFlag && res.lowValueFlag && res.lowValueReason === 'single-cell-chord' && res.maxChordOpens === 1);
}

{
  // Low-value no-chord-target flag: only (0,0) is covered and is a mine -> 0 openable cells.
  const { view, flagged } = buildBoard(
    ['*..', '...', '...'],
    ['Foo', 'ooo', 'ooo'],
  );
  const res = Coach.evaluateFlagPlacement(view, flagged, 0);
  check('isolated 1-mine flag with 0 chord targets is low-value no-chord-target',
    !res.wrongFlag && res.lowValueFlag && res.lowValueReason === 'no-chord-target' && res.maxChordOpens === 0);
}

{
  // Wrong flag on a counting-proven-safe cell: mine at (1,0), (0,0)='1' touches only (1,0)
  // so (1,0) is counting-proven mine; (1,1)='1' touches (1,0) and (2,0) so (2,0) is counting-safe.
  const { view, flagged } = buildBoard(
    ['.*.', '...', '...'],
    ['o.F', 'ooo', 'ooo'],
  );
  const res = Coach.evaluateFlagPlacement(view, flagged, 2);
  check('flagging a counting-proven-safe cell triggers wrongFlag',
    res.wrongFlag && res.provenSafeTier === 'counting');
}

{
  // Wrong flag overflagging an adjacent '1' even before counting proves safe:
  const { view, flagged } = buildBoard(
    ['*..', '...', '...'],
    ['FF.', 'ooo', 'ooo'],
  );
  const res = Coach.evaluateFlagPlacement(view, flagged, 1);
  check('overflagging adjacent number triggers wrongFlag with overflaggedNumbers',
    res.wrongFlag && res.overflaggedNumbers.includes(4));
}

{
  // Only the centre '1' is open, the safe northeast corner is flagged, and
  // then the northwest mine: the centre has two flags for one mine, which
  // shows one of them is wrong but not which, so the new flag is not blamed.
  const { view, flagged } = buildBoard(
    ['*..', '...', '...'],
    ['F.F', '.o.', '...'],
  );
  for (const placed of [0, 2]) {
    const res = Coach.evaluateFlagPlacement(view, flagged, placed);
    check('a number with too many flags names every flag around it, not the one just placed (' + placed + ')',
      !res.wrongFlag && res.provenSafeTier === null && res.overflaggedNumbers.join() === '4'
      && res.conflictingFlags.join() === '0,2' && !res.lowValueFlag && !res.endgamePointless);
  }
}

//-------READY CHORDS-------
{
  // A '1' '1' pair over a mine at the bottom left, the bottom right flagged:
  // overlap proves that flag safe, so chording the top middle (its count
  // met by the flag) would open the mine; it is no easy move.
  const wrong = buildBoard(['...', '*..'], ['oo.', '..F']);
  const state = Coach.analyzeBoardState(wrong.view, wrong.flagged, []);
  check('a chord over a flag overlap proves safe is not ready',
    !state.readyChords.includes(1) && state.overlapOnlySafe.includes(5) && state.regime !== 'easy-local'
    && !state.localHintCells.includes(1));
  // The flag on the mine itself, but nothing proves it: the chord would
  // open a square the clues leave open, a guess.
  const guessed = buildBoard(['...', '*..'], ['oo.', 'F..']);
  check('a chord over a flag the clues do not prove is not ready',
    Coach.analyzeBoardState(guessed.view, guessed.flagged, []).readyChords.length === 0);
  // A flag counting proves a mine: every square the chord opens is proven safe.
  const proven = buildBoard(['*..', '...', '...'], ['F.o', 'ooo', 'ooo']);
  const provenState = Coach.analyzeBoardState(proven.view, proven.flagged, []);
  check('a chord over proven flags opening proven-safe squares is ready',
    provenState.readyChords.includes(3) && provenState.readyChords.includes(4));
  // Top row '1 2 1 1' over mines at the bottom left and third square: no
  // number's count alone proves anything, overlap proves the flagged third
  // square a mine and the second and fourth safe, so both chords over that
  // flag open only proven-safe squares.
  const overlap = buildBoard(['....', '*.*.'], ['oooo', '..F.']);
  const overlapState = Coach.analyzeBoardState(overlap.view, overlap.flagged, []);
  check('a chord whose squares overlap proves safe is ready',
    overlapState.countingFacts.size === 0 && overlapState.readyChords.join() === '2,3');
}

//-------CHORD EFFICIENCY-------
{
  // (2,0) is revealed '0' next to (1,1)='1', so chording (1,1) to open 1 cell is on an opening rim.
  const { view } = buildBoard(
    ['*..', '...', '...'],
    ['F.o', 'ooo', 'ooo'],
  );
  const rim = Coach.evaluateChordEfficiency(view, 4, [1]);
  check('1-cell chord on opening rim detected', rim.oneCellChord && rim.onOpeningRim);
  const multi = Coach.evaluateChordEfficiency(view, 4, [1, 2]);
  check('multi-cell chord is not 1-cell chord', !multi.oneCellChord && !multi.onOpeningRim);
}
{
  // Every revealed neighbor around (1,1) is > 0 -> not on opening rim.
  const { view } = buildBoard(
    ['*.*', '...', '*.*'],
    ['F.o', 'ooo', 'ooo'].map((r, y) => (y === 0 ? 'F..' : y === 2 ? '.o.' : 'ooo')),
  );
  const nonRim = Coach.evaluateChordEfficiency(view, 4, [1]);
  check('1-cell chord away from zero is not opening rim', nonRim.oneCellChord && !nonRim.onOpeningRim);
}

//-------STATE B (EARLY BAIL), EASY LOCAL, AND PATTERN CLASSIFICATION-------
{
  // 9x5 board:
  // Top row (y=0) is all covered with mines at x=0,2,4,6,8 -> row 1 is 1 2 1 2 1 2 1 2 1.
  //   Counting proves NOTHING on row 0; overlap proves (0,0),(2,0) mines and (1,0) safe!
  // Bottom-right (y=4): mine at (7,4), (8,4)='1' open touching ONLY (7,4) -> counting mine (7,4);
  //   (7,3)='1' touches (6,4) and (7,4) -> counting-safe at (6,4) = 4*9+6 = 42!
  const b = buildBoard(
    [
      '*.*.*.*.*',
      '.........',
      '.........',
      '.........',
      '.......*.',
    ],
    [
      '.........',
      'ooooooooo',
      'ooooooooo',
      'ooooooooo',
      'oooooo..o',
    ],
  );
  const stateLeft = Coach.analyzeBoardState(b.view, b.flagged, [10]); // anchor (1,1)
  check('State B detected when local has only 1-2 overlap and remote has counting-safe',
    stateLeft.regime === 'state-b' && stateLeft.localHard === true
    && stateLeft.remoteClusterCells.includes(42)); // (6,4) = 4*9+6 = 42

  const wallPat = Coach.classifyPatternAt(b.view, 0, stateLeft.countingFacts, stateLeft.overlapFacts);
  check('1-2 touching wall classified as 1-2-wall (got ' + wallPat + ')', wallPat === '1-2-wall');

  const stateRight = Coach.analyzeBoardState(b.view, b.flagged, [34]); // anchor (7,3)
  check('easy-local detected when counting-safe is within 2 squares',
    stateRight.regime === 'easy-local' && stateRight.localHintCells.includes(42));
}

{
  // Interior 1-2 (all clues strictly interior on a 7x6 board):
  // Covered strip across row 2 with mines at x=0,2,4,6? Keep walls covered too so
  // interior numbers at (2,3)='1', (3,3)='2', (4,3)='1' sit strictly off every wall!
  const interior12 = buildBoard(
    [
      '.......',
      '.......',
      '..*.*..',
      '.......',
      '.......',
    ],
    [
      '.......',
      '.......',
      '.......',
      'o.ooo.o',
      'ooooooo',
    ],
  );
  // Wait: row 2 cols 1..5 are covered and row 3 cols 2..4 are '1','2','1' ->
  // (2,3)='1' touches (1,2),(2,2),(3,2) AND (1,3) covered! To keep (2,3) touching ONLY 2 covered cells:
  // open (1,3) and (5,3) too, with mines at (0,2),(2,2),(4,2),(6,2) and cover rows 0..2 completely!
  const interior12Clean = buildBoard(
    [
      '.......',
      '.......',
      '*.*.*.*',
      '.......',
      '.......',
    ],
    [
      '.......',
      '.......',
      '.......',
      'ooooooo',
      'ooooooo',
    ],
  );
  // Wait: (0,3) is on left wall x=0; check (3,2)=17 (safe) touched by interior (2,3)='1' and (3,3)='2'!
  // Note: (0,3) touches (0,2),(1,2) so (0,3)='1' and (1,3)='2' prove (2,2) mine;
  // for (3,2) safe, the clues touching (3,2) are (2,3)='1', (3,3)='2', (4,3)='1' — ALL interior!
  const state = Coach.analyzeBoardState(interior12Clean.view, interior12Clean.flagged, [24]);
  check('hard-only board detected when only overlap moves exist', state.regime === 'hard-only');
  const pat = Coach.classifyPatternAt(interior12Clean.view, 17, state.countingFacts, state.overlapFacts); // (3,2) safe
  check('interior 1-2 classified as 1-2-interior (got ' + pat + ')', pat === '1-2-interior');
}

{
  // Interior 1-1 subset on 6x6 board:
  // (1,2)='1' (interior) touches {(2,2),(2,3)}; (1,3)='1' (interior) touches {(2,2),(2,3),(2,4)} -> (2,4)=26 safe!
  const interior11Clean = buildBoard(
    [
      '*.*...',
      '...*..',
      '......',
      '..*...',
      '......',
      '*.*...',
    ],
    [
      '......',
      'ooo...',
      'oo....',
      'oo....',
      'oo....',
      '......',
    ],
  );
  const state11 = Coach.analyzeBoardState(interior11Clean.view, interior11Clean.flagged, [13]);
  const target24 = 4 * 6 + 2; // (2,4) = 26
  const pat11 = Coach.classifyPatternAt(interior11Clean.view, target24, state11.countingFacts, state11.overlapFacts);
  check('interior 1-1 classified as 1-1-interior (got ' + pat11 + ')', pat11 === '1-1-interior');
}

//-------SCAN SHIELD-------
{
  // 9x5 board with counting-safe at (6,4)=42, overlap-safe at (1,0)=1,
  // and unproven sea cell at (0,4)=36 (no revealed number touches it when (0,3) & (1,3) & (1,4) are covered!).
  const s = buildBoard(
    [
      '*.*.*.*.*',
      '.........',
      '.........',
      '.........',
      '*......*.',
    ],
    [
      '.........',
      'ooooooooo',
      'ooooooooo',
      '..ooooooo',
      '..oooo..o',
    ],
  );
  // (0,4)=36 touches no revealed cell (all neighbors (0,3),(1,3),(1,4) covered) -> unproven sea cell!
  // (6,4)=42 is counting-safe!
  const shieldMissed = Coach.checkScanShield(s.view, 36);
  check('shield blocks unproven click when counting-safe exists elsewhere',
    shieldMissed.block === true && shieldMissed.reason === 'missed-safe'
    && shieldMissed.tier === 'counting' && shieldMissed.safeCells.includes(42));

  const shieldSafe = Coach.checkScanShield(s.view, 42);
  check('shield allows counting-safe click', shieldSafe.block === false);

  const shieldOverlapSafe = Coach.checkScanShield(s.view, 1);
  check('shield allows overlap-safe click', shieldOverlapSafe.block === false);
}

{
  // Genuine forced 50/50: mine at (0,0), only (0,0) and (1,0) covered, both (0,1) and (1,1) are '1'.
  const b = buildBoard(
    ['*.', '..', '..'],
    ['..', 'oo', 'oo'],
  );
  const forced = Coach.checkScanShield(b.view, 0);
  check('shield allows genuine forced 50/50 guess', forced.block === false);
}

{
  // Proven mine click when NO safe cell exists anywhere:
  // 5x2 board, mines at (0,0) and (4,0).
  // (0,0) is counting-proven mine (only covered neighbor of (0,1)='1');
  // (4,0) and (4,1) are touched only by (3,0)='1' and (3,1)='1' -> pure 50/50!
  const b = buildBoard(
    ['*...*', '.....'],
    ['.ooo.', 'oooo.'],
  );
  const mineClick = Coach.checkScanShield(b.view, 0);
  check('shield blocks clicking a proven mine even with no safe move',
    mineClick.block === true && mineClick.reason === 'proven-mine' && mineClick.clickedWasMine === true);
  const guessClick = Coach.checkScanShield(b.view, 4);
  check('shield allows clicking into the 50/50 on that same board', guessClick.block === false);
}

{
  // Whole-board mine-count proof: 1 mine total at (0,0), (0,0) is counting-proven mine,
  // so distant covered cell (3,2)=11 is whole-board proven safe!
  const wb = buildBoard(
    ['*...', '....', '....'],
    ['.ooo', 'oooo', 'ooo.'],
  );
  const wbClick = Coach.checkScanShield(wb.view, 11);
  check('shield never falsely blocks a whole-board proven-safe move', wbClick.block === false);
}

//-------TRANSFER & STATE SAMPLE ANALYTICS-------
{
  const bvPerSecond = (r) => r.bv3 / (r.timeMs / 1000);
  const ioeOf = (r) => r.bv3 / (r.boardChangingClicks + r.noOpClicks);
  const fatalKindOf = (r) => r._fatal;
  const deps = { bvPerSecond, ioeOf, fatalKindOf };
  const day0 = new Date(2026, 10, 20, 12, 0, 0).getTime();
  // The offset a browser here records with each game (observedTimeZone).
  const offsetAt = (endedAt) => 0 - new Date(endedAt).getTimezoneOffset();

  const stdWin = (i, dayOffset, timeMs, noops, leftHard, stateSample) => ({
    endedAt: day0 + dayOffset * 86400000 + i * 60000,
    utcOffsetMin: offsetAt(day0 + dayOffset * 86400000 + i * 60000),
    outcome: 'win',
    timeMs,
    bv3: 160,
    boardChangingClicks: 200,
    noOpClicks: noops,
    flagsPlaced: 80,
    flagChordGapMs: 250,
    moveGapMedianMs: 900,
    movesLeftHardWork: leftHard,
    ...(stateSample ? { stateSample } : {}),
  });
  const stdLoss = (i, dayOffset, fatal) => ({
    endedAt: day0 + dayOffset * 86400000 + i * 60000 + 30000,
    utcOffsetMin: offsetAt(day0 + dayOffset * 86400000 + i * 60000 + 30000),
    outcome: 'loss',
    timeMs: 30000,
    bv3: 160,
    boardChangingClicks: 70,
    noOpClicks: 5,
    _fatal: fatal,
  });

  const preStd = [];
  for (let i = 0; i < 12; i++) preStd.push(stdWin(i, 0, 95000, 35, 1.0, { sampledAt: day0, focus: 3, pace: 'calm' }));
  preStd.push(stdLoss(20, 0, 'guess-safe'));
  preStd.push(stdLoss(21, 0, 'guess-min'));

  const noCoach = Coach.summarizeTransfer(preStd, [], deps);
  check('no coach games yields no-practice and recommends No-waste',
    noCoach.status === 'no-practice' && noCoach.recommendation.mode === 'coach-no-waste');

  const coachGames = [];
  for (let i = 0; i < 6; i++) {
    const c = Coach.emptyCounters('coach-no-waste', { flagBudget: 35 });
    c.noOpCues = i < 3 ? 12 : 4;
    c.lowValueFlagCues = i < 3 ? 8 : 2;
    c.flagChordPairs = 10;
    c.flagChord15Clicks = i < 3 ? 2 : 7;
    c.slowPatterns['1-2-interior'] = 2;
    coachGames.push({
      endedAt: day0 + 2 * 86400000 + i * 120000,
      utcOffsetMin: offsetAt(day0 + 2 * 86400000 + i * 120000),
      outcome: 'win',
      timeMs: 85000,
      bv3: 160,
      boardChangingClicks: 185,
      noOpClicks: i < 3 ? 12 : 4,
      playMode: 'coach-no-waste',
      coach: c,
    });
  }
  const postStd = [];
  for (let i = 0; i < 10; i++) {
    postStd.push(stdWin(i, i < 5 ? 2 : 3, 82000, 12, 2.5, { sampledAt: day0 + 2 * 86400000, focus: 5, pace: 'flowing' }));
  }

  const practice = Coach.summarizePractice(coachGames);
  check('practice aggregates by mode and splits earlier/latest halves',
    practice.totalGames === 6 && practice.byMode.length === 1
    && practice.byMode[0].earlier.noopsPerGame === 12
    && practice.byMode[0].latest.noopsPerGame === 4
    && Math.abs(practice.byMode[0].latest.click15Share - 0.7) < 1e-12);
  check('practice aggregates slowPatterns',
    practice.slowPatternTotal === 12 && practice.slowPatterns[0].family === '1-2-interior');

  const transfer = Coach.summarizeTransfer([...preStd, ...postStd], coachGames, deps);
  check('transfer compares baseline vs post once >= 10 post wins exist',
    transfer.status === 'compared'
    && transfer.baseline.wins === 12 && transfer.post.wins === 10
    && transfer.baseline.medianNoopsPerWin === 35 && transfer.post.medianNoopsPerWin === 12
    && transfer.post.median3bvPerS > transfer.baseline.median3bvPerS
    && transfer.coachDays.wins === 5 && transfer.nonCoachDays.wins === 17);

  const states = Coach.summarizeStateSamples([...preStd, ...postStd], deps);
  check('state samples split by focus and pace',
    states.totalSampledGames === 22
    && states.byFocus.length === 2 && states.byFocus[0].value === 3 && states.byFocus[1].value === 5
    && states.byPace.length === 2);
}

{
  // Endgame pointless flag & readyHighNumbers detection
  const { view, flagged } = buildBoard(
    ['*..', '...', '...'],
    ['Foo', 'ooo', 'oo.'],
  );
  const res = Coach.evaluateFlagPlacement(view, flagged, 0);
  check('endgame pointless flag detected when <= 5 safe squares remain',
    res.endgamePointless === true && res.remSafe === 1);
}

{
  // A Standard game at 20:00 UTC on 1 January and a Coach game at 02:00 UTC
  // on 2 January, both played in Los Angeles (UTC-8): the same local day,
  // whichever zone the records are read in.
  const standard = { endedAt: Date.UTC(2027, 0, 1, 20), utcOffsetMin: -480, outcome: 'win', timeMs: 90000,
    bv3: 160, boardChangingClicks: 200, noOpClicks: 10 };
  const coachGame = { endedAt: Date.UTC(2027, 0, 2, 2), utcOffsetMin: -480, outcome: 'win', timeMs: 90000,
    bv3: 160, boardChangingClicks: 200, noOpClicks: 10, playMode: 'coach-no-waste',
    coach: Coach.emptyCounters('coach-no-waste', { flagBudget: null }) };
  // Before 2026-09-26 a game recorded no offset: no known day, on neither side.
  const unplaced = { ...standard, endedAt: Date.UTC(2027, 0, 1, 21) };
  delete unplaced.utcOffsetMin;
  const deps = { bvPerSecond: (r) => r.bv3 / (r.timeMs / 1000),
    ioeOf: (r) => r.bv3 / (r.boardChangingClicks + r.noOpClicks), fatalKindOf: () => null };
  const readerZone = process.env.TZ;
  for (const zone of ['UTC', 'America/Los_Angeles', 'Asia/Tokyo']) {
    process.env.TZ = zone;
    const transfer = Coach.summarizeTransfer([standard, unplaced], [coachGame], deps);
    check('a game\'s Coach day is the day it was played on, read in ' + zone,
      transfer.coachDays.games === 1 && transfer.nonCoachDays.games === 0);
  }
  if (readerZone === undefined) delete process.env.TZ;
  else process.env.TZ = readerZone;
}

{
  // Strict hybrid pure visible-geometry flag blocking (never leaks hidden mines/proof)
  // 1) Dead mine (0 openable cells) -> blocked with 'no-chord-target'
  const dead = buildBoard(['*..', '...', '...'], ['.oo', 'ooo', 'ooo']);
  const deadRes = Coach.checkStrictFlagPlacement(dead.view, dead.flagged, 0);
  check('strict hybrid blocks dead flag (0 chord targets)',
    deadRes.block === true && deadRes.reason === 'no-chord-target' && deadRes.maxChordOpens === 0);

  // 2) 1-for-1 flag (1 openable cell): both the actual mine (0,0) and the actual safe cell (1,0)
  //    must receive the IDENTICAL block decision (zero solver/mine leak!).
  const oneCell = buildBoard(['*..', '...', '...'], ['..o', 'ooo', 'ooo']);
  const oneMine = Coach.checkStrictFlagPlacement(oneCell.view, oneCell.flagged, 0);
  const oneSafe = Coach.checkStrictFlagPlacement(oneCell.view, oneCell.flagged, 1);
  check('strict hybrid blocks 1-for-1 flag identically on mine and safe square (zero leak)',
    oneMine.block === true && oneMine.reason === 'single-cell-chord'
    && oneSafe.block === true && oneSafe.reason === 'single-cell-chord');

  // 3) Useful 2+-cell chord flag -> allowed!
  const useful = buildBoard(['*..', '...', '...'], ['...', 'ooo', 'ooo']);
  const usefulRes = Coach.checkStrictFlagPlacement(useful.view, useful.flagged, 0);
  check('strict hybrid allows flag that enables a 2+-cell chord',
    usefulRes.block === false && usefulRes.maxChordOpens === 2);

  // 4) Overflagging an already-flagged number stays unblocked so a wrong flag can be swapped
  const over = buildBoard(['*..', '...', '...'], ['.Fo', 'ooo', 'ooo']);
  const overRes = Coach.checkStrictFlagPlacement(over.view, over.flagged, 0);
  check('strict hybrid does not block swapping an overflagged number', overRes.block === false);

  // 5) Opening trap: move 2 adjacent to a single revealed number is blocked; far corner allowed.
  const trapBoard = buildBoard(
    ['.*....', '......', '......', '......'],
    ['o.....', '......', '......', '......'],
  );
  const adjBlock = Coach.checkOpeningTrap(trapBoard.view, 1, trapBoard.flagged);
  const diagBlock = Coach.checkOpeningTrap(trapBoard.view, 7, trapBoard.flagged);
  const cornerOk = Coach.checkOpeningTrap(trapBoard.view, 5, trapBoard.flagged);
  check('opening trap blocks move-2 orthogonal and diagonal clicks beside numbered start',
    adjBlock.block === true && adjBlock.firstIndex === 0 && adjBlock.suggestedCorners.includes(5)
    && diagBlock.block === true && cornerOk.block === false);

  // 6) Opening trap never deadlocks a tiny 2x2 board where every covered square is adjacent.
  const tiny = buildBoard(['.*', '..'], ['o.', '..']);
  check('opening trap allows adjacent move when no non-adjacent covered square exists',
    Coach.checkOpeningTrap(tiny.view, 1, tiny.flagged).block === false);

  // 7) Exhaustive 4/5/6/7 skip detection (playable board with remaining safe squares,
  //    exact 4..7 range excluding 8, simultaneous skips, endgame precedence, and flag prohibition).
  // 8x3 board with mines at 0,1,2,8 (4 mines around cell 9='4') and safe cells at 7, 15, 23 still covered.
  const fourBoard = buildBoard(
    ['***.....', '*.......', '........'],
    ['...oooo.', '.oooooo.', 'ooooooo.'],
  );
  // 3 safe squares remain (7, 15, 23) — WAIT: add more covered safe squares so remSafe > 5 first!
  const midGameFour = buildBoard(
    ['***.......', '*.........', '..........'],
    ['...ooo....', '.ooooo....', 'oooooo....'],
  );
  // Cell 11 = (1,1) has adjacent === 4 and 4 covered mines (0,1,2,10); remSafe = 12 (> 5).
  const state4 = Coach.analyzeBoardState(midGameFour.view, midGameFour.flagged, [11]);
  check('analyzeBoardState detects ready exhaustive 4', state4.readyHighNumbers.includes(11));
  const stayLocal = Coach.findSkippedHighNumbers(midGameFour.view, midGameFour.flagged,
    [11], 0, [], new Set());
  check('flagging a neighbor of ready 4 is not a skip', stayLocal.length === 0);
  const jumpAway = Coach.findSkippedHighNumbers(midGameFour.view, midGameFour.flagged,
    [11], 9, [], new Set());
  check('jumping >2 cells away from locally ready 4 is detected synchronously',
    jumpAway.length === 1 && jumpAway[0].highNumber === 11 && jumpAway[0].adjacent === 4);
  const alreadyPenalized = Coach.findSkippedHighNumbers(midGameFour.view, midGameFour.flagged,
    [11], 9, [], new Set([11]));
  check('already-penalized high number is not penalized a second time', alreadyPenalized.length === 0);
  const flagsOff = Coach.findSkippedHighNumbers(midGameFour.view, midGameFour.flagged,
    [11], 9, [], new Set(), { flagsProhibited: true });
  check('flag prohibition suppresses skipped-high-number penalty', flagsOff.length === 0);

  // Endgame precedence (Astra #3): 8x3 board with mines at 0,1,2,8,15; reveal 16 and 12 (2 safe left: 7, 14? Wait: make <=5 safe left)
  const endgameFour = buildBoard(
    ['***.....', '*......*', '........'],
    ['...oooo.', '.ooooo..', 'oooooooo'],
  );
  // Cell 9=(1,1) is exhaustive 4; mines at 0,1,2,8,15; covered cells = 0,1,2,7,8,14,15 (2 safe left: 7,14 <= 5).
  // Every unflagged mine around 9 (0,1,2,8) has maxChordOpens <= 1 (dead flag in endgame).
  const egSkip = Coach.findSkippedHighNumbers(endgameFour.view, endgameFour.flagged,
    [9], 7, [], new Set());
  check('endgame precedence exempts exhaustive 4 whose remaining flags are all low-value',
    egSkip.length === 0);

  // Range 4..7 excludes 8 (Astra #7): 5x3 with 8 mines around (1,1)=index 6 and >5 safe left.
  const eightBoard = buildBoard(
    ['***.....', '*.*.....', '***.....'],
    ['........', '.o......', '........'],
  );
  const state8 = Coach.analyzeBoardState(eightBoard.view, eightBoard.flagged, [6]);
  check('exhaustive 8 is excluded from 4..7 high-number rule',
    !state8.readyHighNumbers.includes(6)
    && Coach.findSkippedHighNumbers(eightBoard.view, eightBoard.flagged, [6], 7, [], new Set()).length === 0);

  // Simultaneous skips (Astra #7): two ready 4s at (1,1)=11 and (2,1)=12 on 10x3 board.
  const twoFours = buildBoard(
    ['****......', '*..*......', '..........'],
    ['....oo....', '.oo.oo....', 'oooooo....'],
  );
  // Wait: check exact adjacents: (1,1)=11 touches (0,0)*,(1,0)*,(2,0)*,(0,1)* -> 4 mines, 4 covered!
  // (2,1)=12 touches (1,0)*,(2,0)*,(3,0)*,(3,1)* -> 4 mines, 4 covered!
  const bothSkipped = Coach.findSkippedHighNumbers(twoFours.view, twoFours.flagged,
    [11, 12], 9, [], new Set());
  check('simultaneous skip of two locally ready 4s returns both numbers',
    bothSkipped.length === 2 && bothSkipped[0].highNumber === 11 && bothSkipped[1].highNumber === 12);

  // Contradictory penalty records rejected (Astra #10)
  const badZeroRate = { ...Coach.emptyCounters('coach-scan-shield', { shieldPenaltyS: 0 }), shieldSaves: 1, disciplinePenaltyMs: 1 };
  const badMismatch = { ...Coach.emptyCounters('coach-scan-shield', { shieldPenaltyS: 20 }), shieldSaves: 1, disciplinePenaltyMs: 40000 };
  const goodPenalty = { ...Coach.emptyCounters('coach-scan-shield', { shieldPenaltyS: 20 }), shieldSaves: 1, wrongFlagWarnings: 1, disciplinePenaltyMs: 40000 };
  check('validCoachRecord rejects nonzero penalty when shieldPenaltyS is 0', !Coach.validCoachRecord(badZeroRate));
  check('validCoachRecord rejects penalty total mismatching charged counters', !Coach.validCoachRecord(badMismatch));
  check('validCoachRecord accepts exact penalty total matching charged counters', Coach.validCoachRecord(goodPenalty));

  // Legacy records never dilute new optional counters (Astra #6)
  const legacyShield = { ...Coach.emptyCounters('coach-scan-shield', { shieldPenaltyS: 20 }), shieldSaves: 1 };
  delete legacyShield.disciplinePenaltyMs;
  delete legacyShield.shieldPenaltyS;
  delete legacyShield.openingTrapBlocks;
  delete legacyShield.skippedHighNumbers;
  delete legacyShield.endgamePointlessFlags;
  delete legacyShield.blockedLowValueFlags;
  const newShield = { ...Coach.emptyCounters('coach-scan-shield', { shieldPenaltyS: 20 }), shieldSaves: 1, disciplinePenaltyMs: 20000 };
  const offShield = { ...Coach.emptyCounters('coach-scan-shield', { shieldPenaltyS: 0 }), shieldSaves: 1, disciplinePenaltyMs: 0 };
  const prac = Coach.summarizePractice([
    { endedAt: 1000, outcome: 'win', timeMs: 50000, playMode: 'coach-scan-shield', coach: legacyShield },
    { endedAt: 2000, outcome: 'win', timeMs: 50000, playMode: 'coach-scan-shield', coach: offShield },
    { endedAt: 3000, outcome: 'win', timeMs: 50000, playMode: 'coach-scan-shield', coach: newShield },
  ]);
  const shieldRow = prac.byMode.find((m) => m.mode === 'coach-scan-shield');
  check('disciplinePenaltySPerGame averages only penalty-enabled measured games (no legacy or penalty-off dilution)',
    shieldRow.overall.disciplinePenaltyGames === 1 && shieldRow.overall.disciplinePenaltySPerGame === 20);

  // Settings-core preference choices stay synced with Coach constants
  const fs = require('node:fs');
  const vm = require('node:vm');
  const path = require('node:path');
  const sCtx = vm.createContext({ BoardGenerators: require('../generators.js') });
  for (const f of ['game-data.js', 'during-game.js', 'board-icons.js', 'board-settings.js', 'settings-core.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), sCtx);
  }
  const penaltySchema = vm.runInContext('SETTINGS_SCHEMA', sCtx).find((s) => s.field === 'coachShieldPenaltyS');
  check('settings-core coach choices and defaults match coach.js',
    JSON.stringify(vm.runInContext('COACH_FLAG_BUDGET_PREFS', sCtx)) === JSON.stringify(Coach.FLAG_BUDGET_CHOICES)
    && JSON.stringify(vm.runInContext('COACH_BAIL_DELAY_PREFS', sCtx)) === JSON.stringify(Coach.BAIL_DELAY_CHOICES)
    && JSON.stringify(vm.runInContext('COACH_SHIELD_PENALTY_PREFS', sCtx)) === JSON.stringify(Coach.SHIELD_PENALTY_CHOICES)
    && penaltySchema.default === Coach.DEFAULT_SHIELD_PENALTY_S);
}

console.log(`coach: all ${checks} checks passed`);
