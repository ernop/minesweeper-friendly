'use strict';

const fs = require('fs');
const vm = require('vm');
const path = require('path');

const source = require('./game-source.js').source;
function runSection(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker);
  if (start < 0 || end < 0) throw new Error('section marker missing');
  vm.runInThisContext(source.slice(start, end));
}
globalThis.GuardianAngel = require(path.join(__dirname, '..', 'guardian-angel.js'));
runSection('//-------GAME-END EVALUATION: VERDICT',
  '//-------GAME-END EVALUATION: CAPTURE');
runSection('//-------ACTION EVALUATION: HISTORY NORMALIZATION (pure)',
  '//-------ACTION EVALUATION: HISTORY NORMALIZATION END');
runSection('//-------PLAY HISTORY: TRANSFER CLEANING (pure)-------',
  '//-------PLAY HISTORY: TRANSFER CLEANING END-------');

let checks = 0;
const pendingChecks = [];
function check(name, condition) {
  checks++;
  if (!condition) throw new Error(name);
}

const base = {
  endedAt: 1,
  outcome: 'loss',
  timeMs: 1000,
  boardChangingClicks: 3,
  playMode: 'standard',
};

{
  const modern = normalizeGameRecord({
    ...base,
    stupidDeath: true,
    deathKind: 'needless',
    deathRisk: 0.25,
    deathBestRisk: 0,
  });
  check('legacy record changed', modern.changed);
  check('one fatal action created', modern.record.actionEvaluations.length === 1);
  const fatal = modern.record.actionEvaluations[0];
  check('death kind becomes legacy provenance', fatal.legacy.deathKind === 'needless');
  check('selected risk retained', fatal.evidence.chosenRisk === 0.25);
  check('best risk retained', fatal.evidence.bestRisk === 0);
  check('needless mistake retained', fatal.mistakes.includes('guessed-with-safe-move'));
  check('legacy boolean removed', !('stupidDeath' in modern.record));
  check('legacy kind removed', !('deathKind' in modern.record));
  check('legacy risks removed',
    !('deathRisk' in modern.record) && !('deathBestRisk' in modern.record));
}

{
  const win = { ...base, outcome: 'win', actionEvaluations: [] };
  const modern = normalizeGameRecord({ ...win, flagsWithoutMultiCellChord: 4 });
  check('removed win measure deleted', modern.changed && !('flagsWithoutMultiCellChord' in modern.record));
  check('record without it unchanged', !normalizeGameRecord(win).changed);
  const plannedPairs = { ...win, fastclickGapMs: 142, fastclickGapVersion: 'planned-pairs-v1' };
  const kept = normalizeGameRecord(plannedPairs);
  check('fastclick gap with its version kept', !kept.changed && kept.record.fastclickGapMs === 142);
  const noPairs = { ...win, fastclickGapVersion: 'planned-pairs-v1' };
  check('version without a gap unchanged', !normalizeGameRecord(noPairs).changed);
}

{
  // A stored record under a retired field name (a database never upgraded
  // through the removed renames) stops loading instead of losing the field.
  for (const retired of [{ clicks: 3 }, { justiceEnabled: true },
    { actionEvaluations: [{ version: 'action-evaluation-v1', action: 'reveal', result: 'continued',
      mistakes: [], evidence: { justiceProtected: true } }] }]) {
    let message = '';
    try {
      normalizeGameRecord({ ...base, outcome: 'win', ...retired });
    } catch (error) {
      message = error.message;
    }
    check('retired name ' + Object.keys(retired)[0] + ' stops the load',
      message.startsWith('game record 1 uses field names this version no longer converts: '));
  }
}

{
  const modern = normalizeGameRecord({ ...base, stupidDeath: true });
  const fatal = modern.record.actionEvaluations[0];
  check('boolean-only source retained', fatal.legacy.source === 'avoidable-boolean-v1');
  check('boolean-only uncertainty explicit', fatal.mistakes.includes('legacy-avoidable'));
  check('boolean-only cannot invent kind', fatal.legacy.deathKind === undefined);
}

{
  const modern = normalizeGameRecord({
    ...base,
    outcome: 'win',
    stupidDeath: undefined,
  });
  check('old win becomes explicit coverage note',
    Array.isArray(modern.record.actionEvaluations)
      && modern.record.actionEvaluations.length === 1
      && modern.record.actionEvaluations[0].legacy.source
        === 'pre-action-evaluation-coverage');
  check('old win note is not invented as a mistake',
    modern.record.actionEvaluations[0].mistakes.length === 0
      && actionEvaluationCategory(modern.record.actionEvaluations[0])
        === 'measurementNotes');
}

{
  const evaluation = {
    version: ACTION_EVALUATION_VERSION,
    action: 'reveal',
    result: 'continued',
    mistakes: ['guessed-with-safe-move'],
    evidence: { chosenRisk: 0.2, bestRisk: 0 },
    alternatives: [],
  };
  const modern = normalizeGameRecord({ ...base, actionEvaluations: [evaluation] });
  check('modern record stays unchanged', modern.changed === false);
  check('modern evidence object retained',
    modern.record.actionEvaluations[0] === evaluation);
}

