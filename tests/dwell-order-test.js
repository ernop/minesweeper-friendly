'use strict';
// Feints and queued clicks against every order a trace allows: small random
// traces with layouts and clicks received at the same instant as cursor
// samples, merged observations, and the three kinds of event counts a stored
// trace can hold (none before capture version 6, clicks only in 6, every event
// from 7). Each order the receipt times and counts allow is walked plainly;
// a measure must equal the value every order gives, or be absent when the
// orders disagree.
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
  clicklessDwellOutcomes(t, x, y, merged, events));
const queue = (t, x, y, merged, events) => computeQueueMetrics(clicklessDwellOutcomes(t, x, y, merged, events), events);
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

let checks = 0;
const tally = { agreeing: 0, disagreeing: 0, queueDisagreeing: 0 };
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
  for (let c = pick(4); c > 0; c--) {
    const cellX = pick(3);
    events.push({ t: TIMES[pick(TIMES.length)], kind: random() < 0.7 ? 'lup' : 'rdown', x: 5 + 10 * cellX, y: 5, index: cellX });
  }
  events.sort((a, b) => a.t - b.t);

  // A true order consistent with receipt times sets the counts: none, clicks
  // only, or every event.
  const mode = pick(3);
  const counted = (ev) => mode === 2 || (mode === 1 && ev.kind !== 'layout');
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
  const feints = new Set(outcomes.map((dwells) => dwells.length));
  const feintCount = waste(sampleT, sampleX, sampleY, merged, events).feintCount;
  const wantFeints = feints.size === 1 ? [...feints][0] : undefined;
  checks++;
  if (feintCount !== wantFeints) throw new Error(label + ': feints ' + feintCount + ', want ' + wantFeints);
  if (feints.size === 1) tally.agreeing++; else tally.disagreeing++;

  const measured = queue(sampleT, sampleX, sampleY, merged, events);
  const perOrder = outcomes.map((dwells) => queueMetricsOf(dwells, events));
  for (const key of QUEUE_KEYS) {
    const values = new Set(perOrder.map((m) => m[key]));
    const want = values.size === 1 ? [...values][0] : undefined;
    checks++;
    if (measured[key] !== want) throw new Error(label + ': ' + key + ' ' + measured[key] + ', want ' + want);
    if (values.size > 1) tally.queueDisagreeing++;
  }
}
if (tally.agreeing < 500 || tally.disagreeing < 100 || tally.queueDisagreeing < 20) {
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
  const after = queue(sampleT, sampleX, sampleY, NO_MERGED_OBSERVATIONS, [layout, click(2)]);
  const dwellsAfter = clicklessDwellOutcomes(sampleT, sampleX, sampleY, NO_MERGED_OBSERVATIONS, [layout, click(2)]);
  const dwellsBefore = clicklessDwellOutcomes(sampleT, sampleX, sampleY, NO_MERGED_OBSERVATIONS, [layout, click(1)]);
  checks += 3;
  if (JSON.stringify(dwellsAfter) !== JSON.stringify([[{ cell: 0, enterT: 0, exitT: 400 }]])) throw new Error('counted after: ' + JSON.stringify(dwellsAfter));
  if (JSON.stringify(dwellsBefore) !== JSON.stringify([[{ cell: 1, enterT: 400, exitT: 800 }]])) throw new Error('counted before: ' + JSON.stringify(dwellsBefore));
  if (after.queuedClickCount !== 0) throw new Error('counted after: queued ' + after.queuedClickCount);
  // Without the count, both stays are possible dwells, one per order: one
  // feint either way, but which cell it was over is unknown.
  const uncounted = { t: 400, kind: 'lup', x: 15, y: 5, index: 1 };
  checks += 2;
  if (waste(sampleT, sampleX, sampleY, NO_MERGED_OBSERVATIONS, [layout, uncounted]).feintCount !== 1) {
    throw new Error('uncounted: the feint count is one in both orders');
  }
  if (clicklessDwellOutcomes(sampleT, sampleX, sampleY, NO_MERGED_OBSERVATIONS, [layout, uncounted]).length !== 2) {
    throw new Error('uncounted: two dwell lists');
  }
}

// A count that disagrees with receipt times stops the walk loudly.
{
  const layout = { ...layoutAt(0, false), cursorObservationsBefore: 0 };
  checks++;
  let thrown = null;
  try {
    clicklessDwellOutcomes([0, 400], [5, 15], [5, 5], NO_MERGED_OBSERVATIONS,
      [layout, { t: 100, kind: 'lup', x: 5, y: 5, index: 0, cursorObservationsBefore: 2 }]);
  } catch (error) { thrown = error; }
  if (thrown === null || !/disagrees with receipt times/.test(thrown.message)) {
    throw new Error('a count after a later sample must throw, got ' + thrown);
  }
}

console.log('dwell order: ' + checks + ' checks over every allowed order (' + tally.agreeing + ' traces agreeing, '
  + tally.disagreeing + ' disagreeing on feints, ' + tally.queueDisagreeing + ' queue measures disagreeing)');
