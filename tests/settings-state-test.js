'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Match the settings page: no game globals, solver, DOM, or CommonJS loader.
const saved = new Map();
let entryWrites = 0;
// While held, saves wait in send order for releaseSaves(outcomes), as
// IndexedDB commits them; an outcome of false aborts that save.
let heldSaves = null;
// Set to fail the next save at once, as storage.js does when its transaction
// cannot open, while earlier saves may still be held.
let failNextSaveAtOnce = false;
function commitSettingsEntries(entries) {
  const settings = { ...saved.get('settings') };
  for (const [[field, member], value] of structuredClone(entries)) {
    entryWrites += 1;
    if (member === undefined) settings[field] = value;
    else {
      settings[field] = { ...settings[field] };
      if (value === undefined) delete settings[field][member];
      else settings[field][member] = value;
    }
  }
  saved.set('settings', settings);
}
function releaseFirstSave(outcome) {
  const [{ entries, onStored, onFailed }] = heldSaves.splice(0, 1);
  if (outcome) {
    commitSettingsEntries(entries);
    onStored();
  } else {
    onFailed();
  }
}
function releaseSaves(outcomes) {
  assert.equal(heldSaves.length, outcomes.length, 'saves sent');
  const saves = heldSaves;
  heldSaves = null;
  saves.forEach(({ entries, onStored, onFailed }, i) => {
    if (outcomes[i]) {
      commitSettingsEntries(entries);
      onStored();
    } else {
      onFailed();
    }
  });
}
const reportedErrors = [];
const context = vm.createContext({
  structuredClone,
  reportError: (error) => reportedErrors.push(error.message),
  // storage.js's persistSettingsEntries, committed at once; saved.get('settings')
  // is what readAllUserdata would hand over, entries laid over it.
  moveLegacySettings: () => {},
  persistSettingsEntries: (entries, onStored, onFailed) => {
    if (failNextSaveAtOnce) {
      failNextSaveAtOnce = false;
      onFailed();
      return;
    }
    if (heldSaves !== null) {
      heldSaves.push({ entries: structuredClone(entries), onStored, onFailed });
      return;
    }
    commitSettingsEntries(entries);
    onStored();
  },
});
for (const file of ['generators.js', 'game-data.js', 'during-game.js', 'board-icons.js', 'board-settings.js', 'settings-core.js']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), context);
}
const run = (source) => vm.runInContext(source, context);
// An empty profile, as loadSettings leaves it.
run('settingsSaved = settingsFrom({})');
const plain = (value) => JSON.parse(JSON.stringify(value));
const defaults = plain(run('settingsFrom({})'));

assert.equal(defaults.cellSize, 28);
assert.equal(defaults.coachSounds, 'off');
assert.equal(defaults.coachSoundVolume, 50);
assert.equal(defaults.quietWhilePlaying, true);
assert(run('SETTINGS_SCHEMA.every((s) => s.valid(s.default))'));
assert(run('new Set(SETTINGS_SCHEMA.map((s) => s.field)).size === SETTINGS_SCHEMA.length'));
for (const value of [undefined, null, [], 'bad', 42]) {
  context.stored = value;
  assert.deepEqual(plain(run('settingsFrom(stored)')), defaults);
}

for (const size of plain(run('CELL_SIZE_CHOICES'))) {
  context.size = size;
  run('settings = settingsFrom({ cellSize: size, numberDisplay: "letters", boardOffsetX: 120 }); saveSettings()');
  assert.equal(saved.size, 1, 'preferences share one settings entry');
  const exported = plain(run('cleanTransferredSettings(settings, false).settings'));
  assert.equal(exported.cellSize, size);
  context.stored = JSON.parse(JSON.stringify(saved.get('settings')));
  const reloaded = plain(run('settingsFrom(stored)'));
  assert.deepEqual(reloaded, exported, 'storage and backup use the same format');
  assert.equal(reloaded.numberDisplay, 'letters');
  assert.equal(reloaded.boardOffsetX, 120);
}
assert(saved.get('settings').cellSize > 32);

