'use strict';

// Trace metrics, pure: every measurement system computed from the raw
// trace, shared by the motion stats' live rows and after-game charts.

//-------TRACE METRICS: COMPUTATION (pure; shared by live and final)-------

// The session-level mouse-dynamics features, computed in-page from the
// trace. Definitions and literature sources are those of
// analysis/biometrics/extract_features.py — the two implementations are
// kept in step (tests/metrics-biometrics-parity.js compares them on the
// synthetic trace), so a number shown here means exactly what the offline
// pipeline would compute for it.
//
// The same computations serve two views:
// - live: input changes sample the trace for the motion stats; the active
//   game clock advances elapsed-only values using cached input metrics;
// - final: once from reportResult, over the finished trace, for the
//   canonical after-game charts. Same functions,
//   complete data: live and final can never disagree in definition,
//   only in how much of the game they have seen.
//
// A value whose formula needs more data than the trace has yet (no
// strokes, no completed click, zero wall time) is undefined, rendered as
// an en dash — "not yet measurable", never a made-up zero.

// A stroke is a movement bout: event-driven mousemove sampling emits
// nothing while the cursor rests, so a gap >= STROKE_GAP_MS between
// consecutive samples separates two bouts.
const STROKE_GAP_MS = 100;

// The cursor observations a trace keeps beside its samples
// (game/input-trace.js): each was received at the same instant as a later
// one, which replaced it as the sample. sample[k] is the index of the sample
// that replaced observation k. Traces before capture version 3 kept none.
const NO_MERGED_OBSERVATIONS = Object.freeze({ sample: [], x: [], y: [] });

const NO_TRAVEL = new Float64Array(0);

function traceEventIsPress(ev) {
  return ev.kind === 'ldown' || ev.kind === 'rdown' || ev.kind === 'kdown';
}

function traceEventActed(ev) {
  return ev.kind === 'lup'
    || ev.kind === 'rup'
    || ev.kind === 'kdown'
    || (ev.kind === 'rdown' && ev.actsOnRelease !== true && ev.flagOnRelease !== true)
    || (ev.kind === 'ldown' && ev.actedOnDown === true);
}

function storedMergedObservations(stored) {
  return stored.captureVersion >= 3
    ? { sample: stored.mergedSample, x: stored.mergedX, y: stored.mergedY } : NO_MERGED_OBSERVATIONS;
}

// The cursor's travel into each sample, px: straight steps from the sample
// before through each observation the sample replaced, in the order
// received (for sample 0, from the first of them). Every whole-trace or
// clock-window sum of cursor travel adds these: the record's path
// (during-game.js), motion stats' path and bout path/speeds, the trial
// review's path and speed, and the replay's movement speed. Wander reads
// the same merged observations directly across each inter-click span.
// `kept`, when given, is this function's result for the trace's first
// kept.length samples, unchanged since (a live trace's samples before the
// first one it replaced): those entries are copied, not measured again.
function sampleTravelPx(sampleX, sampleY, merged, kept = NO_TRAVEL) {
  const n = sampleX.length;
  const from = Math.min(kept.length, n);
  const travel = new Float64Array(n);
  travel.set(kept.subarray(0, from));
  // The first observation a sample from `from` on replaced: sample[] never
  // decreases.
  let k = 0;
  for (let high = merged.sample.length; k < high;) {
    const middle = (k + high) >> 1;
    if (merged.sample[middle] < from) k = middle + 1;
    else high = middle;
  }
  for (let i = from; i < n; i++) {
    let px = i > 0 ? sampleX[i - 1] : null;
    let py = i > 0 ? sampleY[i - 1] : null;
    let sum = 0;
    for (; k < merged.sample.length && merged.sample[k] === i; k++) {
      if (px !== null) sum += Math.hypot(merged.x[k] - px, merged.y[k] - py);
      px = merged.x[k];
      py = merged.y[k];
    }
    if (px !== null) sum += Math.hypot(sampleX[i] - px, sampleY[i] - py);
    travel[i] = sum;
  }
  return travel;
}

function traceMetricsMean(values) {
  let sum = 0;
  for (const v of values) sum += v;
  return sum / values.length;
}

