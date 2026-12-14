'use strict';

// The read-only analysis workers read the game's saved-game database only
// through saved-games-read.js, whose readTraces hands traces over after their
// transaction has completed: a trace read whose promise resolves inside the
// transaction lets the analysis that follows hold a game tab's save back
// (the Training page's mind-map worker held saves for 3.7 s that way).
// archive-worker.js, which opens the database without a version for the
// archive sync, keeps its own reads of one trace per transaction.

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const repo = path.join(__dirname, '..');
const READERS = ['mind-map-worker.js', 'pattern-worker.js', 'switch-cost-worker.js', 'training-worker.js'];
const OWN_READS = new Set(['archive-worker.js', ...READERS]);

for (const name of READERS) {
  const source = fs.readFileSync(path.join(repo, name), 'utf8');
  assert.match(source, /^importScripts\('saved-games-read\.js\?v=[0-9a-z-]+'/m, `${name} imports saved-games-read.js first`);
  for (const helper of ['requestResult', 'openSavedDatabase', 'readTraceBatch', 'readTraces']) {
    assert.doesNotMatch(source, new RegExp(`function ${helper}\\(`), `${name} uses saved-games-read.js's ${helper}`);
  }
  // The trace store is read only for its keys; traces come from readTraces.
  for (const line of source.split('\n').filter((l) => l.includes('database.traceStore'))) {
    assert.ok(/\.objectStore\(database\.traceStore\)\.getAllKeys\(\)/.test(line)
      || /db\.transaction\(\[database\.recordStore, database\.traceStore\]\)/.test(line),
    `${name} reads traces only through readTraces: ${line.trim()}`);
  }
}

// Every other worker that touches the saved-game database is one of these.
for (const name of fs.readdirSync(repo).filter((f) => f.endsWith('-worker.js'))) {
  const source = fs.readFileSync(path.join(repo, name), 'utf8');
  if (/database\.(traceStore|recordStore)/.test(source)) {
    assert.ok(OWN_READS.has(name), `${name} reads the saved-game database: add it to READERS and use saved-games-read.js`);
  }
}

// The helper resolves on the transaction's completion, never on a request's success.
const helper = fs.readFileSync(path.join(repo, 'saved-games-read.js'), 'utf8');
const batch = helper.slice(helper.indexOf('function readTraceBatch('), helper.indexOf('async function readTraces('));
assert.match(batch, /tx\.oncomplete = \(\) => resolve\(traces\);/);
assert.doesNotMatch(batch, /requestResult/);
console.log('saved-games-read-test: ok');
