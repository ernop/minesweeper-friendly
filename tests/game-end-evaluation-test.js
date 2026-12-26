'use strict';
// Known-answer tests for multidimensional action evidence, its
// player-facing explanation, the derived session ending line, and the
// Guardian Angel recap wording.

const fs = require('fs');
const vm = require('vm');
const path = require('path');

const repo = path.join(__dirname, '..');
const source = require('./game-source.js').source;
const startIdx = source.indexOf('//-------GAME-END EVALUATION: VERDICT');
const endIdx = source.indexOf('//-------GAME-END EVALUATION: CAPTURE');
if (startIdx === -1 || endIdx === -1) throw new Error('section markers not found');
globalThis.GuardianAngel = require(path.join(repo, 'guardian-angel.js'));
globalThis.Odds = require(path.join(repo, 'odds.js'));
vm.runInThisContext(source.slice(startIdx, endIdx));
for (const file of ['game-data.js', 'during-game.js']) {
  vm.runInThisContext(fs.readFileSync(path.join(repo, file), 'utf8'));
}

let checks = 0;
function assertEq(name, actual, want) {
  checks++;
  if (actual !== want) throw new Error(`${name}: got ${actual}, want ${want}`);
}
function assertContains(name, text, want) {
  checks++;
  if (!text.includes(want)) {
    throw new Error(`${name}: "${text}" does not contain "${want}"`);
  }
}
// Every kind has a label.
for (const kind of ['mine', 'chord', 'needless', 'forced', 'angel']) {
  checks++;
  if (typeof DEATH_KIND_LABELS[kind] !== 'string') {
    throw new Error(`missing label for kind ${kind}`);
  }
}
assertEq('mine label matches the requested wording',
  DEATH_KIND_LABELS.mine, 'clicked clear mine');
assertEq('angel label', DEATH_KIND_LABELS.angel, 'angel-death');
assertEq('nothing scope allows no fatal report',
  reportScopeAllows('none', 'gameLoss'), false);
assertEq('fatal scope allows only game loss',
  reportScopeAllows('fatal', 'gameLoss'), true);
assertEq('fatal scope hides survived risk',
  reportScopeAllows('fatal', 'gameRisk'), false);
assertEq('risk scope includes fatal and survived risk',
  reportScopeAllows('risk', 'gameLoss')
    && reportScopeAllows('risk', 'gameRisk'), true);
assertEq('risk scope excludes time loss',
  reportScopeAllows('risk', 'timeLoss'), false);
assertEq('full scope includes model advice',
  reportScopeAllows('full', 'lifeMaximization'), true);
assertEq('all primary report item types remain registered',
  ACTION_CATEGORY_SPECS.map((spec) => spec.id).join(','),
  'gameLoss,gameRisk,earlyGuess,timeLoss,lifeMaximization,measurementNotes');
assertEq('all current mistake tags remain registered',
  Object.keys(ACTION_MISTAKE_LABELS).join(','),
  [
    'opened-proven-mine', 'ignored-safe-move', 'guessed-with-safe-move',
    'chose-higher-risk', 'chose-lower-modeled-life', 'flagged-proven-safe',
    'removed-proven-mine-flag', 'chord-visible-contradiction',
    'chord-wrong-flag-outcome', 'opened-unproven-with-safe-move',
    'no-op-click', 'unused-correct-flag',
    'likely-misclick-after-wrong-flag', 'legacy-avoidable',
  ].join(','));
const recordEvaluationSource = source.slice(
  source.indexOf('function recordActionEvaluation('),
  source.indexOf('\nfunction reportResult(', source.indexOf('function recordActionEvaluation(')));
assertEq('report display scope never gates evidence recording',
  recordEvaluationSource.includes('reportCategoryEnabled'), false);
const unusedMarkSource = source.slice(
  source.indexOf('function finishOpenFlagEpisodes('),
  source.indexOf('\nfunction markChordFlagUsage('));
assertEq('report display scope never gates unused-mark recording',
  unusedMarkSource.includes('reportCategoryEnabled'), false);
assertEq('empty successful games do not render a report placeholder',
  source.includes('No recorded reportable actions'), false);
assertEq('bare reveals are captured without requiring flags or chords',
  source.includes('const actionEvaluation = captureRevealAction('), true);
assertEq('no-op report entries omit duplicate board snapshots',
  source.includes("undefined, { position: false });"), true);
assertEq('trace replay restores a snapshot only on its no-op copy',
  source.includes('{ ...evaluation, position: visiblePositionSnapshot() }'), true);
assertEq('reveal and flag-placement choices exclude unavailable cells',
  source.includes("const untouchedOnly = kind.endsWith('-reveal') || kind.endsWith('-to-flag');"), true);
const lossSource = source.slice(
  source.indexOf('function lose('), source.indexOf('\nfunction finish('));
assertEq('loss board is updated before post-game work is queued',
  lossSource.indexOf("setFace('dead')")
    < lossSource.indexOf("reportResultAfterPaint('loss')"), true);
assertEq('fatal input does not run the result pipeline synchronously',
  lossSource.includes("reportResult('loss')"), false);
const winSource = source.slice(
  source.indexOf('function checkWin('), source.indexOf('\nfunction lose('));
assertEq('win board is updated before post-game work is queued',
  winSource.indexOf("setFace('cool')")
    < winSource.indexOf("reportResultAfterPaint('win')"), true);
assertEq('winning input does not run the result pipeline synchronously',
  winSource.includes("reportResult('win')"), false);
{
  // The ending input's frame shows only the finished board; the outcome shell
  // paints one frame later and the result pipeline after that. Any input or
  // page exit inside the window flushes both, shell first.
  const deferral = source.slice(source.indexOf('let pendingResultOutcome = null;'),
    source.indexOf('\nfunction newGame('));
  const log = [];
  let frames = [];
  let timers = [];
  const context = vm.createContext({
    requestAnimationFrame: (fn) => { frames.push(fn); return frames.length; },
    cancelAnimationFrame: () => { frames = []; },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: () => {},
    Date: { now: () => 1000 },
  });
  vm.runInContext(deferral, context);
  context.renderImmediateGameEnd = (outcome) => log.push('shell ' + outcome);
  context.reportResult = (outcome, endedAt) => log.push('report ' + outcome + ' ' + endedAt);
  const paint = () => {
    const callbacks = frames; frames = [];
    for (const fn of callbacks) fn();
    const due = timers.filter((t) => t.ms === 0); timers = timers.filter((t) => t.ms !== 0);
    for (const t of due) t.fn();
  };
  vm.runInContext("reportResultAfterPaint('win')", context);
  assertEq('the ending input renders no result shell before its own paint', log.length, 0);
  assertEq('throttled frames retain a prompt finalization fallback',
    timers.some((t) => t.ms === 250), true);
  paint();
  assertEq('the outcome shell follows one paint later', log.join(' | '), 'shell win');
  paint();
  assertEq('the result pipeline starts only after the shell has painted',
    log.join(' | '), 'shell win | report win 1000');
  log.length = 0;
  vm.runInContext("reportResultAfterPaint('loss'); flushPendingResult(); flushPendingResult()", context);
  assertEq('input inside the window shows the shell, then finalizes once',
    log.join(' | '), 'shell loss | report loss 1000');
}
const immediateSource = source.slice(
  source.indexOf('function renderImmediateGameEnd('),
  source.indexOf('\nfunction reportResultAfterPaint('));
assertEq('immediate result makes exact time the primary value',
  immediateSource.includes("(finalTimeMs / 1000).toFixed(3) + 's'")
    && immediateSource.includes("value.className = 'stat-value'"), true);