// The middle value, or the mean of the middle two; undefined for no values.
function medianOf(values) {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Map an angle difference into (-pi, pi] (JS % keeps the sign, so the
// negative branch needs the extra turn).
function wrapAngle(a) {
  let r = (a + Math.PI) % (2 * Math.PI);
  if (r < 0) r += 2 * Math.PI;
  return r - Math.PI;
}

// Features of one movement bout, samples [a, b). A feature whose formula
// needs more points (or displacement) than the bout has is absent. Path and
// speeds read each sample's travel; headings, the step between samples.
function strokeMetrics(t, x, y, travel, a, b) {
  const count = b - a;
  const m = { durationMs: t[b - 1] - t[a] };
  if (count < 2) return m;

  let path = 0;
  const speeds = [];     // px/ms per segment
  const tMid = [];       // segment midpoint times, for the kinematic chain
  const thetas = [];     // heading per segment whose ends differ
  const thetaTMid = [];
  for (let i = a + 1; i < b; i++) {
    const dt = t[i] - t[i - 1];
    const dx = x[i] - x[i - 1];
    const dy = y[i] - y[i - 1];
    path += travel[i];
    speeds.push(travel[i] / dt);
    tMid.push((t[i] + t[i - 1]) / 2);
    if (dx !== 0 || dy !== 0) {
      thetas.push(Math.atan2(dy, dx));
      thetaTMid.push((t[i] + t[i - 1]) / 2);
    }
  }
  m.pathLengthPx = path;
  // Gamboa & Fred 2004: straightness = chord / path, in [0, 1].
  const chord = Math.hypot(x[b - 1] - x[a], y[b - 1] - y[a]);
  if (path > 0) m.straightness = chord / path;
  m.speedMeanPxPerMs = traceMetricsMean(speeds);
  let speedMax = 0;
  for (const s of speeds) if (s > speedMax) speedMax = s;
  m.speedMaxPxPerMs = speedMax;

  // Kinematic chain on segment midpoints: a_i = dv/dt, j_i = da/dt.
  if (count >= 3) {
    const accels = [];
    const accelTMid = [];
    for (let i = 1; i < speeds.length; i++) {
      accels.push((speeds[i] - speeds[i - 1]) / (tMid[i] - tMid[i - 1]));
      accelTMid.push((tMid[i] + tMid[i - 1]) / 2);
    }
    if (count >= 4) {
      const jerks = [];
      for (let i = 1; i < accels.length; i++) {
        jerks.push(Math.abs((accels[i] - accels[i - 1]) / (accelTMid[i] - accelTMid[i - 1])));
      }
      m.jerkMeanPxPerMs3 = traceMetricsMean(jerks);
    }
  }

  // Angular velocity over headings; defined only where the cursor displaced.
  if (thetas.length >= 2) {
    const omegas = [];
    for (let i = 1; i < thetas.length; i++) {
      omegas.push(Math.abs(wrapAngle(thetas[i] - thetas[i - 1]) / (thetaTMid[i] - thetaTMid[i - 1])));
    }
    m.angularVelocityMeanRadPerMs = traceMetricsMean(omegas);
  }
  return m;
}

// Mean over strokes of a per-stroke feature, over the strokes where it is
// defined; undefined when no stroke measured it.
function strokesMean(strokes, key) {
  const values = [];
  for (const s of strokes) if (s[key] !== undefined) values.push(s[key]);
  return values.length > 0 ? traceMetricsMean(values) : undefined;
}

function traceSilenceRatio(movementMs, wallDurationMs) {
  return wallDurationMs > 0 ? 1 - movementMs / wallDurationMs : undefined;
}

function computeTraceMetrics(sampleT, sampleX, sampleY, travel, events, wallDurationMs) {
  const n = sampleT.length;

  const strokes = [];
  let start = 0;
  for (let i = 1; i <= n; i++) {
    if (i === n || sampleT[i] - sampleT[i - 1] >= STROKE_GAP_MS) {
      strokes.push(strokeMetrics(sampleT, sampleX, sampleY, travel, start, i));
      start = i;
    }
  }

  let movementMs = 0;
  for (const s of strokes) movementMs += s.durationMs;
  // Total path over ALL consecutive samples — the jumps across stroke gaps
  // are travel too (the measurement principle: fruitless motion existed).
  let totalPathPx = 0;
  for (let i = 0; i < n; i++) totalPathPx += travel[i];
  let speedMaxPxPerMs;
  for (const s of strokes) {
    if (s.speedMaxPxPerMs !== undefined
        && (speedMaxPxPerMs === undefined || s.speedMaxPxPerMs > speedMaxPxPerMs)) {
      speedMaxPxPerMs = s.speedMaxPxPerMs;
    }
  }

  // Click features from the button-event stream. Pairing rule: each release-
  // acting 'ldown' matches the next 'lup' and each release-acting 'rdown'
  // (swapped mode) matches the next 'rup'; an unseen/refused release ends the
  // open press as no click. Press-acting 'rdown' / 'ldown' count directly.
  // Pause-and-click (Zheng et al. CCS 2011): stillness between the last
  // movement sample and each press, pooled across mouse buttons and key chords.
  let leftClickCount = 0;
  let rightClickCount = 0;
  const holdsMs = [];
  const pausesMs = [];
  let openLdownT = null;
  let openRdownT = null;
  let si = 0; // events and samples are both time-ordered
  for (const ev of events) {
    if (ev.kind === 'layout') continue;
    if (traceEventIsPress(ev)) {
      while (si < n && sampleT[si] <= ev.t) si++;
      if (si > 0) pausesMs.push(ev.t - sampleT[si - 1]);
    }
    if (ev.kind === 'ldown') {
      if (ev.actedOnDown === true) leftClickCount++;
      else openLdownT = ev.t;
    } else if (ev.kind === 'left-release-unseen' || ev.kind === 'left-release-refused') {
      openLdownT = null;
    } else if (ev.kind === 'lup') {
      if (openLdownT !== null) {
        holdsMs.push(ev.t - openLdownT);
        openLdownT = null;
        leftClickCount++;
      } else if (ev.chordOnRelease === true) {
        leftClickCount++;
      }
    } else if (ev.kind === 'rdown') {
      if (ev.actsOnRelease === true || ev.flagOnRelease === true) openRdownT = ev.t;
      else {
        if (ev.actedOnDown === true && ev.chordGesture === true) openLdownT = null;
        rightClickCount++;
      }
    } else if (ev.kind === 'right-release-unseen' || ev.kind === 'right-release-refused') {
      openRdownT = null;
    } else if (ev.kind === 'rup') {
      if (openRdownT !== null) {
        holdsMs.push(ev.t - openRdownT);
        openRdownT = null;
        rightClickCount++;
      } else if (ev.flagGesture === true) {
        rightClickCount++;
      }
    }
  }

  return {
    wallDurationMs: wallDurationMs,
    sampleCount: n,
    strokeCount: strokes.length,
    movementMs: movementMs,
    // Survey vocabulary (arXiv:2208.09061): share of the game spent with
    // the cursor still.
    silenceRatio: traceSilenceRatio(movementMs, wallDurationMs),
    totalPathPx: totalPathPx,
    speedMeanPxPerMs: strokesMean(strokes, 'speedMeanPxPerMs'),
    speedMaxPxPerMs: speedMaxPxPerMs,
    straightness: strokesMean(strokes, 'straightness'),
    jerkMeanPxPerMs3: strokesMean(strokes, 'jerkMeanPxPerMs3'),
    angularVelocityMeanRadPerMs: strokesMean(strokes, 'angularVelocityMeanRadPerMs'),
    leftClickCount: leftClickCount,
    rightClickCount: rightClickCount,
    clickDurationMeanMs: holdsMs.length > 0 ? traceMetricsMean(holdsMs) : undefined,
    pauseAndClickMeanMs: pausesMs.length > 0 ? traceMetricsMean(pausesMs) : undefined,
  };
}

// Sample standard deviation (n-1 denominator, R's sd()); NaN below two
// values, like R.
function traceMetricsSampleSd(values) {
  const n = values.length;
  if (n < 2) return NaN;
  const mean = traceMetricsMean(values);
  let ss = 0;
  for (const v of values) ss += (v - mean) * (v - mean);
  return Math.sqrt(ss / (n - 1));
}

// Mean over segments/movements of a per-item feature, over the items
// where it is defined; undefined when none measured it. NaN values (an
// item measured it but the formula degenerated, e.g. sample entropy with
// no matching windows) propagate into the mean, exactly as R's mean()
// does — the display layer renders NaN as "not measurable".
function itemsMean(items, key) {
  const values = [];
  for (const it of items) if (it[key] !== undefined) values.push(it[key]);
  return values.length > 0 ? traceMetricsMean(values) : undefined;
}

//-------TRACE METRICS: SEGMENTATION (inter-click movements)-------

// The clinical system analyzes inter-click segments: the trajectory from
// the previous click (or trace start) to the next click, the click being
// the segment's response. A click is an 'lup' or 'rdown' event; the
// segment gets the previous click's point prepended (that is where the
// cursor stood) and the click's own point appended unless a sample already
// sits on that instant; segments with fewer than SEGMENT_MIN_SAMPLES
// points carry too little trajectory to measure and are skipped.
const SEGMENT_MIN_SAMPLES = 5;

function traceSegments(sampleT, sampleX, sampleY, events) {
  const segments = [];
  let lower = -Infinity;
  let prev = null;
  let si = 0; // events and samples are both time-ordered
  for (const [clickIndex, ev] of events.entries()) {
    if (!traceEventActed(ev)) continue;
    const t = [];
    const x = [];
    const y = [];
    const rawT = []; // actual mousemove times in the window, for pauses
    let rawOffset = 0; // index in t/x/y where the raw samples start
    if (prev !== null) { t.push(prev.t); x.push(prev.x); y.push(prev.y); rawOffset = 1; }
    while (si < sampleT.length && sampleT[si] <= ev.t) {
      if (sampleT[si] > lower) {
        t.push(sampleT[si]);
        x.push(sampleX[si]);
        y.push(sampleY[si]);
        rawT.push(sampleT[si]);
      }
      si++;
    }
    if (t.length === 0 || t[t.length - 1] < ev.t) {
      t.push(ev.t);
      x.push(ev.x);
      y.push(ev.y);
    }
    if (t.length >= SEGMENT_MIN_SAMPLES) {
      const t0 = t[0];
      segments.push({
        startT: t0,                      // trace time of the segment start
        t: t.map((v) => v - t0),         // segment-relative, like mousetrap
        x: x,
        y: y,
        rawT: rawT,                      // trace time (not rebased)
        rawOffset: rawOffset,            // rawT[i] is the point at t/x/y[rawOffset + i]
        click: ev,
        clickIndex: clickIndex,          // the click's place in events
      });
    }
    lower = ev.t;
    prev = ev;
  }
  return segments;
}

// Signed orthogonal distance of each point from the straight line connecting
// the first and last point of a segment (screen coordinates, y down).
// Positive is below the line for a downward or level movement and above it
// for an upward one; on an exactly vertical line, the left side (the limit
// of a steep line leaning right). The side comes from the cross product with
// the axis, so it holds at every angle: comparing the point's y with its
// projection's reads no side at all on a vertical line.
function signedLineDeviation(x, y) {
  const n = x.length;
  const dev = new Array(n);
  const sx = x[0], sy = y[0];
  const ex = x[n - 1], ey = y[n - 1];
  if (sx === ex && sy === ey) { dev.fill(0); return dev; }
  const dx = ex - sx, dy = ey - sy;
  const orientation = (dx < 0 ? -1 : 1) * (dy < 0 ? -1 : 1) / Math.hypot(dx, dy);
  for (let i = 0; i < n; i++) {
    dev[i] = orientation * (dx * (y[i] - sy) - dy * (x[i] - sx));
  }
  return dev;
}

// Direction reversals along a 1-D series: merge consecutive nonzero steps of
// the same sign into runs; reversals = runs - 1 (0 if never moved).
function countDirectionFlips(values) {
  let runs = 0, lastSign = 0;
  for (let i = 1; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    if (d === 0) continue;
    const sign = d > 0 ? 1 : -1;
    if (sign !== lastSign) { runs++; lastSign = sign; }
  }
  return runs > 0 ? runs - 1 : 0;
}

//-------TRACE METRICS: CLINICAL (Hevelius-style movement features)-------

// The cursor-only subset of the Hevelius 32 (Gajos et al., Movement
// Disorders 2020; definitions and mapping in reference/hevelius/
// FEATURES.md), per inter-click movement (assumption A1: segments from
// traceSegments), aggregated as per-game means over
// the movements where each feature is defined.
//
// Kinematic pipeline, deliberately close to Hevelius's published one:
// resample the trajectory at 100 Hz by linear interpolation, derive
// speed, then acceleration, then jerk, each low-pass filtered at 7 Hz
// with a Kaiser-window FIR (40 dB stopband, the published spec). One
// documented deviation: Hevelius additionally smooths positions with a
// Kalman filter whose parameters the papers do not state, so positions
// here go unsmoothed and the 7 Hz FIR carries all the smoothing.
//
// Not computed in-page: the block-variability features (CoV/SD across
// movements of equal difficulty — our movements have continuously varying
// distance, so those need difficulty residualization first, a modeling
// layer that belongs offline), and click duration (feature 24), which is
// the biometrics set's "hold" row already.
const HEVELIUS_DT_MS = 10;              // 100 Hz resample grid
const HEVELIUS_PAUSE_MS = 100;          // a pause: >= 100 ms between raw events
const HEVELIUS_SUB_START_PXMS = 0.1;    // submovement starts: speed crosses 100 px/s
const HEVELIUS_SUB_QUALIFY_PXMS = 0.5;  // ... and counts only if it reaches 500 px/s

// Modified Bessel function I0 by power series (converges fast for the
// small arguments a Kaiser window uses).
function besselI0(v) {
  let sum = 1;
  let term = 1;
  for (let k = 1; k <= 25; k++) {
    term *= (v / (2 * k)) * (v / (2 * k));
    sum += term;
  }
  return sum;
}

// Windowed-sinc low-pass FIR taps, Kaiser window, normalized to unity DC
// gain. Beta 3.3953 is the Kaiser formula's value for 40 dB stopband
// attenuation; 21 taps spans 0.2 s at 100 Hz.
function kaiserLowpassTaps(numTaps, cutoffHz, sampleHz, beta) {
  const taps = new Array(numTaps);
  const mid = (numTaps - 1) / 2;
  const fc = cutoffHz / sampleHz;
  const denom = besselI0(beta);
  let sum = 0;
  for (let i = 0; i < numTaps; i++) {
    const k = i - mid;
    const sinc = k === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * k) / (Math.PI * k);
    const frac = k / mid;
    taps[i] = sinc * (besselI0(beta * Math.sqrt(1 - frac * frac)) / denom);
    sum += taps[i];
  }
  for (let i = 0; i < numTaps; i++) taps[i] /= sum;
  return taps;
}

const HEVELIUS_FIR = kaiserLowpassTaps(21, 7, 100, 3.3953);

// Zero-phase FIR by symmetric convolution, holding the endpoints past the
// edges (replicate padding) so short movements are not shortened.
function firFilter(values, taps) {
  const n = values.length;
  const half = (taps.length - 1) / 2;
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    let acc = 0;
    for (let k = 0; k < taps.length; k++) {
      let idx = i + k - half;
      if (idx < 0) idx = 0;
      else if (idx >= n) idx = n - 1;
      acc += values[idx] * taps[k];
    }
    out[i] = acc;
  }
  return out;
}