// A loss saved before its fatal reveal stored proof tiers gains them once
// from the saved position; loading it again changes nothing.
{
  const fatal = {
    version: ACTION_EVALUATION_VERSION,
    action: 'reveal',
    actionNumber: 3,
    atMs: 900,
    result: 'death',
    selected: [1],
    mistakes: ['opened-proven-mine', 'ignored-safe-move'],
    evidence: { safeAvailable: true },
    alternatives: [],
    position: { width: 3, height: 1, mines: 1, revealed: [[0, 1]], flagged: [] },
  };
  const first = normalizeGameRecord({ ...base, actionEvaluations: [fatal] });
  check('an untiered loss is upgraded and persisted', first.changed);
  const measured = first.record.actionEvaluations[0];
  check('the opened mine tier is stored', measured.evidence.mineProofTier === 'counting');
  check('the safe square tier is stored', measured.evidence.safeProofTier === 'whole-board');
  check('the loaded record is not mutated', fatal.evidence.mineProofTier === undefined);
  check('a tiered loss is left unchanged', normalizeGameRecord(first.record).changed === false);
}

// Boards and square lists saved before 2026-10-26 hold arrays: loading
// converts them to strings once, losslessly; a converted record loads
// unchanged, and a board no string can hold stops the load.
{
  const saved = {
    version: ACTION_EVALUATION_VERSION,
    action: 'reveal',
    actionNumber: 2,
    atMs: 500,
    result: 'continued',
    selected: [5],
    mistakes: ['chose-higher-risk'],
    evidence: { boardProgress: 0.25 },
    alternatives: [{ kind: 'lower-risk-reveal', cells: [6, 7], risk: 0.1 }],
    choices: [{ kind: 'minimum-risk-reveal', cells: [6, 7], risk: 0.1 }],
    position: { width: 4, height: 2, mines: 2, revealed: [[0, 1], [1, 2], [3, 0]], flagged: [2] },
  };
  const loaded = normalizeGameRecord({ ...base, outcome: 'win', actionEvaluations: [saved] });
  const converted = loaded.record.actionEvaluations[0];
  check('an array-format record is converted and persisted', loaded.changed);
  check('the board becomes one character per square', converted.position.cells === '12F0....');
  check('the board keeps its size and nothing else',
    JSON.stringify(Object.keys(converted.position)) === '["width","height","mines","cells"]'
      && converted.position.width === 4 && converted.position.height === 2 && converted.position.mines === 2);
  check('square lists become comma-joined squares',
    converted.alternatives[0].cells === '6,7' && converted.choices[0].cells === '6,7');
  check('list risks are kept', converted.alternatives[0].risk === 0.1 && converted.choices[0].risk === 0.1);
  check('the decoders read the converted board back exactly',
    JSON.stringify([...positionNumbers(converted.position)]) === '[[0,1],[1,2],[3,0]]'
      && JSON.stringify([...positionFlags(converted.position)]) === '[2]'
      && positionOpenCount(converted.position) === 3);
  check('the decoders read a square list back exactly',
    JSON.stringify(squareList(converted.alternatives[0].cells)) === '[6,7]');
  check('the saved record is not mutated', Array.isArray(saved.position.revealed));
  const again = normalizeGameRecord(loaded.record);
  check('a converted record loads unchanged',
    again.changed === false && again.record.actionEvaluations[0] === converted);
  let refused = false;
  try {
    normalizeGameRecord({ ...base, outcome: 'win',
      actionEvaluations: [{ ...saved, position: { ...saved.position, flagged: [0] } }] });
  } catch (error) {
    refused = /unconvertible flag/.test(error.message);
  }
  check('a square both open and flagged stops the load', refused);
}

{
  // Restoring a pre-v2 trace must send string-formatted events (trace.events)
  // to the reports worker, not the raw stored.events still holding revealed/flagged.
  const prefsSource = fs.readFileSync(path.join(__dirname, '..', 'preferences-game.js'), 'utf8');
  const restoreCall = prefsSource.match(/analysisTask\('reports',\s*'restore-trace',\s*\{[\s\S]*?\}\)\.then/);
  check('showSavedGame sends converted trace.events to restore-trace',
    restoreCall !== null && /\bevents:\s*trace\.events\b/.test(restoreCall[0]));
}

