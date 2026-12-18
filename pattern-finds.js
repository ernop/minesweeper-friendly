'use strict';

// Pattern finds: how often the player finds a pattern when it is the only way
// forward, how fast, and how many games the misses cost
// (reference/pattern-knowledge-2026-12-12.md, section 1). The episode
// definition is analysis/mentation_eval/patterns.py's; its check,
// analysis/mentation_eval/pattern-finds-check.js, runs this file on the
// study's games and requires the study's counts. Pure; runs in
// pattern-worker.js and in Node.
//
// Needs TrainingCore (training-core.js), GuardianAngel (guardian-angel.js),
// NextMove (next-move.js), and mind-map.js (mindMapClassifyStep,
// MIND_MAP_TECH_BY_ID) loaded first.

const PATTERN_FINDS_KEYS = Object.freeze({
  '9x9/10@standard': Object.freeze({ width: 9, height: 9, mines: 10 }),
  '16x16/40@standard': Object.freeze({ width: 16, height: 16, mines: 40 }),
  '30x16/99@standard': Object.freeze({ width: 30, height: 16, mines: 99 }),
});

// mind-map.js technique classes above counting, grouped by the shape a player
// learns (the flag and open forms of one shape together).
const PATTERN_FINDS_FAMILY_OF = Object.freeze({
  'reveal-1-1-wall': '1-1', 'reveal-1-1-interior': '1-1',
  'flag-1-2-wall': '1-2', 'reveal-1-2-wall': '1-2', 'flag-1-2-interior': '1-2', 'reveal-1-2-interior': '1-2',
  'flag-edge-1-2-1': '1-2-1 edge', 'reveal-edge-1-2-1': '1-2-1 edge',
  'flag-edge-1-2-2-1': '1-2-2-1 edge',
  'overlap-chain-flag': 'overlap chain', 'overlap-chain-reveal': 'overlap chain',
  'corner-1-3-1': '1-3-1 corner',
  'all-numbers': 'multi-clue',
  'mine-total': 'mine count',
});

// Page order, player-facing names, and the catalog diagram shown beside each.
const PATTERN_FINDS_FAMILIES = Object.freeze([
  Object.freeze({ id: '1-1', label: '1-1', diagramTech: 'reveal-1-1-wall' }),
  Object.freeze({ id: '1-2', label: '1-2', diagramTech: 'reveal-1-2-wall' }),
  Object.freeze({ id: '1-2-1 edge', label: '1-2-1 on an edge', diagramTech: 'reveal-edge-1-2-1' }),
  Object.freeze({ id: '1-2-2-1 edge', label: '1-2-2-1 on an edge', diagramTech: 'flag-edge-1-2-2-1' }),
  Object.freeze({ id: 'overlap chain', label: 'Overlap chain', diagramTech: 'overlap-chain-reveal' }),
  Object.freeze({ id: '1-3-1 corner', label: '1-3-1 corner', diagramTech: 'corner-1-3-1' }),
  Object.freeze({ id: 'multi-clue', label: 'Multi-clue shape', diagramTech: 'all-numbers' }),
  Object.freeze({ id: 'mine count', label: 'Mine count', diagramTech: 'mine-total' }),
]);

const PATTERN_FINDS_FOUND = 'found';
const PATTERN_FINDS_GUESSED = 'guessed';
const PATTERN_FINDS_OPENED_MINE = 'openedMine';
const PATTERN_FINDS_LEFT = 'left';
// Same press-matching window as mind-map.js (matchLdown) and build-steps.js.
const PATTERN_FINDS_PRESS_MATCH_MS = 2000;
// The latest games compared with all earlier ones, so a change in finding is visible.
const PATTERN_FINDS_LATEST_GAMES = 1000;
// Fewest decided episodes on each side for a change to be shown (patterns.py learning).
const PATTERN_FINDS_MIN_COMPARE = 20;
const PATTERN_FINDS_BOOTSTRAP = 1000;
const PATTERN_FINDS_SEED = 'f1d5c0de20261214a11ce5ba5e1ba11e';
// The patterns the problems page's missed-pattern drill practises: the two
// shapes behind most missed patterns (reference/pattern-knowledge-2026-12-12.md).
const PATTERN_FINDS_DRILL_FAMILIES = Object.freeze(['1-1', '1-2']);

