'use strict';

const fs = require('fs');
const vm = require('vm');
const path = require('path');

const source = require('./game-source.js').source;
const start = source.indexOf('//-------PLAY HISTORY: TRANSFER CLEANING (pure)-------');
const end = source.indexOf('//-------PLAY HISTORY: TRANSFER CLEANING END-------');
if (start < 0 || end < 0) throw new Error('transfer-cleaning section marker missing');

globalThis.GAME_RECORD_SCHEMA = [
  { field: 'endedAt', valid: (v) => typeof v === 'number' && Number.isFinite(v) },
  { field: 'outcome', valid: (v) => v === 'win' || v === 'loss' },
  { field: 'note', valid: (v) => v === undefined || typeof v === 'string' },
  { field: 'actionEvaluations', valid: (v) => v === undefined || Array.isArray(v) },
];
globalThis.BoardGenerators = require('../generators.js');
vm.runInThisContext(fs.readFileSync(path.join(__dirname, '..', 'game-data.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(__dirname, '..', 'during-game.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(__dirname, '..', 'board-icons.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(__dirname, '..', 'board-settings.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(__dirname, '..', 'settings-core.js'), 'utf8'));
globalThis.normalizeHistoryKey = (key) => key.includes('@') ? key : key + '@standard';
globalThis.normalizeGameRecord = (record) => ({
  record: {
    ...record,
    actionEvaluations: Array.isArray(record.actionEvaluations)
      ? record.actionEvaluations : [],
  },
});

vm.runInThisContext(source.slice(start, end));

let checks = 0;
function check(name, condition) {
  checks++;
  if (!condition) throw new Error(name);
}

{
  const transfer = cleanTransferredHistory({
    '9x9/10': [
      { endedAt: 1, outcome: 'win', note: 'kept' },
      { endedAt: null, outcome: 'loss' },
      { endedAt: Infinity, outcome: 'win' },
    ],
    broken: 'not a list',
  });
  check('valid sibling survives', transfer.gameCount === 1);
  check('legacy key normalized', transfer.history['9x9/10@standard'].length === 1);
  check('irreparable records skipped', transfer.skippedRecords === 2);
  check('malformed list skipped', transfer.skippedLists === 1);
}

{
  // A record saved before its game was judged comes without its trace and
  // could never be judged: refused, and counted apart from malformed ones.
  const transfer = cleanTransferredHistory({
    '9x9/10@standard': [
      { endedAt: 3, outcome: 'win', evaluationPending: true },
      { endedAt: 4, outcome: 'win' },
    ],
  });
  check('unjudged record refused', transfer.gameCount === 1
    && transfer.history['9x9/10@standard'].every((record) => record.evaluationPending === undefined));
  check('unjudged record counted apart', transfer.unjudgedRecords === 1 && transfer.skippedRecords === 0);
}

{
  const transfer = cleanTransferredHistory({
    '9x9/10@standard': [
      { endedAt: 2, outcome: 'loss', note: 42, actionEvaluations: 'broken' },
    ],
  });
  const record = transfer.history['9x9/10@standard'][0];
  check('record with bad optional fields survives', transfer.gameCount === 1);
  check('bad optional fields counted', transfer.repairedFields === 2);
  check('bad optional scalar removed', !('note' in record));
  check('bad action evidence normalized', Array.isArray(record.actionEvaluations));
}

{
  // A backup from before 2026-10-27 or 2026-11-23 carries retired field
  // names: each such record is refused and counted, never stored with fields
  // nothing reads; its siblings still import.
  const evaluation = (evidence) => [{ version: 'action-evaluation-v1', action: 'reveal', result: 'continued',
    mistakes: [], evidence }];
  const retired = [
    { endedAt: 3, outcome: 'win', clicks: 12 },
    { endedAt: 4, outcome: 'win', wastedClicks: 1 },
    { endedAt: 5, outcome: 'win', movesRanOut: 2 },
    { endedAt: 6, outcome: 'win', justice: 1 },
    { endedAt: 7, outcome: 'win', justiceEnabled: true },
    { endedAt: 8, outcome: 'win', justiceVersion: 'guardian-angel-v4' },
    { endedAt: 9, outcome: 'win', actionEvaluations: evaluation({ justiceProtected: true }) },
  ];
  const current = { endedAt: 10, outcome: 'win', actionEvaluations: evaluation({ guardianAngelProtected: true }) };
  const transfer = cleanTransferredHistory({ '9x9/10@standard': [...retired, current] });
  check('each record with a retired name refused and counted', transfer.retiredRecords === retired.length);
  check('refused records are not malformed ones', transfer.skippedRecords === 0);
  check('the current sibling imports', transfer.gameCount === 1
    && transfer.history['9x9/10@standard'][0].endedAt === 10);
  check('retired names listed', retiredRecordFieldsIn({ clicks: 1, justice: 0, actionEvaluations: evaluation({ justiceProtected: false }) })
    .join() === 'clicks,justice,actionEvaluations[].evidence.justiceProtected');
  check('current names hold none', retiredRecordFieldsIn(current).length === 0);
}

{
  const imported = cleanTransferredSettings(
    { playMode: 'standard', cellSize: Infinity, legacySetting: true }, true);
  check('valid setting retained', imported.settings.playMode === 'standard');
  check('invalid setting discarded', !('cellSize' in imported.settings));
  check('legacy import input preserved', imported.settings.legacySetting === true);
  check('invalid setting counted', imported.skippedFields === 1);

  const exported = cleanTransferredSettings(
    { playMode: 'standard', cellSize: 64, legacySetting: true }, false);
  check('export has current valid settings', exported.settings.cellSize === 64);
  check('export omits unknown settings', !('legacySetting' in exported.settings));
}

check('non-finite numbers are rejected by the real schema helper',
  source.includes("const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);"));

{
  // A record's generator names its board; absence means the uniform one, so
  // a generator this build does not know refuses the record instead of
  // filing it under uniform boards. A recorded fractional letter count
  // (placed before whole counts were required) keeps its generator.
  GAME_RECORD_SCHEMA.push({ field: 'generator', identity: true,
    valid: (v) => v === undefined || BoardGenerators.validStoredGenerator(v) });
  const letters = { id: 'letterforms', params: { letters: 2.5, contrast: 5 } };
  const transfer = cleanTransferredHistory({
    '9x9/10@standard': [
      { endedAt: 5, outcome: 'win', generator: letters },
      { endedAt: 6, outcome: 'win', generator: { id: 'from-a-newer-build', params: {} } },
    ],
  });
  check('a recorded fractional letter count keeps its generator', transfer.gameCount === 1
    && JSON.stringify(transfer.history['9x9/10@standard'][0].generator) === JSON.stringify(letters));
  check('an unknown generator refuses its record, never relabelled uniform',
    transfer.skippedRecords === 1 && transfer.repairedFields === 0);
  GAME_RECORD_SCHEMA.pop();
  check('the real record schema marks generator an identity field',
    source.includes("{ field: 'generator', identity: true, valid:"));
}

console.log(`history-transfer: all ${checks} checks passed`);