context.stored = {
  cellSize: 100000, playMode: 'missing', sessionDefinition: 'never', gameDataSwitchCost: 'yes',
  gameDataSessionMetrics: { unknown: true }, gameDataShowValues: 'yes', boardGenerator: 'missing',
  boardGeneratorParams: { unknown: { scale: 4 } },
  boardOffsetX: Infinity, boardOffsetY: -1001, numberDisplay: 'emoji',
  perfChartMode: 'unknown', boardChartMode: 'unknown', guardianAngel: 'true',
  coachSounds: 'loud', coachSoundVolume: 5, quietWhilePlaying: 'yes',
};
assert.deepEqual(plain(run('settingsFrom(stored)')), defaults);
assert.equal(run('settingsFrom({ coachSounds: "corrections", coachSoundVolume: 80, quietWhilePlaying: false }).coachSounds'), 'corrections');
assert.equal(run('settingsFrom({ coachSounds: "all", coachSoundVolume: 100, quietWhilePlaying: false }).coachSoundVolume'), 100);
assert.equal(run('settingsFrom({ coachSoundVolume: 100, quietWhilePlaying: false }).quietWhilePlaying'), false);
assert.equal(run('settingsFrom({ coachSoundVolume: 150 }).coachSoundVolume'), 50);
for (const size of [null, '64', 0, 33, 64.5, Infinity, -16]) {
  context.size = size;
  assert.equal(run('settingsFrom({ cellSize: size }).cellSize'), 28);
  assert.equal(run('cleanTransferredSettings({ cellSize: size }, true).skippedFields'), 1);
}

context.stored = {
  cellSize: 64,
  shownThings: { gameStats: false },
  boardGenerator: 'pink-noise',
  boardGeneratorParams: { 'pink-noise': { scale: 12 } },
};
run('settings = settingsFrom(stored)');
assert.equal(run('settings.shownThings.gameStats'), false);
assert.equal(run('settings.shownThings.timeTables'), true);
run('settings.boardGeneratorParams["pink-noise"].scale = 16; settings.shownThings.gameStats = true');
assert.equal(context.stored.boardGeneratorParams['pink-noise'].scale, 12);
assert.equal(context.stored.shownThings.gameStats, false);
run('saveSettings(); settings.cellSize = 16');
assert.equal(saved.get('settings').cellSize, 64, 'later RAM changes cannot alter the saved snapshot');
assert.deepEqual(plain(run('settingsFrom({})')), defaults, 'defaults cannot be mutated through settings');

assert.equal(run('settingsFrom({ reportCategories: { gameRisk: true } }).reportScope'), 'risk');
assert.equal(run('settingsFrom({ shownThings: { endVerdict: false } }).reportScope'), 'none');
assert.equal(run('settingsFrom({ reportScope: "full", shownThings: { endVerdict: false } }).reportScope'), 'full');
assert.deepEqual(plain(run('settingsFrom(Object.create({ cellSize: 96 }))')), defaults);

// One game data selection replaced the separate lifetime and session ones.
const merged = plain(run(`settingsFrom({
  gameDataLifetimeMetrics: { time: false, clickRate: false, ioe: true },
  gameDataSessionMetrics: { time: true, clickRate: false },
})`));
assert.equal(merged.gameDataMetrics.time, true, 'a measurement either old selection showed stays shown');
assert.equal(merged.gameDataMetrics.clickRate, false, 'a measurement both old selections hid stays hidden');
assert.equal(merged.gameDataMetrics.ioe, true);
assert.equal(merged.gameDataMetrics.misclickRate, defaults.gameDataMetrics.misclickRate, 'unset measurements keep their defaults');
assert(!('gameDataLifetimeMetrics' in merged) && !('gameDataSessionMetrics' in merged), 'the old selections are not kept');
assert.equal(run('settingsFrom({ gameDataMetrics: { time: false } }).gameDataMetrics.time'), false);
assert.equal(run('settingsFrom({ gameDataMetrics: { time: false } }).gameDataMetrics.clickRate'), true);
// A selection saved before a measurement's removal keeps its other choices.
const beforeRemoval = plain(run('settingsFrom({ gameDataMetrics: { time: false, flagsWithoutMultiCellChord: true } }).gameDataMetrics'));
assert.equal(beforeRemoval.time, false, 'the removed measurement does not discard the saved selection');
assert(!('flagsWithoutMultiCellChord' in beforeRemoval));
// A member of a removed panel (Replay game, Overlays, Game details) never
// reaches RAM (knownMembers), and the rest of the saved panel states stay.
const panelsBeforeRemoval = plain(run('settingsFrom({ panels: { states: true, replay: true, duringGame: false } }).panels'));
assert.equal(panelsBeforeRemoval.states, true, 'the removed replay panel does not discard the saved panel states');
assert.equal(panelsBeforeRemoval.duringGame, false);
assert(!('replay' in panelsBeforeRemoval));
const panelsBeforeOverlaysRemoval = plain(run('settingsFrom({ panels: { states: true, reviewOptions: true } }).panels'));
assert.equal(panelsBeforeOverlaysRemoval.states, true, 'the removed Overlays panel does not discard the saved panel states');
assert(!('reviewOptions' in panelsBeforeOverlaysRemoval));
const panelsBeforeDetailsRemoval = plain(run('settingsFrom({ panels: { states: true, gameDetails: true } }).panels'));
assert.equal(panelsBeforeDetailsRemoval.states, true, 'the removed Game details popover does not discard the saved panel states');
assert(!('gameDetails' in panelsBeforeDetailsRemoval));
// Row choices saved before left work split into hard and easy work keep the
// rest, and both new rows take its choice.
const rowsBeforeSplit = plain(run('settingsFrom({ duringGameRows: { leftWorkEvents: false, forkEvents: false } }).duringGameRows'));
assert.deepEqual([rowsBeforeSplit.leftHardWorkEvents, rowsBeforeSplit.leftEasyWorkEvents, rowsBeforeSplit.forkEvents],
  [false, false, false], 'a hidden left work row hides both rows that replaced it');