// When the press that decided a move went down: the matching left press for an
// open or a chord, the right press itself for a flag (build-steps.js pressOf).
// A press ended by a release no page saw or one Scan shield refused is no
// later move's press (build-steps.js does not yet apply this; BACKLOG.md).
// Each move is read at its own input, its position in trace.events, never
// found by time and square: a release, the next press and its marker can
// share one millisecond, and so can a no-op release and the move after it.
function patternFindsPressTimes(trace) {
  const pressAt = new Map();
  let open = null;
  trace.events.forEach((e, position) => {
    if (e.kind === 'ldown') open = e.t;
    else if (e.kind === 'left-release-unseen' || e.kind === 'left-release-refused') open = null;
    else if (e.kind === 'lup') pressAt.set(position, open);
  });
  return (step, input) => {
    if (step.kind === 'flag' || step.kind === 'unflag') return step.t;
    const release = trace.events[input];
    if (!pressAt.has(input) || release.t !== step.t || release.index !== step.index) {
      throw new Error(`move at ${step.t} on square ${step.index}: event ${input} is not its left release`);
    }
    const pressT = pressAt.get(input);
    return pressT !== null && step.t - pressT <= PATTERN_FINDS_PRESS_MATCH_MS ? pressT : null;
  };
}

// The position in trace.events of the game's first reveal, which NextMove
// gives no input: as TrainingCore.replay finds it, the first left release
// that is not half of a two-button chord, on a square no flag placed before
// the game covers. pressTimes checks it against the first reveal's step.
function patternFindsFirstRevealInput(trace) {
  const flagged = new Set();
  for (let position = 0; position < trace.events.length; position++) {
    const e = trace.events[position];
    if (!Number.isInteger(e.index) || e.chordGesture === true) continue;
    if (e.kind === 'rdown') {
      if (flagged.has(e.index)) flagged.delete(e.index);
      else flagged.add(e.index);
    } else if (e.kind === 'lup' && !flagged.has(e.index)) {
      return position;
    }
  }
  throw new Error('the game has no first reveal');
}

// Each move of a replayed game as patterns.py reads its steps row: the move,
// its press-to-press gap, its candidates with their technique classes, and the
// board the player saw before it (view: opened squares and flags).
// Classes are needed only where an episode can read them (no counting reveal
// on offer), so other positions skip the classifier; there proven also lists
// every covered square the numbers prove, flags ignored (candidates leave out
// flagged squares, and a wrong flag can sit on a safe one).
function patternFindsRows(trace, board, deps) {
  const KIND = NextMove.KIND;
  const COUNTING = NextMove.LEVEL.counting;
  const pressOf = patternFindsPressTimes(trace);
  let prevPressT = null;
  const hooks = {
    before: (event, view, { proof }) => ({
      proof,
      lightView: { revealed: new Uint8Array(view.revealed), flagged: new Uint8Array(view.flagged),
        adjacent: view.adjacent, around: view.around },
    }),
    start: (step) => {
      prevPressT = pressOf(step, patternFindsFirstRevealInput(trace));
    },
    row: (s, prev, b) => {
      const pressT = pressOf(s, b.input);
      const gapMs = pressT !== null && prevPressT !== null ? pressT - prevPressT : null;
      prevPressT = pressT;
      const countingReveal = b.cands.some((c) => c[1] === KIND.reveal && c[3] === COUNTING);
      const candTech = countingReveal ? null : b.cands.map((c) => (c[3] > COUNTING
        ? mindMapClassifyStep({ kind: c[1] === KIND.flag ? 'flag' : 'reveal', index: c[0] }, b.lightView, board, b.proof).techId
        : null));
      const proven = countingReveal ? null : [...b.proof.facts.keys()].filter((c) => !b.lightView.revealed[c]);
      return { gapMs, countingReveal, candTech, proven, view: b.lightView };
    },
  };
  return NextMove.gameRows(trace, board, deps, hooks);
}

