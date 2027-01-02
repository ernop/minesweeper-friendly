'use strict';
const assert = require('node:assert/strict');
const vm = require('node:vm');
const source = require('./game-source.js').source;
const start = source.indexOf('//-------WIN-RATE RANKINGS: COMPUTATION-------');
const end = source.indexOf('//-------WIN-RATE RANKINGS: COMPUTATION END-------');
if (start === -1 || end === -1) throw new Error('win-rate rankings section markers not found');
const { WIN_RATE_TABLES, rankedWinRateWindows, formatWinRate, winRateTableHelp,
  compressWinRateSeries, winRateStretchOverview } = vm.runInThisContext('(() => {'
  + source.slice(start, end)
  + '; return { WIN_RATE_TABLES, rankedWinRateWindows, formatWinRate, winRateTableHelp, compressWinRateSeries, winRateStretchOverview }; })()');

// Independent O(N^2) brute-force reference: generate every contiguous L-game
// window, sort by wins descending then earlier finish first, and greedily keep
// windows that share no game index with any earlier picked window.
function bruteForce(records, length) {
  const ordered = records.slice().sort((a, b) => a.endedAt - b.endedAt);
  const n = ordered.length;
  if (length <= 0 || n < length) return [];
  const all = [];
  for (let i = 0; i + length <= n; i++) {
    let wins = 0;
    for (let j = i; j < i + length; j++) if (ordered[j].outcome === 'win') wins++;
    all.push({ i, endIndex: i + length - 1, wins });
  }
  all.sort((a, b) => b.wins - a.wins || a.i - b.i);
  const used = new Uint8Array(n);
  const kept = [];
  for (const cand of all) {
    let conflict = false;
    for (let j = cand.i; j <= cand.endIndex; j++) {
      if (used[j]) { conflict = true; break; }
    }
    if (conflict) continue;
    for (let j = cand.i; j <= cand.endIndex; j++) used[j] = 1;
    kept.push({
      wins: cand.wins,
      length,
      start: ordered[cand.i].endedAt,
      end: ordered[cand.endIndex].endedAt,
      current: cand.endIndex === n - 1,
    });
  }
  return kept;
}

const fromBits = (str) => [...str].map((ch, i) => ({
  endedAt: (i + 1) * 1000,
  outcome: ch === 'W' ? 'win' : 'loss',
}));

// Configured lengths match the spec exactly.
assert.deepEqual(WIN_RATE_TABLES.map((t) => t.length), [10, 20, 50, 100, 250, 500]);

// Fewer than L games yields no entries.
assert.deepEqual(rankedWinRateWindows(fromBits('WWWWWWWWW'), 10), []);

// 101-game stretch where 2..101 beats 1..100: picks 2..101 (100%) and excludes 1..100 (99%).
{
  const recs = fromBits('L' + 'W'.repeat(100));
  const res100 = rankedWinRateWindows(recs, 100);
  assert.equal(res100.length, 1);
  assert.deepEqual(res100[0], { wins: 100, length: 100, start: 2000, end: 101000, current: true });
  // Independently, the same 101 games yield ten non-overlapping 10-game 100% entries.
  const res10 = rankedWinRateWindows(recs, 10);
  assert.equal(res10.length, 10);
  assert.equal(res10.every((r) => r.wins === 10), true);
  assert.equal(res10[0].start, 2000);
  assert.equal(res10[9].end, 101000);
  assert.equal(res10[9].current, true);
}

// 101-game tie (all wins): earliest finish 1..100 holds #1; 2..101 is excluded.
{
  const recs = fromBits('W'.repeat(101));
  const res100 = rankedWinRateWindows(recs, 100);
  assert.equal(res100.length, 1);
  assert.deepEqual(res100[0], { wins: 100, length: 100, start: 1000, end: 100000, current: false });
}

// 20 consecutive wins on L=10 yields both [1..10] and [11..20] (two 100% entries).
{
  const res = rankedWinRateWindows(fromBits('W'.repeat(20)), 10);
  assert.equal(res.length, 2);
  assert.deepEqual(res.map((r) => [r.wins, r.start, r.end, r.current]), [
    [10, 1000, 10000, false],
    [10, 11000, 20000, true],
  ]);
}

// Higher middle window beats two lower flanking windows (greedy best-first, not max-sum).
{
  // 0..4: WWWWL (4W), 5..9: WWWWL (4W), 10..14: WWWWW (5W), 15..19: LWWWL (3W)
  // [0..9]=8W, [5..14]=9W (unique peak), [10..19]=8W -> picks [5..14] (90%) alone.
  const recs = fromBits('WWWWLWWWWLWWWWWLWWWL');
  const res = rankedWinRateWindows(recs, 10);
  assert.equal(res.length, 1);
  assert.deepEqual(res[0], { wins: 9, length: 10, start: 6000, end: 15000, current: false });
}

