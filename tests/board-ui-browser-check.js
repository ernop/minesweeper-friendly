'use strict';
// Cross-page verification for the canonical BoardUI renderer and BoardSettings:
// 1. Fresh origin (no IndexedDB): guardian-angel-help.html loads cleanly with
//    default look without creating minesweeper-friendly, mounts the 2 matched
//    hero boards + 18 section boards (20 total, zero duplicates), enforces live
//    Guardian Angel protection on the hero pair, and keeps boards independent.
// 2. Non-default appearance and input preferences (letters + dots, diamond flag
//    at 75%/50, bomb mine at 90%, 115% number size, leftClickFlags, actOnPress)
//    propagate consistently to index.html, settings.html, guardian-angel-help.html,
//    problems.html, coaches.html, and training.html.
// 3. BoardSettings.readExisting() closes its IndexedDB handle immediately so a
//    subsequent database upgrade in another tab is never blocked.
//
// Usage: node tests/board-ui-browser-check.js <playwright-core> <chromium|firefox> <browser executable>

const assert = require('node:assert/strict');

const [playwrightPath, engine, executablePath] = process.argv.slice(2);
if (!['chromium', 'firefox'].includes(engine) || !executablePath) {
  throw new Error('usage: node tests/board-ui-browser-check.js <playwright-core> <chromium|firefox> <browser executable>');
}
const browserType = require(playwrightPath)[engine];
const { TEST_ORIGIN: ORIGIN, assertServesCheckout, confineToTestOrigin, gotoStored } = require('./test-origin.js');

async function chooseRadio(page, field, value) {
  await page.locator(`.setting-choice:has(.setting-choice-preview[data-field="${field}"][data-value="${value}"]) input[type="radio"]`).check();
}

async function setCheckbox(page, field, checked) {
  const box = page.locator(`.setting-row[data-setting="${field}"] input[type="checkbox"]`);
  if (checked) await box.check();
  else await box.uncheck();
}

