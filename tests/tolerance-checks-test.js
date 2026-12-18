'use strict';
// A tolerance check that fails a test when `Math.abs(actual - want) > tol`
// passes when actual is NaN, since every comparison with NaN is false; a
// broken measurement then looks correct (audits 893, 899). Whether a
// comparison is safe depends on where it sits (`assert(Math.abs(d) > tol)`
// fails on NaN; `if (Math.abs(d) > tol) throw` passes it; parentheses and
// line breaks change nothing), which no text pattern decides (audit 926).
// So this test asks the tests: it runs each test CI runs once per
// `Math.abs(` in it, with that one call returning NaN, and requires the
// test to fail. A test still passing has a check there that a NaN
// measurement passes; write it as `!(Math.abs(actual - want) <= tol)`.
//
// Browser checks are outside it: they need browsers.
//
// Usage: node tests/tolerance-checks-test.js

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = __dirname;
const self = path.basename(__filename);
const CALL = 'Math.abs(';
// Keeps the argument's evaluation and the line numbers.
const NAN_CALL = '((...ignored) => NaN)(';
const TIMEOUT_MS = 120000;

// Compiles stdin as the module at argv[1], as `require` would load it there.
const RUNNER = [
  "const Module = require('module');",
  "const path = require('path');",
  'const file = process.argv[1];',
  'const m = new Module(file, null);',
  'm.filename = file;',
  'm.paths = Module._nodeModulePaths(path.dirname(file));',
  "m._compile(require('fs').readFileSync(0, 'utf8'), file);",
].join('\n');

function withNan(source, at) {
  return source.slice(0, at) + NAN_CALL + source.slice(at + CALL.length);
}

function callSites(source) {
  const sites = [];
  for (let at = source.indexOf(CALL); at !== -1; at = source.indexOf(CALL, at + 1)) sites.push(at);
  return sites;
}

// Resolves to whether the source, run as the file, passes (exit code 0). A
// run killed at the timeout did not pass.
function passes(file, source) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', RUNNER, file], { stdio: ['pipe', 'ignore', 'ignore'] });
    const timer = setTimeout(() => child.kill('SIGKILL'), TIMEOUT_MS);
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(code === 0);
    });
    child.stdin.end(source);
  });
}

async function inParallel(jobs, limit) {
  const results = new Array(jobs.length);
  let next = 0;
  async function worker() {
    while (next < jobs.length) {
      const i = next++;
      results[i] = await jobs[i]();
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, jobs.length) }, worker));
  return results;
}

(async () => {
  // The runner itself: each NaN-blind form passes with NaN, each safe one fails.
  const synthetic = path.join(dir, 'tolerance-checks-synthetic.js');
  const cases = [
    ['const d = 0.5; if (Math.abs(d) > 1) throw new Error();', true],
    ['const d = 0.5; if ((Math.abs(d)) > 1) throw new Error();', true],
    ['const d = 0.5; if (Math.abs(d)\n  >= 1) throw new Error();', true],
    ['const d = 2; if (Math.abs(d) < 1) throw new Error("should differ");', true],
    ['const d = 0.5; if (!(Math.abs(d) <= 1)) throw new Error();', false],
    ['const d = 2; require("assert")(Math.abs(d) > 1);', false],
    // A relative require resolves from the test's own directory.
    ['const { activeScripts } = require("./html-scripts.js"); if (Math.abs(1) > 2 || !activeScripts) throw new Error();', true],
  ];
  const caseResults = await Promise.all(cases.map(([source]) => passes(synthetic, withNan(source, source.indexOf(CALL)))));
  cases.forEach(([source, blind], i) => {
    if (caseResults[i] !== blind) throw new Error('the NaN run misreads: ' + source);
  });
  const clean = await passes(synthetic, cases[0][0]);
  if (!clean) throw new Error('the runner fails a passing source');

  const jobs = [];
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('-test.js') && f !== self).sort()) {
    const full = path.join(dir, file);
    const source = fs.readFileSync(full, 'utf8');
    for (const at of callSites(source)) {
      const line = source.slice(0, at).split('\n').length;
      jobs.push(async () => ({ where: file + ':' + line, text: source.split('\n')[line - 1].trim(),
        blind: await passes(full, withNan(source, at)) }));
    }
  }
  const results = await inParallel(jobs, os.availableParallelism());
  const blind = results.filter((result) => result.blind);
  if (blind.length > 0) {
    throw new Error('tests that pass when this Math.abs is NaN (write !(Math.abs(...) <= tol)):\n'
      + blind.map((result) => result.where + ': ' + result.text).join('\n'));
  }
  console.log(`tolerance-checks-test: each of ${jobs.length} Math.abs calls fails its test when NaN`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