// Zero-win stretch still qualifies as a 0% entry when N >= L.
{
  const res = rankedWinRateWindows(fromBits('L'.repeat(10)), 10);
  assert.deepEqual(res, [{ wins: 0, length: 10, start: 1000, end: 10000, current: true }]);
}

// Out-of-order input produces the exact same result as chronological input.
{
  const recs = fromBits('LWWWWWWWWWWLWWWWWWWWWW');
  const shuffled = recs.slice().reverse();
  assert.deepEqual(rankedWinRateWindows(shuffled, 10), rankedWinRateWindows(recs, 10));
}

// Exhaustive check against bruteForce across every bitstring of lengths 0..12
// and window sizes 1..7.
let cases = 0;
for (let len = 0; len <= 12; len++) {
  for (let bits = 0; bits < (1 << len); bits++) {
    const records = Array.from({ length: len }, (_, i) => ({
      endedAt: i + 1,
      outcome: bits & (1 << i) ? 'win' : 'loss',
    }));
    for (let w = 1; w <= Math.min(7, Math.max(1, len)); w++) {
      assert.deepEqual(rankedWinRateWindows(records, w), bruteForce(records, w));
      cases++;
    }
  }
}

// Exact formatting for every possible win count across all six lengths.
for (const { length } of WIN_RATE_TABLES) {
  for (let w = 0; w <= length; w++) {
    const text = formatWinRate(w, length);
    const exact = (100 * w) / length;
    if (length <= 100) {
      assert.equal(text, Math.round(exact) + '%');
      assert.equal(text.includes('.'), false);
    } else {
      assert.equal(text, exact.toFixed(1) + '%');
      assert.match(text, /^\d+\.\d%$/);
    }
  }
}

// Help text states finished-only and no-mark scope cleanly.
assert.match(winRateTableHelp(50, false).join(' '), /50 consecutive finished games.*abandoned boards do not count/);
assert.match(winRateTableHelp(50, true).join(' '), /no-mark games/);

// 100,000-game history completes quickly across all six lengths with zero overlaps.
{
  let state = 0x12345678;
  const big = Array.from({ length: 100000 }, (_, i) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return { endedAt: i + 1, outcome: (state >>> 24) < 128 ? 'win' : 'loss' };
  });
  for (const { length } of WIN_RATE_TABLES) {
    const list = rankedWinRateWindows(big, length);
    assert.ok(list.length >= Math.floor(big.length / (2 * length)));
    // Non-overlapping and sorted by wins descending, then earlier finish first.
    const byStart = list.slice().sort((a, b) => a.start - b.start);
    for (let i = 1; i < byStart.length; i++) {
      assert.ok(byStart[i].start > byStart[i - 1].end, `overlap at L=${length}`);
    }
    for (let i = 1; i < list.length; i++) {
      assert.ok(list[i - 1].wins > list[i].wins
        || (list[i - 1].wins === list[i].wins && list[i - 1].end < list[i].end),
      `sort order at L=${length}`);
    }
  }
}

