'use strict';
// Every worker stops when started by a page of another release, before it
// loads anything else (worker-version.js): its first statements are the
// guard's import and stopUnlessPageMatches with its own file name. The tag it
// names must equal the tag every page creating it uses, which the cache-tag
// parity check in tests/agent-docs-test.js enforces, since it is a tagged URL
// string like the creators'.
//
// Usage: node tests/worker-version-test.js

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const repo = path.join(__dirname, '..');
let checks = 0;

const workers = fs.readdirSync(repo).filter((f) => f.endsWith('-worker.js')).sort();
assert.equal(workers.length >= 7, true, 'workers found: ' + workers);
for (const worker of workers) {
  const source = fs.readFileSync(path.join(repo, worker), 'utf8');
  const code = source.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '').replace(/^\s*['"]use strict['"];/, '').trimStart();
  const guard = new RegExp(String.raw`^importScripts\('worker-version\.js\?v=[^']+'\);\s*stopUnlessPageMatches\('`
    + worker.replace(/[.-]/g, '\\$&') + String.raw`\?v=[^']+'\);`);
  assert.match(code, guard, worker + ' starts with the release guard naming itself');
  checks++;
}

// The guard itself, as a worker started at a URL would run it.
const guardSource = fs.readFileSync(path.join(repo, 'worker-version.js'), 'utf8');
function startedAt(url) {
  const location = new URL(url);
  const context = vm.createContext({ self: { location }, URLSearchParams });
  vm.runInContext(guardSource, context);
  return (ownUrl) => context.stopUnlessPageMatches(ownUrl);
}
startedAt('https://example.test/analysis-worker.js?v=20261218-a')('analysis-worker.js?v=20261218-a');
checks++;
assert.throws(() => startedAt('https://example.test/analysis-worker.js?v=20261216-old')('analysis-worker.js?v=20261218-a'),
  /This page is from another release than the server's analysis-worker\.js \(the page asked for 20261216-old, the server has 20261218-a\); reload the page\./);
checks++;
assert.throws(() => startedAt('https://example.test/analysis-worker.js')('analysis-worker.js?v=20261218-a'),
  /the page asked for null/);
checks++;
assert.throws(() => startedAt('https://example.test/pattern-worker.js?v=20261218-a')('analysis-worker.js?v=20261218-a'),
  /pattern-worker\.js names itself analysis-worker\.js/);
checks++;
assert.throws(() => startedAt('https://example.test/analysis-worker.js?v=a')('analysis-worker.js'), /names itself/);
checks++;

console.log(`worker-version-test: ${checks} checks passed`);