assert.equal(rowsBeforeSplit.movedOnEvents, defaults.duringGameRows.movedOnEvents, 'unset rows keep their defaults');
assert(!('leftWorkEvents' in rowsBeforeSplit));
assert.equal(run('settingsFrom({ duringGameRows: { leftHardWorkEvents: false } }).duringGameRows.leftEasyWorkEvents'), true);
// Choices saved under the five measurement ids renamed on 2026-10-26 keep
// their choice under the new ids, in game data and the live perf charts.
const renamedMetrics = plain(run(`settingsFrom({ gameDataMetrics: { time: false, correctness: false, moveTime: false,
  unusedMarkShare: false, excessGameRisk: true, modeledLifeGap: true } }).gameDataMetrics`));
assert.deepEqual([renamedMetrics.time, renamedMetrics.boardChangingClickShare, renamedMetrics.timeBeforeMove,
  renamedMetrics.unusedFlagShare, renamedMetrics.excessGameRiskRate, renamedMetrics.modeledLifeGapRate],
[false, false, false, false, true, true], 'a selection under the old ids is kept, not discarded');
assert(['correctness', 'moveTime', 'unusedMarkShare', 'excessGameRisk', 'modeledLifeGap'].every((id) => !(id in renamedMetrics)));
const renamedOld = plain(run('settingsFrom({ gameDataLifetimeMetrics: { correctness: false }, gameDataSessionMetrics: { correctness: false } }).gameDataMetrics'));
assert.equal(renamedOld.boardChangingClickShare, false, 'the separate selections migrate through the new ids too');
const renamedRows = plain(run(`settingsFrom({ duringGameRows: { correctness: true, excessGameRisk: true,
  modeledLifeGap: true, leftWorkEvents: false } }).duringGameRows`));
assert.deepEqual([renamedRows.boardChangingClickShare, renamedRows.excessGameRiskRate, renamedRows.modeledLifeGapRate,
  renamedRows.leftHardWorkEvents], [true, true, true, false]);

// Preset board sizes (Beginner, Intermediate, Expert) pair freely with any
// play mode and save without altering customBoard.
run('settings = settingsFrom({})');
run('loadSettings({ settings: { difficulty: "expert", playMode: "angelic", customBoard: { width: 12, height: 12, mines: 20 } } })');
assert.deepEqual(plain(run('[settings.difficulty, settings.playMode, settings.customBoard]')),
  ['expert', 'angelic', { width: 12, height: 12, mines: 20 }]);
run('settings.difficulty = "beginner"; settings.playMode = "mine-marking"; saveSettings()');
assert.deepEqual([saved.get('settings').difficulty, saved.get('settings').playMode],
  ['beginner', 'mine-marking']);
run('loadSettings({ settings: { difficulty: "expert", playMode: "standard" } })');
assert.deepEqual(plain(run('[settings.difficulty, settings.playMode]')), ['expert', 'standard']);
// Game data's board traits followed the This board table switches until
// configure chose them (2026-10-14).
assert.deepEqual(defaults.gameDataBoardTraits, plain(run('GAME_DATA_BOARD_TRAIT_DEFAULTS')));
assert.equal(defaults.gameDataBoardTraits.workSpread, false, '3BV spread stays off by default');
assert.deepEqual(plain(run(`settingsFrom({ shownThings: {
  exactHZiNi: false, workSpreadTable: true, boardShapeTables: false, largestIsland: true,
} }).gameDataBoardTraits`)), {
  bv3: true, zini: true, maxAdjacent: true, hzini: false, workSpread: true, zeroOneShare: true,
  zeroOpeningCoverage: true, islandCount: false, largestIsland: false, zeroCount: false,
}, 'a saved profile starts from what its table switches showed');
assert.equal(run('settingsFrom({ shownThings: { largestIsland: true } }).gameDataBoardTraits.largestIsland'), true);
assert.equal(run('settingsFrom({ gameDataBoardTraits: { hzini: true }, shownThings: { exactHZiNi: false } }).gameDataBoardTraits.hzini'),
  true, 'a saved board-trait selection wins over the table switches');
