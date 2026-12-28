'use strict';

// Verifies every curated playable board in guardian-angel-help-page.js against
// the live GuardianAngel, Solver, and Odds engines (valid layouts, honest
// initial flags, exact protected/unprotected expectations, valid redraws on
// every protected square, and zero IndexedDB/storage dependency).
//
// Run: node tests/guardian-angel-help-test.js

const fs = require('node:fs');
const path = require('node:path');
const GameRandom = require('../rng.js');
const GuardianAngel = require('../guardian-angel.js');
const Solver = require('../solver.js');
const Odds = require('../odds.js');

globalThis.GameRandom = GameRandom;
globalThis.GuardianAngel = GuardianAngel;
globalThis.Solver = Solver;
globalThis.Odds = Odds;

const GuardianAngelHelp = require('../guardian-angel-help-page.js');

let checks = 0;
let failures = 0;
function check(name, condition, detail = '') {
  checks++;
  if (condition) {
    console.log('  ok  ' + name);
  } else {
    failures++;
    console.log('FAIL  ' + name + (detail ? ' (' + detail + ')' : ''));
  }
}

const { EXAMPLES, parseExample } = GuardianAngelHelp;

check('at least 20 curated playable examples across all four groups',
  EXAMPLES.length >= 20
    && new Set(EXAMPLES.map((e) => e.group)).size === 4
    && new Set(EXAMPLES.map((e) => e.id)).size === EXAMPLES.length);

for (const spec of EXAMPLES) {
  const parsed = parseExample(spec);
  const { width, height, mines, revealed, flagged, mineTotal, adjacent } = parsed;
  const view = { width, height, mines: mineTotal, revealed, adjacent };
  const structure = GuardianAngel.buildStructure(view);
  const all = Array.from({ length: width * height }, (_, i) => i);
  const certs = GuardianAngel.certifyEntries(view, all, structure);
  const at = (x, y) => y * width + x;

  // Initial mine layout agrees with every revealed number and mine total.
  check(spec.id + ': initial layout agrees with visible board',
    Solver.layoutAgrees(view, mines));

  // Legally flood-filled position: no revealed 0 touches any covered square.
  const badZeros = [];
  for (let i = 0; i < revealed.length; i++) {
    if (!revealed[i] || adjacent[i] !== 0) continue;
    for (const nb of GuardianAngel.neighbors(i, width, height)) {
      if (!revealed[nb]) badZeros.push((i % width) + ',' + Math.floor(i / width));
    }
  }
  check(spec.id + ': no revealed 0 borders a covered square',
    badZeros.length === 0, badZeros.join(' '));

  // Every pre-flagged true mine (M) is genuinely proven a mine by the numbers.
  const badFlags = [];
  for (let i = 0; i < flagged.length; i++) {
    if (flagged[i] && mines[i] && structure.facts.get(i) !== 1) {
      badFlags.push((i % width) + ',' + Math.floor(i / width));
    }
  }
  check(spec.id + ': every pre-flagged mine is provably a mine',
    badFlags.length === 0, badFlags.join(' '));

  // Every expected protected cell certifies and redraws validly on a mined click.
  if (spec.expectProtected) {
    const rng = GameRandom.fromSeed('1234567890abcdef1234567890abcdef');
    let allProtected = true;
    let allRedrawsValid = true;
    for (const [x, y] of spec.expectProtected) {
      const idx = at(x, y);
      const cert = certs.get(idx);
      if (!cert) {
        allProtected = false;
        continue;
      }
      const redrawn = GuardianAngel.redrawEntry(cert, idx, mines, rng);
      if (redrawn[idx] || !Solver.layoutAgrees(view, redrawn)) {
        allRedrawsValid = false;
      }
    }
    check(spec.id + ': expected protected squares certify and redraw validly',
      allProtected && allRedrawsValid);
  }

  // Every expected unprotected cell returns null from certifyEntries.
  if (spec.expectUnprotected) {
    const unexpected = spec.expectUnprotected.filter(([x, y]) => certs.has(at(x, y)));
    check(spec.id + ': expected unprotected squares do not certify',
      unexpected.length === 0, JSON.stringify(unexpected));
  }

  // Odds analysis succeeds cleanly on every example.
  const odds = Odds.analyzeView(view, { structure });
  check(spec.id + ': exact Odds.analyzeView succeeds', odds.total > 0n);
}

// Verify guardian-angel-help.html links from index.html footer and does not load storage.js
// (browser checks use guardian-angel-help.html as a zero-IndexedDB page on the test origin).
const repo = path.join(__dirname, '..');
const helpHtml = fs.readFileSync(path.join(repo, 'guardian-angel-help.html'), 'utf8');
const indexHtml = fs.readFileSync(path.join(repo, 'index.html'), 'utf8');
check('index.html #site-footer links to guardian-angel-help.html',
  /<p id="site-footer">[\s\S]*?href="guardian-angel-help\.html"[\s\S]*?<\/p>/.test(indexHtml));
check('guardian-angel-help.html does not load storage.js',
  !helpHtml.includes('storage.js'));

console.log(failures === 0 ? `\nguardian-angel-help-test: all ${checks} checks passed` : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
