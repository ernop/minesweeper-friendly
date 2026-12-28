'use strict';

// Pure statistical and correlation engine for AI Coaching Programs
// (docs/implementation/coaches.md). Shared by coaches-worker.js and Node tests.
// Zero DOM or storage access.

const COACH_EVAL_AFK_MAX_MS = 180000;
const COACH_EVAL_EXPERT_KEY = '30x16/99@standard';
const COACH_EVAL_OVERLAP_WINDOW_MS = 24 * 60 * 60 * 1000;
const COACH_EVAL_DAY_TRANSFER_WINDOW_MS = 12 * 60 * 60 * 1000;

function evalQuantile(values, q) {
  if (!values || values.length === 0) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return lo === hi ? sorted[lo] : sorted[lo] * (hi - pos) + sorted[hi] * (pos - lo);
}

function evalMedian(values) {
  return evalQuantile(values, 0.5);
}

function evalMean(values) {
  if (!values || values.length === 0) return null;
  let sum = 0;
  for (let i = 0; i < values.length; i++) sum += values[i];
  return sum / values.length;
}

// Abramowitz & Stegun 7.1.26 erfc approximation (max error < 1.5e-7).
function evalErfc(x) {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  const ans = t * Math.exp(
    -z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418
    + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587
    + t * (-0.82215223 + t * 0.17087277)))))))));
  return x >= 0 ? ans : 2 - ans;
}

// Two-sided Mann-Whitney U test with exact tie correction and continuity correction,
// plus Cliff's delta (effect size in [-1, 1], positive means group b > group a).
function evalMannWhitney(a, b) {
  const n1 = a ? a.length : 0;
  const n2 = b ? b.length : 0;
  if (n1 < 5 || n2 < 5) {
    return { pValue: null, cliffsDelta: evalCliffsDelta(a, b), n1, n2 };
  }
  const combined = new Array(n1 + n2);
  for (let i = 0; i < n1; i++) combined[i] = { v: a[i], g: 0 };
  for (let i = 0; i < n2; i++) combined[n1 + i] = { v: b[i], g: 1 };
  combined.sort((x, y) => x.v - y.v);

  const N = combined.length;
  let r1 = 0;
  let tieSum = 0;
  let i = 0;
  while (i < N) {
    let j = i;
    while (j + 1 < N && combined[j + 1].v === combined[i].v) j++;
    const avgRank = 0.5 * (i + j) + 1;
    const t = j - i + 1;
    if (t > 1) tieSum += t * (t * t - 1);
    for (let k = i; k <= j; k++) {
      if (combined[k].g === 0) r1 += avgRank;
    }
    i = j + 1;
  }

  const u1 = r1 - (n1 * (n1 + 1)) / 2;
  const mu = (n1 * n2) / 2;
  const denom = N * (N - 1);
  const variance = (n1 * n2 / 12) * ((N + 1) - (denom > 0 ? tieSum / denom : 0));
  if (variance <= 0) {
    return { pValue: 1.0, cliffsDelta: evalCliffsDelta(a, b), n1, n2 };
  }
  const z = Math.max(0, Math.abs(u1 - mu) - 0.5) / Math.sqrt(variance);
  const pValue = Math.min(1, Math.max(0, evalErfc(z / Math.SQRT2)));
  return { pValue, cliffsDelta: evalCliffsDelta(a, b), n1, n2 };
}

function evalCliffsDelta(a, b) {
  const n1 = a ? a.length : 0;
  const n2 = b ? b.length : 0;
  if (n1 === 0 || n2 === 0) return null;
  let more = 0;
  let less = 0;
  for (let i = 0; i < n2; i++) {
    const vb = b[i];
    for (let j = 0; j < n1; j++) {
      if (vb > a[j]) more++;
      else if (vb < a[j]) less++;
    }
  }
  return (more - less) / (n1 * n2);
}

