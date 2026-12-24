'use strict';

// Known answers for next-move.js: the features of hand-built positions (every
// nonzero feature of every candidate), the conditional-logit gradient, the
// optimizer, the outside model, the recent-game window, the readiness rule,
// the readout's probabilities and ranks, and candidate rows matching
// build-steps.js on its hand-built game. The match with evaluate.py on real
// games is analysis/mentation_eval/next-move-check.js + next_move_check.py.

const assert = require('assert');
const path = require('path');
const NextMove = require(path.join(__dirname, '..', 'next-move.js'));
const Steps = require(path.join(__dirname, '..', 'analysis', 'mentation_eval', 'build-steps.js'));

const W = 9;
const board = { width: 9, height: 9, mines: 10 };
const at = (x, y) => y * W + x;
const f = Math.fround;
const dwell = (ms) => f(Math.log1p(f(f(ms) / 1000)));
const { names, groups } = NextMove.featureNames();
assert.strictEqual(names.length, 103, 'evaluate.py logit_features has 103 columns');
assert.strictEqual(new Set(names).size, names.length);
assert.deepStrictEqual([...new Set(groups)], ['distance from previous move', 'deducible-since age', 'action transition',
  'return to recent work', 'proof level and payoff', 'direction and edge', 'distance relative to nearest option',
  'direction of travel', 'recent cursor dwell', 'work density']);

