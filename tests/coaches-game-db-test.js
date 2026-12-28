'use strict';

// The AI Coaches page reads the game's database without loading storage.js,
// so its database, store names, and oldest-version guard must match storage.js.

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const repo = path.join(__dirname, '..');
const constant = (file, name) => {
  const match = new RegExp(`^const ${name} = '([^']+)';$`, 'm').exec(fs.readFileSync(path.join(repo, file), 'utf8'));
  assert.ok(match, `${file} defines ${name}`);
  return match[1];
};

assert.equal(constant('coaches-page.js', 'GAME_DB_NAME'), constant('storage.js', 'DB_NAME'));
assert.equal(constant('coaches-page.js', 'GAME_RECORD_STORE'), constant('storage.js', 'RECORD_STORE'));
assert.equal(constant('coaches-page.js', 'GAME_TRACE_STORE'), constant('storage.js', 'TRACE_STORE'));

const number = (file, name) => {
  const match = new RegExp(`^const ${name} = (\\d+);$`, 'm').exec(fs.readFileSync(path.join(repo, file), 'utf8'));
  assert.ok(match, `${file} defines ${name}`);
  return Number(match[1]);
};
assert.equal(number('coaches-page.js', 'OLDEST_GAME_DB_VERSION'), number('storage.js', 'OLDEST_DB_VERSION'));
console.log('coaches-game-db-test: ok');