// Interpolates elapsed time spent in the final 80-100% of board progress for clean Expert wins.
// Requires actual boardProgress evidence in actionEvaluations; returns null if absent.
function evalEndgameTime80to100(record) {
  if (!record || record.outcome !== 'win' || !record.timeMs || record.timeMs > COACH_EVAL_AFK_MAX_MS) {
    return null;
  }
  const aes = record.actionEvaluations;
  if (!Array.isArray(aes) || aes.length === 0) return null;
  const pts = [[0, 0]];
  let realProgressPts = 0;
  for (let i = 0; i < aes.length; i++) {
    const ev = aes[i];
    const bp = ev && ev.evidence ? ev.evidence.boardProgress : null;
    if (bp !== null && bp !== undefined && ev.atMs !== null && ev.atMs !== undefined) {
      pts.push([Number(bp), Number(ev.atMs) / 1000]);
      realProgressPts++;
    }
  }
  if (realProgressPts === 0) return null;
  const totalSec = record.timeMs / 1000;
  pts.push([1, totalSec]);
  pts.sort((x, y) => x[1] - y[1]);
  for (let k = 1; k < pts.length; k++) {
    if (pts[k][0] >= 0.8) {
      const p0 = pts[k - 1][0];
      const t0 = pts[k - 1][1];
      const p1 = pts[k][0];
      const t1 = pts[k][1];
      const t80 = p1 > p0 ? t0 + ((0.8 - p0) / (p1 - p0)) * (t1 - t0) : t1;
      const dt = totalSec - t80;
      return dt > 0.2 ? dt : null;
    }
  }
  return null;
}

