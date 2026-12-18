'use strict';
// Structural checks for the first-paint contract. Startup must never show
// a board before it accepts input; browser checks cover the async waits.

const fs = require('fs');
const path = require('path');

const repo = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(repo, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(repo, 'style.css'), 'utf8');
const game = require('./game-source.js');
const js = game.source;
const storage = fs.readFileSync(path.join(repo, 'storage.js'), 'utf8');

let checks = 0;
function check(name, condition) {
  checks++;
  if (!condition) throw new Error(name);
}

check('document declares the visible startup state',
  /<html[^>]+class="game-booting"/.test(html));
check('startup explains the real work',
  html.includes('Preparing your game\u2026'));
check('first paint reserves space without constructing dummy cells',
  /<div id="board"[^>]*><\/div>/.test(html)
    && !html.includes('startup-cell')
    && /\.game-booting #board:empty\s*\{[^}]*height:/.test(css));
check('first paint has a default grid width',
  css.includes('--board-width: 9;'));
check('main keeps its grid column while the game data column is hidden',
  /main \{\s*grid-column: 1;/.test(css));
check('loading board stays concealed without collapsing its layout',
  /\.game-booting #game-frame\s*\{\s*visibility: hidden;\s*\}/.test(css));
check('restart rejects input before startup completes',
  /function requestNewGame\(\) \{\s*if \(document\.documentElement\.classList\.contains\('game-booting'\)\) return;/.test(js));

const externalScripts = [...html.matchAll(/<script([^>]+)src="([^"]+)"/g)]
  .map((match) => ({ attrs: match[1], src: match[2] }));
check('github pages redirect is the first script and blocks parsing',
  externalScripts[0].src.split('?')[0] === 'pages-redirect.js'
    && !/\bdefer\b/.test(externalScripts[0].attrs)
    && !/\basync\b/.test(externalScripts[0].attrs));
// The error bar blocks too, so it sees a stylesheet that fails while the
// page loads (tests/page-errors-test.js); nothing after it may block.
check('the error bar is the second script and blocks parsing',
  externalScripts[1].src.split('?')[0] === 'page-errors.js'
    && !/\bdefer\b/.test(externalScripts[1].attrs)
    && !/\basync\b/.test(externalScripts[1].attrs));
const deferredScripts = externalScripts.slice(2);
check('every later external script is deferred',
  deferredScripts.length > 0
    && deferredScripts.every((script) => /\bdefer\b/.test(script.attrs)));
check('storage starts before application scripts',
  deferredScripts[0].src.split('?')[0] === 'storage.js');
check('early database completion waits for the page callback',
  storage.includes("typeof userdataReady !== 'function'"));
// storage.js starts the page as soon as userdataReady exists, so the hooks
// must not exist until every game/ script has loaded.
check('the storage hooks live only in the last game script',
  externalScripts.at(-1).src.split('?')[0] === game.files.at(-1)
    && game.texts.every((text, i) => ['\nfunction userdataReady(', '\nfunction storageFailure(']
      .filter((hook) => text.includes(hook)).length === (i === game.texts.length - 1 ? 2 : 0)));
// One shared tag: bumping it for any game/ change cannot leave a mix of
// cached old and new game scripts.
check('game scripts share one cache-busting version',
  new Set(externalScripts.filter((script) => script.src.startsWith('game/'))
    .map((script) => script.src.split('?v=')[1])).size === 1);
// Workers import some game/ files themselves, under the same tag, so that
// bump also reaches their copies; on a server without cache headers a
// worker would otherwise run an older cached copy. A worker whose imports
// changed then needs its own tag moved where it is created.
const gameTag = externalScripts.find((script) => script.src.startsWith('game/')).src.split('?v=')[1];
const workerGameImports = fs.readdirSync(repo).filter((file) => file.endsWith('.js'))
  .flatMap((file) => {
    const text = fs.readFileSync(path.join(repo, file), 'utf8');
    return text.includes('importScripts(')
      ? [...text.matchAll(/'(game\/[^'?]+)(?:\?v=([^']*))?'/g)].map((match) => ({ file, src: match[1], tag: match[2] }))
      : [];
  });
const staleWorkerImports = workerGameImports.filter((entry) => entry.tag !== gameTag);
check('workers import game scripts under the game scripts’ version ' + gameTag
  + staleWorkerImports.map((entry) => '; ' + entry.file + ' imports ' + entry.src + ' as ' + entry.tag).join(''),
  workerGameImports.length > 0 && staleWorkerImports.length === 0);

const newGameAt = js.lastIndexOf('  newGame(savedResult === null);');
const restoreAt = js.lastIndexOf('await restorePreferredResult(savedResult);');
const readyAt = js.lastIndexOf("document.documentElement.classList.remove('game-booting')");
check('the real board exists before startup completes',
  newGameAt !== -1 && restoreAt > newGameAt && readyAt > restoreAt
    && readyAt > js.lastIndexOf('await initGamePreferences();'));
check('startup accessibility state completes',
  js.includes("boardElement.removeAttribute('aria-busy')")
    && js.includes("document.body.removeAttribute('aria-busy')"));
check('new-game control unlocks only when ready',
  /id="face-button"[^>]+disabled/.test(html)
    && js.includes('faceButton.disabled = false'));

console.log(`startup-presentation: all ${checks} checks passed`);