async function setRange(page, field, value) {
  const input = page.locator(`#setting-slider-${field}`);
  await input.evaluate((el, v) => {
    el.value = String(v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

(async () => {
  await assertServesCheckout();
  const launchOpts = { executablePath, headless: true };
  if (engine === 'chromium') launchOpts.args = ['--no-sandbox'];
  const browser = await browserType.launch(launchOpts);
  const refused = [];
  await confineToTestOrigin(browser, refused);
  try {
    // --- 1. Fresh origin: no IndexedDB created, hero contrast works live ---
    {
      const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));

      await gotoStored(page, ORIGIN + 'guardian-angel-help.html');
      await page.waitForSelector('#ga-hero-compare .ga-hero-card');

      const freshInfo = await page.evaluate(async () => {
        const dbs = typeof indexedDB.databases === 'function' ? await indexedDB.databases() : null;
        const heroCards = [...document.querySelectorAll('#ga-hero-compare .ga-hero-card')].map((el) => el.id);
        const allCards = [...document.querySelectorAll('.ga-card')].map((el) => el.id);
        const jumpTexts = [...document.querySelectorAll('#ga-jump-nav a[data-group]')].map((a) => a.textContent.trim());
        const heroProtectedRect = document.getElementById('example-endgame-5050').getBoundingClientRect();
        const heroRiskRect = document.getElementById('example-safe-observer-5050').getBoundingClientRect();
        return {
          hasGameDb: dbs ? dbs.some((d) => d.name === 'minesweeper-friendly') : false,
          heroCards,
          cardCount: allCards.length,
          uniqueCardCount: new Set(allCards).size,
          jumpTexts,
          heroAboveFold: heroProtectedRect.top < window.innerHeight && heroRiskRect.top < window.innerHeight,
          heroSideBySide: Math.abs(heroProtectedRect.top - heroRiskRect.top) < 8 && heroRiskRect.left > heroProtectedRect.left,
          badges: document.querySelectorAll('.board-grid .cell-ref-badge').length,
          gaLegacyCells: document.querySelectorAll('.ga-cell').length,
        };
      });

      assert.equal(freshInfo.hasGameDb, false, 'guardian-angel-help must not create minesweeper-friendly IndexedDB');
      assert.deepEqual(freshInfo.heroCards, ['example-endgame-5050', 'example-safe-observer-5050']);
      assert.equal(freshInfo.cardCount, 20, 'all 20 curated examples mount');
      assert.equal(freshInfo.uniqueCardCount, 20, 'no example is mounted twice');
      assert.deepEqual(freshInfo.jumpTexts, [
        'Common protected (3)',
        'Complex & coupled (6)',
        'Large blind areas (2)',
        'Not protected (7)',
      ]);
      assert.equal(freshInfo.heroAboveFold, true, 'hero comparison boards appear above the fold');
      assert.equal(freshInfo.heroSideBySide, true, 'hero comparison boards sit side by side on desktop');
      assert.ok(freshInfo.badges > 0, 'annotated boards render outlined circular ref badges');
      assert.equal(freshInfo.gaLegacyCells, 0, 'no legacy .ga-cell elements remain');

      // Click top-right cell (index 3) on both hero boards: left wins via Guardian Angel, right detonates.
      await page.locator('#example-endgame-5050 .board-grid .cell[data-index="3"]').click();
      await page.locator('#example-safe-observer-5050 .board-grid .cell[data-index="3"]').click();
      const outcomes = await page.evaluate(() => ({
        left: document.querySelector('#example-endgame-5050 .ga-status').textContent,
        right: document.querySelector('#example-safe-observer-5050 .ga-status').textContent,
        rightHit: document.querySelector('#example-safe-observer-5050 .cell[data-index="3"]').classList.contains('mine-hit'),
      }));
      assert.match(outcomes.left, /Solved .*Guardian Angel intervened once/);
      assert.match(outcomes.right, /Not protected .*mine hit/);
      assert.equal(outcomes.rightHit, true);

      // Reset left board only: right board stays lost (independent state).
      await page.locator('#example-endgame-5050 button', { hasText: 'Reset' }).click();
      assert.equal(await page.locator('#example-endgame-5050 .ga-status').textContent(), '');
      assert.match(await page.locator('#example-safe-observer-5050 .ga-status').textContent(), /mine hit/);
      assert.deepEqual(errors, [], 'no page errors on fresh guardian-angel-help');
      await context.close();
      console.log(engine + ' fresh guardian-angel-help: passed');
    }

    // --- 2. Non-default visual & input preferences propagate across every surface ---
    {
      const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));

      // Configure non-default board look + controls on settings.html
      await gotoStored(page, ORIGIN + 'settings.html');
      await page.waitForSelector('.setting-choice-preview[data-field="numberDisplay"][data-value="letters"]');
      await chooseRadio(page, 'numberDisplay', 'letters');
      await setRange(page, 'numberSize', 115);
      await chooseRadio(page, 'flagStyle', 'diamond');
      await setRange(page, 'flagSize', 75);
      await setRange(page, 'flagIntensity', 50);
      await chooseRadio(page, 'mineStyle', 'bomb');
      await setRange(page, 'mineSize', 90);
      await setCheckbox(page, 'leftClickFlags', true);
      await setCheckbox(page, 'actOnPress', true);
      await chooseRadio(page, 'hoverStyle', 'soft-shade');

      // Verify index.html
      await gotoStored(page, ORIGIN + 'index.html');
      await page.waitForFunction(() => !document.documentElement.classList.contains('game-booting'));
      const gameVars = await page.evaluate(() => ({
        flagSize: document.documentElement.style.getPropertyValue('--flag-size'),
        mineSize: document.documentElement.style.getPropertyValue('--mine-size'),
        numberSize: document.documentElement.style.getPropertyValue('--number-size'),
      }));
      assert.deepEqual(gameVars, { flagSize: '0.75', mineSize: '0.9', numberSize: '1.15' });

      // Hover style shades covered unflagged cell on index.html
      const firstCell = page.locator('#board .cell[data-index="0"]');
      await firstCell.hover();
      assert.equal(await firstCell.evaluate((el) => el.classList.contains('hover-soft-shade')), true,
        'index.html hoverStyle=soft-shade marks covered unflagged square');
      // Left-click flags (leftClickFlags: true) and covered-only hover clears on flagged square
      await firstCell.click({ button: 'left' });
      const flaggedCheck = await page.evaluate(() => {
        const el = document.querySelector('#board .cell[data-index="0"]');
        const expected = document.createElement('div');
        expected.innerHTML = flagSvg('diamond', 50);
        return {
          hovered: el.classList.contains('hover-soft-shade'),
          matchesDiamondFlag: el.innerHTML === expected.innerHTML,
        };
      });
      assert.equal(flaggedCheck.hovered, false, 'flagged square is not shaded by covered-only hoverStyle');
      assert.equal(flaggedCheck.matchesDiamondFlag, true, 'index.html renders diamond flag at intensity 50');

      // Verify guardian-angel-help.html inherits ALL 7 visual settings + input settings
      await gotoStored(page, ORIGIN + 'guardian-angel-help.html');
      await page.waitForSelector('#ga-hero-compare .ga-hero-card');

      const guideVisual = await page.evaluate(() => {
        const root = document.documentElement.style;
        const expectedFlag = document.createElement('div');
        expectedFlag.innerHTML = flagSvg('diamond', 50);
        const heroCells = [...document.querySelectorAll('#example-endgame-5050 .board-grid .cell')];
        const revealedTexts = heroCells.filter((el) => el.classList.contains('revealed') && el.textContent).map((el) => el.textContent);
        const flaggedCell = document.querySelector('#example-endgame-5050 .cell[data-index="10"]');
        const badgeTexts = [...document.querySelectorAll('#example-touching-5050s .cell-ref-badge')].map((el) => el.textContent);
        return {
          flagSize: root.getPropertyValue('--flag-size'),
          mineSize: root.getPropertyValue('--mine-size'),
          numberSize: root.getPropertyValue('--number-size'),
          revealedTexts,
          flagMatches: flaggedCell.innerHTML === expectedFlag.innerHTML,
          badgeTexts,
        };
      });
      assert.deepEqual(
        { flagSize: guideVisual.flagSize, mineSize: guideVisual.mineSize, numberSize: guideVisual.numberSize },
        { flagSize: '0.75', mineSize: '0.9', numberSize: '1.15' },
      );
      assert.ok(guideVisual.revealedTexts.length > 0 && guideVisual.revealedTexts.every((t) => /^[A-H]$/.test(t)),
        'guardian-angel-help renders letters A-H when numberDisplay=letters: ' + JSON.stringify(guideVisual.revealedTexts));
      assert.equal(guideVisual.flagMatches, true, 'guardian-angel-help renders diamond flag at intensity 50');
      assert.deepEqual(guideVisual.badgeTexts, ['1', '2', '3', '4'], 'numeric ref badges remain digits under letters mode');

      // Hover style + leftClickFlags + actOnPress on guardian-angel-help.html
      const heroRiskMine = page.locator('#example-safe-observer-5050 .cell[data-index="3"]');
      const heroRiskFlag = page.locator('#example-safe-observer-5050 .cell[data-index="10"]');
      await heroRiskMine.hover();
      assert.equal(await heroRiskMine.evaluate((el) => el.classList.contains('hover-soft-shade')), true,
        'guide hoverStyle=soft-shade marks covered unflagged square');
      await heroRiskFlag.hover();
      assert.equal(await heroRiskFlag.evaluate((el) => el.classList.contains('hover-soft-shade')), false,
        'guide covered-only hoverStyle does not shade flagged square');
      // Right-click opens immediately (leftClickFlags: true + actOnPress: true) and renders bomb mine SVG
      await heroRiskMine.click({ button: 'right' });
      const guideMineCheck = await page.evaluate(() => {
        const expectedMine = document.createElement('div');
        expectedMine.innerHTML = mineSvg('bomb');
        const hitEl = document.querySelector('#example-safe-observer-5050 .cell[data-index="3"]');
        return {
          hit: hitEl.classList.contains('mine-hit'),
          matchesBomb: hitEl.innerHTML === expectedMine.innerHTML,
        };
      });
      assert.equal(guideMineCheck.hit, true);
      assert.equal(guideMineCheck.matchesBomb, true, 'guardian-angel-help renders bomb mine SVG on detonation');

      // Verify problems.html inherits all visual look variables + letters display
      await gotoStored(page, ORIGIN + 'problems.html');
      await page.waitForSelector('#problems-start:not([hidden])');
      await page.locator('#problems-start-set').click();
      await page.waitForSelector('#problems-start-ring:not([hidden])');
      const ringBox = await page.locator('#problems-start-ring').boundingBox();
      await page.mouse.move(ringBox.x + ringBox.width / 2, ringBox.y + ringBox.height / 2);
      await page.waitForSelector('#board .cell.revealed');
      const problemsVisual = await page.evaluate(() => {
        const root = document.documentElement.style;
        const texts = [...document.querySelectorAll('#board .cell.revealed')].map((el) => el.textContent).filter(Boolean);
        const flags = [...document.querySelectorAll('#board .cell.hidden')].filter((el) => el.querySelector('svg.flag'));
        const expectedFlag = document.createElement('div');
        expectedFlag.innerHTML = flagSvg('diamond', 50);
        return {
          flagSize: root.getPropertyValue('--flag-size'),
          mineSize: root.getPropertyValue('--mine-size'),
          numberSize: root.getPropertyValue('--number-size'),
          texts,
          flagsAllMatch: flags.every((el) => el.innerHTML === expectedFlag.innerHTML),
        };
      });
      assert.deepEqual(
        { flagSize: problemsVisual.flagSize, mineSize: problemsVisual.mineSize, numberSize: problemsVisual.numberSize },
        { flagSize: '0.75', mineSize: '0.9', numberSize: '1.15' },
      );
      assert.ok(problemsVisual.texts.length > 0 && problemsVisual.texts.every((t) => /^[A-H]$/.test(t)),
        'problems.html renders letters A-H: ' + JSON.stringify(problemsVisual.texts.slice(0, 8)));
      assert.equal(problemsVisual.flagsAllMatch, true, 'problems.html renders diamond flags');

      // Verify coaches.html inherits all visual look variables + renders drills with BoardUI
      await gotoStored(page, ORIGIN + 'coaches.html');
      await page.waitForSelector('.gnx-tabs button[data-tab="drill1"]');
      await page.locator('.gnx-tabs button[data-tab="drill1"]').click();
      await page.waitForSelector('#coaches-program-mount .board-grid .cell');
      const coachesVisual = await page.evaluate(() => {
        const root = document.documentElement.style;
        const revealed = [...document.querySelectorAll('#coaches-program-mount .board-grid .cell.revealed')]
          .map((el) => el.textContent).filter(Boolean);
        return {
          flagSize: root.getPropertyValue('--flag-size'),
          mineSize: root.getPropertyValue('--mine-size'),
          numberSize: root.getPropertyValue('--number-size'),
          revealed,
          legacyGnxCells: document.querySelectorAll('.gnx-cell').length,
        };
      });
      assert.deepEqual(
        { flagSize: coachesVisual.flagSize, mineSize: coachesVisual.mineSize, numberSize: coachesVisual.numberSize },
        { flagSize: '0.75', mineSize: '0.9', numberSize: '1.15' },
      );
      assert.ok(coachesVisual.revealed.length > 0 && coachesVisual.revealed.every((t) => /^[A-H]$/.test(t)),
        'coaches.html drills render letters A-H: ' + JSON.stringify(coachesVisual.revealed.slice(0, 8)));
      assert.equal(coachesVisual.legacyGnxCells, 0, 'no legacy .gnx-cell elements remain on coaches.html');

      // Verify training.html inherits all visual look variables from readAllUserdata
      // (wait for its read-only workers to finish before navigating away so Firefox
      // does not abort an in-flight worker importScripts request).
      await gotoStored(page, ORIGIN + 'training.html');
      await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--flag-size') === '0.75');
      await page.waitForFunction(() => {
        const el = document.getElementById('training-status');
        return el && !el.textContent.includes('Reading your saved');
      });
      await page.waitForTimeout(300);
      const trainingVars = await page.evaluate(() => ({
        flagSize: document.documentElement.style.getPropertyValue('--flag-size'),
        mineSize: document.documentElement.style.getPropertyValue('--mine-size'),
        numberSize: document.documentElement.style.getPropertyValue('--number-size'),
      }));
      assert.deepEqual(trainingVars, { flagSize: '0.75', mineSize: '0.9', numberSize: '1.15' });

      // Verify dots mode on settings.html -> guardian-angel-help.html
      await gotoStored(page, ORIGIN + 'settings.html');
      await page.waitForSelector('.setting-choice-preview[data-field="numberDisplay"][data-value="dots"]');
      await chooseRadio(page, 'numberDisplay', 'dots');
      await gotoStored(page, ORIGIN + 'guardian-angel-help.html');
      await page.waitForSelector('#ga-hero-compare .ga-hero-card');
      const dotsCheck = await page.evaluate(() => {
        const numbered = [...document.querySelectorAll('#example-endgame-5050 .board-grid .cell.revealed')]
          .filter((el) => /\bn[1-8]\b/.test(el.className));
        return numbered.length > 0 && numbered.every((el) => el.querySelector('.num-dot') !== null);
      });
      assert.equal(dotsCheck, true, 'guardian-angel-help renders colored dots when numberDisplay=dots');

      // --- 3. BoardSettings.readExisting() closed its handle so DB upgrade is never blocked ---
      const upgrader = await context.newPage();
      await gotoStored(upgrader, ORIGIN + 'tests/blank.html');
      const upgradeBlocked = await upgrader.evaluate(() => new Promise((resolve, reject) => {
        const probe = indexedDB.open('minesweeper-friendly');
        probe.onerror = () => reject(probe.error);
        probe.onsuccess = () => {
          const nextVersion = probe.result.version + 1;
          probe.result.close();
          let blocked = false;
          const up = indexedDB.open('minesweeper-friendly', nextVersion);
          up.onblocked = () => { blocked = true; };
          up.onerror = () => reject(up.error);
          up.onsuccess = () => {
            up.result.close();
            resolve(blocked);
          };
        };
      }));
      assert.equal(upgradeBlocked, false, 'guardian-angel-help closed IndexedDB handle immediately after reading settings');

      assert.deepEqual(errors, [], 'no page errors across all surfaces: ' + JSON.stringify(errors));
      await context.close();
      console.log(engine + ' cross-page BoardUI parity & upgrade safety: passed');
    }

    assert.deepEqual(refused, [], 'no request left the test origin');
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
