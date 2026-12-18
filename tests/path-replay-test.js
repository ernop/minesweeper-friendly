'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const source = require('./game-source.js').source;
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf8');
const start = source.indexOf('//-------PATH REPLAY: COMPUTATION');
const end = source.indexOf('//-------PATH REPLAY: DISPLAY');
if (start < 0 || end <= start) throw new Error('path replay markers not found');
vm.runInThisContext(fs.readFileSync(path.join(__dirname, '..', 'board-icons.js'), 'utf8'));
globalThis.GuardianAngel = require(path.join(__dirname, '..', 'guardian-angel.js'));
vm.runInThisContext(source.slice(source.indexOf('//-------GAME-END EVALUATION: VERDICT'),
  source.indexOf('//-------GAME-END EVALUATION: CAPTURE')));
vm.runInThisContext(source.slice(start, end));
// The replay's pressed squares map cursor samples through the trace's
// board-geometry helpers (game/trace-metrics.js).
vm.runInThisContext(fs.readFileSync(path.join(__dirname, '..', 'board-grid.js'), 'utf8'));
vm.runInThisContext(source.slice(source.indexOf('// The cell under a viewport point'),
  source.indexOf('// The board cell rect for a click')));

let checks = 0;
function check(name, condition) {
  checks++;
  if (!condition) throw new Error(name);
}

