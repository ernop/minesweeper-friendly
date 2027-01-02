"use strict";

importScripts('worker-version.js?v=20261218-release-guards');
stopUnlessPageMatches('analysis-worker.js?v=20270102-current-winrates');
importScripts('trend-fit.js?v=20260925-worker-analysis', 'board-grid.js?v=20261215-closed-reads',
  'game/trace-metrics.js?v=20270102-current-winrates',
  'game/evaluation.js?v=20270102-current-winrates',
  'game-data.js?v=20261125-rank-r1', 'game/metric-definitions.js?v=20270102-current-winrates',
  'board-shape.js?v=20261020-no-left-panel', 'zini.js?v=20261020-no-left-panel', 'board-metrics.js?v=20261020-no-left-panel',
  'game/rankings.js?v=20270102-current-winrates',
  'game/charts.js?v=20270102-current-winrates', 'game/game-data-chart.js?v=20270102-current-winrates',
  'guardian-angel.js?v=20261228-guardian-angel-v5', 'odds.js?v=20261218-audit-831', 'board-icons.js?v=20261105-glyph-sizes',
  'game/replay-model.js?v=20270102-current-winrates',
  'during-game.js?v=20261230-recover-early-chords');

let config;

// The latest finished game's and the latest restored game's traces and
// final boards, each with the during-the-game model built from it on first
// request: the rows read a game by its endedAt, so the after-game window
// clones a trace only once. Held apart, a game judged late while an old
// game is shown leaves the old game's in place.
const duringGameHeld = { finished: null, restored: null };

function holdDuringGameSource(origin, source) {
  duringGameHeld[origin] = { source, model: null };
}

function heldDuringGame(gameId) {
  for (const held of [duringGameHeld.finished, duringGameHeld.restored]) {
    if (held !== null && held.source.id === gameId) return held;
  }
  throw new Error('game ' + gameId + ' is not the latest finished or restored game');
}

function heldDuringGameSource(gameId) {
  return heldDuringGame(gameId).source;
}

function heldDuringGameModel(data) {
  const held = heldDuringGame(data.gameId);
  if (held.model === null) {
    held.model = DuringGame.model({ ...held.source, timeMs: data.timeMs, outcome: data.outcome });
  }
  return held.model;
}

// The flags standing when the game ended: the last decision's board and that
// decision's own flag change.
function standingFlags(events) {
  const decisions = pathDecisionEvents(events);
  const last = decisions[decisions.length - 1].evaluation;
  const flagged = positionFlags(last.position);
  if (last.action === 'flag-place') flagged.add(last.selected[0]);
  if (last.action === 'flag-remove') flagged.delete(last.selected[0]);
  return [...flagged];
}

// The game being played, as the open motion stats section's feed sends it:
// its trace so far, and the samples and events the latest value it computed
// covered with that value. Nothing else runs during play.
let liveGame = null;

function liveGameOf(traceId) {
  if (liveGame === null || liveGame.id !== traceId) {
    liveGame = { id: traceId, t: [], x: [], y: [], merged: { sample: [], x: [], y: [] }, events: [],
      travel: new Float64Array(0), computer: createTraceMetricComputer(), latest: null };
  }
  return liveGame;
}

// The live game's cursor travel per sample: a request measures only the
// samples it sent (from the first it replaced), and one that only moves the
// clock measures none.
function liveTravel(game) {
  if (game.travel.length !== game.x.length) game.travel = sampleTravelPx(game.x, game.y, game.merged, game.travel);
  return game.travel;
}

// The live game's trace metrics at a sample time, from the samples and
// events up to it. Time alone passing reuses the latest value with the new
// wall time. A later observation at a sample's instant replaces the sample
// without adding one, and always adds a merged observation (traceMove in
// game/input-trace.js), so the merged count is part of what the value covers.
function liveMetricsAt(game, at) {
  let samples = game.t.length;
  while (samples > 0 && game.t[samples - 1] > at) samples--;
  let events = game.events.length;
  while (events > 0 && game.events[events - 1].t > at) events--;
  let merged = game.merged.sample.length;
  while (merged > 0 && game.merged.sample[merged - 1] >= samples) merged--;
  const latest = game.latest;
  const metrics = latest !== null && latest.samples === samples && latest.events === events
    && latest.merged === merged
    ? { ...latest.metrics, wallDurationMs: at, bio: { ...latest.metrics.bio,
      wallDurationMs: at, silenceRatio: traceSilenceRatio(latest.metrics.bio.movementMs, at) } }
    : game.computer(game.t.slice(0, samples), game.x.slice(0, samples), game.y.slice(0, samples),
      liveTravel(game).slice(0, samples), game.merged, game.events.slice(0, events), at);
  game.latest = { samples, events, merged, metrics };
  return metrics;
}

