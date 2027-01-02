'use strict';

// Play history: record version stamps and the game record schema, per-mode
// history in RAM and appending to it, mode keys, legacy normalization, and
// transfer cleaning for imports.

//-------PLAY HISTORY (every finished game kept per mode)-------

// Version stamps each record carries: the random stream, the board
// placement algorithm, the Guardian Angel rule its game ran under, and the guess
// scoring its ledger used.
const RNG_VERSION = GameRandom.VERSION;
// One version string per board generator (generators.js); a record's
// boardVersion names the exact placement algorithm its seed replays
// through. The default generator's string predates the registry.
const BOARD_VERSION = BoardGenerators.byId(BoardGenerators.DEFAULT_ID).version;
const BOARD_VERSIONS = new Set(BoardGenerators.SPECS.map((g) => g.version));
const GUARDIAN_ANGEL_VERSION = 'guardian-angel-v5';
const GUARDIAN_ANGEL_VERSIONS = new Set([
  'sealed-pocket-mercy-v1',
  'sealed-pocket-mercy-v2',
  'just-universe-v3',
  'just-universe-v4',
  'guardian-angel-v4',
  GUARDIAN_ANGEL_VERSION,
]);
const ODDS_VERSIONS = new Set(['guess-ledger-v1', 'guess-ledger-v2', Odds.VERSION]);