// Linear resample of (t, x, y) onto a uniform dtMs grid from t[0].
function resampleUniform(t, x, y, dtMs) {
  const n = t.length;
  const steps = Math.max(2, Math.floor((t[n - 1] - t[0]) / dtMs) + 1);
  const xs = new Array(steps);
  const ys = new Array(steps);
  let j = 0;
  for (let s = 0; s < steps; s++) {
    const tt = t[0] + s * dtMs;
    while (j < n - 2 && t[j + 1] < tt) j++;
    const frac = Math.min(1, Math.max(0, (tt - t[j]) / (t[j + 1] - t[j])));
    xs[s] = x[j] + (x[j + 1] - x[j]) * frac;
    ys[s] = y[j] + (y[j + 1] - y[j]) * frac;
  }
  return { xs, ys, steps };
}

// The cell under a viewport point, or null off the grid (board-grid.js).
function layoutCellAt(layout, x, y) {
  const grid = BoardGrid.cellGrid(layout);
  const col = Math.floor((x - grid.left) / grid.cellW);
  const row = Math.floor((y - grid.top) / grid.cellH);
  if (col < 0 || col >= layout.boardWidth || row < 0 || row >= layout.boardHeight) return null;
  return row * layout.boardWidth + col;
}

// The board cell rect for a click, from the latest layout snapshot at or
// before the click; null when the click hit no cell or no layout with
// nonzero cell size is known.
function cellRectAt(layout, index) {
  if (layout === null || index === null || index === undefined) return null;
  if (!(layout.width > 0) || !(layout.height > 0)) return null;
  const grid = BoardGrid.cellGrid(layout);
  const col = index % layout.boardWidth;
  const row = Math.floor(index / layout.boardWidth);
  return {
    left: grid.left + col * grid.cellW,
    top: grid.top + row * grid.cellH,
    width: grid.cellW,
    height: grid.cellH,
  };
}

// Merge intervals and total their overlap with [lo, hi].
function overlapMs(intervals, lo, hi) {
  const clipped = intervals
    .map(([a, b]) => [Math.max(a, lo), Math.min(b, hi)])
    .filter(([a, b]) => b > a)
    .sort((p, q) => p[0] - q[0]);
  let total = 0;
  let curLo = null;
  let curHi = null;
  for (const [a, b] of clipped) {
    if (curLo === null || a > curHi) {
      if (curLo !== null) total += curHi - curLo;
      curLo = a;
      curHi = b;
    } else if (b > curHi) {
      curHi = b;
    }
  }
  if (curLo !== null) total += curHi - curLo;
  return total;
}