assertEq('immediate shell places itself with the shared layout sync',
  immediateSource.includes('syncBoardLayout();'), true);
assertEq('deferred record retains the actual game-end timestamp',
  source.includes('function reportResult(outcome, endedAt = Date.now())')
    && source.includes('endedAt: endedAt,'), true);
{
  // Exercise the registered handlers, independent of formatting or other
  // lifecycle work that shares the visibility callback.
  const handlers = {};
  let flushed = 0;
  const document = { visibilityState: 'hidden',
    addEventListener: (name, handler) => { handlers[name] = handler; } };
  const window = { addEventListener: (name, handler) => { handlers[name] = handler; } };
  const start = source.indexOf("document.addEventListener('visibilitychange', (event)");
  const endMarker = "window.addEventListener('pageshow',";
  const endAt = source.indexOf(endMarker, start);
  if (start < 0 || endAt < 0) throw new Error('page lifecycle handlers not found in game source');
  let refreshed = 0;
  vm.runInNewContext(source.slice(start, endAt), { document, window, settings: null,
    tracePageEvent: () => {}, savePlaySpanProgress: () => {},
    flushPendingResult: () => { flushed++; }, cancelMetricsUpdate: () => {},
    tracing: () => false, scheduleMetricsUpdate: () => {},
    playLimits: {}, refreshPlayLimitsInBackground: () => { refreshed++; } });
  handlers.visibilitychange();
  assertEq('hiding the page flushes the pending record', flushed, 1);
  document.visibilityState = 'visible';
  handlers.visibilitychange();
  assertEq('showing the page does not finalize a game', flushed, 1);
  assertEq('showing the page reads the daily limits again', refreshed, 1);
  handlers.pagehide();
  assertEq('unloading the page flushes the pending record', flushed, 2);
}

// Modern action evidence keeps independent facts together instead of
// collapsing them into one exclusive verdict.
const provenMineWithSafe = {
  version: ACTION_EVALUATION_VERSION,
  action: 'reveal',
  result: 'death',
  mistakes: ['opened-proven-mine', 'ignored-safe-move'],
  evidence: { chosenRisk: 1, bestRisk: 0, safeAvailable: true },
  alternatives: [{ kind: 'safe-reveal', cells: '4' }],
};
assertEq('proven mine remains ending kind', evaluationEndingKind(provenMineWithSafe), 'mine');
assertContains('mine text states the provable fact',
  actionEvaluationText(provenMineWithSafe), 'provably a mine');
assertContains('mine also retains safe alternative',
  actionEvaluationText(provenMineWithSafe), 'guaranteed-safe reveal was available');
assertContains('mine text carries selected risk',
  actionEvaluationText(provenMineWithSafe), '100.0%');
assertContains('mine text carries best risk',
  actionEvaluationText(provenMineWithSafe), '0.0%');
assertEq('fatal proven mine label includes safe alternative status',
  actionEvaluationLabel(provenMineWithSafe),
  'opened a proven mine while a safe move was available');

const unnecessaryGuess = {
  version: ACTION_EVALUATION_VERSION,
  action: 'reveal',
  result: 'continued',
  mistakes: ['guessed-with-safe-move'],
  evidence: { chosenRisk: 0.2, bestRisk: 0, safeAvailable: true },
  alternatives: [{ kind: 'safe-reveal', cells: '7,8' }],
};
assertEq('safe-open guess is needless ending kind',
  evaluationEndingKind({ ...unnecessaryGuess, result: 'death' }), 'needless');
assertContains('safe-open guess explanation',
  actionEvaluationText(unnecessaryGuess), 'nonzero mine risk');
assertContains('nonfatal mistake label',
  actionEvaluationLabel(unnecessaryGuess), 'guessed while');
assertEq('survived needless guess is game risk',
  actionEvaluationCategory(unnecessaryGuess), 'gameRisk');

const lowerModeledLife = {
  version: ACTION_EVALUATION_VERSION,
  action: 'reveal',
  result: 'continued',
  mistakes: ['chose-lower-modeled-life'],
  evidence: { expectedLife: 0.4, bestExpectedLife: 0.6 },
  alternatives: [{ kind: 'higher-modeled-life-reveal', cells: '6' }],
};
assertContains('modeled-life dimension names the model',
  actionEvaluationText(lowerModeledLife), 'one-move survival model');
assertContains('modeled-life text shows the gap the verdict found',
  actionEvaluationText(lowerModeledLife), '(gap 0.200)');
assertContains('modeled-life values retained',
  actionEvaluationText(lowerModeledLife), '0.400 selected; 0.600 best');
assertEq('modeled-only action has optional category',
  actionEvaluationCategory(lowerModeledLife), 'lifeMaximization');
assertEq('modeled life gap is measured',
  Number(evaluationLifeGap(lowerModeledLife).toFixed(3)), 0.2);

const higherRisk = {
  version: ACTION_EVALUATION_VERSION,
  action: 'reveal',
  result: 'death',
  mistakes: ['chose-higher-risk'],
  evidence: { chosenRisk: 0.3, bestRisk: 0.125, safeAvailable: false },
  alternatives: [{ kind: 'lower-risk-reveal', cells: '2' }],
};
assertEq('higher-risk forced guess ending', evaluationEndingKind(higherRisk), 'forced');
assertEq('fatal label distinguishes higher-risk forced guess',
  actionEvaluationLabel(higherRisk), 'died from a higher-risk forced guess');
assertContains('higher-risk text chosen odds', actionEvaluationText(higherRisk), '30.0%');
assertContains('higher-risk text best odds', actionEvaluationText(higherRisk), '12.5%');
assertEq('fatal severity wins over risk mechanism',
  actionEvaluationCategory(higherRisk), 'gameLoss');
const compactRiskLines = actionEvaluationLines({
  ...higherRisk,
  result: 'continued',
  evidence: {
    chosenRisk: 1 / 3,
    bestRisk: 0.155,
    actualRisk: 1 / 3,
    bestActualRisk: 0.155,
    expectedLife: 2 / 3,
    bestExpectedLife: 2 / 3,
  },
  alternatives: [{ kind: 'lower-risk-reveal',
    cells: Array.from({ length: 252 }, (_, i) => i + 2).join(',') }],
  position: { width: 30, height: 16, cells: '1' + '.'.repeat(479) },
});
assertEq('compact risk report has one nonduplicated risk line',
  compactRiskLines.filter((line) =>
    line.label.includes('risk') || line.label.includes('rules')).length, 1);
assertContains('compact risk line highlights the delta',
  compactRiskLines.find((line) => line.label === 'Immediate risk').value,
  '+17.8pp');
assertEq('compact one-move line states a tie once',
  compactRiskLines.find((line) => line.label === 'One-move life (model)').value,
  'tied at 0.667');
// The risk line's tie is the saved active-rules verdict where one is saved:
// a gap below any decimal tolerance still shows, and an older guess with no
// saved verdict reads its decimals.
const nearTieRisk = (evidence) => actionEvaluationLines({ ...higherRisk, result: 'continued',
  evidence: { chosenRisk: 0.25 + 1e-13, bestRisk: 0.25, actualRisk: 0.25 + 1e-13, bestActualRisk: 0.25,
    ...evidence } }).find((line) => line.label === 'Immediate risk').value;
assertEq('a risk gap the exact verdict found shows however small',
  nearTieRisk({ bestActualRiskTaken: false }), '25.0% selected · 25.0% minimum · +0.0pp');
assertEq('a risk tie by the exact verdict reads as tied', nearTieRisk({ bestActualRiskTaken: true }),
  '25.0% selected · 25.0% minimum · tied');
