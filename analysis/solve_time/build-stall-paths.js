#!/usr/bin/env node
// Candidate ages and cursor paths for the stall-motion study
// (stall_motion.py; method in NOTES.md). For every traced Intermediate and
// Expert Standard game it runs build-stalls.js's buildGame, so its rows and
// gaps are the stall study's (stall-moves.jsonl.gz) line for line, and
// writes DATA_DIR/stall-paths.jsonl.gz, one line per game:
//   - ages: per move row, the deducible-since age of each candidate in the
//     row's cands order (next-move.js: moves since the square was first
//     proven, 0 when the previous move proved it).
//   - paths: for every gap longer than PATH_FLOOR_MS, [gapIndex, points],
//     where points are [t, x, y, layoutChange] cursor positions in
//     board-cell units (mind-map.js layout mapping; 0..width across the
//     grid): the position at the gap's start, then every cursor sample and
//     every layout change inside the gap, each mapped through the layout in
//     force at its time. layoutChange is 1 for a point added because the
//     board moved under a still cursor (scroll or resize), 0 otherwise, so
//     the analysis can tell board movement from hand movement.
// No shipped or pinned file is edited. A path point before the first cursor
// sample or layout throws.
//
// Usage (from analysis/mentation_eval): node ../solve_time/build-stall-paths.js data [--workers N]
'use strict';

const stalls = require('./build-stalls.js');

// The smallest stall cut the analysis reads (stall_motion.py CUTS_MS).
const PATH_FLOOR_MS = 2000;

// Index of the last entry of sorted ``ts`` at or before ``t``; -1 when none.
function lastAtOrBefore(ts, t) {
  let lo = 0;
  let hi = ts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ts[mid] <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

function cursorPath(trace, layouts, a, b) {
  const ts = trace.sampleT;
  let i = lastAtOrBefore(ts, a);
  if (i < 0) throw new Error(`trace ${trace.endedAt}: no cursor sample at or before t=${a}`);
  const times = [[a, 0]];
  for (let j = i + 1; j < ts.length && ts[j] < b; j++) if (ts[j] > a) times.push([ts[j], 0]);
  for (const l of layouts) if (l.t > a && l.t < b) times.push([l.t, 1]);
  times.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const points = [];
  for (const [t, layoutChange] of times) {
    // mindMapLayoutAt answers the first layout even before it was recorded.
    if (layouts.length === 0 || layouts[0].t > t) throw new Error(`trace ${trace.endedAt}: no layout at t=${t}`);
    i = lastAtOrBefore(ts, t);
    const [x, y] = mindMapToCell(mindMapLayoutAt(layouts, t), trace.sampleX[i], trace.sampleY[i]); // eslint-disable-line no-undef
    points.push([t, x, y, layoutChange]);
  }
  return points;
}

function pathLine(trace, deps) {
  const board = stalls.BOARDS[trace.mode];
  const g = stalls.buildGame(trace, board, deps);
  const paths = [];
  if (g.status === 'replayed') {
    const layouts = mindMapLayoutsOf(trace, board); // eslint-disable-line no-undef
    g.gaps.forEach((gap, k) => {
      if (gap[1] - gap[0] > PATH_FLOOR_MS) paths.push([k, cursorPath(trace, layouts, gap[0], gap[1])]);
    });
  }
  return { status: g.status, line: JSON.stringify({ key: trace.mode, endedAt: trace.endedAt, status: g.status,
    rows: g.rows.length, ages: g.ages, paths }) };
}

if (require.main === module && process.argv.includes(stalls.CHILD_FLAG)) {
  stalls.childLoop(pathLine);
} else if (require.main === module) {
  stalls.run(process.argv.slice(2), __filename, 'stall-paths.jsonl.gz').catch((error) => {
    console.error(error);
    process.exit(1);
  });
} else {
  module.exports = { PATH_FLOOR_MS, cursorPath, pathLine };
}
