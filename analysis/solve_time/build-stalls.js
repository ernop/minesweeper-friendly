#!/usr/bin/env node
// Per-move positions and press-to-press gaps for the stall study
// (stalls.py; method in NOTES.md). For every traced Intermediate and Expert
// Standard game (won or lost) it replays the trace through
// NextMove.gameRows (next-move.js, as build-steps.js does, with this file's
// own hooks; no shipped or pinned file is edited) and writes
// DATA_DIR/stall-moves.jsonl.gz, one line per game:
//   - rows: per effective move after the first reveal,
//     [k, prevT, t, kind, target, index, prevIndex, prevKind, remSafe,
//      prevOpenedZeros, unfocusedMs, offBoardMs, cands], where (prevT, t] is
//     the interval from the previous move taking effect to this one, cands is
//     a flat [index, level, ...] list of the proven candidates on offer
//     (next-move.js levels: 0 counting .. 3 mine total; chords are counting),
//     and unfocusedMs / offBoardMs are measured over that interval.
//   - gaps: every press-to-press gap (ldown or rdown to the next, as
//     build-boards.js's longPressGapsMs) of at least LONG_GAP_FLOOR_MS, as
//     [start, end, rowK, unfocusedMs, offBoardMs]: rowK is the move whose
//     interval holds the gap's ending press (its position was on the board),
//     0 when the press came before the first move's interval, -1 after the
//     last move's.
// Unfocused time: the page not focused or not visible, from the trace's
// initialPageState and page-state events. Off-board time: while focused, the
// last cursor sample lies outside the playing grid (mind-map.js layout
// mapping). A trace without initialPageState (capture version 0) is written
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

// Focused time in (a, b] while the last cursor sample lies off the grid.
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
    const layout = mindMapLayoutAt(layouts, ts[i]);
    if (layout === null) throw new Error(`trace ${trace.endedAt}: no layout at t=${ts[i]}`);
    const [cx, cy] = mindMapToCell(layout, trace.sampleX[i], trace.sampleY[i]);
    if (cx < 0 || cy < 0 || cx >= board.width || cy >= board.height) total += (e - s) - overlapMs(periods, s, e);
  }
  return total;
}

const NO_PAGE_STATE = 'no initialPageState';

function buildGame(trace, board, deps) {
  if (trace.initialPageState === undefined) return { status: NO_PAGE_STATE, rows: [], gaps: [] };
  const periods = unfocusedPeriods(trace);
  const layouts = mindMapLayoutsOf(trace, board);
  const hooks = {
    before: () => ({}),
    start: () => {},
    row: (s, prev) => ({ t: s.t, prevT: prev.t, prevOpenedZeros: prev.openedZeros }),
  };
  const result = NextMove.gameRows(trace, board, deps, hooks);
  if (result.status !== 'replayed') return { status: result.status, rows: [], gaps: [] };
  const rows = result.rows.map((r) => [r.k, r.prevT, r.t, r.kind, r.target, r.index, r.prevIndex, r.prevKind, r.remSafe,
    r.prevOpenedZeros, overlapMs(periods, r.prevT, r.t), offBoardMs(trace, layouts, board, periods, r.prevT, r.t),
    r.cands.flatMap((c) => [c[0], c[3]])]);
  const presses = trace.events.filter((e) => e.kind === 'ldown' || e.kind === 'rdown').map((e) => e.t);
  const gaps = [];
  for (let i = 1; i < presses.length; i++) {
    const [start, end] = [presses[i - 1], presses[i]];
    if (end - start < LONG_GAP_FLOOR_MS) continue;
    let rowK;
    if (rows.length === 0 || end <= rows[0][1]) rowK = 0;
    else if (end > rows[rows.length - 1][2]) rowK = -1;
    else rowK = rows.find((r) => r[1] < end && end <= r[2])[0];
    gaps.push([start, end, rowK, overlapMs(periods, start, end), offBoardMs(trace, layouts, board, periods, start, end)]);
  }
  return { status: result.status, rows, gaps };
}

// Children are forked processes, not worker threads: build-steps.js, whose
// loader this reuses, runs as a worker itself when required from one.
async function main(args) {
  const dataDir = args[0];
  if (dataDir === undefined) throw new Error('usage: node build-stalls.js DATA_DIR [--workers N]');
  const wi = args.indexOf('--workers');
  const workerCount = wi === -1 ? Math.max(1, os.cpus().length - 2) : Number(args[wi + 1]);
  const queue = [];
  const lines = readline.createInterface({ input: fs.createReadStream(path.join(dataDir, 'traces.jsonl.gz')).pipe(zlib.createGunzip()) });
  for await (const line of lines) {
    const mode = /"mode":"([^"]*)"/.exec(line)[1];
    if (MODES.includes(mode)) queue.push(line);
  }
  const out = zlib.createGzip();
  const sink = fs.createWriteStream(path.join(dataDir, 'stall-moves.jsonl.gz'));
  out.pipe(sink);
  const status = {};
  let next = 0;
  await Promise.all(Array.from({ length: workerCount }, () => new Promise((resolve, reject) => {
    const child = fork(__filename, [CHILD_FLAG]);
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

if (require.main === module && process.argv.includes(CHILD_FLAG)) {
  const { deps } = steps.loadModules();
  process.on('message', (line) => {
    if (line === null) process.exit(0);
    process.send(gameLine(JSON.parse(line), deps));
  });
} else if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error);
    process.exit(1);
  });
} else {
  module.exports = { MODES, NO_PAGE_STATE, loadModules: steps.loadModules, unfocusedPeriods, overlapMs, offBoardMs, buildGame, gameLine };
}
