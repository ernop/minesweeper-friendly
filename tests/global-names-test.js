'use strict';
// Classic scripts on one page, and the scripts a worker imports, share one
// global scope. A second top-level function or var of the same name silently
// replaces the first everywhere, so a new helper can break an unrelated
// caller with no load error. This fails on any global name declared twice
// within one page's scripts (inline ones included) or one worker's imports.
//
// V8 itself collects the declarations, so no pattern can miss one: each
// script runs with `throw 0;` placed after its directive prologue, which
// stops it before any statement executes but after its functions and vars
// are bound on the global object. A shared context per scope then rejects a
// repeated let/const/class the way the browser would.
//
// Usage: node tests/global-names-test.js

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const repo = path.join(__dirname, '..');
const PROLOGUE = /^(?:\s|\/\/[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*(?:(['"])use strict\1;?)?/;
const STOP = 0;
const BUILTINS = new Set(Object.getOwnPropertyNames(vm.runInContext('this', vm.createContext({}))));

// Runs a script's declaration step alone in `context`; rethrows anything but
// the stop, such as a SyntaxError for a lexical name declared twice.
function declare(context, script) {
  const head = script.source.match(PROLOGUE)[0];
  try {
    vm.runInContext(head + '\nthrow ' + STOP + ';\n' + script.source.slice(head.length), context,
      { filename: script.name });
  } catch (error) {
    if (error !== STOP) throw error;
  }
}

function globalNames(script) {
  const context = vm.createContext({});
  declare(context, script);
  return Object.getOwnPropertyNames(vm.runInContext('this', context)).filter((name) => !BUILTINS.has(name));
}

function scopeProblems(scope) {
  const problems = [];
  const owner = new Map();
  for (const script of scope.scripts) {
    for (const name of globalNames(script)) {
      if (owner.has(name)) problems.push(name + ' in ' + owner.get(name) + ' and ' + script.name);
      else owner.set(name, script.name);
    }
  }
  const shared = vm.createContext({});
  for (const script of scope.scripts) {
    try {
      declare(shared, script);
    } catch (error) {
      problems.push(script.name + ': ' + error.message);
    }
  }
  return problems;
}

function readScript(file) {
  if (!fs.existsSync(file)) throw new Error('missing script ' + path.relative(repo, file));
  return { name: path.relative(repo, file), source: fs.readFileSync(file, 'utf8') };
}

const scopes = [];
const pages = require('child_process').execFileSync('git', ['ls-files', '*.html'], { cwd: repo, encoding: 'utf8' })
  .split('\n').filter(Boolean);
for (const page of pages) {
  const html = fs.readFileSync(path.join(repo, page), 'utf8');
  const scripts = [];
  let inline = 0;
  for (const m of html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)) {
    const src = m[1].match(/\ssrc="([^"?]+)/);
    if (src) {
      if (/^[a-z]+:/i.test(src[1])) throw new Error(page + ' loads a script from another origin: ' + src[1]);
      scripts.push(readScript(path.join(repo, path.dirname(page), src[1])));
    } else {
      inline++;
      scripts.push({ name: page + ' inline script ' + inline, source: m[2] });
    }
  }
  if (scripts.length > 0) scopes.push({ name: page, scripts });
}
for (const worker of fs.readdirSync(repo).filter((file) => file.endsWith('-worker.js'))) {
  const source = fs.readFileSync(path.join(repo, worker), 'utf8');
  const scripts = [];
  for (const call of source.matchAll(/importScripts\(([^)]*)\)/g)) {
    for (const m of call[1].matchAll(/'([^'?]+)(?:\?[^']*)?'/g)) scripts.push(readScript(path.join(repo, m[1])));
  }
  scopes.push({ name: worker, scripts: [...scripts, readScript(path.join(repo, worker))] });
}

// A collection that found nothing would pass every scope: a script with
// each kind of global declaration, and functions the game page is known to
// declare, must be collected in full.
let failures = 0;
const control = globalNames({ name: 'control', source: "// a comment first\n'use strict';\n"
  + 'var a = 1, b = 2;\n  function c() {}\nif (a) { var d; }\nconst e = 3;\nclass F {}\n' });
if (control.sort().join(',') !== 'a,b,c,d') {
  console.log('FAIL  control script: collected ' + control.join(',') + ', want a,b,c,d');
  failures++;
}
const gameNames = new Set(scopes.find((scope) => scope.name === 'index.html').scripts.flatMap(globalNames));
for (const known of ['replayTheoryOfMind', 'signedLineDeviation', 'storageFailure']) {
  if (!gameNames.has(known)) {
    console.log('FAIL  index.html: the declaration of ' + known + ' was not collected');
    failures++;
  }
}
for (const scope of scopes) {
  const problems = scopeProblems(scope);
  for (const line of problems) console.log('FAIL  ' + scope.name + ': ' + line);
  failures += problems.length;
  console.log('  ' + scope.name + ': ' + scope.scripts.length + ' scripts');
}
if (scopes.length < 14) {
  console.log('FAIL  found only ' + scopes.length + ' pages and workers');
  failures++;
}
if (failures > 0) process.exit(1);
console.log('\nall tests passed');
