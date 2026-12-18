'use strict';
// A tolerance check that fails a test when `Math.abs(actual - want) > tol`
// passes when actual is NaN, since every comparison with NaN is false; a
// broken measurement then looks correct (audits 893, 899). Whether a
// comparison is safe depends on where it sits (`assert(Math.abs(d) > tol)`
// fails on NaN; `if (Math.abs(d) > tol) throw` passes it; parentheses, line
// breaks and helpers change nothing), which no text pattern decides (audits
// 926, 930). So this test asks the tests: every `Math.abs` reference in a CI
// test (tests/*-test.js) or in a tests/ helper one loads, a call with any
// spacing or a reference such as `.map(Math.abs)`, is replaced in turn by a
// function returning NaN, and the test (for a helper, some test that loads
// it) must then fail. A test still passing has a check there that a NaN
// measurement passes; write it as `!(Math.abs(actual - want) <= tol)`.
//
// Each test runs as `node --require <hook> <test>`, so require.main, argv
// and exit codes are node's own; the hook rewrites the one reference as the
// file loads. First every test runs unchanged through the same hook: it must
// pass, and it records which tests/ files it loads. A run killed at the
// timeout or by a signal is a failure of this check, not a detection.
// `Math[...]` and destructuring `abs` from Math are refused, since no
// reference to replace would remain. Browser checks are outside it (they
// need browsers), and so is the product code the tests exercise.
//
// Usage: node tests/tolerance-checks-test.js

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = __dirname;
const self = path.basename(__filename);
const REFERENCE = /\bMath\s*\.\s*abs\b/g;
const UNREPLACEABLE = [/\bMath\s*\[/, /\{[^{}]*\babs\b[^{}]*\}\s*=\s*Math\b/];
// Keeps the line numbers; a call still evaluates its argument.
const NAN_FUNCTION = '((...ignored) => NaN)';
const TIMEOUT_MS = 120000;

// The preload hook for one run: rewrites the nth Math.abs reference of
// `target` (none when null) and, when `recordTo` is set, writes the files
// under `within` that the run loaded.
function hookSource({ target, nth, recordTo, within }) {
  return `'use strict';
const fs = require('node:fs');
const { registerHooks } = require('node:module');
const { pathToFileURL, fileURLToPath } = require('node:url');
const target = ${JSON.stringify(target === null ? null : pathToFileURLString(target))};
const nth = ${JSON.stringify(nth)};
const recordTo = ${JSON.stringify(recordTo)};
const within = ${JSON.stringify(pathToFileURLString(within) + '/')};
const loaded = new Set();
registerHooks({
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    if (url.startsWith(within)) loaded.add(fileURLToPath(url));
    if (url !== target) return result;
    let seen = -1;
    const source = String(result.source).replace(${REFERENCE}, (match) => (++seen === nth ? ${JSON.stringify(NAN_FUNCTION)} : match));
    if (seen < nth) throw new Error('no Math.abs reference ' + nth + ' in ' + url);
    return { ...result, source };
  },
});
if (recordTo !== null) process.on('exit', () => fs.writeFileSync(recordTo, JSON.stringify([...loaded])));
`;
}

function pathToFileURLString(file) {
  return require('url').pathToFileURL(file).href;
}

let hookCount = 0;
const hookDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tolerance-checks-'));
process.on('exit', () => fs.rmSync(hookDir, { recursive: true, force: true }));

// Resolves to 'passes', 'fails' (a nonzero exit), or 'stalled' (killed at
// the timeout or by a signal), with the files the run loaded when recorded.
function run(entry, { target = null, nth = 0, within = dir, record = false, timeoutMs = TIMEOUT_MS } = {}) {
  const id = hookCount++;
  const hook = path.join(hookDir, 'hook-' + id + '.js');
  const recordTo = record ? path.join(hookDir, 'loaded-' + id + '.json') : null;
  fs.writeFileSync(hook, hookSource({ target, nth, recordTo, within }));
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--require', hook, entry], { cwd: path.dirname(entry), stdio: 'ignore' });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.on('error', reject);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      const outcome = timedOut || signal !== null ? 'stalled' : code === 0 ? 'passes' : 'fails';
      const loaded = recordTo !== null && fs.existsSync(recordTo) ? JSON.parse(fs.readFileSync(recordTo, 'utf8')) : null;
      resolve({ outcome, loaded });
    });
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

function referencesIn(source) {
  return [...source.matchAll(REFERENCE)].map((match) => source.slice(0, match.index).split('\n').length);
}

