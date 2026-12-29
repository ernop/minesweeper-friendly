'use strict';

// Archive folder layout and file formats (archive-format.js): UTC month paths,
// collision-free safe file names, exact trace values, and the README.

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');

vm.runInThisContext(fs.readFileSync(path.join(__dirname, '..', 'archive-format.js'), 'utf8'));

// The importers' timestamp rule (observation-context.js) and the record schema
// it guards (game/history.js), loaded with the pure modules the schema reads.
const schemaContext = vm.createContext({ require: (file) => require(path.join(__dirname, '..', file)) });
for (const file of ['observation-context.js', 'rng.js', 'guardian-angel.js', 'coach.js', 'odds.js', 'board-shape.js',
  'zini.js', 'board-metrics.js', 'generators.js', 'pregen.js', 'game-data.js', 'during-game.js', 'board-icons.js',
  'board-settings.js', 'settings-core.js', 'game/evaluation.js', 'game/history.js']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), schemaContext, { filename: file });
}
const { validEpochMs, GAME_RECORD_SCHEMA, cleanTransferredGameRecord } = vm.runInContext(
  '({ validEpochMs, GAME_RECORD_SCHEMA, cleanTransferredGameRecord })', schemaContext);

let checks = 0;
function check(name, fn) {
  try {
    fn();
  } catch (error) {
    error.message = name + ': ' + error.message;
    throw error;
  }
  checks++;
}

const SAFE_NAME = /^[A-Za-z0-9._-]+$/;

check('months come from UTC, not the local zone', () => {
  assert.deepEqual(archiveMonthDirectories(Date.UTC(2026, 8, 30, 23, 59, 59, 999)), ['2026', '09']);
  assert.deepEqual(archiveMonthDirectories(Date.UTC(2026, 9, 1)), ['2026', '10']);
});

check('board keys become safe, distinct file names', () => {
  assert.equal(archiveNameSlug('9x9/10@standard'), '9x9_002f10_0040standard');
  const keys = ['a/b', 'a@b', 'a_b', 'a_002fb', '30x16/99@standard+pink-noise(alpha=1,scale=8,contrast=2)'];
  const slugs = keys.map(archiveNameSlug);
  assert.equal(new Set(slugs).size, keys.length);
  for (const slug of slugs) assert.match(slug, SAFE_NAME);
});

check('paths', () => {
  const endedAt = Date.UTC(2026, 8, 26, 20, 5);
  assert.deepEqual(archiveRecordPath('9x9/10@standard', { endedAt }),
    ['games', '2026', '09', endedAt + '-9x9_002f10_0040standard.json.gz']);
  assert.deepEqual(archiveTracePath(endedAt), ['traces', '2026', '09', endedAt + '.json.gz']);
  assert.deepEqual(archiveSelfCheckPath(endedAt), ['self-checks', '2026', '09', endedAt + '.json.gz']);
  for (const part of archiveRecordPath('30x16/99@angelic+pink-noise(alpha=1)', { endedAt })) {
    assert.match(part, SAFE_NAME);
  }
  assert.deepEqual(archiveProblemItemPath('problemAttempts', endedAt), ['problem-attempts', '2026', '09', endedAt + '.json.gz']);
  assert.deepEqual(archiveProblemItemPath('pointingRuns', endedAt), ['pointing-runs', '2026', '09', endedAt + '.json.gz']);
  assert.deepEqual(archiveProblemItemPath('drillAttempts', endedAt), ['drill-attempts', '2026', '09', endedAt + '.json.gz']);
  assert.deepEqual(archiveCoachingEventPath({ startedAt: endedAt, id: 'abc123' }),
    ['coaching', '2026', '09', endedAt + '-abc123.json.gz']);
});

