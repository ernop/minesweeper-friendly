'use strict';

// Unit tests for the personal input settings (`leftClickFlags`, `actOnPress`,
// `ctrlChord`, `recoverEarlyMineMarkings`, `recoverEarlyChords`, `hoverStyle`)
// across settings-core, board-ui, during-game, trace-metrics, replay-model,
// training-core, and trial replay.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const repo = path.join(__dirname, '..');
const source = require('./game-source.js').source;

// 1. Settings schema, input group, validation, and preference transfer
{
  const ctx = vm.createContext({ structuredClone });
  for (const file of ['generators.js', 'game-data.js', 'during-game.js', 'board-icons.js', 'board-settings.js', 'settings-core.js']) {
    vm.runInContext(fs.readFileSync(path.join(repo, file), 'utf8'), ctx);
  }
  const groupIds = vm.runInContext('SETTINGS_GROUPS.map(([id]) => id)', ctx);
  assert.equal(groupIds[0], 'input', 'input group appears first in SETTINGS_GROUPS');

  const inputFields = JSON.parse(JSON.stringify(vm.runInContext(
    "SETTINGS_SCHEMA.filter((s) => s.group === 'input' && s.control !== 'none').map((s) => s.field)",
    ctx,
  )));
  assert.deepEqual(inputFields, [
    'leftClickFlags', 'actOnPress', 'ctrlChord',
    'recoverEarlyMineMarkings', 'recoverEarlyChords', 'hoverStyle',
  ]);

  const defaults = JSON.parse(JSON.stringify(vm.runInContext('settingsFrom({})', ctx)));
  assert.equal(defaults.leftClickFlags, false);
  assert.equal(defaults.actOnPress, false);
  assert.equal(defaults.ctrlChord, false);
  assert.equal(defaults.recoverEarlyMineMarkings, true);
  assert.equal(defaults.recoverEarlyChords, true);
  assert.equal(defaults.hoverStyle, 'off');

  const valid = JSON.parse(JSON.stringify(vm.runInContext(
    'settingsFrom({ leftClickFlags: true, actOnPress: true, ctrlChord: true, recoverEarlyMineMarkings: false, recoverEarlyChords: false, hoverStyle: "corner-brackets" })', ctx,
  )));
  assert.equal(valid.leftClickFlags, true);
  assert.equal(valid.actOnPress, true);
  assert.equal(valid.ctrlChord, true);
  assert.equal(valid.recoverEarlyMineMarkings, false);
  assert.equal(valid.recoverEarlyChords, false);
  assert.equal(valid.hoverStyle, 'corner-brackets');

  const allHoverIds = JSON.parse(JSON.stringify(vm.runInContext(
    'HOVER_STYLE_CHOICES.map(([id]) => id)', ctx,
  )));
  assert.equal(allHoverIds[0], 'off', 'off is the first hoverStyle choice');
  assert.ok(allHoverIds.length >= 8, 'multiple hoverStyle options are offered');
  for (const id of allHoverIds) {
    assert.equal(vm.runInContext(`settingsFrom({ hoverStyle: ${JSON.stringify(id)} }).hoverStyle`, ctx), id);
  }

  const rejected = JSON.parse(JSON.stringify(vm.runInContext(
    'settingsFrom({ leftClickFlags: "yes", actOnPress: 1, ctrlChord: null, recoverEarlyMineMarkings: "no", recoverEarlyChords: 0, hoverStyle: "neon-strobe" })', ctx,
  )));
  assert.equal(rejected.leftClickFlags, false);
  assert.equal(rejected.actOnPress, false);
  assert.equal(rejected.ctrlChord, false);
  assert.equal(rejected.recoverEarlyMineMarkings, true);
  assert.equal(rejected.recoverEarlyChords, true);
  assert.equal(rejected.hoverStyle, 'off');

  const exported = JSON.parse(JSON.stringify(vm.runInContext(
    'cleanTransferredSettings(settingsFrom({ leftClickFlags: true, actOnPress: false, ctrlChord: true, recoverEarlyMineMarkings: false, recoverEarlyChords: false, hoverStyle: "crosshair" }), false).settings',
    ctx,
  )));
  assert.equal(exported.leftClickFlags, true);
  assert.equal(exported.actOnPress, false);
  assert.equal(exported.ctrlChord, true);
  assert.equal(exported.recoverEarlyMineMarkings, false);
  assert.equal(exported.recoverEarlyChords, false);
  assert.equal(exported.hoverStyle, 'crosshair');
}