// Summarizes a slice of Expert (30x16/99@standard) game records identically to evaluate_progress.py.
function summarizeExpertSlice(records) {
  const list = Array.isArray(records) ? records : [];
  const winsAll = [];
  const winsClean = [];
  const losses = [];
  for (let i = 0; i < list.length; i++) {
    const r = list[i];
    if (!r) continue;
    if (r.outcome === 'win' && r.timeMs) {
      winsAll.push(r);
      if (r.timeMs <= COACH_EVAL_AFK_MAX_MS) winsClean.push(r);
    } else if (r.outcome === 'loss' && r.timeMs !== null && r.timeMs !== undefined) {
      losses.push(r);
    }
  }

  const series = {
    timeS: [],
    bv3s: [],
    clicksPerSec: [],
    ioe: [],
    bccOverHzini: [],
    flagChordGapMs: [],
    fastclickGapMs: [],
    moveGapMedianMs: [],
    cadenceSpread: [],
    noOpClicks: [],
    chordShortOfFlags: [],
    chordNothingToOpen: [],
    flagsPlaced: [],
    unusedCorrectFlags: [],
    flagsRemoved: [],
    endgame80to100s: [],
    movesMovedOn: [],
    forkMoves: [],
    forkNearestPct: [],
    mousePathKpx: [],
    pxPerClick: [],
    gwsPerWin: [],
  };

  function pushFinite(arr, val) {
    if (val !== null && val !== undefined && Number.isFinite(val)) arr.push(val);
  }

  for (let i = 0; i < winsClean.length; i++) {
    const r = winsClean[i];
    const sec = r.timeMs / 1000;
    pushFinite(series.timeS, sec);
    if (r.bv3) pushFinite(series.bv3s, r.bv3 / sec);
    const hasNoOp = r.noOpClicks !== null && r.noOpClicks !== undefined;
    const totalClicks = hasNoOp && r.boardChangingClicks !== undefined
      ? r.boardChangingClicks + r.noOpClicks
      : null;
    if (totalClicks !== null && totalClicks > 0) {
      pushFinite(series.clicksPerSec, totalClicks / sec);
      if (r.bv3) pushFinite(series.ioe, r.bv3 / totalClicks);
      if (r.mousePathPx !== null && r.mousePathPx !== undefined) {
        pushFinite(series.pxPerClick, r.mousePathPx / totalClicks);
      }
    }
    if (r.hzini && r.boardChangingClicks !== undefined) {
      pushFinite(series.bccOverHzini, r.boardChangingClicks / r.hzini);
    }
    pushFinite(series.flagChordGapMs, r.flagChordGapMs);
    pushFinite(series.fastclickGapMs, r.fastclickGapMs);
    pushFinite(series.moveGapMedianMs, r.moveGapMedianMs);
    pushFinite(series.cadenceSpread, r.cadenceSpread);
    pushFinite(series.noOpClicks, r.noOpClicks);
    pushFinite(series.flagsPlaced, r.flagsPlaced);
    pushFinite(series.unusedCorrectFlags, r.unusedCorrectFlags);
    pushFinite(series.flagsRemoved, r.flagsRemoved);
    pushFinite(series.endgame80to100s, evalEndgameTime80to100(r));
    pushFinite(series.movesMovedOn, r.movesMovedOn);
    pushFinite(series.forkMoves, r.forkMoves);
    if (r.forkMoves > 0 && r.forkMovesToNearestArea !== null && r.forkMovesToNearestArea !== undefined) {
      pushFinite(series.forkNearestPct, (100 * r.forkMovesToNearestArea) / r.forkMoves);
    }
    if (r.mousePathPx !== null && r.mousePathPx !== undefined) {
      pushFinite(series.mousePathKpx, r.mousePathPx / 1000);
    }

    const aes = r.actionEvaluations;
    if (Array.isArray(aes) && aes.length > 0) {
      let csf = 0;
      let cno = 0;
      let gws = 0;
      for (let j = 0; j < aes.length; j++) {
        const e = aes[j];
        if (!e) continue;
        if (e.action === 'no-op' && e.evidence) {
          if (e.evidence.reason === 'chord-short-of-flags') csf++;
          else if (e.evidence.reason === 'chord-nothing-to-open') cno++;
        }
        if (Array.isArray(e.mistakes) && e.mistakes.includes('guessed-with-safe-move')) gws++;
      }
      series.chordShortOfFlags.push(csf);
      series.chordNothingToOpen.push(cno);
      series.gwsPerWin.push(gws);
    }
  }

  let early5s = 0;
  let move2EarlyDeaths = 0;
  let move2Trap = 0;
  let lateLosses = 0;
  let lateAvoidable = 0;
  let lateWfc = 0;
  let lateGws = 0;
  const TRAP_CELLS = new Set([1, 30, 31]);

  for (let i = 0; i < losses.length; i++) {
    const r = losses[i];
    if (r.timeMs < 5000) early5s++;
    if (r.timeMs >= 40000) lateLosses++;
    const aes = r.actionEvaluations || [];
    let death = null;
    for (let j = aes.length - 1; j >= 0; j--) {
      if (aes[j] && aes[j].result === 'death') {
        death = aes[j];
        break;
      }
    }
    if (!death) continue;
    const ev = death.evidence || {};
    if (r.timeMs < 5000 && death.actionNumber === 2 && death.action === 'reveal') {
      move2EarlyDeaths++;
      if (Array.isArray(death.selected) && death.selected.some((cell) => TRAP_CELLS.has(cell))) {
        move2Trap++;
      }
    }
    if (r.timeMs >= 40000) {
      if (death.action === 'chord') {
        lateWfc++;
        lateAvoidable++;
      } else if (ev.knowledge === 'proven-mine') {
        lateAvoidable++;
      } else if (ev.safeAvailable === true) {
        lateGws++;
        lateAvoidable++;
      }
    }
  }

  const medians = {};
  const means = {};
  const counts = {};
  for (const [key, vals] of Object.entries(series)) {
    medians[key] = evalMedian(vals);
    means[key] = evalMean(vals);
    counts[key] = vals.length;
  }

  return {
    nGames: list.length,
    nWinsAll: winsAll.length,
    nWinsClean: winsClean.length,
    afkExcluded: winsAll.length - winsClean.length,
    bestTimeS: series.timeS.length ? Math.min(...series.timeS) : null,
    wrPct: list.length ? (100 * winsAll.length) / list.length : null,
    early5sPct: list.length ? (100 * early5s) / list.length : null,
    move2EarlyDeaths,
    move2TrapPct: move2EarlyDeaths ? (100 * move2Trap) / move2EarlyDeaths : null,
    lateLosses,
    lateAvoidablePct: lateLosses ? (100 * lateAvoidable) / lateLosses : null,
    lateWfcPct: lateLosses ? (100 * lateWfc) / lateLosses : null,
    lateGwsPct: lateLosses ? (100 * lateGws) / lateLosses : null,
    medians,
    means,
    counts,
    series,
  };
}