// Candidates: [index, kind, age, level, extra, dwell ms in -1..0 s, -4..-1 s, -15..-4 s].
const R = NextMove.KIND.reveal;
const F = NextMove.KIND.flag;
const C = NextMove.KIND.chord;
const game1 = [
  { k: 1, input: 100, remSafe: 60, prevIndex: at(4, 4), prevKind: R, noopsBefore: 0, target: 0, cands: [
    [at(5, 4), R, 0, 0, 1, 0, 0, 0],
    [at(0, 0), F, 2, 1, 2, 500, 0, 0],
    [at(4, 5), C, 12, 0, 3, 0, 2000, 0],
  ] },
  { k: 2, input: 200, remSafe: 59, prevIndex: at(5, 4), prevKind: R, noopsBefore: 1, target: -1, cands: [
    [at(6, 4), R, 0, 0, 0, 0, 0, 0],
    [at(8, 8), F, 4, 2, 0, 0, 0, 0],
  ] },
  { k: 3, input: 300, remSafe: 59, prevIndex: at(7, 4), prevKind: NextMove.KIND.unflag, noopsBefore: 0, target: 0, cands: [
    [at(6, 4), R, 1, 0, 0, 0, 0, 0],
  ] },
];
const game2 = [
  { k: 1, input: 50, remSafe: 70, prevIndex: at(0, 0), prevKind: R, noopsBefore: 0, target: 0, cands: [
    [at(8, 8), R, 0, 0, 0, 0, 0, 0],
  ] },
  { k: 2, input: 90, remSafe: 69, prevIndex: at(8, 8), prevKind: R, noopsBefore: 0, target: -1, cands: [] },
];
const pos = NextMove.positions([game1, game2], board);
assert.strictEqual(pos.positionCount, 5);
assert.strictEqual(pos.candidateCount, 7);
assert.deepStrictEqual(Array.from(pos.posOffsets), [0, 3, 5, 6, 7, 7]);
assert.deepStrictEqual(Array.from(pos.gameOf), [0, 0, 0, 1, 1]);
const featuresOf = (c) => {
  const out = {};
  for (let j = pos.indptr[c]; j < pos.indptr[c + 1]; j++) out[names[pos.col[j]]] = pos.val[j];
  return out;
};
const expected = [
  { // (6,5) reveal, one square right of the first reveal, next to the chord
    'reveal at distance 1': 1, 'reveal deducible for 0 moves': 1, 'reveal -> reveal': 1,
    'reveal at distance 5+ from move k-2': 1, 'reveal at distance 5+ from moves k-3..k-9': 1,
    'reveal also reachable by a ready chord': 1, 'right of previous': 1,
    'log(1+euclidean distance)': f(Math.log1p(1)), 'log(1+other options touching it)': f(Math.log1p(1)),
  },
  { // (1,1) flag, four squares up-left: far, so 3 farther than the nearest option
    'flag at distance 3-4': 1, 'flag deducible for 2-3 moves': 1, 'reveal -> flag': 1,
    'flag at distance 5+ from move k-2': 1, 'flag at distance 5+ from moves k-3..k-9': 1,
    'proof level overlap': 1, 'flag completes a number': 1, 'left of previous': 1, 'above previous': 1,
    'on board edge': 1, 'log(1+euclidean distance)': f(Math.log1p(Math.hypot(4, 4))),
    '3-4 farther than the nearest option': 1, 'log(1+cursor seconds around it in the last 1 s)': dwell(500),
  },
  { // (5,6) chord opening three squares, ready for 12 moves
    'chord at distance 1': 1, 'chord deducible for 10+ moves': 1, 'reveal -> chord': 1,
    'chord at distance 5+ from move k-2': 1, 'chord at distance 5+ from moves k-3..k-9': 1,
    'chord opens log(1+cells)': f(Math.log1p(3)), 'below previous': 1, 'log(1+euclidean distance)': f(Math.log1p(1)),
    'log(1+cursor seconds around it 1-4 s before)': dwell(2000), 'log(1+other options touching it)': f(Math.log1p(1)),
  },
  { // (7,5) continues the hop (5,5) -> (6,5); two squares from move k-2 at (5,5)
    'reveal at distance 1': 1, 'reveal deducible for 0 moves': 1, 'reveal -> reveal': 1,
    'reveal at distance 2 from move k-2': 1, 'reveal at distance 5+ from moves k-3..k-9': 1,
    'right of previous': 1, 'log(1+euclidean distance)': f(Math.log1p(1)), 'continues the last hop': 1,
  },
  { // (9,9) flag: (3,4) from (6,5), cosine 0.6 with the hop, far
    'flag at distance 3-4': 1, 'flag deducible for 4-9 moves': 1, 'reveal -> flag': 1,
    'flag at distance 3-4 from move k-2': 1, 'flag at distance 5+ from moves k-3..k-9': 1,
    'proof level allNumbers': 1, 'right of previous': 1, 'below previous': 1, 'on board edge': 1,
    'log(1+euclidean distance)': f(Math.log1p(5)), '3-4 farther than the nearest option': 1,
    'continues the last hop, 3+ cells away': 1,
  },
  { // (7,5) after an unflag at (8,5): reverses the hop (6,5) -> (8,5)
    'reveal at distance 1': 1, 'reveal deducible for 1 moves': 1, 'unflag -> reveal': 1,
    'reveal at distance 1 from move k-2': 1, 'reveal at distance 2 from moves k-3..k-9': 1,
    'left of previous': 1, 'log(1+euclidean distance)': f(Math.log1p(1)), 'reverses the last hop': 1,
  },
  { // second game: no trail from the first; the only option is eight squares away
    'reveal at distance 8+': 1, 'reveal deducible for 0 moves': 1, 'reveal -> reveal': 1,
    'reveal at distance 5+ from move k-2': 1, 'reveal at distance 5+ from moves k-3..k-9': 1,
    'right of previous': 1, 'below previous': 1, 'on board edge': 1,
    'log(1+euclidean distance)': f(Math.log1p(Math.hypot(8, 8))), 'nearest option when nothing is within 2': 1,
  },
];
expected.forEach((want, c) => assert.deepStrictEqual(featuresOf(c), want, `candidate ${c} features`));

// Loss gradient against central finite differences.
const all = [0, 1, 2, 3, 4];
const w0 = Float64Array.from(names, (_, j) => Math.sin(j + 1) / 3);
const { grad } = NextMove.logitLoss(pos, all.filter((p) => pos.target[p] >= 0), w0);
for (let j = 0; j < names.length; j++) {
  const h = 1e-6;
  const up = Float64Array.from(w0);
  const down = Float64Array.from(w0);
  up[j] += h;
  down[j] -= h;
  const keep = all.filter((p) => pos.target[p] >= 0);
  const numeric = (NextMove.logitLoss(pos, keep, up).loss - NextMove.logitLoss(pos, keep, down).loss) / (2 * h);
  assert(Math.abs(numeric - grad[j]) < 1e-7, `gradient of ${names[j]}: ${grad[j]} vs ${numeric}`);
}