// The game-record schema: one record per finished game, win or loss,
// holding only the primary measurements; every other displayed stat is
// derived from them at read time, never stored. This is the single
// definition of the record shape — reportResult writes the non-legacy
// fields, importHistory also accepts the explicitly marked legacy boundary
// fields, and the data-format card renders only the current examples and
// descriptions. noOpClicks and
// flagsPlaced joined the schema on 2026-08-19, flagsRemoved on 2026-08-20,
// and win-only unusedCorrectFlags on 2026-08-28: the first two are always
// written now and the last is written on wins; games recorded before they were measured
// lack them, so absence is valid ("not measured"); displays that need them
// use only records that carry them.
// JSON turns NaN and infinities into null. Accepting them here would let an
// export produced by this page fail its own importer after serialization.
const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);
const isCount = (v) => Number.isInteger(v) && v >= 0;
function validActionEvaluations(value) {
  return value === undefined || (Array.isArray(value) && value.every((evaluation) => {
    if (evaluation === null || typeof evaluation !== 'object'
        || typeof evaluation.version !== 'string') return false;
    // Unknown future versions are preserved verbatim. This build cannot
    // interpret them, but import must not destroy data merely because a
    // newer build added or reorganized evidence.
    if (evaluation.version !== ACTION_EVALUATION_VERSION) return true;
    if (typeof evaluation.action !== 'string'
        || (evaluation.result !== 'continued' && evaluation.result !== 'death')
        || !Array.isArray(evaluation.mistakes)
        || !evaluation.mistakes.every((mistake) => typeof mistake === 'string')) {
      return false;
    }
    if (evaluation.position === undefined) return true;
    const position = evaluation.position;
    return position !== null
      && typeof position === 'object'
      && Number.isInteger(position.width) && position.width > 0
      && Number.isInteger(position.height) && position.height > 0
      && position.width * position.height <= 100000
      && ((typeof position.cells === 'string'
        && position.cells.length === position.width * position.height
        && /^[.F0-8]*$/.test(position.cells))
        // Temporary, converted on import: exports saved before 2026-10-26
        // (BACKLOG.md, "Board strings: step 2").
        || (Array.isArray(position.revealed) && Array.isArray(position.flagged)));
  }));
}
const GAME_RECORD_SCHEMA = [
  { field: 'endedAt', valid: (v) => validEpochMs(v), example: '1787201223496', describe: 'when the game finished (Unix epoch, ms, in a four-digit UTC year)' },
  { field: 'timeZone', valid: (v) => v === undefined || validTimeZoneName(v), example: '"America/Los_Angeles"', describe: 'IANA time zone the browser reported when the game finished, so local time of day stays correct after travel or a move; absent on games recorded before 2026-09-26' },
  { field: 'utcOffsetMin', valid: (v) => v === undefined || validUtcOffsetMin(v), example: '-420', describe: 'minutes east of UTC the browser applied at endedAt (-420 = UTC-7); absent on games recorded before 2026-09-26' },
  { field: 'outcome', valid: (v) => v === 'win' || v === 'loss', example: '"win"', describe: '"win" or "loss"' },
  { field: 'timeMs', valid: isNumber, example: '6705', describe: 'solve time in ms (shown as 6.705s)' },
  { field: 'bv3', valid: isNumber, example: '10', describe: "the board's 3BV: minimum clicks to clear it (in Endgame drill, the presented remnant's remaining 3BV — the minimum clicks to finish what was actually left)" },
  { field: 'zini', valid: (v) => v === undefined || isNumber(v), example: '8', describe: "the board's greedy ZiNi: the reference greedy flags-and-chords algorithm's click count, the flaggers' counterpart to 3BV (never above it); absent on games recorded before 2026-08-30 and on Endgame drill games (a full-board measure misdescribes a partial solve)" },
  { field: 'hzini', valid: (v) => v === undefined || isNumber(v), example: '9', describe: "the board's human ZiNi: the same greedy algorithm restricted to already-open cells after opening every opening first; absent on games recorded before 2026-08-30 and on Endgame drill games" },
  { field: 'boardMetrics', valid: (v) => v === undefined || BoardMetrics.valid(v), example: '{"version":1,"workSpread":3.12,"safeCells":71,"zeroOpenedZeroOneCells":51,"zeroOpenedCells":57}', describe: 'final-board 3BV spread in cells and exact safe-cell counts for visible 0–1 share after opening all zeros and zero-opening coverage; absent measurements can be backfilled from saved final-board traces' },
  { field: 'boardChangingClicks', valid: isNumber, example: '19', describe: 'board-changing clicks: reveals, flags, flag removals, and accepted chords (named clicks before 2026-10-27)' },
  { field: 'chordClicks', valid: (v) => v === undefined || isNumber(v), example: '4', describe: 'accepted chords among the board-changing clicks (the chord-share numerator); absent on games recorded before 2026-08-30' },
  { field: 'noOpClicks', valid: (v) => v === undefined || isNumber(v), example: '3', describe: 'board clicks that changed nothing (named wastedClicks before 2026-10-27); absent on games recorded before 2026-08-19' },
  { field: 'misclicks', valid: (v) => v === undefined || isNumber(v), example: '1', describe: 'board-changing actions contradicted by facts provable from the visible board at click time: opening a proven mine, flagging a proven safe, removing a proven-mine flag, or chording through a visible contradiction; independent of whether the action caused death; absent on games recorded before 2026-08-23' },
  { field: 'flagsPlaced', valid: (v) => v === undefined || isNumber(v), example: '0', describe: 'flags the player placed; 0 = a markless game; absent on games recorded before 2026-08-19' },
  { field: 'flagsRemoved', valid: (v) => v === undefined || isNumber(v), example: '1', describe: 'flag states the player turned off; placement and removal are each board-changing clicks; the reason for removal is not observed; absent on games recorded before 2026-08-20' },
  { field: 'unusedCorrectFlags', valid: (v) => v === undefined || isNumber(v), example: '2', describe: 'on a win, correct mine-flag placement episodes that ended or were removed without ever contributing to an accepted chord; absent on losses and games recorded before 2026-08-28 because an unfinished solve cannot establish whether a standing mark would later have been used' },
  { field: 'mousePathPx', valid: isNumber, example: '1182.5', describe: 'cursor travel while the game clock ran, px: since 2026-10-27 measured from the input trace, every cursor observation counted, unrounded; before, a live count of the same travel rounded to the px' },
  { field: 'fastclickGapMs', valid: (v) => v === undefined || isNumber(v), example: '142', describe: 'with fastclickGapVersion "' + GameData.FASTCLICK_GAP_VERSION + '": median press-to-press time of the game\u2019s planned pairs, rounded to the ms: two board-changing clicks in a row, neither a flag removal, on touching squares, every square they open proven safe and every square they flag proven a mine before the first, nothing else pressed between them, and, after a first click that opened squares, the cursor never 100 ms without moving before the second press; absent when the game had no planned pair, on games before 2026-11-02 where the prover then stopped at its work limit on one, and on games before 2026-10-26 until their result is next restored. A value without fastclickGapVersion follows the earlier definition (the median gap between board-changing clicks of at most 1 s ending in a click made on the move) and is deleted on load and import' },
  { field: 'fastclickGapVersion', valid: (v) => v === undefined || v === GameData.FASTCLICK_GAP_VERSION, example: '"' + GameData.FASTCLICK_GAP_VERSION + '"', describe: 'the fastclick gap definition fastclickGapMs was measured under, written for every game measured since 2026-10-26, including games with no planned pair; absent on earlier games until their result is next restored' },
  { field: 'flagChordGapMs', valid: (v) => v === undefined || isNumber(v), example: '165', describe: 'median press-to-press time of planned flag\u2192chord pairs within 2 squares (a flag placed followed immediately by a chord, no other press between them, the flagged mine and every square the chord opens already proven before the flag), rounded to the ms; absent when the game had no such pair or on games before 2026-11-24 until their result is next restored' },
  { field: 'cadenceSpread', valid: (v) => v === undefined || isNumber(v), example: '1.42', describe: 'press-to-press rhythm consistency: interquartile range of all button-press gaps (wasted presses included) divided by their median — 0 means metronomic, larger means burstier; measured for wins and losses; unrounded since 2026-10-26, rounded to 3 decimals before; absent under two measurable gaps or on games recorded before 2026-08-30' },
  { field: 'movesMovedOn', valid: (v) => v === undefined || isCount(v), example: '4', describe: 'moves made once the local work had run out (named movesRanOut before 2026-10-27): a move is a board-changing click 3 or more squares from everything the board-changing click before it opened or marked and from the proven-safe squares within 2 squares of those; measured for wins and losses from the trace; absent until their result is next restored on games recorded before 2026-10-20 and on games before 2026-11-02 where the prover then stopped at its work limit at a move' },
  { field: 'movesLeftHardWork', valid: (v) => v === undefined || isCount(v), example: '2', describe: 'moves made while proven-safe squares were still within 2 squares of the click before, none of which counting a single number proved: the local work had turned slow; absent with movesMovedOn' },
  { field: 'movesLeftEasyWork', valid: (v) => v === undefined || isCount(v), example: '1', describe: 'moves made while counting a single number had proved a square within 2 squares of the click before safe; absent with movesMovedOn' },
  { field: 'moveGapMedianMs', valid: (v) => v === undefined || isNumber(v), example: '842', describe: 'median time from the board-changing click before a move to the move, ms; absent with movesMovedOn and on games without a move' },
  { field: 'forkMoves', valid: (v) => v === undefined || isCount(v), example: '2', describe: 'moves made while proven-safe squares lay in 2 or more places (squares at most 2 apart are one place); absent with movesMovedOn' },
  { field: 'forkMovesToNearestArea', valid: (v) => v === undefined || isCount(v), example: '1', describe: 'fork moves that went to the place holding the proven-safe square nearest the click before; absent with movesMovedOn' },
  { field: 'states', valid: (v) => v === undefined || (Array.isArray(v) && v.every((s) => typeof s === 'string')), example: '["sleepy"]', describe: 'player-defined state tags active when the game finished (see the states panel); absent on games recorded before 2026-08-20' },
  { field: 'stateSample', valid: (v) => v === undefined || validStateCheckInObject(v), example: '{"sampledAt":1787201000000,"focus":4,"pace":"flowing"}', describe: 'quick focus (1\u20135) and pace (calm, flowing, rushed, tilted) sample recorded within 45 minutes before the game finished; absent when none was active' },
  { field: 'coach', valid: (v) => v === undefined || Coach.validCoachRecord(v), example: '{"version":1,"mode":"coach-no-waste","flagBudget":null,"noOpCues":2,"lowValueFlagCues":1,"oneCellChordCues":0,"openingRimOneCellChords":0,"flagBudgetRefusals":0,"flagChordPairs":4,"flagChord15Clicks":3,"earlyBailOpportunities":0,"earlyBailFastJumps":0,"earlyBailNudges":0,"blindSpotNudges":0,"queuedMoves":0,"fastQueuedMoves":0,"shieldSaves":0,"shieldMineSaves":0,"wrongFlagWarnings":0,"numberedStartNoted":false,"slowPatterns":{"1-2-interior":0,"1-2-wall":0,"1-1-interior":0,"1-1-wall":0,"overlap-chain":0}}', describe: 'per-game coaching detector counts and slow overlap-pattern counts on Coach practice mode games; absent outside Coach modes' },
  { field: 'musicPlaying', valid: (v) => v === undefined || typeof v === 'boolean', example: 'true', describe: 'whether this machine heard audio playing during the game (sampled about once a minute from the local base system); absent when that endpoint never answered, on every origin other than the local player origin, or on games recorded before 2026-08-22' },
  { field: 'flagsBlocked', valid: (v) => v === undefined || v === true, example: 'true', describe: 'true when a reached daily play limit\u2019s no-flags penalty kept the player from placing flags for the whole game (fixed when the board went into play; removing a flag stayed allowed); absent = flags allowed, as on every game before 2026-10-14' },
  { field: 'guardianAngel', valid: (v) => v === undefined || isNumber(v), example: '1', describe: 'clicks into guesses that nothing else on the board could ever settle, each made safe by "guardian angel" (Guardian Angel interventions; named justice before 2026-11-23); absent on games recorded before 2026-08-20' },
  { field: 'guardianAngelEnabled', valid: (v) => v === undefined || typeof v === 'boolean', example: 'true', describe: 'whether "guardian angel" was frozen on for this game at its first reveal (named justiceEnabled before 2026-11-23); absent on earlier games' },
  { field: 'seed', valid: (v) => v === undefined || (typeof v === 'string' && /^[0-9a-f]{32}$/.test(v)), example: '"2f4c5a107ad399e681137b2dc51490aa"', describe: '128-bit seed for initial placement and for "guardian angel"; absent on earlier games' },
  { field: 'firstRevealIndex', valid: (v) => v === undefined || (Number.isInteger(v) && v >= 0), example: '0', describe: 'the cell of the game-starting reveal on an unopened board, as row * width + column; with the seed, RNG version, and board version it rebuilds the initial mine layout without the trace; absent on Endgame drill games and games recorded before 2026-09-27' },
  { field: 'rngVersion', valid: (v) => v === undefined || v === RNG_VERSION, example: '"' + RNG_VERSION + '"', describe: 'algorithm that turns seed into the game random stream; absent on earlier games' },
  { field: 'boardVersion', valid: (v) => v === undefined || BOARD_VERSIONS.has(v), example: '"' + BOARD_VERSION + '"', describe: 'board placement algorithm used with the seed (one version string per board generator); absent on earlier games' },
  { field: 'generator', identity: true, valid: (v) => v === undefined || BoardGenerators.validStoredGenerator(v), example: '{"id":"pink-noise","params":{"alpha":1,"scale":8,"contrast":2}}', describe: 'non-default board generator this board was placed with (id plus its complete parameter set, the same facts the top score key\u2019s +generator suffix carries); absent = the default uniform generator' },
  { field: 'guardianAngelVersion', valid: (v) => v === undefined || GUARDIAN_ANGEL_VERSIONS.has(v), example: '"' + GUARDIAN_ANGEL_VERSION + '"', describe: 'version of the rules for which guesses "guardian angel" covers and how it keeps them safe (named justiceVersion before 2026-11-23); v2 added the all-consistent-layout proof prepass; v3 judges each 50/50 or group on its own when a shared number links it to other unknown squares; v4 covers an uneven chain of 50/50s whose shortfall the last squares no number touches make up, once the mine count leaves just two layouts; v5 covers mutually blocking equal-risk groups (such as touching 50/50s), disconnected untouched squares sharing one mine count, and equal-risk regions linked by the mine total; absent on earlier games' },
  { field: 'maxAdjacent', valid: (v) => v === undefined || isNumber(v), example: '4', describe: 'highest adjacent-mine number on the finished board; absent on games recorded before 2026-08-21' },
  { field: 'hasSeven', valid: (v) => v === undefined || typeof v === 'boolean', example: 'true', describe: 'whether the finished board contains at least one 7; absent on earlier games' },
  { field: 'zeroCount', valid: (v) => v === undefined || isNumber(v), example: '41', describe: 'how many finished-board cells have adjacent-mine count 0; absent on earlier games' },
  { field: 'islandCount', valid: (v) => v === undefined || isNumber(v), example: '6', describe: '8-connected mine components on the finished board (diagonals count, edges empty); absent on earlier games' },
  { field: 'largestIsland', valid: (v) => v === undefined || isNumber(v), example: '5', describe: 'mine count in the largest 8-connected mine component; 0 if no mines; absent on earlier games' },
  { field: 'playMode', valid: (v) => v === undefined || RECORD_PLAY_MODE_IDS.has(v), example: '"standard"', describe: 'play mode this game was under, including the no-guess modes removed 2026-10-21 (uniform-ng, single-path-ng, proof-or-die); absent on games recorded before 2026-08-21' },
  { field: 'actionEvaluations', valid: validActionEvaluations, example: '[{"version":"action-evaluation-v1","action":"reveal","result":"continued","mistakes":["guessed-with-safe-move"],"evidence":{"proofVersion":"all-consistent-layouts-v1"}}]', describe: 'versioned evidence for the fatal action and every earlier measured reportable action, generated independently of the player’s report display scope: proof-engine version/completeness, exclusive report category derived from action/outcome, independent mistake tags, raw and protection-aware chosen/best risks, modeled-life values, highlighted alternatives, and (except compact no-op entries) the visible position before the action; [] means no recorded reportable action and no death; older records are normalized into this field on load/import' },
  { field: 'identityIndex', valid: (v) => v === undefined || isNumber(v), example: '3', describe: 'trial board identity (0-based in that session); absent outside trial' },
  { field: 'transform', valid: (v) => v === undefined || typeof v === 'string', example: '"rot90"', describe: 'isometry applied to the trial identity for this presentation' },
  { field: 'trialStartedAt', valid: (v) => v === undefined || isNumber(v), example: '1787201223496', describe: 'when the enclosing trial session began' },
  { field: 'givenOpening', valid: (v) => v === undefined || typeof v === 'boolean', example: 'false', describe: 'whether this trial presentation started with a predetermined cell already opened; absent on earlier trial games (those were given an opening)' },
  { field: 'givenOpeningBv3', valid: (v) => v === undefined || isCount(v), example: '1', describe: 'on a trial game given an opening, the 3BV that opening solved before the first click; performance measurements divide only the 3BV the player solved, bv3 less this; absent on other games, and on given-opening games recorded before 2026-10-27 until their result is next restored' },
  { field: 'guesses', valid: (v) => v === undefined || isNumber(v), example: '2', describe: 'clicks (not chords) on cells with p(mine) > 0; a zero-risk cell is not a guess even if local deduction had not marked it; absent when odds could not be measured, in modes without a real mine gamble (angelic, and the removed proof-or-die), or on games recorded before 2026-08-21' },
  { field: 'guessIdealRisk', valid: (v) => v === undefined || isNumber(v), example: '1', describe: 'guesses that chose a lowest-available death risk; absent with guesses' },
  { field: 'guessNonideal', valid: (v) => v === undefined || isNumber(v), example: '1', describe: 'guesses that chose a cell riskier than the safest available; absent with guesses' },
  { field: 'guessPerfect', valid: (v) => v === undefined || isNumber(v), example: '1', describe: 'guesses that maximized one-move life (the chance of surviving the guess and then the safest next square, over every number it could show) among every covered square; absent with guesses' },
  { field: 'lifeLost', valid: (v) => v === undefined || isNumber(v), example: '0.75', describe: 'sum of mine probabilities of guessed cells (absolute multiverse lives spent); absent with guesses' },
  { field: 'lifeNeedless', valid: (v) => v === undefined || isNumber(v), example: '0.25', describe: 'sum of (chosen risk minus safest available risk); an ideal-risk guess costs 0 even at 19% death; absent with guesses' },
  { field: 'oddsVersion', valid: (v) => v === undefined || ODDS_VERSIONS.has(v), example: '"' + Odds.VERSION + '"', describe: 'remaining-layout odds and guess-scoring contract; v3 counts every layout exactly with no work limit and scores every guess\u2019s one-move life exactly for every square (v2 stopped at a work limit, saving no ledger for a game with an unmeasured guess, and used estimates or bare survival for squares no number or group lookahead covered); v2 weighs each number a guessed square could show by the whole-board layouts that show it (v1 counted each layout of the square\u2019s group once, including layouts the remaining mine count rules out); absent on earlier games' },
  { field: 'stupidDeath', legacy: true, valid: (v) => v === undefined || typeof v === 'boolean', example: 'true', describe: 'legacy import-only avoidable-death boolean; normalized into actionEvaluations and removed immediately' },
  { field: 'deathKind', legacy: true, valid: (v) => v === undefined || v in DEATH_KIND_LABELS, example: '"angel"', describe: 'legacy import-only five-way death verdict; normalized into actionEvaluations and removed immediately' },
  { field: 'deathRisk', legacy: true, valid: (v) => v === undefined || isNumber(v), example: '0.25', describe: 'legacy import-only selected risk; normalized into actionEvaluations and removed immediately' },
  { field: 'deathBestRisk', legacy: true, valid: (v) => v === undefined || isNumber(v), example: '0.143', describe: 'legacy import-only best available risk; normalized into actionEvaluations and removed immediately' },
  { field: 'justiceSaves', valid: (v) => v === undefined || isNumber(v), example: '0', describe: 'historical field written only during part of 2026-08-23; no longer recorded or shown anywhere \u2014 the player\u2019s point of view is the only one that exists, and a forced flip is neither a life nor a death; accepted so those records stay valid' },
];

