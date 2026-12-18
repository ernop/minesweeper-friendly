'use strict';
// The game page's own scripts (game/*.js) that index.html runs, in its load
// order. Tests extract spans by section marker or function name from
// `source`, the files concatenated in that order, so a span keeps working
// when its code moves between files. A tag the browser would not run as a
// deferred classic script (commented out, typed, nomodule, async) is never
// read as one.
const fs = require('node:fs');
const path = require('node:path');
const { activeScripts, runsAsClassicScript } = require('./html-scripts.js');

const repo = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(repo, 'index.html'), 'utf8');
const gameScripts = activeScripts(html).filter((script) => script.path.startsWith('game/'));
for (const script of gameScripts) {
  if (!runsAsClassicScript(script) || !script.defer || script.async) {
    throw new Error('index.html runs ' + script.path + ' outside the deferred load order: ' + script.attrs);
  }
}
const files = gameScripts.map((script) => script.path);
if (files.length === 0) throw new Error('index.html loads no game/ scripts');

const texts = files.map((file) => fs.readFileSync(path.join(repo, file), 'utf8'));
module.exports = { files, texts, source: texts.join('\n') };