// The optimizer on a separable quadratic with a known minimum.
const quad = NextMove.lbfgs((w) => {
  let loss = 0;
  const g = new Float64Array(w.length);
  for (let j = 0; j < w.length; j++) {
    loss += (j + 1) * (w[j] - j) ** 2;
    g[j] = 2 * (j + 1) * (w[j] - j);
  }
  return { loss, grad: g };
}, new Float64Array(6));
assert(quad.converged);
quad.w.forEach((v, j) => assert(Math.abs(v - j) < 1e-5, `quadratic minimum ${j}: ${v}`));

// The fitted logit has a zero gradient.
const fitted = NextMove.fitLogit(pos, all);
const atFit = NextMove.logitLoss(pos, all.filter((p) => pos.target[p] >= 0), fitted);
assert(Math.max(...atFit.grad.map(Math.abs)) < 1e-4, 'fitted logit gradient');

// The outside model: zero penalized gradient (slopes only) on standardized features.
const xs = [[1, 0.2, 0.1, 0, 0, 0, 0], [2, 0.5, 0.4, 1, 1, 0, 0], [1.5, 0.9, 0.6, 0, 0, 1, 0], [0.5, 0.3, 0.9, 1, 0, 0, 1],
  [2.5, 0.7, 0.2, 0, 1, 0, 0], [1.2, 0.4, 0.5, 1, 0, 1, 0]];
const ys = [0, 1, 0, 1, 0, 1];
const outside = NextMove.fitOutside(xs, ys);
assert.deepStrictEqual(outside.features, [...NextMove.OUTSIDE_FEATURES]);
const outsideGrad = new Array(8).fill(0);
xs.forEach((row, i) => {
  const p = NextMove.outsideShare(outside, row);
  const z = [1, ...row.map((v, j) => (v - outside.mean[j]) / outside.std[j])];
  z.forEach((v, j) => { outsideGrad[j] += (p - ys[i]) * v / xs.length; });
});
outside.coef.forEach((c, j) => { outsideGrad[j + 1] += 2e-3 * c; });
assert(Math.max(...outsideGrad.map(Math.abs)) < 1e-9, `outside model gradient ${outsideGrad}`);
assert.throws(() => NextMove.outsideShare({ ...outside, features: ['other'] }, xs[0]), /other features/);
// Every move inside (or every move outside) the candidates: no finite
// intercept, so the fit stops at the limiting share.
const allInside = NextMove.fitOutside(xs, ys.map(() => 0));
assert(xs.every((row) => NextMove.outsideShare(allInside, row) < 1e-8), 'all inside: share near 0');
const allOutside = NextMove.fitOutside(xs, ys.map(() => 1));
assert(xs.every((row) => NextMove.outsideShare(allOutside, row) > 1 - 1e-8), 'all outside: share near 1');
// Labels one feature separates, exactly or with a few exceptions: the
// penalty on the slopes keeps the optimum finite, and Newton reaches it.
let lcg = 7;
const uniform = () => (lcg = (lcg * 1103515245 + 12345) % 2147483648) / 2147483648;
const sepX = Array.from({ length: 2000 }, () => NextMove.OUTSIDE_FEATURES.map(() => uniform() * 4 - 2));
for (const exceptions of [0, 1, 10]) {
  const sepY = sepX.map((row, i) => ((row[0] > 0) !== (i % 37 === 0 && i / 37 < exceptions) ? 1 : 0));
  const sep = NextMove.fitOutside(sepX, sepY);
  assert([sep.intercept, ...sep.coef].every(Number.isFinite), `${exceptions} exceptions: finite fit`);
  assert(sep.coef[0] > 4, `${exceptions} exceptions: the separating feature dominates (${sep.coef[0]})`);
  assert(sepX.every((row) => Math.abs(row[0]) < 0.1 || (NextMove.outsideShare(sep, row) > 0.5) === (row[0] > 0)),
    `${exceptions} exceptions: every row off the boundary on its side`);
}

