'use strict';

// Known answers for pattern-finds.js: the stuck-episode rules on hand-built
// rows (found, guessed, opened a mine, left, chords, timing, lost games, loud
// failures), two real 9x9 games through the replay, and the summary's rates,
// windows, and change rule. The match with patterns.py on the player's own
// games is analysis/mentation_eval/pattern-finds-check.js.

const assert = require('assert');
const path = require('path');
const Steps = require(path.join(__dirname, '..', 'analysis', 'mentation_eval', 'build-steps.js'));

const { deps } = Steps.loadModules();
globalThis.NextMove = require(path.join(__dirname, '..', 'next-move.js'));
globalThis.GameRandom = require(path.join(__dirname, '..', 'rng.js'));
const PatternFinds = require(path.join(__dirname, '..', 'pattern-finds.js'));

const W = 9;
const board = { width: 9, height: 9, mines: 10 };
const at = (x, y) => y * W + x;
const R = NextMove.KIND.reveal;
const F = NextMove.KIND.flag;
const C = NextMove.KIND.chord;
const U = NextMove.KIND.unflag;

// A row as patternFindsRows gives it: candidates [index, kind, age, level, extra].
function row(k, kind, index, cands, tech, gapMs = 300) {
  const target = cands.findIndex((c) => c[0] === index && c[1] === kind);
  const countingReveal = cands.some((c) => c[1] === R && c[3] === 0);
  return { k, kind, index, target, cands, gapMs, countingReveal,
    candTech: countingReveal ? null : cands.map((c, i) => (c[3] > 0 ? tech[i] : null)) };
}
const stuck = [[at(2, 2), R, 0, 1, 0], [at(5, 5), F, 0, 1, 0]];
const stuckTech = ['reveal-1-1-wall', 'flag-1-2-interior'];

// Found by flagging the 1-2's mine; both patterns were on offer.
let eps = PatternFinds.episodes([row(1, F, at(5, 5), stuck, stuckTech, 420)], board, 1, false);
assert.deepStrictEqual(eps, [{ startRow: 0, endRow: 0, families: ['1-1', '1-2'], result: 'found', family: '1-2', timeMs: 420, lost: false }]);

// A flag no clue proves opens nothing, so the episode goes on; the guess on
// the last move of a lost game lost it. Time adds both gaps.
eps = PatternFinds.episodes([
  row(1, F, at(0, 0), stuck, stuckTech, 500),
  row(2, R, at(8, 8), [[at(2, 2), R, 1, 1, 0]], ['reveal-1-1-interior'], 700),
], board, 2, true);
assert.deepStrictEqual(eps, [{ startRow: 0, endRow: 1, families: ['1-1', '1-2'], result: 'guessed', family: null, timeMs: 1200, lost: true }]);

// The same guess in a won game (not its last move) loses nothing; an unknown
// press time leaves the episode untimed.
eps = PatternFinds.episodes([
  row(1, R, at(8, 8), stuck, stuckTech, null),
  row(2, R, at(0, 0), [[at(0, 0), R, 0, 0, 0]], [null]),
], board, 3, true);
assert.deepStrictEqual(eps, [{ startRow: 0, endRow: 0, families: ['1-1', '1-2'], result: 'guessed', family: null, timeMs: null, lost: false }]);

// Opening a square the clues prove is a mine.
eps = PatternFinds.episodes([row(1, R, at(5, 5), stuck, stuckTech)], board, 4, true);
assert.strictEqual(eps[0].result, 'openedMine');
assert.strictEqual(eps[0].lost, true);

// Left: a flag no clue proves, after which a number can be counted out.
eps = PatternFinds.episodes([
  row(1, F, at(0, 0), stuck, stuckTech),
  row(2, R, at(3, 3), [[at(3, 3), R, 0, 0, 0], ...stuck], [null, ...stuckTech]),
], board, 5, false);
assert.deepStrictEqual(eps.map((e) => e.result), ['left']);

// A ready chord means the position is not stuck; a counting reveal neither.
assert.deepStrictEqual(PatternFinds.episodes([row(1, R, at(2, 2), [[at(4, 4), C, 0, 0, 1], ...stuck],
  ['chord-single-other', ...stuckTech])], board, 6, false), []);
assert.deepStrictEqual(PatternFinds.episodes([row(1, R, at(2, 2), [[at(7, 7), R, 0, 0, 0], ...stuck],
  [null, ...stuckTech])], board, 7, false), []);