// Replay moments: a 3x3 board whose 20 px squares sit inside a 2.5 px bevel
// at (100, 50), three actions, the clock started by the first.
{
  const cellPx = 20;
  const layout = { t: 0, kind: 'layout', left: 100, top: 50, width: cellPx * 3.25, height: cellPx * 3.25,
    boardWidth: 3, boardHeight: 3 };
  const centerOf = (cell) => [102.5 + (cell % 3 + 0.5) * cellPx, 52.5 + (Math.floor(cell / 3) + 0.5) * cellPx];
  const position = (cells) => ({ width: 3, height: 3, mines: 1, cells });
  const decision = (t, atMs, cells) => ({ t, kind: 'decision', evaluation: { atMs, position: position(cells) } });
  const events = [layout,
    decision(3000, 0, '.........'), decision(4000, 1000, '.1.......'), decision(5000, 2000, '.1F......')];
  const timeline = replayTimeline(events);
  check('the slider starts the lead-in before the first action and ends at the last',
    timeline.startT === 1000 && timeline.endT === 5000);
  check('the clock starts where the finishing action\'s clock reading puts it', timeline.clockStartT === 3000);
  check('a lead-in never starts before the deal',
    replayTimeline([layout, decision(700, 0, '.........')]).startT === 0);
  check('an action counts as done from its own instant',
    replayActionsDone(timeline, 2999) === 0 && replayActionsDone(timeline, 3000) === 1
      && replayActionsDone(timeline, 4999.5) === 2 && replayActionsDone(timeline, 5000) === 3);
  check('a jump to an action shows the moment before it; past the last, the end',
    replayActionMoment(timeline, 0) === 2999 && replayActionMoment(timeline, 2) === 4999
      && replayActionMoment(timeline, 3) === 5000);
  check('next and previous move between action moments within the slider',
    replayNextMoment(timeline, 1000) === 2999 && replayNextMoment(timeline, 2999) === 3999
      && replayNextMoment(timeline, 4999) === 5000 && replayPreviousMoment(timeline, 5000) === 4999
      && replayPreviousMoment(timeline, 3500) === 2999 && replayPreviousMoment(timeline, 2999) === 1000);
  const sameInstant = replayTimeline([layout, decision(3000, 0, '.........'),
    decision(4000, 1000, '.1.......'), decision(4000, 1000, '.1.......'), decision(5000, 2000, '.1F......')]);
  check('actions at one instant share one moment',
    replayNextMoment(sameInstant, 2999) === 3999 && replayNextMoment(sameInstant, 3999) === 4999);
  const before = replayMomentStatus(timeline, 2000);
  const during = replayMomentStatus(timeline, 4500);
  const end = replayMomentStatus(timeline, 5000);
  check('the status gives actions done and the game clock, none before it started',
    before.done === 0 && before.count === 3 && before.clock === null && !before.finished
      && during.done === 2 && during.clock === '1.50 s' && end.finished && end.done === 3);
  check('slider labels are whole clock seconds at their exact places',
    JSON.stringify(replayScaleLabels(timeline).map((label) => [label.t, label.text]))
      === JSON.stringify([[1000, '-2'], [2000, '-1'], [3000, '0'], [4000, '1'], [5000, '2']]));

  const sampleT = [500, 2500, 2993, 4200];
  const sampleX = [100, 100 + cellPx * 3.25 / 2, centerOf(5)[0], 300];
  const sampleY = [50, 50 + cellPx * 3.25, centerOf(5)[1], 50];
  check('no pointer before the first cursor sample',
    replayPointerAt(timeline, sampleT, sampleX, sampleY, 400) === null);
  const pointer = replayPointerAt(timeline, sampleT, sampleX, sampleY, 2600);
  check('the pointer is the last sample, as fractions of the board box', pointer.x === 0.5 && pointer.y === 1);
  const moved = replayTimeline([...events, { t: 4100, kind: 'layout', left: 0, top: 0, width: 200, height: 200,
    boardWidth: 3, boardHeight: 3 }]);
  const later = replayPointerAt(moved, sampleT, sampleX, sampleY, 4300);
  check('a sample maps through the layout recorded when it was taken', later.x === 1.5 && later.y === 0.25);

  const covered = replayPlainFrameModel(position('.........')).cells;
  const opened = replayPlainFrameModel(position('.1F.2....')).cells;
  const press = (buttons, at, cells, t = sampleT, x = sampleX, y = sampleY) => JSON.stringify(
    replayPressedAt(replayTimeline([...events, ...buttons]), t, x, y, at, cells, 3, 3).sort());
  const down = (t, cell, buttons = 1) => ({ t, kind: 'ldown', index: cell, buttons,
    x: centerOf(cell)[0], y: centerOf(cell)[1] });
  const up = (t, cell) => ({ t, kind: 'lup', index: cell, buttons: 0, x: centerOf(cell)[0], y: centerOf(cell)[1] });
  check('a held left button presses the covered square under it',
    press([down(2990, 4), up(3000, 4)], 2991, covered) === '[4]');
  check('nothing is pressed once the button is released',
    press([down(2990, 4), up(3000, 4)], 3000, covered) === '[]');
  check('moving onto another square while held presses that one',
    press([down(2990, 4), up(3000, 4)], 2995, covered) === '[5]');
  check('a press on a number shows its covered unflagged neighbors',
    press([down(2990, 4), up(3000, 4)], 2991, opened, [], [], []) === '[0,3,5,6,7,8]');
  check('a chord press on a covered square presses nothing',
    press([down(2990, 3, 3), up(3000, 3)], 2991, covered, [], [], []) === '[]');
  check('a right press while the left is held makes the press a chord on the number under it',
    press([down(2990, 3), { t: 2992, kind: 'rdown', index: 4, buttons: 3, x: 0, y: 0 }, up(3000, 4)],
      2993, opened, [], [], []) === '[0,3,5,6,7,8]');
  check('a flagged square is never pressed',
    press([down(2990, 2), up(3000, 2)], 2991, opened, [], [], []) === '[]');
  const unseen = { t: 2993, kind: 'left-release-unseen', buttons: 0 };
  check('a left release no page saw ends the press where it was found',
    press([down(2990, 4), unseen], 2992, covered, [], [], []) === '[4]'
      && press([down(2990, 4), unseen], 2993, covered, [], [], []) === '[]'
      && press([down(2990, 4), unseen], 2999, covered) === '[]');
  check('a right press after an unseen left release presses nothing',
    press([down(2990, 3), unseen, { t: 2995, kind: 'rdown', index: 4, buttons: 2, x: 0, y: 0 }],
      2996, opened, [], [], []) === '[]');
  const refused = { t: 2993, kind: 'left-release-refused', index: 4, buttons: 0, x: 0, y: 0 };
  check('a release Scan shield refused ends the press at its own time',
    press([down(2990, 4), refused], 2992, covered, [], [], []) === '[4]'
      && press([down(2990, 4), refused], 2993, covered, [], [], []) === '[]');
  check('a right press after a refused left release presses nothing',
    press([down(2990, 3), refused, { t: 2995, kind: 'rdown', index: 4, buttons: 2, x: 0, y: 0 }],
      2996, opened, [], [], []) === '[]');
  const edge = { t: 2990, kind: 'ldown', index: 4, buttons: 1, x: 102.5 + cellPx - 0.2, y: centerOf(4)[1] };
  check('a sample at the press point keeps the square the browser reported',
    press([edge, up(3000, 4)], 2995, covered, [2992], [edge.x], [edge.y]) === '[4]');
}

{
  const range = pathDisplayRange([1, 2, 3, 4, 5, 6, 7]);
  check('small samples keep every value',
    range.min === 1 && range.max === 7 && range.trimmed === 0);
}