assertEq('an older guess reads its risk decimals', nearTieRisk({}), '25.0% selected · 25.0% minimum · tied');
// A tie is the saved verdict, not a closeness of the stored decimals: a
// guess the exact counts judged below the best shows its gap even where the
// decimals round to the same value.
assertEq('a gap the verdict found shows however small',
  actionEvaluationLines({ ...lowerModeledLife, evidence: { expectedLife: 0.6, bestExpectedLife: 0.6 + 1e-12 } })
    .find((line) => line.label === 'One-move life (model)').value,
  '0.600 selected · 0.600 best · gap 0.000');
assertEq('a gap the verdict found files as life maximization however small',
  actionEvaluationCategory({ ...lowerModeledLife, evidence: { expectedLife: 0.6, bestExpectedLife: 0.6 + 1e-12 } }),
  'lifeMaximization');
assertEq('positioned report leaves alternative count to its legend',
  compactRiskLines.some((line) => line.label === 'Alternatives'), false);

// A survived non-optimal guess taken before the board opened up is its
// own lower-priority category with player-facing wording; the same
// evidence mid-game stays ordinary game risk, and a fatal early guess is
// still the fatal action.
const earlyGuess = {
  version: ACTION_EVALUATION_VERSION,
  action: 'reveal',
  result: 'continued',
  mistakes: ['chose-higher-risk'],
  evidence: { chosenRisk: 0.5, bestRisk: 0.15, actualRisk: 0.5,
    bestActualRisk: 0.15, boardProgress: 4 / 216 },
};
assertEq('early non-optimal guess has its own category',
  actionEvaluationCategory(earlyGuess), 'earlyGuess');
assertEq('early guess label uses player-facing wording',
  actionEvaluationLabel(earlyGuess), 'made a non-optimal early-game guess');
assertContains('early guess text names the routine opening gamble',
  actionEvaluationText(earlyGuess), 'early-game guess');
assertContains('early guess fact line shows board progress',
  actionEvaluationLines(earlyGuess)
    .find((line) => line.label === 'Early game').value,
  '2% of the board');
assertEq('the same guess mid-game stays game risk',
  actionEvaluationCategory({ ...earlyGuess,
    evidence: { ...earlyGuess.evidence, boardProgress: 0.5 } }), 'gameRisk');
assertEq('progress derives from the saved position when unstored',
  actionEvaluationCategory({ ...earlyGuess,
    evidence: { chosenRisk: 0.5, bestRisk: 0.15,
      actualRisk: 0.5, bestActualRisk: 0.15 },
    position: { width: 16, height: 16, mines: 40,
      cells: '11' + '.'.repeat(14) + '31' + '.'.repeat(238) },
  }), 'earlyGuess');
assertEq('unmeasurable progress stays game risk',
  actionEvaluationCategory({ ...earlyGuess,
    evidence: { chosenRisk: 0.5, bestRisk: 0.15,
      actualRisk: 0.5, bestActualRisk: 0.15 } }), 'gameRisk');
assertEq('a fatal early guess is still the fatal action',
  actionEvaluationCategory({ ...earlyGuess, result: 'death' }), 'gameLoss');
assertEq('risk scope includes early-game guesses',
  reportScopeAllows('risk', 'earlyGuess'), true);
assertEq('fatal scope excludes early-game guesses',
  reportScopeAllows('fatal', 'earlyGuess'), false);
assertEq('early guesses count in the category summary',
  actionCategorySummary([earlyGuess]).counts.earlyGuess, 1);
assertEq('early guesses stay out of the excess-risk magnitude',
  actionCategorySummary([earlyGuess]).excessRisk, 0);

// A forced-guess death before the board opened up is the mode's routine
// entry fee: one calm fatal status of its own, whatever the risk rank
// was. Guessing past a proven-safe move stays its own status at any
// stage, and mid-game deaths keep their rank-specific statuses.
const earlyDeath = { ...earlyGuess, result: 'death' };
assertEq('a fatal early guess files as its own routine status',
  fatalActionStatusKind(earlyDeath), 'guess-early');
assertEq('early-guess death label is calm',
  actionEvaluationLabel(earlyDeath), 'died on an early-game guess');
assertEq('the loss kind shares the early-death status',
  lossKindOf(earlyDeath), 'guess-early');
assertContains('early-guess death text names the routine gamble',
  actionEvaluationText(earlyDeath), 'early-game guess');
assertEq('a mid-game higher-risk death keeps its status',
  fatalActionStatusKind({ ...earlyDeath,
    evidence: { ...earlyDeath.evidence, boardProgress: 0.5 } }),
  'guess-higher');
assertEq('guessing past a safe move stays guess-safe even early',
  fatalActionStatusKind({ ...earlyDeath,
    evidence: { ...earlyDeath.evidence, safeAvailable: true } }),
  'guess-safe');

const cropped = evaluationCropBounds({
  width: 30,
  height: 16,
  cells: '1' + '.'.repeat(479),
}, {
  selected: [1],
  alternatives: [{ kind: 'lower-risk-reveal',
    cells: Array.from({ length: 252 }, (_, i) => i + 2).join(',') }],
});
assertEq('uniform covered remainder is cropped', cropped.cropped, true);
assertEq('crop keeps two cells of nearby context',
  [cropped.rowFrom, cropped.rowTo, cropped.colFrom, cropped.colTo].join(','),
  '0,2,0,3');

const bestRiskDeath = {
  version: ACTION_EVALUATION_VERSION,
  action: 'reveal',
  result: 'death',
  mistakes: [],
  evidence: { chosenRisk: 0.25, bestRisk: 0.25, safeAvailable: false },
  alternatives: [],
};
assertEq('best-risk forced death ending', evaluationEndingKind(bestRiskDeath), 'angel');
assertEq('fatal label says minimum-risk choice still lost',
  actionEvaluationLabel(bestRiskDeath),
  'died despite choosing a minimum-risk forced guess');
assertContains('best-risk death is explained', actionEvaluationText(bestRiskDeath), 'lowest measured');

const guardianAngelSafeDeath = { ...bestRiskDeath,
  evidence: { ...bestRiskDeath.evidence, actualRisk: 0.25, bestActualRisk: 0, bestActualRiskTaken: false } };
assertEq('a death past an entry Guardian Angel made safe is needless',
  evaluationEndingKind(guardianAngelSafeDeath), 'needless');
assertContains('and says so', actionEvaluationText(guardianAngelSafeDeath), 'Guardian Angel guaranteed a safe entry elsewhere');

const uncertainChordDeath = {
  version: ACTION_EVALUATION_VERSION,
  action: 'chord',
  result: 'death',
  mistakes: ['chord-wrong-flag-outcome'],
  evidence: { safeAvailable: false },
  alternatives: [],
};
assertEq('chord is input method, not a special fatal class',
  actionEvaluationLabel(uncertainChordDeath),
  'died from a forced guess (risk rank unmeasured)');
assertEq('modern chord derives forced ending line, not chord class',
  evaluationEndingKind(uncertainChordDeath), 'forced');
assertEq('chord with a safe alternative uses the same needless language',
  actionEvaluationLabel({
    ...uncertainChordDeath,
    evidence: { safeAvailable: true },
  }), 'died after guessing while a safe move was available');
assertEq('chord opening a proven mine uses the same proven-mine language',
  actionEvaluationLabel({
    ...uncertainChordDeath,
    evidence: { safeAvailable: false, openedProvenMines: [4] },
  }), 'opened a proven mine when a guess was required');