// Features of one movement. seg times are segment-relative except rawT
// (trace time); helper inputs carry the segment's button intervals and
// press event (trace time) and the target rect at click time.
function heveliusMovement(seg, buttonIntervals, pressT, targetRect) {
  const m = {};
  const relT = seg.t;
  const n = relT.length;
  m.movementTimeMs = relT[n - 1]; // feature 1 (A4: includes deduction time)

  // Pauses (>= 100 ms between raw mousemove events) within the movement:
  // features 31, 32. Hevelius defines the longest pause as 0 when none
  // occurred, so these exist whenever the movement has raw samples.
  const pauses = []; // [startT, endT] in trace time
  for (let i = 1; i < seg.rawT.length; i++) {
    if (seg.rawT[i] - seg.rawT[i - 1] >= HEVELIUS_PAUSE_MS) {
      pauses.push([seg.rawT[i - 1], seg.rawT[i]]);
    }
  }
  if (seg.rawT.length > 0) {
    m.pauseCount = pauses.length;
    m.longestPauseMs = 0;
    for (const [a, b] of pauses) if (b - a > m.longestPauseMs) m.longestPauseMs = b - a;
  }

  // Execution time (3): first to last raw mousemove, minus time the left
  // button was held; without pauses (4): additionally minus the union of
  // pause intervals (a pause while the button was held counts once).
  let execMs;
  let execNoPauseMs;
  if (seg.rawT.length >= 2) {
    const first = seg.rawT[0];
    const last = seg.rawT[seg.rawT.length - 1];
    execMs = last - first - overlapMs(buttonIntervals, first, last);
    execNoPauseMs = last - first
      - overlapMs(buttonIntervals.concat(pauses), first, last);
    m.executionTimeMs = execMs;
    m.executionTimeNoPausesMs = execNoPauseMs;
  }

  // Kinematics on the 100 Hz resampled, 7 Hz low-passed chain.
  const { xs, ys, steps } = resampleUniform(relT, seg.x, seg.y, HEVELIUS_DT_MS);
  const speedRaw = new Array(steps - 1);
  for (let i = 1; i < steps; i++) {
    speedRaw[i - 1] = Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1]) / HEVELIUS_DT_MS;
  }
  const speed = firFilter(speedRaw, HEVELIUS_FIR);
  let peakIdx = 0;
  for (let i = 1; i < speed.length; i++) if (speed[i] > speed[peakIdx]) peakIdx = i;
  m.peakSpeedPxPerMs = speed[peakIdx]; // feature 7

  let accel = [];
  let jerk = [];
  if (speed.length >= 2) {
    const accelRaw = new Array(speed.length - 1);
    for (let i = 1; i < speed.length; i++) {
      accelRaw[i - 1] = (speed[i] - speed[i - 1]) / HEVELIUS_DT_MS;
    }
    accel = firFilter(accelRaw, HEVELIUS_FIR);
    let accMax = accel[0];
    for (const a of accel) if (a > accMax) accMax = a;
    m.peakAccelPxPerMs2 = accMax; // feature 9
    if (accel.length >= 2) {
      const jerkRaw = new Array(accel.length - 1);
      for (let i = 1; i < accel.length; i++) {
        jerkRaw[i - 1] = (accel[i] - accel[i - 1]) / HEVELIUS_DT_MS;
      }
      jerk = firFilter(jerkRaw, HEVELIUS_FIR);
    }
  }

  // Submovement decomposition (fig S2 thresholds) on the smoothed speed.
  const subs = []; // {start, end} as speed indices (end exclusive)
  let subStart = null;
  let subPeak = 0;
  for (let i = 0; i < speed.length; i++) {
    if (subStart === null) {
      if (speed[i] >= HEVELIUS_SUB_START_PXMS) { subStart = i; subPeak = speed[i]; }
    } else {
      if (speed[i] > subPeak) subPeak = speed[i];
      if (speed[i] < HEVELIUS_SUB_START_PXMS) {
        if (subPeak >= HEVELIUS_SUB_QUALIFY_PXMS) subs.push({ start: subStart, end: i });
        subStart = null;
        subPeak = 0;
      }
    }
  }
  if (subStart !== null && subPeak >= HEVELIUS_SUB_QUALIFY_PXMS) {
    subs.push({ start: subStart, end: speed.length });
  }
  m.submovementCount = subs.length; // Table S4's 33rd input
  let main = null;
  for (const sub of subs) {
    if (peakIdx >= sub.start && peakIdx < sub.end) { main = sub; break; }
  }
  if (main !== null) {
    // Feature 21's numeric value is unstated in the papers (see
    // FEATURES.md "Definition status"); this uses its duration.
    m.mainSubmovementMs = (main.end - main.start) * HEVELIUS_DT_MS;
    // Fraction of the main submovement spent accelerating (30), read on
    // the smoothed speed within the submovement.
    let speedPeakInSub = main.start;
    for (let i = main.start; i < main.end; i++) {
      if (speed[i] > speed[speedPeakInSub]) speedPeakInSub = i;
    }
    if (main.end - main.start > 0) {
      m.mainSubAcceleratingFraction =
        (speedPeakInSub - main.start) / (main.end - main.start);
    }
    if (targetRect !== null) {
      const cx = targetRect.left + targetRect.width / 2;
      const cy = targetRect.top + targetRect.height / 2;
      // The sub's end index in position space: speed[i] spans positions
      // i..i+1, so the submovement ends at position index main.end.
      const endPos = Math.min(main.end, steps - 1);
      const startPos = Math.min(main.start, steps - 1);
      m.mainSubEndDistPx = Math.hypot(xs[endPos] - cx, ys[endPos] - cy); // feature 11
      // Fraction of the remaining distance to the target covered along
      // the task axis (12); can exceed 1 on overshoot.
      const ax = seg.x[n - 1] - seg.x[0];
      const ay = seg.y[n - 1] - seg.y[0];
      const axisLen = Math.hypot(ax, ay);
      if (axisLen > 0) {
        const ux = ax / axisLen;
        const uy = ay / axisLen;
        const proj = (px, py) => px * ux + py * uy;
        const remaining = proj(cx, cy) - proj(xs[startPos], ys[startPos]);
        if (remaining !== 0) {
          m.mainSubFractionCovered =
            (proj(xs[endPos], ys[endPos]) - proj(xs[startPos], ys[startPos])) / remaining;
        }
      }
    }
  }

  // Task-axis path statistics (13-17, 19, 20) on the actual pointer
  // samples; the axis is the start-to-end cursor line.
  const dev = signedLineDeviation(seg.x, seg.y);
  let maxDev = 0;
  let absSum = 0;
  let devSum = 0;
  for (const d of dev) {
    if (Math.abs(d) > maxDev) maxDev = Math.abs(d);
    absSum += Math.abs(d);
    devSum += d;
  }
  m.maxAxisDeviationPx = maxDev;                    // 13
  m.movementVariabilityPx = traceMetricsSampleSd(dev); // 14 (SD of deviations)
  m.movementErrorPx = absSum / n;                   // 15
  m.movementOffsetPx = devSum / n;                  // 16
  let crossings = 0;
  let lastSide = 0;
  for (const d of dev) {
    if (d === 0) continue;
    const side = d > 0 ? 1 : -1;
    if (lastSide !== 0 && side !== lastSide) crossings++;
    lastSide = side;
  }
  m.axisCrossings = crossings;                      // 17
  m.directionChanges = countDirectionFlips(dev);    // 19 (orthogonal component)
  const axisProj = new Array(n);
  {
    const ax = seg.x[n - 1] - seg.x[0];
    const ay = seg.y[n - 1] - seg.y[0];
    const axisLen = Math.hypot(ax, ay);
    for (let i = 0; i < n; i++) {
      axisProj[i] = axisLen > 0
        ? ((seg.x[i] - seg.x[0]) * ax + (seg.y[i] - seg.y[0]) * ay) / axisLen
        : 0;
    }
  }
  m.orthogonalDirectionChanges = countDirectionFlips(axisProj); // 20 (parallel component)

  // Target re-entries (18) and verification time (22), when the target
  // rect is known. Verification: last raw move at or before the press
  // that sat inside the target, to the press.
  if (targetRect !== null) {
    const inside = (px, py) => px >= targetRect.left
      && px < targetRect.left + targetRect.width
      && py >= targetRect.top
      && py < targetRect.top + targetRect.height;
    let entries = 0;
    let wasInside = false;
    for (let i = 0; i < n; i++) {
      const now = inside(seg.x[i], seg.y[i]);
      if (now && !wasInside) entries++;
      wasInside = now;
    }
    if (entries > 0) m.targetReentries = entries - 1; // re-entries exclude the first entry
    if (pressT !== null) {
      let lastMoveT = null;
      let lastInside = false;
      for (let i = 0; i < seg.rawT.length; i++) {
        if (seg.rawT[i] > pressT) break;
        lastMoveT = seg.rawT[i];
        const pi = seg.rawOffset + i;
        lastInside = inside(seg.x[pi], seg.y[pi]);
      }
      if (lastMoveT !== null && lastInside) m.verificationTimeMs = pressT - lastMoveT;
    }
  }

  // Normalized jerk (28) and without pauses (29): (ET_np)^3 / v_peak^2
  // times the integral of squared jerk; 29 drops integrand samples lying
  // inside a pause. ET is execution time without pauses in both, per the
  // published formula.
  if (jerk.length > 0 && execNoPauseMs !== undefined && m.peakSpeedPxPerMs > 0) {
    let integral = 0;
    let integralNoPause = 0;
    for (let i = 0; i < jerk.length; i++) {
      const contrib = jerk[i] * jerk[i] * HEVELIUS_DT_MS;
      integral += contrib;
      // jerk[i] sits at resample step i (trace time seg.startT + i*dt,
      // up to the chain's small alignment); paused spans contribute no
      // real motion, so 29 excludes them.
      const tAbs = seg.startT + i * HEVELIUS_DT_MS;
      let paused = false;
      for (const [a, b] of pauses) {
        if (tAbs >= a && tAbs <= b) { paused = true; break; }
      }
      if (!paused) integralNoPause += contrib;
    }
    const scale = Math.pow(execNoPauseMs, 3) / (m.peakSpeedPxPerMs * m.peakSpeedPxPerMs);
    m.normalizedJerk = scale * integral;
    m.normalizedJerkNoPauses = scale * integralNoPause;
  }

  return m;
}

function computeHevelius(sampleT, sampleX, sampleY, events) {
  const segments = traceSegments(sampleT, sampleX, sampleY, events);
  if (segments.length === 0) return { movementCount: 0 };

  // Walk events once, tracking the current layout and pairing each
  // segment's ending click with its press and the button-held intervals
  // inside the segment window.
  const per = [];
  let eventIndex = 0;
  let layout = null;
  let openLeftDown = null;
  let lastLeftDown = null;
  let openRightDown = null;
  let lastRightDown = null;
  for (const seg of segments) {
    const windowLo = seg.startT;
    const windowHi = seg.click.t;
    const buttonIntervals = [];
    // Segments have nonoverlapping time windows. Completed holds before
    // this window cannot contribute; a hold crossing the boundary remains
    // open. The window takes the events through its own click, in
    // their order of receipt: one logged after the click at the same
    // instant (the next press, a layout) belongs to the next movement.
    while (eventIndex <= seg.clickIndex) {
      const ev = events[eventIndex++];
      if (ev.kind === 'layout') layout = ev;
      else if (ev.kind === 'ldown' && ev.actedOnDown !== true) {
        openLeftDown = ev.t;
        lastLeftDown = ev.t;
      } else if ((ev.kind === 'lup' || ev.kind === 'left-release-unseen' || ev.kind === 'left-release-refused')
          && openLeftDown !== null) {
        if (ev.t > windowLo) buttonIntervals.push([openLeftDown, ev.t]);
        openLeftDown = null;
      } else if (ev.kind === 'rdown' && (ev.actsOnRelease === true || ev.flagOnRelease === true)) {
        openRightDown = ev.t;
        lastRightDown = ev.t;
      } else if (ev.kind === 'rdown' && ev.actedOnDown === true && ev.chordGesture === true && openLeftDown !== null) {
        if (ev.t > windowLo) buttonIntervals.push([openLeftDown, ev.t]);
        openLeftDown = null;
      } else if ((ev.kind === 'rup' || ev.kind === 'right-release-unseen' || ev.kind === 'right-release-refused')
          && openRightDown !== null) {
        if (ev.t > windowLo) buttonIntervals.push([openRightDown, ev.t]);
        openRightDown = null;
      }
      // An ended press is no release's press: a later release without its own
      // press has none.
      if (ev.kind === 'left-release-unseen' || ev.kind === 'left-release-refused') lastLeftDown = null;
      if (ev.kind === 'right-release-unseen' || ev.kind === 'right-release-refused') lastRightDown = null;
    }
    if (openLeftDown !== null) buttonIntervals.push([openLeftDown, windowHi]);
    if (openRightDown !== null) buttonIntervals.push([openRightDown, windowHi]);
    const pressT = seg.click.kind === 'lup'
      ? (lastLeftDown !== null && lastLeftDown >= windowLo ? lastLeftDown : null)
      : seg.click.kind === 'rup'
        ? (lastRightDown !== null && lastRightDown >= windowLo ? lastRightDown : null)
        : seg.click.t;
    const targetRect = cellRectAt(layout, seg.click.index);
    per.push(heveliusMovement(seg, buttonIntervals, pressT, targetRect));
  }

  // Click slip (26): distance between press and release of each completed
  // release-acting click, from the event stream directly (independent of segments).
  const slips = [];
  let downLeft = null;
  let downRight = null;
  for (const ev of events) {
    if (ev.kind === 'ldown' && ev.actedOnDown !== true) downLeft = ev;
    else if (ev.kind === 'left-release-unseen' || ev.kind === 'left-release-refused') downLeft = null;
    else if (ev.kind === 'rdown' && ev.actedOnDown === true && ev.chordGesture === true) downLeft = null;
    else if (ev.kind === 'lup' && downLeft !== null) {
      slips.push(Math.hypot(ev.x - downLeft.x, ev.y - downLeft.y));
      downLeft = null;
    } else if (ev.kind === 'rdown' && (ev.actsOnRelease === true || ev.flagOnRelease === true)) downRight = ev;
    else if (ev.kind === 'right-release-unseen' || ev.kind === 'right-release-refused') downRight = null;
    else if (ev.kind === 'rup' && downRight !== null) {
      slips.push(Math.hypot(ev.x - downRight.x, ev.y - downRight.y));
      downRight = null;
    }
  }

  return {
    movementCount: segments.length,
    movementTimeMs: itemsMean(per, 'movementTimeMs'),
    executionTimeMs: itemsMean(per, 'executionTimeMs'),
    executionTimeNoPausesMs: itemsMean(per, 'executionTimeNoPausesMs'),
    peakSpeedPxPerMs: itemsMean(per, 'peakSpeedPxPerMs'),
    peakAccelPxPerMs2: itemsMean(per, 'peakAccelPxPerMs2'),
    submovementCount: itemsMean(per, 'submovementCount'),
    mainSubmovementMs: itemsMean(per, 'mainSubmovementMs'),
    mainSubEndDistPx: itemsMean(per, 'mainSubEndDistPx'),
    mainSubFractionCovered: itemsMean(per, 'mainSubFractionCovered'),
    mainSubAcceleratingFraction: itemsMean(per, 'mainSubAcceleratingFraction'),
    maxAxisDeviationPx: itemsMean(per, 'maxAxisDeviationPx'),
    movementVariabilityPx: itemsMean(per, 'movementVariabilityPx'),
    movementErrorPx: itemsMean(per, 'movementErrorPx'),
    movementOffsetPx: itemsMean(per, 'movementOffsetPx'),
    axisCrossings: itemsMean(per, 'axisCrossings'),
    directionChanges: itemsMean(per, 'directionChanges'),
    orthogonalDirectionChanges: itemsMean(per, 'orthogonalDirectionChanges'),
    targetReentries: itemsMean(per, 'targetReentries'),
    verificationTimeMs: itemsMean(per, 'verificationTimeMs'),
    normalizedJerk: itemsMean(per, 'normalizedJerk'),
    normalizedJerkNoPauses: itemsMean(per, 'normalizedJerkNoPauses'),
    pauseCount: itemsMean(per, 'pauseCount'),
    longestPauseMs: itemsMean(per, 'longestPauseMs'),
    clickSlipPx: slips.length > 0 ? traceMetricsMean(slips) : undefined,
  };
}

