'use strict';

// Rank tables: rank windows, local days, and relative ages; day categories;
// board-metric and board-shape families; recent placements ("ranks won in
// session"); and the 11-row rank list builder.

//-------RANK WINDOWS AND AGES (local days, windows, relative ages)-------

// The games a ranking as of referenceMs counts: those ended by then, as in
// Game Data's comparison pools (GameData poolAt). A game dated later, as one
// played before the clock was set back, is no rival yet, and would otherwise
// rank in every window, whose filters bound only the start.
function rankPopulation(records, referenceMs) {
  return records.filter((record) => record.endedAt <= referenceMs);
}

// Day-and-longer windows anchor at local midnights: "today" runs from the
// last midnight, "past week" from midnight 6 days back (7 calendar days),
// "this month"/"in <year>" from their calendar starts, and the rolling
// "in the last year" starts at the end of the day exactly 365 days prior.
// Sub-day windows stay purely rolling. The shared boundaries live in
// game-data.js (`GameData.timeWindowStart`) so rank tables and game data
// never drift.
// Ordering concerns are deliberately separate:
// - displayOrder is where the tablechart appears;
// - dedupePriority is lower for the chart that claims a duplicate member set;
// "lifetime" and "past week" are additionally pinned by callers. Day
// categories (added in rankColumns) dedupe between "today" and "past week".
function rankWindows(nowMs) {
  const d = new Date(nowMs);
  return [
    { id: 'lifetime', label: 'lifetime', startMs: -Infinity,
      displayOrder: 10, dedupePriority: 12 },
    { id: 'calendar-year', label: 'in ' + d.getFullYear(),
      startMs: GameData.timeWindowStart('calendar-year', nowMs),
      displayOrder: 20, dedupePriority: 10 },
    { id: 'rolling-year', label: 'in the last year',
      startMs: GameData.timeWindowStart('rolling-year', nowMs),
      displayOrder: 30, dedupePriority: 11 },
    { id: 'calendar-month', label: 'this month',
      startMs: GameData.timeWindowStart('calendar-month', nowMs),
      displayOrder: 40, dedupePriority: 9 },
    { id: 'past-week', label: 'past week',
      startMs: GameData.timeWindowStart('past-week', nowMs),
      displayOrder: 50, dedupePriority: 8 },
    { id: 'today', label: 'today',
      startMs: GameData.timeWindowStart('today', nowMs),
      displayOrder: 60, dedupePriority: 4 },
    { id: 'past-hour', label: 'past hour',
      startMs: GameData.timeWindowStart('past-hour', nowMs),
      displayOrder: 70, dedupePriority: 3 },
    { id: 'past-15-min', label: 'past 15 min',
      startMs: nowMs - 15 * 60e3,
      displayOrder: 80, dedupePriority: 2 },
    { id: 'past-5-min', label: 'past 5 min', startMs: nowMs - 5 * 60e3,
      displayOrder: 90, dedupePriority: 1 },
    { id: 'past-1-min', label: 'past 1 min', startMs: nowMs - 60e3,
      displayOrder: 100, dedupePriority: 0 },
  ];
}

const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// Relative age in the largest sensible unit, split into count and unit so the
// counts can be right-aligned as their own column. h/d/w/y keep one decimal
// (including trailing .0); s/m/mo stay whole. Tenths-rounding that would
// display as the next unit's threshold promotes instead (23.95h → 1.0d).
function relativeAge(nowMs, thenMs) {
  const tenths = (n) => Math.round(n * 10) / 10;
  const seconds = Math.max(0, Math.round((nowMs - thenMs) / 1000));
  if (seconds < 60) return { count: seconds, unit: 's' };
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return { count: minutes, unit: 'm' };
  const hours = minutes / 60;
  const hoursTenth = tenths(hours);
  if (hoursTenth < 24) return { count: hoursTenth, unit: 'h' };
  const days = hours / 24;
  const daysTenth = tenths(days);
  if (daysTenth < 7) return { count: daysTenth, unit: 'd' };
  if (days < 30) return { count: tenths(days / 7), unit: 'w' };
  if (days < 365) return { count: Math.floor(days / 30), unit: 'mo' };
  return { count: tenths(days / 365), unit: 'y' };
}

function formatAgeCount(age) {
  return (age.unit === 'h' || age.unit === 'd' || age.unit === 'w' || age.unit === 'y')
    ? age.count.toFixed(1)
    : String(age.count);
}

// Each age unit's span in ms, matching relativeAge's boundaries. Used to
// place an age within its unit: frac runs 0 (just entered the unit) to 1
// (about to roll into the next), so scatter dots can fade with age inside
// a single color. Years cap at 10, beyond which everything is equally old.
const AGE_UNIT_SPANS = [
  ['s', 0, 60e3],
  ['m', 60e3, 3600e3],
  ['h', 3600e3, 864e5],
  ['d', 864e5, 7 * 864e5],
  ['w', 7 * 864e5, 30 * 864e5],
  ['mo', 30 * 864e5, 365 * 864e5],
  ['y', 365 * 864e5, 10 * 365 * 864e5],
];

function ageInfo(nowMs, thenMs) {
  const age = Math.max(0, nowMs - thenMs);
  for (const [unit, lo, hi] of AGE_UNIT_SPANS) {
    if (age < hi || unit === 'y') {
      return { unit, frac: Math.min(1, (age - lo) / (hi - lo)) };
    }
  }
}

//-------DAY CATEGORIES (weekday / weekend / US holidays / day of month)-------

function isWeekend(date) {
  return date.getDay() === 0 || date.getDay() === 6;
}

// US federal holidays (fixed dates plus the weekday-rule ones).
function isHoliday(date) {
  const m = date.getMonth();
  const day = date.getDate();
  const weekday = date.getDay();
  const nth = Math.ceil(day / 7);
  if (m === 0 && day === 1) return true;                       // New Year's Day
  if (m === 0 && weekday === 1 && nth === 3) return true;      // MLK Day
  if (m === 1 && weekday === 1 && nth === 3) return true;      // Presidents Day
  if (m === 4 && weekday === 1 && day >= 25) return true;      // Memorial Day
  if (m === 5 && day === 19) return true;                      // Juneteenth
  if (m === 6 && day === 4) return true;                       // Independence Day
  if (m === 8 && weekday === 1 && day <= 7) return true;       // Labor Day
  if (m === 10 && weekday === 4 && nth === 4) return true;     // Thanksgiving
  if (m === 11 && day === 25) return true;                     // Christmas
  return false;
}

// Columns for the current win: the rolling windows, plus lifetime-spanning
// categories the win itself belongs to (same weekday, weekend/weekday,
// day of month, holiday when today is one). Window columns carry their startMs; day
// categories have none — that absence is what marks them lifetime-spanning
// (the recent-placements strictly-longer rule reads it).
function rankColumns(referenceMs) {
  const columns = rankWindows(referenceMs).map((window) => ({
    ...window,
    filter: (s) => s.endedAt >= window.startMs,
  }));
  const winDate = new Date(referenceMs);
  const weekday = winDate.getDay();
  columns.push({
    id: 'weekday',
    label: 'on ' + WEEKDAY_NAMES[weekday] + 's',
    filter: (s) => new Date(s.endedAt).getDay() === weekday,
    displayOrder: 110,
    dedupePriority: 5,
  });
  const weekend = isWeekend(winDate);
  columns.push({
    id: weekend ? 'weekends' : 'weekdays',
    label: weekend ? 'on weekends' : 'on weekdays',
    filter: (s) => isWeekend(new Date(s.endedAt)) === weekend,
    displayOrder: 120,
    dedupePriority: 6,
  });
  if (isHoliday(winDate)) {
    columns.push({
      id: 'holidays',
      label: 'on holidays',
      filter: (s) => isHoliday(new Date(s.endedAt)),
      displayOrder: 130,
      dedupePriority: 7,
    });
  }
  const monthDate = winDate.getDate();
  columns.push({
    id: 'month-date',
    label: 'on the ' + ordinal(monthDate),
    filter: (s) => new Date(s.endedAt).getDate() === monthDate,
    displayOrder: 140,
    dedupePriority: 4.5,
    help: 'Times for wins finished on the ' + ordinal(monthDate)
      + ' day of any month, across all years, in your local timezone. This table follows the reference date, like the weekday tables.',
  });
  return columns.sort((a, b) => a.displayOrder - b.displayOrder);
}

//-------BOARD FAMILIES (exact values, shares, spread bands, shapes)-------

// Exact-value families present in the reference wins, compared against all
// saved wins. Group once per field so a long recent window does not rescan
// the history for each game or distinct value.
function rankValueGroups(referenceWins, wins, field) {
  const valueOf = typeof field === 'function' ? field : (win) => win[field];
  const values = [...new Set(referenceWins.map(valueOf)
    .filter((value) => typeof value === 'number' && Number.isFinite(value)))].sort((a, b) => a - b);
  const groups = new Map(values.map((value) => [value, []]));
  for (const win of wins) {
    const value = valueOf(win);
    if (groups.has(value)) groups.get(value).push(win);
  }
  return groups;
}

function formatBoardShare(fraction, digits) {
  return Number((100 * fraction).toFixed(digits)) + '%';
}

// What a trait is, for the traits whose name leaves it open. Its table's
// help opens with it, and game data shows it on the trait's card and in
// configure. 3BV, max number, and zeros say what they are (creator
// 2026-10-08), so game data shows them no definition; their tables keep
// their own help.
const BOARD_TRAIT_DEFINITIONS = {
  zini: 'The clicks a standard greedy solve with flags and chords needs when every mine is known. Never more than 3BV.',
  hzini: 'Human ZiNi: the actions a fixed human-style solve takes when every mine is known. It opens each zero region, then flags and chords around the clue that saves the most clicks, and reveals single cells when chording would cost extra. A reference count, not the true minimum.',
  workSpread: 'How spread out the board’s 3BV work is, in cell widths: the root-mean-square distance of its work points from their center. Each zero region is one point at its center, and each safe cell that no zero region reveals is its own point.',
  zeroOneShare: 'Share of safe cells showing 0 or 1 after opening every zero region and nothing else. Covered ones do not count.',
  zeroOpeningCoverage: 'Share of safe cells uncovered by opening every zero region, including the numbers on their borders.',
  islandCount: 'Groups of touching mines on this board, diagonals included.',
  largestIsland: 'Mines in the largest group of touching mines, diagonals included.',
};

// Each trait's value on a board (undefined when the board was not measured),
// its written form, and whether more is better, for its tables, game data,
// and the full score lists.
const BOARD_TRAIT_MEASURES = {
  bv3: { value: (record) => record.bv3, format: String, higher: false },
  zini: { value: (record) => record.zini, format: String, higher: false },
  maxAdjacent: { value: (record) => record.maxAdjacent, format: String, higher: true },
  hzini: { value: (record) => record.hzini, format: String, higher: false },
  workSpread: { value: (record) => record.boardMetrics?.version === 1 ? record.boardMetrics.workSpread : undefined,
    format: (value) => Number(value.toFixed(1)) + ' cells', higher: false },
  zeroOneShare: { value: (record) => boardFractionOf(record, 'zeroOpenedZeroOneCells'),
    format: (value) => formatBoardShare(value, 1), higher: true },
  zeroOpeningCoverage: { value: (record) => boardFractionOf(record, 'zeroOpenedCells'),
    format: (value) => formatBoardShare(value, 1), higher: true },
  islandCount: { value: (record) => record.islandCount, format: String, higher: false },
  largestIsland: { value: (record) => record.largestIsland, format: String, higher: true },
  zeroCount: { value: (record) => record.zeroCount, format: String, higher: true },
};

// What game data plots for a family of one measured trait.
function boardTraitFields(id) {
  const measure = BOARD_TRAIT_MEASURES[id];
  return { measurementId: id, trait: BOARD_TRAIT_NAMES[id], rawValue: measure.value,
    higher: measure.higher, format: measure.format };
}

function boardShareHelp(record, field, definition) {
  const m = record.boardMetrics;
  return [definition,
    'This board: ' + m[field] + ' of ' + m.safeCells + ' safe cells ('
      + formatBoardShare(boardFractionOf(record, field), 3) + '). Times compare boards rounded to the nearest whole percentage point (exact halfway values round up).',
  ];
}

// A share of safe cells moves in steps of one cell, and every board with
// these settings has the same number of safe cells.
function boardShareStep(record) {
  return 1 / record.boardMetrics.safeCells;
}

// Shared by full tables and recent achievements, including every qualifying
// earlier group. Summary groups follow time/day/streaks/win-rates (0/1/2/3):
// workload (4–7), clues (8–10), islands (11–12), then zeros/fractions (13–15).
// Within each family, use the numeric measurement. Pool size never changes row
// order. Matching one feature does not imply equal overall difficulty. A grouped
// table names its group's range.
const BOARD_METRIC_TABLES = [
  { id: 'bv3', setting: 'exact3BV', priority: 13, summaryGroup: 4,
    help: () => ['The fewest clicks that clear this board without flags: one for each zero region, plus one for each number that no zero region reveals.'] },
  { id: 'zini', setting: 'exactZiNi', priority: 14, summaryGroup: 5,
    help: () => [BOARD_TRAIT_DEFINITIONS.zini] },
  { id: 'maxAdjacent', setting: 'exactMaxNumber', priority: 15, summaryGroup: 8,
    help: () => ['Max number: the most mines touching any one safe cell, from 1 to 8.'] },
  { id: 'hzini', setting: 'exactHZiNi', priority: 16, summaryGroup: 6,
    help: () => [BOARD_TRAIT_DEFINITIONS.hzini] },
  { id: 'workSpread', setting: 'workSpreadTable', priority: 17, summaryGroup: 7,
    help: (record) => [
      BOARD_TRAIT_DEFINITIONS.workSpread,
      'This board: ' + record.boardMetrics.workSpread.toFixed(3) + ' cells. Its table holds boards from '
        + (boardSpreadGroup(record) - 0.25).toFixed(2) + ' cells up to, not including, '
        + (boardSpreadGroup(record) + 0.25).toFixed(2) + ' cells.',
    ] },
  { id: 'zeroOneShare', setting: 'zeroOneShareTable', priority: 18, summaryGroup: 14,
    step: boardShareStep,
    help: (record) => boardShareHelp(record, 'zeroOpenedZeroOneCells', BOARD_TRAIT_DEFINITIONS.zeroOneShare) },
  { id: 'zeroOpeningCoverage', setting: 'zeroOpeningTable', priority: 19, summaryGroup: 15,
    step: boardShareStep,
    help: (record) => boardShareHelp(record, 'zeroOpenedCells', BOARD_TRAIT_DEFINITIONS.zeroOpeningCoverage) },
];