// A chord that became ready during the episode: found when every square it
// opens is proven safe (class of the hardest), else a guess resting on an
// unproven flag.
const chordNumber = at(3, 3);
const twoSafe = [[at(2, 2), R, 0, 1, 0], [at(4, 4), R, 0, 2, 0]];
const twoTech = ['reveal-1-1-wall', 'all-numbers'];
eps = PatternFinds.episodes([
  row(1, F, at(0, 0), twoSafe, twoTech),
  row(2, C, chordNumber, [[chordNumber, C, 0, 0, 2], ...twoSafe], ['chord-multi', ...twoTech]),
], board, 8, false);
assert.deepStrictEqual([eps[0].result, eps[0].family, eps[0].families], ['found', 'multi-clue', ['1-1', 'multi-clue']]);
eps = PatternFinds.episodes([
  row(1, F, at(0, 0), twoSafe, twoTech),
  row(2, C, chordNumber, [[chordNumber, C, 0, 0, 3], ...twoSafe], ['chord-multi', ...twoTech]),
], board, 9, true);
assert.deepStrictEqual([eps[0].result, eps[0].lost], ['guessed', true]);

// Removing a flag opens nothing either.
eps = PatternFinds.episodes([
  row(1, U, at(0, 0), stuck, stuckTech),
  row(2, R, at(2, 2), stuck, stuckTech),
], board, 10, false);
assert.deepStrictEqual([eps.length, eps[0].result, eps[0].family], [1, 'found', '1-1']);

// Loud failures: a pattern-level class outside the families, a chord that is
// no candidate.
assert.throws(() => PatternFinds.episodes([row(1, R, at(2, 2), stuck, ['reveal-counting-noflag', 'flag-1-2-interior'])],
  board, 11, false), /classed reveal-counting-noflag/);
assert.throws(() => PatternFinds.episodes([row(1, F, at(0, 0), twoSafe, twoTech), row(2, C, chordNumber, twoSafe, twoTech)],
  board, 12, false), /a chord that is no candidate/);

// Real games through the replay (tests/pattern-finds-fixture.js).
const { foundGame, missedGame } = require(path.join(__dirname, 'pattern-finds-fixture.js'));
const found = PatternFinds.gameEpisodes(foundGame(1), board, deps, true);
assert.strictEqual(found.status, 'replayed');
assert.deepStrictEqual(found.episodes, [
  { startRow: 0, endRow: 0, families: ['1-1'], result: 'found', family: '1-1', timeMs: 450, lost: false },
  { startRow: 1, endRow: 1, families: ['1-1'], result: 'guessed', family: null, timeMs: 950, lost: true },
], 'the 1-1 found 450 ms after the first press; the mine guessed 950 ms after the find lost the game');
assert.deepStrictEqual(PatternFinds.gameEpisodes(missedGame(2), board, deps, true).episodes,
  [{ startRow: 0, endRow: 0, families: ['1-1'], result: 'guessed', family: null, timeMs: 800, lost: true }]);

// Drill positions: the missed 1-1 becomes one, with the board as it stood
// after the first click; the found game's later guess is a 1-1 miss too.
const { MINES, FIRST } = require(path.join(__dirname, 'pattern-finds-fixture.js'));
const mineLayout = Array.from({ length: 81 }, (_, i) => MINES.has(i));
const missedRows = PatternFinds.rows(missedGame(2), board, deps);
const missedEpisodes = PatternFinds.episodes(missedRows.rows, board, 2, true);
const [position] = PatternFinds.missedPositions(missedRows.rows, missedEpisodes, mineLayout, board, 2);
assert.deepStrictEqual({ ...position, opened: position.opened.length }, {
  id: '2-1', endedAt: 2, k: 1, family: '1-1', width: 9, height: 9,
  mines: [...MINES].sort((a, b) => a - b), opened: missedRows.rows[0].view.revealed.reduce((n, v) => n + v, 0),
  flags: [], safe: [38, 57], patternMines: [], start: FIRST,
  missed: { square: 66, kind: 'reveal', result: 'guessed', timeMs: 800, lost: true },
});
assert(position.opened.includes(FIRST) && !position.opened.includes(57));
const foundRows = PatternFinds.rows(foundGame(1), board, deps);
const foundPositions = PatternFinds.missedPositions(foundRows.rows, PatternFinds.episodes(foundRows.rows, board, 1, true), mineLayout, board, 1);
assert.deepStrictEqual(foundPositions.map((x) => [x.id, x.start, x.safe, x.missed.square]), [['1-2', 57, [38, 49, 58, 67], 66]],
  'only the miss after the find: with 57 open, its number lets the 1-1 prove four squares');