// The held game's trace metrics at each of its sample times: the motion
// stats series, computed when the open section first shows the game.
function metricSeriesAt(source, sampleTimes) {
  const t = Float64Array.from(source.t);
  const x = Float64Array.from(source.x);
  const y = Float64Array.from(source.y);
  const travel = sampleTravelPx(x, y, source.merged);
  const computer = createTraceMetricComputer();
  const includedEvents = [], series = createMetricSeries();
  let samples = 0, eventIndex = 0;
  for (const at of sampleTimes) {
    while (samples < t.length && t[samples] <= at) samples++;
    while (eventIndex < source.events.length && source.events[eventIndex].t <= at) {
      includedEvents.push(source.events[eventIndex++]);
    }
    appendMetricSeries(series, computer(t.subarray(0, samples), x.subarray(0, samples),
      y.subarray(0, samples), travel.subarray(0, samples), source.merged, includedEvents, at));
  }
  return series;
}

function analyzeTrace(data) {
  const { t, x, y, merged, events, wallMs } = data;
  return { metrics: computeAllTraceMetrics(t, x, y, sampleTravelPx(x, y, merged), merged, events, wallMs),
    spatial: computeSpatialBias(events) };
}

// The record's measurements the plan asks for, of the game the worker holds
// as gameId. Move habits and the fastclick gap come from the
// during-the-game model, which the live perf charts then reuse.
function finishedMeasurements(plan, metrics, gameId) {
  const measurements = {};
  if (!plan.drill) {
    if (plan.needZini) measurements.zini = Zini.zini(plan.width, plan.height, plan.mines);
    if (plan.needBoardMetrics) Object.assign(measurements, BoardMetrics.analyze(plan.width, plan.height, plan.mines));
  }
  if (plan.needCadence && Number.isFinite(metrics.cad.gapSpreadRatio)) {
    measurements.cadenceSpread = metrics.cad.gapSpreadRatio;
  }
  if (plan.needMoveHabits) {
    Object.assign(measurements, DuringGame.moveHabits(heldDuringGameModel({ gameId, timeMs: plan.timeMs, outcome: plan.outcome })));
  }
  if (plan.needFastclickGap) {
    Object.assign(measurements, DuringGame.fastclickGap(heldDuringGameModel({ gameId, timeMs: plan.timeMs, outcome: plan.outcome })));
  }
  if (plan.needFlagChordGap) {
    Object.assign(measurements, DuringGame.flagChordGap(heldDuringGameModel({ gameId, timeMs: plan.timeMs, outcome: plan.outcome })));
  }
  if (plan.needGivenOpeningBv3) {
    const solved = DuringGame.bv3SolvedAtStart(plan.width, plan.height, plan.mines, heldDuringGameSource(gameId).events);
    if (solved !== undefined) measurements.givenOpeningBv3 = solved;
  }
  return measurements;
}