{
  const range = pathDisplayRange([0, 10, 11, 12, 13, 14, 15, 16, 17, 1000]);
  check('Tukey display range trims both speed extremes',
    range.min === 10 && range.max === 17 && range.trimmed === 2);
}

check('empty range is explicitly unmeasured',
  pathDisplayRange([undefined, NaN]) === undefined);

{
  const range = pathDisplayRange([0, 0, 0]);
  check('constant nonnegative range does not invent a negative endpoint',
    range.min === 0 && range.max === 0 && range.trimmed === 0);
  check('constant range has a stable heat color',
    pathHeatColor(0, range) === pathHeatColor(1, range));
}

{
  const decision = {
    evaluation: {
      position: {
        width: 5,
        height: 4,
        mines: 5,
        cells: '011' + '.'.repeat(17),
      },
      mistakes: [],
    },
  };
  check('progress is uncovered share of safe cells',
    pathDecisionProgress(decision) === 3 / 15);
  check('a reasonable fatal guess is not called less useful',
    pathDecisionIsLessUseful(decision) === false);
  decision.evaluation.mistakes.push('no-op-click');
  check('measured mistake marks a less-useful decision',
    pathDecisionIsLessUseful(decision) === true);
}

{
  const events = [
    { kind: 'layout', t: 0 },
    { kind: 'decision', t: 2, evaluation: {} },
    {
      kind: 'decision',
      t: 1,
      evaluation: { position: { width: 1, height: 1, mines: 0, cells: '.' } },
    },
  ];
  const decisions = pathDecisionEvents(events);
  check('only replayable decision events remain', decisions.length === 1);
  check('decision order is chronological', decisions[0].t === 1);
}

{
  const clicks = pathClickEvents([
    { kind: 'mousemove', t: 0, x: 1, y: 1 },
    { kind: 'rdown', t: 3, x: 30, y: 40 },
    { kind: 'lup', t: 2, x: 20, y: 25 },
  ]);
  check('raw click locations include left and right inputs', clicks.length === 2);
  check('raw click locations are chronological',
    clicks[0].kind === 'lup' && clicks[1].kind === 'rdown');
}

check('heat scale gives different endpoint colors',
  pathHeatColor(0, { min: 0, max: 1 })
    !== pathHeatColor(1, { min: 0, max: 1 }));

check('only an exact half risk is called 50/50',
  pathRiskLabel(0.5) === '50/50' && pathRiskLabel(0.499) !== '50/50');
check('uncertain endpoint risks are not rounded to certainty',
  pathRiskLabel(0.004) === '0.4% mine'
    && pathRiskLabel(0.996) === '99.6% mine');

{
  const useful = () => ({ evaluation: { mistakes: [] } });
  const less = () => ({ evaluation: { mistakes: ['no-op-click'] } });
  const roles = pathLessUsefulRoles([
    useful(), less(), less(), useful(), useful(), useful(), less(), useful(),
  ]);
  check('less-useful run keeps its prior useful boundary', roles[0].before);
  check('every mistake-tagged action is in the episode',
    roles[1].less && roles[2].less && roles[6].less);
  check('less-useful run keeps its next useful boundary',
    roles[3].after && roles[7].after);
  check('unrelated useful actions remain outside episodes',
    !roles[4].before && !roles[4].less && !roles[4].after);
}

{
  const evaluation = {
    position: { width: 5, height: 4, mines: 4 },
    choices: [
      { kind: 'minimum-risk-reveal', risk: 0.5, cells: '0,1,6,19' },
      { kind: 'guaranteed-safe-reveal', risk: 0, cells: '10' },
    ],
  };
  const areas = pathChoiceAreas(evaluation);
  check('uncertain neighboring choices form one area',
    areas.length === 2 && areas[0].cells.join(',') === '0,1,6');
  check('disconnected uncertain choice gets its own side label',
    areas[1].cells.join(',') === '19');
  check('proven-safe choices are not called coinflips',
    areas.every((area) => area.risk === 0.5));
}

{
  const t = [0, 100, 900, 1000, 1700];
  const x = [0, 10, 300, 305, 306];
  const y = [0, 0, 0, 0, 0];
  const gaps = pathTraceGaps(t, x, y);
  check('short sample gaps are not data gaps', gaps.length === 2);
  check('a silent stretch ending far away is an off-screen gap',
    gaps[0].kind === 'away' && gaps[0].dtMs === 800 && gaps[0].distancePx === 290);
  check('a silent stretch ending in place is a rest',
    gaps[1].kind === 'rest' && gaps[1].dtMs === 700);
}