assert.equal(run('settingsFrom({ gameDataBoardTraits: { hzini: false } }).gameDataBoardTraits.bv3'), true,
  'unset traits keep their defaults');
assert.deepEqual(plain(run('settingsFrom({ gameDataBoardTraits: { unknown: true } }).gameDataBoardTraits')),
  defaults.gameDataBoardTraits);
assert.equal(defaults.gameDataPool, 'all', 'game data compares against all games by default');
for (const pool of plain(run('GameData.pools.map((p) => p.id)'))) {
  context.pool = pool;
  assert.equal(run('settingsFrom({ gameDataPool: pool }).gameDataPool'), pool, 'valid pool kept: ' + pool);
}
assert.equal(run('settingsFrom({ gameDataPool: "day" }).gameDataPool'), 'all');
assert.equal(run('settingsFrom({ gameDataPool: "lifetime" }).gameDataPool'), 'all');
assert.equal(run('settingsFrom({ gameDataBandPool: "session" }).gameDataPool'), 'session',
  'saved band session pool migrates to session');
assert.equal(run('settingsFrom({ gameDataBandPool: "lifetime" }).gameDataPool'), 'all');
assert.equal(run('settingsFrom({ gameDataBandPool: "day" }).gameDataPool'), 'all');
assert.equal(run('settingsFrom({ gameDataDistributions: true, gameDataDistributionPools: "session" }).gameDataPool'), 'session',
  'saved distributions session pool migrates to session');
assert.equal(run('settingsFrom({ gameDataDistributions: true, gameDataDistributionPools: "both" }).gameDataPool'), 'all');
assert.equal(run('settingsFrom({ gameDataPool: "board:bv3", gameDataBandPool: "session" }).gameDataPool'), 'board:bv3',
  'explicit gameDataPool wins over retired pool fields');
assert.equal(run('!("gameDataBandPool" in settingsFrom({ gameDataBandPool: "session" }))'), true);
assert.equal(run('!("gameDataDistributionPools" in settingsFrom({ gameDataDistributionPools: "both" }))'), true);
assert.deepEqual(defaults.gameDataScopedRows, [], 'scoped performance rows are empty by default');
assert.deepEqual(plain(run('settingsFrom({ gameDataScopedRows: [{ metric: "time", pool: "board:bv3" }, { metric: "clickRate", pool: "past-week" }] }).gameDataScopedRows')),
  [{ metric: 'time', pool: 'board:bv3' }, { metric: 'clickRate', pool: 'past-week' }]);
for (const bad of [
  'bad',
  [{ metric: 'time', pool: 'all' }],
  [{ metric: 'unknown', pool: 'board:bv3' }],
  [{ metric: 'time', pool: 'board:unknown' }],
  [{ metric: 'time', pool: 'board:bv3', extra: 1 }],
  [{ metric: 'time', pool: 'board:bv3' }, { metric: 'time', pool: 'board:bv3' }],
]) {
  context.bad = bad;
  assert.deepEqual(plain(run('settingsFrom({ gameDataScopedRows: bad }).gameDataScopedRows')), [],
    'invalid scoped rows rejected: ' + JSON.stringify(bad));
}

// Mine styles: the setting offers exactly the drawn styles, classic first
// and by default, and every style draws a mine and a crossed-out wrong flag.
const mineStyleIds = plain(run('MINE_STYLES.map((style) => style.id)'));
assert.equal(mineStyleIds.length, 5);
assert.equal(new Set(mineStyleIds).size, 5);
assert.equal(defaults.mineStyle, 'classic');
assert.equal(mineStyleIds[0], 'classic');
assert.deepEqual(plain(run('MINE_STYLE_CHOICES.map(([id]) => id)')), mineStyleIds);
for (const id of mineStyleIds) {
  context.id = id;
  assert.equal(run('settingsFrom({ mineStyle: id }).mineStyle'), id);
  assert.match(run('mineSvg(id)'), /^<svg viewBox="0 0 16 16"( class="mine-full-size")?>.*<\/svg>$/);
  assert(run('wrongFlagSvg(id)').includes('stroke="#ff0000"'));
}
assert.equal(run('settingsFrom({ mineStyle: "skull" }).mineStyle'), 'classic');