assertEq('modern proven-mine chord derives mine ending line',
  evaluationEndingKind({
    ...uncertainChordDeath,
    evidence: { safeAvailable: false, openedProvenMines: [4] },
  }), 'mine');
assertEq('legacy chord line survives only as provenance',
  evaluationEndingKind({
    ...uncertainChordDeath,
    legacy: { deathKind: 'chord' },
  }), 'chord');

// The session results classify losses through the same fatal-action
// status the report labels, so the two can never disagree.
for (const [evaluation, kind] of [
  [provenMineWithSafe, 'mine-safe'],
  [higherRisk, 'guess-higher'],
  [bestRiskDeath, 'guess-min'],
  [uncertainChordDeath, 'guess-unmeasured'],
  [{ ...uncertainChordDeath, evidence: { safeAvailable: true } }, 'guess-safe'],
  [{ ...uncertainChordDeath,
    evidence: { safeAvailable: false, openedProvenMines: [4] } }, 'mine-forced'],
]) {
  assertEq(`loss kind ${kind}`, lossKindOf(evaluation), kind);
  assertEq(`loss kind ${kind} carries the report's exact wording`,
    FATAL_STATUS_LABELS[kind], actionEvaluationLabel(evaluation));
}
assertEq('proof-or-die death with a safe move has its own loss kind',
  lossKindOf({
    version: ACTION_EVALUATION_VERSION,
    action: 'proof-open',
    result: 'death',
    mistakes: [],
    evidence: { safeAvailable: true },
  }), 'proof-safe');
assertEq('proof-or-die death without a safe move has its own loss kind',
  lossKindOf({
    version: ACTION_EVALUATION_VERSION,
    action: 'proof-open',
    result: 'death',
    mistakes: [],
    evidence: { safeAvailable: false },
  }), 'proof-forced');
assertEq('legacy verdict stays its own provenance loss kind',
  lossKindOf({
    ...uncertainChordDeath,
    legacy: { deathKind: 'angel' },
  }), 'angel');
assertEq('missing fatal evaluation is an unjudged loss',
  lossKindOf(undefined), 'other');
assertEq('legacy without a stored verdict is an unjudged loss',
  lossKindOf({
    ...uncertainChordDeath,
    legacy: { avoidable: true },
  }), 'other');

assertContains('legacy text admits evidence limit', actionEvaluationText({
  version: ACTION_EVALUATION_VERSION,
  action: 'unknown',
  result: 'death',
  mistakes: ['legacy-avoidable'],
  alternatives: [],
  legacy: { avoidable: true },
}), 'not store enough evidence');

const protectedGuess = {
  version: ACTION_EVALUATION_VERSION,
  action: 'reveal',
  result: 'continued',
  mistakes: ['chose-higher-risk'],
  evidence: {
    chosenRisk: 0.4, bestRisk: 0.2,
    actualRisk: 0, bestActualRisk: 0,
    guardianAngelProtected: true,
  },
};
assertEq('protected legacy risk tag becomes a note, not game risk',
  actionEvaluationCategory(protectedGuess), 'measurementNotes');

const timeLoss = {
  version: ACTION_EVALUATION_VERSION,
  action: 'flag-remove',
  result: 'continued',
  mistakes: ['removed-proven-mine-flag'],
  evidence: {},
};
assertEq('proven-mine unflag is time loss',
  actionEvaluationCategory(timeLoss), 'timeLoss');
const noOp = {
  version: ACTION_EVALUATION_VERSION,
  action: 'no-op',
  result: 'continued',
  mistakes: ['no-op-click'],
  evidence: { reason: 'left-clicked-flag' },
};
assertEq('no-progress click is time loss',
  actionEvaluationCategory(noOp), 'timeLoss');
assertContains('no-progress reason is explained',
  actionEvaluationText(noOp), 'flagged square');
const unusedCorrectFlag = {
  version: ACTION_EVALUATION_VERSION,
  action: 'flag-place',
  result: 'continued',
  mistakes: ['unused-correct-flag'],
  evidence: { unusedFlagEndedBy: 'game-ended' },
};
assertEq('unused correct mark is classified as time loss',
  actionEvaluationCategory(unusedCorrectFlag), 'timeLoss');
assertContains('unused correct mark explains the chord criterion',
  actionEvaluationText(unusedCorrectFlag), 'never contributed to a chord');
const likelyMisclick = {
  version: ACTION_EVALUATION_VERSION,
  action: 'reveal',
  result: 'death',
  mistakes: ['opened-unproven-with-safe-move',
    'likely-misclick-after-wrong-flag'],
  evidence: {
    likelyMisclick: { flagCell: 4, targetCell: 5, gapMs: 317 },
  },
};
assertEq('likely misclick inference does not replace fatal category',
  actionEvaluationCategory(likelyMisclick), 'gameLoss');
assertContains('likely misclick report carries the measured interval',
  actionEvaluationText(likelyMisclick), '317ms');
assertEq('accepted chords consume neighboring flag episodes',
  source.includes('markChordFlagUsage(index);'), true);
assertEq('a win classifies outstanding flag episodes, a loss closes them unclassified',
  source.includes('finishOpenFlagEpisodes(true);') && source.includes('finishOpenFlagEpisodes(false);'), true);
const noOpGroups = aggregateReportEntries([
  { evaluation: noOp, shown: noOp, category: 'timeLoss' },
  { evaluation: { ...noOp, actionNumber: 8 },
    shown: { ...noOp, actionNumber: 8 }, category: 'timeLoss' },
  { evaluation: { ...noOp, evidence: { reason: 'chord-unavailable' } },
    shown: { ...noOp, evidence: { reason: 'chord-unavailable' } },
    category: 'timeLoss' },
]);
assertEq('identical positionless actions aggregate', noOpGroups.length, 2);
assertEq('aggregate carries the repeated count', noOpGroups[0].count, 2);
assertEq('aggregate title is a count, not action numbers',
  aggregateReportTitle(noOpGroups[0]), 'Left-clicks on flagged squares: 2');
const withReason = (reason, actionNumber) => {
  const evaluation = { ...noOp, actionNumber, evidence: { reason } };
  return { evaluation, shown: evaluation, category: 'timeLoss' };
};
const chordGroups = aggregateReportEntries([
  withReason('chord-short-of-flags', 3), withReason('chord-short-of-flags', 5),
  withReason('chord-nothing-to-open', 6), withReason('chord-unavailable', 7),
]);
assertEq('each chord reason counts on its own line; old records keep their label',
  chordGroups.map(aggregateReportTitle).join(' | '),
  'Chord clicks on numbers still short of flags: 2 | Clicks on finished numbers: 1 | Unsatisfied chord clicks: 1');

const flaggedSafe = {
  version: ACTION_EVALUATION_VERSION,
  action: 'flag-place',
  actionNumber: 4,
  result: 'continued',
  mistakes: ['flagged-proven-safe'],
  evidence: { knowledge: 'proven-safe' },
  position: { width: 2, height: 2, cells: '....' },
};
const flaggedSafeGroups = aggregateReportEntries([
  { evaluation: flaggedSafe, shown: flaggedSafe, category: 'timeLoss' },
  {
    evaluation: { ...flaggedSafe, actionNumber: 7 },
    shown: { ...flaggedSafe, actionNumber: 7 },
    category: 'timeLoss',
  },
]);
assertEq('positioned proven-safe flags aggregate', flaggedSafeGroups.length, 1);
assertEq('proven-safe flag aggregate retains each instance',
  flaggedSafeGroups[0].instances.length, 2);
assertEq('proven-safe flag aggregate has a simple count title',
  aggregateReportTitle(flaggedSafeGroups[0]), 'Proven-safe squares flagged: 2');