// 2. Trace metrics, Hevelius, cadence, waste, recovery on swapped + act-on-press + Ctrl-chord events
{
  const ctx = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(repo, 'trend-fit.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(path.join(repo, 'board-grid.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(path.join(repo, 'game/trace-metrics.js'), 'utf8'), ctx);

  const sampleT = Array.from({ length: 36 }, (_, i) => i * 20);
  const sampleX = sampleT.map((t) => 10 + t * 0.2);
  const sampleY = sampleT.map(() => 15);
  const merged = { sample: [], x: [], y: [] };
  const travel = ctx.sampleTravelPx(sampleX, sampleY, merged);
  const layout = { t: 0, kind: 'layout', left: 0, top: 0, width: 206, height: 106, boardWidth: 10, boardHeight: 5, cellSize: 20, cursorObservationsBefore: 0 };
  const events = [
    layout,
    // Swapped right-press -> right-release reveal on cell 0 (hold 40ms, slip 2px)
    { t: 60, kind: 'rdown', actsOnRelease: true, x: 10, y: 15, index: 0, cursorObservationsBefore: 4 },
    { t: 100, kind: 'rup', openGesture: true, x: 12, y: 15, index: 0, cursorObservationsBefore: 6 },
    // Swapped instant right-open on cell 5 (actOnPress = true, no hold)
    { t: 180, kind: 'rdown', actedOnDown: true, openGesture: true, x: 30, y: 15, index: 5, cursorObservationsBefore: 10 },
    // Swapped left-press flag on cell 1 (instant on down)
    { t: 260, kind: 'ldown', actedOnDown: true, flagGesture: true, x: 50, y: 15, index: 1, cursorObservationsBefore: 14 },
    // Act-on-press left-press open/chord on cell 2 (instant on down)
    { t: 340, kind: 'ldown', actedOnDown: true, x: 70, y: 15, index: 2, cursorObservationsBefore: 18 },
    // Ctrl-chord on cell 3
    { t: 440, kind: 'kdown', key: 'Control', actedOnDown: true, chordGesture: true, x: 90, y: 15, index: 3, cursorObservationsBefore: 23 },
    // Unseen right release ends an abandoned right press cleanly
    { t: 460, kind: 'rdown', actsOnRelease: true, x: 95, y: 15, index: 4, cursorObservationsBefore: 24 },
    { t: 470, kind: 'right-release-unseen', buttons: 0, cursorObservationsBefore: 24 },
    // Classic flag-on-release: right press landed on revealed cell 3, released on covered cell 2 (hold 30ms, slip 20px)
    { t: 480, kind: 'rdown', flagOnRelease: true, x: 70, y: 15, index: 3, cursorObservationsBefore: 25 },
    { t: 510, kind: 'rup', flagGesture: true, x: 50, y: 15, index: 2, cursorObservationsBefore: 26 },
    // Cell-started recovered early chord: left press landed on non-chording cell 1, released on ready cell 2 (hold 20ms, slip 20px)
    { t: 570, kind: 'ldown', chordOnRelease: true, x: 50, y: 15, index: 1, cursorObservationsBefore: 29 },
    { t: 590, kind: 'lup', chordGesture: true, chordOnRelease: true, x: 70, y: 15, index: 2, cursorObservationsBefore: 30 },
    // Border-started recovered early chord: no cell ldown, released on ready cell 3
    { t: 670, kind: 'lup', chordGesture: true, chordOnRelease: true, x: 90, y: 15, index: 3, cursorObservationsBefore: 34 },
  ];

  const all = ctx.computeAllTraceMetrics(sampleT, sampleX, sampleY, travel, merged, events, 700);
  assert.equal(all.bio.rightClickCount, 3, 'completed swapped release right-open + instant right-open + release-flag count once each; abandoned right press does not');
  assert.equal(all.bio.leftClickCount, 4, 'instant left flag + act-on-press left click + cell-started and border-started recovered chords count as four left clicks');
  assert.equal(all.bio.clickDurationMeanMs, 30, 'release-acting right-open (40ms), release-flag (30ms), and recovered early chord (20ms) contribute to click duration');
  assert.equal(all.hev.clickSlipPx, 14, 'swapped right-open (2px), release-flag (20px), and recovered early chord (20px) click slips are measured');
  assert.equal(all.hev.movementCount, 8, 'all eight acting events (including cell-started and border-started recovered chords) form movements');
  assert.equal(all.cad.fastestGapMs, 20, 'press cadence sees rdown, ldown, and kdown');
}

