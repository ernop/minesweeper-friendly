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
vm.runInThisContext(fs.readFileSync(path.join(__dirname, '..', 'observation-context.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(__dirname, '..', 'game-data.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(__dirname, '..', 'during-game.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(__dirname, '..', 'board-icons.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(__dirname, '..', 'board-settings.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(__dirname, '..', 'settings-core.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(__dirname, '..', 'play-limits.js'), 'utf8'));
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

{
  // Recent games export cutoff & filtering (30-day rolling window inclusive of boundary).
  const now = Date.UTC(2027, 0, 2, 12, 0, 0);
  const cutoff = recentGamesCutoffMs(now);
  check('30-day cutoff is exact', cutoff === now - 30 * 24 * 60 * 60 * 1000);
  const filtered = filterRecentHistory({
    '9x9/10@standard': [
      { endedAt: cutoff - 1, outcome: 'win' },
      { endedAt: cutoff, outcome: 'win' },
      { endedAt: now - 1000, outcome: 'loss' },
    ],
    '16x16/40@standard': [
      { endedAt: cutoff - 86400000, outcome: 'win' },
    ],
  }, cutoff);
  check('keeps records at or after cutoff only',
    filtered['9x9/10@standard'].map((r) => r.endedAt).join() === [cutoff, now - 1000].join());
  check('drops modes with no recent games', !('16x16/40@standard' in filtered));

  const header = recentGamesHeader(now, cutoff);
  check('valid header accepted', validateRecentGamesHeader(header).ok === true);
  check('wrong format refused', validateRecentGamesHeader({ ...header, format: 'other' }).ok === false);
  check('future version refused', validateRecentGamesHeader({ ...header, formatVersion: 99 }).ok === false);
  check('non-object header refused', validateRecentGamesHeader([]).ok === false);
}

{
  // Trace transfer round-trip preserves every native typed array type and rejects malformed/unjudged/retired traces.
  const startedAt = Date.UTC(2027, 0, 1, 10, 0, 0);
  const endedAt = startedAt + 5000;
  const rawTrace = {
    endedAt,
    startedAt,
    mode: '9x9/10',
    outcome: 'win',
    captureVersion: 9,
    sampleT: new Float64Array([0, 10, 25]),
    sampleX: new Float32Array([100.5, 110.25, 120]),
    sampleY: new Float32Array([200, 210.5, 220]),
    sampleSourceT: new Float64Array([-1.25, 9.5, 24.5]),
    sampleTrusted: new Uint8Array([1, 1, 0]),
    mergedSample: new Uint32Array([1]),
    mergedX: new Float32Array([108]),
    mergedY: new Float32Array([208]),
    mergedSourceT: new Float64Array([9.1]),
    mergedTrusted: new Uint8Array([1]),
    finalBoard: { cells: [{ mine: false, revealed: true }], hitIndices: [] },
    events: [{ t: 10, kind: 'ldown' }],
    customFutureField: { preserved: true },
  };
  const serialized = JSON.parse(JSON.stringify(serializeTraceForTransfer(rawTrace)));
  check('serialized trace converts typed arrays to plain arrays',
    Array.isArray(serialized.sampleT) && Array.isArray(serialized.mergedSample));
  const cleaned = cleanTransferredTrace(serialized);
  check('valid trace cleaned', cleaned.trace !== null && !cleaned.unjudged && !cleaned.retired);
  check('trace mode key normalized', cleaned.trace.mode === '9x9/10@standard');
  check('all 10 typed arrays restored with exact constructors',
    cleaned.trace.sampleT instanceof Float64Array
    && cleaned.trace.sampleX instanceof Float32Array
    && cleaned.trace.sampleY instanceof Float32Array
    && cleaned.trace.sampleSourceT instanceof Float64Array
    && cleaned.trace.sampleTrusted instanceof Uint8Array
    && cleaned.trace.mergedSample instanceof Uint32Array
    && cleaned.trace.mergedX instanceof Float32Array
    && cleaned.trace.mergedY instanceof Float32Array
    && cleaned.trace.mergedSourceT instanceof Float64Array
    && cleaned.trace.mergedTrusted instanceof Uint8Array);
  check('unknown future trace fields preserved', cleaned.trace.customFutureField.preserved === true);
  check('unjudged trace refused and counted',
    cleanTransferredTrace({ ...serialized, evaluationPending: true }).unjudged === true);
  check('retired trace field refused',
    cleanTransferredTrace({ ...serialized, justiceEnabled: true }).retired === true);
  check('retired trace decision evidence refused',
    cleanTransferredTrace({
      ...serialized,
      events: [{ t: 10, kind: 'decision', evaluation: { evidence: { justiceProtected: true } } }],
    }).retired === true);
  check('mismatched sample lengths refused',
    cleanTransferredTrace({ ...serialized, sampleX: [1, 2] }).trace === null);
  check('non-finite sample value refused',
    cleanTransferredTrace({ ...serialized, sampleT: [0, null, 25] }).trace === null);
  check('out-of-range mergedSample index refused',
    cleanTransferredTrace({ ...serialized, mergedSample: [3] }).trace === null);
  check('invalid trusted flag value refused',
    cleanTransferredTrace({ ...serialized, sampleTrusted: [1, 2, 0] }).trace === null);
  check('v3+ trace missing merged arrays refused',
    cleanTransferredTrace({ ...serialized, mergedX: undefined }).trace === null);
  check('malformed finalBoard refused',
    cleanTransferredTrace({ ...serialized, finalBoard: { cells: 'bad' } }).trace === null);
  check('out-of-range endedAt refused',
    cleanTransferredTrace({ ...serialized, endedAt: Date.parse('+010000-01-01T00:00:00Z') }).trace === null);
}

{
  // Play span and feedback transfer validation + line dispatch.
  const startedAt = Date.UTC(2027, 0, 1, 10, 0, 0);
  const span = {
    id: '0123456789abcdef0123456789abcdef',
    startedAt,
    lastSeenAt: startedAt + 3000,
    endedAt: startedAt + 3000,
    width: 9,
    height: 9,
    mines: 10,
    playMode: 'standard',
    ending: 'finished',
    safeRevealed: 71,
  };
  check('valid play span accepted', cleanTransferredPlaySpan(span) !== null);
  check('play span with unknown generator refused',
    cleanTransferredPlaySpan({ ...span, generator: { id: 'future-gen', params: {} } }) === null);
  check('play span with bad ending refused',
    cleanTransferredPlaySpan({ ...span, ending: 'exploded' }) === null);
  check('play span with lastSeenAt before startedAt refused',
    cleanTransferredPlaySpan({ ...span, lastSeenAt: startedAt - 1 }) === null);
  const feedback = { endedAt: startedAt + 3000, stepIndex: 2, verdict: 'accurate', note: 'clear' };
  check('valid feedback accepted', cleanTransferredFeedbackEntry(feedback) !== null);
  check('negative stepIndex feedback refused', cleanTransferredFeedbackEntry({ ...feedback, stepIndex: -1 }) === null);

  check('line dispatch handles record',
    cleanTransferredRecentLine({ type: 'record', mode: '9x9/10', record: { endedAt: startedAt, outcome: 'win' } }).mode === '9x9/10@standard');
  check('line dispatch handles playSpan',
    cleanTransferredRecentLine({ type: 'playSpan', span }).span.id === span.id);
  check('line dispatch handles feedback',
    cleanTransferredRecentLine({ type: 'feedback', entry: feedback }).entry.verdict === 'accurate');
  check('line dispatch marks unknown type',
    cleanTransferredRecentLine({ type: 'futureType', payload: {} }).kind === 'unknown');
  check('line dispatch marks non-object malformed',
    cleanTransferredRecentLine(null).kind === 'malformed');
}

console.log(`history-transfer: all ${checks} checks passed`);