//-------TRACE METRICS: WASTE (survey Tier 1/2 whole-game measures)-------

// The survey's own proposals (reference/mouse-motion-metrics.md, Tier
// 1/2), computed over the whole trace rather than per segment. The
// threshold constants are definitional parts of each metric.
const WASTE_PAUSE_MS = 250;      // a whole-game pause: >= 250 ms between samples
const WASTE_TURN_LEG_PX = 8;     // heading legs must displace this far
const FEINT_DWELL_MS = 300;      // a feint: dwell this long, then leave clickless
// Each step of a wander path rounds its total by a few units in the last
// place (the step's hypot and the addition), so two orders' totals that
// differ by less than this many units per step are lengths the arithmetic
// cannot tell apart.
const WANDER_ROUNDOFF_ULPS_PER_STEP = 8;

function computeWasteMetrics(sampleT, sampleX, sampleY, merged, events, dwellWalk) {
  const n = sampleT.length;

  // Pauses over the whole game (>= 250 ms between consecutive samples):
  // count, total, longest. Distinct from the Hevelius per-movement 100 ms
  // pauses — this is the "time paused" the survey proposed.
  let pauseCount = 0;
  let pausedMs = 0;
  let longestPauseMs = 0;
  for (let i = 1; i < n; i++) {
    const gap = sampleT[i] - sampleT[i - 1];
    if (gap >= WASTE_PAUSE_MS) {
      pauseCount++;
      pausedMs += gap;
      if (gap > longestPauseMs) longestPauseMs = gap;
    }
  }

  // Wander ratio: cursor travel from the first click to the last over the sum
  // of straight lines between consecutive clicks (1.0 = straight lines
  // between every click). The travel is the path through the cursor
  // observations and the clicks in their order of receipt (each sample's
  // merged observations, then the sample), from the first click to the last,
  // so travel before the first click and after the last stays out and the
  // ratio is never below 1. Click positions are taken at the precision the
  // trace keeps cursor positions (float32), so a click and an observation at
  // one point coincide. A click's place among the observations is its
  // cursorObservationsBefore (capture version 6). A trace captured before
  // has only receipt times, which leave the observations received at a
  // click's own instant unordered against the clicks of that instant: the
  // path is measured over every interleaving they allow, and the trace has
  // wander only when all give the same length, up to the rounding of the
  // sums (WANDER_ROUNDOFF_ULPS_PER_STEP).
  const mergedSample = merged.sample;
  const mergedX = merged.x;
  const mergedY = merged.y;
  const clicks = events.filter(traceEventActed);
  const counted = clicks.length > 0 && clicks[0].cursorObservationsBefore !== undefined;
  let clickTravelPx = 0;
  let clicksSeen = 0;
  // Length a step to (x, y) adds with `seen` clicks behind it.
  const stepPx = (fromX, fromY, x, y, isClick, seen) =>
    seen > 0 && (isClick || seen < clicks.length) ? Math.hypot(x - fromX, y - fromY) : 0;
  // The path's possible ends so far: a last point with the shortest and
  // longest length the allowed orders give to reach it (one end wherever the
  // order is known). The first step never counts, so the start point is any.
  let ends = [{ x: 0, y: 0, lo: 0, hi: 0 }];
  let pathSteps = 0;
  const advance = (x, y, isClick) => {
    pathSteps++;
    let lo = Infinity;
    let hi = -Infinity;
    for (const end of ends) {
      const add = stepPx(end.x, end.y, x, y, isClick, clicksSeen);
      lo = Math.min(lo, end.lo + add);
      hi = Math.max(hi, end.hi + add);
    }
    ends = [{ x, y, lo, hi }];
    if (isClick) clicksSeen++;
  };
  // The observations of one sample and the clicks received at its instant
  // each keep their own order; every interleaving of the two is walked
  // (cells: i observations and j clicks taken, the last one an observation
  // or a click), and the group leaves at most two ends.
  const interleave = (obsX, obsY, clickX, clickY) => {
    const m = obsX.length;
    const k = clickX.length;
    const cell = (i, j, lastIsClick) => ((i * (k + 1)) + j) * 2 + (lastIsClick ? 1 : 0);
    const lo = new Float64Array((m + 1) * (k + 1) * 2).fill(Infinity);
    const hi = new Float64Array((m + 1) * (k + 1) * 2).fill(-Infinity);
    const extend = (fromX, fromY, fromLo, fromHi, i, j) => {
      const seen = clicksSeen + j;
      if (i < m) {
        const to = cell(i + 1, j, false);
        const add = stepPx(fromX, fromY, obsX[i], obsY[i], false, seen);
        lo[to] = Math.min(lo[to], fromLo + add);
        hi[to] = Math.max(hi[to], fromHi + add);
      }
      if (j < k) {
        const to = cell(i, j + 1, true);
        const add = stepPx(fromX, fromY, clickX[j], clickY[j], true, seen);
        lo[to] = Math.min(lo[to], fromLo + add);
        hi[to] = Math.max(hi[to], fromHi + add);
      }
    };
    for (const end of ends) extend(end.x, end.y, end.lo, end.hi, 0, 0);
    for (let i = 0; i <= m; i++) {
      for (let j = 0; j <= k; j++) {
        if (i > 0 && lo[cell(i, j, false)] !== Infinity) {
          extend(obsX[i - 1], obsY[i - 1], lo[cell(i, j, false)], hi[cell(i, j, false)], i, j);
        }
        if (j > 0 && lo[cell(i, j, true)] !== Infinity) {
          extend(clickX[j - 1], clickY[j - 1], lo[cell(i, j, true)], hi[cell(i, j, true)], i, j);
        }
      }
    }
    ends = [
      { x: obsX[m - 1], y: obsY[m - 1], lo: lo[cell(m, k, false)], hi: hi[cell(m, k, false)] },
      { x: clickX[k - 1], y: clickY[k - 1], lo: lo[cell(m, k, true)], hi: hi[cell(m, k, true)] },
    ];
    clicksSeen += k;
    pathSteps += m + k;
  };
  let si = 0;
  let mk = 0;
  let taken = 0;
  let takenT = -Infinity;
  let obsX = 0;
  let obsY = 0;
  // The next cursor observation in order of receipt, into obsX/obsY.
  const take = () => {
    if (si >= n) throw new Error('Wander: a click comes after more cursor observations than the trace holds');
    // A merged observation was received at its sample's instant.
    takenT = sampleT[si];
    taken++;
    if (mk < mergedSample.length && mergedSample[mk] === si) {
      obsX = mergedX[mk];
      obsY = mergedY[mk];
      mk++;
      return;
    }
    obsX = sampleX[si];
    obsY = sampleY[si];
    si++;
    if (mk < mergedSample.length && mergedSample[mk] < si) {
      throw new Error('Wander: merged observations out of sample order');
    }
  };
  let prevX = 0;
  let prevY = 0;
  for (let c = 0; c < clicks.length; c++) {
    const ev = clicks[c];
    if ((ev.cursorObservationsBefore !== undefined) !== counted) {
      throw new Error('Wander: some clicks carry cursorObservationsBefore and others do not');
    }
    let last = c;
    if (counted) {
      if (ev.cursorObservationsBefore < taken) throw new Error('Wander: click observation counts decrease');
      while (taken < ev.cursorObservationsBefore) {
        take();
        advance(obsX, obsY, false);
      }
      if (takenT > ev.t || (si < n && sampleT[si] < ev.t)) {
        throw new Error('Wander: a click observation count disagrees with receipt times');
      }
      advance(Math.fround(ev.x), Math.fround(ev.y), true);
    } else {
      while (si < n && sampleT[si] < ev.t) {
        take();
        advance(obsX, obsY, false);
      }
      if (si < n && sampleT[si] === ev.t) {
        while (last + 1 < clicks.length && clicks[last + 1].t === ev.t) last++;
        const instant = si;
        const xs = [];
        const ys = [];
        while (si === instant) {
          take();
          xs.push(obsX);
          ys.push(obsY);
        }
        const group = clicks.slice(c, last + 1);
        if (group.some((click) => click.cursorObservationsBefore !== undefined)) {
          throw new Error('Wander: some clicks carry cursorObservationsBefore and others do not');
        }
        interleave(xs, ys, group.map((click) => Math.fround(click.x)), group.map((click) => Math.fround(click.y)));
      } else {
        advance(Math.fround(ev.x), Math.fround(ev.y), true);
      }
    }
    for (let g = c; g <= last; g++) {
      const x = Math.fround(clicks[g].x);
      const y = Math.fround(clicks[g].y);
      if (g > 0) clickTravelPx += Math.hypot(x - prevX, y - prevY);
      prevX = x;
      prevY = y;
    }
    c = last;
  }
  let pathLoPx = Infinity;
  let pathHiPx = -Infinity;
  for (const end of ends) {
    pathLoPx = Math.min(pathLoPx, end.lo);
    pathHiPx = Math.max(pathHiPx, end.hi);
  }

  // Direction changes: heading reversals of more than 90 degrees between
  // consecutive movement legs of >= 8 px each (the length floor keeps
  // pixel jitter out) — the x-flips analog on an open 2D board.
  let dirChanges = 0;
  let legDx = 0;
  let legDy = 0;
  let prevLegDx = null;
  let prevLegDy = null;
  for (let i = 1; i < n; i++) {
    legDx += sampleX[i] - sampleX[i - 1];
    legDy += sampleY[i] - sampleY[i - 1];
    if (Math.hypot(legDx, legDy) >= WASTE_TURN_LEG_PX) {
      if (prevLegDx !== null && prevLegDx * legDx + prevLegDy * legDy < 0) {
        dirChanges++;
      }
      prevLegDx = legDx;
      prevLegDy = legDy;
      legDx = 0;
      legDy = 0;
    }
  }

  // Feints: the cursor enters a board cell, stays over it for >= 300 ms
  // (entry to exit, exit observed), and no click happens during the
  // stay — approached, did nothing, left (clicklessDwellWalk). The survey
  // draft said "hidden cell"; the trace does not carry cell reveal state, so
  // this counts dwells over any board cell (the deviation is documented in
  // the survey file). A trace whose allowed orders disagree on the count has
  // none.
  const feintCount = dwellWalk.feintCountLo === dwellWalk.feintCountHi ? dwellWalk.feintCountLo : undefined;

  return {
    pauseCount: pauseCount,
    pausedMs: pausedMs,
    longestPauseMs: longestPauseMs,
    wanderRatio: clickTravelPx > 0
      && pathHiPx - pathLoPx <= WANDER_ROUNDOFF_ULPS_PER_STEP * Number.EPSILON * pathSteps * pathHiPx
      ? pathLoPx / clickTravelPx : undefined,
    dirChanges: dirChanges,
    feintCount: feintCount,
  };
}