// Summarizes sub-skill progress directly from coaching events for a program.
function summarizeCoachingActivities(events, programId, activitySpecs) {
  const mine = (events || [])
    .filter((e) => e && e.programId === programId)
    .sort((a, b) => a.startedAt - b.startedAt);
  const byActivity = new Map();
  for (let i = 0; i < mine.length; i++) {
    const ev = mine[i];
    if (!byActivity.has(ev.activityId)) byActivity.set(ev.activityId, []);
    byActivity.get(ev.activityId).push(ev);
  }

  const specs = Array.isArray(activitySpecs) ? activitySpecs : [];
  const seen = new Set();
  const rows = [];
  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i];
    seen.add(spec.activityId);
    rows.push(buildActivityRow(spec, byActivity.get(spec.activityId) || []));
  }
  for (const [activityId, list] of byActivity.entries()) {
    if (seen.has(activityId)) continue;
    rows.push(buildActivityRow({ activityId, label: activityId, primaryMetric: null, lowerIsBetter: true }, list));
  }

  let totalActiveMs = 0;
  for (let i = 0; i < mine.length; i++) {
    const dt = Math.max(0, (mine[i].endedAt || mine[i].startedAt) - mine[i].startedAt);
    totalActiveMs += Math.min(dt, 60 * 60 * 1000);
  }

  return {
    totalEvents: mine.length,
    firstEventAt: mine.length ? mine[0].startedAt : null,
    lastEventAt: mine.length ? mine[mine.length - 1].endedAt : null,
    totalActiveMin: totalActiveMs / 60000,
    activities: rows,
  };
}

function buildActivityRow(spec, list) {
  const metricKey = spec.primaryMetric || null;
  const vals = [];
  let targetMetCount = 0;
  for (let i = 0; i < list.length; i++) {
    if (list[i].status === 'target-met') targetMetCount++;
    if (metricKey && list[i].metrics && Number.isFinite(list[i].metrics[metricKey])) {
      vals.push(list[i].metrics[metricKey]);
    }
  }
  const firstSlice = vals.slice(0, Math.min(3, vals.length));
  const latestSlice = vals.slice(Math.max(0, vals.length - 3));
  return {
    activityId: spec.activityId,
    label: spec.label || spec.activityId,
    unit: spec.unit || '',
    primaryMetric: metricKey,
    lowerIsBetter: spec.lowerIsBetter !== false,
    target: spec.target !== undefined ? spec.target : null,
    count: list.length,
    targetMetCount,
    firstMedian: evalMedian(firstSlice),
    latestMedian: evalMedian(latestSlice),
    latestValue: vals.length ? vals[vals.length - 1] : null,
    lastAt: list.length ? list[list.length - 1].endedAt : null,
  };
}