// A wrong flag on a square the 1-1 proves safe makes the 1 beside it look
// satisfied: a chord is on offer, so no stuck position and no drill position.
const { wrongFlagGame } = require(path.join(__dirname, 'pattern-finds-fixture.js'));
const flaggedRows = PatternFinds.rows(wrongFlagGame(3), board, deps);
assert.strictEqual(flaggedRows.status, 'replayed');
assert(flaggedRows.rows[0].cands.some((c) => c[1] === NextMove.KIND.chord));
assert.deepStrictEqual(PatternFinds.episodes(flaggedRows.rows, board, 3, true), []);
// Where a wrong flag covers a proven-safe square and the position still
// counts (a higher number beside it), the square stays in the answer key:
// removing the flag and opening it is a find. The missed game's start row,
// with a flag on 57 and 57 left out of the candidates as the replay does.
const flaggedRow = { ...missedRows.rows[0], cands: missedRows.rows[0].cands.filter((c) => c[0] !== 57),
  view: { ...missedRows.rows[0].view, flagged: missedRows.rows[0].view.flagged.map((f, i) => (i === 57 ? 1 : f)) } };
const [flaggedPosition] = PatternFinds.missedPositions([flaggedRow], missedEpisodes, mineLayout, board, 2);
assert.deepStrictEqual([flaggedPosition.flags, flaggedPosition.safe], [[57], [38, 57]]);
// Only a 1-1 or a 1-2 alone, and only misses.
const twoFamilies = [{ startRow: 0, endRow: 0, families: ['1-1', '1-2'], result: 'guessed', family: null, timeMs: 1, lost: false }];
assert.deepStrictEqual(PatternFinds.missedPositions(missedRows.rows, twoFamilies, mineLayout, board, 2), []);
assert.deepStrictEqual(PatternFinds.missedPositions(missedRows.rows, [{ ...twoFamilies[0], families: ['1-1'], result: 'left' }],
  mineLayout, board, 2), []);

// Summary: rates and lost games over decided episodes; the latest window and
// its change appear only with enough episodes on both sides.
const ep = (result, families, timeMs = 300, lost = false) => ({ families, result,
  family: result === 'found' ? families[0] : null, timeMs, lost });
const games = [];
for (let i = 0; i < 1030; i++) {
  const early = i < 30;
  games.push({ endedAt: 1000 + i, episodes: i % 2 === 0 ? [] : [
    ep(early ? 'guessed' : 'found', ['1-1'], 200 + (i % 7), early && i % 3 === 0),
    ep('left', ['1-2']),
  ] });
}
const summary = PatternFinds.summary(games);
assert.strictEqual(summary.games, 1030);
assert.strictEqual(summary.latestGames, PatternFinds.LATEST_GAMES);
assert.strictEqual(summary.latestFrom, 1030);
const [any, oneOne, oneTwo] = summary.rows;
assert.deepStrictEqual([any.id, oneOne.id, oneTwo.id], ['all', '1-1', '1-2']);
assert.strictEqual(oneOne.all.decided, 515);
assert.strictEqual(oneOne.all.found, 500);
assert.strictEqual(oneOne.all.lostGames, 5, 'odd early games 3, 9, 15, 21, 27 lost on their guess');
assert.strictEqual(oneOne.earlier.decided, 15);
assert.strictEqual(oneOne.change, null, 'fewer than 20 earlier episodes');
assert.strictEqual(oneTwo.all.decided, 0, 'left episodes are not decided');
assert(oneOne.all.foundRate95[0] <= oneOne.all.foundRate && oneOne.all.foundRate <= oneOne.all.foundRate95[1]);
assert.deepStrictEqual(PatternFinds.summary(games), summary, 'seeded resampling repeats exactly');
assert(!Object.hasOwn(oneOne.all, 'draws'));
const moreEarly = [...Array.from({ length: 40 }, (_, i) => ({ endedAt: i, episodes: [ep(i % 4 === 0 ? 'guessed' : 'found', ['1-1'])] })),
  ...games.map((g) => ({ ...g, endedAt: g.endedAt + 100 }))];
const compared = PatternFinds.summary(moreEarly).rows[1];
assert.strictEqual(compared.earlier.decided, 55);
assert(compared.change !== null);
assert.strictEqual(compared.change.points, compared.latest.foundRate - compared.earlier.foundRate);
assert(compared.change.points95[0] <= compared.change.points95[1]);
// The change's interval comes from independent draws of the two windows: with
// 1,000 single-episode games on each side, its width is about sqrt(2) times
// either side's (subtracting rank-sorted draws would give nearly zero).
const twoWindows = Array.from({ length: 2000 }, (_, i) => ({ endedAt: i,
  episodes: [ep((i < 1000 ? i % 10 < 7 : i % 10 < 8) ? 'found' : 'guessed', ['1-1'])] }));