{
  // Steady 100 px/s rightward movement, with one crawling segment and one
  // hard reversal in the middle.
  const t = [];
  const x = [];
  const y = [];
  let now = 0;
  let pos = 0;
  const push = (dt, dx) => {
    now += dt;
    pos += dx;
    t.push(now);
    x.push(pos);
    y.push(0);
  };
  push(0, 0);
  for (let i = 0; i < 6; i++) push(50, 5);
  push(50, 0.05); // segment 7: ~1 px/s, far below the median pace
  push(50, -10);  // segment 8: hard reversal
  for (let i = 0; i < 6; i++) push(50, 5);
  const travel = x.map((at, i) => (i === 0 ? 0 : Math.abs(at - x[i - 1])));
  const rough = pathRoughSegments(t, x, y, travel);
  check('steady movement is not rough', rough[3] === false && rough[12] === false);
  check('crawling far below median pace is rough', rough[7] === true);
  check('a hard direction reversal is rough', rough[8] === true);
  // The cursor went out and back through positions merged into sample 7,
  // so its travel there is the steady pace's, not the step's 0.05 px.
  travel[7] = 5;
  check('pace is the sample\u2019s travel, not its step',
    pathRoughSegments(t, x, y, travel)[7] === false);
}

{
  const events = [
    { kind: 'lup', t: 5, x: 1, y: 1 },
    { kind: 'decision', t: 5, evaluation: { action: 'chord' } },
    { kind: 'lup', t: 9, x: 2, y: 2 },
    { kind: 'decision', t: 9, evaluation: { action: 'reveal' } },
    { kind: 'rdown', t: 12, x: 3, y: 3 },
    { kind: 'lup', t: 20, x: 4, y: 4 },
  ];
  const clicks = pathClickActions(events);
  check('a chord-accepting left release is detected as a chord',
    clicks[0].action === 'chord');
  check('a plain reveal release is not a chord', clicks[1].action === 'reveal');
  check('an input with no accepted decision has no action kind',
    clicks[2].action === null && clicks[3].action === null);
}

{
  const bins = pathValueBins({ min: 0, max: 60 }, 6);
  check('legend bins cover the display range in equal classes',
    bins.length === 6 && bins[0].min === 0 && bins[0].max === 10
      && bins[5].min === 50 && bins[5].max === 60);
  check('bin lookup places values in their class',
    pathBinIndex(bins, 5) === 0 && pathBinIndex(bins, 59) === 5);
  check('bin lookup clamps values outside the trimmed display range',
    pathBinIndex(bins, -4) === 0 && pathBinIndex(bins, 1000) === 5);
  check('a degenerate range yields no bins',
    pathValueBins({ min: 3, max: 3 }, 6).length === 0
      && pathValueBins(undefined, 6).length === 0);
}

{
  // A 1-2-1 wall over a covered row: mines under both 1s, safe under the 2.
  const view = {
    width: 3,
    height: 2,
    revealed: [true, true, true, false, false, false],
    adjacent: [1, 2, 1, 0, 0, 0],
  };
  const facts = new Map([[3, 1], [4, 2], [5, 1]]);

  const bare = replayMoveOptions(view, new Set(), facts);
  check('nothing is chordable before any mark', bare.chords.length === 0);
  check('every number is chordable after marking its proven mines',
    bare.flagChords.length === 3
      && bare.flagChords.every((c) => c.safe && c.opens.join(',') === '4'));
  check('the combo names the exact mines to mark first',
    bare.flagChords[0].needFlags.join(',') === '3'
      && bare.flagChords[1].needFlags.join(',') === '3,5'
      && bare.flagChords[2].needFlags.join(',') === '5');

  const oneMark = replayMoveOptions(view, new Set([3]), facts);
  check('a placed mark turns its combo into a chord-now',
    oneMark.chords.length === 1 && oneMark.chords[0].cell === 0
      && oneMark.chords[0].safe && oneMark.chords[0].opens.join(',') === '4');
  check('remaining combos still name only the unmarked mine',
    oneMark.flagChords.length === 2
      && oneMark.flagChords.every((c) => c.needFlags.join(',') === '5'));

  const wrongMark = replayMoveOptions(view, new Set([4]), facts);
  check('a chord satisfied by a wrong flag is never called safe',
    wrongMark.chords.length === 2
      && wrongMark.chords.every((c) => !c.safe)
      && wrongMark.flagChords.length === 0);
}

check('mark-then-chord numbers and mini mark-mine flags have styles',
  css.includes('.cell.replay-chord-after-marks::after')
    && css.includes('.cell.replay-chord-after-marks-single::after')
    && css.includes('.replay-flag-hint'));