// Evaluates pre-registered gates and honest observational correlations between
// coaching events and Expert (30x16/99@standard) games.
function evaluateProgramCorrelation(expertRecords, allCoachingEvents, programSpec, options) {
  const opts = options || {};
  const baselineWindow = Number.isInteger(opts.baselineWindow) && opts.baselineWindow > 0 ? opts.baselineWindow : 1000;
  const sortedGames = (expertRecords || [])
    .filter((r) => r && Number.isFinite(r.endedAt))
    .slice()
    .sort((a, b) => a.endedAt - b.endedAt);

  const events = (allCoachingEvents || [])
    .filter((e) => e && Number.isFinite(e.startedAt))
    .slice()
    .sort((a, b) => a.startedAt - b.startedAt);

  const programId = programSpec.id;
  const programEvents = events.filter((e) => e.programId === programId);
  const otherEvents = events.filter((e) => e.programId !== programId);

  const studyStartAt = opts.sinceMs !== undefined && opts.sinceMs !== null
    ? opts.sinceMs
    : (programEvents.length ? Math.min(...programEvents.map((e) => e.endedAt || e.startedAt)) : null);

  const preAll = studyStartAt !== null
    ? sortedGames.filter((g) => g.endedAt < studyStartAt)
    : sortedGames;
  const preRecent = preAll.slice(Math.max(0, preAll.length - baselineWindow));
  const postAll = studyStartAt !== null
    ? sortedGames.filter((g) => g.endedAt >= studyStartAt)
    : [];

  // Separate post-intervention games into exclusive exposure vs mixed exposure
  // (where another coaching program was active during or ended within 24h before the game).
  const postExclusive = [];
  const postMixed = [];
  const overlappingPrograms = new Set();
  for (let i = 0; i < postAll.length; i++) {
    const g = postAll[i];
    let mixed = false;
    for (let j = 0; j < otherEvents.length; j++) {
      const oe = otherEvents[j];
      const oeEnd = Number.isFinite(oe.endedAt) ? oe.endedAt : oe.startedAt;
      if (oe.startedAt <= g.endedAt && g.endedAt - oeEnd <= COACH_EVAL_OVERLAP_WINDOW_MS) {
        mixed = true;
        overlappingPrograms.add(oe.programId);
      }
    }
    if (mixed) postMixed.push(g);
    else postExclusive.push(g);
  }

  // Same-day / 12-hour transfer comparison within post-intervention games:
  // Expert games finished 0..12h AFTER a completed coaching event in this program.
  const programEventsByEnd = programEvents
    .slice()
    .sort((a, b) => (a.endedAt || a.startedAt) - (b.endedAt || b.startedAt));
  const postAfterStudy = [];
  const postNoRecentStudy = [];
  for (let i = 0; i < postAll.length; i++) {
    const g = postAll[i];
    let hadRecent = false;
    for (let j = programEventsByEnd.length - 1; j >= 0; j--) {
      const pe = programEventsByEnd[j];
      const peEnd = Number.isFinite(pe.endedAt) ? pe.endedAt : pe.startedAt;
      if (peEnd > g.endedAt) continue;
      const elapsed = g.endedAt - peEnd;
      if (elapsed >= 0 && elapsed <= COACH_EVAL_DAY_TRANSFER_WINDOW_MS) {
        hadRecent = true;
      }
      break;
    }
    if (hadRecent) postAfterStudy.push(g);
    else postNoRecentStudy.push(g);
  }

  const baselineSummary = summarizeExpertSlice(preRecent);
  const postSummary = summarizeExpertSlice(postAll);
  const postExclusiveSummary = summarizeExpertSlice(postExclusive);
  const afterStudySummary = summarizeExpertSlice(postAfterStudy);
  const noRecentStudySummary = summarizeExpertSlice(postNoRecentStudy);

  const gates = (programSpec.gates || []).map((gate) => evaluateSingleGate(gate, baselineSummary, postSummary));
  const activitySummary = summarizeCoachingActivities(events, programId, programSpec.activities || []);

  // Build compact correlation table of key Expert metrics before vs after.
  const metricSpecs = [
    { key: 'timeS', label: 'Win time (s)', unit: 's', lowerIsBetter: true, stat: 'median' },
    { key: 'bv3s', label: '3BV/s', unit: '', lowerIsBetter: false, stat: 'median' },
    { key: 'ioe', label: 'IOE', unit: '', lowerIsBetter: false, stat: 'median' },
    { key: 'flagChordGapMs', label: 'Flag-chord gap (ms)', unit: 'ms', lowerIsBetter: true, stat: 'median' },
    { key: 'noOpClicks', label: 'No-op clicks / win', unit: '', lowerIsBetter: true, stat: 'median' },
    { key: 'chordShortOfFlags', label: 'Chord-short-of-flags / win', unit: '', lowerIsBetter: true, stat: 'mean' },
    { key: 'unusedCorrectFlags', label: 'Unused correct flags / win', unit: '', lowerIsBetter: true, stat: 'mean' },
    { key: 'endgame80to100s', label: 'Endgame 80-100% (s)', unit: 's', lowerIsBetter: true, stat: 'median' },
    { key: 'pxPerClick', label: 'Mouse path / click (px)', unit: 'px', lowerIsBetter: true, stat: 'median' },
    { key: 'movesMovedOn', label: 'Area switches / win', unit: '', lowerIsBetter: true, stat: 'median' },
  ];

  const comparisons = metricSpecs.map((spec) => {
    const baseArr = baselineSummary.series[spec.key] || [];
    const postArr = postSummary.series[spec.key] || [];
    const baseVal = spec.stat === 'mean' ? baselineSummary.means[spec.key] : baselineSummary.medians[spec.key];
    const postVal = spec.stat === 'mean' ? postSummary.means[spec.key] : postSummary.medians[spec.key];
    const mw = evalMannWhitney(baseArr, postArr);
    const delta = (baseVal !== null && postVal !== null) ? postVal - baseVal : null;
    const improved = delta === null ? null : (spec.lowerIsBetter ? delta < 0 : delta > 0);
    return {
      key: spec.key,
      label: spec.label,
      unit: spec.unit,
      stat: spec.stat,
      lowerIsBetter: spec.lowerIsBetter,
      baselineValue: baseVal,
      baselineN: baseArr.length,
      postValue: postVal,
      postN: postArr.length,
      delta,
      improved,
      pValue: mw.pValue,
      cliffsDelta: mw.cliffsDelta,
    };
  });

  return {
    programId,
    studyStartAt,
    baselineWindow,
    totalExpertGamesInDb: sortedGames.length,
    exposure: {
      preGames: preRecent.length,
      preAllGames: preAll.length,
      postGames: postAll.length,
      postExclusiveGames: postExclusive.length,
      postMixedGames: postMixed.length,
      overlappingPrograms: [...overlappingPrograms].sort(),
    },
    baseline: stripSeries(baselineSummary),
    post: stripSeries(postSummary),
    postExclusive: stripSeries(postExclusiveSummary),
    transferWindow12h: {
      afterStudy: stripSeries(afterStudySummary),
      withoutRecentStudy: stripSeries(noRecentStudySummary),
    },
    gates,
    comparisons,
    activitySummary,
  };
}