const lowerDangerRisk = {
  version: ACTION_EVALUATION_VERSION,
  action: 'reveal',
  actionNumber: 3,
  result: 'continued',
  mistakes: ['chose-higher-risk'],
  evidence: { actualRisk: 0.4, bestActualRisk: 0 },
};
const higherDangerRisk = {
  ...lowerDangerRisk,
  actionNumber: 9,
  evidence: { actualRisk: 0.6, bestActualRisk: 0.5 },
};
const orderedWinEntries = orderReportEntries([
  { evaluation: timeLoss, shown: timeLoss, category: 'timeLoss', count: 1 },
  { evaluation: lowerModeledLife, shown: lowerModeledLife,
    category: 'lifeMaximization', count: 1 },
  { evaluation: lowerDangerRisk, shown: lowerDangerRisk,
    category: 'gameRisk', count: 1 },
  { evaluation: higherDangerRisk, shown: higherDangerRisk,
    category: 'gameRisk', count: 1 },
]);
assertEq('winning report still puts survived risks first',
  orderedWinEntries.map((entry) => entry.category).join(','),
  'gameRisk,gameRisk,timeLoss,lifeMaximization');
assertEq('highest selected death risk comes first within game risk',
  orderedWinEntries[0].evaluation.actionNumber, 9);

const note = {
  version: ACTION_EVALUATION_VERSION,
  action: 'unknown',
  result: 'continued',
  mistakes: ['legacy-avoidable'],
  evidence: {},
  legacy: { avoidable: true },
};
assertEq('legacy uncertainty is a measurement note',
  actionEvaluationCategory(note), 'measurementNotes');

const future = {
  version: 'action-evaluation-v99',
  action: 'future-action',
  result: 'continued',
  mistakes: { futureShape: true },
};
assertEq('unknown future version is preserved as a measurement note',
  actionEvaluationCategory(future), 'measurementNotes');
assertContains('unknown future version is not interpreted',
  actionEvaluationText(future), 'cannot interpret it safely');

const summary = actionCategorySummary([
  unnecessaryGuess, lowerModeledLife, timeLoss, noOp, note, future, higherRisk,
]);
assertEq('summary counts fatal once', summary.counts.gameLoss, 1);
assertEq('summary counts risk once', summary.counts.gameRisk, 1);
assertEq('summary counts both time-loss actions', summary.counts.timeLoss, 2);
assertEq('summary counts life once', summary.counts.lifeMaximization, 1);
assertEq('summary counts both legacy and future notes',
  summary.counts.measurementNotes, 2);
assertEq('summary quantifies survived excess risk',
  Number(summary.excessRisk.toFixed(3)), 0.2);
assertEq('summary quantifies modeled-life gap',
  Number(summary.modeledLifeGap.toFixed(3)), 0.2);

// The Guardian Angel post-game chip, stats row, and recap: one shared wording
// ("intervened once/twice/N times to keep you safe"), strictly in the player's
// point of view — no "actual" mine reality is ever revealed.
assertEq('chip text once', guardianAngelChipText(1),
  'your Guardian Angel intervened once to keep you safe');
assertEq('chip text twice', guardianAngelChipText(2),
  'your Guardian Angel intervened twice to keep you safe');
assertEq('chip text 3+ times', guardianAngelChipText(3),
  'your Guardian Angel intervened 3 times to keep you safe');
assertContains('chip tooltip cites Guardian Angel',
  GUARDIAN_ANGEL_CHIP_TITLE, 'Guardian Angel');
assertEq('stats table label names Guardian Angel interventions',
  GUARDIAN_ANGEL_STATS_LABEL, 'Guardian Angel interventions');
assertContains('recap cites Guardian Angel',
  guardianAngelRecapText(2), 'Guardian Angel');
assertContains('recap once', guardianAngelRecapText(1), 'intervened once to keep you safe');
assertContains('recap twice', guardianAngelRecapText(2), 'intervened twice to keep you safe');
assertContains('recap 3+ times', guardianAngelRecapText(3), 'intervened 3 times to keep you safe');
assertEq('recap never reveals mine reality',
  /redraw|moved|already clear|mined/.test(guardianAngelRecapText(3)), false);
assertEq('chip never reveals mine reality',
  /redraw|moved|already clear|mined/.test(guardianAngelChipText(3) + ' ' + GUARDIAN_ANGEL_CHIP_TITLE), false);
const seaDetail = { type: 'sea', squareCount: 5, mineCount: 2, clearWays: 3, totalWays: 5 };
assertEq('event detail names a 50/50 plainly',
  guardianAngelEventDetail({ type: 'cardinality', squareCount: 2, mineCount: 1, clearWays: 1, totalWays: 2 }, 0),
  '#1: a 50/50 \u2014 kept safe by Guardian Angel.');
assertContains('event detail names a chain of 50/50s',
  guardianAngelEventDetail({ type: 'complement', squareCount: 6, mineCount: 3, clearWays: 1, totalWays: 2 }, 1),
  'a chain of 50/50s over 6 squares');
assertContains('event detail counts mines among squares',
  guardianAngelEventDetail({ type: 'cardinality', squareCount: 3, mineCount: 1, clearWays: 2, totalWays: 3 }, 0),
  '1 mine among 3 squares (2 in 3 safe)');
assertContains('event detail names the untouched squares',
  guardianAngelEventDetail(seaDetail, 0),
  '2 mines among the last 5 squares no number touches (3 in 5 safe)');
assertContains('event detail attributes safety to Guardian Angel',
  guardianAngelEventDetail({ type: 'complement', squareCount: 2, mineCount: 1, clearWays: 1, totalWays: 2 }, 1),
  'kept safe by Guardian Angel');
assertEq('event detail never reveals mine reality',
  /redraw|moved|already clear|mined/.test(guardianAngelEventDetail(seaDetail, 0)),
  false);
// Shared positionProofs certifies a protected guess position only once across
// Odds.scoreGuess and guardianAngelDetailOf (zero redundant certification).
{
  const position = { width: 2, height: 2, mines: 1, cells: '1.1.' };
  const evaluation = {
    version: ACTION_EVALUATION_VERSION, action: 'reveal', actionNumber: 2, atMs: 1000,
    selected: [1], result: 'continued', mistakes: [], alternatives: [], choices: [],
    evidence: { playMode: 'standard', boardProgress: 0.67, firstReveal: false, startedGame: false },
    position,
  };
  let certifyCalls = 0;
  const origCertify = GuardianAngel.certifyEntries;
  GuardianAngel.certifyEntries = (...args) => { certifyCalls++; return origCertify(...args); };
  const proofs = DuringGame.positionProofs();
  const judged = completeGameEvaluations({
    events: [{ kind: 'decision', evaluation }],
    guardianAngelEnabled: true,
    guessLedger: true,
  }, proofs);
  const cachedCert = proofs.certificateOf(position, 1);
  GuardianAngel.certifyEntries = origCertify;
  assertEq('protected guess records one Guardian Angel detail', judged.guardianAngelDetails.length, 1);
  assertEq('protected guess certifies its position only once across odds, recap detail, and cache lookup',
    certifyCalls, 1);
  assertEq('cached certificate matches detail', cachedCert !== null && cachedCert.cells.length, 2);
}

