'use strict';
// Every transaction on the game database starts in storageTransaction
// (storage.js): a connection the browser is already closing then fails
// through the page's own failure report, after the save's bookkeeping,
// instead of throwing a raw InvalidStateError. The listed functions handle
// that throw themselves.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repo = path.join(__dirname, '..');
const OWN_HANDLING = {
  'storage.js': {
    storageTransaction: 'the one place transactions start',
    sendClaim: 'catches the throw and fails its claims',
  },
  'board-metrics-ui.js': {
    loadBoardMetricSources: 'reports through the backfill state; it stops at an abort, so it never opens while closing',
    requestBoardMetrics: 'reports through the backfill state; it stops at an abort, so it never opens while closing',
  },
  'saved-games-read.js': {
    readRequests: 'worker module on its own connection; the throw rejects its promise',
  },
};
const RAW = /(^|[^\w.$])db\.transaction\(/;
const FUNCTION = /^(?:async )?function (\w+)/;

const files = [
  ...fs.readdirSync(repo).filter((name) => name.endsWith('.js')),
  ...fs.readdirSync(path.join(repo, 'game')).filter((name) => name.endsWith('.js')).map((name) => 'game/' + name),
];
const found = [];
for (const file of files) {
  let enclosing = null;
  fs.readFileSync(path.join(repo, file), 'utf8').split('\n').forEach((line, index) => {
    const start = FUNCTION.exec(line);
    if (start !== null) enclosing = start[1];
    if (!RAW.test(line)) return;
    found.push(file + ' ' + enclosing);
    assert.ok(OWN_HANDLING[file] !== undefined && OWN_HANDLING[file][enclosing] !== undefined,
      file + ':' + (index + 1) + ' opens a transaction outside storageTransaction (in ' + enclosing + ')');
  });
}
const expected = Object.entries(OWN_HANDLING).flatMap(([file, names]) => Object.keys(names).map((name) => file + ' ' + name));
for (const site of expected) assert.ok(found.includes(site), 'no raw transaction left in ' + site + '; remove it from OWN_HANDLING');
console.log('storage-transaction: ' + found.length + ' raw transaction sites, all in functions that handle a closing connection');