// A markless game: the player never placed a single flag. Records from
// before flagsPlaced was measured have it undefined and never qualify —
// the status is only claimed where it is known.
function isMarkless(record) {
  return record.flagsPlaced === 0;
}

// Records are grouped by mode key and kept in chronological order. The RAM
// copy of the whole history (the 'records' store, filled in the background
// while the first board is already playable); scalar records are small enough
// that all of them stay in RAM — revisit only if that ever stops being true.
let history = null;
let historyReady = null;
// Games finished on this page whose evaluation/save is still in flight; the
// background history loader skips them so reportResult adds each once.
const inFlightGameEnds = new Set();

// Appends a finished game whose evaluation has completed to the history of
// its mode key and returns that mode's full record list (the appended object
// included, so identity search works). The caller saves it (storeGame).
// Games complete in the order they ended: one worker queue judges them.
function addGameRecord(key, record) {
  if (!(key in history)) history[key] = [];
  const list = history[key];
  if (list.length === 0 || list[list.length - 1].endedAt <= record.endedAt) {
    list.push(record);
  } else {
    list.push(record);
    list.sort((a, b) => a.endedAt - b.endedAt);
  }
  return list;
}

// The top score key: everything that determines how a board is made and
// played — board parameters, play mode, and the board generator with its
// exact parameter values. Every key holds its own history and rankings.
// Named difficulty labels are display-only (see boardDisplayLabel). Keys
// without @ are the pre-2026-08-21 shape and mean Standard; keys without
// a +generator suffix mean the default uniform generator, so every
// pre-generator key is already a valid top score key.
function boardKeyOf(params) {
  return params.width + 'x' + params.height + '/' + params.mines;
}