//-------TRACE METRICS: CLICK CADENCE (press-to-press timing)-------

// Click-timing measures over button presses ('ldown' and 'rdown' — the
// motor acts; a release belongs to the same act). Wasted presses count
// the same as effective ones (the measurement principle) — the trace
// records the hand, not the board effect. The threshold constants are
// definitional parts of each metric.
const CADENCE_BURST_GAP_MS = 250;     // a burst gap: successive presses closer than this
const CADENCE_MOVING_WINDOW_MS = 100; // on the move: a cursor sample within this window before the press
const CADENCE_PEAK_WINDOW_MS = 1000;  // the rolling window for peak press rate

// The interquartile range of `gaps` over their median, quartiles by linear
// interpolation; undefined under 2 gaps or at a zero median (two presses in
// the same ms), where the ratio is not measurable.
function gapSpreadRatioOf(gaps) {
  if (gaps.length < 2) return undefined;
  const sorted = [...gaps].sort((a, b) => a - b);
  // p <= 0.75 and 2+ gaps keep the interpolation index strictly inside.
  const q = (p) => {
    const at = (sorted.length - 1) * p;
    const lo = Math.floor(at);
    return sorted[lo] + (at - lo) * (sorted[lo + 1] - sorted[lo]);
  };
  const median = q(0.5);
  return median > 0 ? (q(0.75) - q(0.25)) / median : undefined;
}

function computeClickCadence(sampleT, events) {
  const presses = [];
  for (const ev of events) {
    if (traceEventIsPress(ev)) presses.push(ev.t);
  }
  const m = {};
  if (presses.length > 0) {
    // Peak rate: the most presses inside any rolling window, two-pointer
    // over the chronological press times.
    let peak = 1;
    let lo = 0;
    for (let hi = 0; hi < presses.length; hi++) {
      while (presses[hi] - presses[lo] > CADENCE_PEAK_WINDOW_MS) lo++;
      if (hi - lo + 1 > peak) peak = hi - lo + 1;
    }
    m.peakPressesPerSec = peak / (CADENCE_PEAK_WINDOW_MS / 1000);
    // On the move: samples exist only while the cursor moves, so a press
    // with a sample inside the window before it was made mid-motion.
    let moving = 0;
    let si = 0;
    for (const t of presses) {
      while (si < sampleT.length && sampleT[si] <= t) si++;
      if (si > 0 && t - sampleT[si - 1] <= CADENCE_MOVING_WINDOW_MS) moving++;
    }
    m.movingPressShare = moving / presses.length;
  }
  if (presses.length >= 2) {
    const gaps = [];
    for (let i = 1; i < presses.length; i++) gaps.push(presses[i] - presses[i - 1]);
    m.gapMedianMs = medianOf(gaps);
    m.gapSpreadRatio = gapSpreadRatioOf(gaps);
    m.fastestGapMs = gaps.reduce((fastest, gap) => Math.min(fastest, gap));
    m.burstGapShare = gaps.filter((g) => g < CADENCE_BURST_GAP_MS).length / gaps.length;
  }
  return m;
}

//-------TRACE METRICS: QUEUE (hover-then-later-click waits)-------

// A queued click: the cursor dwelt over a cell (the feint rule: entered,
// stayed >= 300ms, left without clicking), moved away, and the player later
// clicked that same cell. The wait between leaving and clicking is the
// queue wait — the observable "noticed it, banked it, came back" interval.
// This is the observational cousin of the solver-replay queue metric
// (deducible-since timestamps), which remains unbuilt; no claim is made
// that the cell was already provable during the dwell.
const QUEUE_LEAD_MS = 500; // dwell must end this long before the click