// Flags: five styles, a size slider and a color-strength slider; the
// defaults are the classic flag, which the problems page also draws. Mine
// and number sizes are sliders too, defaulting to the glyphs' own size;
// mines never grow past it.
const flagStyleIds = plain(run('FLAG_STYLES.map((style) => style.id)'));
assert.equal(flagStyleIds.length, 5);
assert.equal(new Set(flagStyleIds).size, 5);
assert.deepEqual(plain(run('FLAG_STYLE_CHOICES.map(([id]) => id)')), flagStyleIds);
assert.deepEqual([defaults.flagStyle, defaults.flagSize, defaults.flagIntensity],
  plain(run('[CLASSIC_FLAG.style, CLASSIC_FLAG.sizePercent, CLASSIC_FLAG.intensityPercent]')));
assert.deepEqual([defaults.mineSize, defaults.numberSize], [100, 100]);
for (const [field, good, bad] of [['flagSize', [20, 45, 100], [15, 47, 105, 45.5, '45']],
  ['flagIntensity', [10, 50, 100], [0, 55, 110, '100']],
  ['mineSize', [50, 75, 100], [45, 72, 105, '100']],
  ['numberSize', [50, 100, 120], [45, 102, 125, 100.5, '100']]]) {
  context.field = field;
  for (const value of good) {
    context.value = value;
    assert.equal(run('settingsFrom({ [field]: value })[field]'), value, field + ' keeps ' + value);
  }
  for (const value of bad) {
    context.value = value;
    assert.equal(run('settingsFrom({ [field]: value })[field]'), defaults[field], field + ' rejects ' + value);
  }
}
assert.equal(run('flagColor(100)'), run('FLAG_COLOR'), 'full strength is the reserved magenta');
assert.notEqual(run('flagColor(50)'), run('FLAG_COLOR'));
for (const id of flagStyleIds) {
  context.id = id;
  const svg = run('flagSvg(id, 100)');
  assert.match(svg, /^<svg viewBox="0 0 16 16" class="flag">.*<\/svg>$/);
  assert(svg.includes('#ff00ff'), id + ' draws in the flag color');
  assert(run('flagSvg(id, 30)').includes(run('flagColor(30)')), id + ' follows the color strength');
}
assert.throws(() => run('flagSvg("banner", 100)'), /unknown flag style: banner/);
assert.throws(() => run('mineSvg("skull")'), /unknown mine style: skull/);

// Co-op sharing status: open | observe | private, migrating legacy coopAllowJoin.
assert.equal(defaults.coopStatus, 'open');
for (const st of ['open', 'observe', 'private']) {
  context.st = st;
  assert.equal(run('settingsFrom({ coopStatus: st }).coopStatus'), st);
}
assert.equal(run('settingsFrom({ coopStatus: "bogus" }).coopStatus'), 'open');
assert.equal(run('settingsFrom({ coopAllowJoin: false }).coopStatus'), 'private');
assert.equal(run('settingsFrom({ coopAllowJoin: true }).coopStatus'), 'open');
assert.equal(run('settingsFrom({ coopStatus: "observe", coopAllowJoin: false }).coopStatus'), 'observe');
assert.equal(run('!("coopAllowJoin" in settingsFrom({ coopAllowJoin: false }))'), true);

console.log('settings-state: shared validation, defaults, migration, isolation, and backup round trips passed');