// Recent window: the latest whole games within the cap.
const sized = (n, endedAt) => ({ endedAt, rows: new Array(n).fill(null) });
const games = [sized(5, 1), sized(3, 2), sized(4, 3)];
assert.deepStrictEqual(NextMove.recentWindow(games, 7).map((g) => g.endedAt), [2, 3]);
assert.deepStrictEqual(NextMove.recentWindow(games, 11).map((g) => g.endedAt), [2, 3]);
assert.deepStrictEqual(NextMove.recentWindow(games, 12).map((g) => g.endedAt), [1, 2, 3]);
assert.deepStrictEqual(NextMove.recentWindow(games, 2), []);
assert.deepStrictEqual(NextMove.fit([{ endedAt: 1, startedAt: 0, rows: game1 }, { endedAt: 2, startedAt: 1, rows: game2 }], board),
  { ready: false, games: 2, positions: 5 }, 'below the minimum the fit reports how many positions it has');

// Split: ten games 10 s apart, each 5 s long; the logit takes the first
// eight, the outside model the rest that started once game 8 had ended.
const timed = (n, overlap = -1) => Array.from({ length: 10 }, (_, i) => ({
  endedAt: (i + 1) * 10000, startedAt: i === overlap ? 8 * 10000 - 1 : (i + 1) * 10000 - 5000, rows: new Array(n).fill(null) }));
const ends = (gs) => gs.map((g) => g.endedAt / 10000);
const clean = NextMove.fitSplit(timed(1));
assert.deepStrictEqual([ends(clean.logit), ends(clean.outside)], [[1, 2, 3, 4, 5, 6, 7, 8], [9, 10]]);
const overlapped = NextMove.fitSplit(timed(1, 8));
assert.deepStrictEqual([ends(overlapped.logit), ends(overlapped.outside)], [[1, 2, 3, 4, 5, 6, 7, 8], [10]],
  'game 9 started 1 ms before game 8 ended: in neither part');
const touching = timed(1);
touching[8].startedAt = 80000;
assert.deepStrictEqual(ends(NextMove.fitSplit(touching).outside), [9, 10], 'starting as game 8 ends is not an overlap');
const allOpen = timed(1, 8);
allOpen[9].startedAt = 79999;
assert.throws(() => NextMove.fitSplit(allOpen), /all 2 outside-model games started before the last logit game ended/);
assert.throws(() => NextMove.fitSplit(timed(1).map(({ startedAt, ...g }) => g)), /startedAt undefined is not a start/);
// 10 games of 105 positions pass the minimum; leaving out game 9 drops them
// to 945, below it, so the fit says so with the counts it would have used.
assert.deepStrictEqual(NextMove.fit(timed(105, 8), board), { ready: false, games: 9, positions: 945 });

// Readout: hand-set weights favour a reveal one square away; a constant
// outside model leaves the candidates a quarter of the time.
const model = {
  names, groups, weights: names.map((n) => (n === 'reveal at distance 1' ? 2 : 0)),
  outside: { features: [...NextMove.OUTSIDE_FEATURES], intercept: Math.log(0.25 / 0.75), coef: new Array(7).fill(0),
    mean: new Array(7).fill(0), std: new Array(7).fill(1) },
};
const readout = NextMove.readout(game1, board, model, 3, 2);
assert.deepStrictEqual(readout.map((r) => [r.k, r.input, r.rank, r.candidateCount]), [[1, 100, 1, 3], [2, 200, 0, 2], [3, 300, 1, 1]]);
const first = readout[0];
assert(Math.abs(first.outsideShare - 0.25) < 1e-12);
const e2 = Math.exp(2);
assert.deepStrictEqual(first.candidates.map((c) => [c.rank, c.index, c.kind, c.isActual]),
  [[1, at(5, 4), 'reveal', true], [2, at(0, 0), 'flag', false], [3, at(4, 5), 'chord', false]], 'ties keep candidate order');
