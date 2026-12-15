#!/usr/bin/env node
// Per-move positions and press-to-press gaps for the stall study
// (stalls.py; method in NOTES.md). For every traced Intermediate and Expert
// Standard game (won or lost) it replays the trace through
// NextMove.gameRows (next-move.js, as build-steps.js does, with this file's
// own hooks; no shipped or pinned file is edited) and writes
// DATA_DIR/stall-moves.jsonl.gz, one line per game:
//   - rows: per effective move after the first reveal,
//     [k, prevT, t, kind, target, index, prevIndex, prevKind, remSafe,
//      prevOpened, unfocusedMs, offBoardMs, cands], where (prevT, t] is
//     the interval from the previous move taking effect to this one,
//     prevOpened the squares the previous move opened, cands a flat
//     [index, level, ...] list of the proven candidates on offer
//     (next-move.js levels: 0 counting .. 3 mine total; chords are counting),
//     and unfocusedMs / offBoardMs are measured over that interval.
//   - gaps: every press-to-press gap (ldown or rdown to the next, as
//     build-boards.js's longPressGapsMs) of at least LONG_GAP_FLOOR_MS, as
//     [start, end, rowK, unfocusedMs, offBoardMs, preGameMs]: rowK is the
//     move whose interval holds the largest part of the gap (the position on
//     the board for most of it), 0 when the largest part came before the
//     first reveal took effect (when the game clock starts), -1 after the
//     last move; preGameMs is the part before the clock started.
// Unfocused time: the page not focused or not visible, from the trace's
// initialPageState and page-state events. Off-board time: while focused, the
// last cursor sample lies outside the playing grid, mapped through the
// layout in force at each moment (mind-map.js layout mapping). A trace without initialPageState (capture version 0) is written
// with status 'no initialPageState' and no rows, so the analysis counts it
// as left out; a gap or interval before the first cursor sample or layout
// throws.
//
// Usage (from analysis/mentation_eval): node ../solve_time/build-stalls.js data [--workers N]
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const zlib = require('zlib');
const { fork } = require('child_process');

const REPO = path.join(__dirname, '..', '..');
const steps = require(path.join(REPO, 'analysis', 'mentation_eval', 'build-steps.js'));
const { LONG_GAP_FLOOR_MS } = require(path.join(__dirname, 'build-boards.js'));
const NextMove = require(path.join(REPO, 'next-move.js'));

const MODES = Object.freeze(['16x16/40@standard', '30x16/99@standard']);
const CHILD_FLAG = '--child';

// Unfocused periods as sorted [start, end) pairs (end Infinity when the page
// never regains focus before the trace ends).
function unfocusedPeriods(trace) {
  if (trace.initialPageState === undefined) throw new Error(`trace ${trace.endedAt}: no initialPageState`);
  const away = (s) => s.hasFocus !== true || s.visibilityState !== 'visible';
  const periods = [];
  let since = away(trace.initialPageState) ? -Infinity : null;
  for (const e of trace.events) {
    if (e.kind !== 'page-state') continue;
    if (away(e) && since === null) since = e.t;
    else if (!away(e) && since !== null) {
      periods.push([since, e.t]);
      since = null;
    }
  }
  if (since !== null) periods.push([since, Infinity]);
  return periods;
}

function overlapMs(periods, a, b) {
  let total = 0;
  for (const [s, e] of periods) {
    const lo = Math.max(s, a);
    const hi = Math.min(e, b);
    if (hi > lo) total += hi - lo;
  }
  return total;
}

// Focused time in (a, b] while the last cursor sample, mapped through the
// layout in force at that moment, lies off the grid.
function offBoardMs(trace, layouts, board, periods, a, b) {
  const ts = trace.sampleT;
  let lo = 0;
  let hi = ts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ts[mid] <= a) lo = mid + 1;
    else hi = mid;
  }
  let i = lo - 1;
  if (i < 0) throw new Error(`trace ${trace.endedAt}: no cursor sample at or before t=${a}`);
  let total = 0;
  for (; i < ts.length && ts[i] < b; i++) {
    const s = Math.max(ts[i], a);
    const e = Math.min(i + 1 < ts.length ? ts[i + 1] : Infinity, b);
    if (e <= s) continue;
    const cuts = [s, ...layouts.map((l) => l.t).filter((t) => t > s && t < e), e];
    for (let j = 0; j + 1 < cuts.length; j++) {
      // mindMapLayoutAt answers the first layout even before it was recorded.
      if (layouts.length === 0 || layouts[0].t > cuts[j]) throw new Error(`trace ${trace.endedAt}: no layout at t=${cuts[j]}`);
      const layout = mindMapLayoutAt(layouts, cuts[j]);
      const [cx, cy] = mindMapToCell(layout, trace.sampleX[i], trace.sampleY[i]);
      if (cx < 0 || cy < 0 || cx >= board.width || cy >= board.height) {
        total += (cuts[j + 1] - cuts[j]) - overlapMs(periods, cuts[j], cuts[j + 1]);
      }
    }
  }
  return total;
}