function boardKey() {
  return boardKeyOf(config);
}

function modeKeyOf(params, playMode) {
  return boardKeyOf(params) + '@' + playMode;
}

function topScoreKeyOf(params, playMode, generator) {
  return modeKeyOf(params, playMode) + BoardGenerators.keySuffix(generator);
}

function modeKey() {
  return topScoreKeyOf(config, settings.playMode, gameGenerator);
}

// A play span's top score key, the one its game record would have; a span
// stores its generator only when it is not the default, as a record does.
function playSpanKeyOf(span) {
  return modeKeyOf(span, span.playMode) + (span.generator === undefined ? '' : BoardGenerators.keySuffix(span.generator));
}

function normalizeHistoryKey(key) {
  return key.includes('@') ? key : key + '@standard';
}

//-------ACTION EVALUATION: HISTORY NORMALIZATION (pure)-------

function legacyFatalEvaluation(record) {
  const deathKind = record.deathKind;
  const evaluation = {
    version: ACTION_EVALUATION_VERSION,
    action: deathKind === 'chord' ? 'chord'
      : record.playMode === 'proof-or-die' ? 'proof-open'
        : deathKind === undefined ? 'unknown' : 'reveal',
    actionNumber: record.boardChangingClicks,
    atMs: record.timeMs,
    selected: [],
    result: 'death',
    mistakes: [],
    evidence: {
      playMode: record.playMode,
      oddsMeasured: typeof record.deathRisk === 'number',
      ...(typeof record.deathRisk === 'number'
        ? { chosenRisk: record.deathRisk } : {}),
      ...(typeof record.deathBestRisk === 'number'
        ? { bestRisk: record.deathBestRisk,
          safeAvailable: record.deathBestRisk <= 1e-12 } : {}),
    },
    alternatives: [],
    legacy: {
      source: deathKind !== undefined ? 'death-kind-v1'
        : record.stupidDeath !== undefined ? 'avoidable-boolean-v1'
          : 'unjudged-loss',
      ...(deathKind !== undefined ? { deathKind } : {}),
      ...(record.stupidDeath !== undefined ? { avoidable: record.stupidDeath } : {}),
    },
  };
  if (deathKind === 'mine') evaluation.mistakes.push('opened-proven-mine');
  if (deathKind === 'needless') evaluation.mistakes.push('guessed-with-safe-move');
  if (deathKind === 'forced' && typeof record.deathRisk === 'number'
      && typeof record.deathBestRisk === 'number'
      && record.deathRisk > record.deathBestRisk + 1e-12) {
    evaluation.mistakes.push('chose-higher-risk');
  }
  if (deathKind === undefined && record.stupidDeath === true) {
    evaluation.mistakes.push('legacy-avoidable');
  }
  return evaluation;
}