// Result of an episode move: [result or null for a move that opens nothing,
// technique class of a find] (patterns.py decision).
function patternFindsDecision(row, board, endedAt) {
  const KIND = NextMove.KIND;
  const COUNTING = NextMove.LEVEL.counting;
  const t = row.target;
  if (row.kind === KIND.chord) {
    if (t < 0) throw new Error(`game ${endedAt} move ${row.k}: a chord that is no candidate`);
    const nx = row.index % board.width;
    const ny = Math.floor(row.index / board.width);
    let opened = 0;
    let hardest = -1;
    row.cands.forEach((c, i) => {
      if (c[1] !== KIND.reveal) return;
      const cx = c[0] % board.width;
      const cy = Math.floor(c[0] / board.width);
      if (Math.max(Math.abs(cx - nx), Math.abs(cy - ny)) !== 1) return;
      opened++;
      if (hardest === -1 || c[3] > row.cands[hardest][3]) hardest = i;
    });
    // A chord's candidate extra is the count of squares it opens.
    if (opened < row.cands[t][4]) return [PATTERN_FINDS_GUESSED, null];
    return [PATTERN_FINDS_FOUND, row.candTech[hardest]];
  }
  if (t >= 0) return row.cands[t][3] > COUNTING ? [PATTERN_FINDS_FOUND, row.candTech[t]] : [null, null];
  if (row.kind === KIND.reveal) {
    const mine = row.cands.some((c) => c[1] === KIND.flag && c[0] === row.index);
    return [mine ? PATTERN_FINDS_OPENED_MINE : PATTERN_FINDS_GUESSED, null];
  }
  return [null, null];
}

// The stuck episodes of one game's rows (patterns.py episodes, without the
// guess-placement fields the page does not show); startRow and endRow index
// the rows of the first stuck position and the deciding move. A stuck position offers no
// counting reveal and no ready chord, but a pattern proves a safe square; the
// episode runs through moves that open nothing while that holds. lost: the
// game was lost, so a guess on its last move lost it.
function patternFindsEpisodes(rows, board, endedAt, lost) {
  const KIND = NextMove.KIND;
  const COUNTING = NextMove.LEVEL.counting;
  const patternSafe = (row) => row.cands.some((c) => c[1] === KIND.reveal && c[3] > COUNTING);
  const goesOn = (row) => patternSafe(row) && !row.countingReveal;
  const starts = (row) => goesOn(row) && !row.cands.some((c) => c[1] === KIND.chord);
  const offeredAt = (row, into) => {
    row.cands.forEach((c, i) => {
      if (c[3] > COUNTING) into.add(row.candTech[i]);
    });
  };
  const episodes = [];
  for (let r = 0; r < rows.length; r++) {
    if (!starts(rows[r])) continue;
    const start = r;
    const techs = new Set();
    offeredAt(rows[r], techs);
    let timeMs = 0;
    let decided;
    for (;;) {
      timeMs = timeMs === null || rows[r].gapMs === null ? null : timeMs + rows[r].gapMs;
      decided = patternFindsDecision(rows[r], board, endedAt);
      if (decided[0] !== null || r === rows.length - 1 || !goesOn(rows[r + 1])) break;
      r++;
      offeredAt(rows[r], techs);
    }
    const families = new Set();
    for (const tech of techs) {
      const family = PATTERN_FINDS_FAMILY_OF[tech];
      if (family === undefined) throw new Error(`game ${endedAt} move ${rows[start].k}: pattern-level candidate classed ${tech}`);
      families.add(family);
    }
    const [outcome, tech] = decided;
    episodes.push({
      startRow: start,
      endRow: r,
      families: [...families].sort(),
      result: outcome === null ? PATTERN_FINDS_LEFT : outcome,
      family: tech === null ? null : PATTERN_FINDS_FAMILY_OF[tech],
      timeMs,
      lost: lost && r === rows.length - 1 && (outcome === PATTERN_FINDS_GUESSED || outcome === PATTERN_FINDS_OPENED_MINE),
    });
  }
  return episodes;
}

