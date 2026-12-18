'use strict';
// Every browser check reaches the test origin through tests/test-origin.js
// and runs this checkout's code there: it serves the files itself or
// confirms the server on the test port sends them. A check on a server also
// keeps its pages and workers on the test origin, unless
// UNCONFINED names why it cannot. A check that refuses requests must find
// none refused: each list it passes to the helpers is asserted empty. Its
// own routes match the test origin only and never skip the refusal
// (route.continue). Every navigation waits for the page's settings saves to
// be stored (gotoStored, reloadStored, navigateStored). The fixture pages'
// scripts are among the files whose bytes are confirmed. Screenshots go
// only to a directory the run names, never to a fixed /tmp path that a run
// never asked for.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { servedFiles } = require('./test-origin.js');

const UNCONFINED = {
  // Routing every request through Playwright would change what they time.
  'latency-browser-check.js': 'timed',
  'game-end-performance-browser-check.js': 'timed',
  // A persistent profile in the player's Firefox build, which cannot route
  // worker requests (tests/test-origin.js), and no stored check results.
  'promo-screenshots.js': 'persistent profile',
};
// Reloads at once after a save on purpose, to check the save is kept.
const RELOADS_AT_ONCE = new Set(['stored-writes-browser-check.js']);
// Runs its co-op servers on the test port and on other ports.
const OWN_SERVERS = new Set(['coop-browser-check.js']);
// Loads no origin: every page it reads is set from a string.
const NO_ORIGIN = new Set(['html-scripts-browser-check.js']);

const checks = fs.readdirSync(__dirname)
  .filter((name) => name.endsWith('-browser-check.js') || name === 'promo-screenshots.js');
assert.ok(checks.length > 25, `found only ${checks.length} browser checks`);
let onTestOrigin = 0;
for (const name of checks) {
  const source = fs.readFileSync(path.join(__dirname, name), 'utf8');
  const count = (pattern) => (source.match(pattern) || []).length;
  assert.equal(count(/\b80(99|18)\b/g), 0, `${name}: name the test origin through tests/test-origin.js`);
  assert.equal(count(/\/tmp\//g), 0, `${name}: take screenshots only into a SCREENSHOT_DIR argument`);
  assert.equal(count(/\broute\.continue\(/g), 0, `${name}: route.continue() skips the test-origin refusal; use route.fallback()`);
  if (NO_ORIGIN.has(name)) {
    assert.ok(!source.includes('TEST_ORIGIN') && count(/\.(goto|reload)\(/g) === 0, `${name}: listed as loading no origin`);
    continue;
  }
  assert.ok(source.includes('TEST_ORIGIN'), `${name}: reach the test origin through tests/test-origin.js`);
  onTestOrigin++;
  assert.ok(source.includes("require('./test-origin.js')"), `${name}: uses TEST_ORIGIN without tests/test-origin.js`);
  const serves = count(/\bserveCheckout\(/g);
  const confirms = count(/\bassertServesCheckout\(/g);
  assert.ok(serves + confirms > 0, `${name}: never confirms the test origin serves this checkout`);
  const confines = count(/\bconfineToTestOrigin\(/g);
  if (confirms > 0 && !Object.hasOwn(UNCONFINED, name) && !OWN_SERVERS.has(name)) {
    assert.ok(confines > 0, `${name}: requests off the test origin are not refused`);
  }
  const lists = [...source.matchAll(/\b(?:serveCheckout\(\w+|confineToTestOrigin\(\w+), (\w+)/g)].map((m) => m[1]);
  assert.equal(lists.length, serves + confines, `${name}: pass the refused list by name to each helper call`);
  for (const list of new Set(lists)) {
    assert.ok(source.includes(`assert.deepEqual(${list}, []`), `${name}: refused requests in ${list} are never asserted empty`);
  }
  source.split('\n').forEach((line, i) => {
    if (!RELOADS_AT_ONCE.has(name)) {
      assert.ok(!/\.(goto|reload)\(/.test(line), `${name}:${i + 1}: navigate with gotoStored or reloadStored`);
      // A navigation the page makes itself is awaited by its arrival, which
      // navigateStored waits for after the page's saves are stored.
      assert.ok(!/\.(waitForURL|waitForNavigation)\(|\.waitForEvent\(\s*'load'/.test(line),
        `${name}:${i + 1}: let navigateStored start and await a navigation the page makes`);
    }
    if (!OWN_SERVERS.has(name)) {
      for (const call of line.matchAll(/\.route\((.{0,14})/g)) {
        assert.ok(call[1].startsWith('onTestOrigin('), `${name}:${i + 1}: route only test-origin requests (onTestOrigin)`);
      }
    }
  });
}
// Each script a fixture page loads is a file assertServesCheckout compares.
const served = new Set(servedFiles());
for (const page of fs.readdirSync(__dirname).filter((name) => name.endsWith('.html'))) {
  for (const [, src] of fs.readFileSync(path.join(__dirname, page), 'utf8').matchAll(/\bsrc\s*=\s*['"]([^'"]+\.js)\b/g)) {
    // The fixtures add their scripts to the game page, at the repo root.
    const file = src.startsWith('../') ? src.slice(3) : src;
    assert.ok(served.has(file), `tests/${page}: loads ${src}, which assertServesCheckout never compares`);
  }
}
assert.ok(onTestOrigin > 25, `only ${onTestOrigin} checks use the test origin`);
console.log(`test-origin: ${onTestOrigin} browser checks run this checkout on the test origin`);