// The move a gap belongs to: the row whose interval (prevT, t] holds the
// largest part of [start, end] (0 when the part before clockStart, when the
// first reveal took effect, is largest; -1 when the part after the last
// move is), and the part before clockStart.
function assignGap(rows, clockStart, start, end) {
  const preGameMs = Math.max(0, Math.min(end, clockStart) - start);
  let best = 0;
  let bestMs = preGameMs;
  for (const r of rows) {
    const ms = Math.max(0, Math.min(end, r[2]) - Math.max(start, r[1]));
    if (ms > bestMs) [best, bestMs] = [r[0], ms];
  }
  const lastT = rows.length === 0 ? clockStart : rows[rows.length - 1][2];
  if (end - Math.max(start, lastT) > bestMs) best = -1;
  return [best, preGameMs];
}

const NO_PAGE_STATE = 'no initialPageState';

function buildGame(trace, board, deps) {
  if (trace.initialPageState === undefined) return { status: NO_PAGE_STATE, rows: [], gaps: [], ages: [] };
  const periods = unfocusedPeriods(trace);
  const layouts = mindMapLayoutsOf(trace, board);
  let clockStart = null;
  const hooks = {
    before: () => ({}),
    start: (s) => { clockStart = s.t; },
    row: (s, prev) => ({ t: s.t, prevT: prev.t, prevOpened: prev.opened }),
  };
  const result = NextMove.gameRows(trace, board, deps, hooks);
  if (result.status !== 'replayed') return { status: result.status, rows: [], gaps: [], ages: [] };
  if (clockStart === null) throw new Error(`trace ${trace.endedAt}: replayed without a first reveal`);
  const rows = result.rows.map((r) => [r.k, r.prevT, r.t, r.kind, r.target, r.index, r.prevIndex, r.prevKind, r.remSafe,
    r.prevOpened, overlapMs(periods, r.prevT, r.t), offBoardMs(trace, layouts, board, periods, r.prevT, r.t),
    r.cands.flatMap((c) => [c[0], c[3]])]);
  const presses = trace.events.filter((e) => e.kind === 'ldown' || e.kind === 'rdown').map((e) => e.t);
  const gaps = [];
  for (let i = 1; i < presses.length; i++) {
    const [start, end] = [presses[i - 1], presses[i]];
    if (end - start < LONG_GAP_FLOOR_MS) continue;
    const [rowK, preGameMs] = assignGap(rows, clockStart, start, end);
    gaps.push([start, end, rowK, overlapMs(periods, start, end), offBoardMs(trace, layouts, board, periods, start, end),
      preGameMs]);
  }
  // Each candidate's deducible-since age, in the order of the row's cands (build-stall-paths.js).
  const ages = result.rows.map((r) => r.cands.map((c) => c[2]));
  return { status: result.status, rows, gaps, ages };
}

// Children are forked processes, not worker threads: build-steps.js, whose
// loader this reuses, runs as a worker itself when required from one.
// Streams the Intermediate and Expert traces of DATA_DIR through forked
// children of ``file`` (each running childLoop with its own line builder)
// and writes their lines to DATA_DIR/``outName``.
async function run(args, file, outName) {
  const dataDir = args[0];
  if (dataDir === undefined) throw new Error(`usage: node ${path.basename(file)} DATA_DIR [--workers N]`);
  const wi = args.indexOf('--workers');
  const workerCount = wi === -1 ? Math.max(1, os.cpus().length - 2) : Number(args[wi + 1]);
  const queue = [];
  const lines = readline.createInterface({ input: fs.createReadStream(path.join(dataDir, 'traces.jsonl.gz')).pipe(zlib.createGunzip()) });
  for await (const line of lines) {
    const mode = /"mode":"([^"]*)"/.exec(line)[1];
    if (MODES.includes(mode)) queue.push(line);
  }
  const out = zlib.createGzip();
  const sink = fs.createWriteStream(path.join(dataDir, outName));
  out.pipe(sink);
  const status = {};
  let next = 0;
  await Promise.all(Array.from({ length: workerCount }, () => new Promise((resolve, reject) => {
    const child = fork(file, [CHILD_FLAG]);
    const feed = () => child.send(next < queue.length ? queue[next++] : null);
    child.on('message', (msg) => {
      status[msg.status] = (status[msg.status] || 0) + 1;
      out.write(msg.line + '\n');
      feed();
    });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error('child exit ' + code))));
    feed();
  })));
  out.end();
  await new Promise((resolve, reject) => { sink.on('finish', resolve); sink.on('error', reject); });
  console.log(JSON.stringify({ games: queue.length, status }));
}

function gameLine(trace, deps) {
  const g = buildGame(trace, steps.BOARDS[trace.mode], deps);
  return { status: g.status, line: JSON.stringify({ key: trace.mode, endedAt: trace.endedAt,
    outcome: trace.outcome, status: g.status, rows: g.rows, gaps: g.gaps }) };
}

// A forked child: builds one line per trace the parent sends, until it sends null.
function childLoop(lineFn) {
  const { deps } = steps.loadModules();
  process.on('message', (line) => {
    if (line === null) process.exit(0);
    process.send(lineFn(JSON.parse(line), deps));
  });
}

if (require.main === module && process.argv.includes(CHILD_FLAG)) {
  childLoop(gameLine);
} else if (require.main === module) {
  run(process.argv.slice(2), __filename, 'stall-moves.jsonl.gz').catch((error) => {
    console.error(error);
    process.exit(1);
  });
} else {
  module.exports = { MODES, NO_PAGE_STATE, CHILD_FLAG, BOARDS: steps.BOARDS, loadModules: steps.loadModules,
    unfocusedPeriods, overlapMs, offBoardMs, assignGap, buildGame, gameLine, run, childLoop };
}
