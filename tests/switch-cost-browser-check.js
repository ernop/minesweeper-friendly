'use strict';
// Button switch cost on training.html and per-game flag->chord gap on index.html
// in a real browser:
// - Empty DB on training.html keeps #training-switch-cost hidden.
// - Under 30 flagged standard games shows the minimum-games status with not measured.
// - 80 synthetic flagged standard games + no-mark and flag-blocked games: worker
//   excludes no-mark/flag-blocked games, restricts to short-range flag/chord
//   pairs (<= 2 cells), matches Node SwitchCost.fit + perGame + compare,
//   renders pure black neutral text, and never overflows on desktop or mobile.
// - Game page has no legacy .switch-cost-line and shows per-game flag->chord gap
//   in Game Data for flagged wins (and hides it on no-mark wins).
//
// Pages are served from the working tree by request routing under the exact
// test origin; every other request is aborted. Chromium only: Firefox does
// not route the requests a worker makes itself (importScripts).
//
// Usage: node tests/switch-cost-browser-check.js PLAYWRIGHT_CORE_DIR CHROMIUM [TRAINING_SHOT.png] [GAME_DATA_SHOT.png]
const assert = require('node:assert/strict');
const { chromium } = require(process.argv[2]);
const SwitchCost = require('../switch-cost.js');
const TrainingCore = require('../training-core.js');
const Solver = require('../solver.js');
const GameRandom = require('../rng.js');
const { switchCostFixtureGames } = require('./switch-cost-fixture.js');

const trainingShotPath = process.argv[4];
const gameDataShotPath = process.argv[5];
const { TEST_ORIGIN, serveCheckout, gotoStored, reloadStored } = require('./test-origin.js');

const ORIGIN = new URL(TEST_ORIGIN).origin;
const deps = { training: TrainingCore, randomPlacement: Solver.randomPlacement, fromSeed: GameRandom.fromSeed,
  rngVersion: GameRandom.VERSION };

const refused = [];
const serveWorkingTree = (context) => serveCheckout(context, refused);

function storeGames(page, games) {
  return page.evaluate((list) => new Promise((resolve, reject) => {
    const tx = db.transaction([RECORD_STORE, TRACE_STORE], 'readwrite');
    for (const { key, record, trace } of list) {
      tx.objectStore(RECORD_STORE).put(record, [key, record.endedAt]);
      if (trace) {
        tx.objectStore(TRACE_STORE).put({ ...trace, sampleT: Float64Array.from(trace.sampleT),
          sampleX: Float32Array.from(trace.sampleX), sampleY: Float32Array.from(trace.sampleY) });
      }
    }
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  }), games);
}

function signedNumber(value, digits) {
  const text = Math.abs(value).toFixed(digits);
  return (value < 0 && Number(text) !== 0 ? '\u2212' : '+') + text;
}
const signedMs = (value) => signedNumber(value, 0) + ' ms';
const signedBoardSeconds = (ms) => signedNumber(ms / 1000, Math.abs(ms) < 9995 ? 2 : 1) + ' s';