function legacyCoverageEvaluation(record) {
  return {
    version: ACTION_EVALUATION_VERSION,
    action: 'history-coverage',
    atMs: record.timeMs,
    selected: [],
    result: 'continued',
    mistakes: [],
    evidence: { factsMeasured: false, playMode: record.playMode },
    alternatives: [],
    legacy: { source: 'pre-action-evaluation-coverage' },
  };
}

// Every record in RAM uses the newest action-evidence representation.
// Legacy fields are accepted only at the storage/import boundary, converted
// once, deleted, and persisted back so the rest of the app has one model.
function normalizeGameRecord(record) {
  const retired = retiredRecordFieldsIn(record);
  if (retired.length > 0) {
    throw new Error('game record ' + record.endedAt + ' uses field names this version no longer converts: ' + retired.join(', '));
  }
  const normalized = { ...record };
  let changed = false;
  if (!Array.isArray(normalized.actionEvaluations)) {
    normalized.actionEvaluations = normalized.outcome === 'loss'
      ? [legacyFatalEvaluation(normalized)]
      : [legacyCoverageEvaluation(normalized)];
    changed = true;
  }
  // Temporary: delete with stringFormatEvaluation (BACKLOG.md, "Board
  // strings: step 2").
  const stringFormat = normalized.actionEvaluations.map((evaluation) =>
    evaluation.version === ACTION_EVALUATION_VERSION ? stringFormatEvaluation(evaluation) : evaluation);
  if (stringFormat.some((evaluation, i) => evaluation !== normalized.actionEvaluations[i])) {
    normalized.actionEvaluations = stringFormat;
    changed = true;
  }
  // Losses saved before their fatal reveal recorded its proof tiers
  // (2026-10-11) get them once from the saved position.
  const fatal = fatalEvaluationOf(normalized);
  const tiers = fatal === undefined ? {} : fatalProofTiers(fatal);
  if (Object.keys(tiers).length > 0) {
    const measured = { ...fatal, evidence: { ...fatal.evidence, ...tiers } };
    normalized.actionEvaluations = normalized.actionEvaluations.map((evaluation) =>
      evaluation === fatal ? measured : evaluation);
    changed = true;
  }
  // The last field is a win measure the creator removed on 2026-10-15.
  for (const field of ['stupidDeath', 'deathKind', 'deathRisk', 'deathBestRisk', 'flagsWithoutMultiCellChord']) {
    if (field in normalized) {
      delete normalized[field];
      changed = true;
    }
  }
  return { record: normalized, changed };
}