check('trace samples survive JSON exactly', () => {
  const trace = {
    endedAt: 5,
    sampleT: Float64Array.from([0.1, 16.7000001, 33.4]),
    sampleX: Float32Array.from([0.1, 101.3, -2.75]),
    sampleTrusted: Uint8Array.from([1, 0, 1]),
    events: [{ kind: 'ldown', t: 1 }],
  };
  const document = JSON.parse(JSON.stringify(archiveTraceDocument(trace)));
  assert.equal(document.format, 'minesweeper-friendly-trace');
  assert.equal(document.formatVersion, 4);
  assert.deepEqual(document.trace.events, trace.events);
  assert.deepEqual(Float64Array.from(document.trace.sampleT), trace.sampleT);
  assert.deepEqual(Float32Array.from(document.trace.sampleX), trace.sampleX);
  assert.deepEqual(document.trace.sampleTrusted, [1, 0, 1]);
});

check('documents name their format', () => {
  assert.deepEqual(archiveRecordDocument('9x9/10@standard', { endedAt: 1 }), {
    format: 'minesweeper-friendly-game-record', formatVersion: 4,
    mode: '9x9/10@standard', record: { endedAt: 1 } });
  assert.deepEqual(archiveSelfCheckDocument({ startedAt: 2 }), {
    format: 'minesweeper-friendly-self-check', formatVersion: 4, selfCheck: { startedAt: 2 } });
  assert.deepEqual(archiveProblemItemDocument('problemAttempts', { startedAt: 3 }), {
    format: 'minesweeper-problems-attempt', formatVersion: 4, attempt: { startedAt: 3 } });
  assert.deepEqual(archiveProblemItemDocument('pointingRuns', { startedAt: 4 }), {
    format: 'minesweeper-problems-pointing-run', formatVersion: 4, run: { startedAt: 4 } });
  assert.deepEqual(archiveProblemItemDocument('drillAttempts', { startedAt: 5 }), {
    format: 'minesweeper-problems-drill-attempt', formatVersion: 4, attempt: { startedAt: 5 } });
  assert.deepEqual(archiveCoachingEventDocument({ id: 'deadbeef', startedAt: 6 }), {
    format: 'minesweeper-coaching-event', formatVersion: 4, event: { id: 'deadbeef', startedAt: 6 } });
});

check('README documents every directory and format', () => {
  for (const text of ['games/YYYY/MM/', 'traces/YYYY/MM/', 'self-checks/YYYY/MM/', 'coaching/YYYY/MM/',
    'minesweeper-friendly-game-record', 'minesweeper-friendly-trace', 'minesweeper-friendly-self-check',
    'minesweeper-coaching-event',
    ...Object.values(ARCHIVE_PROBLEM_KINDS).flatMap((kind) => [kind.directory + '/YYYY/MM/', kind.format]),
    'UTC', 'zcat', 'bankId', 'never partial']) {
    assert.equal(ARCHIVE_README_TEXT.includes(text), true, text);
  }
  assert.equal(ARCHIVE_README_NAME, 'README.txt');
});

// Every time an importer accepts files under a four-digit UTC year; one past
// either end is refused, since Date's ISO text there is not YYYY-MM (or throws).
check('imported timestamps are exactly those the archive can file', () => {
  const first = Date.parse('0000-01-01T00:00:00.000Z');
  const last = Date.parse('9999-12-31T23:59:59.999Z');
  assert.deepEqual(archiveMonthDirectories(first), ['0000', '01']);
  assert.deepEqual(archiveMonthDirectories(last), ['9999', '12']);
  assert.notDeepEqual(archiveMonthDirectories(last + 1), ['9999', '12']);
  assert.throws(() => archiveMonthDirectories(1e20), RangeError);
  assert.deepEqual([first, last, 1787201223496.5].map(validEpochMs), [true, true, true]);
  assert.deepEqual([first - 1, last + 1, 1e20, NaN, Infinity, '1787201223496', null].map(validEpochMs),
    [false, false, false, false, false, false, false]);
  // A record built from the schema's own examples, then imported as it is
  // and with an endedAt no archive path can name.
  const record = {};
  for (const field of GAME_RECORD_SCHEMA) {
    if (field.legacy || field.example === undefined) continue;
    const value = JSON.parse(field.example);
    if (field.valid(value)) record[field.field] = value;
  }
  assert.equal(cleanTransferredGameRecord(record).record.endedAt, record.endedAt);
  assert.equal(cleanTransferredGameRecord({ ...record, endedAt: 1e20 }).record, null);
});

console.log('archive-format: all ' + checks + ' checks passed');