// A family's id names its trait and group value, so a full score list finds
// the same family again. Matching keys and group labels come from
// GameData.boardMatchSpec so tables and game data's pools never drift.
function boardMetricCandidates(referenceWins, wins) {
  return BOARD_METRIC_TABLES.flatMap((spec) => {
    const match = GameData.boardMatchSpec(spec.id);
    return [...rankValueGroups(referenceWins, wins, match.key)].map(([value, rows]) => ({
      id: spec.id + '-' + value,
      label: match.labelOf(value),
      ...boardTraitFields(spec.id),
      setting: spec.setting,
      help: spec.help,
      step: spec.step,
      dedupePriority: spec.priority,
      summaryOrder: [spec.summaryGroup, value],
      wins: rows,
    }));
  });
}

// Board-shape chart candidates for the reference wins' finished-board families:
// {id, label, displayOrder, dedupePriority, summaryOrder, rows}. Older wins lacking a
// measurement stay off their list. Shared by the board-shape tablecharts
// and the recent-placements summary so the two chart sets cannot drift;
// the largestIsland display gate is applied at the tablechart render
// site, not here. Families of one measured count also carry what game data
// plots (measurementId, trait, rawValue, higher, format).
function boardShapeCandidates(referenceWins, wins) {
  const candidates = [];
  if (referenceWins.some((record) => record.maxAdjacent === 8)) {
    candidates.push({
      id: 'has-8',
      summaryOrder: [9, 8],
      label: 'has an 8',
      displayOrder: 10,
      dedupePriority: 0,
      rows: wins.filter((s) => s.maxAdjacent === 8),
    });
  }
  if (referenceWins.some((record) => record.hasSeven === true)) {
    candidates.push({
      id: 'has-7',
      summaryOrder: [9, 7],
      label: 'has a 7',
      displayOrder: 20,
      dedupePriority: 1,
      rows: wins.filter((s) => s.hasSeven === true),
    });
  }
  for (const cap of [4, 3, 2]) {
    if (referenceWins.some((record) =>
      typeof record.maxAdjacent === 'number' && record.maxAdjacent <= cap)) {
      candidates.push({
        id: 'max-' + cap,
        help: () => ['Boards with no number higher than ' + cap + '.'],
        summaryOrder: [10, cap],
        label: BOARD_TRAIT_NAMES.maxAdjacent + ' ≤ ' + cap,
        displayOrder: 70 - cap * 10,
        dedupePriority: cap,
        rows: wins.filter((s) => typeof s.maxAdjacent === 'number' && s.maxAdjacent <= cap),
      });
    }
  }
  for (const [count, rows] of rankValueGroups(referenceWins, wins, 'islandCount')) {
    candidates.push({
      id: 'islands-' + count, ...boardTraitFields('islandCount'),
      help: () => [BOARD_TRAIT_DEFINITIONS.islandCount],
      summaryOrder: [11, count],
      label: BOARD_TRAIT_NAMES.islandCount + ' ' + count,
      displayOrder: 80,
      dedupePriority: 10,
      rows,
    });
  }
  for (const [size, rows] of rankValueGroups(referenceWins, wins, 'largestIsland')) {
    candidates.push({
      id: 'largest-island-' + size, ...boardTraitFields('largestIsland'),
      help: () => [BOARD_TRAIT_DEFINITIONS.largestIsland],
      summaryOrder: [12, size],
      label: BOARD_TRAIT_NAMES.largestIsland + ' ' + size,
      displayOrder: 90,
      dedupePriority: 11,
      rows,
    });
  }
  for (const [count, rows] of rankValueGroups(referenceWins, wins, 'zeroCount')) {
    candidates.push({
      id: 'zeros-' + count, ...boardTraitFields('zeroCount'),
      help: () => ['Safe cells with no adjacent mines.'],
      summaryOrder: [13, count],
      label: BOARD_TRAIT_NAMES.zeroCount + ' ' + count,
      displayOrder: 100,
      dedupePriority: 12,
      rows,
    });
  }
  return candidates.sort((a, b) => a.displayOrder - b.displayOrder);
}

// The largest-island families show only with their own switch.
function largestIslandShown(candidate, shownThings) {
  return shownThings.largestIsland || candidate.measurementId !== 'largestIsland';
}

//-------RECENT PLACEMENTS: COMPUTATION (pure; tests extract this span)-------

// Canonical order for every time-ranked win list. Modern JavaScript's stable
// sort preserves history order only in the extremely rare case where both
// stored values are identical.
function compareRankedWins(a, b) {
  return a.timeMs - b.timeMs || a.endedAt - b.endedAt;
}

// English ordinal: 1st, 2nd, 3rd, 4th ... with the 11th/12th/13th rule.
function ordinal(n) {
  const rem100 = n % 100;
  if (rem100 >= 11 && rem100 <= 13) return n + 'th';
  return n + ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th');
}

// Standing is the percentage band alone: first of a small pool can have a
// modest percentage, while a large pool's 32nd can be top 3%. Integer
// comparisons keep the color thresholds identical to ranking cutoffs.
function rankStanding(rank, total) {
  if (total === 1) return { band: 'only', label: 'Only result' };
  if (rank === total) return { band: 'last', label: 'Last place' };
  // An odd pool's center has equal numbers ahead and behind. Including it
  // in either tail makes that tail exceed half, e.g. "Bottom 67%" for #2/3.
  if (rank * 2 === total + 1) return { band: 'middle', label: 'Middle place' };
  const thresholds = [[1, 'top1'], [2, 'top2'], [5, 'top5'], [10, 'top10'],
    [25, 'top25'], [50, 'top50'], [90, 'lower50'], [100, 'bottom10']];
  const [, band] = thresholds.find(([percent]) => rank * 100 <= total * percent);
  const upper = rank * 2 <= total;
  const count = upper ? rank : total - rank + 1;
  // Round outward so the text never claims a smaller top/bottom group than
  // the position occupies. Tenths below 1% keep very high placements useful.
  const percent = count * 100 < total
    ? Math.ceil(count * 1000 / total) / 10
    : Math.ceil(count * 100 / total);
  const side = upper ? 'Top' : 'Bottom';
  return { band, side, percent, label: side + ' ' + percent + '%' };
}

// Sorted ranks compressed into runs with full ordinals on both ends:
// [1, 3, 8, 9, 10, 11, 12] renders as "1st, 3rd, 8th\u201312th".
function formatRankRuns(ranks) {
  const parts = [];
  for (let i = 0; i < ranks.length; i++) {
    let j = i;
    while (j + 1 < ranks.length && ranks[j + 1] === ranks[j] + 1) j++;
    parts.push(j > i ? ordinal(ranks[i]) + '\u2013' + ordinal(ranks[j]) : ordinal(ranks[i]));
    i = j;
  }
  return parts.join(', ');
}

// Consecutive ranks share one run; the current game's rank stays a run of
// its own, so its "this" chip names exactly that rank.
function recentPlacementRuns(ranks, currentRank) {
  const runs = [];
  for (const rank of ranks) {
    const current = rank === currentRank;
    const previous = runs[runs.length - 1];
    if (previous && !previous.current && !current && previous.last + 1 === rank) {
      previous.last = rank;
    } else {
      runs.push({ first: rank, last: rank, current });
    }
  }
  return runs;
}

// A row holds several ranks only from its list's top tenth, so two
// different labels are two Top percentages, written "Top 4–10%".
function recentPlacementStanding(ranks, total) {
  const first = rankStanding(ranks[0], total);
  const last = rankStanding(ranks[ranks.length - 1], total);
  return first.label === last.label ? first.label
    : first.side + ' ' + first.percent + '\u2013' + last.percent + '%';
}

// Progressive-disclosure dedupe shared by the tablecharts and their
// recent-placements summary. Candidates with the exact same member wins
// keep the lowest dedupePriority chart, except pinned charts are always
// kept and claim their duplicate sets before the ordinary candidates.
// `specificity` remains a compatibility fallback for extracted callers and
// old known-answer fixtures; production candidates use the explicit fields.
function rankDedupePriority(candidate) {
  return candidate.dedupePriority ?? candidate.specificity
    ?? Number.MAX_SAFE_INTEGER;
}

function dedupeRankCandidates(candidates, pinnedLabels = []) {
  const signatureOf = (candidate) => candidate.wins
    .map((win) => win.endedAt)
    .sort((a, b) => a - b)
    .join('|');
  const kept = [];
  const keptSet = new Set();
  const seenSets = new Set();
  for (const label of pinnedLabels) {
    const pinned = candidates.find((candidate) => candidate.label === label);
    if (pinned === undefined) throw new Error('missing pinned rank chart: ' + label);
    kept.push(pinned);
    keptSet.add(pinned);
    seenSets.add(signatureOf(pinned));
  }
  for (const candidate of [...candidates]
    .sort((a, b) => rankDedupePriority(a) - rankDedupePriority(b))) {
    if (keptSet.has(candidate)) continue;
    const signature = signatureOf(candidate);
    if (seenSets.has(signature)) continue;
    seenSets.add(signature);
    kept.push(candidate);
  }
  return kept;
}

// The recent-placements rows (docs/product/rankings.md "Recent placements"). Each
// candidate names one tablechart: {label, ordering priorities, ranked (that
// chart's entries in its table order, each carrying the endedAt of the win
// that earned it: the win itself, or a streak's last win), startMs (present
// only on time windows — a window reports only when it starts strictly
// before the source window, since a window no longer than the source could
// only echo its own chart; membership charts like weekend/weekday and
// same-3BV, and the streak lists, span lifetime and always qualify),
// alwaysShowBest (lifetime's near-miss rule: when no rank is within the top
// tenth, report the single best source-window rank anyway, marked nearMiss,
// so how close it came stays visible)}. A rank r is reported only when it
// is earned within the source window and sits in the list's top tenth
// (r * 10 <= list length; a 9-win list reports nothing). The current
// record's rank is the entry its finish earned. Rows preserve the supplied
// category/value order, independent of changing comparison-pool sizes or
// earned placements. Each row is
// {label, ranks (ascending, 1-based), total, nearMiss, currentRank}.
function recentPlacementsSummary(candidates, sourceStartMs, currentRecord) {
  const rows = [];
  for (const c of candidates) {
    if (c.startMs !== undefined && !(c.startMs < sourceStartMs)) continue;
    const list = c.ranked;
    const ranks = [];
    for (let i = 0; (i + 1) * 10 <= list.length; i++) {
      if (list[i].endedAt >= sourceStartMs) ranks.push(i + 1);
    }
    const currentIndex = currentRecord === undefined ? -1
      : list.findIndex((entry) => entry.endedAt === currentRecord.endedAt);
    const currentRank = currentIndex === -1 ? undefined : currentIndex + 1;
    if (ranks.length > 0) {
      rows.push({
        label: c.label,
        summaryOrder: c.summaryOrder,
        ranks,
        total: list.length,
        nearMiss: false,
        currentRank: ranks.includes(currentRank) ? currentRank : undefined,
      });
    } else if (c.alwaysShowBest === true) {
      const best = list.findIndex((s) => s.endedAt >= sourceStartMs);
      if (best !== -1) {
        rows.push({
          label: c.label,
          summaryOrder: c.summaryOrder,
          ranks: [best + 1],
          total: list.length,
          nearMiss: true,
          currentRank: best === currentIndex ? currentRank : undefined,
        });
      }
    }
  }
  return rows;
}

// The wins whose exact benchmarks and board-shape families compete in ranks
// won: the shown win alone (the one finishing at `boardEndedAt`), or with
// `otherBoards` every session win, so an earlier 3BV-41 placement stays
// listed after a 3BV-40 win. A loss shown without any win yields none.
function recentPlacementBoardWins(records, boardEndedAt, sourceStartMs, otherBoards) {
  return records.filter((record) => record.outcome === 'win'
    && (otherBoards ? record.endedAt >= sourceStartMs : record.endedAt === boardEndedAt));
}

// Keep the current mode and date's chart scope; `boardWins` supply the
// board categories. The reference game controls highlighting only.
// `records` is the mode's history in finish order; the streak lists need
// its losses. `noMarkTimeLabel` is set when this result is a no-mark win:
// the caller has already kept only no-mark games, and the labels say so.
// The worker's 'recent-placements' reply: the rows of ranks won in the
// session, among the games a ranking as of referenceMs counts.
function recentPlacementRows(data) {
  const records = rankPopulation(data.records, data.referenceMs);
  const record = records.find((r) => r.endedAt === data.recordEndedAt);
  const boardWins = recentPlacementBoardWins(records, data.boardEndedAt, data.sourceStartMs, data.otherBoards);
  return recentPlacementsSummary(recentPlacementCandidates(records, data.referenceMs,
    data.sourceStartMs, boardWins, data.collapseDuplicates, data.noMarkTimeLabel), data.sourceStartMs, record);
}

