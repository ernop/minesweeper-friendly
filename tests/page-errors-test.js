'use strict';
// Every page that runs game code loads the error bar (page-errors.js) right
// after the Pages redirect, before any other script or stylesheet and not
// deferred, so no error escapes it, even one while the page loads
// (docs/product/ui-doctrine.md, "Errors are shown"). The help page runs no
// game code. tests/page-errors-browser-check.js checks the bar itself.
//
// Usage: node tests/page-errors-test.js

const fs = require('fs');
const path = require('path');
const { activeScripts, runsAsClassicScript } = require('./html-scripts.js');

const root = path.join(__dirname, '..');
const PAGES_WITHOUT_CODE = ['guardian-angel-help.html'];

let checks = 0;
function check(name, condition) {
  checks++;
  if (!condition) throw new Error(name);
}

const pages = fs.readdirSync(root).filter((file) => file.endsWith('.html') && !PAGES_WITHOUT_CODE.includes(file));
check('the pages are found', pages.includes('index.html') && pages.length >= 5);
for (const page of pages) {
  const html = fs.readFileSync(path.join(root, page), 'utf8');
  const scripts = activeScripts(html);
  const sources = scripts.map((script) => script.path);
  check(page + ' loads the Pages redirect, then the error bar, before any other script',
    sources[0] === 'pages-redirect.js' && sources[1] === 'page-errors.js' && runsAsClassicScript(scripts[1]));
  // A deferred or late error bar misses a stylesheet that fails while the
  // page loads: it must run as the parser reaches it, before any stylesheet.
  const barTag = /<script\b[^>]*\bsrc="page-errors\.js[^"]*"[^>]*>/.exec(html);
  check(page + ' runs the error bar as the parser reaches it', barTag !== null && !/\b(defer|async)\b/.test(barTag[0]));
  const firstStylesheet = html.search(/<link\b[^>]*\brel="stylesheet"/);
  check(page + ' runs the error bar before any stylesheet', firstStylesheet === -1 || barTag.index < firstStylesheet);
}
const helpSources = activeScripts(fs.readFileSync(path.join(root, 'guardian-angel-help.html'), 'utf8'))
  .map((script) => script.path);
check('the help page runs no game code',
  helpSources.every((source) => ['pages-redirect.js', 'fuseki-stats.js'].includes(source)));
const runtimeFiles = JSON.parse(fs.readFileSync(path.join(root, 'deploy', 'runtime-files.json'), 'utf8'));
check('the release ships the error bar', runtimeFiles.includes('page-errors.js'));

console.log(`page-errors-test: ${checks} checks passed`);