[e2, 1, 1].forEach((v, i) => assert(Math.abs(first.candidates[i].probability - 0.75 * v / (e2 + 2)) < 1e-12));
assert.deepStrictEqual(first.candidates[0].reasons[0].group, 'distance from previous move');
assert(Math.abs(first.candidates[0].reasons[0].score - 4 / 3) < 1e-12, 'group score minus the position mean');
assert(Math.abs(first.candidates[1].reasons[0].score + 2 / 3) < 1e-12);
assert.strictEqual(first.candidates[0].reasons.length, 2);
const sum = (r) => r.candidates.reduce((s, c) => s + c.probability, 0) + r.outsideShare;
assert(Math.abs(sum(first) - 1) < 1e-12 && Math.abs(sum(readout[2]) - 1) < 1e-12, 'candidates plus leaving them sum to 1');
// The actual move ranked below the top shown still appears, with its rank.
const flagFirst = NextMove.readout(game1, board, { ...model, weights: names.map((n) => (n === 'on board edge' ? 3 : 0)) }, 1, 1);
assert.deepStrictEqual(flagFirst[0].candidates.map((c) => [c.rank, c.index, c.isActual]), [[1, at(0, 0), false], [2, at(5, 4), true]]);
assert.strictEqual(flagFirst[0].rank, 2);
assert.deepStrictEqual(NextMove.readout(game2, board, model)[1],
  { k: 2, input: 90, rank: 0, candidateCount: 0, candidates: [], outsideShare: null });
assert.throws(() => NextMove.readout(game1, board, { ...model, names: names.slice(1) }), /other features/);

// gameRows without hooks, against rows worked out by hand from the
// definitions (not from build-steps.js, which calls gameRows itself).
const { deps } = Steps.loadModules();
const mines = new Set([0, 1, 2, 3, 4, 5, 6, 7, 8].map((y) => at(4, y)).concat([at(8, 0)]));
const px = (c) => (c + 0.125) * 20;
const trace = {
  mode: '9x9/10@standard', outcome: 'loss', endedAt: 1,
  finalBoard: { cells: Array.from({ length: 81 }, (_, i) => ({ mine: mines.has(i) })), hitIndices: [at(8, 0)] },
  sampleT: [1000, 1250, 1290], sampleX: [px(0.5), px(2.5), px(4.5)], sampleY: [px(0.5), px(0.5), px(1.5)],
  events: [
    { t: 0, kind: 'layout', left: 0, top: 0, width: 185, height: 185, boardWidth: 9, boardHeight: 9 },
    { t: 1000, kind: 'ldown', index: at(0, 0), x: px(0.5), y: px(0.5) },
    { t: 1060, kind: 'lup', index: at(0, 0), x: px(0.5), y: px(0.5) },
    { t: 1400, kind: 'rdown', index: at(4, 0), x: px(4.5), y: px(0.5) },
    { t: 1700, kind: 'rdown', index: at(4, 1), x: px(4.5), y: px(1.5) },
    { t: 1990, kind: 'ldown', index: at(0, 0), x: px(0.5), y: px(0.5) },
    { t: 2000, kind: 'lup', index: at(0, 0), x: px(0.5), y: px(0.5) },
    { t: 2500, kind: 'ldown', index: at(8, 0), x: px(8.5), y: px(0.5) },
    { t: 2570, kind: 'lup', index: at(8, 0), x: px(8.5), y: px(0.5) },
  ],
};
const plain = NextMove.gameRows(trace, board, deps, NextMove.NO_HOOKS);
assert.strictEqual(plain.status, 'replayed');
// The first reveal at (0,0) opens columns 0-3 (36 squares; 71 safe, so 35
// remain), and the column-3 numbers prove every column-4 square a mine by
// counting, all proven at move 0. Each position offers the unflagged ones as
// flags: [index, flag, age (moves since proven), counting, numbers the flag
// makes chord-ready (none: a number left one short still has more than one
// covered square only where it needs more than one mine), then the cursor's
// dwell over the 3x3 block around the square in the 1 s, 1-4 s and 4-15 s
// before the previous move]. The cursor rests on (0,0) from 1000, (2,0) from
// 1250 and (4,1) from 1290 ms, so only blocks touching (4,1) see dwell: 110 ms
// before the 1400 ms flag's successor, 410 ms before the 1700 ms one's.
// The no-op click on the open (0,0) at 2000 ms is no move; the losing
// reveal of (8,0), which no clue proves, is no candidate (target -1) and
// opens its own square.
const column4 = (fromY, age, dwellAt) => Array.from({ length: 9 - fromY }, (_, i) => {
  const index = at(4, fromY + i);
  return [index, NextMove.KIND.flag, age, NextMove.LEVEL.counting, 0, dwellAt.get(index) || 0, 0, 0];
});
const sortedCands = (row) => row.cands.slice().sort((a, b) => a[0] - b[0]);
const handRows = [
  { k: 1, input: 3, remSafe: 35, prevIndex: at(0, 0), prevKind: NextMove.KIND.reveal, index: at(4, 0),
    kind: NextMove.KIND.flag, opened: 0, noopsBefore: 0, cands: column4(0, 0, new Map()) },
  { k: 2, input: 4, remSafe: 35, prevIndex: at(4, 0), prevKind: NextMove.KIND.flag, index: at(4, 1),
    kind: NextMove.KIND.flag, opened: 0, noopsBefore: 0, cands: column4(1, 1, new Map([[at(4, 1), 110], [at(4, 2), 110]])) },
  { k: 3, input: 8, remSafe: 35, prevIndex: at(4, 1), prevKind: NextMove.KIND.flag, index: at(8, 0),
    kind: NextMove.KIND.reveal, opened: 1, noopsBefore: 1, cands: column4(2, 2, new Map([[at(4, 2), 410]])) },
];
assert.deepStrictEqual(plain.rows.map((r) => ({ k: r.k, input: r.input, remSafe: r.remSafe, prevIndex: r.prevIndex,
  prevKind: r.prevKind, index: r.index, kind: r.kind, opened: r.opened, noopsBefore: r.noopsBefore, cands: sortedCands(r) })),
handRows, 'each position\'s candidates, worked out by hand');
assert.deepStrictEqual(plain.rows.map((r) => (r.target < 0 ? null : r.cands[r.target].slice(0, 2))),
  [[at(4, 0), NextMove.KIND.flag], [at(4, 1), NextMove.KIND.flag], null], 'each target is the move made, or none');