function recentPlacementCandidates(records, referenceMs, sourceStartMs, boardWins, collapseDuplicates, noMarkTimeLabel) {
  const wins = records.filter((record) => record.outcome === 'win');
  let rankCandidates = rankColumns(referenceMs).map((column) => ({
    label: column.label,
    dedupePriority: column.dedupePriority,
    summaryOrder: [column.startMs === undefined ? 1 : 0, column.displayOrder],
    startMs: column.startMs,
    wins: wins.filter(column.filter),
    alwaysShowBest: column.label === 'lifetime',
  }));
  if (collapseDuplicates) {
    rankCandidates = dedupeRankCandidates(rankCandidates, ['lifetime', 'past week']);
  }
  const candidates = [...rankCandidates, ...boardMetricCandidates(boardWins, wins)];
  let shapeCandidates = boardShapeCandidates(boardWins, wins)
    .map((candidate) => ({ ...candidate, wins: candidate.rows }));
  if (collapseDuplicates) {
    shapeCandidates = dedupeRankCandidates(shapeCandidates);
  }
  for (const c of shapeCandidates) {
    candidates.push({
      label: c.label,
      dedupePriority: 14 + c.dedupePriority,
      summaryOrder: c.summaryOrder,
      wins: c.wins,
    });
  }
  const ranked = candidates.map((c) => ({ ...c, ranked: c.wins.slice().sort(compareRankedWins) }));
  // A streak is earned at its last win, so one the session extended counts
  // at its full length.
  const runs = streakRuns(records);
  for (const { label, slack } of STREAK_TABLES) {
    ranked.push({ label, summaryOrder: [2, slack],
      ranked: rankedStreaks(runs, slack).map((streak) => ({ endedAt: streak.end })) });
  }
  // A fixed-length win-rate stretch is earned at its last finished game.
  for (const { length, label } of WIN_RATE_TABLES) {
    const list = rankedWinRateWindows(records, length);
    if (list.length === 0) continue;
    ranked.push({ label, summaryOrder: [3, length],
      ranked: list.map((block) => ({ endedAt: block.end })) });
  }
  return ranked.sort((a, b) =>
    a.summaryOrder[0] - b.summaryOrder[0] || a.summaryOrder[1] - b.summaryOrder[1])
    .map((candidate) => ({ ...candidate, label: noMarkRankLabel(candidate.label, noMarkTimeLabel) }));
}

// A no-mark win (flags never placed) is one way of solving the current
// board, mode, and generator — not a mode of its own. Its post-game
// comparisons use only the other no-mark games of that same history key.
// A marked win, and every loss, keeps the shared list; no-mark times in
// it still carry the (m) mark.
function noMarkComparison(record, records) {
  if (record.outcome !== 'win' || !isMarkless(record)) return records;
  return records.filter(isMarkless);
}

// The lifetime time list takes the board's no-mark name ("top expert
// no-mark times"). Every other list of that view names the same pool.
function noMarkRankLabel(label, noMarkTimeLabel) {
  if (!noMarkTimeLabel) return label;
  if (label === 'lifetime') return noMarkTimeLabel;
  if (label === 'streak' || label === 'near-streak' || label === 'near-near-streak') {
    return 'no-mark ' + label;
  }
  return label + ' · no-mark';
}

//-------RECENT PLACEMENTS: DISPLAY-------

function applyRankHighlight(element, rank, total) {
  const standing = rankStanding(rank, total);
  element.classList.add('rank-highlight');
  element.dataset.rankBand = standing.band;
  element.title = ordinal(rank) + ' of ' + total + ' · ' + standing.label;
  return standing;
}

// `modeRecords` is the mode's history in finish order, losses included.
// `postLossEndedAt` is set only after a just-finished loss so a fixed-length
// win-rate stretch completed by that loss still wears the "this" chip without
// marking the latest win on time, day, board, or streak lists.
function buildRecentPlacements(record, modeRecords, referenceMs, markReferenceRecord = true,
    noMarkTimeLabel = null, postLossEndedAt = null) {
  const { label: chosenLabel } = SessionScope.choices.find((c) => c.id === settings.sessionDefinition);
  const sourceStartMs = SessionScope.bounds(settings.sessionDefinition, referenceMs).from;
  const otherBoards = settings.shownThings.recentPlacementsOtherBoards;
  const boardsOf = otherBoards ? 'every session win'
    : (markReferenceRecord ? 'this win' : 'the latest win')
      + ' (the “ranks on other session boards” switch adds the boards of the session’s other wins)';
  const box = document.createElement('div');
  box.className = 'rank-list recent-placements';
  const body = resultTableOpener(box, 'recentPlacements', 'ranks won in session', [
    'Top ranks earned in the session (' + chosenLabel + ', the one page-wide session chosen in the settings row at the foot of the page) on every longer chart: time windows, day categories, streaks, N-game win-rate tables, and the exact board benchmarks, 3BV-spread groups, and board shapes of ' + boardsOf + '. A streak counts when its last win is in the session, at its full length; a win-rate stretch counts when its last game finished in the session. Streaks and win-rate tables count games from 2026-08-20 04:34 UTC onward, when losses began recording (earlier wins stay in solve-time lists).',
    'Only ranks within the top tenth of a list count, except that lifetime shows its closest rank when none made the tenth. Rows go by category, board values ascending. The last column gives the percentage standing of the row’s ranks; this game’s rank is light blue and says “this”.',
    ...(noMarkTimeLabel ? [
      'This win placed no flags, so every rank here is among no-mark games of this same board, mode, and generator. ' + noMarkTimeLabel.charAt(0).toUpperCase() + noMarkTimeLabel.slice(1) + ' is that lifetime list.',
    ] : []),
  ]);
  box.dataset.sessionScopeView = '';
  attachResultHideMenu(box, 'shownThings.recentPlacements');
  box.addEventListener('session-scope-change', () => replacePostGameBlock(
    'placements', box, buildRecentPlacements(record, modeRecords, referenceMs, markReferenceRecord,
      noMarkTimeLabel, postLossEndedAt)));

  const loading = document.createElement('div');
  loading.setAttribute('role', 'status');
  loading.textContent = 'Calculating ranks…';
  body.appendChild(loading);
  // A loss matters here only for streaks and fixed-length win-rate stretches;
  // its other fields would only add main-thread copying at game end.
  const records = modeRecords.map((r) => r.outcome === 'win' ? analysisRecord(r)
    : { outcome: r.outcome, endedAt: r.endedAt });
  box.analysisReady = analysisTask('rankings', 'recent-placements', { records, referenceMs, sourceStartMs,
    recordEndedAt: markReferenceRecord ? record.endedAt : postLossEndedAt, boardEndedAt: record.endedAt, otherBoards,
    collapseDuplicates: settings.collapseDuplicateCharts, noMarkTimeLabel }).then((rows) => {
    loading.remove();
    drawRows(rows);
    // Its width decides whether it fits beside the board.
    scheduleBoardLayout();
  });
  box.analysisReady.catch(analysisFailure);
  function drawRows(rows) {
  // Lifetime's near-miss rule reports whenever the source window has any
  // win at all, so an empty summary means exactly that: no wins yet.
  if (rows.length === 0) {
    const none = document.createElement('div');
    none.className = 'recent-placements-none';
    none.textContent = 'no wins in session';
    body.appendChild(none);
    return;
  }
  const grid = document.createElement('div');
  grid.className = 'recent-placements-grid';
  const familyOf = (row) => {
    const group = row.summaryOrder ? row.summaryOrder[0] : 0;
    return group <= 1 ? 0 : group <= 3 ? group : 4;
  };
  let prevFamily = null;
  for (const row of rows) {
    const family = familyOf(row);
    const line = document.createElement('div');
    line.className = 'rank-row' + (prevFamily !== null && family !== prevFamily ? ' recent-family-start' : '');
    prevFamily = family;
    line.title = formatRankRuns(row.ranks) + ' of ' + row.total + ' · '
      + recentPlacementStanding(row.ranks, row.total);
    if (row.nearMiss) {
      line.title += '; no top-tenth ' + row.label + ' rank was won in the session'
        + '; this is the closest one';
    }
    const labelCell = document.createElement('span');
    labelCell.className = 'recent-window-cell';
    labelCell.textContent = row.label;
    line.appendChild(labelCell);
    const ranksCell = document.createElement('span');
    ranksCell.className = 'recent-ranks-cell';
    for (const run of recentPlacementRuns(row.ranks, row.currentRank)) {
      if (ranksCell.childNodes.length > 0) ranksCell.appendChild(document.createTextNode(', '));
      const rank = document.createElement('span');
      rank.className = 'recent-rank-run' + (run.current ? ' recent-current-rank' : '');
      const text = run.first === run.last ? ordinal(run.first)
        : ordinal(run.first) + '\u2013' + ordinal(run.last);
      rank.textContent = text;
      rank.title = text + ' of ' + row.total + ' · '
        + recentPlacementStanding([run.first, run.last], row.total);
      if (run.current) {
        rank.setAttribute('aria-label', 'This game: ' + rank.title);
        const marker = document.createElement('span');
        marker.className = 'recent-current-label';
        marker.textContent = ' this';
        rank.appendChild(marker);
      }
      ranksCell.appendChild(rank);
    }
    line.appendChild(ranksCell);
    const totalCell = document.createElement('span');
    totalCell.className = 'recent-total-cell';
    totalCell.textContent = 'of ' + row.total;
    line.appendChild(totalCell);
    const standingCell = document.createElement('span');
    standingCell.className = 'recent-standing-cell';
    standingCell.textContent = recentPlacementStanding(row.ranks, row.total);
    line.appendChild(standingCell);
    grid.appendChild(line);
  }
  body.appendChild(grid);
  }
  return box;
}

//-------SESSION SUMMARY: COMPUTATION (pure; tests extract this span)-------

