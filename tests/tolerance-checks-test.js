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
// require or import, by fs (readFileSync, readFile, fs.promises.readFile) and
// vm, or in a child node process. Reading one any other way (open, a stream)
// is refused, since the check could not rewrite it. Then each `Math.abs`
// reference in those files (any spacing or comments around the dot, `?.`,
// calls and plain references such as `.map(Math.abs)`) is replaced in turn
// by a function that returns NaN and records that it was called, and every
// test that reads the file runs again: a test that called it and still
// passed is blind there, whatever other tests do. A test that failed without
// calling it was broken by the rewrite itself, and a run in which any node
// process was killed (at this check's timeout, by a signal, or by a test's
// own timeout on a child) is unchecked; both are reported, never counted as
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
// function under NAN_KEY that marks `markTo` when called; records to
// `recordTo` each .js file under `within` read through readFileSync (require
// and import read modules the same way), readFile or fs.promises.readFile,
// returning `target` with its nth Math.abs reference pointing at the NaN
// function, and each one opened or streamed instead, or imported without
// being read that way (lines "other <file>"); and
// writes "start <pid>" when a process starts and "exit <pid>" once its exit
// handlers have all returned or it exits from inside one, which a process
// killed before then (in a handler, say) never does. A throwing exit handler
// gets no mark: the throw may be caught by code that keeps running, so a
// process whose handler throws counts as not finished.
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
fs.appendFileSync(recordTo, 'start ' + process.pid + '\\n');
const markExit = () => fs.appendFileSync(recordTo, 'exit ' + process.pid + '\\n');
// Every way out of node runs process.emit('exit') or process.reallyExit, so
// the mark goes after both and never ahead of a handler still to run.
const emit = process.emit;
process.emit = function (event) {
  const result = emit.apply(this, arguments);
  if (event === 'exit') markExit();
  return result;
};
const reallyExit = process.reallyExit;
process.reallyExit = function () {
  markExit();
  return reallyExit.apply(this, arguments);
};
// The checked file a path names, or null.
function checked(file) {
  if (typeof file !== 'string' && !(file instanceof URL) && !Buffer.isBuffer(file)) return null;
  const full = path.resolve(file instanceof URL ? fileURLToPath(file) : String(file));
  return full.startsWith(within) && /\\.[cm]?js$/.test(full) ? full : null;
}
const seen = new Set();
function readThrough(full, data) {
  if (!seen.has(full)) {
    seen.add(full);
    fs.appendFileSync(recordTo, 'read ' + full + '\\n');
  }
  if (full !== target) return data;
  const text = typeof data === 'string' ? data : data.toString('utf8');
  let k = -1;
  const rewritten = text.replace(REFERENCE, (match, dot) => (++k !== nth ? match
    : 'Math' + (dot === '?.' ? '?.' : '') + '[Symbol.for(${JSON.stringify(NAN_KEY).replace(/"/g, '\\"')})]'
      + '\\n'.repeat((match.match(/\\n/g) || []).length)));
  if (k < nth) throw new Error('no Math.abs reference ' + nth + ' in ' + full);
  return typeof data === 'string' ? rewritten : Buffer.from(rewritten);
}
const readSync = fs.readFileSync;
// readFileSync opens through fs.openSync, which is not another route.
let insideReadSync = false;
fs.readFileSync = function readFileSync(file) {
  insideReadSync = true;
  let data;
  try {
    data = readSync.apply(this, arguments);
  } finally {
    insideReadSync = false;
  }
  const full = checked(file);
  return full === null ? data : readThrough(full, data);
};
const readAsync = fs.readFile;
fs.readFile = function readFile(file, ...rest) {
  const full = checked(file);
  if (full === null) return readAsync.call(this, file, ...rest);
  const done = rest.pop();
  return readAsync.call(this, file, ...rest, (error, data) => done(error, error ? data : readThrough(full, data)));
};
const readPromise = fs.promises.readFile;
fs.promises.readFile = async function readFile(file, ...rest) {
  const data = await readPromise.call(this, file, ...rest);
  const full = checked(file);
  return full === null ? data : readThrough(full, data);
};
for (const [owner, name] of [[fs, 'openSync'], [fs, 'open'], [fs, 'createReadStream'], [fs.promises, 'open']]) {
  const original = owner[name];
  owner[name] = function (file) {
    const full = checked(file);
    if (full !== null && !(name === 'openSync' && insideReadSync)) fs.appendFileSync(recordTo, 'other ' + full + '\\n');
    return original.apply(this, arguments);
  };
}
require('node:module').registerHooks({
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    if (url.startsWith('file:')) {
      const full = checked(fileURLToPath(url));
      if (full !== null && !seen.has(full)) fs.appendFileSync(recordTo, 'other ' + full + '\\n');
    }
    return result;
  },
});
`;
}

let runCount = 0;
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tolerance-checks-'));
process.on('exit', () => fs.rmSync(workDir, { recursive: true, force: true }));

// Resolves to { outcome: 'passes' | 'fails' | 'stalled', called, read, other,
// killed }: `killed` counts node processes that started but never exited.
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
      const lines = fs.readFileSync(recordTo, 'utf8').split('\n').filter(Boolean).map((line) => line.split(/ (.*)/s));
      const of = (kind) => [...new Set(lines.filter(([k]) => k === kind).map(([, value]) => value))];
      const exited = new Set(of('exit'));
      resolve({
        outcome: timedOut || signal !== null ? 'stalled' : code === 0 ? 'passes' : 'fails',
        called: fs.existsSync(markTo),
        read: of('read'),
        other: of('other'),
        killed: of('start').filter((pid) => !exited.has(pid)).length,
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
  // A test that fails unchanged has nothing to check against, so nothing else runs.
  const broken = entries.flatMap((entry, i) => (baseline[i].outcome !== 'passes'
    ? [path.relative(within, entry) + ' (' + baseline[i].outcome + ')']
    : baseline[i].killed > 0 ? [path.relative(within, entry) + ' (a node process it started did not finish)'] : []));
  if (broken.length > 0) return { broken, blind: [], stalled: [], rewriteBroke: [], places: 0 };
  entries.forEach((entry, i) => {
    if (baseline[i].other.length > 0) {
      throw new Error(path.relative(within, entry) + ' reaches ' + baseline[i].other.map((file) => path.relative(within, file)).join(', ')
        + ' by a route this check cannot rewrite (open, a stream, import); load it with require, readFile or readFileSync');
    }
  });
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
    if (r.outcome === 'stalled' || r.killed > 0) found.stalled.push(line);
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
    'async-helper.js': 'if (Math.abs(0.5) > 1) throw new Error();',
    'async-user-test.js': 'require("fs").promises.readFile(require("path").join(__dirname, "async-helper.js"), "utf8").then((source) => require("vm").runInThisContext(source));',
    'callback-helper.js': 'if (Math.abs(0.5) > 1) throw new Error();',
    'callback-user-test.js': 'require("fs").readFile(require("path").join(__dirname, "callback-helper.js"), "utf8", (error, source) => { if (error) throw error; require("vm").runInThisContext(source); });',
    'buffer-helper.js': 'if (Math.abs(0.5) > 1) throw new Error();',
    'buffer-user-test.js': 'require("vm").runInThisContext(String(require("fs").readFileSync(require("path").join(__dirname, "buffer-helper.js"))));',
    'imported-helper.js': 'if (Math.abs(0.5) > 1) throw new Error();',
    'import-user-test.js': 'import(require("path").join(__dirname, "imported-helper.js"));',
    'module-helper.mjs': 'if (Math.abs(0.5) > 1) throw new Error();\nexport default 1;',
    'module-user-test.js': 'import(require("path").join(__dirname, "module-helper.mjs"));',
    'child-user-test.js': 'require("child_process").execFileSync(process.execPath, [require("path").join(__dirname, "child-helper.js")]);',
    // One test catching a NaN in a shared helper does not excuse another.
    'shared-helper.js': 'module.exports = (d) => Math.abs(d);',
    'catching-user-test.js': 'require("assert")(require("./shared-helper.js")(0.5) <= 1);',
    'blind-user-test.js': 'if (require("./shared-helper.js")(0.5) > 1) throw new Error();',
    // A test reading its own text sees the rewrite: it fails without the NaN.
    'self-reading-test.js': 'const keep = "Math.abs"; if (require("fs").readFileSync(__filename, "utf8").includes("Symbol" + ".for")) throw new Error();',
  }, 20000);
  const wantBlind = ['async-helper.js', 'blind-helper.js', 'buffer-helper.js', 'callback-helper.js', 'child-helper.js',
    'commented-test.js', 'differ-test.js', 'global-test.js', 'imported-helper.js', 'module-helper.mjs',
    'main-test.js', 'optional-test.js', 'parenthesized-test.js', 'plain-test.js', 'reference-test.js',
    'shared-helper.js', 'spaced-test.js', 'split-line-test.js', 'vm-helper.js'].sort().join();
  if (found.broken.length > 0 || found.stalled.length > 0 || blindFiles(found) !== wantBlind
    || found.blind.filter((line) => line.startsWith('shared-helper.js')).join().indexOf('blind-user-test.js') === -1
    || found.blind.some((line) => line.includes('catching-user-test.js'))
    || found.rewriteBroke.length !== 1 || !found.rewriteBroke[0].startsWith('self-reading-test.js')) {
    throw new Error('the NaN check misreads its samples: ' + JSON.stringify(found, null, 1));
  }
  const stall = await sampleAudit({ 'stall-test.js': 'const d = 0.5; while (!(Math.abs(d) <= 1)) {}' }, 2000);
  if (stall.stalled.length !== 1 || stall.blind.length !== 0) throw new Error('a stall reads as: ' + JSON.stringify(stall));
  // A child the test itself times out is killed: unchecked, though the test fails.
  const childStall = await sampleAudit({
    'stalling-helper.js': 'const d = 0.5; while (!(Math.abs(d) <= 1)) {}',
    'timeout-user-test.js': 'try { require("child_process").execFileSync(process.execPath, [require("path").join(__dirname, "stalling-helper.js")], { timeout: 1000 }); } catch (error) { process.exit(1); }',
  }, 10000);
  if (childStall.stalled.length !== 1 || childStall.blind.length !== 0 || childStall.rewriteBroke.length !== 0) {
    throw new Error('a child killed by its test reads as: ' + JSON.stringify(childStall));
  }
  // Likewise when the NaN stalls a child in an exit handler registered after the hook's.
  const exitStall = await sampleAudit({
    'exit-stalling-helper.js': 'process.on("exit", () => { while (!(Math.abs(0.5) <= 1)) {} });',
    'exit-timeout-user-test.js': 'try { require("child_process").execFileSync(process.execPath, [require("path").join(__dirname, "exit-stalling-helper.js")], { timeout: 1000 }); } catch (error) { process.exit(1); }',
  }, 10000);
  if (exitStall.stalled.length !== 1 || exitStall.blind.length !== 0 || exitStall.rewriteBroke.length !== 0) {
    throw new Error('a child killed in an exit handler reads as: ' + JSON.stringify(exitStall));
  }
  // And when a child goes on past an exit handler's throw, which it caught, into the NaN's stall.
  const caughtExit = await sampleAudit({
    'caught-exit-helper.js': 'process.once("exit", () => { throw new Error("cleanup"); });\ntry { process.exit(0); } catch {}\nwhile (!(Math.abs(0.5) <= 1)) {}\nprocess.exit(0);',
    'caught-exit-user-test.js': 'try { require("child_process").execFileSync(process.execPath, [require("path").join(__dirname, "caught-exit-helper.js")], { timeout: 1000 }); } catch (error) { process.exit(1); }',
  }, 10000);
  if (caughtExit.stalled.length !== 1 || caughtExit.blind.length !== 0 || caughtExit.rewriteBroke.length !== 0) {
    throw new Error('a child stalled after a caught exit-handler throw reads as: ' + JSON.stringify(caughtExit));
  }
  // A child that dies of its exit handler's throw cannot be told from one killed there.
  const throwingExit = await sampleAudit({
    'throwing-exit-helper.js': 'process.on("exit", () => { throw new Error("cleanup"); });',
    'throwing-exit-user-test.js': 'try { require("child_process").execFileSync(process.execPath, [require("path").join(__dirname, "throwing-exit-helper.js")], { stdio: "ignore" }); } catch (error) {}',
  }, 10000);
  if (throwingExit.broken.join() !== 'throwing-exit-user-test.js (a node process it started did not finish)'
    || throwingExit.stalled.length !== 0 || throwingExit.blind.length !== 0 || throwingExit.rewriteBroke.length !== 0) {
    throw new Error('a child whose exit handler throws reads as: ' + JSON.stringify(throwingExit));
  }
  const broken = await sampleAudit({ 'broken-test.js': 'process.exit(3);' }, 2000);
  if (broken.broken.join() !== 'broken-test.js (fails)') throw new Error('a test failing unchanged reads as: ' + JSON.stringify(broken));
  for (const [files, why] of [
    [{ 'route-test.js': 'const m = { abs: (x) => x }; m.abs(1);' }, /reaches abs/],
    [{ 'route-test.js': 'Math["abs"](1);' }, /reaches abs/],
    [{ 'route-test.js': 'const { abs } = Math; abs(1);' }, /reaches abs/],
    [{ 'opened-helper.js': 'if (Math.abs(0.5) > 1) throw new Error();',
      'route-test.js': 'require("fs").closeSync(require("fs").openSync(require("path").join(__dirname, "opened-helper.js")));' },
    /cannot rewrite/],
    [{ 'streamed-helper.js': 'if (Math.abs(0.5) > 1) throw new Error();',
      'route-test.js': 'require("fs").createReadStream(require("path").join(__dirname, "streamed-helper.js")).resume();' },
    /cannot rewrite/],
  ]) {
    let refused = null;
    try {
      await sampleAudit(files, 2000);
    } catch (error) {
      refused = error.message;
    }
    if (refused === null || !why.test(refused)) throw new Error('not refused: ' + JSON.stringify(files) + ' (' + refused + ')');
  }

  const entries = fs.readdirSync(dir).filter((f) => f.endsWith('-test.js') && f !== self).sort()
    .map((f) => path.join(dir, f));
  const result = await audit(entries, dir, TIMEOUT_MS);
  const problems = [];
  if (result.broken.length > 0) problems.push('tests that fail unchanged under the hook, so nothing was checked: ' + result.broken.join(', '));
  if (result.stalled.length > 0) problems.push('runs that stalled or were killed, so a NaN there is unchecked:\n' + result.stalled.join('\n'));
  if (result.rewriteBroke.length > 0) problems.push('tests the rewrite broke without the NaN being used:\n' + result.rewriteBroke.join('\n'));
  if (result.blind.length > 0) problems.push('tests that pass with this Math.abs returning NaN (write !(Math.abs(...) <= tol)):\n' + result.blind.join('\n'));
  if (problems.length > 0) throw new Error(problems.join('\n'));
  console.log(`tolerance-checks-test: each of ${result.places} Math.abs references fails every test that uses it when NaN`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
