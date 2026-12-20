'use strict';
// Feints and queued clicks against every order a trace allows: small random
// traces with layouts, presses, and clicks received at the same instant as
// cursor samples, merged observations, and the three kinds of event counts a
// stored trace can hold (none before capture version 6, button events in 6,
// every event from 7). Each order the receipt times and counts allow is
// walked plainly. Feints must equal the count every order gives, or be absent
// when the orders disagree. A queue measure must never differ from the value
// every order gives, and must be absent when the orders disagree; it may be
// left out when the orders agree only through waits that vary together
// (computeQueueMetrics), which the summary line counts.
//
// Usage: node tests/dwell-order-test.js

const fs = require('fs');
const vm = require('vm');
const path = require('path');

const source = require('./game-source.js').source;
const startIdx = source.indexOf('//-------TRACE METRICS: COMPUTATION');
const endIdx = source.indexOf('//-------MOTION STATS: SAMPLES AND ROWS');
if (startIdx === -1 || endIdx === -1) throw new Error('section markers not found');
vm.runInThisContext(fs.readFileSync(path.join(__dirname, '../game-data.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(__dirname, '../board-grid.js'), 'utf8'));
vm.runInThisContext(source.slice(startIdx, endIdx));

// The dwell walk feints and queued clicks share, run as computeAllTraceMetrics does.
const waste = (t, x, y, merged, events) => computeWasteMetrics(t, x, y, merged, events,
  clicklessDwellWalk(t, x, y, merged, events));
const queue = (t, x, y, merged, events) => computeQueueMetrics(clicklessDwellWalk(t, x, y, merged, events), events);

const QUEUE_KEYS = ['queuedClickCount', 'queuedClickShare', 'queueWaitMedianMs', 'queueWaitMaxMs'];
// Two layouts 10 px apart: a sample maps to different cells under each.
const layoutAt = (t, shifted) => ({ t, kind: 'layout', left: shifted ? 8.75 : -1.25, top: -1.25,
  width: 92.5, height: 92.5, boardWidth: 9, boardHeight: 9 });

let seed = 20261215;
const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
const pick = (n) => Math.floor(random() * n);
const TIMES = [0, 200, 400, 600, 800, 1000, 1200, 1400];

// The dwells of one full order of observations and events, walked plainly.
function dwellsOf(order) {
  let layout = null, cell = null, enterT = 0, clicked = false;
  const dwells = [];
  for (const item of order) {
    if (item.kind === 'layout') layout = item;
    else if (item.kind === 'lup' || item.kind === 'rdown') clicked = true;
    else if (item.final) {
      const here = layout === null ? null : layoutCellAt(layout, item.x, item.y);
      if (here !== cell) {
        if (cell !== null && !clicked && item.t - enterT >= FEINT_DWELL_MS) dwells.push({ cell, enterT, exitT: item.t });
        cell = here; enterT = item.t; clicked = false;
      }
    }
  }
  return dwells;
}

// The queue measures of one dwell list, from their definition: each board
// action's wait since the most recent dwell over its cell that ended at least
// QUEUE_LEAD_MS before it.
function queueOf(dwells, events) {
  const presses = events.filter((ev) => (ev.kind === 'lup' || ev.kind === 'rdown') && ev.index !== null);
  const waits = [];
  for (const press of presses) {
    const before = dwells.filter((d) => d.cell === press.index && d.exitT <= press.t - QUEUE_LEAD_MS);
    if (before.length > 0) waits.push(press.t - before[before.length - 1].exitT);
  }
  const m = { queuedClickCount: waits.length };
  if (presses.length > 0) m.queuedClickShare = waits.length / presses.length;
  if (waits.length > 0) {
    m.queueWaitMedianMs = medianOf(waits);
    m.queueWaitMaxMs = Math.max(...waits);
  }
  return m;
}

let checks = 0;
const tally = { feintsAgreeing: 0, feintsDisagreeing: 0, queueDisagreeing: 0, queueLeftOutAgreeing: 0, queueAgreeing: 0 };
for (let trial = 0; trial < 4000; trial++) {
  const sampleT = TIMES.filter(() => random() < 0.6);
  const sampleX = [], sampleY = [];
  const merged = { sample: [], x: [], y: [] };
  const observations = [];
  sampleT.forEach((t, i) => {
    for (let r = pick(2); r > 0; r--) {
      merged.sample.push(i); merged.x.push(5 + 10 * pick(3)); merged.y.push(5);
      observations.push({ t, final: false });
    }
    const x = 5 + 10 * pick(3);
    sampleX.push(x); sampleY.push(5);
    observations.push({ t, x, y: 5, final: true });
  });
  const events = [layoutAt(TIMES[pick(3)], false)];
  if (random() < 0.5) events.push(layoutAt(TIMES[pick(TIMES.length)], true));
  for (let c = pick(6); c > 0; c--) {
    const cellX = pick(3);
    const t = TIMES[pick(TIMES.length)];
    if (random() < 0.4) events.push({ t, kind: 'ldown', x: 5 + 10 * cellX, y: 5, index: cellX });
    else events.push({ t, kind: random() < 0.7 ? 'lup' : 'rdown', x: 5 + 10 * cellX, y: 5, index: cellX });
  }
  if (random() < 0.3) events.push({ t: TIMES[pick(TIMES.length)], kind: 'page-state' });
  events.sort((a, b) => a.t - b.t);

  // A true order consistent with receipt times sets the counts: none, button
  // events only, or every event.
  const mode = pick(3);
  const counted = (ev) => mode === 2 || (mode === 1 && ['ldown', 'lup', 'rdown'].includes(ev.kind));
  {
    let o = 0;
    for (const ev of events) {
      while (o < observations.length && observations[o].t < ev.t) o++;
      while (o < observations.length && observations[o].t === ev.t && random() < 0.5) o++;
      if (counted(ev)) ev.cursorObservationsBefore = o;
    }
  }

  // Every order the times and counts allow.
  const outcomes = [];
  const walk = (o, e, placed, order) => {
    if (o === observations.length && e === events.length) {
      outcomes.push(dwellsOf(order));
      return;
    }
    if (e < events.length) {
      const ev = events[e];
      const fits = ev.cursorObservationsBefore !== undefined
        ? ev.cursorObservationsBefore === placed
        : o === observations.length || ev.t <= observations[o].t;
      if (fits) walk(o, e + 1, placed, [...order, ev]);
    }
    if (o < observations.length) {
      const ev = events[e];
      const fits = e === events.length || (ev.cursorObservationsBefore !== undefined
        ? ev.cursorObservationsBefore > placed : observations[o].t <= ev.t);
      if (fits) walk(o + 1, e, placed + 1, [...order, observations[o]]);
    }
  };
  walk(0, 0, 0, []);
  if (outcomes.length === 0) throw new Error('trial ' + trial + ': no order fits the counts');

  const label = 'trial ' + trial + ' (counts mode ' + mode + ')';
  // The walk itself: the fewest and most feints, and each (cell, exit)
  // some order completes a dwell at, certain exactly when every order does.
  const walked = clicklessDwellWalk(sampleT, sampleX, sampleY, merged, events);
  const lengths = outcomes.map((dwells) => dwells.length);
  checks++;
  if (walked.feintCountLo !== Math.min(...lengths) || walked.feintCountHi !== Math.max(...lengths)) {
    throw new Error(label + ': feints ' + walked.feintCountLo + '-' + walked.feintCountHi
      + ', want ' + Math.min(...lengths) + '-' + Math.max(...lengths));
  }
  const completedBy = outcomes.map((dwells) => new Set(dwells.map((dwell) => dwell.cell + '@' + dwell.exitT)));
  const wantDwells = new Map();
  for (const completed of completedBy) {
    for (const key of completed) wantDwells.set(key, completedBy.every((other) => other.has(key)));
  }
  const gotDwells = new Map(walked.dwells.map((dwell) => [dwell.cell + '@' + dwell.exitT, dwell.certain]));
  checks++;
  if (gotDwells.size !== walked.dwells.length
    || JSON.stringify([...gotDwells].sort()) !== JSON.stringify([...wantDwells].sort())) {
    throw new Error(label + ': dwells ' + JSON.stringify([...gotDwells]) + ', want ' + JSON.stringify([...wantDwells]));
  }
  const feints = new Set(lengths);
  const feintCount = waste(sampleT, sampleX, sampleY, merged, events).feintCount;
  const wantFeints = feints.size === 1 ? [...feints][0] : undefined;
  checks++;
  if (feintCount !== wantFeints) throw new Error(label + ': feints ' + feintCount + ', want ' + wantFeints);
  if (feints.size === 1) tally.feintsAgreeing++; else tally.feintsDisagreeing++;

  const measured = queue(sampleT, sampleX, sampleY, merged, events);
  const perOrder = outcomes.map((dwells) => queueOf(dwells, events));
  for (const key of QUEUE_KEYS) {
    const values = new Set(perOrder.map((m) => m[key]));
    checks++;
    if (values.size > 1) {
      tally.queueDisagreeing++;
      if (measured[key] !== undefined) throw new Error(label + ': ' + key + ' ' + measured[key] + ' though the orders disagree');
    } else if (measured[key] === undefined) {
      if ([...values][0] !== undefined) tally.queueLeftOutAgreeing++;
    } else {
      tally.queueAgreeing++;
      if (measured[key] !== [...values][0]) throw new Error(label + ': ' + key + ' ' + measured[key] + ', want ' + [...values][0]);
    }
  }
}
if (tally.feintsAgreeing < 500 || tally.feintsDisagreeing < 100 || tally.queueDisagreeing < 20) {
  throw new Error('the random traces do not exercise both outcomes: ' + JSON.stringify(tally));
}

// Counted events are placed exactly: a click received at the instant the
// cursor entered a new cell, counted after that sample, belongs to the new
// stay, so the earlier 400 ms stay over cell 0 is a feint; counted before
// it, the click falls in the earlier stay and the later stay is the feint.
{
  const layout = { ...layoutAt(0, false), cursorObservationsBefore: 0 };
  const sampleT = [0, 400, 800], sampleX = [5, 15, 25], sampleY = [5, 5, 5];
  const click = (before) => ({ t: 400, kind: 'lup', x: 15, y: 5, index: 1, cursorObservationsBefore: before });
  const dwellsOfWalk = (events) => JSON.stringify(clicklessDwellWalk(sampleT, sampleX, sampleY, NO_MERGED_OBSERVATIONS, events).dwells);
  checks += 3;
  if (dwellsOfWalk([layout, click(2)]) !== JSON.stringify([{ cell: 0, exitT: 400, certain: true }])) {
    throw new Error('counted after: ' + dwellsOfWalk([layout, click(2)]));
  }
  if (dwellsOfWalk([layout, click(1)]) !== JSON.stringify([{ cell: 1, exitT: 800, certain: true }])) {
    throw new Error('counted before: ' + dwellsOfWalk([layout, click(1)]));
  }
  if (queue(sampleT, sampleX, sampleY, NO_MERGED_OBSERVATIONS, [layout, click(2)]).queuedClickCount !== 0) {
    throw new Error('counted after: no press on cell 0');
  }
  // Without the count, either stay may be the dwell: one feint either way,
  // and each dwell only possible.
  const uncounted = { t: 400, kind: 'lup', x: 15, y: 5, index: 1 };
  const walk = clicklessDwellWalk(sampleT, sampleX, sampleY, NO_MERGED_OBSERVATIONS, [layout, uncounted]);
  checks += 2;
  if (waste(sampleT, sampleX, sampleY, NO_MERGED_OBSERVATIONS, [layout, uncounted]).feintCount !== 1) {
    throw new Error('uncounted: the feint count is one in both orders');
  }
  if (walk.dwells.length !== 2 || walk.dwells.some((dwell) => dwell.certain)) {
    throw new Error('uncounted: two possible dwells, ' + JSON.stringify(walk.dwells));
  }
}

// A counted left press fixes the side of an uncounted layout logged before
// it at the same instant (audit 636): the press counts the sample at t 400
// after it, so the layout that moves the board 10 px came before that
// sample, which then maps to cell 0 and continues the stay; without the
// press's count the layout could follow the sample and break the stay.
{
  const first = { ...layoutAt(0, false), cursorObservationsBefore: 0 };
  const shifted = layoutAt(400, true);
  const press = { t: 400, kind: 'ldown', x: 15, y: 5, index: 0, cursorObservationsBefore: 1 };
  const sampleT = [0, 400, 800, 1200], sampleX = [5, 15, 15, 35], sampleY = [5, 5, 5, 5];
  const walk = clicklessDwellWalk(sampleT, sampleX, sampleY, NO_MERGED_OBSERVATIONS, [first, shifted, press]);
  checks++;
  if (JSON.stringify(walk.dwells) !== JSON.stringify([{ cell: 0, exitT: 1200, certain: true }])) {
    throw new Error('a counted press orders the layout before it: ' + JSON.stringify(walk.dwells));
  }
}

const cpuMsSince = (start) => {
  const u = process.cpuUsage(start);
  return (u.user + u.system) / 1000;
};

// Forty uncounted ties, each choosing which of two neighboring 400 ms stays
// is clickless: the walk keeps two states at a time and the feint count,
// one per tie, agrees.
{
  const sampleT = [], sampleX = [], events = [{ ...layoutAt(0, false), cursorObservationsBefore: 0 }];
  for (let k = 0; k <= 80; k++) {
    sampleT.push(400 * k);
    sampleX.push(k % 2 === 0 ? 5 : 15);
    if (k % 2 === 1) events.push({ t: 400 * k, kind: 'rdown', x: 15, y: 5, index: 1 });
  }
  const started = process.cpuUsage();
  const walk = clicklessDwellWalk(sampleT, sampleX, sampleT.map(() => 5), NO_MERGED_OBSERVATIONS, events);
  checks += 2;
  if (walk.feintCountLo !== 40 || walk.feintCountHi !== 40) {
    throw new Error('forty ties: feints ' + walk.feintCountLo + '-' + walk.feintCountHi + ', want 40');
  }
  if (cpuMsSince(started) > 5000 || walk.dwells.length > 2 * sampleT.length) {
    throw new Error('forty ties: the walk grew with the number of orders');
  }
}

// An uncounted layout at every sample's instant, alternating between two
// positions 10 px apart under a still cursor: each sample's cell depends on
// its own tie, so orders leave many stay starts open. Stays that have
// lasted FEINT_DWELL_MS merge, so the walk stays linear: 20,000 samples
// 16 ms apart (a 60 Hz mouse over 320 s) well under 5 s CPU (even under
// parallel tolerance-check instrumentation).
{
  const sampleT = [], events = [{ ...layoutAt(0, false), cursorObservationsBefore: 0 }];
  for (let k = 0; k < 20000; k++) {
    sampleT.push(16 * (k + 1));
    events.push(layoutAt(16 * (k + 1), k % 2 === 0));
  }
  const started = process.cpuUsage();
  const walk = clicklessDwellWalk(sampleT, sampleT.map(() => 15), sampleT.map(() => 5), NO_MERGED_OBSERVATIONS, events);
  const elapsedMs = cpuMsSince(started);
  checks++;
  if (elapsedMs > 5000) throw new Error('alternating layout ties: ' + Math.round(elapsedMs) + ' ms CPU for 20,000 samples');
  if (!(walk.feintCountLo <= walk.feintCountHi)) throw new Error('alternating layout ties: no feint bounds');
}

// The same ties with samples 1 ms apart: no stay lasts FEINT_DWELL_MS
// before the cell can change again, so up to two states per sample in the
// last 300 ms stay open; the work grows with the samples times that window
// (300 here), which a trace counting every event never reaches.
{
  const sampleT = [], events = [{ ...layoutAt(0, false), cursorObservationsBefore: 0 }];
  for (let k = 0; k < 1000; k++) {
    sampleT.push(k + 1);
    events.push(layoutAt(k + 1, k % 2 === 0));
  }
  const started = process.cpuUsage();
  const walk = clicklessDwellWalk(sampleT, sampleT.map(() => 15), sampleT.map(() => 5), NO_MERGED_OBSERVATIONS, events);
  const elapsedMs = cpuMsSince(started);
  checks++;
  if (elapsedMs > 10000) throw new Error('dense layout ties: ' + Math.round(elapsedMs) + ' ms CPU for 1,000 samples 1 ms apart');
  // An order can change cell at every sample (no feint) or hold three
  // 300 ms stays and leave each (at 301, 601 and 901 ms).
  if (walk.feintCountLo !== 0 || walk.feintCountHi !== 3) {
    throw new Error('dense layout ties: feints ' + walk.feintCountLo + '-' + walk.feintCountHi + ', want 0-3');
  }
  // Counted, the same trace walks one state.
  let observations = 0;
  const counted = events.map((ev, e) => ({ ...ev, cursorObservationsBefore: e === 0 ? 0 : observations++ }));
  const countedWalk = clicklessDwellWalk(sampleT, sampleT.map(() => 15), sampleT.map(() => 5), NO_MERGED_OBSERVATIONS, counted);
  checks++;
  if (countedWalk.dwells.some((dwell) => !dwell.certain) || countedWalk.feintCountLo !== countedWalk.feintCountHi) {
    throw new Error('dense layout ties, counted: the order is known');
  }
}

// Twenty thousand uncounted layouts and clicks received at one sample's
// instant: each of their 20,001 splits costs one step, not a replay of the
// events before and after it.
{
  const events = [{ ...layoutAt(0, false), cursorObservationsBefore: 0 }];
  for (let k = 0; k < 20000; k++) {
    events.push(k % 3 === 0 ? layoutAt(400, k % 2 === 0) : { t: 400, kind: 'rdown', x: 15, y: 5, index: 1 });
  }
  const sampleT = [0, 400, 800, 1200], sampleX = [5, 15, 15, 25], sampleY = [5, 5, 5, 5];
  const started = process.cpuUsage();
  const walk = clicklessDwellWalk(sampleT, sampleX, sampleY, NO_MERGED_OBSERVATIONS, events);
  const elapsedMs = cpuMsSince(started);
  checks++;
  if (elapsedMs > 5000) throw new Error('events tied at one sample: ' + Math.round(elapsedMs) + ' ms CPU for 20,000 events');
  if (!(walk.feintCountLo <= walk.feintCountHi)) throw new Error('events tied at one sample: no feint bounds');
}

// A count that disagrees with receipt times stops the walk loudly.
{
  const layout = { ...layoutAt(0, false), cursorObservationsBefore: 0 };
  checks++;
  let thrown = null;
  try {
    clicklessDwellWalk([0, 400], [5, 15], [5, 5], NO_MERGED_OBSERVATIONS,
      [layout, { t: 100, kind: 'lup', x: 5, y: 5, index: 0, cursorObservationsBefore: 2 }]);
  } catch (error) { thrown = error; }
  if (thrown === null || !/disagrees with receipt times/.test(thrown.message)) {
    throw new Error('a count after a later sample must throw, got ' + thrown);
  }
}

console.log('dwell order: ' + checks + ' checks over every allowed order (feints: ' + tally.feintsAgreeing
  + ' traces agreeing, ' + tally.feintsDisagreeing + ' disagreeing; queue measures: ' + tally.queueAgreeing
  + ' reported, ' + tally.queueDisagreeing + ' disagreeing, ' + tally.queueLeftOutAgreeing
  + ' left out though the orders agree)');