// The session summary (docs/product/rankings.md "Session summary"): for each
// board type played in the session window, its games started (finished plus
// abandoned when abandoned tracking is active), finished games, abandoned
// boards, wins, the session's best time with that time's rank among the type's
// wins so far, and the session's mean of each SESSION_SUMMARY_MEANS
// measurement over the wins that measured it (`means[id]`: {value, measured},
// null without one). `records` are the session's finished games of that type;
// `results` counts them per sessionResultKind, so they sum to `games`;
// `likelyMisclicks` counts losses per likely-misclick reason, which overlap
// the result kinds. A board type is one history key (board, play mode, and
// generator). Rows follow difficultyKeys (board keys in difficulty order),
// then other keys. `abandonedSummary` (from sessionAbandonedByKey, optional)
// adds abandoned counts and abandoned-only types; keys in
// `abandonedSummary.skipKeys` (a narrowed no-mark key) keep `abandoned: null`.
const SESSION_SUMMARY_MEANS = ['time', 'bvPerSecond', 'ioe'];
function sessionSummaryRows(historyByKey, from, to, difficultyKeys, abandonedSummary = null) {
  const trackAbandoned = abandonedSummary !== null && abandonedSummary.recordedFrom !== null;
  const skipKeys = trackAbandoned && abandonedSummary.skipKeys ? abandonedSummary.skipKeys : null;
  const keys = new Set(Object.keys(historyByKey));
  if (trackAbandoned) {
    for (const [key, entry] of Object.entries(abandonedSummary.byKey)) {
      if (entry.session > 0 && !(skipKeys && skipKeys.has(key))) keys.add(key);
    }
  }
  const rows = [];
  for (const key of keys) {
    const records = historyByKey[key] || [];
    const session = records.filter((r) => r.endedAt >= from && r.endedAt <= to);
    const abandoned = !trackAbandoned || (skipKeys && skipKeys.has(key))
      ? null : (abandonedSummary.byKey[key] ? abandonedSummary.byKey[key].session : 0);
    if (session.length === 0 && !(abandoned > 0)) continue;
    const { results, likelyMisclicks } = sessionResultCounts(session);
    const wins = session.filter((r) => r.outcome === 'win').sort(compareRankedWins);
    let best = null;
    if (wins.length > 0) {
      const lifetime = records.filter((r) => r.outcome === 'win' && r.endedAt <= to);
      best = { record: wins[0], total: lifetime.length,
        rank: lifetime.filter((r) => compareRankedWins(r, wins[0]) < 0).length + 1 };
    }
    const means = Object.fromEntries(SESSION_SUMMARY_MEANS.map((id) => {
      const spec = GameData.metrics.find((m) => m.id === id);
      const values = wins.map((r) => spec.value(r)).filter(Number.isFinite);
      return [id, values.length ? { value: values.reduce((sum, v) => sum + v, 0) / values.length, measured: values.length } : null];
    }));
    const latest = session.length > 0 ? session[session.length - 1] : null;
    const generator = latest !== null ? latest.generator
      : (abandonedSummary.byKey[key] ? abandonedSummary.byKey[key].generator : undefined);
    rows.push({
      key, records: session, latest, generator,
      games: session.length,
      abandoned,
      started: session.length + (abandoned === null ? 0 : abandoned),
      wins: wins.length,
      lossesRecorded: session.every(lossesRecordedFor),
      best, means, results, likelyMisclicks,
      noMark: records.length > 0 && records.every((r) => isMarkless(r)),
    });
  }
  const order = (key) => {
    const index = difficultyKeys.indexOf(key.split('@')[0]);
    return index === -1 ? difficultyKeys.length : index;
  };
  return rows.sort((a, b) => order(a.key) - order(b.key) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

// The session results tree (creator request 2026-10-14: "the division should
// be multilevel. 1st split: wins/losses. then within each cat, break them
// down by the variety and type of worst offenses against perfect play").
// Under won and lost, each family is a game's worst offense, least to worst,
// then the measurement gaps; its leaves are the sessionResultKind kinds it
// holds. Leaf wording omits phrases already stated by the parent level.
const SESSION_RESULT_TREE = [
  { id: 'won', label: 'won', children: [
    { label: 'no avoidable risk', shade: 0, children: [
      { kind: 'win-no-guess', label: 'without guessing' },
      { kind: 'win-guess-min-best', label: 'each guess the best one-move choice' },
      { kind: 'win-guess-min', label: 'not each guess the best one-move choice' },
      { kind: 'win-guess-min-unrated', label: 'one-move choices not measured' },
    ] },
    { label: 'riskier guess than necessary', shade: 1, children: [
      { kind: 'win-guess-early', label: 'in the opening' },
      { kind: 'win-guess-higher', label: 'after the opening' },
    ] },
    { kind: 'win-guess-safe', label: 'guessed past a safe square', shade: 2 },
    { kind: 'win-unmeasured', label: 'guesses not measured', shade: 3 },
  ] },
  { id: 'lost', label: 'lost', children: [
    { label: 'no avoidable risk', shade: 0, children: [
      { kind: 'guess-early-min', label: 'forced guess in the opening' },
      { kind: 'guess-min-best',
        label: 'forced guess after opening, best one-move choice' },
      { kind: 'guess-min',
        label: 'forced guess after opening, not best one-move choice' },
      { kind: 'guess-min-unrated',
        label: 'forced guess after opening, one-move choices not measured' },
    ] },
    { label: 'riskier guess than necessary', shade: 1, children: [
      { kind: 'guess-early-higher', label: 'in the opening' },
      { kind: 'guess-higher-near',
        label: 'after opening, lowest-risk within 2 squares' },
      { kind: 'guess-higher-far',
        label: 'after opening, lowest-risk 3+ squares away' },
      { kind: 'guess-higher', label: 'after opening, distance not measured' },
      { kind: 'survived-guess-higher', label: 'survived it, died later' },
    ] },
    { label: 'guessed past a safe square', shade: 2, children: [
      { kind: 'guess-safe-counting', label: 'counting single numbers' },
      { kind: 'guess-safe-overlap', label: 'comparing overlapping numbers' },
      { kind: 'guess-safe-whole-board', label: 'only whole-board reasoning' },
      { kind: 'guess-safe-guardian-angel', label: 'Guardian Angel guaranteed a safe entry' },
      { kind: 'guess-safe', label: 'proof not graded' },
      { kind: 'proof-safe', label: 'Proof-or-die rule death' },
      { kind: 'survived-guess-safe', label: 'survived it, died later' },
    ] },
    { kind: 'flag-wrong', label: 'wrong flag made a mine look safe', shade: 3 },
    { label: 'opened a proven mine', shade: 4, children: [
      { kind: 'mine-counting', label: 'counting single numbers' },
      { kind: 'mine-overlap', label: 'comparing overlapping numbers' },
      { kind: 'mine-whole-board', label: 'only whole-board reasoning' },
      { kind: 'mine-safe', label: 'proof not graded, safe move available' },
      { kind: 'mine-forced', label: 'proof not graded, guess required' },
    ] },
    { kind: 'proof-forced', label: 'Proof-or-die rule death with no proven-safe move available', shade: 0 },
    { label: 'risk not measured', shade: 0, children: [
      { kind: 'guess-early-unmeasured', label: 'forced guess in the opening' },
      { kind: 'guess-unmeasured', label: 'forced guess after the opening' },
    ] },
    { label: 'judged before loss types', shade: 0, children: Object.entries(DEATH_KIND_LABELS)
      .map(([kind, label]) => ({ kind, label })) },
    { kind: 'other', label: 'not judged', shade: 0 },
  ] },
];
// Abandoned boards form the third Level-1 outcome when play spans record how
// boards left play; kept beside SESSION_RESULT_TREE so record-kind coverage
// tests stay strictly about finished-game records.
const ABANDONED_RESULT_TREE = {
  id: 'abandoned',
  label: 'abandoned',
  children: [
    { label: 'restarted', shade: 0, children: [
      { kind: 'abandoned-restarted-opening', label: 'in the opening' },
      { kind: 'abandoned-restarted-after', label: 'after the opening' },
      { kind: 'abandoned-restarted', label: 'stage not recorded' },
    ] },
    { kind: 'abandoned-page-closed', label: 'page closed in play', shade: 1 },
    { kind: 'abandoned-trial-ended', label: 'cut off by trial end', shade: 2 },
  ],
};
// Each tree level's name, heading that level's column in the spanning
// partition table (Option A, 2026-11-25).
const SESSION_RESULT_LEVELS = ['how it ended', 'offense / reason', 'type'];

// A game's places in the tree: its result kind, which names its one leaf, and
// for a loss the likely-misclick reasons whose rows recount it. Kept per
// record for the page session: a saved game's result never changes, and the
// lifetime column counts every game of a size on each result.
const SESSION_GAME_RESULTS = new WeakMap();
function sessionGameResult(record) {
  let result = SESSION_GAME_RESULTS.get(record);
  if (result === undefined) {
    const fatal = record.outcome === 'win' ? undefined : fatalEvaluationOf(record);
    result = { kind: sessionResultKind(record),
      likelyMisclicks: fatal === undefined ? [] : likelyMisclickReasonsOf(fatal, record.actionEvaluations) };
    SESSION_GAME_RESULTS.set(record, result);
  }
  return result;
}

// Files `records` under their results a slice at a time, so the summary that
// reads them all finds them filed: 22 ms in one piece for 1,950 games, once
// per page load. reportResult starts it for the game's board type while the
// reports worker judges the game; the summary files whatever is left. False
// once `isCurrent` stops it.
async function fileSessionGameResults(records, isCurrent = () => true) {
  for (const record of records) {
    sessionGameResult(record);
    await yieldAnalysisPresentation();
    if (!isCurrent()) return false;
  }
  return true;
}

// How `records` split over the tree: games per result kind and losses per
// likely-misclick reason.
function sessionResultCounts(records) {
  const results = {};
  const likelyMisclicks = {};
  for (const record of records) {
    const result = sessionGameResult(record);
    results[result.kind] = (results[result.kind] || 0) + 1;
    for (const reason of result.likelyMisclicks) likelyMisclicks[reason] = (likelyMisclicks[reason] || 0) + 1;
  }
  return { results, likelyMisclicks };
}

function resultNodeKinds(node) {
  return node.children ? node.children.flatMap(resultNodeKinds) : [node.kind];
}

// The tree's rows in display order: { depth (1 for won and lost), label,
// kinds (the result kinds the row sums), leaf }. Won and lost
// always show; a deeper row shows when one of its kinds occurred. A counted
// kind outside the tree would drop games from the table, so it throws.
function sessionResultLines(rows) {
  const occurred = new Set(rows.flatMap((row) => Object.keys(row.results)));
  const lines = [];
  const visit = (node, depth) => {
    const kinds = resultNodeKinds(node);
    if (depth > 1 && !kinds.some((kind) => occurred.has(kind))) return;
    lines.push({ depth, label: node.label, kinds, leaf: !node.children });
    if (node.children) node.children.forEach((child) => visit(child, depth + 1));
  };
  SESSION_RESULT_TREE.forEach((node) => visit(node, 1));
  const treeKinds = new Set(SESSION_RESULT_TREE.flatMap(resultNodeKinds));
  const missing = [...occurred].filter((kind) => !treeKinds.has(kind));
  if (missing.length > 0) throw new Error('session results tree has no row for result kind ' + missing.join(', '));
  return lines;
}

// Hierarchical partition groups for the Option A spanning grid and 3-band
// proportional strip. Returns one entry per Level-1 outcome (won, lost, and
// abandoned when tracked), each carrying its session/lifetime totals and its
// occurred Level-2 families and Level-3 leaves. Throws on any unmapped kind.
function sessionResultGroups(finishedResults, lifetimeResults, abandoned) {
  const treeKinds = new Set(SESSION_RESULT_TREE.flatMap(resultNodeKinds));
  for (const counts of [finishedResults, lifetimeResults]) {
    const missing = Object.keys(counts).filter((kind) => !treeKinds.has(kind));
    if (missing.length > 0) throw new Error('session results tree has no row for result kind ' + missing.join(', '));
  }
  if (abandoned !== null) {
    const abKinds = new Set(resultNodeKinds(ABANDONED_RESULT_TREE));
    for (const counts of [abandoned.sessionKinds, abandoned.lifetimeKinds]) {
      const missing = Object.keys(counts).filter((kind) => !abKinds.has(kind));
      if (missing.length > 0) throw new Error('abandoned results tree has no row for kind ' + missing.join(', '));
    }
  }
  const sumKinds = (counts, kinds) => kinds.reduce((sum, kind) => sum + (counts[kind] || 0), 0);
  const buildOutcome = (root, sessionCounts, lifetimeCounts) => {
    const rootKinds = resultNodeKinds(root);
    const session = sumKinds(sessionCounts, rootKinds);
    const lifetime = sumKinds(lifetimeCounts, rootKinds);
    const families = [];
    for (const family of root.children) {
      const fKinds = resultNodeKinds(family);
      const fSession = sumKinds(sessionCounts, fKinds);
      if (fSession === 0) continue;
      const fLifetime = sumKinds(lifetimeCounts, fKinds);
      if (!family.children) {
        families.push({
          label: family.label,
          shade: family.shade,
          session: fSession,
          lifetime: fLifetime,
          kinds: fKinds,
          leaf: true,
          leaves: [{ kind: family.kind, label: null, session: fSession, lifetime: fLifetime }],
        });
      } else {
        const leaves = [];
        for (const leaf of family.children) {
          const lSession = sessionCounts[leaf.kind] || 0;
          if (lSession === 0) continue;
          leaves.push({
            kind: leaf.kind,
            label: leaf.label,
            session: lSession,
            lifetime: lifetimeCounts[leaf.kind] || 0,
          });
        }
        families.push({
          label: family.label,
          shade: family.shade,
          session: fSession,
          lifetime: fLifetime,
          kinds: fKinds,
          leaf: false,
          leaves,
        });
      }
    }
    return { id: root.id, label: root.label, session, lifetime, families };
  };
  const outcomes = SESSION_RESULT_TREE.map((root) => buildOutcome(root, finishedResults, lifetimeResults));
  if (abandoned !== null) {
    outcomes.push(buildOutcome(ABANDONED_RESULT_TREE, abandoned.sessionKinds, abandoned.lifetimeKinds));
  }
  return outcomes;
}

// Abandoned boards across every board type in one pass (play-limits.js):
// restarted (split by opening progress when safeRevealed was recorded),
// cut off by trial end, or page closed in play. recordedFrom is the earliest
// start among spans with an ending field, or null before any.
function sessionAbandonedByKey(spans, keyOf, from, to, nowMs) {
  let recordedFrom = null;
  const byKey = {};
  for (const span of spans) {
    if (!Object.hasOwn(span, 'ending')) continue;
    if (recordedFrom === null || span.startedAt < recordedFrom) recordedFrom = span.startedAt;
    const abandonedAt = playSpanAbandonedAt(span, nowMs);
    if (abandonedAt === null || abandonedAt > to) continue;
    const key = keyOf(span);
    const kind = playSpanAbandonedKind(span, nowMs);
    let entry = byKey[key];
    if (entry === undefined) {
      entry = { session: 0, lifetime: 0, sessionKinds: {}, lifetimeKinds: {}, generator: span.generator };
      byKey[key] = entry;
    }
    entry.lifetime++;
    entry.lifetimeKinds[kind] = (entry.lifetimeKinds[kind] || 0) + 1;
    if (abandonedAt >= from) {
      entry.session++;
      entry.sessionKinds[kind] = (entry.sessionKinds[kind] || 0) + 1;
      if (span.generator !== undefined) entry.generator = span.generator;
    }
  }
  return { recordedFrom, byKey };
}

// Abandoned boards of one board type (creator request 2026-10-20), now also
// carrying per-kind breakdowns for the spanning partition tree.
function sessionAbandonedCounts(spans, typeKey, keyOf, from, to, nowMs) {
  const { recordedFrom, byKey } = sessionAbandonedByKey(spans, keyOf, from, to, nowMs);
  const entry = byKey[typeKey];
  return {
    session: entry ? entry.session : 0,
    lifetime: entry ? entry.lifetime : 0,
    sessionKinds: entry ? entry.sessionKinds : {},
    lifetimeKinds: entry ? entry.lifetimeKinds : {},
    recordedFrom,
  };
}

//-------SESSION SUMMARY: DISPLAY-------

// The session summary, ranks won, and game data share this setting; rebuild
// only their own content so selecting a window never resets the board or
// replay.
function setSessionDefinition(value) {
  settings.sessionDefinition = value;
  saveSettings();
  for (const view of document.querySelectorAll('[data-session-scope-view]')) view.dispatchEvent(new Event('session-scope-change'));
}

// The page's only session picker, in the settings row at the page foot
// (creator request 2026-10-20). The session summary, ranks won, and game data
// only say "session".
function initSessionScopeSelect() {
  const select = document.getElementById('session-definition-select');
  select.title = 'The one page-wide session: the session summary, ranks won in session, and game data’s session comparisons all use this wall-clock window. “today” starts at local midnight; it is not the last 24 hours.';
  select.replaceChildren(...SessionScope.choices.map((choice) => new Option(choice.label, choice.id)));
  select.value = settings.sessionDefinition;
  select.disabled = false;
  select.addEventListener('change', () => setSessionDefinition(select.value));
}

// The board of a board key ("30x16/99") or history key ("30x16/99@standard").
function boardOfKey(key) {
  const [size, mines] = key.split('@')[0].split('/');
  const [width, height] = size.split('x').map(Number);
  return { width, height, mines: Number(mines) };
}

// A type's board, then its variant: the play mode unless it is the default
// Standard, the generator (a record's, absent for the default) unless it is
// the default, and no-mark when every game counted had no flag. The variant
// has its own column, so variants line up and the usual case shows the board
// alone.
function sessionSummaryTypeParts(key, generator, noMark) {
  const modeId = key.split('@')[1].split('+')[0];
  return { board: boardDisplayLabelOf(boardOfKey(key)),
    variant: [modeId === 'standard' ? null : playModeLabel(modeId),
      generator === undefined ? null : BoardGenerators.displayLabel(generator),
      noMark ? 'no-mark' : null]
      .filter((part) => part !== null).join(' · ') };
}

// The history the session summary counts. A no-mark win narrows its own
// history key to no-mark games, so that row's counts and lifetime rank
// match the no-mark lists. Every other board type stays whole.
function noMarkSessionHistory(record) {
  if (!record || record.outcome !== 'win' || !isMarkless(record)) return history;
  const narrowed = {};
  for (const [key, records] of Object.entries(history)) {
    narrowed[key] = records.includes(record) ? records.filter(isMarkless) : records;
  }
  return narrowed;
}

// `record` is the game just finished, whose best-time chip says "this"
// when `markCurrent` is set. `noMark` narrows that game's history key to
// no-mark games; a loss leaves it off, so the shared session stays.
// `boardRecord` is the game the result describes: a loss just finished, whose
// summary is its board's latest win, or else `record` itself. The results
// tree marks that game's rows "this".
function buildSessionSummary(record, referenceMs, markCurrent = true, noMark = false, boardRecord = record) {
  const box = document.createElement('div');
  box.className = 'rank-list session-summary';
  box.dataset.sessionScopeView = '';
  box.addEventListener('session-scope-change', () => {
    replacePostGameBlock('summary', box, buildSessionSummary(record, referenceMs, markCurrent, noMark, boardRecord));
  });
  const choice = SessionScope.choices.find((c) => c.id === settings.sessionDefinition);
  const { from, to } = SessionScope.bounds(settings.sessionDefinition, referenceMs);
  const sessionHistory = noMark ? noMarkSessionHistory(record) : history;
  const typeKey = Object.keys(sessionHistory).find((key) => sessionHistory[key].includes(record));
  const typeParts = sessionSummaryTypeParts(typeKey, record.generator, sessionHistory[typeKey].every(isMarkless));
  const typeLabel = typeParts.variant === '' ? typeParts.board : typeParts.board + ' · ' + typeParts.variant;
  const nowMs = Date.now();
  const abandonedAll = sessionAbandonedByKey(playSpans.values(), playSpanKeyOf, from, to, nowMs);
  // Whether an abandoned board had a flag is not recorded, so a narrowed
  // no-mark key counts finished no-mark games alone.
  const abandonedForRows = abandonedAll.recordedFrom === null ? null
    : { ...abandonedAll, skipKeys: sessionHistory === history ? null : new Set([typeKey]) };
  const body = resultTableOpener(box, 'sessionSummary', 'session', [
    'Games started, wins, and win rate for every board type played in the session (' + choice.label
      + ', the one page-wide session chosen in the settings row at the foot of the page). A board type is one size, mine count, mode, and generator; the mode is named only when it is not Standard, the generator only when it is not the default. When abandoned boards are recorded, started includes abandoned boards and win rate is wins divided by started; an abandoned column appears whenever any row has one.',
    'Best is the session’s fastest win of that type. Its lifetime rank compares it with every win of that type so far; among equal times the earlier finish ranks first.',
    'A row marked no-mark counts only finished games with no flags placed, since whether an abandoned board had a flag is not recorded. Its best time’s lifetime rank is among that board type’s no-mark wins.',
    'Mean time, mean 3BV/s, and mean IOE average the session’s wins of that type, each over the wins that measured it, as game data defines them; for the board just played they are the session baseline for its time, 3BV/s, and IOE.',
    ...(settings.shownThings.sessionEndings ? [
      'The breakdown below covers the session’s ' + typeLabel + ' games alone, the board type of the game shown, reading left to right from outcome (won, lost, abandoned) through worst offense or abandonment reason to specific type.',
      'The proportional strip above the table shows the exact same three levels across 100% of games started. Every row in the table is one leaf, so the games and session columns sum to 100%, with each gauge carrying a vertical reference marker at that leaf’s lifetime share.',
      'Lifetime is each row’s share of every ' + typeLabel + ' game you have played up to the game shown (from 2026-08-20 04:34 UTC onward, when losses began recording), for comparison with the session. Categories with zero games in this session are omitted below the top level.',
      'Abandoned is a board that went into play and never finished: restarted (split by whether under a tenth of safe squares were open when saved), cut off by its trial’s end, or still in play when its page closed. Boards record how they left play since 2026-10-20 and opening progress since 2026-11-25.',
      'A guess is a click on a square that might hold a mine, after the first click; its risk is the risk under the active rules, so a guess Guardian Angel made safe risked nothing. A guess is riskier than necessary when another square had a lower risk. Its one-move life is its chance of surviving it and then the safest next square, over every number it could show; the best one-move choice has the highest. Games saved before 2026-11-02 have no exact one-move lives, so their lowest-risk guesses show as one-move choices not measured. The opening lasts until a tenth of the board’s safe squares are open. A proof named is the easiest one that worked: counting single numbers, comparing overlapping numbers, or only whole-board reasoning.',
      'A loss files under its fatal click, unless the game survived a worse guess earlier: then it is “survived it, died later” under that guess. “Guesses not measured” is a win with no guess record: one from before guesses were measured, an Angelic game, or one from before 2026-11-02 whose odds were then too large to compute.',
      'Likely misclicks sit below the partition because they recount losses already filed above, never adding to the total.',
    ] : []),
  ]);
  attachResultHideMenu(box, 'shownThings.sessionSummary');
  const rows = sessionSummaryRows(sessionHistory, from, to, Object.values(DIFFICULTIES).map(boardKeyOf), abandonedForRows);
  if (rows.length === 0) {
    const none = document.createElement('div');
    none.className = 'recent-placements-none';
    none.textContent = 'no games in session';
    body.appendChild(none);
    return box;
  }
  const grid = document.createElement('div');
  grid.className = 'session-summary-grid';
  const cell = (className, text) => {
    const node = document.createElement('span');
    node.className = className;
    node.textContent = text;
    return node;
  };
  const line = (className, cells) => {
    const node = document.createElement('div');
    node.className = 'rank-row ' + className;
    node.append(...cells);
    grid.appendChild(node);
  };
  const rate = (wins, denom) => Math.round(100 * wins / denom) + '%';
  const parts = rows.map((row) => sessionSummaryTypeParts(row.key, row.generator, row.noMark));
  const variants = parts.some((part) => part.variant !== '');
  const tracksAbandoned = rows.some((row) => row.abandoned !== null);
  const showAbandoned = rows.some((row) => row.abandoned !== null && row.abandoned > 0);
  const typeCells = (board, variant) => variants
    ? [cell('session-summary-type', board), cell('session-summary-type session-summary-variant', variant)]
    : [cell('session-summary-type', board)];
  const meanSpecs = SESSION_SUMMARY_MEANS.map((id) => GameData.metrics.find((m) => m.id === id));
  const colCount = (variants ? 2 : 1) + (showAbandoned ? 6 : 5) + meanSpecs.length;
  grid.style.gridTemplateColumns = 'repeat(' + colCount + ', auto)';
  const typeHead = cell('', 'board type');
  if (variants) typeHead.style.gridColumn = 'span 2';
  const heads = [tracksAbandoned ? 'started' : 'games', 'wins', ...(showAbandoned ? ['abandoned'] : []),
    'win rate', 'best', 'lifetime rank', ...meanSpecs.map((spec) => 'mean ' + spec.name)];
  line('session-summary-head', [typeHead, ...heads.map((text) => cell('', text))]);
  const rateCell = (wins, denom, complete) => {
    const node = cell('session-summary-number', complete ? rate(wins, denom) : '\u2014');
    if (!complete) node.title = 'Losses were not recorded before 2026-08-20 04:34 UTC';
    return node;
  };
  rows.forEach((row, index) => {
    const rank = cell('session-summary-rank-cell', '');
    let best = cell('session-summary-number', '');
    if (row.best !== null) {
      const chip = cell('session-summary-rank', ordinal(row.best.rank));
      applyRankHighlight(chip, row.best.rank, row.best.total);
      if (markCurrent && row.best.record === record) {
        chip.classList.add('session-summary-current');
        chip.appendChild(cell('recent-current-label', ' this'));
      }
      rank.append(chip, ' of ' + row.best.total);
      best = cell('session-summary-number' + (isMarkless(row.best.record) ? ' markless-time' : ''),
        (row.best.record.timeMs / 1000).toFixed(3) + 's');
    }
    line('session-summary-row', [
      ...typeCells(parts[index].board, parts[index].variant),
      cell('session-summary-number', String(row.started)),
      cell('session-summary-number', String(row.wins)),
      ...(showAbandoned ? [cell('session-summary-number', row.abandoned === null ? '' : String(row.abandoned))] : []),
      rateCell(row.wins, row.started, row.lossesRecorded),
      best, rank,
      ...meanSpecs.map((spec) => cell('session-summary-number', row.means[spec.id] === null ? '' : spec.format(row.means[spec.id].value))),
    ]);
  });
  if (rows.length > 1) {
    const started = rows.reduce((sum, row) => sum + row.started, 0);
    const wins = rows.reduce((sum, row) => sum + row.wins, 0);
    const abandonedTotal = rows.reduce((sum, row) => sum + (row.abandoned || 0), 0);
    const allLossesRecorded = rows.every((row) => row.lossesRecorded);
    line('session-summary-total', [
      ...typeCells('all', ''),
      cell('session-summary-number', String(started)),
      cell('session-summary-number', String(wins)),
      ...(showAbandoned ? [cell('session-summary-number', String(abandonedTotal))] : []),
      rateCell(wins, started, allLossesRecorded),
      cell('', ''), cell('', ''),
      ...meanSpecs.map(() => cell('', '')),
    ]);
  }
  body.appendChild(grid);
  if (settings.shownThings.sessionEndings) {
    const lifetimeRecords = lossRecordedRecords(sessionHistory[typeKey].filter((r) => r.endedAt <= to));
    const entry = sessionHistory === history && abandonedAll.recordedFrom !== null
      ? (abandonedAll.byKey[typeKey] || { session: 0, lifetime: 0, sessionKinds: {}, lifetimeKinds: {} })
      : null;
    const endings = buildSessionSummaryResults(rows.find((row) => row.key === typeKey), typeLabel, boardRecord,
      lifetimeRecords, entry);
    attachResultHideMenu(endings, 'shownThings.sessionEndings');
    body.appendChild(endings);
  }
  return box;
}

// The session results of the shown game's board type alone (creator request
// 2026-10-20; redesigned as Option A spanning partition grid + 3-band strip
// 2026-11-25): one 100% partition of all games started, reading left to right
// across outcome (won / lost / abandoned), worst offense or abandonment
// reason, and specific type. Every table row is one leaf so right-hand counts
// and session shares sum strictly to 100%; inline bullet gauges show each
// leaf's session share beside a vertical marker at its lifetime share.
// Likely-misclick overlays sit detached below the partition because they
// recount losses already filed above.
function buildSessionSummaryResults(typeRow, typeLabel, thisGame, lifetimeRecords, abandoned) {
  const sessionAbandoned = abandoned === null ? 0 : abandoned.session;
  const finished = typeRow === undefined ? { games: 0, records: [], results: {}, likelyMisclicks: {} } : typeRow;
  if (finished.games === 0 && sessionAbandoned === 0) {
    const none = document.createElement('div');
    none.className = 'session-summary-results recent-placements-none';
    none.textContent = 'no ' + typeLabel + ' games in session';
    return none;
  }
  const games = finished.games + sessionAbandoned;
  const lifetimeGames = lifetimeRecords.length + (abandoned === null ? 0 : abandoned.lifetime);
  const lifetime = sessionResultCounts(lifetimeRecords);
  const outcomes = sessionResultGroups(finished.results, lifetime.results, abandoned);
  const lostOutcome = outcomes.find((o) => o.id === 'lost');
  const reasons = Object.keys(LIKELY_MISCLICK_REASON_LABELS)
    .filter((reason) => finished.likelyMisclicks[reason] !== undefined);
  const thisResult = finished.records.includes(thisGame) ? sessionGameResult(thisGame) : null;

  // A share that rounds to 0% still names a game, so it reads "<1%".
  const shareText = (count, total) => {
    if (total === 0) return '\u2014';
    const percent = Math.round(100 * count / total);
    return count > 0 && percent === 0 ? '<1%' : percent + '%';
  };
  const exactPct = (count, total) => (total > 0 ? 100 * count / total : 0);
  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const makeLeafLabel = (text, isThis) => {
    const wrap = el('span', 'session-leaf-label');
    wrap.appendChild(el('span', 'session-leaf-text', text));
    if (isThis) wrap.appendChild(el('span', 'recent-current-label', 'this'));
    return wrap;
  };
  const makeSpanStats = (className, count, lifeCount) => {
    const stat = el('div', className);
    stat.append(
      el('strong', '', String(count)),
      document.createTextNode(' \u00b7 '),
      el('strong', '', shareText(count, games)),
      document.createTextNode(' '),
      el('span', 'session-life-inline', '(life ' + shareText(lifeCount, lifetimeGames) + ')'),
    );
    return stat;
  };
  const makeShareGauge = (outcomeId, count, lifeCount) => {
    const wrap = el('span', 'session-share-cell');
    const track = el('span', 'session-bar-track');
    track.title = 'Session ' + shareText(count, games) + ', lifetime ' + shareText(lifeCount, lifetimeGames);
    if (count > 0) {
      const fill = el('span', 'session-bar-fill cat-' + outcomeId);
      fill.style.width = exactPct(count, games) + '%';
      track.appendChild(fill);
    }
    if (lifetimeGames > 0) {
      const marker = el('span', 'session-bar-life');
      marker.style.left = Math.min(100, exactPct(lifeCount, lifetimeGames)) + '%';
      track.appendChild(marker);
    }
    wrap.append(track, el('span', 'session-bar-pct session-summary-number', shareText(count, games)));
    return wrap;
  };

  const wrap = el('div', 'session-summary-results');

  // Explicit root line naming the board type and exact 100% denominator.
  wrap.appendChild(el('div', 'session-results-root',
    typeLabel + ' \u2014 ' + games + (games === 1 ? ' game' : ' games') + (abandoned !== null ? ' started' : '')));

  // Three-band 100% proportional strip aligned directly over the 3-level table.
  const strip = el('div', 'session-results-strip');
  const band1 = el('div', 'session-strip-band session-strip-l1');
  const band2 = el('div', 'session-strip-band session-strip-l2');
  const band3 = el('div', 'session-strip-band session-strip-l3');
  const rowsByKey = new Map();
  const addRowKey = (key, tr) => {
    let list = rowsByKey.get(key);
    if (list === undefined) {
      list = [];
      rowsByKey.set(key, list);
    }
    list.push(tr);
  };
  const leafSegByKey = new Map();
  const bindHover = (seg, key) => {
    seg.addEventListener('mouseenter', () => {
      seg.classList.add('is-hot');
      const rows = rowsByKey.get(key);
      if (rows) rows.forEach((tr) => tr.classList.add('is-hot'));
    });
    seg.addEventListener('mouseleave', () => {
      seg.classList.remove('is-hot');
      const rows = rowsByKey.get(key);
      if (rows) rows.forEach((tr) => tr.classList.remove('is-hot'));
    });
  };

  outcomes.forEach((outcome) => {
    if (outcome.session === 0) return;
    const oKey = 'o:' + outcome.id;
    const pct1 = exactPct(outcome.session, games);
    const labelMinPct = outcome.id === 'abandoned' ? 14 : 9;
    const seg1 = el('div', 'session-strip-seg cat-' + outcome.id,
      pct1 >= labelMinPct ? outcome.label + ' ' + shareText(outcome.session, games)
        : pct1 >= 4 ? shareText(outcome.session, games) : '');
    seg1.style.flex = outcome.session + ' 0 0%';
    seg1.title = outcome.label + ' — ' + outcome.session + ' of ' + games
      + ' (' + shareText(outcome.session, games) + ', lifetime ' + shareText(outcome.lifetime, lifetimeGames) + ')';
    bindHover(seg1, oKey);
    band1.appendChild(seg1);

    outcome.families.forEach((family, fi) => {
      const fKey = oKey + ':f' + fi;
      const seg2 = el('div', 'session-strip-seg cat-' + outcome.id + '-s' + family.shade);
      seg2.style.flex = family.session + ' 0 0%';
      seg2.title = outcome.label + ' · ' + family.label + ' — ' + family.session + ' of ' + games
        + ' (' + shareText(family.session, games) + ', lifetime ' + shareText(family.lifetime, lifetimeGames) + ')';
      bindHover(seg2, fKey);
      band2.appendChild(seg2);

      family.leaves.forEach((leaf, li) => {
        const lKey = fKey + ':l' + li;
        const isThis = thisResult !== null && leaf.kind === thisResult.kind;
        const seg3 = el('div', 'session-strip-seg cat-' + outcome.id + '-s' + family.shade + (isThis ? ' is-this' : ''));
        seg3.style.flex = leaf.session + ' 0 0%';
        seg3.title = outcome.label + ' · ' + family.label + (leaf.label ? ' · ' + leaf.label : '')
          + ' — ' + leaf.session + ' of ' + games
          + ' (' + shareText(leaf.session, games) + ', lifetime ' + shareText(leaf.lifetime, lifetimeGames) + ')';
        bindHover(seg3, lKey);
        leafSegByKey.set(lKey, seg3);
        band3.appendChild(seg3);
      });
    });
  });
  strip.append(band1, band2, band3);
  wrap.appendChild(strip);

  // Left-to-right spanning partition table: one row per leaf.
  const table = el('table', 'session-results-table');
  const thead = document.createElement('thead');
  const headTr = document.createElement('tr');
  [...SESSION_RESULT_LEVELS, 'games', 'session', 'lifetime'].forEach((heading, idx) => {
    headTr.appendChild(el('th', idx >= 3 ? 'num' : '', heading));
  });
  thead.appendChild(headTr);
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  outcomes.forEach((outcome) => {
    const oKey = 'o:' + outcome.id;
    if (outcome.families.length === 0) {
      const tr = el('tr', 'session-results-row l1-end');
      const td1 = el('td', 'col-l1 cat-' + outcome.id + ' leaf-cell');
      td1.colSpan = 3;
      td1.appendChild(el('div', 'cell-head-l1', outcome.label));
      const tdCount = el('td', 'col-num leaf-cell session-summary-number', '0');
      const tdShare = el('td', 'col-num col-bar leaf-cell');
      tdShare.appendChild(makeShareGauge(outcome.id, 0, outcome.lifetime));
      const tdLife = el('td', 'col-num col-life leaf-cell', shareText(outcome.lifetime, lifetimeGames));
      tr.append(td1, tdCount, tdShare, tdLife);
      tbody.appendChild(tr);
      return;
    }

    const totalLeaves = outcome.families.reduce((sum, family) => sum + family.leaves.length, 0);
    let outcomeRow = 0;
    outcome.families.forEach((family, fi) => {
      const fKey = oKey + ':f' + fi;
      family.leaves.forEach((leaf, li) => {
        const lKey = fKey + ':l' + li;
        outcomeRow++;
        const isL1End = outcomeRow === totalLeaves;
        const isL2End = li === family.leaves.length - 1;
        const isThis = thisResult !== null && leaf.kind === thisResult.kind;
        const tr = el('tr', 'session-results-row'
          + (isL1End ? ' l1-end' : isL2End ? ' l2-end' : '')
          + (isThis ? ' me' : ''));
        addRowKey(oKey, tr);
        addRowKey(fKey, tr);
        addRowKey(lKey, tr);
        tr.addEventListener('mouseenter', () => {
          tr.classList.add('is-hot');
          const seg = leafSegByKey.get(lKey);
          if (seg) seg.classList.add('is-hot');
        });
        tr.addEventListener('mouseleave', () => {
          tr.classList.remove('is-hot');
          const seg = leafSegByKey.get(lKey);
          if (seg) seg.classList.remove('is-hot');
        });

        if (outcomeRow === 1) {
          const td1 = el('td', 'col-l1 cat-' + outcome.id);
          td1.rowSpan = totalLeaves;
          td1.append(
            el('div', 'cell-head-l1', outcome.label),
            makeSpanStats('cell-stat-l1', outcome.session, outcome.lifetime),
          );
          tr.appendChild(td1);
        }
        if (li === 0) {
          const isLastFamily = fi === outcome.families.length - 1;
          if (family.leaf) {
            const td2 = el('td', 'col-l2 leaf-cell' + (isLastFamily ? ' g-end' : ''));
            td2.colSpan = 2;
            td2.appendChild(makeLeafLabel(family.label, isThis));
            tr.appendChild(td2);
          } else {
            const td2 = el('td', 'col-l2' + (isLastFamily ? ' g-end' : ''));
            td2.rowSpan = family.leaves.length;
            td2.append(
              el('div', 'cell-head-l2', family.label),
              makeSpanStats('cell-stat-l2', family.session, family.lifetime),
            );
            tr.appendChild(td2);
          }
        }
        if (!family.leaf) {
          const td3 = el('td', 'col-l3 leaf-cell');
          td3.appendChild(makeLeafLabel(leaf.label, isThis));
          tr.appendChild(td3);
        }
        const tdCount = el('td', 'col-num leaf-cell session-summary-number', String(leaf.session));
        const tdShare = el('td', 'col-num col-bar leaf-cell');
        tdShare.appendChild(makeShareGauge(outcome.id, leaf.session, leaf.lifetime));
        const tdLife = el('td', 'col-num col-life leaf-cell', shareText(leaf.lifetime, lifetimeGames));
        tr.append(tdCount, tdShare, tdLife);
        tbody.appendChild(tr);
      });
    });
  });
  table.appendChild(tbody);

  const tfoot = document.createElement('tfoot');
  const footTr = el('tr', 'session-results-total');
  const footLabel = el('td', '', 'total');
  footLabel.colSpan = 3;
  footTr.append(
    footLabel,
    el('td', 'col-num session-summary-number', String(games)),
    el('td', 'col-num session-summary-number', '100%'),
    el('td', 'col-num', ''),
  );
  tfoot.appendChild(footTr);
  table.appendChild(tfoot);
  wrap.appendChild(table);

  // Detached likely-misclick block: non-additive subset of losses, never in
  // the partition's columns.
  if (reasons.length > 0) {
    const lostCount = lostOutcome.session;
    const overlays = el('div', 'session-results-overlays');
    overlays.appendChild(el('div', 'session-overlays-head',
      'likely misclicks (subset of the ' + lostCount + (lostCount === 1 ? ' loss' : ' losses') + ', already counted above)'));
    const denomWord = abandoned !== null ? 'started' : 'games';
    for (const reason of reasons) {
      const count = finished.likelyMisclicks[reason];
      const lifeCount = lifetime.likelyMisclicks[reason] || 0;
      const isThis = thisResult !== null && thisResult.likelyMisclicks.includes(reason);
      const row = el('div', 'session-overlay-row' + (isThis ? ' me' : ''));
      const label = el('span', 'session-overlay-label');
      label.appendChild(makeLeafLabel(LIKELY_MISCLICK_REASON_LABELS[reason], isThis));
      const nums = el('span', 'session-overlay-nums');
      nums.append(
        el('strong', 'session-summary-number', String(count)),
        document.createTextNode(' (' + shareText(count, lostCount) + ' of losses \u00b7 '
          + shareText(count, games) + ' of ' + denomWord + ' \u00b7 lifetime ' + shareText(lifeCount, lifetimeGames) + ')'),
      );
      row.append(label, nums);
      overlays.appendChild(row);
    }
    wrap.appendChild(overlays);
  }

  return wrap;
}

//-------RANK LISTS (the 11-row ranked table)-------

// Visible slice of a ranked list, always the full 11 rows when the list has
// them (a constant row count keeps a chart's height stable across re-sorts,
// so reordering never reflows its neighbors). When my row sits within the
// top 11, the whole budget anchors at #1: the top 11 renders with my row in
// its true place. Otherwise the window centers on me — 5 above, 5 below —
// sliding upward when I'm near the bottom so the budget still fills.
function windowBounds(myIndex, length) {
  if (myIndex <= 10) return [0, Math.min(length, 11)];
  const end = Math.min(length, myIndex + 6);
  return [Math.max(0, end - 11), end];
}

// Every list renders its full 11-row window around the player's row (see
// windowBounds); a mediocre placement still shows its 5 neighbors above and
// below, at full opacity, since the placement itself is fresh information.
// The footer names the selected rank's full comparison pool and percentage,
// even when the end of a short list is visible. With `open`, the whole list
// is a button that calls it, its title the keyboard's way in.
function buildRankList(headingText, rowCount, myIndex, gridClass, buildRowCells, help, open) {
  const list = document.createElement('div');
  list.className = 'rank-list';
  if (headingText !== null) {
    const heading = document.createElement('h4');
    if (open) heading.appendChild(scoreListOpenerTitle(headingText, help));
    else if (help) heading.appendChild(chartHelpButton(help, headingText));
    else heading.textContent = headingText;
    list.appendChild(heading);
  }
  if (open) {
    list.classList.add('opens-list');
    list.addEventListener('click', () => open());
  }
  const grid = document.createElement('div');
  grid.className = gridClass;
  const [start, end] = windowBounds(myIndex, rowCount);
  let standing;
  for (let i = start; i < end; i++) {
    const row = document.createElement('div');
    row.className = i === myIndex ? 'rank-row me' : 'rank-row';
    if (i === myIndex) standing = applyRankHighlight(row, i + 1, rowCount);
    for (const [cls, text, title] of buildRowCells(i)) {
      const cell = document.createElement('span');
      cell.className = cls;
      cell.textContent = text;
      if (title !== undefined) cell.title = title;
      row.appendChild(cell);
    }
    grid.appendChild(row);
  }
  list.appendChild(grid);
  // Keep one footer line in history views too, so clearing a selection
  // does not move the next row of tables.
  const total = document.createElement('div');
  total.className = 'rank-total';
  if (standing) {
    total.classList.add('rank-standing');
    const count = document.createElement('span');
    count.className = 'rank-standing-count';
    count.textContent = '#' + (myIndex + 1) + ' of ' + rowCount.toLocaleString();
    const percentage = document.createElement('span');
    percentage.className = 'rank-standing-label';
    percentage.textContent = standing.label;
    total.append(count, percentage);
  } else {
    total.textContent = end < rowCount ? rowCount + ' total' : '\u00a0';
  }
  list.appendChild(total);
  return list;
}

//-------STREAK RANKINGS: COMPUTATION-------

// The streak tables, shared with ranks won: each joins slack + 1 adjacent
// win runs, so it may hold `slack` losses; `setting` is its display switch.
const STREAK_TABLES = [
  { label: 'streak', setting: 'streak', slack: 0 },
  { label: 'near-streak', setting: 'nearStreak', slack: 1 },
  { label: 'near-near-streak', setting: 'nearNearStreak', slack: 2 },
];

function streakRuns(records) {
  const runs = [{ len: 0, end: null }];
  for (const record of records) {
    if (!lossesRecordedFor(record)) continue;
    if (record.outcome === 'win') {
      const run = runs[runs.length - 1];
      run.len++;
      run.end = record.endedAt;
    } else runs.push({ len: 0, end: null });
  }
  return runs;
}

function streakTableHelp(slack, noMark) {
  const rule = slack === 0
    ? 'Longest runs of consecutive wins with no intervening loss.'
    : 'Longest runs of wins spanning at most ' + slack + (slack === 1 ? ' intervening loss.' : ' intervening losses.');
  return [
    rule + ' Ties rank earlier finish first.'
      + (noMark ? ' Counts only finished no-mark games (no flags placed).' : ''),
    'Counts games from 2026-08-20 04:34 UTC onward, when losses began recording (earlier wins stay in solve-time lists).',
  ];
}

function rankedStreaks(runs, slack) {
  const span = Math.min(slack + 1, runs.length);
  const cores = [];
  for (let i = 0; i + span <= runs.length; i++) {
    let a = -1, b = -1, len = 0;
    for (let j = i; j < i + span; j++) {
      if (runs[j].len === 0) continue;
      if (a === -1) a = j;
      b = j;
      len += runs[j].len;
    }
    if (a === -1) continue;
    // Fixed-width windows advance both endpoints monotonically. Only the
    // last core can contain this one, or be contained by it.
    if (cores.length && cores[cores.length - 1].a === a) cores.pop();
    if (cores.length && cores[cores.length - 1].b >= b) continue;
    cores.push({ a, b, len });
  }
  // The first to reach a length holds its rank; an equal streak ranks after it.
  return cores.map(({ b, len }) => ({
    len, end: runs[b].end, current: b === runs.length - 1,
  })).sort((a, b) => b.len - a.len || a.end - b.end);
}

//-------STREAK RANKINGS: COMPUTATION END-------

//-------WIN-RATE RANKINGS: COMPUTATION-------

// Highest win rate over non-overlapping stretches of N consecutive finished
// games (no time-gap break; abandoned boards excluded). Each length is an
// independent leaderboard: a 100-game stretch can qualify for the 100-game
// table while its non-overlapping 10-game subsections qualify for the 10-game
// table, but within any one table no game is counted twice.
const WIN_RATE_TABLES = [
  { length: 10, label: '10-game win rate', setting: 'winRate10' },
  { length: 20, label: '20-game win rate', setting: 'winRate20' },
  { length: 50, label: '50-game win rate', setting: 'winRate50' },
  { length: 100, label: '100-game win rate', setting: 'winRate100' },
  { length: 250, label: '250-game win rate', setting: 'winRate250' },
  { length: 500, label: '500-game win rate', setting: 'winRate500' },
];

function chronologicalRecords(records) {
  for (let i = 1; i < records.length; i++) {
    if (records[i].endedAt < records[i - 1].endedAt) {
      return records.slice().sort((a, b) => a.endedAt - b.endedAt);
    }
  }
  return records;
}

// Greedy best-first non-overlapping selection: bucket every contiguous
// length-game window by its integer win count using a flat typed-array
// counting sort (ascending start index = earliest finish first), then pick
// from highest win count down, skipping any window that overlaps an
// already-picked one. Two length-game windows starting at i and j overlap iff
// |i - j| < length, checked in O(log N) via a Fenwick tree over picked starts.
function rankedWinRateWindows(records, length) {
  const ordered = chronologicalRecords(lossRecordedRecords(records));
  const n = ordered.length;
  if (length <= 0 || n < length) return [];
  const maxStart = n - length;
  const count = maxStart + 1;
  const winsAt = new Int32Array(count);
  const bucketCounts = new Int32Array(length + 1);
  let wins = 0;
  for (let i = 0; i < length; i++) {
    if (ordered[i].outcome === 'win') wins++;
  }
  winsAt[0] = wins;
  bucketCounts[wins]++;
  for (let i = 1; i <= maxStart; i++) {
    if (ordered[i - 1].outcome === 'win') wins--;
    if (ordered[i + length - 1].outcome === 'win') wins++;
    winsAt[i] = wins;
    bucketCounts[wins]++;
  }
  const offsets = new Int32Array(length + 1);
  let pos = 0;
  for (let w = length; w >= 0; w--) {
    offsets[w] = pos;
    pos += bucketCounts[w];
  }
  const order = new Int32Array(count);
  for (let i = 0; i <= maxStart; i++) {
    order[offsets[winsAt[i]]++] = i;
  }
  const bitLen = maxStart + 2;
  const bit = new Int32Array(bitLen);
  const selected = [];
  for (let k = 0; k < count; k++) {
    const start = order[k];
    const hi = start + length - 1 <= maxStart ? start + length - 1 : maxStart;
    let sum = 0;
    for (let x = hi + 1; x > 0; x -= x & -x) sum += bit[x];
    const lo = start - length + 1;
    if (lo > 0) {
      for (let x = lo; x > 0; x -= x & -x) sum -= bit[x];
    }
    if (sum > 0) continue;
    for (let x = start + 1; x < bitLen; x += x & -x) bit[x]++;
    const endIndex = start + length - 1;
    selected.push({
      wins: winsAt[start],
      length,
      start: ordered[start].endedAt,
      end: ordered[endIndex].endedAt,
      current: endIndex === n - 1,
    });
  }
  return selected;
}

// Exact win percentage for a fixed-length window: integer arithmetic avoids
// binary float drift, showing whole % for 10/20/50/100 and 1 decimal for 250/500.
function formatWinRate(wins, length) {
  if (100 % length === 0) return (wins * (100 / length)) + '%';
  if (1000 % length === 0) {
    const tenths = wins * (1000 / length);
    return Math.floor(tenths / 10) + '.' + (tenths % 10) + '%';
  }
  return ((100 * wins) / length).toFixed(1) + '%';
}

// Signed single-game win-rate delta in percentage points (no trailing "%"),
// using the same exact integer precision as formatWinRate.
function formatWinRateDelta(deltaWins, length) {
  if (deltaWins === null) return '\u2014';
  if (deltaWins === 0) return '0';
  const sign = deltaWins > 0 ? '+' : '\u2212';
  return sign + formatWinRate(Math.abs(deltaWins), length).replace(/%$/, '');
}

function winRateTableHelp(length, noMark) {
  return [
    'Highest win rate over any ' + length + ' consecutive finished games of this board, mode, and generator (abandoned boards do not count).',
    'Picks the highest non-overlapping ' + length + '-game stretches first so no game is counted twice in this table; ties rank earlier finish first.'
      + (noMark ? ' Counts only finished no-mark games (no flags placed).' : ''),
    'Counts games from 2026-08-20 04:34 UTC onward, when losses began recording (earlier wins stay in solve-time lists).',
  ];
}

// Lossless run-length pruning of horizontal flats, plus exact min/max bucket
// envelopes when a multi-thousand-game session exceeds 320 vertices.
function compressWinRateSeries(rawWins, startX) {
  const len = rawWins.length;
  if (len === 0) return [];
  if (len === 1) return [[startX, rawWins[0]]];
  const pruned = [[startX, rawWins[0]]];
  for (let i = 1; i < len - 1; i++) {
    if (rawWins[i] !== rawWins[i - 1] || rawWins[i] !== rawWins[i + 1]) {
      pruned.push([startX + i, rawWins[i]]);
    }
  }
  pruned.push([startX + len - 1, rawWins[len - 1]]);
  if (pruned.length <= 320) return pruned;
  const buckets = 120;
  const out = [];
  for (let b = 0; b < buckets; b++) {
    const lo = Math.floor((b * len) / buckets);
    const hi = Math.floor(((b + 1) * len) / buckets) - 1;
    if (hi < lo) continue;
    let minIdx = lo;
    let maxIdx = lo;
    for (let i = lo + 1; i <= hi; i++) {
      if (rawWins[i] < rawWins[minIdx]) minIdx = i;
      if (rawWins[i] > rawWins[maxIdx]) maxIdx = i;
    }
    const indices = [lo, minIdx, maxIdx, hi].sort((a, c) => a - c);
    for (let j = 0; j < indices.length; j++) {
      if (j > 0 && indices[j] === indices[j - 1]) continue;
      out.push([startX + indices[j], rawWins[indices[j]]]);
    }
  }
  return out;
}

// Live standing and session trajectory for all six fixed-length win-rate
// windows (10 through 500 finished games) as of referenceMs. Every row shares
// one horizontal session timeline [globalStart .. n - 1] anchored at the game
// entering the session so even game 1 shows its direction.
function winRateStretchOverview(data) {
  const pool = lossRecordedRecords(data.referenceMs === undefined ? data.records
    : data.records.filter((record) => record.endedAt <= data.referenceMs));
  const ordered = chronologicalRecords(pool);
  const n = ordered.length;
  if (n < WIN_RATE_TABLES[0].length) return null;

  const pref = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) {
    pref[i + 1] = pref[i] + (ordered[i].outcome === 'win' ? 1 : 0);
  }
  const lifetimeRate = pref[n] / n;

  let sessionStart = n;
  for (let i = 0; i < n; i++) {
    if (ordered[i].endedAt >= data.sourceStartMs) { sessionStart = i; break; }
  }
  const sessionGames = n - sessionStart;
  const globalStart = sessionGames > 0 ? Math.max(0, sessionStart - 1) : n - 1;
  const totalSpan = (n - 1) - globalStart;

  const rows = [];
  // Longest available window first (500 → 10), matching lifetime-first order
  // across the app: broadest skill signal at row 1, zooming into shorter runs.
  for (const { length, label, setting } of WIN_RATE_TABLES.slice().reverse()) {
    if (n < length) continue;
    const ranked = rankedWinRateWindows(ordered, length);
    const total = ranked.length;
    const currentWins = pref[n] - pref[n - length];
    const prevWins = n > length ? pref[n - 1] - pref[n - 1 - length] : null;
    const deltaWins = prevWins === null ? null : currentWins - prevWins;
    const lastOutcome = ordered[n - 1].outcome;
    const droppedOutcome = n > length ? ordered[n - 1 - length].outcome : null;
    const currentStartAt = ordered[n - length].endedAt;
    const pickedIdx = ranked.findIndex((seg) => seg.current);
    const picked = pickedIdx !== -1;
    let rank;
    let tied = false;
    let belowAll = false;
    let overlapRank = null;
    let overlapWins = null;
    let overlapEnd = null;
    let freshGames = 0;
    let freshWins = 0;

    if (picked) {
      rank = pickedIdx + 1;
    } else {
      let higher = 0;
      let equal = 0;
      let latestEnd = -Infinity;
      for (let i = 0; i < total; i++) {
        const seg = ranked[i];
        if (seg.wins > currentWins) higher++;
        else if (seg.wins === currentWins) equal++;
        if (overlapRank === null && seg.end >= currentStartAt) {
          overlapRank = i + 1;
          overlapWins = seg.wins;
          overlapEnd = seg.end;
        }
        if (seg.end > latestEnd) latestEnd = seg.end;
      }
      if (higher === total) {
        rank = total + 1;
        belowAll = true;
      } else {
        // Earliest finish wins ties on win-rate tables, so a trailing stretch
        // matching an existing rate stands at the latest tied rank (matching
        // the table and ranks won in session rather than claiming #1 on a tie).
        rank = equal > 0 ? higher + equal : higher + 1;
        tied = equal > 0;
      }
      let latestEndIdx = n - 1;
      while (latestEndIdx >= 0 && ordered[latestEndIdx].endedAt !== latestEnd) latestEndIdx--;
      if (latestEndIdx >= 0) {
        freshGames = (n - 1) - latestEndIdx;
        freshWins = pref[n] - pref[latestEndIdx + 1];
      }
    }

    const bestWins = ranked[0].wins;
    const bestEnd = ranked[0].end;
    const worstWins = ranked[total - 1].wins;

    const seriesStart = Math.max(length - 1, globalStart);
    const rawLen = n - seriesStart;
    const rawWins = new Int32Array(rawLen);
    let minSeriesWins = length;
    let maxSeriesWins = 0;
    for (let i = 0; i < rawLen; i++) {
      const t = seriesStart + i;
      const w = pref[t + 1] - pref[t + 1 - length];
      rawWins[i] = w;
      if (w < minSeriesWins) minSeriesWins = w;
      if (w > maxSeriesWins) maxSeriesWins = w;
    }
    const points = compressWinRateSeries(rawWins, seriesStart - globalStart);

    let sessionBestRank = null;
    if (sessionGames > 0) {
      for (let i = 0; i < total; i++) {
        if (ranked[i].end >= data.sourceStartMs) {
          sessionBestRank = i + 1;
          break;
        }
      }
    }

    rows.push({
      length,
      label,
      setting,
      currentWins,
      prevWins,
      deltaWins,
      lastOutcome,
      droppedOutcome,
      total,
      picked,
      isThis: picked && Boolean(data.markCurrent),
      rank,
      tied,
      belowAll,
      bestWins,
      bestEnd,
      worstWins,
      overlapRank,
      overlapWins,
      overlapEnd,
      freshGames,
      freshWins,
      sessionBestRank,
      minSeriesWins,
      maxSeriesWins,
      points,
    });
  }
  return { sessionGames, totalSpan, lifetimeRate, rows };
}

//-------WIN-RATE RANKINGS: COMPUTATION END-------

//-------WIN-RATE STRETCHES: DISPLAY-------

const WIN_RATE_SPARK_WIDTH = 148;
const WIN_RATE_SPARK_HEIGHT = 26;
const WIN_RATE_SPARK_PAD_X = 4;
const WIN_RATE_SPARK_PAD_Y = 4.5;

function buildWinRateSparkline(row, overview, markCurrent) {
  const w = WIN_RATE_SPARK_WIDTH;
  const h = WIN_RATE_SPARK_HEIGHT;
  const padX = WIN_RATE_SPARK_PAD_X;
  const padY = WIN_RATE_SPARK_PAD_Y;
  const plotW = w - padX * 2;
  const plotH = h - padY * 2;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'win-rate-stretch-spark');
  svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
  svg.setAttribute('width', String(w));
  svg.setAttribute('height', String(h));
  svg.setAttribute('aria-hidden', 'true');

  const yMax = Math.max(row.bestWins, row.maxSeriesWins);
  const yMin = Math.min(row.worstWins, row.minSeriesWins);
  const xAt = (xOffset) => (overview.totalSpan > 0
    ? padX + (xOffset / overview.totalSpan) * plotW : padX + plotW);
  const yAt = (wins) => (yMax === yMin
    ? padY : padY + ((yMax - wins) / (yMax - yMin)) * plotH);

  const lineEl = (cls, x1, y1, x2, y2) => {
    const el = document.createElementNS(SVG_NS, 'line');
    el.setAttribute('class', cls);
    el.setAttribute('x1', x1.toFixed(1));
    el.setAttribute('y1', y1.toFixed(1));
    el.setAttribute('x2', x2.toFixed(1));
    el.setAttribute('y2', y2.toFixed(1));
    svg.appendChild(el);
  };
  lineEl('win-rate-spark-top', padX, padY, w - padX, padY);
  lineEl('win-rate-spark-floor', padX, h - padY, w - padX, h - padY);

  if (row.points.length >= 2) {
    const poly = document.createElementNS(SVG_NS, 'polyline');
    poly.setAttribute('class', 'win-rate-spark-line');
    poly.setAttribute('fill', 'none');
    poly.setAttribute('points', row.points
      .map(([xOff, wins]) => xAt(xOff).toFixed(1) + ',' + yAt(wins).toFixed(1)).join(' '));
    svg.appendChild(poly);
  }
  const last = row.points[row.points.length - 1];
  if (last !== undefined) {
    const dot = document.createElementNS(SVG_NS, 'circle');
    dot.setAttribute('class', markCurrent ? 'win-rate-spark-end win-rate-spark-this' : 'win-rate-spark-end');
    dot.setAttribute('cx', xAt(last[0]).toFixed(1));
    dot.setAttribute('cy', yAt(last[1]).toFixed(1));
    dot.setAttribute('r', markCurrent ? '2.8' : '2.2');
    svg.appendChild(dot);
  }
  return svg;
}

