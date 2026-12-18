'use strict';
// A tolerance check written as `Math.abs(actual - want) > tol` passes when
// actual is NaN (or undefined), since every comparison with NaN is false; a
// broken measurement then looks correct (audits 893, 899). Tests write the
// passing condition instead, `!(Math.abs(actual - want) <= tol)`, which NaN
// fails. This test finds the failing form in every test script.
//
// Usage: node tests/tolerance-checks-test.js

const fs = require('fs');
const path = require('path');

const dir = __dirname;
const self = path.basename(__filename);

// Whether some Math.abs(...) on the line, read to its own closing
// parenthesis, is then compared with > or >=.
function nanBlind(line) {
  for (let at = line.indexOf('Math.abs('); at !== -1; at = line.indexOf('Math.abs(', at + 1)) {
    let depth = 0;
    let end = at + 'Math.abs'.length;
    for (; end < line.length; end++) {
      if (line[end] === '(') depth++;
      else if (line[end] === ')' && --depth === 0) break;
    }
    if (/^\s*>(?!>)/.test(line.slice(end + 1))) return true;
  }
  return false;
}

const found = [];
for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.js') && f !== self)) {
  fs.readFileSync(path.join(dir, file), 'utf8').split('\n').forEach((line, i) => {
    if (nanBlind(line)) found.push(file + ':' + (i + 1) + ': ' + line.trim());
  });
}
for (const [line, want] of [['if (Math.abs(a - b) > tol) x();', true], ['if (Math.abs(f(a) - g(b)) >= 1) x();', true],
  ['if (!(Math.abs(a - b) <= tol)) x();', false], ['Math.abs(a) < 0.1 || (f(s, r) > 0.5)', false],
  ['Math.abs(a) >> 1', false]]) {
  if (nanBlind(line) !== want) throw new Error('nanBlind misreads: ' + line);
}
if (found.length > 0) {
  throw new Error('tolerance checks a NaN passes (write !(Math.abs(...) <= tol)):\n' + found.join('\n'));
}
console.log('tolerance-checks-test: no NaN-blind tolerance checks');
