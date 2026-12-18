'use strict';
// The reader of a page's running scripts (tests/html-scripts.js), and the
// rule that no shipped page keeps a commented-out script tag (dead code a raw
// read of the page would still count).
//
// Usage: node tests/html-scripts-test.js

const fs = require('fs');
const path = require('path');
const { activeScripts, runsAsClassicScript } = require('./html-scripts.js');

let checks = 0;
function check(name, condition) {
  checks++;
  if (!condition) throw new Error(name);
}

const sample = [
  '<script src="a.js?v=1"></script>',
  '<!-- <script defer src="game/music.js?v=1"></script> -->',
  '<script defer src="game/core.js?v=1"></script>',
  '<script type="text/plain" defer src="game/off.js"></script>',
  '<script nomodule src="old.js"></script>',
  '<script>inline()</script>',
].join('\n');
const scripts = activeScripts(sample);
check('a commented-out script is not read, nor an inline one',
  scripts.map((s) => s.path).join() === 'a.js,game/core.js,game/off.js,old.js');
check('defer is read', scripts[1].defer && !scripts[0].defer);
check('a non-JavaScript type or nomodule does not run as a classic script',
  runsAsClassicScript(scripts[1]) && !runsAsClassicScript(scripts[2]) && !runsAsClassicScript(scripts[3]));

const root = path.join(__dirname, '..');
for (const page of fs.readdirSync(root).filter((file) => file.endsWith('.html'))) {
  const comments = fs.readFileSync(path.join(root, page), 'utf8').match(/<!--[\s\S]*?-->/g) || [];
  check(page + ' keeps no commented-out script tag', comments.every((comment) => !/<script\b/.test(comment)));
}

console.log(`html-scripts-test: ${checks} checks passed`);