// 3. DuringGame plannedPairs and flagChordPairs (inside analysis-worker.js) with swapped mode, act-on-press, and Ctrl-chord
{
  const workerUrl = new URL(
    /'(analysis-worker\.js\?v=[^']+)'/.exec(fs.readFileSync(path.join(repo, 'analysis-client.js'), 'utf8'))[1],
    'http://127.0.0.1:8099/',
  );
  const wCtx = vm.createContext({
    self: { location: workerUrl, postMessage: () => {} },
    URLSearchParams,
    setTimeout: () => {},
  });
  wCtx.importScripts = (...files) => {
    for (const file of files) vm.runInContext(fs.readFileSync(path.join(repo, file.split('?')[0]), 'utf8'), wCtx, { filename: file });
  };
  vm.runInContext(fs.readFileSync(path.join(repo, 'analysis-worker.js'), 'utf8'), wCtx);
  const DuringGame = vm.runInContext('DuringGame', wCtx);
  const pathDecisionEvents = vm.runInContext('pathDecisionEvents', wCtx);
  const proved = (game) => DuringGame.model({ ...game, proofs: DuringGame.positionProofs() });

  // 2x4 board (w=2, h=4), mines at cell 0 (0,0) and cell 7 (1,3):
  //   0(M,.)  1(1)
  //   2(1)    3(1)
  //   4(1,.)  5(1)
  //   6(1,.)  7(M,.)
  // In posAfterOpen ('.111.1..'): cell 1 has only covered neighbor 0 -> proves 0=MINE;
  // cell 2 (value 1) touches covered 0 and 4 -> proves 4=SAFE.
  // Flagging cell 0 then chording cell 2 (distance 1) opens cell 4.
  const w = 2, h = 4;
  const mines = [true, false, false, false, false, false, false, true];
  const posAfterOpen = { width: w, height: h, mines: 2, cells: '.111.1..' };
  const posAfterFlag = { width: w, height: h, mines: 2, cells: 'F111.1..' };
  const mkEval = (action, selected, position, extra = {}) => ({
    action, selected, position, result: 'continued', mistakes: [], evidence: {}, atMs: extra.atMs || 0, ...extra,
  });
  const emptyMerged = { sample: [], x: [], y: [] };

  // 3a. Swapped mode + actOnPress: instant rdown(openGesture) open -> ldown(flagGesture) flag -> ldown(chordGesture) chord
  const eventsSwappedFast = [
    { t: 1000, kind: 'rdown', actedOnDown: true, openGesture: true, x: 25, y: 25, index: 3 },
    { t: 1000, kind: 'decision', x: 25, y: 25, evaluation: mkEval('reveal', [3], { width: w, height: h, mines: 2, cells: '........' }, { atMs: 0 }) },
    { t: 1200, kind: 'ldown', actedOnDown: true, flagGesture: true, x: 5, y: 5, index: 0 },
    { t: 1200, kind: 'decision', x: 5, y: 5, evaluation: mkEval('flag-place', [0], posAfterOpen, { atMs: 200 }) },
    { t: 1330, kind: 'ldown', actedOnDown: true, chordGesture: true, x: 5, y: 25, index: 2 },
    { t: 1330, kind: 'decision', x: 5, y: 25, evaluation: mkEval('chord', [4], posAfterFlag, { triggerCell: 2, atMs: 330 }) },
  ];
  const swappedModel = proved({
    width: w, height: h, mines, revealedAtEnd: mines.map((m) => !m), events: eventsSwappedFast,
    t: [1000, 1080, 1140, 1200, 1260, 1330],
    x: [25, 20, 12, 5, 5, 5],
    y: [25, 20, 12, 5, 15, 25],
    merged: emptyMerged,
    timeMs: 330, outcome: 'win',
  });
  assert.equal(DuringGame.flagChordGap(swappedModel).flagChordGapMs, 130, 'swapped actOnPress flag-to-chord gap measures ldown-to-ldown cleanly');

  // 3b. Classic mode + actOnPress: instant ldown open -> rdown flag -> instant ldown chord
  const eventsClassicFast = [
    { t: 1000, kind: 'ldown', actedOnDown: true, x: 25, y: 25, index: 3 },
    { t: 1000, kind: 'decision', x: 25, y: 25, evaluation: mkEval('reveal', [3], { width: w, height: h, mines: 2, cells: '........' }, { atMs: 0 }) },
    { t: 1200, kind: 'rdown', x: 5, y: 5, index: 0 },
    { t: 1200, kind: 'decision', x: 5, y: 5, evaluation: mkEval('flag-place', [0], posAfterOpen, { atMs: 200 }) },
    { t: 1320, kind: 'ldown', actedOnDown: true, x: 5, y: 25, index: 2 },
    { t: 1320, kind: 'decision', x: 5, y: 25, evaluation: mkEval('chord', [4], posAfterFlag, { triggerCell: 2, atMs: 320 }) },
  ];
  const classicFastModel = proved({
    width: w, height: h, mines, revealedAtEnd: mines.map((m) => !m), events: eventsClassicFast,
    t: [1000, 1080, 1140, 1200, 1260, 1320],
    x: [25, 20, 12, 5, 5, 5],
    y: [25, 20, 12, 5, 15, 25],
    merged: emptyMerged,
    timeMs: 320, outcome: 'win',
  });
  assert.equal(DuringGame.flagChordGap(classicFastModel).flagChordGapMs, 120, 'classic actOnPress flag-to-chord gap measures rdown-to-ldown cleanly');

  // 3c. Ctrl-chord: rdown flag -> kdown chord
  const eventsCtrl = [
    { t: 1000, kind: 'ldown', x: 25, y: 25, index: 3 },
    { t: 1040, kind: 'lup', x: 25, y: 25, index: 3 },
    { t: 1040, kind: 'decision', x: 25, y: 25, evaluation: mkEval('reveal', [3], { width: w, height: h, mines: 2, cells: '........' }, { atMs: 0 }) },
    { t: 1200, kind: 'rdown', x: 5, y: 5, index: 0 },
    { t: 1200, kind: 'decision', x: 5, y: 5, evaluation: mkEval('flag-place', [0], posAfterOpen, { atMs: 160 }) },
    { t: 1315, kind: 'kdown', key: 'Control', actedOnDown: true, chordGesture: true, x: 5, y: 25, index: 2 },
    { t: 1315, kind: 'decision', x: 5, y: 25, evaluation: mkEval('chord', [4], posAfterFlag, { triggerCell: 2, atMs: 275 }) },
  ];
  const ctrlModel = proved({
    width: w, height: h, mines, revealedAtEnd: mines.map((m) => !m), events: eventsCtrl,
    t: [1000, 1040, 1120, 1200, 1260, 1315],
    x: [25, 25, 15, 5, 5, 5],
    y: [25, 25, 15, 5, 15, 25],
    merged: emptyMerged,
    timeMs: 275, outcome: 'win',
  });
  assert.equal(DuringGame.flagChordGap(ctrlModel).flagChordGapMs, 115, 'Ctrl-chord flag-to-chord gap measures rdown-to-kdown cleanly');
  const ctrlDecisions = pathDecisionEvents(eventsCtrl);
  const ctrlPairs = structuredClone(DuringGame.flagChordPairsOf(
    eventsCtrl, ctrlDecisions, ctrlDecisions.map(() => new Map([[0, 1], [4, 2]])), w,
  ));
  assert.deepEqual(ctrlPairs, [{ atMs: 275, gapMs: 115 }]);

  // 3d. Recovered early chord (cell-started and border-started): rdown flag -> early chord
  const eventsRecoveredCell = [
    { t: 1000, kind: 'ldown', actedOnDown: true, x: 25, y: 25, index: 3 },
    { t: 1000, kind: 'decision', x: 25, y: 25, evaluation: mkEval('reveal', [3], { width: w, height: h, mines: 2, cells: '........' }, { atMs: 0 }) },
    { t: 1200, kind: 'rdown', x: 5, y: 5, index: 0 },
    { t: 1200, kind: 'decision', x: 5, y: 5, evaluation: mkEval('flag-place', [0], posAfterOpen, { atMs: 200 }) },
    { t: 1290, kind: 'ldown', chordOnRelease: true, x: 5, y: 5, index: 0 },
    { t: 1330, kind: 'lup', chordGesture: true, chordOnRelease: true, x: 5, y: 25, index: 2 },
    { t: 1330, kind: 'decision', x: 5, y: 25, evaluation: mkEval('chord', [4], posAfterFlag, { triggerCell: 2, atMs: 330 }) },
  ];
  const recoveredCellModel = proved({
    width: w, height: h, mines, revealedAtEnd: mines.map((m) => !m), events: eventsRecoveredCell,
    t: [1000, 1080, 1140, 1200, 1290, 1330],
    x: [25, 20, 12, 5, 5, 5],
    y: [25, 20, 12, 5, 5, 25],
    merged: emptyMerged,
    timeMs: 330, outcome: 'win',
  });
  assert.equal(DuringGame.flagChordGap(recoveredCellModel).flagChordGapMs, 90,
    'cell-started recovered early chord measures rdown-to-ldown press gap cleanly');

  const eventsRecoveredBorder = [
    { t: 1000, kind: 'ldown', actedOnDown: true, x: 25, y: 25, index: 3 },
    { t: 1000, kind: 'decision', x: 25, y: 25, evaluation: mkEval('reveal', [3], { width: w, height: h, mines: 2, cells: '........' }, { atMs: 0 }) },
    { t: 1200, kind: 'rdown', x: 5, y: 5, index: 0 },
    { t: 1200, kind: 'decision', x: 5, y: 5, evaluation: mkEval('flag-place', [0], posAfterOpen, { atMs: 200 }) },
    { t: 1310, kind: 'lup', chordGesture: true, chordOnRelease: true, x: 5, y: 25, index: 2 },
    { t: 1310, kind: 'decision', x: 5, y: 25, evaluation: mkEval('chord', [4], posAfterFlag, { triggerCell: 2, atMs: 310 }) },
  ];
  const recoveredBorderModel = proved({
    width: w, height: h, mines, revealedAtEnd: mines.map((m) => !m), events: eventsRecoveredBorder,
    t: [1000, 1080, 1140, 1200, 1260, 1310],
    x: [25, 20, 12, 5, 1, 5],
    y: [25, 20, 12, 5, 25, 25],
    merged: emptyMerged,
    timeMs: 310, outcome: 'win',
  });
  assert.equal(DuringGame.flagChordGap(recoveredBorderModel).flagChordGapMs, 110,
    'border-started recovered early chord measures rdown-to-lup cleanly');
}

