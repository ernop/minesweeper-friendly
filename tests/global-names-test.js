'use strict';
// Classic scripts on one page, and the scripts a worker imports, share one
// global scope. A second top-level function or var of the same name silently
// replaces the first everywhere, so a new helper can break an unrelated
// caller with no load error. This fails on any global name declared twice
// within one page's scripts (inline ones included), one worker's imports, or
// one script.
//
// V8 itself collects the declarations, so no pattern can miss one:
// - each script runs with `throw 0;` placed after its directive prologue,
//   which stops it before any statement executes but after its functions
//   and vars are bound on a fresh global cleared of its configurable
//   built-ins, so a var or function named like one (Map) is new there too;
// - a shared context per scope rejects a repeated let/const/class the way
//   the browser would;
// - each script compiled (not run) inside a strict block rejects a function
//   declared twice in it, or a function and a var of one name. A var
//   declared twice in one script is one binding assigned twice in that file,
//   not a silent replacement, and is left alone.
// Script discovery refuses forms it cannot read rather than skipping them.
//
// Usage: node tests/global-names-test.js

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const repo = path.join(__dirname, '..');
const PROLOGUE = /^(?:\s|\/\/[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*(?:(['"])use strict\1;?)?/;
const STOP = 0;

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

// The non-configurable globals (NaN, Infinity, undefined, globalThis) stay;
// a declaration of one of them is a load error in strict code.
function globalNames(script) {
  const context = vm.createContext({});
  const global = vm.runInContext('this', context);
  for (const name of Object.getOwnPropertyNames(global)) {
    if (Object.getOwnPropertyDescriptor(global, name).configurable) delete global[name];
  }
  const kept = new Set(Object.getOwnPropertyNames(global));
  declare(context, script);
  return Object.getOwnPropertyNames(global).filter((name) => !kept.has(name));
}

// Inside a strict block a function declaration is lexical, so declaring one
// twice, or beside a var of its name, is a compile error.
function repeatsWithin(script) {
  try {
    new vm.Script("'use strict';{\n" + script.source + '\n}', { filename: script.name });
    return null;
  } catch (error) {
    return error.message;
  }
}

function scopeProblems(scope) {
  const problems = [];
  const owner = new Map();
  for (const script of scope.scripts) {
    const within = repeatsWithin(script);
    if (within !== null) problems.push(script.name + ': ' + within);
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

// A comma-separated list of string literals, each in single or double
// quotes; anything else is refused.
function literalList(text, where) {
  const items = text.split(',').map((item) => item.trim()).filter(Boolean);
  return items.map((item) => {
    const m = item.match(/^(['"])([^'"]*)\1$/);
    if (!m) throw new Error(where + ': not a string literal: ' + item);
    return m[2].split('?')[0];
  });
}

const scopes = [];
const pages = require('child_process').execFileSync('git', ['ls-files', '*.html'], { cwd: repo, encoding: 'utf8' })
  .split('\n').filter(Boolean);
for (const page of pages) {
  const html = fs.readFileSync(path.join(repo, page), 'utf8');
  const scripts = [];
  let inline = 0;
  const tags = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  if (tags.length !== (html.match(/<script\b/gi) || []).length) throw new Error(page + ': a script tag without its end');
  for (const m of tags) {
    if (/\ssrc\b/i.test(m[1])) {
      const src = m[1].match(/\ssrc\s*=\s*(['"])([^'"]+)\1/i);
      if (!src) throw new Error(page + ': unreadable script src in <script' + m[1] + '>');
      if (/^[a-z]+:|^\/\//i.test(src[2])) throw new Error(page + ' loads a script from another origin: ' + src[2]);
      scripts.push(readScript(path.join(repo, path.dirname(page), src[2].split('?')[0])));
    } else {
      inline++;
      scripts.push({ name: page + ' inline script ' + inline, source: m[2] });
    }
  }
  if (scripts.length > 0) scopes.push({ name: page, scripts });
}

// Every worker a shipped file starts, by a literal URL or a constant holding
// one; each worker's importScripts lists, which no imported script repeats.
const shipped = JSON.parse(fs.readFileSync(path.join(repo, 'deploy/runtime-files.json'), 'utf8'))
  .filter((file) => file.endsWith('.js'));
const workers = new Set();
for (const file of shipped) {
  const source = fs.readFileSync(path.join(repo, file), 'utf8');
  const starts = [...source.matchAll(/new\s+(?:Shared)?Worker\s*\(\s*([^,)]+)/g)];
  if (starts.length !== (source.match(/\bnew\s+(?:Shared)?Worker\b/g) || []).length) {
    throw new Error(file + ': a new Worker call this test cannot read');
  }
  for (const m of starts) {
    let arg = m[1].trim();
    if (/^[A-Za-z_$][\w$]*$/.test(arg)) {
      const constant = source.match(new RegExp('^const ' + arg + ' = ([^;]+);', 'm'));
      if (!constant) throw new Error(file + ': worker URL ' + arg + ' is not a constant in that file');
      arg = constant[1];
    }
    workers.add(literalList(arg, file + ' new Worker')[0]);
  }
}
for (const worker of [...workers].sort()) {
  const source = fs.readFileSync(path.join(repo, worker), 'utf8');
  const scripts = [];
  const calls = [...source.matchAll(/\bimportScripts\s*\(([^)]*)\)/g)];
  if (calls.length !== (source.match(/\bimportScripts\b/g) || []).length) {
    throw new Error(worker + ': an importScripts call this test cannot read');
  }
  for (const call of calls) {
    for (const file of literalList(call[1], worker + ' importScripts')) {
      const script = readScript(path.join(repo, file));
      if (/\bimportScripts\b/.test(script.source)) throw new Error(worker + ': imported ' + file + ' imports scripts too');
      scripts.push(script);
    }
  }
  scopes.push({ name: worker, scripts: [...scripts, readScript(path.join(repo, worker))] });
}

// A collection that found nothing would pass every scope: a script with
// each kind of global declaration, a script naming a built-in, and functions
// the game page is known to declare, must be collected in full; a function
// declared twice in one script must be refused.
let failures = 0;
const expectEqual = (label, actual, want) => {
  if (actual !== want) {
    console.log('FAIL  ' + label + ': got ' + actual + ', want ' + want);
    failures++;
  }
};
expectEqual('control script', globalNames({ name: 'control', source: "// a comment first\n'use strict';\n"
  + 'var a = 1, b = 2;\n  function c() {}\nif (a) { var d; }\nconst e = 3;\nclass F {}\n' }).sort().join(','), 'a,b,c,d');
expectEqual('built-in names', globalNames({ name: 'builtin', source: 'function Map() {}\nvar Set = 1;\n' })
  .sort().join(','), 'Map,Set');
expectEqual('repeat within one script',
  /already been declared/.test(repeatsWithin({ name: 'twice', source: 'function f() {}\nfunction f() {}\n' })), true);
expectEqual('function and var of one name',
  /already been declared/.test(repeatsWithin({ name: 'mixed', source: 'var f;\nfunction f() {}\n' })), true);
const gameNames = new Set(scopes.find((scope) => scope.name === 'index.html').scripts.flatMap(globalNames));
for (const known of ['replayTheoryOfMind', 'signedLineDeviation', 'storageFailure']) {
  expectEqual('index.html collects ' + known, gameNames.has(known), true);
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