// Loss types refine the fatal status with facts from the saved position.
// The positions are real: fatalProofTiers runs the solver on them.
const fatalReveal = (cell, position, evidence, mistakes, extra = {}) => {
  const evaluation = {
    version: ACTION_EVALUATION_VERSION, action: 'reveal', actionNumber: 9, atMs: 5000,
    result: 'death', selected: [cell], mistakes, evidence: { ...evidence }, alternatives: [],
    position, ...extra,
  };
  Object.assign(evaluation.evidence, fatalProofTiers(evaluation));
  return evaluation;
};
const provenMine = ['opened-proven-mine'];
// 1 x 3, one mine: the 1 on the left proves its neighbor mined; only the
// mine total proves the far square safe.
const countingMine = fatalReveal(1, { width: 3, height: 1, mines: 1, cells: '1..' },
  { safeAvailable: true }, [...provenMine, 'ignored-safe-move']);
assertEq('counting tier stored for the opened mine', countingMine.evidence.mineProofTier, 'counting');
assertEq('whole-board tier stored for the safe square', countingMine.evidence.safeProofTier, 'whole-board');
assertEq('a counting-proven mine is its own loss type', lossTypeOf(countingMine), 'mine-counting');
assertEq('loss type label names the proof',
  actionEvaluationLabel(countingMine), 'opened a mine that counting single numbers proved');
assertEq('certainty line names the tier',
  actionEvaluationLines(countingMine).find((line) => line.label === 'Certainty').value,
  'selected square was proven mined by counting single numbers');
assertEq('safe alternative line names the tier',
  actionEvaluationLines(countingMine).find((line) => line.label === 'Safe alternative').value,
  'a square was proven safe by only whole-board reasoning');
assertEq('stored tiers are not measured again', JSON.stringify(fatalProofTiers(countingMine)), '{}');
// 4 x 2 with 1-2-1-1 along the top: no single number settles anything, but
// subtracting overlapping numbers proves square 6 mined and 5 and 7 safe.
const overlapMine = fatalReveal(6, { width: 4, height: 2, mines: 2, cells: '1211....' },
{ safeAvailable: true }, [...provenMine, 'ignored-safe-move']);
assertEq('overlap tier for the mine', overlapMine.evidence.mineProofTier, 'overlap');
assertEq('overlap tier for the safe square', overlapMine.evidence.safeProofTier, 'overlap');
assertEq('an overlap-proven mine', lossTypeOf(overlapMine), 'mine-overlap');
// 1 x 3, one mine, a 0 on the left: counting proves the middle safe; only
// the mine total proves the far square mined.
const wholeBoardMine = fatalReveal(2, { width: 3, height: 1, mines: 1, cells: '0..' },
  { safeAvailable: true }, [...provenMine, 'ignored-safe-move']);
assertEq('whole-board tier for the mine', wholeBoardMine.evidence.mineProofTier, 'whole-board');
assertEq('counting tier for the safe square', wholeBoardMine.evidence.safeProofTier, 'counting');
assertEq('a whole-board-proven mine', lossTypeOf(wholeBoardMine), 'mine-whole-board');
// The same top row over a third row no number touches: one mine hides in
// that row, so opening any of its squares there was a 1-in-4 guess.
const needless = fatalReveal(9, { width: 4, height: 3, mines: 3, cells: '1211........' },
{ safeAvailable: true, chosenRisk: 0.25, bestRisk: 0 }, ['opened-unproven-with-safe-move']);
assertEq('a needless guess carries the safe square tier only',
  [needless.evidence.mineProofTier, needless.evidence.safeProofTier].join(','), ',overlap');
assertEq('a needless guess graded by the safe square tier', lossTypeOf(needless), 'guess-safe-overlap');
assertEq('the loss kind is the same loss type', lossKindOf(needless), 'guess-safe-overlap');
const guardianAngelOnly = fatalReveal(2, { width: 3, height: 1, mines: 1, cells: '...' },
  { safeAvailable: false, chosenRisk: 1 / 3, bestRisk: 1 / 3, actualRisk: 1 / 3, bestActualRisk: 0 }, []);
assertEq('a guess past a Guardian Angel safe entry', lossTypeOf(guardianAngelOnly), 'guess-safe-guardian-angel');
// A 1 already carrying its flag declares its other neighbors safe, so
// opening a mine beside it proves the flag wrong, whatever the odds said.
const flagSatisfied = fatalReveal(2, { width: 3, height: 1, mines: 1, cells: 'F1.' },
  { safeAvailable: false, chosenRisk: 0.5, bestRisk: 0.5 }, []);
assertEq('a reveal beside a flag-satisfied number is a wrong flag', lossTypeOf(flagSatisfied), 'flag-wrong');
assertEq('the wrong flag is explained',
  fatalEvidenceLines(flagSatisfied, []).find((line) => line.label === 'Wrong flag').value,
  'a number beside this square already had all its flags, so one of them was on a safe square');
const positionedChord = { ...uncertainChordDeath, triggerCell: 1, selected: [2],
  position: { width: 3, height: 1, mines: 1, cells: 'F1.' } };
assertEq('every positioned chord death is a wrong flag', lossTypeOf(positionedChord), 'flag-wrong');
assertEq('a chord death without a saved position keeps its status',
  lossTypeOf(uncertainChordDeath), 'guess-unmeasured');
assertEq('a Proof-or-die chord over unproven squares is a rule death',
  lossTypeOf({ ...positionedChord, evidence: { playMode: 'proof-or-die', safeAvailable: true } }),
  'proof-safe');
const higherAt = (lowerCell) => fatalReveal(0, { width: 10, height: 10, mines: 20,
  cells: '.'.repeat(55) + '1' + '.'.repeat(44) },
{ chosenRisk: 0.3, bestRisk: 0.1, safeAvailable: false, boardProgress: 0.5 }, ['chose-higher-risk'],
  { alternatives: [{ kind: 'lower-risk-reveal', cells: String(lowerCell) }] });
assertEq('a lowest-risk square 2 away is near', lossTypeOf(higherAt(22)), 'guess-higher-near');
assertEq('a lowest-risk square 3 away is far', lossTypeOf(higherAt(3)), 'guess-higher-far');
assertEq('the distance is stated',
  fatalEvidenceLines(higherAt(3), []).find((line) => line.label === 'Lowest-risk square').value,
  '3 squares away');
assertEq('a higher-risk guess without a lower-risk alternative keeps its status',
  lossTypeOf({ ...higherAt(3), alternatives: [] }), 'guess-higher');
{
  let thrown = null;
  try {
    lossTypeOf({ ...countingMine, evidence: { safeAvailable: true } });
  } catch (err) {
    thrown = err.message;
  }
  assertEq('a positioned proven mine without its stored tier fails loudly', thrown,
    'positioned fatal action has no stored proof tier (got undefined)');
}

// The wrong-button slip: a left click on a proven mine under a second after
// a chord on the number beside it failed for lack of flags.
const shortChord = (atMs, numberCell) => ({
  version: ACTION_EVALUATION_VERSION, action: 'no-op', actionNumber: 8, atMs, result: 'continued',
  selected: [numberCell], mistakes: ['no-op-click'], evidence: { reason: 'chord-short-of-flags' },
});
assertEq('a mine clicked 999ms after a short chord beside it is a likely misclick',
  likelyMisclickReasonsOf(countingMine, [shortChord(4001, 0), countingMine]).join(), 'wrong-button');
assertEq('exactly 1000ms does not qualify',
  likelyMisclickReasonsOf(countingMine, [shortChord(4000, 0), countingMine]).join(), '');
assertEq('the chord must be on a number beside the mine',
  likelyMisclickReasonsOf(wholeBoardMine, [shortChord(4700, 0), wholeBoardMine]).join(), '');
assertEq('a guess is never a wrong-button slip',
  likelyMisclickReasonsOf(needless, [shortChord(4700, 0), needless]).join(), '');