function buildWinRateStretches(record, modeRecords, referenceMs, markCurrent = true, noMarkTimeLabel = null,
    sessionReferenceMs = referenceMs) {
  const { label: chosenLabel } = SessionScope.choices.find((c) => c.id === settings.sessionDefinition);
  const sourceStartMs = SessionScope.bounds(settings.sessionDefinition, sessionReferenceMs).from;
  const title = noMarkTimeLabel ? 'current win rates \u00b7 no-mark' : 'current win rates';
  const box = document.createElement('div');
  box.className = 'rank-list win-rate-stretches';
  box.dataset.sessionScopeView = '';
  const body = resultTableOpener(box, 'winRateStretches', title, [
    'Your current win rate over the last 500, 250, 100, 50, 20, and 10 consecutive finished games of this board, mode, and generator (abandoned boards do not count), how many percentage points the latest finished game changed it, where each stands among all non-overlapping runs on its win-rate table, and how each moved across the session (' + chosenLabel + ', the one page-wide session chosen in the settings row at the foot of the page).',
    'Ranks use the table’s earlier-finish tie rule (light blue marks a rank locked by this game; hover a rank for lock/overlap details or how many fresh games have accumulated since the last locked run). Each series runs from entering the session through this game, scaled from the table’s lowest run (or session low) up to #1 on the right.',
    'Counts games from 2026-08-20 04:34 UTC onward, when losses began recording (earlier wins stay in solve-time lists).',
    ...(noMarkTimeLabel ? [
      'This win placed no flags, so every window and rank here counts only finished no-mark games of this same board, mode, and generator.',
    ] : []),
  ]);
  attachResultHideMenu(box, 'shownThings.winRateStretches');
  box.addEventListener('session-scope-change', () => {
    const next = buildWinRateStretches(record, modeRecords, referenceMs, markCurrent,
      noMarkTimeLabel, sessionReferenceMs);
    replacePostGameBlock('winRateStretches', box, next);
  });

  const records = modeRecords.map((r) => ({ outcome: r.outcome, endedAt: r.endedAt }));
  box.analysisReady = analysisTask('rankings', 'win-rate-stretches', {
    records, referenceMs, sourceStartMs, markCurrent,
  }).then((overview) => {
    if (overview === null || overview.rows.length === 0) return null;
    drawOverview(overview);
    if (box.isConnected) scheduleBoardLayout();
    return box;
  });
  box.analysisReady.catch(analysisFailure);

  function drawOverview(overview) {
    const grid = document.createElement('div');
    grid.className = 'win-rate-stretches-grid';
    const makeCell = (cls, text, tip) => {
      const span = document.createElement('span');
      span.className = cls;
      if (text !== undefined) span.textContent = text;
      if (tip !== undefined) span.title = tip;
      return span;
    };
    const makeRateHead = (cls, label) => {
      const span = makeCell(cls, label);
      const unit = document.createElement('span');
      unit.className = 'win-rate-unit';
      unit.textContent = ' (%)';
      span.appendChild(unit);
      return span;
    };
    const hasTenths = overview.rows.some((row) => 100 % row.length !== 0);
    const makeRateCell = (cls, wins, length, tip) => {
      const value = formatWinRate(wins, length).replace(/%$/, '');
      const pad = hasTenths && !value.includes('.') ? ' win-rate-int-pad' : '';
      return makeCell(cls + pad, value, tip);
    };
    const makeDeltaCell = (row) => {
      const text = formatWinRateDelta(row.deltaWins, row.length);
      const pad = hasTenths && !text.includes('.') ? ' win-rate-int-pad' : '';
      const dir = row.deltaWins > 0 ? ' win-rate-delta-up'
        : row.deltaWins < 0 ? ' win-rate-delta-down' : ' win-rate-delta-flat';
      const nowRate = formatWinRate(row.currentWins, row.length);
      let tip;
      if (row.deltaWins === null) {
        tip = 'First ' + row.length + '-game stretch (no earlier window to compare)';
      } else {
        const prevRate = formatWinRate(row.prevWins, row.length);
        const lastWord = row.lastOutcome === 'win' ? 'won' : 'lost';
        const dropWord = row.droppedOutcome === 'win' ? 'a win' : 'a loss';
        tip = row.deltaWins === 0
          ? 'Latest game ' + lastWord + ', replacing ' + dropWord + ' from ' + row.length + ' games ago (unchanged at ' + nowRate + ')'
          : 'Latest game ' + lastWord + ', replacing ' + dropWord + ' from ' + row.length + ' games ago (' + prevRate + ' \u2192 ' + nowRate + ')';
      }
      return makeCell('win-rate-delta-cell' + dir + pad, text, tip);
    };
    const head = document.createElement('div');
    head.className = 'rank-row win-rate-stretches-head';
    const rankHead = makeCell('win-rate-rank-head', 'rank');
    head.append(
      makeCell('win-rate-len-cell', 'last'),
      makeRateHead('win-rate-now-cell', 'now'),
      makeCell('win-rate-delta-cell', 'last game', 'Change in percentage points from the latest finished game'),
      rankHead,
      makeCell('win-rate-spark-cell', 'session'),
      makeRateHead('win-rate-best-cell', '#1'),
    );
    grid.appendChild(head);

    for (const row of overview.rows) {
      const line = document.createElement('div');
      line.className = 'rank-row';
      const lenCell = makeCell('win-rate-len-cell', String(row.length));
      const nowCell = makeRateCell('win-rate-now-cell', row.currentWins, row.length,
        row.currentWins + ' of ' + row.length + ' won' + (row.isThis ? ' \u00b7 locked on this game' : ''));
      const deltaCell = makeDeltaCell(row);

      const rankCell = makeCell('win-rate-rank-cell');
      const chip = document.createElement('span');
      chip.className = 'win-rate-stretch-rank' + (row.isThis ? ' win-rate-stretch-this' : '');
      if (row.belowAll) {
        chip.textContent = 'below #' + row.total;
        applyRankHighlight(chip, row.total, row.total);
        chip.title = 'below all ' + row.total + ' ranked ' + row.length + '-game runs (lowest is '
          + formatWinRate(row.worstWins, row.length) + ')';
      } else {
        chip.textContent = ordinal(row.rank);
        applyRankHighlight(chip, row.rank, row.total);
        if (row.isThis) {
          chip.title += ' \u00b7 locked on this game';
        } else if (!row.picked && row.overlapRank !== null) {
          chip.title += (row.tied ? ' (ties #' + row.rank + ')' : '')
            + ' \u00b7 overlaps #' + row.overlapRank + ' (' + formatWinRate(row.overlapWins, row.length) + '), '
            + row.freshGames + ' of ' + row.length + ' new (' + row.freshWins + ' won)';
        }
      }
      rankCell.appendChild(chip);

      const ofCell = makeCell('win-rate-of-cell', 'of ' + row.total);

      const yFloor = Math.min(row.worstWins, row.minSeriesWins);
      const sparkTip = (overview.sessionGames > 0
        ? overview.sessionGames + (overview.sessionGames === 1 ? ' game' : ' games') + ' in session \u00b7 '
          + formatWinRate(row.minSeriesWins, row.length) + '\u2013' + formatWinRate(row.maxSeriesWins, row.length)
        : 'no games in session')
        + ' \u00b7 scale ' + formatWinRate(yFloor, row.length) + '\u2013' + formatWinRate(row.bestWins, row.length);
      const sparkCell = makeCell('win-rate-spark-cell', undefined, sparkTip);
      sparkCell.appendChild(buildWinRateSparkline(row, overview, markCurrent));

      const bestAge = relativeAge(referenceMs, row.bestEnd);
      const bestAgeText = bestAge.unit === 's' && bestAge.count === 0
        ? 'this game' : formatAgeCount(bestAge) + ' ' + bestAge.unit;
      const bestCell = makeRateCell('win-rate-best-cell', row.bestWins, row.length,
        row.bestWins + ' of ' + row.length + ' won \u00b7 ' + bestAgeText);

      line.append(lenCell, nowCell, deltaCell, rankCell, ofCell, sparkCell, bestCell);
      grid.appendChild(line);
    }
    body.appendChild(grid);
  }
  return box;
}