// 4. Replay model: press previews for swapped right-open, swapped left-chord, instant down actions
{
  const ctx = vm.createContext({ GuardianAngel: require(path.join(repo, 'guardian-angel.js')) });
  vm.runInContext(fs.readFileSync(path.join(repo, 'board-icons.js'), 'utf8'), ctx);
  vm.runInContext(source.slice(source.indexOf('//-------GAME-END EVALUATION: VERDICT'),
    source.indexOf('//-------GAME-END EVALUATION: CAPTURE')), ctx);
  vm.runInContext(source.slice(source.indexOf('//-------PATH REPLAY: COMPUTATION'),
    source.indexOf('//-------PATH REPLAY: DISPLAY')), ctx);
  vm.runInContext(fs.readFileSync(path.join(repo, 'board-grid.js'), 'utf8'), ctx);
  vm.runInContext(source.slice(source.indexOf('// The cell under a viewport point'),
    source.indexOf('// The board cell rect for a click')), ctx);

  const layout = { t: 0, kind: 'layout', left: 0, top: 0, width: 66, height: 46, boardWidth: 3, boardHeight: 2, cellSize: 20 };
  const cells = [
    { revealed: true, flagged: false, adjacent: 0 },
    { revealed: true, flagged: false, adjacent: 1 },
    { revealed: false, flagged: false, adjacent: 0 },
    { revealed: true, flagged: false, adjacent: 0 },
    { revealed: true, flagged: false, adjacent: 1 },
    { revealed: false, flagged: false, adjacent: 1 },
  ];
  const decision = (t) => ({ t, kind: 'decision', evaluation: { atMs: t, position: { width: 3, height: 2, mines: 1, cells: '01.01.' } } });
  const events = [
    layout,
    { t: 100, kind: 'rdown', actsOnRelease: true, x: 50, y: 30, index: 5, buttons: 2 },
    { t: 150, kind: 'rup', openGesture: true, x: 50, y: 30, index: 5, buttons: 0 },
    decision(150),
    { t: 200, kind: 'ldown', actedOnDown: true, flagGesture: true, x: 50, y: 10, index: 2, buttons: 1 },
    decision(200),
    { t: 250, kind: 'rdown', actedOnDown: true, openGesture: true, x: 50, y: 30, index: 5, buttons: 2 },
    decision(250),
    { t: 300, kind: 'ldown', chordGesture: true, x: 30, y: 30, index: 4, buttons: 1 },
    { t: 350, kind: 'lup', chordGesture: true, x: 30, y: 30, index: 4, buttons: 0 },
    decision(350),
    { t: 400, kind: 'kdown', key: 'Control', actedOnDown: true, chordGesture: true, x: 30, y: 30, index: 4 },
    decision(400),
    { t: 420, kind: 'ldown', chordOnRelease: true, x: 10, y: 10, index: 0, buttons: 1 },
    { t: 450, kind: 'lup', chordGesture: true, chordOnRelease: true, x: 30, y: 30, index: 4, buttons: 0 },
    decision(450),
  ];
  const tl = ctx.replayTimeline(events);
  assert.deepEqual(Array.from(ctx.replayPressedAt(tl, [0], [0], [0], 125, cells, 3, 2)), [5], 'swapped right-open depresses covered cell while held');
  assert.deepEqual(Array.from(ctx.replayPressedAt(tl, [0], [0], [0], 160, cells, 3, 2)), [], 'swapped right-open clears on rup');
  assert.deepEqual(Array.from(ctx.replayPressedAt(tl, [0], [0], [0], 210, cells, 3, 2)), [], 'instant left flag leaves no held preview');
  assert.deepEqual(Array.from(ctx.replayPressedAt(tl, [0], [0], [0], 260, cells, 3, 2)), [], 'instant right open leaves no held preview');
  assert.deepEqual(Array.from(ctx.replayPressedAt(tl, [0], [0], [0], 325, cells, 3, 2)), [2, 5], 'swapped down+up left chord previews unflagged covered neighbors');
  assert.deepEqual(Array.from(ctx.replayPressedAt(tl, [0], [0], [0], 410, cells, 3, 2)), [], 'Ctrl-chord leaves no held preview');
  assert.deepEqual(Array.from(ctx.replayPressedAt(tl, [0], [0], [0], 435, cells, 3, 2)), [], 'recovered early-chord ldown leaves no held preview');
  assert.equal(ctx.pathClickEvents(events).length, 6, 'pathClickEvents finds rup, ldown(actedOnDown), rdown(actedOnDown), lup, kdown, and recovered chord lup');

  // Replay hover helpers: resolve recorded hoverStyle (with legacy actOnPress fallback)
  // and map cursor samples to the hovered cell index cleanly.
  assert.equal(ctx.replayHoverStyleOf(null), 'off');
  assert.equal(ctx.replayHoverStyleOf({ actOnPress: false }), 'off');
  assert.equal(ctx.replayHoverStyleOf({ actOnPress: true }), 'depress', 'legacy actOnPress trace without hoverStyle replays as classic depress');
  assert.equal(ctx.replayHoverStyleOf({ actOnPress: true, hoverStyle: 'off' }), 'off', 'explicit hoverStyle=off overrides legacy actOnPress fallback');
  assert.equal(ctx.replayHoverStyleOf({ actOnPress: false, hoverStyle: 'corner-brackets' }), 'corner-brackets');

  assert.equal(ctx.replayHoverCellAt(tl, [20, 260, 410, 450], [50, 30, 10, 500], [30, 30, 10, 500], 25),
    5, 'replayHoverCellAt finds covered cell under pointer');
  assert.equal(ctx.replayHoverCellAt(tl, [20, 260, 410, 450], [50, 30, 10, 500], [30, 30, 10, 500], 265),
    4, 'replayHoverCellAt finds revealed number under pointer');
  assert.equal(ctx.replayHoverCellAt(tl, [20, 260, 410, 450], [50, 30, 10, 500], [30, 30, 10, 500], 460),
    null, 'replayHoverCellAt returns null when pointer is off the board');

  // BoardUI.hoverTargetsFor: verify target scope for each hover mechanism
  const BoardUI = require(path.join(repo, 'board-ui.js'));
  const getCell = (i) => cells[i];
  const cellNeighbors = (i) => require(path.join(repo, 'guardian-angel.js')).neighbors(i, 3, 2);
  assert.equal(BoardUI.hoverTargetsFor('off', 5, getCell, cellNeighbors), null);
  assert.deepEqual(BoardUI.hoverTargetsFor('soft-shade', 5, getCell, cellNeighbors).primary, [5]);
  assert.equal(BoardUI.hoverTargetsFor('soft-shade', 4, getCell, cellNeighbors), null, 'covered-only styles ignore revealed numbers');
  assert.deepEqual(BoardUI.hoverTargetsFor('corner-brackets', 4, getCell, cellNeighbors).primary, [4], 'corner-brackets marks revealed numbers');
  assert.equal(BoardUI.hoverTargetsFor('corner-brackets', 0, getCell, cellNeighbors), null, 'corner-brackets stays quiet on open blanks');
  assert.equal(BoardUI.hoverTargetsFor('crosshair', 0, getCell, cellNeighbors).crosshair, true, 'crosshair tracks open blanks continuously');
  const chordScope = BoardUI.hoverTargetsFor('chord-neighbors', 4, getCell, cellNeighbors);
  assert.deepEqual(chordScope.primary, [4], 'chord-neighbors frames active revealed number');
  assert.deepEqual(chordScope.secondary, [2, 5], 'chord-neighbors marks unflagged covered neighbors');
  assert.deepEqual(BoardUI.hoverTargetsFor('chord-neighbors', 5, getCell, cellNeighbors).secondary, [], 'chord-neighbors frames covered square without neighbor dots');
}