//-------ACTION EVALUATION: HISTORY NORMALIZATION END-------

// Besides the RAM history, lists exactly the stored entries normalization
// changes: `rewrites` ([history key, endedAt]) for records whose content
// changed, and `moves` ([legacy key, modern key, endedAt]) for entries on a
// legacy key. Storage applies normalizeGameRecord again to what is stored
// when it writes (updateGameRecords, moveGameRecords), so neither a game
// nor a measurement another open tab saved meanwhile is erased.
function normalizeHistory(raw) {
  const out = { history: {}, rewrites: [], moves: [] };
  for (const _ of normalizeHistorySlices(raw, out, Infinity)) {}
  return out;
}

const NORMALIZE_HISTORY_SLICE = 250;

function* normalizeHistorySlices(raw, out, sliceSize) {
  let processed = 0;
  for (const [key, list] of Object.entries(raw)) {
    const norm = normalizeHistoryKey(key);
    if (!out.history[norm]) out.history[norm] = [];
    // A record already under the modern key is newer than a legacy copy
    // of the same game, so the legacy copy is only deleted.
    const modernEndedAt = norm === key ? null : new Set((raw[norm] ?? []).map((r) => r.endedAt));
    for (const sourceRecord of list) {
      if (norm !== key) out.moves.push([key, norm, sourceRecord.endedAt]);
      if (!modernEndedAt?.has(sourceRecord.endedAt)) {
        const modern = normalizeGameRecord(sourceRecord);
        out.history[norm].push(modern.record);
        if (norm === key && modern.changed) out.rewrites.push([key, sourceRecord.endedAt]);
      }
      if (++processed >= sliceSize) {
        processed = 0;
        yield;
      }
    }
  }
  for (const key of Object.keys(out.history)) {
    out.history[key].sort((a, b) => a.endedAt - b.endedAt);
  }
}

async function normalizeHistoryAsync(raw) {
  const out = { history: {}, rewrites: [], moves: [] };
  for (const _ of normalizeHistorySlices(raw, out, NORMALIZE_HISTORY_SLICE)) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return out;
}

//-------PLAY HISTORY: TRANSFER CLEANING (pure)-------

// Field names retired on 2026-10-27 (measurement names) and 2026-11-23
// (Guardian Angel). The conversions were removed once every active browser
// had run them, and storage.js refuses databases that still hold them. A
// backup record still holding one is refused rather than stored with fields
// nothing reads; a stored one stops the load: build 6e739f4, served on the
// player origin from 2026-12-16 and on the public site from its push at
// 2026-12-16T22:38Z until the deploy after the next push (2026-12-20T16:40Z),
// could move localStorage history into a new database without converting it.
const RETIRED_RECORD_FIELDS = ['clicks', 'wastedClicks', 'movesRanOut', 'justice', 'justiceEnabled', 'justiceVersion'];
const RETIRED_EVIDENCE_FIELD = 'justiceProtected';

function retiredRecordFieldsIn(record) {
  const found = RETIRED_RECORD_FIELDS.filter((field) => field in record);
  if (Array.isArray(record.actionEvaluations) && record.actionEvaluations.some((evaluation) =>
    evaluation && typeof evaluation.evidence === 'object' && evaluation.evidence !== null
    && RETIRED_EVIDENCE_FIELD in evaluation.evidence)) {
    found.push('actionEvaluations[].evidence.' + RETIRED_EVIDENCE_FIELD);
  }
  return found;
}

// Preserve every usable measurement in a record. An invalid optional field
// can be dropped without changing the primary game result; an invalid
// required field makes the record unusable. Normalization then upgrades any
// legacy action evidence that was absent or had to be discarded.
//
// A record saved before its game was judged (evaluationPending,
// game/results.js) is judged from its stored trace at startup
// (completePendingGames); a transfer carries no traces, so such a record
// could never be judged and would stop every startup. It is refused.
function cleanTransferredGameRecord(source) {
  if (source === null || typeof source !== 'object' || Array.isArray(source)) {
    return { record: null, repairedFields: 0, unjudged: false, retired: false };
  }
  if (source.evaluationPending === true) return { record: null, repairedFields: 0, unjudged: true, retired: false };
  if (retiredRecordFieldsIn(source).length > 0) return { record: null, repairedFields: 0, unjudged: false, retired: true };
  const cleaned = { ...source };
  let repairedFields = 0;
  for (const field of GAME_RECORD_SCHEMA) {
    if (field.valid(cleaned[field.field])) continue;
    // An identity field's absence names a default (no generator is the
    // uniform one), so dropping an invalid one would file the game under
    // boards it was not played on.
    if (!field.valid(undefined) || field.identity === true) {
      return { record: null, repairedFields: 0, unjudged: false, retired: false };
    }
    delete cleaned[field.field];
    repairedFields++;
  }
  const normalized = normalizeGameRecord(cleaned).record;
  if (GAME_RECORD_SCHEMA.some((field) => !field.valid(normalized[field.field]))) {
    return { record: null, repairedFields: 0, unjudged: false, retired: false };
  }
  return { record: normalized, repairedFields, unjudged: false, retired: false };
}