assertEq('the chord must be the action just before',
  likelyMisclickReasonsOf({ ...countingMine, actionNumber: 10 }, [shortChord(4700, 0)]).join(), '');
assertEq('the slip is explained with its interval',
  fatalEvidenceLines(countingMine, [shortChord(4700, 0)]).find((line) => line.label === 'Likely misclick').value,
  'left-clicked this proven mine 300ms after a chord on the number beside it failed for lack of flags');
assertEq('the captured wrong-flag tag is the other reason',
  likelyMisclickReasonsOf({ ...countingMine, mistakes: [...countingMine.mistakes, 'likely-misclick-after-wrong-flag'] },
    []).join(), 'wrong-flag');

// Every loss type and win type has its row in the session results tree, an
// early-game guess death split there by its risk rank, and no row twice.
{
  const treeStart = source.indexOf('const SESSION_RESULT_TREE = [');
  const tree = vm.runInThisContext('(' + source.slice(source.indexOf('[', treeStart),
    source.indexOf('\n];', treeStart) + 2) + ')');
  const leaves = [];
  const collect = (nodes) => nodes.forEach((node) => (node.children ? collect(node.children) : leaves.push(node.kind)));
  collect(tree);
  const kinds = [...Object.keys(LOSS_TYPE_LABELS).filter((kind) => kind !== 'guess-early'),
    'guess-early-min', 'guess-early-higher', 'guess-early-unmeasured', 'guess-min-best', 'guess-min-unrated',
    'survived-guess-safe', 'survived-guess-higher',
    ...Object.keys(DEATH_KIND_LABELS), 'other', ...Object.keys(WIN_TYPE_LABELS)];
  assertEq('every result kind has a session results row', kinds.filter((kind) => !leaves.includes(kind)).join(), '');
  assertEq('no session results row repeats a kind', new Set(leaves).size, leaves.length);
  assertEq('every likely-misclick reason has summary wording',
    Object.keys(LIKELY_MISCLICK_REASON_LABELS).join(), 'wrong-flag,wrong-button');
}

// Win types: the worst survived guess names the win. Tags on the saved
// evaluations outrank the guess ledger; legacy evidence trusts only a
// ledger that counted no guess.
{
  const survived = (mistakes, boardProgress) => ({
    version: ACTION_EVALUATION_VERSION, action: 'reveal', actionNumber: 5, atMs: 3000,
    result: 'continued', selected: [4], mistakes, alternatives: [], evidence: { boardProgress },
  });
  const win = (actionEvaluations, extra = {}) => ({
    outcome: 'win', playMode: 'standard', actionEvaluations, ...extra });
  assertEq('a ledger with no guess is a win without guessing', winTypeOf(win([], { guesses: 0 })), 'win-no-guess');
  assertEq('untagged guesses of a ledger without exact one-move lives were lowest-risk, their one-move choices unrated',
    winTypeOf(win([], { guesses: 3, guessPerfect: 3, oddsVersion: 'guess-ledger-v2' })), 'win-guess-min-unrated');
  const exact = [...EXACT_ONE_MOVE_LEDGERS][0];
  assertEq('every guess the best one-move choice',
    winTypeOf(win([], { guesses: 3, guessPerfect: 3, oddsVersion: exact })), 'win-guess-min-best');
  assertEq('not every guess the best one-move choice',
    winTypeOf(win([], { guesses: 3, guessPerfect: 2, oddsVersion: exact })), 'win-guess-min');
  assertEq('without tags or a ledger the guesses are unmeasured', winTypeOf(win([])), 'win-unmeasured');
  assertEq('a higher-risk guess mid-game', winTypeOf(win([survived(['chose-higher-risk'], 0.5)], { guesses: 2 })),
    'win-guess-higher');
  assertEq('a higher-risk guess before the board opened up files apart',
    winTypeOf(win([survived(['chose-higher-risk'], 0.05)], { guesses: 2 })), 'win-guess-early');
  assertEq('a mid-game higher-risk guess outranks an early one', winTypeOf(win([
    survived(['chose-higher-risk'], 0.05), survived(['chose-higher-risk'], 0.5)])), 'win-guess-higher');
  assertEq('a guess past a proven-safe square is the worst', winTypeOf(win([
    survived(['chose-higher-risk'], 0.5), survived(['guessed-with-safe-move'], 0.6)])), 'win-guess-safe');
  assertEq('an unmeasured unproven open past a safe move is the same kind',
    winTypeOf(win([survived(['opened-unproven-with-safe-move'], 0.6)])), 'win-guess-safe');
  assertEq('time-loss tags never make a guess',
    winTypeOf(win([survived(['no-op-click'], 0.5)], { guesses: 0 })), 'win-no-guess');
  const coverage = { version: ACTION_EVALUATION_VERSION, action: 'history-coverage', result: 'continued',
    mistakes: [], legacy: { source: 'pre-action-evaluation-coverage' } };
  assertEq('a legacy win with a no-guess ledger', winTypeOf(win([coverage], { guesses: 0 })), 'win-no-guess');
  assertEq('a legacy win with guesses stays unmeasured', winTypeOf(win([coverage], { guesses: 2 })), 'win-unmeasured');
  assertEq('a Proof-or-die win never guessed', winTypeOf(win([], { playMode: 'proof-or-die' })), 'win-no-guess');
  assertEq('win types list from cleanest to worst, then unmeasured', Object.keys(WIN_TYPE_LABELS).join(),
    'win-no-guess,win-guess-min-best,win-guess-min,win-guess-min-unrated,win-guess-early,win-guess-higher,'
      + 'win-guess-safe,win-unmeasured');
}

// Session result kinds: a game files under its worst offense. An opening
// guess death splits by risk rank; a loss that survived a worse guess than
// its fatal click files under that guess; an equal or worse fatal click
// keeps its own kind.
{
  const survived = (mistakes, boardProgress) => ({
    version: ACTION_EVALUATION_VERSION, action: 'reveal', actionNumber: 5, atMs: 3000,
    result: 'continued', selected: [4], mistakes, alternatives: [], evidence: { boardProgress },
  });
  const loss = (...actionEvaluations) => ({ outcome: 'loss', actionEvaluations });
  const forcedDeath = (risk, bestRisk, boardProgress) => ({
    version: ACTION_EVALUATION_VERSION, action: 'reveal', result: 'death',
    mistakes: risk > bestRisk ? ['chose-higher-risk'] : [],
    evidence: { chosenRisk: risk, bestRisk, actualRisk: risk, bestActualRisk: bestRisk, boardProgress },
  });
  const earlyMin = forcedDeath(0.15, 0.15, 4 / 216);
  const midMin = forcedDeath(0.15, 0.15, 0.5);
  const earlyUnmeasured = { version: ACTION_EVALUATION_VERSION, action: 'reveal', result: 'death',
    mistakes: [], evidence: { boardProgress: 4 / 216 } };
  assertEq('a riskier opening guess death files with the riskier guesses',
    sessionResultKind(loss(earlyDeath)), 'guess-early-higher');
  assertEq('a lowest-risk opening guess death took no avoidable risk',
    sessionResultKind(loss(earlyMin)), 'guess-early-min');
  assertEq('an opening guess death without measured risk',
    sessionResultKind(loss(earlyUnmeasured)), 'guess-early-unmeasured');
  assertEq('a lowest-risk death after the opening, one-move choices unrated without an exact ledger',
    sessionResultKind(loss(midMin)), 'guess-min-unrated');
  const exact = [...EXACT_ONE_MOVE_LEDGERS][0];
  assertEq('a lowest-risk death with every guess the best one-move choice',
    sessionResultKind({ ...loss(midMin), guesses: 2, guessPerfect: 2, oddsVersion: exact }), 'guess-min-best');
  assertEq('a lowest-risk death with a guess not the best one-move choice',
    sessionResultKind({ ...loss(midMin), guesses: 2, guessPerfect: 1, oddsVersion: exact }), 'guess-min');
  assertEq('a survived guess past a safe square outranks a lowest-risk death',
    sessionResultKind(loss(survived(['guessed-with-safe-move'], 0.4), midMin)), 'survived-guess-safe');
  assertEq('a survived riskier opening guess outranks a lowest-risk death',
    sessionResultKind(loss(survived(['chose-higher-risk'], 0.05), earlyMin)), 'survived-guess-higher');
  assertEq('a survived riskier guess outranks a death of unmeasured risk',
    sessionResultKind(loss(survived(['chose-higher-risk'], 0.5), earlyUnmeasured)), 'survived-guess-higher');
  assertEq('an equally bad fatal click keeps its own kind',
    sessionResultKind(loss(survived(['chose-higher-risk'], 0.5), earlyDeath)), 'guess-early-higher');
  assertEq('a fatal guess past a safe square keeps its proof tier',
    sessionResultKind(loss(survived(['guessed-with-safe-move'], 0.4), needless)), 'guess-safe-overlap');
  assertEq('a proven mine is the worst offense whatever was survived',
    sessionResultKind(loss(survived(['guessed-with-safe-move'], 0.4), countingMine)), 'mine-counting');
  assertEq('time-loss tags are no offense against the risk ladder',
    sessionResultKind(loss(survived(['no-op-click'], 0.4), midMin)), 'guess-min-unrated');
  assertEq('a loss without evidence stays unjudged', sessionResultKind(loss()), 'other');
  assertEq('a win is its win type', sessionResultKind({ outcome: 'win', playMode: 'standard', guesses: 2,
    actionEvaluations: [survived(['chose-higher-risk'], 0.05)] }), 'win-guess-early');
}