function patternFindsGameEpisodes(trace, board, deps, lost) {
  const result = patternFindsRows(trace, board, deps);
  if (result.status !== 'replayed') return { status: result.status, episodes: [] };
  return { status: 'replayed', episodes: patternFindsEpisodes(result.rows, board, trace.endedAt, lost) };
}

// The missed-pattern drill's positions in one replayed game: each episode
// where a 1-1 or a 1-2 was the only pattern on offer and the player opened a
// square nothing proved, or a mine. Each holds the board as it stood when the
// pattern became the only way forward (mines, opened squares, the player's
// flags); safe, every covered square the numbers prove safe there, flagged or
// not (the pattern's squares, and any under a wrong flag); patternMines, the
// unflagged mines the pattern proves; start (the square of the move just
// before, where the player's cursor was); and the move made instead. mine:
// the game's mine layout (training-core.js trainingMineLayout).
function patternFindsMissedPositions(rows, episodes, mine, board, endedAt) {
  const KIND = NextMove.KIND;
  const COUNTING = NextMove.LEVEL.counting;
  const squares = (flags) => {
    const out = [];
    for (let i = 0; i < flags.length; i++) if (flags[i]) out.push(i);
    return out;
  };
  const patternMines = (cands) => cands.filter((c) => c[1] === KIND.flag && c[3] > COUNTING).map((c) => c[0]).sort((a, b) => a - b);
  const positions = [];
  for (const episode of episodes) {
    if (episode.families.length !== 1 || !PATTERN_FINDS_DRILL_FAMILIES.includes(episode.families[0])) continue;
    if (episode.result !== PATTERN_FINDS_GUESSED && episode.result !== PATTERN_FINDS_OPENED_MINE) continue;
    const at = rows[episode.startRow];
    const move = rows[episode.endRow];
    positions.push({
      id: endedAt + '-' + at.k,
      endedAt,
      k: at.k,
      family: episode.families[0],
      width: board.width,
      height: board.height,
      mines: squares(mine),
      opened: squares(at.view.revealed),
      flags: squares(at.view.flagged),
      safe: at.proven.filter((c) => !mine[c]).sort((a, b) => a - b),
      patternMines: patternMines(at.cands),
      start: at.prevIndex,
      missed: { square: move.index, kind: move.kind === KIND.chord ? 'chord' : 'reveal', result: episode.result,
        timeMs: episode.timeMs, lost: episode.lost },
    });
  }
  return positions;
}