const choices = {
  sessionDefinition: 'past30min', gameDataShowValues: false,
  gameDataMetrics: { ...defaults.gameDataMetrics, fastclickGap: false, ioe: true },
  gameDataBoardTraits: { ...defaults.gameDataBoardTraits, hzini: false, largestIsland: true },
  gameDataPool: 'board:bv3',
  gameDataScopedRows: [{ metric: 'time', pool: 'board:bv3' }, { metric: 'time', pool: 'past-week' }, { metric: 'clickRate', pool: 'board:zeroCount' }],
  gameDataDistributions: true,
  difficulty: 'custom', customBoard: { width: 24, height: 12, mines: 45 },
  customBoardDraft: { width: '25', height: '12', mines: '45' },
  playerStates: [{ name: 'new mouse', active: true }, { name: 'sleepy', active: false }],
  pathView: 'click-speed', replayOverlays: { moves: false, mines: false, probs: true, pointless: true, purposeful: true, movement: true },
  trialSpeedBucketMs: 375, resultView: 'scores',
  mineSize: 70, numberSize: 115,
  replayPosition: { endedAt: 12345, step: 7 },
  panels: { boardPosition: true, states: true, generatorParams: true, importHistory: true, dataFormat: true,
    duringGame: false, gamePerformance: false, boardTraits: false, motionStats: true,
    resultAnalysis: false,
    sessionSummary: false, recentPlacements: false, winRateStretches: false, gameStats: false, rankTables: false,
    boardTables: false, perfCharts: false, boardCharts: false, relationships: false },
  trialSections: { '123:identity:1': false, '123:action:456': true },
  drafts: { stateName: 'draft', historyImport: '{', preferencesImport: '{' },
  viewPosition: { pageX: 14, pageY: 400, focusId: 'custom-width' },
  coopStatus: 'observe',
};
context.choices = choices;
// A fresh profile: a save writes only the fields that changed.
saved.clear();
run('settingsSaved = settingsFrom({}); settings = settingsFrom({}); updateSettings(choices)');
context.storedChoices = saved.get('settings');
const savedChoices = plain(run('settingsFrom(storedChoices)'));
for (const [key, value] of Object.entries(choices)) assert.deepEqual(savedChoices[key], value, key + ' reads back as chosen');
const preferenceFile = run('exportPreferences()');
run('settings = settingsFrom({})');
context.preferenceFile = preferenceFile;
run('importPreferences(preferencesFromText(preferenceFile))');
context.storedChoices = saved.get('settings');
assert.deepEqual(plain(run('settings')), plain(run('settingsFrom(storedChoices)')));

// Another tab's save between this page's read and its next save survives:
// this page writes only the fields it changed, and a field neither page
// changed is not written at all.
saved.set('settings', { ...saved.get('settings'), cellSize: 32, coopStatus: 'private' });
run('settings.boardOffsetX = 33; saveSettings()');
assert.deepEqual([saved.get('settings').cellSize, saved.get('settings').coopStatus, saved.get('settings').boardOffsetX],
  [32, 'private', 33], 'a save keeps fields another tab stored');
assert.equal(plain(run('settings')).cellSize, defaults.cellSize, 'this page keeps showing its own copy');
run('settings.coopStatus = "open"; saveSettings()');
assert.equal(saved.get('settings').coopStatus, 'open', 'the later change to the same field wins');
// Members of a field of independent choices are saved one by one, so a
// panel another tab opened stays open when this page opens another.
saved.set('settings', { ...saved.get('settings'), panels: { ...saved.get('settings').panels, importHistory: true } });
run('settings.panels.states = !settings.panels.states; saveSettings()');
assert.deepEqual([saved.get('settings').panels.importHistory, saved.get('settings').panels.states],
  [true, plain(run('settings')).panels.states], 'a member another tab saved stays');
const writesBefore = entryWrites;
run('saveSettings()');
assert.equal(entryWrites, writesBefore, 'an unchanged save writes nothing');
// A change whose save failed is written again by the next save, even one
// that changes nothing else; so is a member's change.
heldSaves = [];
run('settings.boardOffsetX = 44; settings.panels.importHistory = !settings.panels.importHistory; saveSettings()');
releaseSaves([false]);
assert.equal(saved.get('settings').boardOffsetX, 33, 'the failed save stored nothing');
assert.notEqual(saved.get('settings').panels.importHistory, plain(run('settings')).panels.importHistory);
run('saveSettings()');
assert.deepEqual([saved.get('settings').boardOffsetX, saved.get('settings').panels.importHistory],
  [44, plain(run('settings')).panels.importHistory], 'the next save writes the failed changes');
// Overlapping saves: a change undone while its save is in flight is
// written back, and the store ends as the page shows.
heldSaves = [];
run('settings.boardOffsetX = 55; saveSettings(); settings.boardOffsetX = 44; settings.coopStatus = "private"; saveSettings()');
releaseSaves([true, true]);
assert.deepEqual([saved.get('settings').boardOffsetX, saved.get('settings').coopStatus], [44, 'private'],
  'the second save undoes the first');
// The first of two overlapping saves fails: its change is written by the
// next save, while the second save's change is already stored.
heldSaves = [];
run('settings.boardOffsetX = 66; saveSettings(); settings.coopStatus = "open"; saveSettings()');
releaseSaves([false, true]);
assert.deepEqual([saved.get('settings').boardOffsetX, saved.get('settings').coopStatus], [44, 'open']);
run('saveSettings()');
assert.deepEqual([saved.get('settings').boardOffsetX, saved.get('settings').coopStatus], [66, 'open'],
  'the failed change is written by the next save');