//-------WIN-RATE STRETCHES: DISPLAY END-------

// Compute complete standings in the worker, returning only each table's
// visible window. History-sized arrays never need to cross back into the UI.
function resultRankPlan(record, allRecords, options, preferences, referenceMs) {
  const records = rankPopulation(allRecords, referenceMs);
  const wins = records.filter((r) => r.outcome === 'win');
  const boardRecord = options.boardRecord || record;
  // `id` finds the table's wins again for its full list (scoreListOf).
  const table = (id, label, list, help, setting) => {
    const index = options.historyView ? -1 : list.indexOf(record);
    const [start, end] = windowBounds(index, list.length);
    return { id, label, count: list.length, index, start, rows: list.slice(start, end), help, setting };
  };
  let candidates = rankColumns(referenceMs)
    .filter((column) => preferences.shownThings.lastOneMinute || column.label !== 'past 1 min')
    .map((column) => ({ ...column, wins: wins.filter(column.filter).sort(compareRankedWins) }));
  if (preferences.collapseDuplicateCharts) {
    const kept = new Set(dedupeRankCandidates(candidates, ['lifetime', 'past week']));
    candidates = candidates.filter((c) => kept.has(c));
  }
  const timeTables = preferences.shownThings.timeTables
    ? candidates.map((c) => table(c.id, noMarkRankLabel(c.label, options.noMarkTimeLabel), c.wins,
      c.help || (options.noMarkTimeLabel && c.id === 'lifetime'
        ? ['Wins with no flags placed, on this same board, mode, and generator.'] : undefined),
      c.label === 'past 1 min' ? 'lastOneMinute' : 'timeTables')) : [];
  const boardTables = [];
  for (const c of boardMetricCandidates([boardRecord], wins)) {
    if (preferences.shownThings[c.setting]) {
      boardTables.push(table(c.id, noMarkRankLabel(c.label, options.noMarkTimeLabel),
        c.wins.slice().sort(compareRankedWins), c.help(boardRecord), c.setting));
    }
  }
  if (preferences.shownThings.boardShapeTables) {
    let shapes = boardShapeCandidates([boardRecord], wins)
      .filter((c) => largestIslandShown(c, preferences.shownThings))
      .map((c) => ({ ...c, wins: c.rows }));
    if (preferences.collapseDuplicateCharts) {
      const kept = new Set(dedupeRankCandidates(shapes));
      shapes = shapes.filter((c) => kept.has(c));
    }
    for (const c of shapes) boardTables.push(table(c.id, noMarkRankLabel(c.label, options.noMarkTimeLabel),
      c.wins.slice().sort(compareRankedWins), c.help?.(boardRecord),
      c.measurementId === 'largestIsland' ? 'largestIsland' : 'boardShapeTables'));
  }
  const runs = streakRuns(records);
  const streakTables = [];
  for (const { label, setting, slack } of STREAK_TABLES) {
    if (!preferences.shownThings[setting]) continue;
    const list = rankedStreaks(runs, slack);
    if (list.length === 0) continue;
    // The current streak is not an old game's.
    const index = options.historyView || options.reviewList !== undefined ? -1 : list.findIndex((seg) => seg.current);
    const [start, end] = windowBounds(index, list.length);
    streakTables.push({ label: noMarkRankLabel(label, options.noMarkTimeLabel),
      count: list.length, index, start, rows: list.slice(start, end),
      help: streakTableHelp(slack, Boolean(options.noMarkTimeLabel)), setting });
  }
  // A just-finished loss can still end a ranked win-rate stretch; High scores
  // and Old game views mark none.
  const winRateCurrentEndedAt = options.reviewList !== undefined ? null
    : (!options.historyView ? record.endedAt
      : (options.boardRecord && options.boardRecord.outcome === 'loss' ? options.boardRecord.endedAt : null));
  const winRateTables = [];
  for (const { length, label, setting } of WIN_RATE_TABLES) {
    if (!preferences.shownThings[setting]) continue;
    const list = rankedWinRateWindows(records, length);
    if (list.length === 0) continue;
    const index = winRateCurrentEndedAt === null ? -1
      : list.findIndex((seg) => seg.current && seg.end === winRateCurrentEndedAt);
    const [start, end] = windowBounds(index, list.length);
    winRateTables.push({
      label: noMarkRankLabel(label, options.noMarkTimeLabel),
      count: list.length, index, start, rows: list.slice(start, end),
      help: winRateTableHelp(length, Boolean(options.noMarkTimeLabel)),
      setting,
    });
  }
  return { timeTables, boardTables, streakTables, winRateTables };
}
