'use strict';
// A tolerance check that fails a test when `Math.abs(actual - want) > tol`
// passes when actual is NaN, since every comparison with NaN is false; a
// broken measurement then looks correct (audits 893, 899). Whether a
// comparison is safe depends on where it sits (`assert(Math.abs(d) > tol)`
// fails on NaN; `if (Math.abs(d) > tol) throw` passes it; parentheses, line
// breaks and helpers change nothing), which no text pattern decides (audits
// 926, 930, 932). So this test asks the tests themselves.
//
// Every test CI runs (tests/*-test.js) first runs unchanged under a hook and
// must pass; the hook records each tests/ .js file the run reads, whether by
// require, by fs and vm, or in a child node process. Then each `Math.abs`
// reference in those files (any spacing or comments around the dot, `?.`,
// calls and plain references such as `.map(Math.abs)`) is replaced in turn
// by a function that returns NaN and records that it was called, and every
// test that reads the file runs again: a test that called it and still
// passed is blind there, whatever other tests do. A test that failed without
// calling it was broken by the rewrite itself, and a run killed at the
// timeout or by a signal is unchecked; both are reported, never counted as
// detections. Reaching abs another way (`.abs` off anything but Math, the
// string "abs", destructuring abs, `with (Math)`) is refused. Browser checks
// and the product code the tests exercise are outside it.
//
// Usage: node tests/tolerance-checks-test.js

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = __dirname;
const self = path.basename(__filename);
const GAP = String.raw`(?:\s|/\*[\s\S]*?\*/|//[^\n]*(?:\n|$))*`;
const REFERENCE = new RegExp(String.raw`\bMath` + GAP + String.raw`(\?\.|\.)` + GAP + String.raw`abs\b`, 'g');
const ANY_ABS_MEMBER = new RegExp(String.raw`(?:\?\.|\.)` + GAP + String.raw`abs\b`, 'g');
const OTHER_ROUTES = [
  [/['"`]abs['"`]/, 'the string "abs"'],
  [new RegExp(String.raw`\{[^{}]*\babs\b[^{}]*\}` + GAP + '='), 'destructuring abs'],
  [new RegExp(String.raw`\bwith` + GAP + String.raw`\(` + GAP + String.raw`Math\b`), 'with (Math)'],
];
const NAN_KEY = 'tolerance-checks-nan';
const TIMEOUT_MS = 120000;

// The preload for one run, in force for the test and every node process it
// starts (NODE_OPTIONS is node's own channel for that): it gives Math a NaN
// function under NAN_KEY that marks `markTo` when called, records to
// `recordTo` each .js file under `within` read through fs.readFileSync
// (require reads modules the same way), and returns `target` with its nth
// Math.abs reference pointing at the NaN function.
function hookSource({ target, nth, recordTo, markTo, within }) {
  return `'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const target = ${JSON.stringify(target)};
const nth = ${JSON.stringify(nth)};
const recordTo = ${JSON.stringify(recordTo)};
const markTo = ${JSON.stringify(markTo)};
const within = ${JSON.stringify(within + path.sep)};
const REFERENCE = new RegExp(${JSON.stringify(REFERENCE.source)}, 'g');
let marked = false;
Object.defineProperty(Math, Symbol.for(${JSON.stringify(NAN_KEY)}), {
  value: function nanAbs() {
    if (!marked) {
      marked = true;
      fs.appendFileSync(markTo, 'x');
    }
    return NaN;
  },
});
const seen = new Set();
const read = fs.readFileSync;
fs.readFileSync = function readFileSync(file) {
  const result = read.apply(this, arguments);
  if (typeof file !== 'string' && !(file instanceof URL) && !Buffer.isBuffer(file)) return result;
  const full = path.resolve(file instanceof URL ? fileURLToPath(file) : String(file));
  if (!full.startsWith(within) || !full.endsWith('.js')) return result;
  if (!seen.has(full)) {
    seen.add(full);
    fs.appendFileSync(recordTo, full + '\\n');
  }
  if (full !== target) return result;
  const text = typeof result === 'string' ? result : result.toString('utf8');
  let k = -1;
  const rewritten = text.replace(REFERENCE, (match, dot) => (++k !== nth ? match
    : 'Math' + (dot === '?.' ? '?.' : '') + '[Symbol.for(${JSON.stringify(NAN_KEY).replace(/"/g, '\\"')})]'
      + '\\n'.repeat((match.match(/\\n/g) || []).length)));
  if (k < nth) throw new Error('no Math.abs reference ' + nth + ' in ' + full);
  return typeof result === 'string' ? rewritten : Buffer.from(rewritten);
};
`;
}

let runCount = 0;
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tolerance-checks-'));
process.on('exit', () => fs.rmSync(workDir, { recursive: true, force: true }));

// Resolves to { outcome: 'passes' | 'fails' | 'stalled', called, read }.
function run(entry, { target = null, nth = 0, within, timeoutMs }) {
  const id = runCount++;
  const hook = path.join(workDir, 'hook-' + id + '.js');
  const recordTo = path.join(workDir, 'read-' + id + '.txt');
  const markTo = path.join(workDir, 'called-' + id + '.txt');
  fs.writeFileSync(hook, hookSource({ target, nth, recordTo, markTo, within }));
  fs.writeFileSync(recordTo, '');
  const env = { ...process.env, NODE_OPTIONS: ((process.env.NODE_OPTIONS || '') + ' --require ' + hook).trim() };
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry], { cwd: path.dirname(entry), env, stdio: 'ignore' });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.on('error', reject);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({
        outcome: timedOut || signal !== null ? 'stalled' : code === 0 ? 'passes' : 'fails',
        called: fs.existsSync(markTo),
        read: [...new Set(fs.readFileSync(recordTo, 'utf8').split('\n').filter(Boolean))],
      });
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

const lineOf = (source, index) => source.slice(0, index).split('\n').length;

// Each test's baseline, then every Math.abs reference in the files the tests
// read, run under each test that reads it. Returns what it found; throws if
// a file reaches abs another way.
async function audit(entries, within, timeoutMs) {
  const limit = os.availableParallelism();
  const baseline = await inParallel(entries.map((entry) => () => run(entry, { within, timeoutMs })), limit);
  const broken = entries.filter((entry, i) => baseline[i].outcome !== 'passes');
  if (broken.length > 0) return { broken: broken.map((entry) => path.relative(within, entry)) };
  const readers = new Map();
  entries.forEach((entry, i) => {
    for (const file of baseline[i].read) {
      if (path.basename(file) === self && within === dir) continue;
      if (!readers.has(file)) readers.set(file, []);
      readers.get(file).push(entry);
    }
  });
  const places = [];
  for (const [file, fileReaders] of [...readers].sort(([a], [b]) => a.localeCompare(b))) {
    const source = fs.readFileSync(file, 'utf8');
    const name = path.relative(within, file);
    const references = [...source.matchAll(REFERENCE)];
    for (const member of source.matchAll(ANY_ABS_MEMBER)) {
      const at = member.index + member[0].length;
      if (!references.some((ref) => ref.index + ref[0].length === at)) {
        throw new Error(name + ':' + lineOf(source, member.index) + ' reaches abs off something other than Math');
      }
    }
    for (const [pattern, route] of OTHER_ROUTES) {
      const match = pattern.exec(source);
      if (match !== null) throw new Error(name + ':' + lineOf(source, match.index) + ' reaches abs through ' + route);
    }
    references.forEach((ref, nth) => places.push({ file, nth, fileReaders,
      where: name + ':' + lineOf(source, ref.index) + ': ' + source.split('\n')[lineOf(source, ref.index) - 1].trim() }));
  }
  const runs = await inParallel(places.flatMap((place) => place.fileReaders.map((entry) => async () =>
    ({ place, entry, ...(await run(entry, { target: place.file, nth: place.nth, within, timeoutMs })) }))), limit);
  const found = { broken: [], blind: [], stalled: [], rewriteBroke: [], places: places.length };
  for (const r of runs) {
    const line = r.place.where + '  (under ' + path.relative(within, r.entry) + ')';
    if (r.outcome === 'stalled') found.stalled.push(line);
    else if (r.called && r.outcome === 'passes') found.blind.push(line);
    else if (!r.called && r.outcome === 'fails') found.rewriteBroke.push(line);
  }
  return found;
}

async function sampleAudit(files, timeoutMs) {
  const sampleDir = fs.mkdtempSync(path.join(workDir, 'sample-'));
  for (const [name, source] of Object.entries(files)) fs.writeFileSync(path.join(sampleDir, name), source);
  const entries = Object.keys(files).filter((name) => name.endsWith('-test.js')).map((name) => path.join(sampleDir, name));
  return audit(entries, sampleDir, timeoutMs);
}

(async () => {
  // The check itself, on files written for it.
  const blindFiles = (found) => [...new Set(found.blind.map((line) => line.split(':')[0]))].sort().join();
  const found = await sampleAudit({
    'plain-test.js': 'const d = 0.5; if (Math.abs(d) > 1) throw new Error();',
    'parenthesized-test.js': 'const d = 0.5; if ((Math.abs(d)) > 1) throw new Error();',
    'split-line-test.js': 'const d = 0.5; if (Math.abs(d)\n  >= 1) throw new Error();',
    'spaced-test.js': 'const d = 0.5; if (Math . abs (d) > 1) throw new Error();',
    'commented-test.js': 'const d = 0.5; if (Math/* why */.abs(d) > 1) throw new Error();',
    'optional-test.js': 'const d = 0.5; if (Math?.abs(d) > 1) throw new Error();',
    'global-test.js': 'const d = 0.5; if (globalThis.Math.abs(d) > 1) throw new Error();',
    'reference-test.js': 'if ([0.5].map(Math.abs)[0] > 1) throw new Error();',
    'differ-test.js': 'const d = 2; if (Math.abs(d) < 1) throw new Error("should differ");',
    'main-test.js': 'require("assert")(require.main === module); if (Math.abs(0.5) > 1) throw new Error();',
    'safe-test.js': 'const d = 0.5; if (!(Math.abs(d) <= 1)) throw new Error();',
    'assert-test.js': 'require("assert")(Math.abs(2) > 1);',
    'unreached-test.js': 'if (process.argv.length > 99) Math.abs(1);',
    'blind-helper.js': 'module.exports = (a, b) => { if (Math.abs(a - b) > 0.1) throw new Error(); };',
    'helper-user-test.js': 'require("./blind-helper.js")(1, 1);',
    'safe-helper.js': 'module.exports = (a, b) => { if (!(Math.abs(a - b) <= 0.1)) throw new Error(); };',
    'safe-helper-user-test.js': 'require("./safe-helper.js")(1, 1);',
    'vm-helper.js': 'if (Math.abs(0.5) > 1) throw new Error();',
    'vm-user-test.js': 'require("vm").runInThisContext(require("fs").readFileSync(require("path").join(__dirname, "vm-helper.js"), "utf8"));',
    'child-helper.js': 'if (Math.abs(0.5) > 1) process.exit(1);',
    'child-user-test.js': 'require("child_process").execFileSync(process.execPath, [require("path").join(__dirname, "child-helper.js")]);',
    // One test catching a NaN in a shared helper does not excuse another.
    'shared-helper.js': 'module.exports = (d) => Math.abs(d);',
    'catching-user-test.js': 'require("assert")(require("./shared-helper.js")(0.5) <= 1);',
    'blind-user-test.js': 'if (require("./shared-helper.js")(0.5) > 1) throw new Error();',
    // A test reading its own text sees the rewrite: it fails without the NaN.
    'self-reading-test.js': 'const keep = "Math.abs"; if (require("fs").readFileSync(__filename, "utf8").includes("Symbol" + ".for")) throw new Error();',
  }, 20000);
  const wantBlind = ['blind-helper.js', 'child-helper.js', 'commented-test.js', 'differ-test.js', 'global-test.js',
    'main-test.js', 'optional-test.js', 'parenthesized-test.js', 'plain-test.js', 'reference-test.js',
    'shared-helper.js', 'spaced-test.js', 'split-line-test.js', 'vm-helper.js'].join();
  if (found.broken.length > 0 || found.stalled.length > 0 || blindFiles(found) !== wantBlind
    || found.blind.filter((line) => line.startsWith('shared-helper.js')).join().indexOf('blind-user-test.js') === -1
    || found.blind.some((line) => line.includes('catching-user-test.js'))
    || found.rewriteBroke.length !== 1 || !found.rewriteBroke[0].startsWith('self-reading-test.js')) {
    throw new Error('the NaN check misreads its samples: ' + JSON.stringify(found, null, 1));
  }
  const stall = await sampleAudit({ 'stall-test.js': 'const d = 0.5; while (!(Math.abs(d) <= 1)) {}' }, 2000);
  if (stall.stalled.length !== 1 || stall.blind.length !== 0) throw new Error('a stall reads as: ' + JSON.stringify(stall));
  const broken = await sampleAudit({ 'broken-test.js': 'process.exit(3);' }, 2000);
  if (broken.broken.join() !== 'broken-test.js') throw new Error('a test failing unchanged reads as: ' + JSON.stringify(broken));
  for (const source of ['const m = { abs: (x) => x }; m.abs(1);', 'Math["abs"](1);', 'const { abs } = Math; abs(1);']) {
    let refused = null;
    try {
      await sampleAudit({ 'route-test.js': source }, 2000);
    } catch (error) {
      refused = error.message;
    }
    if (refused === null || !/reaches abs/.test(refused)) throw new Error('not refused: ' + source);
  }

  const entries = fs.readdirSync(dir).filter((f) => f.endsWith('-test.js') && f !== self).sort()
    .map((f) => path.join(dir, f));
  const result = await audit(entries, dir, TIMEOUT_MS);
  const problems = [];
  if (result.broken.length > 0) problems.push('tests that fail unchanged under the hook: ' + result.broken.join(', '));
  if (result.stalled.length > 0) problems.push('runs that stalled or were killed, so a NaN there is unchecked:\n' + result.stalled.join('\n'));
  if (result.rewriteBroke.length > 0) problems.push('tests the rewrite broke without the NaN being used:\n' + result.rewriteBroke.join('\n'));
  if (result.blind.length > 0) problems.push('tests that pass with this Math.abs returning NaN (write !(Math.abs(...) <= tol)):\n' + result.blind.join('\n'));
  if (problems.length > 0) throw new Error(problems.join('\n'));
  console.log(`tolerance-checks-test: each of ${result.places} Math.abs references fails every test that uses it when NaN`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