// 5. TrainingCore and Trial replay of swapped + act-on-press + Ctrl-chord games
{
  const TrainingCore = require(path.join(repo, 'training-core.js'));
  const Trial = require(path.join(repo, 'trial.js'));
  const w = 3, h = 2;
  const mines = [false, false, true, false, false, false];
  const finalBoard = { cells: mines.map((m) => ({ mine: m })) };
  const board = { width: w, height: h, mines: 1 };
  const deps = { randomPlacement: () => mines, fromSeed: () => null, rngVersion: 1 };

  // 5a. Swapped mode (release-open) win: rdown/rup open cell 3 -> ldown(flagGesture) flag cell 2 -> kdown Ctrl-chord cell 4 (wins!)
  const swappedReleaseEvents = [
    { t: 50, kind: 'rdown', actsOnRelease: true, index: 3 },
    { t: 100, kind: 'rup', openGesture: true, index: 3 },
    { t: 250, kind: 'ldown', actedOnDown: true, flagGesture: true, index: 2 },
    { t: 380, kind: 'kdown', key: 'Control', actedOnDown: true, chordGesture: true, index: 4 },
  ];
  const tr = TrainingCore.replay({ events: swappedReleaseEvents, finalBoard }, 'win', board, deps);
  assert.equal(tr.status, 'replayed', 'TrainingCore replays swapped + Ctrl-chord win cleanly');
  assert.deepEqual(tr.steps.map((s) => s.kind), ['first-reveal', 'flag', 'chord-single']);

  const trial = Trial.replayProgress(w, h, mines, 3, swappedReleaseEvents, { givenOpening: false });
  assert.equal(trial.opened[trial.opened.length - 1], 5, 'Trial.replayProgress opens all 5 safe cells in swapped + Ctrl-chord game');
  assert.equal(trial.flags[trial.flags.length - 1], 1, 'Trial.replayProgress tracks swapped left-flag');

  // 5b. Swapped mode + actOnPress win: instant rdown(openGesture) open cell 3 -> ldown(flagGesture) flag cell 2 -> ldown(chordGesture) chord cell 4
  const swappedFastEvents = [
    { t: 100, kind: 'rdown', actedOnDown: true, openGesture: true, index: 3 },
    { t: 250, kind: 'ldown', actedOnDown: true, flagGesture: true, index: 2 },
    { t: 380, kind: 'ldown', actedOnDown: true, chordGesture: true, index: 4 },
  ];
  const trSwappedFast = TrainingCore.replay({ events: swappedFastEvents, finalBoard }, 'win', board, deps);
  assert.equal(trSwappedFast.status, 'replayed', 'TrainingCore replays swapped actOnPress win cleanly');
  assert.deepEqual(trSwappedFast.steps.map((s) => s.kind), ['first-reveal', 'flag', 'chord-single']);
  const trialSwappedFast = Trial.replayProgress(w, h, mines, 3, swappedFastEvents, { givenOpening: false });
  assert.equal(trialSwappedFast.opened[trialSwappedFast.opened.length - 1], 5, 'Trial.replayProgress replays swapped actOnPress win');
  assert.equal(trialSwappedFast.flags[trialSwappedFast.flags.length - 1], 1);

  // 5c. Classic mode + actOnPress win: instant ldown open cell 3 -> rdown flag cell 2 -> instant ldown chord cell 4
  const classicFastEvents = [
    { t: 100, kind: 'ldown', actedOnDown: true, index: 3 },
    { t: 250, kind: 'rdown', index: 2 },
    { t: 380, kind: 'ldown', actedOnDown: true, index: 4 },
  ];
  const trClassicFast = TrainingCore.replay({ events: classicFastEvents, finalBoard }, 'win', board, deps);
  assert.equal(trClassicFast.status, 'replayed', 'TrainingCore replays classic actOnPress win cleanly');
  assert.deepEqual(trClassicFast.steps.map((s) => s.kind), ['first-reveal', 'flag', 'chord-single']);
  const trialClassicFast = Trial.replayProgress(w, h, mines, 3, classicFastEvents, { givenOpening: false });
  assert.equal(trialClassicFast.opened[trialClassicFast.opened.length - 1], 5, 'Trial.replayProgress replays classic actOnPress win');
  assert.equal(trialClassicFast.flags[trialClassicFast.flags.length - 1], 1);

  // 5d. Classic mode release-flag win: rdown on revealed cell 4 -> rup(flagGesture) flags mine cell 2 -> chord cell 4
  const releaseFlagEvents = [
    { t: 100, kind: 'ldown', actedOnDown: true, index: 3 },
    { t: 210, kind: 'rdown', flagOnRelease: true, index: 4 },
    { t: 270, kind: 'rup', flagGesture: true, index: 2 },
    { t: 380, kind: 'ldown', actedOnDown: true, index: 4 },
  ];
  const trReleaseFlag = TrainingCore.replay({ events: releaseFlagEvents, finalBoard }, 'win', board, deps);
  assert.equal(trReleaseFlag.status, 'replayed', 'TrainingCore replays classic release-flag win as flag (not reveal)');
  assert.deepEqual(trReleaseFlag.steps.map((s) => s.kind), ['first-reveal', 'flag', 'chord-single']);
  const trialReleaseFlag = Trial.replayProgress(w, h, mines, 3, releaseFlagEvents, { givenOpening: false });
  assert.equal(trialReleaseFlag.opened[trialReleaseFlag.opened.length - 1], 5, 'Trial.replayProgress replays release-flag win cleanly');
  assert.equal(trialReleaseFlag.flags[trialReleaseFlag.flags.length - 1], 1);

  // 5e. Cell-started recovered early chord win: ldown on flag cell 2 -> lup(chordGesture, chordOnRelease) chords cell 4
  const recoveredCellChordEvents = [
    { t: 100, kind: 'ldown', actedOnDown: true, index: 3 },
    { t: 250, kind: 'rdown', index: 2 },
    { t: 350, kind: 'ldown', chordOnRelease: true, index: 2 },
    { t: 390, kind: 'lup', chordGesture: true, chordOnRelease: true, index: 4 },
  ];
  const trRecoveredCell = TrainingCore.replay({ events: recoveredCellChordEvents, finalBoard }, 'win', board, deps);
  assert.equal(trRecoveredCell.status, 'replayed', 'TrainingCore replays cell-started recovered early chord win cleanly');
  assert.deepEqual(trRecoveredCell.steps.map((s) => s.kind), ['first-reveal', 'flag', 'chord-single']);
  const trialRecoveredCell = Trial.replayProgress(w, h, mines, 3, recoveredCellChordEvents, { givenOpening: false });
  assert.equal(trialRecoveredCell.opened[trialRecoveredCell.opened.length - 1], 5, 'Trial.replayProgress replays cell-started recovered early chord win');
  assert.equal(trialRecoveredCell.flags[trialRecoveredCell.flags.length - 1], 1);

  // 5f. Border-started recovered early chord win: no ldown -> lup(chordGesture, chordOnRelease) chords cell 4
  const recoveredBorderChordEvents = [
    { t: 100, kind: 'ldown', actedOnDown: true, index: 3 },
    { t: 250, kind: 'rdown', index: 2 },
    { t: 390, kind: 'lup', chordGesture: true, chordOnRelease: true, index: 4 },
  ];
  const trRecoveredBorder = TrainingCore.replay({ events: recoveredBorderChordEvents, finalBoard }, 'win', board, deps);
  assert.equal(trRecoveredBorder.status, 'replayed', 'TrainingCore replays border-started recovered early chord win cleanly');
  assert.deepEqual(trRecoveredBorder.steps.map((s) => s.kind), ['first-reveal', 'flag', 'chord-single']);
  const trialRecoveredBorder = Trial.replayProgress(w, h, mines, 3, recoveredBorderChordEvents, { givenOpening: false });
  assert.equal(trialRecoveredBorder.opened[trialRecoveredBorder.opened.length - 1], 5, 'Trial.replayProgress replays border-started recovered early chord win');
  assert.equal(trialRecoveredBorder.flags[trialRecoveredBorder.flags.length - 1], 1);
}

console.log('input-controls-test: all checks passed');