// For each test, whether it passes unchanged and the tests/ files it loads;
// then, for each Math.abs reference in those files, whether a NaN there makes
// some test that loads the file fail. Returns the blind and stalled places.
async function audit(entries, within, timeoutMs) {
  const baseline = await inParallel(entries.map((entry) => () => run(entry, { within, record: true, timeoutMs })),
    os.availableParallelism());
  const broken = entries.filter((entry, i) => baseline[i].outcome !== 'passes' || baseline[i].loaded === null);
  if (broken.length > 0) {
    return { broken: broken.map((entry) => path.relative(within, entry)), blind: [], stalled: [], places: 0 };
  }
  const users = new Map();
  entries.forEach((entry, i) => {
    for (const file of baseline[i].loaded) {
      if (path.basename(file) === self && within === dir) continue;
      if (!users.has(file)) users.set(file, []);
      users.get(file).push(entry);
    }
  });
  const places = [];
  for (const [file, fileUsers] of [...users].sort(([a], [b]) => a.localeCompare(b))) {
    const source = fs.readFileSync(file, 'utf8');
    for (const pattern of UNREPLACEABLE) {
      if (pattern.test(source)) throw new Error(path.relative(within, file) + ' reaches Math.abs other than by name: ' + pattern);
    }
    referencesIn(source).forEach((line, nth) => places.push({ file, line, nth, fileUsers,
      text: source.split('\n')[line - 1].trim() }));
  }
  const runs = await inParallel(places.flatMap((place) => place.fileUsers.map((entry) => async () =>
    ({ place, outcome: (await run(entry, { target: place.file, nth: place.nth, within, timeoutMs })).outcome }))),
  os.availableParallelism());
  const where = (place) => path.relative(within, place.file) + ':' + place.line + ': ' + place.text;
  const blind = [], stalled = [];
  for (const place of places) {
    const outcomes = runs.filter((r) => r.place === place).map((r) => r.outcome);
    if (outcomes.includes('fails')) continue;
    (outcomes.includes('stalled') ? stalled : blind).push(where(place));
  }
  return { broken: [], blind, stalled, places: places.length };
}

(async () => {
  // The check itself, on files written for it: each NaN-blind form is
  // reported, each safe one is not, and a stall or a test failing unchanged
  // is never taken for a detection.
  const sampleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tolerance-sample-'));
  process.on('exit', () => fs.rmSync(sampleDir, { recursive: true, force: true }));
  const samples = {
    'blind-test.js': 'const d = 0.5; if (Math.abs(d) > 1) throw new Error();',
    'parenthesized-test.js': 'const d = 0.5; if ((Math.abs(d)) > 1) throw new Error();',
    'split-line-test.js': 'const d = 0.5; if (Math.abs(d)\n  >= 1) throw new Error();',
    'spaced-test.js': 'const d = 0.5; if (Math . abs (d) > 1) throw new Error();',
    'reference-test.js': 'if ([0.5].map(Math.abs)[0] > 1) throw new Error();',
    'differ-test.js': 'const d = 2; if (Math.abs(d) < 1) throw new Error("should differ");',
    'main-test.js': 'require("assert")(require.main === module); if (Math.abs(0.5) > 1) throw new Error();',
    'safe-test.js': 'const d = 0.5; if (!(Math.abs(d) <= 1)) throw new Error();',
    'assert-test.js': 'require("assert")(Math.abs(2) > 1);',
    'blind-helper.js': 'module.exports = (a, b) => { if (Math.abs(a - b) > 0.1) throw new Error(); };',
    'helper-user-test.js': 'require("./blind-helper.js")(1, 1);',
    'safe-helper.js': 'module.exports = (a, b) => { if (!(Math.abs(a - b) <= 0.1)) throw new Error(); };',
    'safe-helper-user-test.js': 'require("./safe-helper.js")(1, 1);',
  };
  for (const [name, source] of Object.entries(samples)) fs.writeFileSync(path.join(sampleDir, name), source);
  const sampleEntries = Object.keys(samples).filter((name) => name.endsWith('-test.js')).map((name) => path.join(sampleDir, name));
  const found = await audit(sampleEntries, sampleDir, 20000);
  const blindFiles = found.blind.map((place) => place.split(':')[0]).sort();
  const wantBlind = ['blind-helper.js', 'blind-test.js', 'differ-test.js', 'main-test.js', 'parenthesized-test.js',
    'reference-test.js', 'spaced-test.js', 'split-line-test.js'];
  if (found.broken.length > 0 || found.stalled.length > 0 || blindFiles.join() !== wantBlind.join()) {
    throw new Error('the NaN check misreads its samples: ' + JSON.stringify(found));
  }
  const stallDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tolerance-stall-'));
  process.on('exit', () => fs.rmSync(stallDir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(stallDir, 'stall-test.js'), 'const d = 0.5; while (!(Math.abs(d) <= 1)) {}');
  fs.writeFileSync(path.join(stallDir, 'broken-test.js'), 'if (!(Math.abs(0.5) <= 1)) throw new Error(); process.exit(3);');
  const stall = await audit([path.join(stallDir, 'stall-test.js')], stallDir, 2000);
  if (stall.stalled.length !== 1 || stall.blind.length !== 0) throw new Error('a stall reads as: ' + JSON.stringify(stall));
  const broken = await audit([path.join(stallDir, 'broken-test.js')], stallDir, 2000);
  if (broken.broken.join() !== 'broken-test.js') throw new Error('a test failing unchanged reads as: ' + JSON.stringify(broken));

  const entries = fs.readdirSync(dir).filter((f) => f.endsWith('-test.js') && f !== self).sort()
    .map((f) => path.join(dir, f));
  const result = await audit(entries, dir, TIMEOUT_MS);
  if (result.broken.length > 0) throw new Error('tests that fail without any NaN: ' + result.broken.join(', '));
  if (result.stalled.length > 0) {
    throw new Error('runs that stalled or were killed, so a NaN there is unchecked:\n' + result.stalled.join('\n'));
  }
  if (result.blind.length > 0) {
    throw new Error('tests that pass when this Math.abs is NaN (write !(Math.abs(...) <= tol)):\n' + result.blind.join('\n'));
  }
  console.log(`tolerance-checks-test: each of ${result.places} Math.abs references fails a test that loads it when NaN`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