function patternFindsMedian(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// numpy's default (linear) quantile.
function patternFindsQuantile(sorted, q) {
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.min(lo + 1, sorted.length - 1);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function patternFindsPoisson1(random) {
  const limit = Math.exp(-1);
  let k = 0;
  let p = random();
  while (p > limit) {
    k++;
    p *= random();
  }
  return k;
}

// Game-bootstrap draws of the find rate (Poisson weights per game, as
// patterns.py game_bootstrap), in draw order: a change subtracts two
// selections' draws pairwise, and sorting either first would pair them by
// rank and shrink the change's interval.
function patternFindsRateDraws(perGame, random) {
  const draws = new Float64Array(PATTERN_FINDS_BOOTSTRAP);
  for (let b = 0; b < PATTERN_FINDS_BOOTSTRAP; b++) {
    let found = 0;
    let decided = 0;
    for (const g of perGame) {
      const w = patternFindsPoisson1(random);
      found += w * g.found;
      decided += w * g.decided;
    }
    draws[b] = found / Math.max(decided, 1e-12);
  }
  return draws;
}

// Find rate, time to find, and games lost over the decided episodes of one
// selection (patterns.py summarize).
function patternFindsStats(entries, random) {
  const byGame = new Map();
  let found = 0;
  let lostGames = 0;
  const findTimes = [];
  for (const { endedAt, episode } of entries) {
    const g = byGame.get(endedAt) || { found: 0, decided: 0 };
    g.decided++;
    if (episode.result === PATTERN_FINDS_FOUND) {
      g.found++;
      found++;
      if (episode.timeMs !== null) findTimes.push(episode.timeMs);
    }
    if (episode.lost) lostGames++;
    byGame.set(endedAt, g);
  }
  const decided = entries.length;
  if (decided === 0) return { decided: 0, games: 0, found: 0, foundRate: null, foundRate95: null, findTimeMs: null, lostGames: 0, draws: null };
  const draws = patternFindsRateDraws([...byGame.values()], random);
  const sorted = Float64Array.from(draws).sort();
  return {
    decided,
    games: byGame.size,
    found,
    foundRate: found / decided,
    foundRate95: [patternFindsQuantile(sorted, 0.025), patternFindsQuantile(sorted, 0.975)],
    findTimeMs: findTimes.length === 0 ? null : { n: findTimes.length, median: patternFindsMedian(findTimes) },
    lostGames,
    draws,
  };
}

// games: every traced game read, oldest first: { endedAt, episodes }.
// Each row is one pattern alone (or any stuck position): its find rate over
// all games, over the latest PATTERN_FINDS_LATEST_GAMES games, and the change
// from the earlier games (patterns.py learning, with these windows).
function patternFindsSummary(games) {
  for (let i = 1; i < games.length; i++) {
    if (games[i].endedAt <= games[i - 1].endedAt) throw new Error('pattern-finds games must be sorted oldest first');
  }
  const random = GameRandom.fromSeed(PATTERN_FINDS_SEED);
  const latestStart = Math.max(0, games.length - PATTERN_FINDS_LATEST_GAMES);
  const decided = [];
  games.forEach((game, i) => {
    for (const episode of game.episodes) {
      if (episode.result !== PATTERN_FINDS_LEFT) decided.push({ endedAt: game.endedAt, latest: i >= latestStart, episode });
    }
  });
  const strip = ({ draws, ...stats }) => stats;
  const selections = [{ id: 'all', label: 'Any pattern', diagram: null, pick: () => true },
    ...PATTERN_FINDS_FAMILIES.map((f) => ({ id: f.id, label: f.label, diagram: MIND_MAP_TECH_BY_ID.get(f.diagramTech).diagram,
      pick: (e) => e.families.length === 1 && e.families[0] === f.id }))];
  const rows = selections.map(({ id, label, diagram, pick }) => {
    const chosen = decided.filter((d) => pick(d.episode));
    const all = patternFindsStats(chosen, random);
    const latest = patternFindsStats(chosen.filter((d) => d.latest), random);
    const earlier = patternFindsStats(chosen.filter((d) => !d.latest), random);
    let change = null;
    if (latest.decided >= PATTERN_FINDS_MIN_COMPARE && earlier.decided >= PATTERN_FINDS_MIN_COMPARE) {
      const diffs = latest.draws.map((v, i) => v - earlier.draws[i]).sort();
      change = { points: latest.foundRate - earlier.foundRate,
        points95: [patternFindsQuantile(diffs, 0.025), patternFindsQuantile(diffs, 0.975)] };
    }
    return { id, label, diagram, all: strip(all), latest: strip(latest), earlier: strip(earlier), change };
  });
  return {
    games: games.length,
    latestGames: games.length - latestStart,
    latestFrom: games.length === 0 ? null : games[latestStart].endedAt,
    minCompare: PATTERN_FINDS_MIN_COMPARE,
    rows,
  };
}

const PatternFinds = {
  KEYS: PATTERN_FINDS_KEYS,
  FAMILY_OF: PATTERN_FINDS_FAMILY_OF,
  FAMILIES: PATTERN_FINDS_FAMILIES,
  LATEST_GAMES: PATTERN_FINDS_LATEST_GAMES,
  DRILL_FAMILIES: PATTERN_FINDS_DRILL_FAMILIES,
  MIN_COMPARE: PATTERN_FINDS_MIN_COMPARE,
  pressTimes: patternFindsPressTimes,
  firstRevealInput: patternFindsFirstRevealInput,
  rows: patternFindsRows,
  decision: patternFindsDecision,
  episodes: patternFindsEpisodes,
  gameEpisodes: patternFindsGameEpisodes,
  missedPositions: patternFindsMissedPositions,
  median: patternFindsMedian,
  quantile: patternFindsQuantile,
  stats: patternFindsStats,
  summary: patternFindsSummary,
};

if (typeof module !== 'undefined' && module.exports) module.exports = PatternFinds;