// Used in both directions so an export never contains a record this build
// would reject, while import can retain all valid siblings of bad data.
function cleanTransferredHistory(raw) {
  const cleaned = {};
  let gameCount = 0;
  let skippedRecords = 0;
  let unjudgedRecords = 0;
  let retiredRecords = 0;
  let skippedLists = 0;
  let repairedFields = 0;
  for (const [mode, list] of Object.entries(raw)) {
    if (mode === 'settings') continue;
    if (!Array.isArray(list)) {
      skippedLists++;
      continue;
    }
    const key = normalizeHistoryKey(mode);
    if (!cleaned[key]) cleaned[key] = [];
    for (const source of list) {
      const result = cleanTransferredGameRecord(source);
      if (result.unjudged) {
        unjudgedRecords++;
        continue;
      }
      if (result.retired) {
        retiredRecords++;
        continue;
      }
      if (result.record === null) {
        skippedRecords++;
        continue;
      }
      cleaned[key].push(result.record);
      gameCount++;
      repairedFields += result.repairedFields;
    }
  }
  return { history: cleaned, gameCount, skippedRecords, unjudgedRecords, retiredRecords, skippedLists, repairedFields };
}

const RECENT_GAMES_FORMAT = 'minesweeper-friendly-recent-games';
const RECENT_GAMES_FORMAT_VERSION = 1;
const RECENT_GAMES_WINDOW_DAYS = 30;
const RECENT_GAMES_WINDOW_MS = RECENT_GAMES_WINDOW_DAYS * 24 * 60 * 60 * 1000;

const TRACE_TYPED_ARRAY_FIELDS = Object.freeze({
  sampleT: Float64Array,
  sampleX: Float32Array,
  sampleY: Float32Array,
  sampleSourceT: Float64Array,
  sampleTrusted: Uint8Array,
  mergedSample: Uint32Array,
  mergedX: Float32Array,
  mergedY: Float32Array,
  mergedSourceT: Float64Array,
  mergedTrusted: Uint8Array,
});
const TRACE_REQUIRED_ARRAYS = ['sampleT', 'sampleX', 'sampleY'];
const TRACE_SAMPLE_OPTIONAL_ARRAYS = ['sampleSourceT', 'sampleTrusted'];
const TRACE_MERGED_ARRAYS = ['mergedSample', 'mergedX', 'mergedY', 'mergedSourceT', 'mergedTrusted'];
const RETIRED_TRACE_FIELDS = ['justiceEnabled', 'justiceVersion'];

function recentGamesCutoffMs(nowMs = Date.now()) {
  return nowMs - RECENT_GAMES_WINDOW_MS;
}

function filterRecentHistory(sourceHistory, sinceMs) {
  const filtered = {};
  for (const [mode, list] of Object.entries(sourceHistory)) {
    if (!Array.isArray(list)) continue;
    const recent = list.filter((record) => record && typeof record.endedAt === 'number' && record.endedAt >= sinceMs);
    if (recent.length > 0) filtered[mode] = recent;
  }
  return filtered;
}

function recentGamesHeader(exportedAt, sinceMs) {
  return {
    format: RECENT_GAMES_FORMAT,
    formatVersion: RECENT_GAMES_FORMAT_VERSION,
    exportedAt,
    sinceMs,
    windowDays: RECENT_GAMES_WINDOW_DAYS,
  };
}

function validateRecentGamesHeader(header) {
  if (header === null || typeof header !== 'object' || Array.isArray(header)) {
    return { ok: false, error: 'recent games file header is not an object' };
  }
  if (header.format !== RECENT_GAMES_FORMAT) {
    return { ok: false, error: 'unrecognized file format (expected ' + RECENT_GAMES_FORMAT + ')' };
  }
  if (header.formatVersion !== RECENT_GAMES_FORMAT_VERSION) {
    return { ok: false, error: 'unsupported recent games format version ' + JSON.stringify(header.formatVersion) };
  }
  return { ok: true };
}

function serializeTraceForTransfer(stored) {
  const plain = {};
  for (const [field, value] of Object.entries(stored)) {
    plain[field] = ArrayBuffer.isView(value) ? Array.from(value) : value;
  }
  return plain;
}

function retiredTraceFieldsIn(source) {
  const found = RETIRED_TRACE_FIELDS.filter((field) => field in source);
  if (Array.isArray(source.events) && source.events.some((event) =>
    event && event.kind === 'decision' && event.evaluation && typeof event.evaluation.evidence === 'object'
    && event.evaluation.evidence !== null && RETIRED_EVIDENCE_FIELD in event.evaluation.evidence)) {
    found.push('events[].evaluation.evidence.' + RETIRED_EVIDENCE_FIELD);
  }
  return found;
}

function toFiniteTypedArray(value, TypedArrayClass) {
  if (!Array.isArray(value) && !(ArrayBuffer.isView(value) && !(value instanceof DataView))) return null;
  const out = new TypedArrayClass(value.length);
  for (let i = 0; i < value.length; i++) {
    const n = value[i];
    if (typeof n !== 'number' || !Number.isFinite(n)) return null;
    out[i] = n;
  }
  return out;
}