const writesAfterRetry = entryWrites;
run('saveSettings()');
assert.equal(entryWrites, writesAfterRetry, 'once written, nothing is written again');
// A newer save that fails at once while an older one of the same path is
// still in flight: the older one's success stores the older value, so the
// newer change stays unsaved and the next save writes it.
heldSaves = [];
run('settings.boardOffsetX = 88; saveSettings()');
failNextSaveAtOnce = true;
run('settings.boardOffsetX = 89; saveSettings()');
releaseSaves([true]);
assert.equal(saved.get('settings').boardOffsetX, 88, 'the older save stored its value');
let storedReport = null;
run('saveSettingsFields(settings, (stored) => { lastStoredReport = stored; })');
storedReport = run('lastStoredReport');
assert.equal(saved.get('settings').boardOffsetX, 89, 'the newer failed change is written by the next save');
assert.equal(storedReport, true);
// A failed save followed by a stored save of the same path: the later
// save's value stands, so another tab's still later value of it survives
// this page's next save of something else.
heldSaves = [];
run('settings.boardOffsetX = 77; saveSettings(); settings.boardOffsetX = 78; saveSettings()');
releaseSaves([false, true]);
assert.equal(saved.get('settings').boardOffsetX, 78);
saved.set('settings', { ...saved.get('settings'), boardOffsetX: 2 });
run('settings.coopStatus = "private"; saveSettings()');
assert.deepEqual([saved.get('settings').boardOffsetX, saved.get('settings').coopStatus], [2, 'private'],
  'a path a later save stored is not written again');
// An import reports stored only once every change it relies on is: its own
// save, and any earlier save in flight carrying a value it then left out.
const importSettled = (source, outcomes) => {
  heldSaves = [];
  run('importSettled = []; importPreferences(' + JSON.stringify(source) + ', (stored) => importSettled.push(stored))');
  const before = plain(run('importSettled'));
  releaseSaves(outcomes);
  return [before, plain(run('importSettled'))];
};
assert.deepEqual(importSettled({ boardOffsetX: 3 }, [true]), [[], [true]], 'a committed import is stored');
assert.deepEqual(importSettled({ boardOffsetX: 4 }, [false]), [[], [false]], 'a failed import is not');
run('saveSettings()');
heldSaves = [];
run('settings.boardOffsetX = 5; saveSettings(); importSettled = []; importPreferences({ boardOffsetX: 5 }, (stored) => importSettled.push(stored))');
assert.deepEqual(plain(run('importSettled')), [], 'with nothing new to write, an import waits for the save carrying it');
releaseSaves([false]);
assert.deepEqual(plain(run('importSettled')), [false]);
run('saveSettings()');
heldSaves = [];
run('settings.boardOffsetX = 6; saveSettings(); importSettled = []; importPreferences({ boardOffsetX: 6, coopStatus: "open" }, (stored) => importSettled.push(stored))');
releaseSaves([false, true]);
assert.deepEqual(plain(run('importSettled')), [false], 'an earlier save that failed leaves the import unstored');
run('saveSettings()');
assert.deepEqual([saved.get('settings').boardOffsetX, saved.get('settings').coopStatus], [6, 'open']);
assert.deepEqual(importSettled({ boardOffsetX: 6 }, []), [[true], [true]], 'nothing new and nothing in flight is stored');
// A retry of the failed value still in flight when the import commits
// leaves the import unstored, and the retry failing too keeps it marked.
heldSaves = [];
run('settings.boardOffsetX = 8; saveSettings(); importSettled = []; importPreferences({ boardOffsetX: 8, coopStatus: "private" }, (stored) => importSettled.push(stored))');
releaseFirstSave(false);
run('saveSettings()');
releaseSaves([true, false]);
assert.deepEqual(plain(run('importSettled')), [false], 'a pending retry does not count as stored');
run('saveSettings()');
assert.deepEqual([saved.get('settings').boardOffsetX, saved.get('settings').coopStatus], [8, 'private']);
assert.equal(saved.size, 1, 'preferences transfer never writes history or traces');
// A stored generator parameter no board can use (a fractional letter count,
// accepted before whole counts were required) costs only itself: the other
// generators' overrides and its own valid ones load, it is reported, and the
// next save keeps every valid one.
saved.set('settings', {
  boardGenerator: 'letterforms',
  boardGeneratorParams: { letterforms: { letters: 2.5, contrast: 3 }, 'pink-noise': { scale: 12 } },
});
run(`loadSettings({ settings: ${JSON.stringify(saved.get('settings'))} })`);
assert.deepEqual(plain(run('settings.boardGeneratorParams')), { letterforms: { contrast: 3 }, 'pink-noise': { scale: 12 } },
  'one bad value costs only itself');
