'use strict';
// Every browser check reaches the test origin through tests/test-origin.js
// and runs this checkout's code there: it serves the files itself or
// confirms the server on the test port sends them. A check on a server also
// keeps its pages and workers on the test origin, unless
// UNCONFINED names why it cannot. A check that refuses requests must find
// none refused: each list it passes to the helpers is asserted empty. A
// settings change followed within a few lines by a reload or navigation waits
// for the save to be stored (settingsStored) first.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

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

const checks = fs.readdirSync(__dirname)
  .filter((name) => name.endsWith('-browser-check.js') || name === 'promo-screenshots.js');
assert.ok(checks.length > 25, `found only ${checks.length} browser checks`);
let onTestOrigin = 0;
for (const name of checks) {
  const source = fs.readFileSync(path.join(__dirname, name), 'utf8');
  const count = (pattern) => (source.match(pattern) || []).length;
  assert.equal(count(/\b80(99|18)\b/g), 0, `${name}: name the test origin through tests/test-origin.js`);
  if (!source.includes('TEST_ORIGIN')) continue;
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
  if (!RELOADS_AT_ONCE.has(name)) {
    const lines = source.split('\n');
    lines.forEach((line, i) => {
      if (!/\b(update|save)Settings\(/.test(line)) return;
      const next = lines.slice(i + 1, i + 9).findIndex((later) => /\.(reload|goto)\(/.test(later));
      if (next < 0) return;
      assert.ok(lines.slice(i + 1, i + 1 + next).some((later) => later.includes('settingsStored(')),
        `${name}:${i + 1}: a settings change reloads before settingsStored confirms it is stored`);
    });
  }
}
assert.ok(onTestOrigin > 25, `only ${onTestOrigin} checks use the test origin`);
console.log(`test-origin: ${onTestOrigin} browser checks run this checkout on the test origin`);