function cleanTransferredTrace(source) {
  if (source === null || typeof source !== 'object' || Array.isArray(source)) {
    return { trace: null, unjudged: false, retired: false };
  }
  if (source.evaluationPending === true) return { trace: null, unjudged: true, retired: false };
  if (retiredTraceFieldsIn(source).length > 0) return { trace: null, unjudged: false, retired: true };
  if (!validEpochMs(source.endedAt) || !validEpochMs(source.startedAt)) {
    return { trace: null, unjudged: false, retired: false };
  }
  if (typeof source.mode !== 'string' || source.mode.length === 0) {
    return { trace: null, unjudged: false, retired: false };
  }
  if (source.outcome !== 'win' && source.outcome !== 'loss') {
    return { trace: null, unjudged: false, retired: false };
  }
  if (!Array.isArray(source.events)
      || !source.events.every((event) => event !== null && typeof event === 'object' && !Array.isArray(event))) {
    return { trace: null, unjudged: false, retired: false };
  }
  if (source.finalBoard !== undefined
      && (source.finalBoard === null || typeof source.finalBoard !== 'object'
        || Array.isArray(source.finalBoard) || !Array.isArray(source.finalBoard.cells))) {
    return { trace: null, unjudged: false, retired: false };
  }
  const cleaned = { ...source, mode: normalizeHistoryKey(source.mode) };
  for (const field of TRACE_REQUIRED_ARRAYS) {
    const arr = toFiniteTypedArray(source[field], TRACE_TYPED_ARRAY_FIELDS[field]);
    if (arr === null) return { trace: null, unjudged: false, retired: false };
    cleaned[field] = arr;
  }
  const sampleLen = cleaned.sampleT.length;
  if (cleaned.sampleX.length !== sampleLen || cleaned.sampleY.length !== sampleLen) {
    return { trace: null, unjudged: false, retired: false };
  }
  for (const field of TRACE_SAMPLE_OPTIONAL_ARRAYS) {
    if (source[field] === undefined) continue;
    const arr = toFiniteTypedArray(source[field], TRACE_TYPED_ARRAY_FIELDS[field]);
    if (arr === null || arr.length !== sampleLen) return { trace: null, unjudged: false, retired: false };
    if (field === 'sampleTrusted' && !source[field].every((v) => v === 0 || v === 1)) {
      return { trace: null, unjudged: false, retired: false };
    }
    cleaned[field] = arr;
  }
  const hasAnyMerged = TRACE_MERGED_ARRAYS.some((field) => source[field] !== undefined);
  if (hasAnyMerged || (typeof source.captureVersion === 'number' && source.captureVersion >= 3)) {
    let mergedLen = null;
    for (const field of TRACE_MERGED_ARRAYS) {
      if (source[field] === undefined) return { trace: null, unjudged: false, retired: false };
      const arr = toFiniteTypedArray(source[field], TRACE_TYPED_ARRAY_FIELDS[field]);
      if (arr === null) return { trace: null, unjudged: false, retired: false };
      if (mergedLen === null) mergedLen = arr.length;
      else if (arr.length !== mergedLen) return { trace: null, unjudged: false, retired: false };
      if (field === 'mergedSample' && !source[field].every((v) => Number.isInteger(v) && v >= 0 && v < sampleLen)) {
        return { trace: null, unjudged: false, retired: false };
      }
      if (field === 'mergedTrusted' && !source[field].every((v) => v === 0 || v === 1)) {
        return { trace: null, unjudged: false, retired: false };
      }
      cleaned[field] = arr;
    }
  }
  return { trace: cleaned, unjudged: false, retired: false };
}

function cleanTransferredPlaySpan(source) {
  if (source === null || typeof source !== 'object' || Array.isArray(source)) return null;
  if (typeof source.id !== 'string' || source.id.length === 0) return null;
  if (!validEpochMs(source.startedAt)) return null;
  if (typeof source.lastSeenAt !== 'number' || !Number.isFinite(source.lastSeenAt) || source.lastSeenAt < source.startedAt) {
    return null;
  }
  if (source.endedAt !== null && (!validEpochMs(source.endedAt) || source.endedAt < source.startedAt)) return null;
  if (!Number.isInteger(source.width) || source.width < 1
      || !Number.isInteger(source.height) || source.height < 1
      || !Number.isInteger(source.mines) || source.mines < 1) {
    return null;
  }
  if (typeof source.playMode !== 'string' || !RECORD_PLAY_MODE_IDS.has(source.playMode)) return null;
  if (source.generator !== undefined && !BoardGenerators.validStoredGenerator(source.generator)) return null;
  if (source.ending !== undefined && source.ending !== null && !PLAY_SPAN_ENDINGS.includes(source.ending)) return null;
  if (source.safeRevealed !== undefined && (!Number.isInteger(source.safeRevealed) || source.safeRevealed < 0)) return null;
  return { ...source };
}

function cleanTransferredFeedbackEntry(source) {
  if (source === null || typeof source !== 'object' || Array.isArray(source)) return null;
  if (!validEpochMs(source.endedAt)) return null;
  if (!Number.isInteger(source.stepIndex) || source.stepIndex < 0) return null;
  if (typeof source.verdict !== 'string' || source.verdict.length === 0) return null;
  return { ...source };
}

function cleanTransferredRecentLine(parsed) {
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return { kind: 'malformed' };
  if (parsed.type === 'record') {
    if (typeof parsed.mode !== 'string' || parsed.mode.length === 0) return { kind: 'record', record: null, unjudged: false, retired: false, repairedFields: 0 };
    return { kind: 'record', mode: normalizeHistoryKey(parsed.mode), ...cleanTransferredGameRecord(parsed.record) };
  }
  if (parsed.type === 'trace') return { kind: 'trace', ...cleanTransferredTrace(parsed.trace) };
  if (parsed.type === 'playSpan') return { kind: 'playSpan', span: cleanTransferredPlaySpan(parsed.span) };
  if (parsed.type === 'feedback') return { kind: 'feedback', entry: cleanTransferredFeedbackEntry(parsed.entry) };
  return { kind: 'unknown' };
}

//-------PLAY HISTORY: TRANSFER CLEANING END-------