// Completed clickless cell dwells (the cursor entered a cell, stayed
// >= FEINT_DWELL_MS, and left without a click), the walk feints and queued
// clicks share. Cells come from samples through the layout in force, so the
// walk places events among the samples: by cursorObservationsBefore (capture
// version 6 for button events, 7 for every event), or, without one, by
// receipt time, where an event received at a sample's own instant may come
// before or after it (keeping the events' own order). Counted events that
// neither set the layout nor click (a left press, a page-state change) still
// fix where the uncounted events before them fall; a decision is left out,
// as it takes its input's time and count after later events were logged.
// Every allowed order is walked, merging orders that reach the same state:
// layout, cell, clicked, and the stay's start, which stops mattering once
// the stay has lasted FEINT_DWELL_MS (it then ends as a dwell whenever it
// ends unclicked). So the states number at most a few per sample received
// in the last FEINT_DWELL_MS, and each state takes one step per event and
// per split: the work is the samples and events times that window's
// samples. A trace whose every event carries a count (capture version 7)
// keeps one state. Returns the
// fewest and most
// feints any order gives, and each cell over which some order completes a
// dwell at a sample {cell, exitT, certain}, certain when every order
// completes one over that cell there (the stay may have begun at different
// samples in different orders; queued clicks need only the cell and exit).
function clicklessDwellWalk(sampleT, sampleX, sampleY, merged, events) {
  const n = sampleT.length;
  const walked = events.filter((ev) => ev.kind === 'layout' || traceEventActed(ev)
    || (ev.kind !== 'decision' && ev.cursorObservationsBefore !== undefined));
  // A walk state: the layout in force (an index into walked, -1 before any),
  // the cell of the current stay, when it began, whether a click fell in it,
  // and the fewest and most feints the orders reaching it have completed.
  const apply = (state, e) => {
    const ev = walked[e];
    if (ev.kind === 'layout') return { ...state, layout: e };
    if (traceEventActed(ev) && !state.clicked) return { ...state, clicked: true };
    return state;
  };
  // The state after sample i, and the dwell it completes (or null).
  const atSample = (state, i) => {
    const layout = state.layout < 0 ? null : walked[state.layout];
    const cell = layout !== null && layout.width > 0 && layout.height > 0
      ? layoutCellAt(layout, sampleX[i], sampleY[i]) : null;
    if (cell === state.cell) return { state, dwell: null };
    const dwell = state.cell !== null && !state.clicked && sampleT[i] - state.enterT >= FEINT_DWELL_MS
      ? { cell: state.cell, exitT: sampleT[i] } : null;
    const add = dwell === null ? 0 : 1;
    return { state: { layout: state.layout, cell, enterT: sampleT[i], clicked: false,
      lo: state.lo + add, hi: state.hi + add }, dwell };
  };
  let lastCount = 0;
  // -1: the event comes before sample i, whose final observation is the
  // finalIndex-th received; 1: after it; 0: either (same receipt instant, no
  // count).
  const side = (ev, i, finalIndex) => {
    if (ev.cursorObservationsBefore === undefined) return ev.t < sampleT[i] ? -1 : (ev.t > sampleT[i] ? 1 : 0);
    if (ev.cursorObservationsBefore < lastCount) throw new Error('Dwell walk: event observation counts decrease');
    lastCount = ev.cursorObservationsBefore;
    const before = ev.cursorObservationsBefore <= finalIndex;
    if (before ? ev.t > sampleT[i] : ev.t < sampleT[i]) {
      throw new Error('Dwell walk: an event observation count disagrees with receipt times');
    }
    return before ? -1 : 1;
  };
  const dwells = [];
  let states = [{ layout: -1, cell: null, enterT: 0, clicked: false, lo: 0, hi: 0 }];
  let ei = 0;
  let mk = 0;
  for (let i = 0; i < n; i++) {
    while (mk < merged.sample.length && merged.sample[mk] <= i) mk++;
    const finalIndex = i + mk;
    // Events from ei up to the first one surely after sample i: those up to
    // the last surely before it precede it; any after that may go either way,
    // as a prefix of them.
    let end = ei;
    let forced = ei;
    while (end < walked.length) {
      const where = side(walked[end], i, finalIndex);
      if (where === 1) break;
      end++;
      if (where === -1) forced = end;
    }
    if (states.length === 1 && forced === end) {
      let state = states[0];
      for (let e = ei; e < end; e++) state = apply(state, e);
      const reached = atSample(state, i);
      states[0] = reached.state;
      if (reached.dwell !== null) dwells.push({ ...reached.dwell, certain: true });
      ei = end;
      continue;
    }
    // The events from split to end, after the sample, leave the last layout
    // among them in force and mark a click if any is one: summarized per
    // split once, so each split costs one step however many events tie.
    const layoutAfter = new Array(end - forced + 1);
    const clickAfter = new Array(end - forced + 1);
    let lastLayout = -1;
    let anyClick = false;
    for (let split = end; split >= forced; split--) {
      if (split < end) {
        const ev = walked[split];
        if (ev.kind === 'layout' && lastLayout < 0) lastLayout = split;
        if (traceEventActed(ev)) anyClick = true;
      }
      layoutAfter[split - forced] = lastLayout;
      clickAfter[split - forced] = anyClick;
    }
    const next = new Map();
    const completed = new Map();
    let paths = 0;
    for (const state of states) {
      let before = state;
      for (let e = ei; e < forced; e++) before = apply(before, e);
      for (let split = forced; split <= end; split++) {
        if (split > forced) before = apply(before, split - 1);
        const step = atSample(before, i);
        let reached = step.state;
        if (layoutAfter[split - forced] >= 0) reached = { ...reached, layout: layoutAfter[split - forced] };
        if (clickAfter[split - forced] && !reached.clicked) reached = { ...reached, clicked: true };
        paths++;
        if (step.dwell !== null) {
          const seen = completed.get(step.dwell.cell);
          if (seen === undefined) completed.set(step.dwell.cell, { dwell: step.dwell, paths: 1 });
          else seen.paths++;
        }
        const stayStart = sampleT[i] - reached.enterT >= FEINT_DWELL_MS ? 'long enough' : reached.enterT;
        const key = reached.layout + '|' + reached.cell + '|' + stayStart + '|' + reached.clicked;
        const prior = next.get(key);
        if (prior === undefined) next.set(key, reached);
        else next.set(key, { ...prior, lo: Math.min(prior.lo, reached.lo), hi: Math.max(prior.hi, reached.hi) });
      }
    }
    for (const { dwell, paths: completing } of completed.values()) {
      dwells.push({ ...dwell, certain: completing === paths });
    }
    states = [...next.values()];
    ei = end;
  }
  let feintCountLo = Infinity;
  let feintCountHi = -Infinity;
  for (const state of states) {
    feintCountLo = Math.min(feintCountLo, state.lo);
    feintCountHi = Math.max(feintCountHi, state.hi);
  }
  return { feintCountLo, feintCountHi, dwells };
}

// The waits a press can have: the press.t - exitT of the most recent dwell
// over the clicked cell that ended at least QUEUE_LEAD_MS before it (so the
// final approach's own hover never counts as its queue), or none. Read from
// the latest such dwell back to the first certain one, so this holds every
// wait some order gives (and possibly some no order gives).
function possibleQueueWaits(dwells, press) {
  const waits = new Set();
  for (let d = dwells.length - 1; d >= 0; d--) {
    const dwell = dwells[d];
    if (dwell.cell !== press.index || dwell.exitT > press.t - QUEUE_LEAD_MS) continue;
    waits.add(press.t - dwell.exitT);
    if (dwell.certain) return { waits: [...waits], none: false };
  }
  return { waits: [...waits], none: true };
}

// Each queue measure, when it is the same however each board action's wait
// falls among its possible waits (one value per press in a trace whose order
// is known); otherwise left out. Board actions with a target cell are the
// left release and the right press (the events that carry the cell the
// action landed on). A trace whose presses' waits vary together could agree
// on a measure this leaves out: deciding that exactly would mean listing
// every combination of the orders.
function computeQueueMetrics(dwellWalk, events) {
  const presses = events.filter((ev) =>
    traceEventActed(ev) && ev.index !== null
    && ev.index !== undefined);
  const possible = presses.map((press) => possibleQueueWaits(dwellWalk.dwells, press));
  const queuedSomewhere = possible.filter((press) => press.waits.length > 0);
  const queuedEverywhere = possible.filter((press) => !press.none);
  const m = {};
  // Median and maximum only grow with each wait, so the shortest and the
  // longest waits bound them.
  if (queuedEverywhere.length === queuedSomewhere.length) {
    m.queuedClickCount = queuedEverywhere.length;
    if (presses.length > 0) m.queuedClickShare = queuedEverywhere.length / presses.length;
    if (queuedEverywhere.length > 0) {
      const median = medianOf(queuedEverywhere.map((press) => Math.min(...press.waits)));
      if (median === medianOf(queuedEverywhere.map((press) => Math.max(...press.waits)))) m.queueWaitMedianMs = median;
    }
  }
  // The maximum exists in every order once a press is queued in every order;
  // a press queued in some orders only can raise it.
  if (queuedEverywhere.length > 0) {
    const max = Math.max(...queuedEverywhere.map((press) => Math.min(...press.waits)));
    if (max === Math.max(...queuedSomewhere.map((press) => Math.max(...press.waits)))) m.queueWaitMaxMs = max;
  }
  return m;
}

//-------TRACE METRICS: RECOVERY (pace after measured mistakes)-------

// How the click pace responds to the player's own recorded mistakes:
// after each surviving mistake-tagged action (a no-op click, misclick,
// judged guess, and so on — anything the evaluator tagged), how long was
// the next action gap relative to the game's typical gap, and how many
// actions did it take to get back within pace? Deaths are excluded — a
// fatal action has no post-pace to measure. Timing runs over accepted
// board actions (the events decisions attach to), not raw button-downs.
const RECOVERY_PACE_RATIO = 1.5; // back at pace: a gap within 1.5x the median