const balanced = PatternFinds.summary(twoWindows).rows[1];
const width = (interval) => interval[1] - interval[0];
assert.strictEqual(balanced.earlier.decided, 1000);
assert.strictEqual(balanced.latest.decided, 1000);
assert(width(balanced.change.points95) > 1.2 * Math.max(width(balanced.latest.foundRate95), width(balanced.earlier.foundRate95)),
  `change interval ${balanced.change.points95} narrower than independent draws allow`);
assert(balanced.change.points95[0] < 0.1 && 0.1 < balanced.change.points95[1]);
assert.throws(() => PatternFinds.summary([games[1], games[0]]), /sorted oldest first/);
assert.deepStrictEqual(PatternFinds.summary([]).rows.map((r) => r.all.decided), Array(9).fill(0));

// numpy's linear quantile and median.
assert.strictEqual(PatternFinds.quantile([1, 2, 3, 4], 0.5), 2.5);
assert.strictEqual(PatternFinds.quantile([0, 10], 0.025), 0.25);
assert.strictEqual(PatternFinds.median([5, 1, 3, 2]), 2.5);

// A move's press is its latest left press, unless a release marker ended
// that press before the move: then the move has none. Each move is read at
// its own input: a release, the next press and its marker can share a
// millisecond. Positions: 1, 4, 8, 10 and 13 are the left releases.
for (const marker of ['left-release-unseen', 'left-release-refused']) {
  const pressOf = PatternFinds.pressTimes({ events: [
    { t: 100, kind: 'ldown', index: 1 }, { t: 150, kind: 'lup', index: 1 },
    { t: 300, kind: 'ldown', index: 2 }, { t: 350, kind: marker, index: 2 }, { t: 400, kind: 'lup', index: 2 },
    { t: 600, kind: 'ldown', index: 3 }, { t: 650, kind: marker, index: 3 },
    { t: 680, kind: 'ldown', index: 4 }, { t: 720, kind: 'lup', index: 4 },
    { t: 800, kind: 'ldown', index: 5 }, { t: 850, kind: 'lup', index: 5 },
    { t: 850, kind: 'ldown', index: 6 }, { t: 850, kind: marker, index: 6 },
    { t: 900, kind: 'lup', index: 7 },
  ] });
  assert.strictEqual(pressOf({ kind: 'open', t: 150, index: 1 }, 1), 100);
  assert.strictEqual(pressOf({ kind: 'open', t: 400, index: 2 }, 4), null, `${marker}: the release after it has no press`);
  assert.strictEqual(pressOf({ kind: 'flag', t: 500, index: 9 }, 14), 500);
  assert.strictEqual(pressOf({ kind: 'open', t: 720, index: 4 }, 8), 680, `${marker}: a new press is the move's own`);
  assert.strictEqual(pressOf({ kind: 'open', t: 850, index: 5 }, 10), 800,
    `${marker}: a later press and its marker in the release's millisecond leave the move its own press`);
  assert.strictEqual(pressOf({ kind: 'open', t: 900, index: 7 }, 13), null, `${marker}: nor the release after its marker`);
  assert.throws(() => pressOf({ kind: 'open', t: 950, index: 8 }, 13), /event 13 is not its left release/);
  assert.throws(() => pressOf({ kind: 'open', t: 400, index: 2 }, 3), /event 3 is not its left release/);
}
// A no-op release (a two-button chord on a covered square) and the reveal
// after it can share a millisecond and a square: the reveal keeps its own
// press, not the no-op's.
{
  const pressOf = PatternFinds.pressTimes({ events: [
    { t: 100, kind: 'ldown', index: 3 }, { t: 150, kind: 'lup', index: 3, chordGesture: true },
    { t: 150, kind: 'ldown', index: 3 }, { t: 150, kind: 'lup', index: 3 },
  ] });
  assert.strictEqual(pressOf({ kind: 'reveal', t: 150, index: 3 }, 3), 150);
}
// The first reveal's input: not a chord half, not a square flagged before the
// game (a flag removed again no longer covers it).
assert.strictEqual(PatternFinds.firstRevealInput({ events: [
  { t: 10, kind: 'rdown', index: 5 }, { t: 20, kind: 'ldown', index: 5 }, { t: 30, kind: 'lup', index: 5 },
  { t: 40, kind: 'ldown', index: 2 }, { t: 50, kind: 'lup', index: 2, chordGesture: true },
  { t: 60, kind: 'rdown', index: 5 }, { t: 70, kind: 'ldown', index: 5 }, { t: 80, kind: 'lup', index: 5 },
] }), 7);
assert.throws(() => PatternFinds.firstRevealInput({ events: [{ t: 10, kind: 'rdown', index: 1 }] }), /no first reveal/);

console.log('pattern-finds-test: ok');
