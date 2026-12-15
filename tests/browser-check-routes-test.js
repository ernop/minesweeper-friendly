'use strict';

// Browser checks set every Playwright route on a page before that page loads
// anything. Set later, Playwright adds interception to each of the page's
// live workers, and a worker closing at that moment can leave the route call
// waiting forever (the Training check hung about one run in 15 that way).
//
// A textual guard on one receiver name: X.route must not follow X.goto,
// X.reload, or X.setContent in the file. It does not follow aliases, helper
// functions defined before and called after a load, or a context's routes
// against its pages' loads; a reused name for two pages can fail it falsely.
// Set routes on the context or the page before any load and it holds.

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const dir = __dirname;
const late = [];
let routes = 0;
for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('-browser-check.js'))) {
  const source = fs.readFileSync(path.join(dir, name), 'utf8');
  for (const match of source.matchAll(/\b(\w+)\s*\.\s*route\s*\(/g)) {
    routes++;
    const before = source.slice(0, match.index);
    const loaded = new RegExp(`\\b${match[1]}\\s*\\.\\s*(goto|reload|setContent)\\s*\\(`).exec(before);
    if (loaded !== null) {
      const line = before.split('\n').length;
      late.push(`${name}:${line} ${match[1]}.route after ${match[1]}.${loaded[1]}`);
    }
  }
}
assert.ok(routes > 0, 'found the browser checks\' routes');
assert.deepEqual(late, [], 'set routes before the page loads');
console.log(`browser-check-routes-test: ${routes} routes, all set before their page loads`);