function computeRecoveryMetrics(events) {
  const actions = events.filter((ev) =>
    traceEventActed(ev) && ev.index !== null
    && ev.index !== undefined);
  const m = {};
  if (actions.length < 3) return m;
  const gaps = [];
  for (let i = 1; i < actions.length; i++) gaps.push(actions[i].t - actions[i - 1].t);
  const baseline = medianOf(gaps);
  if (!(baseline > 0)) return m;
  // Each mistake's input action: a decision is logged after its input,
  // which is the latest acting board input on a cell before it
  // (boardInputIndexBefore in game/input-trace.js). Its time cannot tell
  // two actions in one millisecond apart; its place in events does.
  const mistakeInputs = [];
  let input = -1;
  let actionCount = 0;
  for (const ev of events) {
    if (traceEventActed(ev) && ev.index !== null) {
      input = ev.index === undefined ? -1 : actionCount++;
    } else if (ev.kind === 'decision' && ev.evaluation && Array.isArray(ev.evaluation.mistakes)
      && ev.evaluation.mistakes.length > 0 && ev.evaluation.result !== 'death') {
      mistakeInputs.push(input);
    }
  }
  const nextGapRatios = [];
  const recoveryCounts = [];
  for (const k of mistakeInputs) {
    if (k < 0 || k + 1 >= actions.length) continue;
    nextGapRatios.push((actions[k + 1].t - actions[k].t) / baseline);
    let over = 0;
    let recovered = false;
    for (let i = k + 1; i < actions.length; i++) {
      if (actions[i].t - actions[i - 1].t <= RECOVERY_PACE_RATIO * baseline) {
        recovered = true;
        break;
      }
      over++;
    }
    // Exclude right-censored runs still above 1.5x median when the game ended.
    if (recovered) recoveryCounts.push(over);
  }
  m.measuredMistakes = nextGapRatios.length;
  if (nextGapRatios.length > 0) {
    m.postMistakeGapRatio = medianOf(nextGapRatios);
  }
  if (recoveryCounts.length > 0) {
    m.recoveryActionsMedian = medianOf(recoveryCounts);
  }
  return m;
}

//-------TRACE METRICS: FITTS (aimed-movement difficulty vs time)-------

// Fitts' law data over the game's aimed movements: for each button press
// with a preceding press, the index of difficulty ID = log2(D/W + 1)
// (Shannon form; D the straight-line distance between the two press
// positions, W the board cell size from the layout) against the movement
// time from the first cursor sample after the previous press to the
// press. Stationary re-presses (no sample between, or D under the floor)
// are not aimed movements and stay out. Wasted presses count the same as
// effective ones — the trace records the hand, not the board effect.
const FITTS_MIN_DISTANCE_PX = 8; // jittery re-presses are not aimed movements

function computeFittsMetrics(sampleT, sampleX, sampleY, events) {
  let layout = null;
  let prevPress = null;
  const pairs = [];
  let si = 0;
  for (const ev of events) {
    if (ev.kind === 'layout') {
      layout = ev;
      continue;
    }
    if (!traceEventIsPress(ev)) continue;
    const press = ev;
    if (prevPress !== null && layout !== null && layout.boardWidth > 0) {
      const cellW = BoardGrid.cellGrid(layout).cellW;
      const d = Math.hypot(press.x - prevPress.x, press.y - prevPress.y);
      // First cursor sample after the previous press: movement start.
      while (si < sampleT.length && sampleT[si] <= prevPress.t) si++;
      if (d >= FITTS_MIN_DISTANCE_PX && cellW > 0
          && si < sampleT.length && sampleT[si] < press.t) {
        pairs.push({
          id: Math.log2(d / cellW + 1),
          mtMs: press.t - sampleT[si],
        });
      }
    }
    prevPress = press;
  }
  const m = { pairs: pairs, movementCount: pairs.length };
  if (pairs.length > 0) {
    // Mean-of-ratios throughput (bits per second), the per-movement form.
    m.throughputBitsPerSec = pairs.reduce(
      (sum, p) => sum + (p.mtMs > 0 ? p.id / (p.mtMs / 1000) : 0), 0) / pairs.length;
  }
  return m;
}

//-------TRACE METRICS: SPATIAL BIAS (distance-normalized pace by region)-------

// Does the hand run slower or faster toward some parts of the board than
// travel distance alone predicts? The board's rules are the same in every
// row and column, but a mouse is not a uniform device — this measures the
// difference instead of assuming it away. Every consecutive pair of board
// actions contributes (distance between the two press positions, gap
// time); a robust Theil-Sen line fits gap ~ a + b*distance, and each
// action's residual (measured gap minus the fit's prediction at its
// distance) lands in the board region (a 3x3 grid of the board) holding
// its target cell. A region's median residual is its pace bias in ms:
// positive = slower than distance predicts. Fitting on distance-to-
// previous-press is what normalizes away the opening square and the
// geometry of where the previous click happened to be — only the part of
// the gap that distance cannot explain is attributed to the region.
const SPATIAL_REGIONS = 3;      // 3x3 board regions
const SPATIAL_MIN_PAIRS = 8;    // below this, a fit is noise

function computeSpatialBias(events) {
  let layout = null;
  const actions = [];
  for (const ev of events) {
    if (ev.kind === 'layout') layout = ev;
    else if (traceEventActed(ev)
        && ev.index !== null && ev.index !== undefined && layout !== null) {
      actions.push({ ev: ev, boardWidth: layout.boardWidth, boardHeight: layout.boardHeight });
    }
  }
  const points = [];
  for (let i = 1; i < actions.length; i++) {
    const prev = actions[i - 1].ev;
    const cur = actions[i].ev;
    points.push({
      d: Math.hypot(cur.x - prev.x, cur.y - prev.y),
      gapMs: cur.t - prev.t,
      cell: cur.index,
      boardWidth: actions[i].boardWidth,
      boardHeight: actions[i].boardHeight,
    });
  }
  if (points.length < SPATIAL_MIN_PAIRS) return { pairCount: points.length };
  const fit = fitTheilSen(points.map((p) => [p.d, p.gapMs]));
  if (fit === null) return { pairCount: points.length };
  const residualsByRegion = Array.from(
    { length: SPATIAL_REGIONS * SPATIAL_REGIONS }, () => []);
  for (const p of points) {
    const col = p.cell % p.boardWidth;
    const row = Math.floor(p.cell / p.boardWidth);
    const rc = Math.min(SPATIAL_REGIONS - 1,
      Math.floor(col * SPATIAL_REGIONS / p.boardWidth));
    const rr = Math.min(SPATIAL_REGIONS - 1,
      Math.floor(row * SPATIAL_REGIONS / p.boardHeight));
    residualsByRegion[rr * SPATIAL_REGIONS + rc]
      .push(p.gapMs - (fit.a + fit.b * p.d));
  }
  const med = (values) => {
    const s = [...values].sort((a, b) => a - b);
    const at = Math.floor(s.length / 2);
    return s.length % 2 === 1 ? s[at] : (s[at - 1] + s[at]) / 2;
  };
  return {
    pairCount: points.length,
    aMs: fit.a,
    bMsPerPx: fit.b,
    regions: residualsByRegion.map((residuals) => ({
      count: residuals.length,
      medianResidualMs: residuals.length > 0 ? med(residuals) : undefined,
    })),
  };
}

//-------TRACE METRICS: ALL SYSTEMS COMBINED-------

// The object the display layer consumes: all in-page measurement systems
// over the same trace. The clinical system only sees completed inter-click
// segments, so its values change only when a click lands — the live
// schedule exploits that (createTraceMetricComputer caches it between clicks).
function computeAllTraceMetrics(sampleT, sampleX, sampleY, travel, merged, events, wallDurationMs, segments) {
  const dwellWalk = clicklessDwellWalk(sampleT, sampleX, sampleY, merged, events);
  return {
    wallDurationMs: wallDurationMs,
    bio: computeTraceMetrics(sampleT, sampleX, sampleY, travel, events, wallDurationMs),
    hev: segments === undefined ? computeHevelius(sampleT, sampleX, sampleY, events) : segments.hev,
    waste: computeWasteMetrics(sampleT, sampleX, sampleY, merged, events, dwellWalk),
    cad: computeClickCadence(sampleT, events),
    queue: computeQueueMetrics(dwellWalk, events),
    rec: computeRecoveryMetrics(events),
    fitts: computeFittsMetrics(sampleT, sampleX, sampleY, events),
  };
}

// One computer per trace, shared by live sampling and restore; it keeps a
// cursor in the event stream instead of rescanning the whole prefix each time.
// Hevelius measures movements ending at a click, from the samples and events
// at or before the latest click, so its value stands until those change:
// more events or samples by that time, or new coordinates for the last such
// sample, which a later observation at its instant can replace
// (traceMove in game/input-trace.js). Earlier samples never change.
function createTraceMetricComputer() {
  let eventIndex = 0, lastClickT = -Infinity, measuredEvents = 0;
  let measured = null, segments;
  return (sampleT, sampleX, sampleY, travel, merged, events, wallDurationMs) => {
    // The movements read the events through the latest click and the
    // samples at or before its instant.
    while (eventIndex < events.length) {
      const event = events[eventIndex++];
      if (traceEventActed(event)) {
        lastClickT = event.t;
        measuredEvents = eventIndex;
      }
    }
    let samples = sampleT.length;
    while (samples > 0 && sampleT[samples - 1] > lastClickT) samples--;
    const inputs = [measuredEvents, samples,
      samples > 0 ? sampleX[samples - 1] : null, samples > 0 ? sampleY[samples - 1] : null];
    if (measured === null || inputs.some((value, i) => value !== measured[i])) {
      segments = {
        hev: computeHevelius(sampleT, sampleX, sampleY, events),
      };
      measured = inputs;
    }
    return computeAllTraceMetrics(sampleT, sampleX, sampleY, travel, merged, events, wallDurationMs, segments);
  };
}