async function nodeExpected(games) {
  const flagged = games.filter(({ record }) => record.evaluationPending !== true
    && record.flagsPlaced > 0 && !record.flagsBlocked);
  const candidates = [...flagged].sort((a, b) => b.record.endedAt - a.record.endedAt);
  const gameOf = ({ key, record, trace }) => {
    if (!trace) return null;
    const all = SwitchCost.gameRows(trace, record.outcome, SwitchCost.KEYS[key], deps).rows;
    return { endedAt: record.endedAt, key, rows: SwitchCost.shortRangeRows(all) };
  };
  const windows = await SwitchCost.windows(candidates, gameOf);
  const fitPool = (pool) => {
    const fit = SwitchCost.fit(pool);
    return { ...fit, perGame: SwitchCost.perGame(pool, fit) };
  };
  const latest = fitPool(windows.latest);
  const earlier = fitPool(windows.earlier);
  return { latest, earlier, comparison: SwitchCost.compare(latest, earlier) };
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.argv[3], headless: true, args: ['--no-sandbox'] });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    await serveWorkingTree(context);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.stack || error.message));
    // This check serves files only, so the game page's open-games probe gets a
    // 404, which it shows as co-op unavailable, and Chromium also logs that
    // response. Any other failed load still counts.
    const coopProbe = ORIGIN + '/api/coop/info';
    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      if (message.location().url === coopProbe && message.text().includes('status of 404')) return;
      errors.push(message.text());
    });

    // 1. Empty training.html: #training-switch-cost stays hidden.
    await gotoStored(page, ORIGIN + '/training.html');
    await page.waitForFunction(() => document.getElementById('training-switch-cost').dataset.status === 'empty');
    assert.equal(await page.locator('#training-switch-cost').isVisible(), false, 'hidden with 0 flagged standard games');

    // 2. Under minimum (< 30 flagged standard games): section shows minimum message.
    const fixture = switchCostFixtureGames();
    await storeGames(page, fixture.slice(0, 12));
    await reloadStored(page);
    await page.waitForFunction(() => document.getElementById('training-switch-cost').dataset.status === 'ready');
    assert.equal(await page.locator('#training-switch-cost').isVisible(), true);
    const fewText = await page.locator('#training-switch-cost').innerText();
    assert.match(fewText, /Needs at least 30 flagged standard games/);
    assert.match(fewText, /extra time per switch\s+not measured\s+not measured/);

    // 3. Full 80 flagged games + 5 no-mark games + 2 flag-blocked games.
    const baseEndedAt = fixture.at(-1).record.endedAt + 100000;
    const excluded = [
      ...Array.from({ length: 5 }, (_, i) => ({
        key: '16x16/40@standard',
        record: { ...fixture[0].record, endedAt: baseEndedAt + i * 1000, flagsPlaced: 0 },
        trace: null,
      })),
      ...Array.from({ length: 2 }, (_, i) => ({
        key: '9x9/10@standard',
        record: { ...fixture[2].record, endedAt: baseEndedAt + 10000 + i * 1000, flagsPlaced: 4, flagsBlocked: true },
        trace: null,
      })),
    ];
    const allGames = [...fixture, ...excluded];
    await storeGames(page, [...fixture.slice(12), ...excluded]);
    await reloadStored(page);
    await page.waitForFunction(() => document.getElementById('training-switch-cost').dataset.status === 'ready');

    const expected = await nodeExpected(allGames);
    assert.equal(expected.latest.status, 'measured');
    const rows = await page.locator('#training-switch-cost table tr').evaluateAll((trs) =>
      trs.map((tr) => [...tr.cells].map((cell) => cell.textContent)));
    const rowByName = (name) => rows.find((r) => r[0] === name);
    assert.deepEqual(rows[0], ['measure', 'latest 500', 'earlier 500']);
    assert.equal(rowByName('extra time per switch')[1],
      signedMs(expected.latest.msPerSwitch) + ' (95% ' + signedNumber(expected.latest.msPerSwitchLow, 0)
      + ' to ' + signedNumber(expected.latest.msPerSwitchHigh, 0) + ' ms)');
    assert.equal(rowByName('relative change')[1],
      signedNumber(expected.latest.percent, 1) + '% (95% ' + signedNumber(expected.latest.percentLow, 1)
      + '% to ' + signedNumber(expected.latest.percentHigh, 1) + '%)');
    assert.equal(rowByName('median switched gap')[1], Math.round(expected.latest.medianSwitchMs) + ' ms');
    assert.equal(rowByName('short-range pairs that switch')[1], Math.round(expected.latest.switchShare * 100) + '%');
    for (const [name, key] of [['Beginner', '9x9/10@standard'], ['Intermediate', '16x16/40@standard'], ['Expert', '30x16/99@standard']]) {
      assert.equal(rowByName('per ' + name + ' flagged game')[1],
        signedBoardSeconds(expected.latest.perGame[key].meanMs));
    }
    assert.equal(rowByName('measured flagged games')[1],
      expected.latest.games + ' (' + expected.latest.transitions.toLocaleString() + ' pairs)');

    const flaggedCount = allGames.filter(({ record }) => record.flagsPlaced > 0 && !record.flagsBlocked).length;
    const skippedCount = allGames.length - flaggedCount;
    const sectionText = await page.locator('#training-switch-cost').innerText();
    assert.match(sectionText, new RegExp('Counted ' + flaggedCount + ' flagged standard games; skipped ' + skippedCount + ' no-mark or flag-blocked standard games\\.'));
    assert.match(sectionText, /Earlier 500 needs at least 30 older measured games before comparing/);

    // Pure black neutral text inside #training-switch-cost.
    const nonBlack = await page.evaluate(() => {
      const offenders = [];
      for (const el of document.querySelectorAll('#training-switch-cost *')) {
        const ownText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim() !== '');
        if (!ownText || el.getClientRects().length === 0) continue;
        const color = getComputedStyle(el).color;
        if (color !== 'rgb(0, 0, 0)') offenders.push(el.tagName + ' ' + color + ' ' + el.textContent.slice(0, 40));
      }
      return offenders;
    });
    assert.deepEqual(nonBlack, [], 'switch cost text is pure black');
    if (trainingShotPath) await page.locator('#training-switch-cost').screenshot({ path: trainingShotPath });

    // The verdict tests and reports the relative change per switch, so it
    // agrees with itself even when each window's median switched gap moves
    // extra ms per switch the other way (then a note says why).
    const fitOf = (beta, se, medianSwitchMs) => {
      const percent = (b) => 100 * Math.expm1(b);
      const ms = (b) => medianSwitchMs * -Math.expm1(-b);
      const z = 1.959963984540054;
      return { status: 'measured', games: 500, transitions: 9000, beta, se, medianSwitchMs, switchShare: 0.4,
        percent: percent(beta), percentLow: percent(beta - z * se), percentHigh: percent(beta + z * se),
        msPerSwitch: ms(beta), msPerSwitchLow: ms(beta - z * se), msPerSwitchHigh: ms(beta + z * se), perGame: null };
    };
    const verdictCases = [
      [fitOf(0.05, 0.01, 600), fitOf(0.15, 0.01, 150),
        'Change from earlier 500 to latest 500 games: the relative change per switch went from +16.2% to +5.1%, so a '
        + 'switched press against a same-button press changed by \u22129.5% (95% interval \u221212.0% to \u22127.0%) \u2014 '
        + 'the interval excludes zero: switching costs less. Extra time per switch went from +21 ms to +29 ms '
        + 'because it is the relative change applied to each window\'s median switched gap (150 ms earlier, 600 ms '
        + 'latest); the test compares the relative change.'],
      [fitOf(0.15, 0.01, 150), fitOf(0.05, 0.01, 600),
        'Change from earlier 500 to latest 500 games: the relative change per switch went from +5.1% to +16.2%, so a '
        + 'switched press against a same-button press changed by +10.5% (95% interval +7.5% to +13.6%) \u2014 '
        + 'the interval excludes zero: switching costs more. Extra time per switch went from +29 ms to +21 ms '
        + 'because it is the relative change applied to each window\'s median switched gap (600 ms earlier, 150 ms '
        + 'latest); the test compares the relative change.'],
      [fitOf(0.1, 0.05, 250), fitOf(0.08, 0.05, 250),
        'Change from earlier 500 to latest 500 games: the relative change per switch went from +8.3% to +10.5%, so a '
        + 'switched press against a same-button press changed by +2.0% (95% interval \u221211.2% to +17.2%) \u2014 '
        + 'the interval includes zero, so no reliable change yet.'],
      // An interval end near zero keeps the decimals that show it is not zero,
      // and formats the estimate at the same precision.
      [fitOf(0.128, 0.01, 250), fitOf(0.1, 0.01, 250),
        'Change from earlier 500 to latest 500 games: the relative change per switch went from +10.5% to +13.7%, so a '
        + 'switched press against a same-button press changed by +2.84% (95% interval +0.03% to +5.73%) \u2014 '
        + 'the interval excludes zero: switching costs more.'],
      // A tiny reliable change expands both window percentages and the estimate + interval so none contradict the verdict.
      [fitOf(0.1001, 0.000001, 250), fitOf(0.1, 0.000001, 250),
        'Change from earlier 500 to latest 500 games: the relative change per switch went from +10.52% to +10.53%, so a '
        + 'switched press against a same-button press changed by +0.01% (95% interval +0.01% to +0.01%) \u2014 '
        + 'the interval excludes zero: switching costs more.'],
      // Extreme tiny non-zero changes stay below the 4-decimal cap without throwing RangeError.
      [fitOf(1e-104, 0, 250), fitOf(0, 0, 250),
        'Change from earlier 500 to latest 500 games: the relative change per switch went from +0.0% to +<0.0001%, so a '
        + 'switched press against a same-button press changed by +<0.0001% (95% interval +<0.0001% to +<0.0001%) \u2014 '
        + 'the interval excludes zero: switching costs more.'],
      [fitOf(-1e-104, 0, 250), fitOf(0, 0, 250),
        'Change from earlier 500 to latest 500 games: the relative change per switch went from +0.0% to \u2212<0.0001%, so a '
        + 'switched press against a same-button press changed by \u2212<0.0001% (95% interval \u2212<0.0001% to \u2212<0.0001%) \u2014 '
        + 'the interval excludes zero: switching costs less.'],
      // A window value non-zero at 4 decimals never reads as +0.0%, in the
      // verdict or the table (audits 532, 533).
      [fitOf(8e-7, 0, 250), fitOf(4e-7, 0, 250),
        'Change from earlier 500 to latest 500 games: the relative change per switch went from +<0.0001% to +0.0001%, so a '
        + 'switched press against a same-button press changed by +<0.0001% (95% interval +<0.0001% to +<0.0001%) \u2014 '
        + 'the interval excludes zero: switching costs more.'],
      // Window values that still match at 4 decimals after a reliable change are stated as matching.
      [fitOf(0.100000001, 0, 250), fitOf(0.1, 0, 250),
        'Change from earlier 500 to latest 500 games: the relative change per switch stayed at +10.5171% to 4 decimal places, '
        + 'so a switched press against a same-button press changed by +<0.0001% (95% interval +<0.0001% to +<0.0001%) \u2014 '
        + 'the interval excludes zero: switching costs more.'],
    ];
    for (const [latest, earlier, expectedVerdict] of verdictCases) {
      const data = { totalFlaggedGames: 1000, totalStandardGames: 1000, maxCells: SwitchCost.MAX_CELLS,
        windowGames: SwitchCost.WINDOW_GAMES, minGames: SwitchCost.MIN_GAMES, latest, earlier,
        comparison: SwitchCost.compare(latest, earlier) };
      const shown = await page.evaluate((d) => {
        renderTrainingSwitchCost(d);
        const rowOf = (name) => [...document.querySelectorAll('#training-switch-cost table tr')]
          .map((tr) => [...tr.cells].map((c) => c.textContent)).find((r) => r[0] === name);
        return { verdict: document.querySelector('#training-switch-cost .training-switch-cost-verdict').textContent,
          ms: rowOf('extra time per switch'), gap: rowOf('median switched gap'), percent: rowOf('relative change') };
      }, data);
      assert.equal(shown.verdict, expectedVerdict);
      // The table shows each window's relative change exactly as the verdict does.
      const windows = /went from (\S+) to (\S+), so/.exec(shown.verdict) || /stayed at (\S+) to /.exec(shown.verdict);
      const [earlierShown, latestShown] = windows[2] === undefined ? [windows[1], windows[1]] : [windows[1], windows[2]];
      assert.deepEqual(shown.percent.slice(1).map((text) => text.split(' (')[0]), [latestShown, earlierShown]);
      assert.equal(shown.ms[1].split(' (')[0], signedMs(latest.msPerSwitch));
      assert.equal(shown.ms[2].split(' (')[0], signedMs(earlier.msPerSwitch));
      assert.deepEqual(shown.gap.slice(1), [Math.round(latest.medianSwitchMs) + ' ms', Math.round(earlier.medianSwitchMs) + ' ms']);
      if (latest.beta === 8e-7) {
        assert.deepEqual(shown.percent.slice(1), ['+0.0001% (95% +0.0001% to +0.0001%)',
          '+<0.0001% (95% +<0.0001% to +<0.0001%)']);
      }
    }

    // 3b. Both windows from stored games: 860 fixture games hold enough
    // flagged ones to fill the latest 500 and leave the earlier window more
    // than its minimum, so both fits, and the comparison, must equal Node's
    // on the same games.
    const both = switchCostFixtureGames(860);
    assert.equal(JSON.stringify(both.slice(0, fixture.length)), JSON.stringify(fixture), 'the larger fixture extends the first');
    const bothGames = [...both, ...excluded];
    assert.equal(new Set(bothGames.map(({ key, record }) => key + ' ' + record.endedAt)).size, bothGames.length,
      'every stored game has its own key');
    await storeGames(page, both.slice(fixture.length));
    await reloadStored(page);
    await page.waitForFunction(() => document.getElementById('training-switch-cost').dataset.status === 'ready');
    const bothExpected = await nodeExpected(bothGames);
    assert.equal(bothExpected.earlier.status, 'measured');
    const tableRows = () => page.locator('#training-switch-cost table tr').evaluateAll((trs) =>
      trs.map((tr) => [...tr.cells].map((cell) => cell.textContent)));
    const bothRows = await tableRows();
    const windowColumn = (fit) => [
      ['extra time per switch', signedMs(fit.msPerSwitch) + ' (95% ' + signedNumber(fit.msPerSwitchLow, 0)
        + ' to ' + signedNumber(fit.msPerSwitchHigh, 0) + ' ms)'],
      ['relative change', signedNumber(fit.percent, 1) + '% (95% ' + signedNumber(fit.percentLow, 1)
        + '% to ' + signedNumber(fit.percentHigh, 1) + '%)'],
      ['median switched gap', Math.round(fit.medianSwitchMs) + ' ms'],
      ['short-range pairs that switch', Math.round(fit.switchShare * 100) + '%'],
      ...[['Beginner', '9x9/10@standard'], ['Intermediate', '16x16/40@standard'], ['Expert', '30x16/99@standard']]
        .map(([name, key]) => ['per ' + name + ' flagged game', signedBoardSeconds(fit.perGame[key].meanMs)]),
      ['measured flagged games', fit.games + ' (' + fit.transitions.toLocaleString() + ' pairs)'],
    ];
    for (const [column, fit] of [[1, bothExpected.latest], [2, bothExpected.earlier]]) {
      for (const [name, text] of windowColumn(fit)) {
        assert.equal(bothRows.find((r) => r[0] === name)[column], text, name + ' in column ' + column);
      }
    }
    const shownVerdict = await page.locator('#training-switch-cost .training-switch-cost-verdict').textContent();
    assert.equal(shownVerdict, await page.evaluate((d) => trainingSwitchCostVerdict(d), {
      totalFlaggedGames: bothGames.filter(({ record }) => record.flagsPlaced > 0 && !record.flagsBlocked).length,
      totalStandardGames: bothGames.length, maxCells: SwitchCost.MAX_CELLS,
      windowGames: SwitchCost.WINDOW_GAMES, minGames: SwitchCost.MIN_GAMES, ...bothExpected,
    }), 'the comparison is Node\u2019s on the same games');
    assert.ok(shownVerdict.startsWith('Change from earlier ' + bothExpected.earlier.games + ' to latest '
      + bothExpected.latest.games + ' games: '), 'the windows are compared: ' + shownVerdict);

    // Phone width: the section and its table stay shown with the same values,
    // the page does not scroll sideways, and every column can be reached
    // (scrolling the table's own box if it is wider).
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.locator('#training-switch-cost table').isVisible(), true, 'the table shows at 390px');
    assert.deepEqual(await tableRows(), bothRows, 'with the same values');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false,
      'no page-level horizontal overflow at 390px');
    const reachable = await page.evaluate(() => {
      const table = document.querySelector('#training-switch-cost table');
      let box = table;
      while (box !== null && !['auto', 'scroll'].includes(getComputedStyle(box).overflowX)) box = box.parentElement;
      const inView = (column) => [...table.rows].every((tr) => {
        const rect = tr.cells[column === 'last' ? tr.cells.length - 1 : 0].getBoundingClientRect();
        return rect.width > 0 && rect.left >= 0 && rect.right <= window.innerWidth + 0.5;
      });
      if (box !== null) box.scrollLeft = 0;
      const first = inView('first');
      if (box !== null) box.scrollLeft = box.scrollWidth;
      return { first, last: inView('last') };
    });
    assert.deepEqual(reachable, { first: true, last: true }, 'the first and last columns can be brought into view');
    await page.setViewportSize({ width: 1440, height: 1000 });

    // 4. Game page: legacy .switch-cost-line is gone; flag->chord gap renders in Game Data on flagged wins only.
    await gotoStored(page, ORIGIN + '/index.html');
    await page.waitForFunction(() => typeof preferenceUIReady !== 'undefined' && preferenceUIReady && history !== null);
    assert.equal(await page.evaluate(() => 'gameDataSwitchCost' in settings), false, 'gameDataSwitchCost retired');
    await page.evaluate(() => {
      settings.shownThings.duringGame = false;
      const now = Date.now();
      const base = {
        outcome: 'win', timeMs: 12000, bv3: 14, boardChangingClicks: 18, noOpClicks: 1,
        misclicks: 0, flagsPlaced: 5, flagsRemoved: 0, unusedCorrectFlags: 0, mousePathPx: 420,
        fastclickGapMs: 150, fastclickGapVersion: GameData.FASTCLICK_GAP_VERSION,
        maxAdjacent: 3, zeroCount: 40, islandCount: 3, largestIsland: 4, playMode: 'standard',
        actionEvaluations: [], states: [],
      };
      const records = [
        { ...base, endedAt: now - 30000, timeMs: 15000, flagChordGapMs: 210 },
        { ...base, endedAt: now - 20000, timeMs: 13500, flagChordGapMs: 185 },
        { ...base, endedAt: now - 10000, timeMs: 12000, flagChordGapMs: 165 },
      ];
      history['9x9/10@standard'] = records;
      renderResult(records[2], records);
    });
    await page.waitForFunction(() => document.querySelector('.game-data-row[data-measurement="flagChordGap"]') !== null);
    assert.equal(await page.locator('.switch-cost-line').count(), 0, 'legacy switch cost line removed from game page');
    const fcRowText = await page.locator('.game-data-row[data-measurement="flagChordGap"]').innerText();
    assert.match(fcRowText, /flag→chord gap/);
    assert.match(fcRowText, /165ms/);
    if (gameDataShotPath) await page.locator('.board-time-profile').screenshot({ path: gameDataShotPath });

    // No-mark win (with 2 no-mark wins so time ranks): flag->chord gap is omitted from Game Data.
    await page.evaluate(() => {
      const records = history['9x9/10@standard'];
      const now = Date.now();
      const noMark1 = { ...records[1], endedAt: now - 5000, flagsPlaced: 0, flagChordGapMs: 185 };
      const noMark2 = { ...records[2], endedAt: now, flagsPlaced: 0, flagChordGapMs: 165 };
      const next = [...records, noMark1, noMark2];
      history['9x9/10@standard'] = next;
      renderResult(noMark2, next);
    });
    await page.waitForFunction(() => document.querySelector('.game-data-row[data-measurement="time"]') !== null
      && document.querySelector('.game-data-row[data-measurement="flagChordGap"]') === null);

    // Configure view has no legacy switch-cost checkbox.
    await page.locator('.board-time-profile button[data-view="config"]').click();
    await page.waitForFunction(() => document.querySelector('.game-data-config') !== null);
    assert.equal(await page.locator('.game-data-config input[data-option="switch-cost"]').count(), 0,
      'legacy switch cost checkbox removed from Game Data configure');

    assert.deepEqual(refused, [], 'no request left the test origin');
    assert.deepEqual(errors, [], 'no page or console errors');
    console.log('switch-cost-browser-check: training.html Button switch cost + index.html flag->chord gap passed');
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