{
  // A game left waiting to be judged under a build from before capture
  // version 2, opened again only now, is judged at startup from its stored
  // trace: the worker gets its decisions with string boards, as a restored
  // old game's are. A pending game whose trace is missing stops startup
  // naming the game, never a bare property error.
  const read = (file) => fs.readFileSync(path.join(__dirname, '..', 'game', file), 'utf8');
  const completeSource = read('main.js').match(/async function completePendingGames\([\s\S]*?\n}\n/)[0];
  const convertSource = read('input-trace.js').match(/function stringFormatTraceEvents\([\s\S]*?\n}\n/)[0];
  const evaluation = {
    version: ACTION_EVALUATION_VERSION, action: 'reveal', actionNumber: 1, atMs: 0, result: 'continued',
    selected: [5], mistakes: [], evidence: {}, alternatives: [], choices: [],
    position: { width: 4, height: 2, mines: 2, revealed: [[0, 1], [1, 2], [3, 0]], flagged: [2] },
  };
  const traces = new Map([[7, { captureVersion: 1, startedAt: 0, sampleT: [], sampleX: [], sampleY: [],
    initialPageState: {}, finalBoard: { cells: Array.from({ length: 8 }, (_, i) => ({ mine: i < 2 })) },
    events: [{ t: 1, kind: 'decision', evaluation }] }]]);
  const sent = [];
  const stored = [];
  const context = vm.createContext({
    stringFormatEvaluation,
    readStoredTrace: async (endedAt) => traces.get(endedAt),
    boardOfKey: () => ({ width: 4, height: 2 }),
    analysisTask: async (lane, kind, payload) => { sent.push(payload); return {}; },
    guessLedgerAppliesTo: () => false,
    storedMergedObservations: () => ({ sample: [], x: [], y: [] }),
    completionOf: () => (record) => record,
    storeCompletedGame: (key, endedAt) => stored.push(endedAt),
    requestArchiveSync: () => {},
  });
  vm.runInContext(convertSource + completeSource, context);
  const pending = (endedAt) => ({ '4x2/2@standard': [{ endedAt, outcome: 'win', timeMs: 1, evaluationPending: true }] });
  pendingChecks.push(context.completePendingGames(pending(7)).then(() => {
    check('a pre-version-2 pending game is judged and stored', sent.length === 1 && stored.join() === '7');
    check('its decisions reach the worker with string boards',
      sent[0].trace.events[0].evaluation.position.cells === '12F0....');
    check('its stored trace is not rewritten in memory', Array.isArray(evaluation.position.revealed));
  }));
  pendingChecks.push(context.completePendingGames(pending(8)).then(
    () => check('a pending game without its trace stops startup', false),
    (error) => check('a pending game without its trace is named',
      /the 4x2\/2@standard game that ended 1970-01-01T00:00:00\.008Z is waiting to be judged, but its saved trace is missing/
        .test(error.message))));
}

{
  // The real completion of a game left pending before capture version 2:
  // the worker's judgments (string square lists) join the stored events,
  // whose boards are still pairs, so the record and the trace hold both
  // forms until read. Stored and read back, each gives string boards and
  // the worker's judgment, and both agree.
  const read = (file) => fs.readFileSync(path.join(__dirname, '..', 'game', file), 'utf8');
  vm.runInThisContext(read('results.js').match(/function completionOf\([\s\S]*?\n}\n/)[0]
    + read('input-trace.js').match(/function stringFormatTraceEvents\([\s\S]*?\n}\n/)[0]);
  const decision = (actionNumber, result) => ({ t: actionNumber, kind: 'decision', evaluation: {
    version: ACTION_EVALUATION_VERSION, action: 'reveal', actionNumber, atMs: actionNumber, result,
    selected: [5], mistakes: [], evidence: {}, alternatives: [], choices: [],
    position: { width: 4, height: 2, mines: 2, revealed: [[0, 1], [1, 2], [3, 1]], flagged: [2] } } });
  const stored = { captureVersion: 1, evaluationPending: true, events: [decision(1, 'continued'), decision(2, 'death')] };
  // Mines at 2 and 5: the flag and the 1 beside it prove 6 and 7 safe by
  // counting, as the worker's evidence says.
  const judged = { evidence: { chosenRisk: 0.5, bestRisk: 0, safeProofTier: 'counting' }, mistakes: ['guessed-with-safe-move'],
    alternatives: [{ kind: 'safe', cells: '6,7' }], choices: [{ kind: 'safe-reveal', cells: '6,7', risk: 0 }] };
  const result = { measurements: { bv3: 3 }, evaluation: { misclicks: 0, guardianAngelDetails: [],
    completed: [{ evidence: {}, mistakes: [], alternatives: [], choices: [] }, judged] } };
  const record = completionOf(stored, result)({ ...base, endedAt: 9, evaluationPending: true });
  const loaded = normalizeGameRecord(structuredClone(record)).record;
  const replayed = stringFormatTraceEvents(structuredClone(stored)).filter((event) => event.kind === 'decision');
  check('the completed record and trace are no longer pending',
    !('evaluationPending' in record) && !('evaluationPending' in stored));
  check('the record keeps the death alone', loaded.actionEvaluations.length === 1);
  const fatal = loaded.actionEvaluations[0];
  check('the record reads back with a string board', fatal.position.cells === '12F1....');
  check('the record reads back with the worker’s judgment',
    JSON.stringify([fatal.mistakes, fatal.alternatives, fatal.choices, fatal.evidence])
      === JSON.stringify([judged.mistakes, judged.alternatives, judged.choices, judged.evidence]));
  check('the trace reads back with string boards',
    replayed.every((event) => event.evaluation.position.cells === '12F1....'));
  check('the trace and the record agree on the death',
    JSON.stringify(replayed[1].evaluation) === JSON.stringify(fatal));
}

Promise.all(pendingChecks).then(() => console.log(`action-evaluation-migration: all ${checks} checks passed`));