// winRateStretchOverview: live trailing standing, overlap, below-all, and
// aligned session series across all lengths.
{
  // Fewer than 10 games returns null.
  assert.equal(winRateStretchOverview({
    records: fromBits('WWWWWWWWW'), referenceMs: 10000, sourceStartMs: 0, markCurrent: true,
  }), null);

  // 20 games: first 10 all wins (100% #1), next 9 wins + 1 loss (90% #2 locked on this loss),
  // 20-game is 19/20 (95% #1 locked on this loss).
  const recs20 = fromBits('W'.repeat(19) + 'L');
  const ov = winRateStretchOverview({
    records: recs20, referenceMs: 20000, sourceStartMs: 16000, markCurrent: true,
  });
  assert.equal(ov.sessionGames, 5);
  assert.equal(ov.totalSpan, 5); // entering-session anchor at index 14 through index 19
  assert.deepEqual(ov.rows.map((r) => r.length), [10, 20]);
  const r10 = ov.rows[0];
  assert.equal(r10.currentWins, 9);
  assert.equal(r10.total, 2);
  assert.equal(r10.picked, true);
  assert.equal(r10.isThis, true);
  assert.equal(r10.rank, 2);
  assert.equal(r10.bestWins, 10);
  assert.equal(r10.worstWins, 9);
  // Entering-session (idx 14..18) all had 10/10, then idx 19 drops to 9/10.
  assert.deepEqual(r10.points, [[0, 10], [4, 10], [5, 9]]);
  const r20 = ov.rows[1];
  assert.equal(r20.currentWins, 19);
  assert.equal(r20.picked, true);
  assert.equal(r20.isThis, true);
  assert.equal(r20.rank, 1);
  // 20-game window only exists at index 19 (xOffset = 5).
  assert.deepEqual(r20.points, [[5, 19]]);

  // High scores / Old game view (markCurrent: false) clears isThis.
  const ovHistory = winRateStretchOverview({
    records: recs20, referenceMs: 20000, sourceStartMs: 16000, markCurrent: false,
  });
  assert.equal(ovHistory.rows[0].picked, true);
  assert.equal(ovHistory.rows[0].isThis, false);

  // Overlapping non-picked trailing stretch: 10 wins then 4 losses -> #1 is [0..9] (10/10),
  // trailing [4..13] is 6/10, strictly below all ranked stretches (belowAll = true), 4 fresh games (0 won).
  const recsOverlap = fromBits('W'.repeat(10) + 'L'.repeat(4));
  const ovLow = winRateStretchOverview({
    records: recsOverlap, referenceMs: 14000, sourceStartMs: 11000, markCurrent: true,
  });
  assert.equal(ovLow.rows[0].picked, false);
  assert.equal(ovLow.rows[0].isThis, false);
  assert.equal(ovLow.rows[0].belowAll, true);
  assert.equal(ovLow.rows[0].rank, 2);
  assert.equal(ovLow.rows[0].overlapRank, 1);
  assert.equal(ovLow.rows[0].overlapWins, 10);
  assert.equal(ovLow.rows[0].freshGames, 4);
  assert.equal(ovLow.rows[0].freshWins, 0);

  // Tying an earlier locked stretch while overlapping: 11 consecutive wins ->
  // #1 is [0..9] (10/10), trailing [1..10] is 10/10 tying #1, 1 fresh game (1 won).
  const ovTie = winRateStretchOverview({
    records: fromBits('W'.repeat(11)), referenceMs: 11000, sourceStartMs: 11000, markCurrent: true,
  });
  assert.equal(ovTie.sessionGames, 1);
  assert.equal(ovTie.totalSpan, 1);
  assert.equal(ovTie.rows[0].picked, false);
  assert.equal(ovTie.rows[0].tied, true);
  assert.equal(ovTie.rows[0].rank, 1);
  assert.equal(ovTie.rows[0].belowAll, false);
  assert.equal(ovTie.rows[0].freshGames, 1);
  assert.equal(ovTie.rows[0].freshWins, 1);
  assert.deepEqual(ovTie.rows[0].points, [[0, 10], [1, 10]]);

  // Multi-way tie while overlapping: 21 consecutive wins -> #1 [0..9] and #2 [10..19]
  // are both 10/10; trailing [11..20] is 10/10 -> latest-in-tie rank is 2 (not 1).
  const ovMultiTie = winRateStretchOverview({
    records: fromBits('W'.repeat(21)), referenceMs: 21000, sourceStartMs: 21000, markCurrent: true,
  });
  assert.equal(ovMultiTie.rows[0].picked, false);
  assert.equal(ovMultiTie.rows[0].tied, true);
  assert.equal(ovMultiTie.rows[0].rank, 2);
  assert.equal(ovMultiTie.rows[0].freshGames, 1);

  // Zero games in session produces a single point at x = 0.
  const ovIdle = winRateStretchOverview({
    records: fromBits('W'.repeat(11)), referenceMs: 50000, sourceStartMs: 40000, markCurrent: false,
  });
  assert.equal(ovIdle.sessionGames, 0);
  assert.equal(ovIdle.totalSpan, 0);
  assert.deepEqual(ovIdle.rows[0].points, [[0, 10]]);

  // referenceMs excludes future records.
  const ovPast = winRateStretchOverview({
    records: recs20, referenceMs: 10000, sourceStartMs: 1000, markCurrent: true,
  });
  assert.deepEqual(ovPast.rows.map((r) => [r.length, r.currentWins, r.rank]), [[10, 10, 1]]);

  // Long oscillating series compresses cleanly while keeping exact start, end, min, and max.
  const osc = new Int32Array(2000);
  for (let i = 0; i < osc.length; i++) osc[i] = i % 2 === 0 ? 7 : 3;
  osc[0] = 5;
  osc[1999] = 6;
  osc[777] = 10;
  osc[1234] = 0;
  const comp = compressWinRateSeries(osc, 0);
  assert.ok(comp.length <= 480);
  assert.deepEqual(comp[0], [0, 5]);
  assert.deepEqual(comp[comp.length - 1], [1999, 6]);
  assert.equal(Math.max(...comp.map((p) => p[1])), 10);
  assert.equal(Math.min(...comp.map((p) => p[1])), 0);
}

console.log(`win-rate rankings: ${cases} exhaustive sequences, exact formatting, overview series, and 100,000-game history passed`);