assert.deepEqual(reportedErrors.splice(0), ['Stored setting ignored: Letterforms letters 2.5 is not a whole number '
  + 'from 1 to 6, so boards use 1 until a generator parameter is next changed']);
run('settings.boardGeneratorParams["pink-noise"].scale = 16; saveSettings()');
assert.deepEqual(saved.get('settings').boardGeneratorParams, { letterforms: { contrast: 3 }, 'pink-noise': { scale: 16 } },
  'the next save keeps the valid overrides and drops only the bad value');
run(`loadSettings({ settings: ${JSON.stringify(saved.get('settings'))} })`);
assert.deepEqual(reportedErrors, [], 'once saved without it, nothing is reported');
const beforeBadImport = run('exportPreferences()');
assert.throws(() => run(`preferencesFromText('{"difficulty":"not-a-preset"}')`), /invalid preference/);
assert.throws(() => run(`preferencesFromText('{"playMode":"coop"}')`), /invalid preference/);
assert.throws(() => run(`preferencesFromText('{"history":{}}')`), /unknown preference/);
assert.equal(run('exportPreferences()'), beforeBadImport, 'invalid imports are atomic');

// Co-op is a transient live session: legacy stored playMode:'coop' normalizes
// to standard on load, updateSettings rejects playMode:'coop', and
// settingsStorageOverlay keeps solo board/mode fields in storage while
// unrelated edits (Zoom, viewPosition, coopName, coopStatus) still save.
run('loadSettings({ settings: { difficulty: "expert", playMode: "coop" } })');
assert.deepEqual(plain(run('[settings.difficulty, settings.playMode]')), ['expert', 'standard'],
  'legacy stored playMode:coop normalizes to standard');
assert.throws(() => run('updateSettings({ playMode: "coop" })'), /invalid preference/);

saved.set('settings', {
  difficulty: 'intermediate',
  playMode: 'angelic',
  customBoard: { width: 12, height: 10, mines: 18 },
  customBoardDraft: { width: '12', height: '10', mines: '18' },
  boardGenerator: 'pink-noise',
  boardGeneratorParams: { 'pink-noise': { scale: 12 } },
  cellSize: 28,
  coopName: 'SoloName',
  coopStatus: 'open',
});
run(`loadSettings({ settings: ${JSON.stringify(saved.get('settings'))} })`);
run(`settingsStorageOverlay = {
  playMode: settings.playMode,
  difficulty: settings.difficulty,
  customBoard: { ...settings.customBoard },
  customBoardDraft: { ...settings.customBoardDraft },
  boardGenerator: settings.boardGenerator,
  boardGeneratorParams: structuredClone(settings.boardGeneratorParams),
};
settings.playMode = 'coop';
settings.difficulty = 'custom';
settings.customBoard = { width: 8, height: 2, mines: 1 };
settings.customBoardDraft = { width: '8', height: '2', mines: '1' };
settings.boardGenerator = 'uniform';
settings.boardGeneratorParams['pink-noise'].scale = 20;`);
run('settings.cellSize = 32; saveSettings();');
run('updateSettings({ coopName: "CoopName", coopStatus: "private", viewPosition: { pageX: 0, pageY: 140, focusId: null } });');
assert.deepEqual(plain(run('[settings.playMode, settings.difficulty, settings.customBoard, settings.boardGenerator, settings.cellSize, settings.coopName, settings.coopStatus]')),
  ['coop', 'custom', { width: 8, height: 2, mines: 1 }, 'uniform', 32, 'CoopName', 'private'],
  'live Co-op RAM fields stay active across saves');
assert.deepEqual(
  [saved.get('settings').playMode, saved.get('settings').difficulty, saved.get('settings').customBoard,
    saved.get('settings').boardGenerator, saved.get('settings').boardGeneratorParams['pink-noise'].scale,
    saved.get('settings').cellSize, saved.get('settings').coopName, saved.get('settings').coopStatus],
  ['angelic', 'intermediate', { width: 12, height: 10, mines: 18 }, 'pink-noise', 12, 32, 'CoopName', 'private'],
  'storage keeps solo mode/board/generator while persisting non-overlaid prefs');
assert.equal(JSON.parse(run('exportPreferences()')).playMode, 'angelic', 'export never writes playMode:coop');
run(`loadSettings({ settings: ${JSON.stringify(saved.get('settings'))} })`);
assert.equal(run('settingsStorageOverlay'), null, 'loadSettings resets transient overlay');
console.log('settings-state: all board, view, draft, tag, and independent preference-transfer choices passed');
