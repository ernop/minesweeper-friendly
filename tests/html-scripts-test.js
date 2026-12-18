'use strict';
// The reader of a page's running scripts (tests/html-scripts.js), and the
// rule that no shipped page keeps a commented-out script tag (dead code a raw
// read of the page would still count).
//
// Usage: node tests/html-scripts-test.js

const fs = require('fs');
const path = require('path');
const { activeScripts, runsAsClassicScript } = require('./html-scripts.js');
const sample = require('./html-scripts-sample.js');

let checks = 0;
function check(name, condition) {
  checks++;
  if (!condition) throw new Error(name);
}

// The shared sample's expectations are what Chromium and Firefox run
// (tests/html-scripts-browser-check.js).
const scripts = activeScripts(sample.html);
const byName = new Map(scripts.map((script) => [sample.nameOf(script), script]));
check('every script the browser reads as a script element is read, in page order: '
  + scripts.map(sample.nameOf).join(),
scripts.map(sample.nameOf).join() === [
  'none', 'defer', 'defer-in-src', 'empty', 'empty-single', 'bare', 'whitespace', 'padded-upper', 'js15',
  'charset', 'plain', 'plain-single', 'plain-unquoted', 'duplicate', 'data-type', 'language-empty',
  'language-js', 'language-vb', 'type-over-language', 'nomodule', 'unquoted-equals', 'quoted-gt',
  'after-attribute-comment', 'after-abrupt-comment', 'quote-in-name', 'quote-before-type', 'equals-first',
  'end-tag-attributes', 'after-foreign',
  'self-closed',
].join());
const running = scripts.filter(runsAsClassicScript).map(sample.nameOf);
check('the reader runs exactly what browsers run: ' + running.join(),
  running.slice().sort().join() === sample.running.slice().sort().join());
for (const page of sample.separatePages) {
  const ran = activeScripts(page.html).filter(runsAsClassicScript).map(sample.nameOf);
  check(page.why + ': the reader runs ' + ran.join(), ran.join() === page.running.join());
}
check('defer is read as an attribute, not from src text',
  byName.get('defer').defer && !byName.get('none').defer && !byName.get('defer-in-src').defer);
check('an unquoted value keeps its "="',
  byName.get('unquoted-equals').src === 'data:text/javascript,var%20a=ran.push(%22unquoted-equals%22)');
for (const { html, why } of [
  ...sample.unmodeled,
  { html: '<svg><![CDATA[<script src="x.js"></script>]]></svg>', why: 'CDATA inside foreign SVG content' },
]) {
  let message = null;
  try {
    activeScripts(html);
  } catch (error) {
    message = error.message;
  }
  check(why + ' is refused, not guessed at', message !== null && /does not model/.test(message));
}

const root = path.join(__dirname, '..');
for (const page of fs.readdirSync(root).filter((file) => file.endsWith('.html'))) {
  const comments = fs.readFileSync(path.join(root, page), 'utf8').match(/<!--[\s\S]*?-->/g) || [];
  check(page + ' keeps no commented-out script tag', comments.every((comment) => !/<script\b/.test(comment)));
}

console.log(`html-scripts-test: ${checks} checks passed`);
