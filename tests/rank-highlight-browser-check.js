'use strict';
// Isolated browser profile on the permanent test origin; all fixture data
// is passed directly to renderers, never written into the player's history.
const assert = require('node:assert/strict');
const { chromium } = require(process.argv[2]);
// Usage: node tests/rank-highlight-browser-check.js PLAYWRIGHT_CORE_DIR CHROMIUM [SCREENSHOT_DIR]
// Screenshots are taken only into a SCREENSHOT_DIR given, and a failed one fails the check.
const path = require('node:path');
const shotDir = process.argv[4] || null;
const { TEST_ORIGIN: ORIGIN, assertServesCheckout, confineToTestOrigin, gotoStored } = require('./test-origin.js');

(async () => {
  await assertServesCheckout();
  const browser = await chromium.launch({
    executablePath: process.argv[3], headless: true, args: ['--no-sandbox'],
  });
  const refused = [];
  await confineToTestOrigin(browser, refused);
  try {
    const page = await browser.newPage({ viewport: { width: 1680, height: 1100 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await gotoStored(page, ORIGIN);
    await page.waitForFunction(() =>
      typeof preferenceUIReady !== 'undefined' && preferenceUIReady);
    // Each example's label, this game's rank, and the list's size.
    const examples = [
      ['first', 1, 91], ['second', 2, 1000], ['third', 3, 1000],
      ['top1', 10, 1000], ['top2', 20, 1000], ['lifetime', 32, 1080],
      ['top10', 100, 1000], ['top25', 250, 1000], ['middle', 500, 1000],
      ['3BV 42', 2, 3],
      ['near-streak', 155, 287], ['bottom10', 901, 1000],
      ['last', 1000, 1000], ['only', 1, 1], ['history', 0, 1000],
    ];
    await page.evaluate(async (examples) => {
      settings.shownThings.sessionSummary = false;
      resultRanks.classList.add('sectioned-results');
      const collector = createResultSectionCollector('postGame');
      for (const [label, rank, total] of examples) {
        const list = buildRankList(label, total, rank - 1, 'rank-grid', (index) => [
          ['rank-cell', String(index + 1)], ['time-cell', '4.901s'],
          ...(index === rank - 1 ? [['age-just-cell', 'this']]
            : [['age-num-cell age-u-w', '3.7'], ['age-unit-cell age-u-w', 'w']]),
        ]);
        list.dataset.example = label;
        collector.append('tables', list);
      }
      const now = Date.now();
      const shapes = [{ bv3: 40, maxAdjacent: 2 }, { bv3: 41, maxAdjacent: 8 }];
      const wins = shapes.flatMap((shape, group) => Array.from({ length: 20 }, (_, i) => ({
        ...shape, outcome: 'win', endedAt: now - (60 + group * 20 + i) * 864e5,
        timeMs: 1000 + i * 100 + group * 2000,
      })));
      wins.push({ ...shapes[1], outcome: 'win', endedAt: now - 1000, timeMs: 1010 });
      const current = { ...shapes[0], outcome: 'win', endedAt: now, timeMs: 1015 };
      wins.push(current);
      settings.sessionDefinition = 'pastHour';
      settings.collapseDuplicateCharts = false;
      const own = buildRecentPlacements(current, wins, now);
      await own.analysisReady;
      window.ownBoardLabels = [...own.querySelectorAll('.recent-window-cell')].map((cell) => cell.textContent);
      settings.shownThings.recentPlacementsOtherBoards = true;
      collector.append('tables', buildRecentPlacements(current, wins, now));
      await collector.ready();
      await collector.stream(resultRanks);
    }, examples);
    const ownBoardLabels = await page.evaluate(() => window.ownBoardLabels);
    assert(ownBoardLabels.includes('3BV 40'), 'this win’s board category is listed by default');
    assert(!ownBoardLabels.includes('3BV 41') && !ownBoardLabels.includes('has an 8'),
      'an earlier session board’s categories are not listed by default: ' + ownBoardLabels.join(', '));
    const details = await page.evaluate(async () => {
      const records = {};
      for (const list of document.querySelectorAll('[data-example]')) {
        const selected = list.querySelector('.me');
        const rank = selected && selected.querySelector('.rank-cell');
        const time = selected && selected.querySelector('.time-cell');
        records[list.dataset.example] = {
          band: selected && selected.dataset.rankBand,
          podium: selected && selected.dataset.rankPodium !== undefined,
          footer: list.querySelector('.rank-total').textContent,
          rankColor: rank && getComputedStyle(rank).backgroundColor,
          timeColor: time && getComputedStyle(time).backgroundColor,
          weight: rank && getComputedStyle(rank).fontWeight,
          color: rank && getComputedStyle(rank).color,
          edge: rank && getComputedStyle(rank).boxShadow,
          underline: rank && getComputedStyle(rank).textDecorationLine,
          selectedCount: list.querySelectorAll('.me').length,
        };
      }
      const summary = document.querySelector('.recent-placements');
      const row = (label) => [...summary.querySelectorAll('.rank-row')]
        .find((row) => row.querySelector('.recent-window-cell').textContent === label);
      const current = row('3BV 40');
      const earlier = row('3BV 41');
      return { records, current: {
        label: current.querySelector('.recent-standing-cell').textContent,
        rowTinted: getComputedStyle(current).backgroundColor !== 'rgba(0, 0, 0, 0)',
        rankColor: getComputedStyle(current.querySelector('.recent-current-rank')).backgroundColor,
        cells: current.children.length,
      }, earlier: {
        highlighted: earlier.classList.contains('recent-row-current'),
        standing: earlier.querySelector('.recent-standing-cell').textContent,
        band: earlier.querySelector('.recent-rank-run').dataset.rankBand,
        rankColor: getComputedStyle(earlier.querySelector('.recent-rank-run')).backgroundColor,
      }, totals: [...summary.querySelectorAll('.recent-total-cell')].map((cell) => {
        const box = cell.getBoundingClientRect();
        return { text: cell.textContent, right: Math.round(box.right),
          align: getComputedStyle(cell).textAlign };
      }) };
    });
    const records = details.records;
    // Every example is drawn, so none of them leaves its checks below.
    assert.deepEqual(Object.keys(records).sort(), examples.map(([label]) => label).sort(), 'every rank example is drawn');
    const THIS_GAME = 'rgb(135, 206, 250)';
    // A this-game row is the this-game light blue across, bold black,
    // with no edge bar or podium color: color plus "this" is the only mark;
    // standing stays in the footer.
    for (const [name, record] of Object.entries(records)) {
      if (name === 'history') continue;
      assert.equal(record.selectedCount, 1);
      assert.equal(record.rankColor, THIS_GAME, name + ' rank cell');
      assert.equal(record.timeColor, THIS_GAME, name + ' time cell');
      assert.equal(record.weight, '700');
      assert.equal(record.color, 'rgb(0, 0, 0)');
      assert.equal(record.edge, 'none', name + ' has no edge bar');
      assert.equal(record.podium, false, name + ' has no podium');
      assert.equal(record.underline, 'none');
    }
    assert.equal(records.lifetime.footer, '#32 of 1,080Top 3%');
    assert.equal(records['3BV 42'].footer, '#2 of 3Middle place');
    assert.equal(records['3BV 42'].band, 'middle');
    if (shotDir) await page.locator('[data-example="3BV 42"]').screenshot({ path: path.join(shotDir, 'rank-middle-place.png') });
    assert.equal(records['near-streak'].footer, '#155 of 287Bottom 47%');
    assert.equal(records.last.footer, '#1000 of 1,000Last place');
    assert.equal(records.only.footer, '#1 of 1Only result');
    assert.equal(records.history.selectedCount, 0);
    assert.equal(records.history.footer, '1000 total');
    assert.equal(details.current.rowTinted, false, 'ranks won rows carry no tint');
    assert.equal(details.current.rankColor, THIS_GAME, 'this game’s chip is the this-game light blue');
    assert.equal(details.current.label, 'Top 10%');
    assert.equal(details.current.cells, 5);
    assert.equal(details.earlier.highlighted, false);
    assert.equal(details.earlier.standing, 'Top 5%');
    assert.equal(details.earlier.band, undefined, 'an earlier rank carries no standing band');
    assert.equal(details.earlier.rankColor, 'rgba(0, 0, 0, 0)', 'an earlier rank is plain text');
    assert(details.totals.length > 1);
    assert(details.totals.every((total) => total.align === 'right'
      && total.right === details.totals[0].right), 'list sizes share one right edge: '
      + JSON.stringify(details.totals));
    const multi = await page.evaluate(async () => {
      const row = [...document.querySelectorAll('.recent-placements .rank-row')]
        .find((row) => row.querySelector('.recent-window-cell').textContent === 'lifetime');
      return {
        places: [...row.querySelectorAll('.recent-rank-run')].map((rank) => ({
          text: rank.textContent, band: rank.dataset.rankBand,
          color: getComputedStyle(rank).backgroundColor,
        })),
        standing: row.querySelector('.recent-standing-cell').textContent,
      };
    });
    assert.deepEqual(multi.places.map((rank) => rank.text), ['2nd', '3rd this']);
    assert.equal(multi.places[0].color, 'rgba(0, 0, 0, 0)', 'an earlier rank is plain text');
    assert.equal(multi.places[1].color, THIS_GAME);
    assert.equal(multi.standing, 'Top 5 \u2013 8%');
    for (const width of [1680, 1216, 650]) {
      await page.setViewportSize({ width, height: 1100 });
      await page.waitForTimeout(80);
      const overflow = await page.evaluate(() => [...document.querySelectorAll('.rank-list')]
        .filter((list) => list.scrollWidth > list.clientWidth + 1)
        .map((list) => list.querySelector('h4').textContent));
      assert.deepEqual(overflow, [], width + 'px table overflow');
      if (shotDir) await page.screenshot({ path: path.join(shotDir, 'rank-highlights-' + width + '.png'), fullPage: true });
    }
    const conditional = await page.evaluate(async () => {
      const now = Date.now();
      const other = Array.from({ length: 190 }, (_, i) => ({
        outcome: 'win', endedAt: now - (300 + i) * 864e5,
        timeMs: 1000 + i, bv3: 40, zini: 20, maxAdjacent: 4,
      }));
      const comparable = Array.from({ length: 9 }, (_, i) => ({
        outcome: 'win', endedAt: now - (100 + i) * 864e5,
        timeMs: 20000 + i * 1000, bv3: 80, zini: 50, maxAdjacent: 6,
      }));
      const current = { ...comparable[0], timeMs: 23500, endedAt: now };
      const records = [...other, ...comparable, current].sort((a, b) => a.endedAt - b.endedAt);
      settings.shownThings.averageCharts = false;
      settings.shownThings.relationshipCharts = false;
      settings.collapseDuplicateCharts = true;
      const draw = async (options = {}) => {
        const collector = createResultSectionCollector('postGame');
        await renderRanks(current, records, options, collector);
        await collector.ready();
      await collector.stream(resultRanks);
        return Object.fromEntries([...resultRanks.querySelectorAll('.rank-list')]
          .filter((list) => !list.classList.contains('recent-placements'))
          .map((list) => [list.querySelector('h4').textContent, {
            footer: list.querySelector('.rank-total').textContent,
            selected: list.querySelectorAll('.me').length,
          }]));
      };
      const full = await draw();
      const boardSection = resultRanks.querySelector('.result-chart-section-boardTables');
      const boardLabels = [...boardSection.querySelectorAll('h4')].map((heading) => heading.textContent);
      const summaryLabels = [...resultRanks.querySelectorAll('.recent-window-cell')]
        .map((cell) => cell.textContent);
      settings.shownThings.exactZiNi = false;
      const hidden = await draw();
      settings.shownThings.exactZiNi = true;
      const history = await draw({ historyView: true });
      await draw();
      return { full, summaryLabels, hidden, history, boardLabels,
        sectionTitle: boardSection.querySelector('h3').textContent };
    });
    assert.equal(conditional.full.lifetime.footer, '#195 of 200Bottom 3%');
    assert.equal(conditional.sectionTitle, 'This board');
    for (const label of ['3BV 80', 'ZiNi 50', 'max number 6']) {
      assert.equal(conditional.full[label].footer, '#5 of 10Top 50%');
      assert(conditional.boardLabels.includes(label));
      assert.equal(conditional.full[label].selected, 1);
      assert.equal(conditional.history[label].selected, 0);
      assert(!conditional.summaryLabels.includes(label), 'median stays in full table, outside top-tenth summary');
    }
    assert(!conditional.hidden['ZiNi 50']);
    assert(conditional.hidden['max number 6']);
    await page.setViewportSize({ width: 1680, height: 1100 });
    if (shotDir) await page.screenshot({ path: path.join(shotDir, 'board-section-1680.png'), fullPage: true });
    // Reproduce a long session whose largest pools are deliberately out of
    // numeric order. The DOM must keep family blocks and every achievement.
    const longSession = await page.evaluate(async () => {
      const now = new Date(2026, 8, 21, 12).getTime();
      const variants = [
        { bv3: 74, zini: 51, hzini: 49, maxAdjacent: 8, hasSeven: true,
          islandCount: 26, largestIsland: 10, zeroCount: 71, spread: 7 },
        { bv3: 55, zini: 49, hzini: 46, maxAdjacent: 2, hasSeven: false,
          islandCount: 9, largestIsland: 3, zeroCount: 9, spread: 6 },
        { bv3: 60, zini: 50, hzini: 48, maxAdjacent: 7, hasSeven: true,
          islandCount: 20, largestIsland: 5, zeroCount: 62, spread: 6.5 },
      ].map((v) => ({ ...v, boardMetrics: { version: 1, workSpread: v.spread,
        safeCells: 100, zeroOpenedZeroOneCells: v.zeroCount, zeroOpenedCells: v.zeroCount + 5 } }));
      const wins = variants.flatMap((v, group) => Array.from({ length: [79, 39, 19][group] }, (_, i) => ({
        ...v, outcome: 'win', endedAt: now - (35 + i * 7) * 864e5 - group,
        timeMs: 20000 + i * 100,
      })));
      const recent = variants.map((v, group) => ({ ...v, outcome: 'win',
        endedAt: now - group * 1000, timeMs: 10000 + group * 100 }));
      wins.push(...recent);
      settings.sessionDefinition = 'pastWeek';
      settings.collapseDuplicateCharts = false;
      settings.shownThings.recentPlacementsOtherBoards = true;
      const collector = createResultSectionCollector('postGame');
      await renderRanks(recent[0], wins, {}, collector);
      await collector.ready();
      await collector.stream(resultRanks);
      const rows = [...document.querySelectorAll('.recent-placements .rank-row')];
      return {
        labels: rows.map((row) => row.querySelector('.recent-window-cell').textContent),
        current: rows.find((row) => row.querySelector('.recent-window-cell').textContent === '3BV 74')
          .querySelector('.recent-current-rank').textContent,
      };
    });
    for (const family of [
      ['3BV 55', '3BV 60', '3BV 74'], ['ZiNi 49', 'ZiNi 50', 'ZiNi 51'],
      ['HZiNi 46', 'HZiNi 48', 'HZiNi 49'],
      ['3BV spread 5.75–6.25 cells', '3BV spread 6.25–6.75 cells', '3BV spread 6.75–7.25 cells'],
      ['max number 2', 'max number 7', 'max number 8'], ['has a 7', 'has an 8'],
      ['max number ≤ 2', 'max number ≤ 3', 'max number ≤ 4'], ['islands 9', 'islands 20', 'islands 26'],
      ['largest island 3', 'largest island 5', 'largest island 10'],
      ['zeros 9', 'zeros 62', 'zeros 71'], ['0–1 share 9%', '0–1 share 62%', '0–1 share 71%'],
      ['zero-opening coverage 14%', 'zero-opening coverage 67%', 'zero-opening coverage 76%'],
    ]) {
      const start = longSession.labels.indexOf(family[0]);
      assert(start >= 0, 'missing family ' + family[0]);
      assert.deepEqual(longSession.labels.slice(start, start + family.length), family);
    }
    assert.equal(longSession.labels[0], 'lifetime');
    assert.equal(longSession.current, '1st this');
    // The title opens the table's full list; hovering it shows its help.
    const dateHelp = page.getByRole('button', { name: 'on the 21st', exact: true });
    await dateHelp.hover();
    assert((await page.locator('.chart-help-tip').innerText()).includes('day of any month, across all years'));
    await page.mouse.move(0, 0);
    for (const width of [1680, 650]) {
      await page.setViewportSize({ width, height: 1100 });
      // The board layout that places blocks beside the board runs in the
      // next animation frame; measuring before it read the previous width.
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.rank-list')]
        .filter((list) => list.scrollWidth > list.clientWidth + 1)
        .map((list) => list.querySelector('h4').textContent)), [], width + 'px long-session overflow');
      const flow = await page.evaluate(async () => {
        const items = resultRanks.querySelector('.result-chart-section-tables .result-chart-section-items');
        const bounds = (el) => { const r = el.getBoundingClientRect();
          return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; };
        const summaryEl = document.querySelector('.recent-placements');
        const summary = bounds(summaryEl);
        const tables = [...items.querySelectorAll('.rank-tables .rank-list')].map(bounds);
        const rows = [...summaryEl.querySelectorAll('.recent-window-cell')].map(bounds);
        return {
          host: summaryEl.closest('#side-results, #under-board, #result-ranks')?.id || null,
          summary, tables, rows,
          nextSection: bounds(resultRanks.querySelector('.result-chart-section-boardTables')),
        };
      });
      assert.equal(flow.host, width >= 1000 ? 'side-results' : 'under-board', width + 'px ranks won host');
      for (let i = 1; i < flow.rows.length; i++) {
        assert(Math.abs(flow.rows[i].top - flow.rows[i - 1].bottom) < 1, 'gap between summary rows');
      }
      for (const table of flow.tables) {
        assert(table.top >= flow.summary.bottom - 1,
          width + 'px: rank tables sit below the stage without overlapping summary');
      }
      assert(flow.nextSection.top >= Math.max(flow.summary.bottom, ...flow.tables.map((r) => r.bottom)),
        'next section overlaps tables');
      if (shotDir) await page.screenshot({ path: path.join(shotDir, 'ranks-won-ordered-' + width + '.png'), fullPage: true });
    }
    // Session summary: games, wins, and win rate per board type in the one
    // session window, the session's best time with its lifetime rank, and
    // a this-game light blue "this" when that best is the game just finished.
    const sessionSummary = await page.evaluate(async () => {
      const now = Date.now();
      const game = (minutesAgo, outcome, timeMs) => ({ endedAt: now - minutesAgo * 60000, outcome, timeMs, flagsPlaced: 3,
        bv3: 10, boardChangingClicks: 10, noOpClicks: 2, playMode: 'standard', actionEvaluations: [] });
      const evaluation = { version: ACTION_EVALUATION_VERSION, result: 'continued', alternatives: [],
        position: { width: 3, height: 1, mines: 1, cells: '1..' } };
      // The game just won survived a mid-game guess riskier than the lowest.
      const current = { ...game(0, 'win', 4100), guesses: 2, actionEvaluations: [{ ...evaluation, action: 'reveal',
        actionNumber: 6, atMs: 2000, selected: [2], mistakes: ['chose-higher-risk'], evidence: { boardProgress: 0.5 } }] };
      // A win from before no-op clicks and guesses were measured has no IOE
      // and no win type.
      const { noOpClicks, ...unmeasured } = game(10, 'win', 21000);
      // A modern loss: a left click on a mine that counting proved, under a
      // second after a chord on the number beside it found too few flags.
      const shortChord = { ...evaluation, action: 'no-op', actionNumber: 8, atMs: 4700, selected: [0],
        mistakes: ['no-op-click'], evidence: { reason: 'chord-short-of-flags' } };
      const provenMine = { ...evaluation, action: 'reveal', actionNumber: 9, atMs: 5000, result: 'death', selected: [1],
        mistakes: ['opened-proven-mine', 'ignored-safe-move'],
        evidence: { safeAvailable: true, mineProofTier: 'counting', safeProofTier: 'whole-board' } };
      history = {
        '9x9/10@standard': [game(60 * 24 * 40, 'win', 4000), game(50, 'loss', 900),
          { ...game(40, 'win', 4500), guesses: 0 }, current],
        '30x16/99@standard': [game(30, 'loss', 20000),
          { ...game(20, 'loss', 30000), actionEvaluations: [shortChord, provenMine] }],
        '16x16/40@standard+pink-noise(alpha=1,scale=12,contrast=2,stretch=0)': [{ ...unmeasured,
          generator: { id: 'pink-noise', params: { alpha: 1, scale: 12, contrast: 2, stretch: 0 } } }],
      };
      settings.sessionDefinition = 'pastHour';
      settings.shownThings.sessionSummary = true;
      // No span has recorded how its board left play, so no tree counts
      // abandoned boards until the case that adds them.
      playSpans.clear();
      const collector = createResultSectionCollector('postGame');
      collector.append('tables', buildSessionSummary(current, now));
      await collector.ready();
      await collector.stream(resultRanks);
      const read = () => {
        const box = resultRanks.querySelector('.session-summary');
        const main = box.querySelector('.session-summary-grid');
        const results = box.querySelector('.session-summary-results');
        const table = results.querySelector('.session-results-table');
        const cellSummary = (td) => ({
          text: td.textContent,
          rowSpan: td.rowSpan,
          colSpan: td.colSpan,
        });
        return {
          heading: box.querySelector('h4').textContent,
          rows: [...main.querySelectorAll('.session-summary-row, .session-summary-total')]
            .map((row) => [...row.children].map((cell) => cell.textContent)),
          head: [...main.querySelectorAll('.session-summary-head > span')].map((cell) => cell.textContent),
          thisColor: box.querySelector('.session-summary-current') && getComputedStyle(box.querySelector('.session-summary-current')).backgroundColor,
          rowHeights: [...main.querySelectorAll('.session-summary-row > span:first-child')].map((cell) => cell.getBoundingClientRect().height),
          root: results.querySelector('.session-results-root')?.textContent ?? null,
          stripCounts: [1, 2, 3].map((n) => results.querySelectorAll('.session-strip-l' + n + ' > .session-strip-seg').length),
          stripThisColor: results.querySelector('.session-strip-seg.is-this')
            && getComputedStyle(results.querySelector('.session-strip-seg.is-this')).backgroundColor,
          tableHead: table ? [...table.querySelectorAll('thead th')].map((th) => th.textContent) : [],
          tableRows: table ? [...table.querySelectorAll('tbody tr')].map((tr) => [...tr.children].map(cellSummary)) : [],
          tableFoot: table ? [...table.querySelectorAll('tfoot td')].map((td) => td.textContent) : [],
          bars: table ? table.querySelectorAll('.session-bar-track').length : 0,
          lifeTicks: table ? table.querySelectorAll('.session-bar-life').length : 0,
          overlaysHead: results.querySelector('.session-overlays-head')?.textContent ?? null,
          overlays: [...results.querySelectorAll('.session-overlay-row')].map((row) => ({
            text: row.querySelector('.session-leaf-text').textContent,
            isThis: row.classList.contains('me'),
            nums: row.querySelector('.session-overlay-nums').textContent,
          })),
          resultsWithinSummary: results.getBoundingClientRect().right <= box.getBoundingClientRect().right + 1,
          markedLeaves: [...results.querySelectorAll('.session-results-table tr.me .session-leaf-label')]
            .map((label) => [label.querySelector('.session-leaf-text').textContent,
              label.querySelector('.recent-current-label')?.textContent ?? null]),
          markedCells: [...results.querySelectorAll('.session-results-table tr.me td.leaf-cell')].map((cell) => {
            const style = getComputedStyle(cell);
            return [style.backgroundColor, style.color, Number(style.fontWeight) >= 700];
          }),
          unmarkedAncestors: [...results.querySelectorAll('.session-results-table tr.me td:not(.leaf-cell)')].map((cell) =>
            getComputedStyle(cell).backgroundColor),
        };
      };
      const hour = read();
      const savedHistory = history;
      // After a loss the summary is its board's latest win; the tree marks the loss.
      resultRanks.replaceChildren(buildSessionSummary(current, now, false, false, savedHistory['9x9/10@standard'][1]));
      const afterLoss = read();
      resultRanks.replaceChildren(buildSessionSummary(savedHistory['9x9/10@standard'][0], now, false));
      const outsideWindow = read();
      // After an Expert loss with no Expert win, the summary is the loss's.
      resultRanks.replaceChildren(buildSessionSummary(savedHistory['30x16/99@standard'][1], now, false));
      const expert = read();
      history = { '9x9/10@standard': savedHistory['9x9/10@standard'],
        '9x9/10@standard+pink-noise(alpha=1,scale=12,contrast=2,stretch=0)':
          savedHistory['16x16/40@standard+pink-noise(alpha=1,scale=12,contrast=2,stretch=0)'] };
      resultRanks.replaceChildren(buildSessionSummary(current, now));
      const sameSize = read().tableRows;
      resultRanks.replaceChildren(buildSessionSummary(
        history['9x9/10@standard+pink-noise(alpha=1,scale=12,contrast=2,stretch=0)'][0], now, false));
      const generatorType = read();
      history = savedHistory;
      // Abandoned boards: a Beginner opening restart in the hour, a Beginner
      // board whose page closed in play 3 hours ago, and an Expert restart.
      const spanOf = (minutesAgo, board, ending, safeRevealed) => ({ id: newPlaySpanId(), startedAt: now - minutesAgo * 60000,
        lastSeenAt: now - minutesAgo * 60000 + 5000, endedAt: ending === null ? null : now - minutesAgo * 60000 + 5000,
        width: board[0], height: board[1], mines: board[2], playMode: 'standard', ending,
        ...(safeRevealed === undefined ? {} : { safeRevealed }) });
      for (const span of [spanOf(180, [9, 9, 10], null), spanOf(29, [9, 9, 10], 'restarted', 3),
        spanOf(25, [30, 16, 99], 'restarted')]) playSpans.set(span.id, span);
      resultRanks.replaceChildren(buildSessionSummary(current, now));
      const abandoned = read();
      playSpans.clear();
      const oldCustom = game(60 * 24 * 40, 'win', 90000);
      history = { ...savedHistory, '20x20/60@standard': [oldCustom] };
      resultRanks.replaceChildren(buildSessionSummary(oldCustom, now, false));
      const noSizeGames = resultRanks.querySelector('.session-summary-results').textContent;
      history = savedHistory;
      resultRanks.replaceChildren(buildSessionSummary(current, now));
      document.getElementById('session-definition-select').value = 'past10min';
      document.getElementById('session-definition-select').dispatchEvent(new Event('change'));
      const short = read();
      history = { '9x9/10@standard': history['9x9/10@standard'] };
      resultRanks.replaceChildren(buildSessionSummary(current, now));
      const plain = {
        head: [...resultRanks.querySelectorAll('.session-summary-head > span')].map((cell) => cell.textContent),
        rows: [...resultRanks.querySelectorAll('.session-summary-row')].map((row) => [...row.children].map((cell) => cell.textContent)),
        tableRows: read().tableRows,
      };
      return { hour, afterLoss, outsideWindow, expert, sameSize, generatorType, abandoned, noSizeGames, short, plain };
    });
    assert.equal(sessionSummary.hour.heading, 'session', 'only the picker names the window');
    assert.deepEqual(sessionSummary.hour.head, ['board type', 'games', 'wins', 'win rate', 'best', 'lifetime rank',
      'mean time', 'mean 3BV/s', 'mean IOE']);
    assert.deepEqual(sessionSummary.hour.rows, [
      ['Beginner', '', '3', '2', '67%', '4.100s', '2nd this of 3', '4.300s', '2.331', '0.833'],
      ['Intermediate', 'Pink noise (spectral exponent 1, feature size 12, contrast 2, stretch 0)', '1', '1', '100%', '21.000s', '1st of 1',
        '21.000s', '0.476', ''],
      ['Expert', '', '2', '0', '0%', '', '', '', '', ''],
      ['all', '', '6', '3', '50%', '', '', '', '', ''],
    ], 'the default mode goes unnamed; a generator has its own aligned column; means average the session’s wins');
    assert.equal(sessionSummary.hour.thisColor, THIS_GAME);
    assert(sessionSummary.hour.rowHeights.every((height) => height < 20), 'summary rows stay one line');
    const tableHead = ['how it ended', 'offense / reason', 'type', 'games', 'session', 'lifetime'];
    assert.equal(sessionSummary.hour.root, 'Beginner — 3 games');
    assert.deepEqual(sessionSummary.hour.tableHead, tableHead);
    assert.deepEqual(sessionSummary.hour.stripCounts, [2, 3, 3],
      '3-band strip aligns outcomes, offenses, and leaves across 100%');
    assert.equal(sessionSummary.hour.stripThisColor, THIS_GAME, 'only this game’s leaf segment wears the this-game light blue');
    assert.deepEqual(sessionSummary.hour.tableRows, [
      [
        { text: 'won2 · 67% (life 75%)', rowSpan: 2, colSpan: 1 },
        { text: 'no avoidable risk1 · 33% (life 25%)', rowSpan: 1, colSpan: 1 },
        { text: 'without guessing', rowSpan: 1, colSpan: 1 },
        { text: '1', rowSpan: 1, colSpan: 1 },
        { text: '33%', rowSpan: 1, colSpan: 1 },
        { text: '25%', rowSpan: 1, colSpan: 1 },
      ],
      [
        { text: 'riskier guess than necessary1 · 33% (life 25%)', rowSpan: 1, colSpan: 1 },
        { text: 'after the openingthis', rowSpan: 1, colSpan: 1 },
        { text: '1', rowSpan: 1, colSpan: 1 },
        { text: '33%', rowSpan: 1, colSpan: 1 },
        { text: '25%', rowSpan: 1, colSpan: 1 },
      ],
      [
        { text: 'lost1 · 33% (life 25%)', rowSpan: 1, colSpan: 1 },
        { text: 'not judged', rowSpan: 1, colSpan: 2 },
        { text: '1', rowSpan: 1, colSpan: 1 },
        { text: '33%', rowSpan: 1, colSpan: 1 },
        { text: '25%', rowSpan: 1, colSpan: 1 },
      ],
    ], 'Option A spanning partition grid: one row per leaf, parent cells span vertically, shallow leaves span across columns 2-3');
    assert.deepEqual(sessionSummary.hour.tableFoot, ['total', '3', '100%', ''],
      'footer sums leaves to 100% and leaves lifetime blank because zero-session rows are omitted');
    assert.equal(sessionSummary.hour.bars, 3);
    assert.equal(sessionSummary.hour.lifeTicks, 3);
    assert.deepEqual(sessionSummary.hour.markedLeaves, [['after the opening', 'this']],
      'the game shown is marked on its leaf with separated "this"');
    assert.deepEqual(sessionSummary.hour.markedCells, Array(4).fill([THIS_GAME, 'rgb(0, 0, 0)', true]),
      'this-game leaf cells are bold black on the this-game light blue');
    assert(sessionSummary.hour.unmarkedAncestors.every((bg) => bg !== THIS_GAME),
      'spanned ancestor cells stay unmarked');
    assert.deepEqual(sessionSummary.afterLoss.markedLeaves, [['not judged', 'this']],
      'after a loss the breakdown marks the loss, not the latest win the summary is built for');
    assert.equal(sessionSummary.afterLoss.rows[0][6], '2nd of 3', 'the best-time chip still marks only a win just finished');
    assert.deepEqual(sessionSummary.outsideWindow.markedLeaves, [], 'a game outside the session has no row to mark');
    assert(sessionSummary.hour.resultsWithinSummary, 'the breakdown stays inside the summary');
    assert.equal(sessionSummary.expert.root, 'Expert — 2 games');
    assert.deepEqual(sessionSummary.expert.tableRows, [
      [
        { text: 'won', rowSpan: 1, colSpan: 3 },
        { text: '0', rowSpan: 1, colSpan: 1 },
        { text: '0%', rowSpan: 1, colSpan: 1 },
        { text: '0%', rowSpan: 1, colSpan: 1 },
      ],
      [
        { text: 'lost2 · 100% (life 100%)', rowSpan: 2, colSpan: 1 },
        { text: 'opened a proven mine1 · 50% (life 50%)', rowSpan: 1, colSpan: 1 },
        { text: 'counting single numbersthis', rowSpan: 1, colSpan: 1 },
        { text: '1', rowSpan: 1, colSpan: 1 },
        { text: '50%', rowSpan: 1, colSpan: 1 },
        { text: '50%', rowSpan: 1, colSpan: 1 },
      ],
      [
        { text: 'not judged', rowSpan: 1, colSpan: 2 },
        { text: '1', rowSpan: 1, colSpan: 1 },
        { text: '50%', rowSpan: 1, colSpan: 1 },
        { text: '50%', rowSpan: 1, colSpan: 1 },
      ],
    ], 'another board type’s partition holds only its own games; zero-count won spans columns 1-3');
    assert.equal(sessionSummary.expert.overlaysHead, 'likely misclicks (subset of the 2 losses, already counted above)',
      'likely misclicks sit detached below the partition');
    assert.deepEqual(sessionSummary.expert.overlays, [{
      text: 'left-clicked proven mine under 1s after a short-of-flags chord beside it',
      isThis: true,
      nums: '1 (50% of losses · 50% of games · lifetime 50%)',
    }], 'a likely-misclick loss is marked in the detached overlay block with both loss and game denominators');
    assert.deepEqual(sessionSummary.sameSize, sessionSummary.hour.tableRows,
      'a generator’s games on the same size are another board type, left out of the Standard breakdown');
    assert.equal(sessionSummary.generatorType.root,
      'Beginner · Pink noise (spectral exponent 1, feature size 12, contrast 2, stretch 0) — 1 game');
    assert.deepEqual(sessionSummary.generatorType.tableRows, [
      [
        { text: 'won1 · 100% (life 100%)', rowSpan: 1, colSpan: 1 },
        { text: 'guesses not measuredthis', rowSpan: 1, colSpan: 2 },
        { text: '1', rowSpan: 1, colSpan: 1 },
        { text: '100%', rowSpan: 1, colSpan: 1 },
        { text: '100%', rowSpan: 1, colSpan: 1 },
      ],
      [
        { text: 'lost', rowSpan: 1, colSpan: 3 },
        { text: '0', rowSpan: 1, colSpan: 1 },
        { text: '0%', rowSpan: 1, colSpan: 1 },
        { text: '0%', rowSpan: 1, colSpan: 1 },
      ],
    ], 'a generator’s breakdown holds its own games and names its variant');
    // Abandoned boards align the top table ("started", "abandoned", matching win rate)
    // and subdivide abandoned inside the breakdown.
    assert.deepEqual(sessionSummary.abandoned.head,
      ['board type', 'started', 'wins', 'abandoned', 'win rate', 'best', 'lifetime rank', 'mean time', 'mean 3BV/s', 'mean IOE']);
    assert.deepEqual(sessionSummary.abandoned.rows, [
      ['Beginner', '', '4', '2', '1', '50%', '4.100s', '2nd this of 3', '4.300s', '2.331', '0.833'],
      ['Intermediate', 'Pink noise (spectral exponent 1, feature size 12, contrast 2, stretch 0)', '1', '1', '0', '100%', '21.000s', '1st of 1',
        '21.000s', '0.476', ''],
      ['Expert', '', '3', '0', '1', '0%', '', '', '', '', ''],
      ['all', '', '8', '3', '2', '38%', '', '', '', '', ''],
    ], 'when abandoned boards exist, the top table counts started games and matches the breakdown win rate');
    assert.equal(sessionSummary.abandoned.root, 'Beginner — 4 games started');
    assert.deepEqual(sessionSummary.abandoned.tableRows.at(-1), [
      { text: 'abandoned1 · 25% (life 33%)', rowSpan: 1, colSpan: 1 },
      { text: 'restarted1 · 25% (life 17%)', rowSpan: 1, colSpan: 1 },
      { text: 'in the opening', rowSpan: 1, colSpan: 1 },
      { text: '1', rowSpan: 1, colSpan: 1 },
      { text: '25%', rowSpan: 1, colSpan: 1 },
      { text: '17%', rowSpan: 1, colSpan: 1 },
    ], 'abandoned subdivides into restarted -> in the opening with truthful lifetime shares');
    assert.equal(sessionSummary.noSizeGames, 'no Custom 20x20-60 games in session',
      'a size without session games says so in place of its breakdown');
    assert.deepEqual(sessionSummary.short.tableRows, [
      [
        { text: 'won1 · 100% (life 75%)', rowSpan: 1, colSpan: 1 },
        { text: 'riskier guess than necessary1 · 100% (life 25%)', rowSpan: 1, colSpan: 1 },
        { text: 'after the openingthis', rowSpan: 1, colSpan: 1 },
        { text: '1', rowSpan: 1, colSpan: 1 },
        { text: '100%', rowSpan: 1, colSpan: 1 },
        { text: '25%', rowSpan: 1, colSpan: 1 },
      ],
      [
        { text: 'lost', rowSpan: 1, colSpan: 3 },
        { text: '0', rowSpan: 1, colSpan: 1 },
        { text: '0%', rowSpan: 1, colSpan: 1 },
        { text: '25%', rowSpan: 1, colSpan: 1 },
      ],
    ], 'a session without losses still breaks down its results and shows lost at zero beside its lifetime share');
    assert.deepEqual(sessionSummary.short.rows, [
      ['Beginner', '', '1', '1', '100%', '4.100s', '2nd this of 3', '4.100s', '2.439', '0.833'],
      ['Intermediate', 'Pink noise (spectral exponent 1, feature size 12, contrast 2, stretch 0)', '1', '1', '100%', '21.000s', '1st of 1',
        '21.000s', '0.476', ''],
      ['all', '', '2', '2', '100%', '', '', '', '', ''],
    ]);
    assert.deepEqual(sessionSummary.plain.head, ['board type', 'games', 'wins', 'win rate', 'best', 'lifetime rank', 'mean time', 'mean 3BV/s', 'mean IOE']);
    assert.deepEqual(sessionSummary.plain.rows, [
      ['Beginner', '1', '1', '100%', '4.100s', '2nd this of 3', '4.100s', '2.439', '0.833'],
    ], 'without a variant to name, the board stands alone in its column');

    // Fixed-length win-rate rank tables inside rankings: rendered after streaks,
    // omitting lengths without enough games, formatting exact whole/% or 1-decimal,
    // showing win count + date span in tooltips, marking "this" even after a loss,
    // and marking none in High scores.
    const winRateCheck = await page.evaluate(async () => {
      const now = Date.now();
      const records = [];
      for (let i = 0; i < 10; i++) {
        records.push({ outcome: 'win', endedAt: now - (30 - i) * 60e3, timeMs: 8000, bv3: 10 });
      }
      for (let i = 0; i < 9; i++) {
        records.push({ outcome: 'win', endedAt: now - (10 - i) * 60e3, timeMs: 9000, bv3: 10 });
      }
      const finalLoss = { outcome: 'loss', endedAt: now, timeMs: 4000, bv3: 10 };
      records.push(finalLoss);
      const latestWin = records[records.length - 2];
      settings.shownThings.sessionSummary = false;
      settings.shownThings.recentPlacements = false;
      settings.shownThings.boardPercentiles = false;
      settings.shownThings.timeTables = false;
      settings.shownThings.streak = false;
      settings.shownThings.nearStreak = false;
      settings.shownThings.nearNearStreak = false;
      settings.shownThings.boardShapeTables = false;
      settings.shownThings.averageCharts = false;
      settings.shownThings.relationshipCharts = false;
      for (const k of ['winRate10', 'winRate20', 'winRate50', 'winRate100', 'winRate250', 'winRate500']) {
        settings.shownThings[k] = true;
      }
      const runView = async (rec, list, opts) => {
        const collector = createResultSectionCollector('postGame');
        await renderRanks(rec, list, opts, collector);
        await collector.stream(resultRanks);
        return [...resultRanks.querySelectorAll('.rank-tables-body > .rank-list')].map((box) => ({
          title: box.querySelector('h4').textContent,
          hasHelp: Boolean(box.querySelector('h4 .chart-help')),
          opensList: box.classList.contains('opens-list'),
          rows: [...box.querySelectorAll('.rank-row')].map((row) => ({
            me: row.classList.contains('me'),
            rank: row.querySelector('.rank-cell').textContent,
            value: row.querySelector('.time-cell').textContent,
            tip: row.querySelector('.time-cell').title,
            age: row.querySelector('.age-just-cell')
              ? row.querySelector('.age-just-cell').textContent
              : row.querySelector('.age-num-cell').textContent + row.querySelector('.age-unit-cell').textContent,
          })),
        }));
      };
      const afterLoss = await runView(latestWin, records, { historyView: true, boardRecord: finalLoss });
      const scores = await runView(latestWin, records, { historyView: true });
      const big = Array.from({ length: 250 }, (_, i) => ({
        outcome: i === 0 ? 'loss' : 'win', endedAt: now - (250 - i) * 60e3, timeMs: 8000, bv3: 10,
      }));
      const bigWin = await runView(big[big.length - 1], big, {});
      return { afterLoss, scores, bigWin };
    });
    assert.deepEqual(winRateCheck.afterLoss.map((t) => t.title), ['10-game win rate', '20-game win rate'],
      'only lengths with at least one full stretch render');
    assert.equal(winRateCheck.afterLoss[0].hasHelp, true, 'win-rate tables carry heading help');
    assert.equal(winRateCheck.afterLoss[0].opensList, false, 'win-rate tables do not open game-row full lists');
    assert.deepEqual(winRateCheck.afterLoss[0].rows.map((r) => [r.rank, r.value, r.me]), [
      ['1', '100%', false],
      ['2', '90%', true],
    ], 'post-loss view marks the completed 10-game stretch as this');
    assert.equal(winRateCheck.afterLoss[0].rows[1].age, 'this');
    assert.match(winRateCheck.afterLoss[0].rows[1].tip, /^9 of 10 won · \d{4}-\d{2}-\d{2} \d{2}:\d{2} – /);
    assert.deepEqual(winRateCheck.afterLoss[1].rows.map((r) => [r.rank, r.value, r.me]), [
      ['1', '95%', true],
    ], 'post-loss view marks the completed 20-game stretch as this');
    assert.equal(winRateCheck.scores.every((t) => t.rows.every((r) => !r.me)), true,
      'High scores marks no win-rate row');
    const wr250 = winRateCheck.bigWin.find((t) => t.title === '250-game win rate');
    assert.equal(wr250.rows[0].value, '99.6%', '250-game table renders exact 1-decimal percentage');
    assert.equal(wr250.rows[0].me, true, 'winning game ending a 250-game stretch highlights it as this');
    assert.match(wr250.rows[0].tip, /^249 of 250 won · /);

    assert.deepEqual(errors, []);
    assert.deepEqual(refused, [], 'no request left the test origin');
    console.log('Rank highlights: this-game rows, standing chips, session summary, percentage bands, full/compact tables, low/last/only results, history view, conditional board comparisons, stable numeric family ordering, contiguous summary rows, surrounding table flow, day-of-month headings, fixed-length win-rate tables, and three viewport widths passed.');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