// Dwell when the board moves under a still cursor: the cursor holds over
// (4,0) from 1000 ms to 2000 ms, and at 1500 ms the board scrolls two squares
// right, so the same point is over (2,0) for the second half. Two layout
// changes at one instant (1700 ms, back then right again) leave no empty entry.
const scrolled = {
  sampleT: [1000, 2000, 2400], sampleX: [px(4.5), px(6.5), px(6.5)], sampleY: [px(0.5), px(0.5), px(0.5)],
  events: [
    { t: 0, kind: 'layout', left: 0, top: 0, width: 185, height: 185, boardWidth: 9, boardHeight: 9 },
    { t: 1500, kind: 'layout', left: 40, top: 0, width: 185, height: 185, boardWidth: 9, boardHeight: 9 },
    { t: 1700, kind: 'layout', left: 0, top: 0, width: 185, height: 185, boardWidth: 9, boardHeight: 9 },
    { t: 1700, kind: 'layout', left: 40, top: 0, width: 185, height: 185, boardWidth: 9, boardHeight: 9 },
  ],
};
const scrolledLayouts = mindMapLayoutsOf(scrolled, board); // eslint-disable-line no-undef
assert.strictEqual(scrolledLayouts.length, 4);
assert.deepStrictEqual([...NextMove.dwellByCell(scrolled, scrolledLayouts, 1000, 2000, board)].sort((a, b) => a[0] - b[0]),
  [[at(2, 0), 500], [at(4, 0), 500]], 'the second half of the span counts on the square now under the cursor');
// A span with no layout change inside it maps through the layout in effect,
// as mindMapLayoutAt gives it.
assert.deepStrictEqual([...NextMove.dwellByCell(scrolled, scrolledLayouts, 2000, 2400, board)],
  [[at(4, 0), 400]], 'after the scroll, (6,0) on screen is (4,0) on the board');
assert.deepStrictEqual([...NextMove.dwellByCell(scrolled, scrolledLayouts, 1000, 1400, board)], [[at(4, 0), 400]]);

console.log('next-move-test: ok');
