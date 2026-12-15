// What a live next-move predictor could know partway into a long interval
// (stall_next_move.py; method in NOTES.md). For
// every traced Intermediate and Expert Standard game it runs build-stalls.js's
// buildGame (the same NextMove.gameRows rows as steps.jsonl.gz, candidates in
// the same order) and writes DATA_DIR/stall-cursor.jsonl.gz, one line per game:
//   - rows: the game's move-row count, to check the join with steps rows;
//   - quiet: for each move row whose interval had no button press (left or
//     right) for more than PREDICT_FLOOR_MS after the previous move took
//     effect, [k, quietMs, cands, cuts]:
//     - quietMs: from the previous move taking effect to the next press;
//     - cands: the row's candidate squares, in its cands order;
//     - cuts: for each prediction time T in PREDICT_MS with quietMs > T,
//       [T, unfocusedMs, offBoardMs, x, y, dwell], measured over
//       [prev.t, prev.t + T): unfocused and off-board time (build-stalls.js's
//       definitions), the cursor at prev.t + T in board-cell units, and per
//       candidate [ms around it before the last second, ms around it in the
//       last second] (NextMove.dwellByCell over the 3x3 block, as the
//       next-move model's dwell features measure before the previous move,
//       but split at every layout change: dwellByCell maps a whole sample
//       interval through the layout at its start, so a scroll or resize
//       between samples would credit the wrong squares).
// Everything in a cut is known at prev.t + T, before the move. No shipped or
// pinned file is edited.
//
// Usage (from analysis/mentation_eval): node build-stall-cursor.js data [--workers N]
'use strict';

const path = require('path');

const stalls = require('../solve_time/build-stalls.js');
const paths = require('../solve_time/build-stall-paths.js');

const NextMove = require(path.join(__dirname, '..', '..', 'next-move.js'));

const PREDICT_MS = Object.freeze([2000, 3000]);
const PREDICT_FLOOR_MS = PREDICT_MS[0];
// The last-second dwell window: where the cursor is now, apart from where it has been.
const LATE_MS = 1000;

// Time from ``t`` to the first press strictly after it; Infinity when none.
function quietAfter(presses, t) {
  let lo = 0;
  let hi = presses.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (presses[mid] <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo < presses.length ? presses[lo] - t : Infinity;
}

// Cursor ms per board cell over [a, b), each piece between layout changes
// mapped through the layout in force over it.
function dwellSplit(trace, layouts, a, b, board) {
  const cuts = [a, ...layouts.map((l) => l.t).filter((t) => t > a && t < b), b];
  const out = new Map();
  for (let i = 0; i + 1 < cuts.length; i++) {
    for (const [cell, ms] of NextMove.dwellByCell(trace, layouts, cuts[i], cuts[i + 1], board)) {
      out.set(cell, (out.get(cell) || 0) + ms);
    }
  }
  return out;
}

function cutAt(trace, layouts, board, periods, prevT, T, cands) {
  const a = prevT;
  const b = prevT + T;
  const early = dwellSplit(trace, layouts, a, b - LATE_MS, board);
  const late = dwellSplit(trace, layouts, b - LATE_MS, b, board);
  const [, x, y] = paths.cursorPath(trace, layouts, b, b + 1)[0];
  return [T, stalls.overlapMs(periods, a, b), stalls.offBoardMs(trace, layouts, board, periods, a, b), x, y,
    cands.map((idx) => [NextMove.dwellAround(early, idx, board.width), NextMove.dwellAround(late, idx, board.width)])];
}

function cursorLine(trace, deps) {
  const board = stalls.BOARDS[trace.mode];
  const g = stalls.buildGame(trace, board, deps);
  const quiet = [];
  if (g.status === 'replayed') {
    const layouts = mindMapLayoutsOf(trace, board); // eslint-disable-line no-undef
    const periods = stalls.unfocusedPeriods(trace);
    const presses = trace.events.filter((e) => e.kind === 'ldown' || e.kind === 'rdown').map((e) => e.t);
    for (const r of g.rows) {
      const [k, prevT] = r;
      const quietMs = quietAfter(presses, prevT);
      if (!(quietMs > PREDICT_FLOOR_MS)) continue;
      if (!Number.isFinite(quietMs)) throw new Error(`trace ${trace.endedAt} move ${k}: no press after the previous move`);
      const cands = r[12].filter((_, i) => i % 2 === 0);
      quiet.push([k, quietMs, cands, PREDICT_MS.filter((T) => quietMs > T)
        .map((T) => cutAt(trace, layouts, board, periods, prevT, T, cands))]);
    }
  }
  return { status: g.status, line: JSON.stringify({ key: trace.mode, endedAt: trace.endedAt, status: g.status,
    rows: g.rows.length, quiet }) };
}

if (require.main === module && process.argv.includes(stalls.CHILD_FLAG)) {
  stalls.childLoop(cursorLine);
} else if (require.main === module) {
  stalls.run(process.argv.slice(2), __filename, 'stall-cursor.jsonl.gz').catch((error) => {
    console.error(error);
    process.exit(1);
  });
} else {
  module.exports = { PREDICT_MS, PREDICT_FLOOR_MS, LATE_MS, quietAfter, dwellSplit, cutAt, cursorLine };
}