function analyze(kind, data) {
  switch (kind) {
    case 'trends': return fitTrendLines(data.pairs, data.todayPairs);
    case 'scatter': return scatterPlotData(data.points, data.trimY);
    case 'trace': return analyzeTrace(data);
    // A game at its end, or at the next load when its page closed first
    // (completePendingGames): its decisions judged, then its measurements and
    // motion stats, every board proved once for all of them.
    case 'finished-game': {
      const proofs = DuringGame.positionProofs();
      const evaluation = completeGameEvaluations({ events: data.trace.events,
        guardianAngelEnabled: data.guardianAngelEnabled, guessLedger: data.guessLedger }, proofs);
      holdDuringGameSource('finished', { id: data.gameId, width: data.width, height: data.height, mines: data.mines,
        revealedAtEnd: data.revealedAtEnd, guardianAngelEnabled: data.guardianAngelEnabled, t: data.trace.t, x: data.trace.x, y: data.trace.y,
        merged: data.trace.merged, events: data.trace.events,
        initialPageState: data.trace.initialPageState, proofs });
      const motion = analyzeTrace(data.trace);
      return { ...motion, evaluation, measurements: finishedMeasurements(data, motion.metrics, data.gameId) };
    }
    case 'live-trace': {
      const game = liveGameOf(data.traceId);
      // fromSample restarts at the last sample sent when a later observation
      // at its instant replaced it.
      for (const key of ['t', 'x', 'y']) {
        game[key].length = data.fromSample;
        for (const value of data[key]) game[key].push(value);
      }
      for (const key of ['sample', 'x', 'y']) {
        for (const value of data.merged[key]) game.merged[key].push(value);
      }
      for (const value of data.events) game.events.push(value);
      game.travel = game.travel.subarray(0, Math.min(game.travel.length, data.fromSample));
      return data.sampleTimes.map((at) => liveMetricsAt(game, at));
    }
    case 'motion-series': return metricSeriesAt(heldDuringGameSource(data.gameId), data.sampleTimes);
    case 'restore-trace': {
      const { sampleT: t, sampleX: x, sampleY: y, merged, events } = data;
      holdDuringGameSource('restored', { id: data.endedAt, width: data.measurementPlan.width, height: data.measurementPlan.height,
        mines: data.measurementPlan.mines, revealedAtEnd: data.finalBoard.cells.map((cell) => cell.revealed),
        guardianAngelEnabled: data.guardianAngelEnabled, t, x, y, merged, events,
        initialPageState: data.initialPageState, proofs: DuringGame.positionProofs() });
      const metrics = computeAllTraceMetrics(t, x, y, sampleTravelPx(x, y, merged), merged, events, data.endedAt - data.startedAt);
      return { metrics, spatial: computeSpatialBias(events),
        measurements: finishedMeasurements(data.measurementPlan, metrics, data.endedAt) };
    }
    case 'during-game': return DuringGame.view(heldDuringGameModel(data), data.rows, data.average);
    case 'game-data-examples': {
      const m = heldDuringGameModel(data);
      const { width, height, mines, events } = heldDuringGameSource(data.gameId);
      return GameData.examples(width, height, mines, m.recorded ? { events: m.events, flagged: standingFlags(events) } : null);
    }
    case 'ranks': {
      config = data.config;
      const { record, records, options, preferences, referenceMs } = data;
      const plan = resultRankPlan(record, records, options, preferences, referenceMs);
      const wins = records.filter((r) => r.outcome === 'win');
      const charts = (specs, mode, yMetric) => specs.map((spec) => {
        if (!preferences.shownThings.averageCharts || wins.length < 2
            || (spec.setting && !preferences.shownThings[spec.setting])
            || (spec.setting === 'largestIsland' && !preferences.shownThings.boardShapeTables)) return null;
        return averageScatterData(spec, wins, records, record, options.historyView, mode, referenceMs, yMetric);
      });
      plan.perfCharts = charts(PERF_CHART_SPECS, preferences.perfChartMode, 'msPerBv3');
      plan.boardCharts = charts(BOARD_CHART_SPECS, preferences.boardChartMode, 'time');
      return plan;
    }
    case 'recent-placements':
      return recentPlacementRows(data);
    case 'win-rate-stretches':
      return winRateStretchOverview(data);
    case 'game-data': {
      const { record, records, preferences } = data;
      const wins = records.filter((r) => r.outcome === 'win');
      const comparisons = [...boardMetricCandidates([record], wins), ...boardShapeCandidates([record], wins)]
        .filter((c) => preferences.gameDataBoardTraits[c.measurementId]);
      return [...GameData.rows(record, records, preferences, data.config, data.referenceMs),
        ...boardTraitRankProfile(record, comparisons, records, preferences.gameDataPool, preferences.sessionDefinition, data.referenceMs)];
    }
    case 'game-data-history': {
      const groups = GameData.history(data.records, data.endedAt, data.sessionDefinition, data.page, data.pageSize);
      return { total: groups.total, windows: groups.windows.map((group) => ({ endedAt: group.endedAt,
        stats: GameData.summary(group.records, data.metric, data.config) })) };
    }
    default: throw new Error('Unknown analysis task: ' + kind);
  }
}

self.onmessage = ({ data: { id, kind, payload } }) => {
  try { self.postMessage({ id, result: analyze(kind, payload) }); }
  catch (error) { self.postMessage({ id, error: kind + ': ' + error.message, stack: error.stack }); }
};