// The game-end judge on a Beginner position from play (2026-11-03), 7
// layouts. Square 16 is the safest, 1 in 7; square 17, 2 in 7, ties it for
// the best one-move life, 4 in 7. A riskier square that ties the best
// one-move life is still riskier than necessary: one-move life looks one
// move ahead, and here perfect play wins 3 of the 7 layouts after 16 but 2
// after 17 (Odds.winChances), so the safer square was the better move.
{
  const cells = '000001...' + '111012...' + '1.101.3..' + '111012.21' + '000012210'
    + '01111.100' + '12.111100' + '.31100000' + '.20000000';
  const judged = (square) => {
    const evaluation = { version: ACTION_EVALUATION_VERSION, action: 'reveal', actionNumber: 9, atMs: 9000,
      selected: [square], result: 'continued', mistakes: [], alternatives: [], choices: [],
      evidence: { playMode: 'standard', boardProgress: 0.8, firstReveal: false, startedGame: false },
      position: { width: 9, height: 9, mines: 10, cells } };
    const result = completeGameEvaluations({ events: [{ kind: 'decision', evaluation }], guardianAngelEnabled: false,
      guessLedger: true }, DuringGame.positionProofs());
    return { evaluation, result };
  };
  const riskier = judged(17);
  assertEq('the riskier square is riskier than necessary', riskier.evaluation.mistakes.join(), 'chose-higher-risk');
  assertEq('the lower-risk square is its alternative',
    riskier.evaluation.alternatives.map((alternative) => alternative.kind + ' ' + alternative.cells).join(),
    'lower-risk-reveal 16');
  assertEq('its saved verdict is exact', riskier.evaluation.evidence.bestActualRiskTaken, false);
  assertEq('it tied the best one-move life', riskier.evaluation.evidence.expectedLife,
    riskier.evaluation.evidence.bestExpectedLife);
  assertEq('the ledger counts one guess, not at the lowest risk, the best one-move choice',
    JSON.stringify(riskier.result.ledger),
    JSON.stringify({ guesses: 1, guessIdealRisk: 0, guessNonideal: 1, guessPerfect: 1, lifeLost: 2 / 7,
      lifeNeedless: 1 / 7, oddsVersion: Odds.VERSION }));
  assertEq('the ledger version keeps exact one-move verdicts', EXACT_ONE_MOVE_LEDGERS.has(Odds.VERSION), true);
  const safest = judged(16);
  assertEq('the safest square took no avoidable risk', safest.evaluation.mistakes.join(), '');
  const view = positionView(safest.evaluation.position);
  const odds = Odds.analyzeView(view);
  const wins = (square) => Odds.winChances(view, odds, square);
  assertEq('perfect play wins 3 of 7 after the safest square', String(wins(16).chosenWins) + '/'
    + String(wins(16).layouts), '3/7');
  assertEq('and 2 of 7 after the riskier one', String(wins(17).chosenWins), '2');
}

// The game-end judge on an Intermediate position from play (2026-11-07):
// action 56 opened r7c15, which no number touches, while counting single
// numbers proved 14 squares safe. Of 22,140 layouts, 1,600 mine r7c15. Its
// one-move life is its survival, since a proven-safe square stays open
// after it; a proven-safe square's is 1. Below full scope the report drops
// that verdict from the headline, and from 2026-11-03 its One-move life line
// read the same copy and called this guess "tied at 0.928".
{
  const cells = '1121100000000000' + '1.2.211000000000' + '22212.1001110011' + '.100233212.1124.'
    + '.1001..2.2123...' + '.10012221101....' + '.100011111113...' + '.32111.11.112...'
    + '....21222122.3..' + '....301.101.4.32' + '....31211012.3.1' + '......1000011211'
    + '......2110000000' + '........11110000' + '...........31222' + '................';
  const evaluation = { version: ACTION_EVALUATION_VERSION, action: 'reveal', actionNumber: 56, atMs: 56000,
    selected: [6 * 16 + 14], result: 'continued', mistakes: [], alternatives: [], choices: [],
    evidence: { playMode: 'standard', boardProgress: 161 / 216, firstReveal: false, startedGame: false },
    position: { width: 16, height: 16, mines: 40, cells } };
  completeGameEvaluations({ events: [{ kind: 'decision', evaluation }], guardianAngelEnabled: false,
    guessLedger: true }, DuringGame.positionProofs());
  assertEq('a guess past proven-safe squares is below the best one-move life', evaluation.mistakes.join(),
    'guessed-with-safe-move,chose-lower-modeled-life');
  assertEq('the 14 proven-safe squares are the alternative',
    squareList(evaluation.alternatives.find((alternative) => alternative.kind === 'safe-reveal').cells).length, 14);
  assertEq('1,600 of 22,140 layouts mine the selected square', evaluation.evidence.chosenRisk, 1600 / 22140);
  assertEq('its one-move life is its survival', evaluation.evidence.expectedLife, 20540 / 22140);
  assertEq('a proven-safe square has the best one-move life', evaluation.evidence.bestExpectedLife, 1);
  assertEq('the One-move life line states the gap',
    actionEvaluationLines(evaluation).find((line) => line.label === 'One-move life (model)').value,
    '0.928 selected \u00b7 1.000 best \u00b7 gap 0.072');
  const start = source.indexOf('\nfunction buildVerdictBlocks(');
  const report = source.slice(start, source.indexOf('\n}\n', start) + 3);
  assertEq('every report block builds its labeled lines from the saved evaluation, not the scope\u2019s copy',
    start !== -1 && !/actionEvaluationLines\((instance\.)?shown\b/.test(report), true);
}

console.log(`game-end-evaluation: all ${checks} checks passed`);