function stripSeries(summary) {
  const { series, ...rest } = summary;
  return rest;
}

function evaluateSingleGate(gate, baselineSummary, postSummary) {
  let baseVal = null;
  let postVal = null;
  let postN = 0;
  let mw = { pValue: null, cliffsDelta: null };

  if (gate.source === 'rate') {
    baseVal = baselineSummary[gate.field];
    postVal = postSummary[gate.field];
    postN = gate.countField ? postSummary[gate.countField] : postSummary.nGames;
  } else {
    const statBag = gate.stat === 'mean' ? 'means' : 'medians';
    baseVal = baselineSummary[statBag][gate.field];
    postVal = postSummary[statBag][gate.field];
    postN = postSummary.counts[gate.field] || 0;
    mw = evalMannWhitney(baselineSummary.series[gate.field] || [], postSummary.series[gate.field] || []);
  }

  const minN = gate.minN || 1;
  let status = 'pending';
  if (postVal !== null && postVal !== undefined && postN >= minN) {
    const passed = gate.op === '<=' ? postVal <= gate.target : postVal >= gate.target;
    status = passed ? 'pass' : 'open';
  } else if (postN > 0) {
    status = 'low-n';
  }

  return {
    id: gate.id,
    tier: gate.tier,
    label: gate.label,
    unit: gate.unit || '',
    op: gate.op,
    target: gate.target,
    minN,
    referenceBaseline: gate.referenceBaseline !== undefined ? gate.referenceBaseline : null,
    liveBaseline: baseVal,
    postValue: postVal,
    postN,
    delta: (baseVal !== null && postVal !== null) ? postVal - baseVal : null,
    pValue: mw.pValue,
    cliffsDelta: mw.cliffsDelta,
    status,
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    COACH_EVAL_AFK_MAX_MS,
    COACH_EVAL_EXPERT_KEY,
    evalQuantile,
    evalMedian,
    evalMean,
    evalMannWhitney,
    evalCliffsDelta,
    evalEndgameTime80to100,
    summarizeExpertSlice,
    summarizeCoachingActivities,
    evaluateProgramCorrelation,
  };
}