check('only the cell\'s own glyph dims on a proven mine, not the mark-mine hint',
  css.includes('.cell.replay-mine > svg')
    && !/\.cell\.replay-mine svg\s*\{/.test(css));

{
  // Every encoding the model can emit has a stylesheet rule reading its
  // published color variable, a legend swatch form, and complete wording.
  const cellKeys = ['choice', 'trigger', 'selected', 'safe', 'chord-now',
    'chord-after-marks', 'chord-after-marks-single', 'chord-open', 'mine'];
  for (const key of cellKeys) {
    check(`encoding ${key} is styled through its variable`,
      css.includes(`.replay-${key}`) && css.includes(`var(--replay-${key})`));
  }
  for (const [key, encoding] of Object.entries(REPLAY_ENCODINGS)) {
    check(`encoding ${key} names its color, form, and meaning`,
      /^#[0-9a-f]{6}$/.test(encoding.color)
        && typeof encoding.form === 'string'
        && encoding.label.includes('=') || key === 'area');
    check(`encoding ${key} legend wording is a complete sentence fragment`,
      encoding.label.length >= 20 && !encoding.label.includes('…'));
  }
  check('measured choices are no longer a second green',
    REPLAY_ENCODINGS.choice.color !== REPLAY_ENCODINGS.safe.color
      && REPLAY_ENCODINGS.choice.color === REPLAY_ENCODINGS.area.color);
  check('the canvas painter reads marker colors from the table',
    source.includes('REPLAY_ENCODINGS.pointless.color')
      && source.includes('REPLAY_ENCODINGS.movement.color')
      && source.includes('REPLAY_ENCODINGS.crosshair.color'));
}

{
  // A 3x2 frame: the top row is revealed 1-2-1, the bottom row covered with
  // mines under both 1s and a safe cell under the 2. The player chords the
  // left 1 after flagging its mine; the evaluation's measured choices are
  // the safe cell plus the (already flagged) right mine.
  const evaluation = {
    action: 'chord',
    atMs: 1770,
    triggerCell: 0,
    selected: [4],
    choices: [{ kind: 'guaranteed-safe-reveal', risk: 0, cells: '4' }],
    position: {
      width: 3, height: 2, mines: 2,
      cells: '121F..',
    },
  };
  const facts = new Map([[3, 1], [4, 2], [5, 1]]);
  const view = {
    width: 3, height: 2,
    revealed: [true, true, true, false, false, false],
    adjacent: [1, 2, 1, 0, 0, 0],
  };
  const { chords, flagChords } = replayMoveOptions(view, new Set([3]), facts);
  const solver = {
    pMine: [0, 0, 0, 1, 0, 1],
    facts,
    provenMines: [3, 5],
    provenSafe: [4],
    chords,
    flagChords,
  };
  const all = { moves: true, mines: true, probs: true };
  const model = replayFrameModel(evaluation, solver, all);
  const marks = (cell) => [...model.cells[cell].marks].sort().join(',');
  check('frame model keeps the stored board state',
    model.cells[0].revealed && model.cells[0].adjacent === 1
      && !model.cells[3].revealed && model.cells[3].flagged
      && !model.cells[4].flagged);
  check('the chorded number is the trigger and a chord-now',
    model.triggerCell === 0 && marks(0) === 'chord-now,trigger');
  check('a flagged proven mine keeps its flag and gets no mark-mine hint',
    marks(3) === 'mine');
  check('an unflagged proven mine offers the mark-mine move',
    marks(5) === 'mark-mine,mine');
  check('the safe cell is a proven-safe choice the chord opens and changed',
    marks(4) === 'choice,chord-open,safe,selected');
  check('single-cell mark-then-chord combos are kept but marked dominated',
    marks(2) === 'chord-after-marks-single' && marks(1) === 'chord-after-marks-single');
  check('proven cells already ringed show no probability badge',
    model.cells.every((cell) => cell.badge === null));
  check('the measured choice count is reported', model.choiceCount === 1);

  const probsOnly = replayFrameModel(evaluation, solver, { moves: false, mines: false, probs: true });
  check('with rings off, proven cells read 0 and 100',
    probsOnly.cells[3].badge === '100' && probsOnly.cells[4].badge === '0'
      && probsOnly.cells[5].badge === '100');
  check('with solver layers off, only player marks remain',
    [...probsOnly.cells[4].marks].sort().join(',') === 'choice,selected');

  const none = replayFrameModel(evaluation, null, all);
  check('no solver read means no solver marks',
    none.cells.every((cell) => ![...cell.marks].some((key) =>
      ['safe', 'mine', 'chord-now', 'mark-mine'].includes(key))));

  const ment = replayMentationExplanation(7, 19, evaluation, solver);
  check('replay mentation explains what was known and how it was known',
    ment.statusLabel.includes('KNOWN SAFE CHORD')
      && ment.howKnown.includes('the 1 at (1, 1)')
      && ment.witnessClues.includes(0));
  // Flags are recorded as flag-place / flag-remove (game/evaluation.js).
  const flagAt = (action, cell) => replayMentationExplanation(8, 19,
    { ...evaluation, action, triggerCell: cell, selected: [cell] }, solver).statusLabel;
  check('flagging a proven mine is a known mine, not a guess', flagAt('flag-place', 5).startsWith('KNOWN MINE'));
  check('flagging a proven-safe square is a wrong flag', flagAt('flag-place', 4).startsWith('WRONG FLAG ON KNOWN SAFE SQUARE'));
  check('removing a flag says so', flagAt('flag-remove', 3) === 'FLAG REMOVED at (1, 2)');
  // Theory-of-Mind spatial aim slip detection: click near left edge of proven mine (5)
  // directly beside proven-safe square (4) -> detects spatial-aim-slip toward cell 4.
  const slipEval = {
    action: 'reveal',
    atMs: 2100,
    triggerCell: 5,
    selected: [5],
    choices: [{ kind: 'guaranteed-safe-reveal', risk: 0, cells: '4' }],
    position: { width: 3, height: 2, mines: 2, cells: '121F..' },
  };
  const slipDecisions = [
    { t: 1700, x: 20, y: 20, evaluation },
    { t: 2100, x: 88, y: 65, evaluation: slipEval },
  ];
  const slipTrace = {
    t: [1700, 1900, 2100],
    x: [20, 60, 88],
    y: [20, 40, 65],
    events: [{ kind: 'layout', t: 0, left: 0, top: 0, width: 130, height: 90, boardWidth: 3, boardHeight: 2 }],
  };
  const tom = replayTheoryOfMind(1, slipDecisions, slipTrace, solver);
  check('theory of mind detects spatial aim slip toward adjacent proven-safe square',
    tom.modelVersion === 'mentation-v2'
      && tom.intent.kind === 'spatial-aim-slip'
      && tom.intent.intendedCell === 4
      && tom.isNotable === true);
  // The recorded layout puts this click 0.01 of a square past the left border
  // of 5 (x 84.6 -> column 1.99), though the game counted it on 5: measured
  // from 5 it leans toward 4, not 0.99 of the way across 4 toward the right.
  const pastX = 84.6;
  const past = replayTheoryOfMind(1, [slipDecisions[0], { ...slipDecisions[1], x: pastX }],
    { ...slipTrace, x: [20, 60, pastX] }, solver);
  check('a click just past the border of its square points the slip at the neighbor across that border',
    past.intent.kind === 'spatial-aim-slip' && past.intent.intendedCell === 4
      && past.intent.detail.includes('1% past the border'));
  // The landing is the click's own position, not the last movement sample:
  // the pointer last sampled at the left edge of 5 (x 88) but clicked at its
  // center (x 105) is no aim slip, and the reverse is one.
  const centred = replayTheoryOfMind(1, [slipDecisions[0], { ...slipDecisions[1], x: 105 }],
    slipTrace, solver);
  check('a centered click after an edge movement sample is no aim slip',
    centred.intent.kind !== 'spatial-aim-slip');
  const edgeClick = replayTheoryOfMind(1, slipDecisions,
    { ...slipTrace, x: [20, 60, 105] }, solver);
  check('an edge click after a centered movement sample is an aim slip toward the neighbor',
    edgeClick.intent.kind === 'spatial-aim-slip' && edgeClick.intent.intendedCell === 4);
  const unsampled = replayTheoryOfMind(1, slipDecisions,
    { ...slipTrace, t: [1700, 1900], x: [20, 60], y: [20, 40] }, solver);
  check('the click alone, with no movement sample before it, gives the aim slip',
    unsampled.intent.kind === 'spatial-aim-slip' && unsampled.intent.intendedCell === 4);
  let missing = null;
  try {
    replayTheoryOfMind(1, [slipDecisions[0], { ...slipDecisions[1], x: undefined }], slipTrace, solver);
  } catch (error) {
    missing = error.message;
  }
  check('a decision with no click position is refused, not read from movement',
    missing !== null && missing.includes('has no click position'));
}

{
  const rows = replayLegendRows({ moves: true, mines: true, probs: true,
    pointless: false, purposeful: true, movement: false });
  check('legend rows follow the active overlays',
    rows.map((row) => row.title).join('|')
      === 'decision-time board|available moves|forced mines|mine %|purposeful clicks');
  check('legend rows only name real encodings',
    rows.every((row) => row.keys.every((key) => key in REPLAY_ENCODINGS)));
  check('the board row splits ring, wash, and crosshair into separate items',
    rows[0].keys.includes('trigger') && rows[0].keys.includes('selected')
      && rows[0].keys.includes('crosshair'));
  check('no legend row carries a position-too-complex caveat',
    rows.every((row) => row.note === undefined));
}

check('solver reads are never silently replaced by a fallback',
  !/function replaySolverRead[\s\S]*?catch[\s\S]*?function replaySolverAt/.test(source));
check('solver reads are precomputed off the input path',
  source.includes('function scheduleReplayPrecompute')
    && source.includes('cancelReplayPrecompute();\n  replaySolverCache.clear();'));
check('the legend is a vertical key: meaning headline, look and detail beneath',
  /\.path-legend-row\s*\{[^}]*flex-direction:\s*column/.test(css)
    && source.includes("headline.textContent = key.means || key.label")
    && Object.values(REPLAY_ENCODINGS).every((e) => e.means && e.look
      && e.label === e.look + ' = ' + e.means + (e.detail ? ' \u2014 ' + e.detail : '')));
check('the slider shows its current value at the thumb',
  html.includes('id="replay-slider-value"') && css.includes('#replay-slider-value'));

check('review mode exposes a game-history slider',
  html.includes('id="replay-slider"'));
for (const id of [
  'moves', 'mines', 'probs', 'pointless', 'purposeful', 'movement',
]) {
  check(`replay overlay control exposes ${id} toggle`,
    html.includes(`data-replay-overlay="${id}"`));
}
check('slider scale shows notch marks and numeric labels',
  css.includes('.replay-slider-notch') && css.includes('.replay-slider-label'));

check('path controls contain no select dropdown',
  !/<select[^>]+(?:path-view|replay)/i.test(html));
for (const id of [
  'raw-path', 'click-locations', 'movement-speed',
  'click-speed', 'progress', 'less-useful',
]) {
  check(`path control exposes ${id} button`,
    html.includes(`data-path-view="${id}"`));
}
check('the path views are toggles, one at a time, with no off button: the shown one turns the path off',
  !html.includes('data-path-view="off"')
    && source.includes("updateSettings({ pathView: settings.pathView === id ? 'off' : id });"));
check('replay stays separate from path modes and is available after game end',
  !html.includes('id="replay-toggle"')
    && !html.includes('id="review-control"')
    && !html.includes('data-path-view="replay"')
    && source.includes('replayControls.hidden = !available'));
{
  const navStart = html.indexOf('id="scores-nav"');
  const navEnd = html.indexOf('</nav>', navStart);
  const nav = html.slice(navStart, navEnd);
  const transport = html.indexOf('id="replay-controls"');
  check('the replay transport follows the board frame inside the board area, as a video player\u2019s',
    transport > html.indexOf('id="game-frame"')
      && transport < html.indexOf('id="board-position-drag-surface"')
      && html.indexOf('id="game-area"') < html.indexOf('id="game-frame"'));
  check('the transport has Start, back, play/pause, forward, and End in that order',
    ['replay-first', 'replay-prev', 'replay-play', 'replay-next', 'replay-last']
      .map((id) => html.indexOf('id="' + id + '"')).every((at, i, all) => at > transport && (i === 0 || at > all[i - 1])));
  const functionText = (name) => {
    const start = source.indexOf('function ' + name + '(');
    return start === -1 ? '' : source.slice(start, source.indexOf('\n}\n', start) + 2);
  };
  check('play starts over from the finished board, and the player\u2019s own moves stop playback and keep their position past a hover preview',
    source.includes('if (replayTimeMs >= timeline.endT) moveReplayTime(timeline.startT);')
      && /^function setReplayTime\(timeMs\) \{\s*const previewing = replayPreviewReturnTime !== null;\s*replayPreviewReturnTime = null;\s*stopReplayPlayback\(\);\s*moveReplayTime\(timeMs\);/
        .test(functionText('setReplayTime'))
      && functionText('setReplayStep').includes('setReplayTime(')
      && source.includes('stopReplayPlayback();\n  replayPointer = null;'));
  check('a hover preview stops playback, shows positions without remembering them, and its end shows the position it replaced',
    functionText('moveReplayTime').includes('rememberReplayPosition();')
      && ['showReplayTime', 'showReplayStep', 'previewReplayTime', 'endReplayPreview']
        .every((name) => functionText(name) !== '' && !functionText(name).includes('rememberReplayPosition'))
      && functionText('previewReplayTime').includes('stopReplayPlayback();\n    replayPreviewReturnTime = replayTimeMs;')
      && functionText('endReplayPreview').includes('showReplayTime(timeMs);')
      && source.includes('replayTimeMs = 0;\n  replayPreviewReturnTime = null;'));
  check('the sidebar review row holds see scores alone',
    !nav.includes('id="replay-controls"')
      && nav.includes('id="see-scores-btn"')
      && (nav.match(/<button/g) || []).length === 1);
  check('the view toggles end the transport: the analysis switch, the board overlays, then the mouse path',
    html.indexOf('id="replay-status"') > transport
      && html.indexOf('id="replay-analysis-control"') > html.indexOf('id="replay-status"')
      && html.indexOf('id="replay-overlay-control"') > html.indexOf('id="replay-analysis-control"')
      && html.indexOf('id="path-view-control"') > html.indexOf('id="replay-overlay-control"')
      && html.indexOf('id="path-view-control"') < html.indexOf('id="board-position-drag-surface"')
      && !html.includes('id="review-options"') && !html.includes('popovertarget="review-options"'));
  check('the legend lives in the separate game sidebar',
    !nav.includes('id="path-view-legend"')
      && html.indexOf('id="path-view-legend"') > html.indexOf('id="game-sidebar"'));
  check('the slider runs over time, from the lead-in to the finishing action, in whole-number positions',
    /id="replay-slider" min="0" max="0" step="1"/.test(html)
      && source.includes('replaySlider.max = String(REPLAY_SLIDER_POSITIONS)')
      && source.includes('replaySlider.value = String(replaySliderPosition(timeline, replayTimeMs))')
      && functionText('showReplayTime').includes('const enabled = step < count;'));
  {
    // A 60 s replay: the last action's moment, 1 ms before the end, would
    // round to the end position; the ends stand for the exact ends only.
    const long = { startT: 1000, endT: 61000.30000001192 };
    const lastMoment = long.endT - REPLAY_BEFORE_ACTION_MS;
    const positions = [long.startT, long.startT + 1, lastMoment, long.endT]
      .map((t) => replaySliderPosition(long, t));
    check('slider ends stand for the exact start and end: ' + positions,
      positions.join() === [0, 1, REPLAY_SLIDER_POSITIONS - 1, REPLAY_SLIDER_POSITIONS].join()
        && replaySliderTime(long, 0) === long.startT
        && replaySliderTime(long, REPLAY_SLIDER_POSITIONS) === long.endT
        && replaySliderTime(long, REPLAY_SLIDER_POSITIONS - 1) < long.endT
        && replaySliderTime(long, 1) > long.startT);
  }
  check('analysis off hides its rows and panel; on, the panel heads the details column beside the board',
    ['replayOverlayControl', 'pathViewControl', 'replayMentation']
      .every((name) => functionText('renderPathViewControls').includes(name + '.hidden = !settings.replayAnalysis'))
      && functionText('renderPathViewControls').includes('if (!available || !settings.replayAnalysis) hideReplayMentationPanel();')
      && html.indexOf('id="replay-mentation-panel"') > html.indexOf('id="game-sidebar"')
      && html.indexOf('id="replay-mentation-panel"') < html.indexOf('id="result-summary"'));
  check('see scores is in the upper-right top bar, outside the translated board area',
    navStart > html.indexOf('id="top-bar"') && navStart < html.indexOf('</header>'));
}
check('no replay disclosure: the transport shows whenever a finished game is shown',
  !html.includes('id="replay-review"') && !source.includes('replayReview')
    && !source.includes("rememberPanel('replay'"));
check('selected path button keeps box dimensions stable',
  css.includes('#path-view-control button[aria-pressed="true"]')
    && !css.match(/#path-view-control button\[aria-pressed="true"\][^{]*\{[^}]*font-weight/s));
check('parameter paths retain the requested thick stroke',
  source.includes("ctx.lineWidth = settings.pathView === 'raw-path' ? 3 : 4.25;"));
check('callouts avoid the complete results panel',
  source.includes('resultsBox.getBoundingClientRect()'));
check('replay arrows preserve focused keyboard controls',
  source.includes('[contenteditable], [tabindex]'));

console.log(`path-replay: all ${checks} checks passed`);
