'use strict';

// The problems page reads the game's database without loading storage.js
// (which owns opening and upgrading it), so it names the database, the
// record and trace stores, and the oldest version it reads itself; they
// must stay storage.js's.

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const repo = path.join(__dirname, '..');
const constant = (file, name) => {
  const match = new RegExp(`^const ${name} = '([^']+)';$`, 'm').exec(fs.readFileSync(path.join(repo, file), 'utf8'));
  assert.ok(match, `${file} defines ${name}`);
  return match[1];
};

assert.equal(constant('problems-page.js', 'GAME_DB_NAME'), constant('storage.js', 'DB_NAME'));
assert.equal(constant('problems-page.js', 'GAME_RECORD_STORE'), constant('storage.js', 'RECORD_STORE'));
assert.equal(constant('problems-page.js', 'GAME_TRACE_STORE'), constant('storage.js', 'TRACE_STORE'));
const number = (file, name) => {
  const match = new RegExp(`^const ${name} = (\\d+);$`, 'm').exec(fs.readFileSync(path.join(repo, file), 'utf8'));
  assert.ok(match, `${file} defines ${name}`);
  return Number(match[1]);
};
assert.equal(number('problems-page.js', 'OLDEST_GAME_DB_VERSION'), number('storage.js', 'OLDEST_DB_VERSION'));
console.log('problems-game-db-test: ok');
