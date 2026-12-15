'use strict';
// Daily play limits end to end on the permanent test origin with a fresh
// profile: setting a limit through both confirmations, a double click that
// must not confirm, play spans shared live between a game tab and the
// settings tab, the closed board, tightening while locked, the reached and
// two-minute locks, persistence across a reload, a lock found from stored
// spans no message announced, and a game tab reading limits it missed when
// shown again or restored.
//
// Usage: node tests/play-limits-browser-check.js PLAYWRIGHT_CORE_DIR EXECUTABLE [SCREENSHOT_DIR]
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require(process.argv[2]);
const shots = process.argv[4];

(async () => {
  const browser = await chromium.launch({ executablePath: process.argv[3],
    headless: true, args: ['--no-sandbox'] });
  try {
    const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
    const errors = [];
    const watch = (page) => page.on('pageerror', (error) => errors.push(error.message));
    const shot = async (page, name, locator) => {
      if (shots === undefined) return;
      await (locator === undefined ? page : page.locator(locator))
        .screenshot({ path: path.join(shots, name + '.png') });
    };

    const settingsPage = await context.newPage();
    watch(settingsPage);
    await settingsPage.goto('http://127.0.0.1:8099/settings.html');
    await settingsPage.waitForSelector('#play-limit-table [data-limit="games"]');
    const row = (id) => settingsPage.locator('#play-limit-table [data-limit="' + id + '"]');
    const rowText = async (id) => (await row(id).locator('[role="cell"]').allInnerTexts())
      .map((text) => text.replace(/\s+/g, ' ')).join('|');
    assert.equal(await rowText('playMinutes'), 'play time|0s|none|Set');
    await shot(settingsPage, 'settings-no-limits', '#play-limits');

    // Setting a games limit of 2: a double click on Continue must not also
    // confirm, since the confirm button is never where Continue was.
    await row('games').getByRole('button', { name: 'Set' }).click();
    const dialog = settingsPage.locator('#play-limit-dialog');
    await dialog.locator('input').fill('2');
    await shot(settingsPage, 'dialog-step-1', '#play-limit-dialog');
    await dialog.getByRole('button', { name: 'Continue' }).dblclick();
    assert.equal(await dialog.evaluate((d) => d.open), true, 'a double click must not confirm');
    assert.equal(await rowText('games'), 'games|0|none|Set', 'a double click must not confirm');
    assert.match(await dialog.innerText(), /Confirm again[\s\S]*2 games per day/);
    await shot(settingsPage, 'dialog-step-2', '#play-limit-dialog');
    await dialog.getByRole('button', { name: 'Set limit' }).click();
    // The dialog closes once the change is stored.
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await rowText('games'), 'games|0|2|Change');

    // The game tab sees the limit and records its boards as play spans.
    const gamePage = await context.newPage();
    watch(gamePage);
    await gamePage.goto('http://127.0.0.1:8099/');
    await gamePage.waitForFunction(() => !document.documentElement.classList.contains('game-booting'));
    assert.equal(await gamePage.locator('#play-limits-use').innerText(), 'today: 0 of 2 games');
    assert.equal(await gamePage.locator('#play-limits-btn').innerText(), 'daily limits',
      'today\'s use is text in the top bar, never the link\'s label');
    assert.deepEqual(await gamePage.locator('#top-bar > *').evaluateAll((items) => items.map((item) => item.id)),
      ['top-right', 'scores-nav', 'play-limits-use', 'play-limits-btn', 'settings-btn'],
      'the top bar holds states/archive, see scores, today\'s use, the limits link, and settings');
    const clickCell = async (index) => {
      const cell = gamePage.locator('#board .cell').nth(index);
      await cell.click();
    };
    await clickCell(40);
    assert.equal(await gamePage.evaluate(() => gameState === 'playing' || gameState === 'won'), true);
    assert.equal(await gamePage.locator('#play-limits-use').innerText(), 'today: 1 of 2 games');
    await settingsPage.waitForFunction(() => document.querySelector(
      '#play-limit-table [data-limit="games"] .play-limit-used').textContent === '1');
    // Restarting abandons the board; the second board reaches the limit
    // when it starts and still plays on, flags and all. A board the first
    // click won was finished, not abandoned.
    const endingAtRestart = () => gamePage.evaluate(() => (gameState === 'playing' ? 'restarted' : 'finished'));
    const expectedEndings = [await endingAtRestart()];
    await gamePage.locator('#face-button').click();
    await clickCell(40);
    assert.equal(await gamePage.evaluate(() => gameState === 'playing' || gameState === 'won'), true,
      'the board that reaches the limit plays on');
    assert.equal(await gamePage.locator('#play-limits-use').innerText(), 'no flags: 2 of 2 games, closes at 3');
    assert.equal(await gamePage.evaluate(() => boardFlagsBlocked), false, 'a board keeps the flags it started with');

    // The default penalty: the next half-limit of boards (one, for 2) is
    // dealt without flags. A right press on a covered square is refused,
    // before and after the first click.
    expectedEndings.push(await endingAtRestart());
    await gamePage.locator('#face-button').click();
    assert.equal(await gamePage.locator('#play-limit-closed').isVisible(), false, 'no flags is not closed');
    const coveredIndex = () => gamePage.evaluate(() => cells.findIndex((cell) => !cell.revealed && !cell.mine));
    const rightClick = async (index) => {
      await gamePage.locator('#board .cell').nth(index).click({ button: 'right' });
    };
    await rightClick(0);
    assert.equal(await gamePage.evaluate(() => flagsCount), 0, 'no flag on a ready no-flags board');
    assert.equal(await gamePage.locator('#play-limits-use').evaluate((use) => use.classList.contains('refused')),
      true, 'today\u2019s use answers a refused flag');
    await shot(gamePage, 'game-no-flags-use', '#top-bar');
    await clickCell(40);
    assert.equal(await gamePage.evaluate(() => boardFlagsBlocked), true);
    await rightClick(await coveredIndex());
    assert.equal(await gamePage.evaluate(() => flagsCount), 0, 'no flag once the no-flags board is in play');
    assert.equal(await gamePage.locator('#play-limits-use').innerText(),
      'limit reached: 3 of 2 games and 1 without flags');
    // Lose on a mine beside an open number, outside any sealed pocket, so the
    // record is written: it states that flags were blocked. A real click, as
    // the game end judges each decision from the press that made it.
    await clickCell(await gamePage.evaluate(() => cells.findIndex((cell, index) => cell.mine
      && neighbors(index).some((n) => cells[n].revealed))));
    await gamePage.waitForFunction(() => gameState === 'lost'
      && history[modeKey()] !== undefined && history[modeKey()].at(-1).flagsBlocked === true);
    // Each saved span says how its board left play, which the session
    // results count abandoned boards by.
    assert.deepEqual(await gamePage.evaluate(() => new Promise((resolve) => readAllPlaySpans((spans) =>
      resolve(spans.map((span) => span.ending))))), [...expectedEndings, 'finished'],
    'restarted boards and the lost one are saved with how they left play');
    await gamePage.locator('#face-button').click();
    assert.equal(await gamePage.locator('#play-limit-closed').isVisible(), true);
    assert.match(await gamePage.locator('#play-limit-closed').innerText(),
      /Done for today\s+3 of 2 games and 1 without flags\s+new games from 4:00/);
    await shot(gamePage, 'game-closed-board', '#game-area');
    await gamePage.locator('#play-limit-closed').click();
    await gamePage.evaluate(() => { revealCell(0); toggleFlag(1, null); });
    assert.equal(await gamePage.evaluate(() => gameState + ' ' + revealedCount + ' ' + flagsCount),
      'ready 0 0', 'a closed board cannot start');

    // Reached: raising and removing are refused; lowering is allowed.
    // Background tabs get throttled frames, which every action waits on.
    await settingsPage.bringToFront();
    await settingsPage.waitForFunction(() => document.querySelector(
      '#play-limit-table [data-limit="games"]').classList.contains('reached'));
    assert.equal(await rowText('games'), 'games|3|2|closed locked until 4:00 Change');
    await shot(settingsPage, 'settings-reached', '#play-limits');
    await row('games').getByRole('button', { name: 'Change' }).click();
    assert.match(await dialog.innerText(), /Today it can only be lowered: reached, so locked until 4:00/);
    await dialog.getByRole('button', { name: 'Remove limit' }).click();
    assert.match(await dialog.innerText(), /Removing is locked: reached, so locked until 4:00/);
    await dialog.locator('input').fill('5');
    await dialog.getByRole('button', { name: 'Continue' }).click();
    assert.match(await dialog.innerText(), /Raising is locked/);
    await dialog.locator('input').fill('1');
    await dialog.getByRole('button', { name: 'Continue' }).click();
    assert.match(await dialog.innerText(), /1 games per day[\s\S]*Already reached today/);
    await dialog.getByRole('button', { name: 'Set limit' }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await rowText('games'), 'games|3|1|closed locked until 4:00 Change');
    await gamePage.waitForFunction(() => document.getElementById('play-limits-use').textContent
      === 'limit reached: 3 of 1 games and 1 without flags');

    // More than two minutes of play locks raising any limit, reached or not.
    await gamePage.evaluate(() => {
      const now = Date.now();
      savePlaySpan({ startedAt: now - 200000, lastSeenAt: now - 50000, endedAt: now - 50000,
        width: 30, height: 16, mines: 99, playMode: 'standard' });
    });
    await settingsPage.waitForFunction(() => document.querySelector(
      '#play-limit-table [data-limit="expertGames"] .play-limit-used').textContent === '1');
    await row('playMinutes').getByRole('button', { name: 'Set' }).click();
    await dialog.locator('input').fill('30');
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await dialog.getByRole('button', { name: 'Set limit' }).click();
    await dialog.waitFor({ state: 'hidden' });
    await row('playMinutes').getByRole('button', { name: 'Change' }).click();
    await dialog.getByRole('button', { name: 'Remove limit' }).click();
    assert.match(await dialog.innerText(), /Removing is locked: over 2m 00s played today/);
    await settingsPage.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(settingsPage.url(), 'http://127.0.0.1:8099/settings.html', 'Esc closes only the dialog');

    // The penalty: closing at once tightens, so it works any time; going
    // back to no flags first is then locked for the day.
    const penaltyLine = settingsPage.locator('#play-limit-penalty');
    assert.equal((await penaltyLine.innerText()).replace(/\s+/g, ' '), 'when a limit is reached no flags first Change');
    await penaltyLine.getByRole('button', { name: 'Change' }).click();
    await dialog.getByLabel(/closed at once/).check();
    await shot(settingsPage, 'penalty-dialog', '#play-limit-dialog');
    await dialog.getByRole('button', { name: 'Continue' }).dblclick();
    assert.equal(await dialog.evaluate((d) => d.open), true, 'a double click must not confirm the penalty');
    assert.match(await dialog.innerText(), /Confirm again[\s\S]*When a limit is reached: closed at once/);
    await dialog.getByRole('button', { name: 'Change' }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal((await penaltyLine.innerText()).replace(/\s+/g, ' '),
      'when a limit is reached closed at once locked until 4:00 Change');
    await penaltyLine.getByRole('button', { name: 'Change' }).click();
    await dialog.getByLabel(/no flags first/).check();
    await dialog.getByRole('button', { name: 'Continue' }).click();
    assert.match(await dialog.innerText(), /Going back to no flags first is locked: over 2m 00s played today/);
    await settingsPage.keyboard.press('Escape');

    await gamePage.bringToFront();
    await gamePage.reload();
    await gamePage.waitForFunction(() => !document.documentElement.classList.contains('game-booting'));
    assert.equal(await gamePage.locator('#play-limit-closed').isVisible(), true, 'limits survive a reload');
    assert.match(await gamePage.locator('#play-limits-use').innerText(),
      /^limit reached: 2m 3\ds of 30m · 4 of 1 games$/);
    await shot(gamePage, 'game-limits-use', '#top-bar');

    // Stop time: a past one closes a ready board in another tab at once.
    const fresh = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
    const freshSettings = await fresh.newPage();
    const freshGame = await fresh.newPage();
    watch(freshSettings);
    watch(freshGame);
    await freshGame.goto('http://127.0.0.1:8099/');
    await freshGame.waitForFunction(() => !document.documentElement.classList.contains('game-booting'));
    assert.equal(await freshGame.locator('#top-bar #play-limits-btn').isVisible(), true,
      'with no limit set the top bar still links to the limits');
    assert.equal(await freshGame.locator('#play-limits-use').isVisible(), false,
      'with no limit set there is no use to show');
    await shot(freshGame, 'game-no-limits-link', '#top-bar');
    await freshSettings.bringToFront();
    await freshSettings.goto('http://127.0.0.1:8099/settings.html');
    await freshSettings.waitForSelector('#play-limit-table [data-limit="stopAt"]');
    const minute = await freshSettings.evaluate(() => {
      const d = new Date(Date.now() - 60000);
      return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    });
    const reachable = await freshSettings.evaluate(() => playDayMinuteOf(minuteOfDayAt(Date.now())) > 0);
    if (reachable) {
      await freshSettings.locator('#play-limit-table [data-limit="stopAt"] button').click();
      const freshDialog = freshSettings.locator('#play-limit-dialog');
      await freshDialog.locator('input').fill(minute);
      await freshDialog.getByRole('button', { name: 'Continue' }).click();
      await freshDialog.getByRole('button', { name: 'Set limit' }).click();
      await freshGame.waitForSelector('#play-limit-closed:not([hidden])');
      assert.match(await freshGame.locator('#play-limit-closed').innerText(), /stop time \d+:\d\d/);
    }
    await fresh.close();

    // Missed messages. A board another tab stored without this settings page
    // hearing of it still locks raising a limit: the second confirmation
    // checks the stored spans. A game tab shown again, or restored from the
    // back-forward cache, reads the limits it did not hear about.
    const quiet = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
    const quietSettings = await quiet.newPage();
    const quietGame = await quiet.newPage();
    watch(quietSettings);
    watch(quietGame);
    await quietSettings.goto('http://127.0.0.1:8099/settings.html');
    await quietSettings.waitForSelector('#play-limit-table [data-limit="games"]');
    const quietDialog = quietSettings.locator('#play-limit-dialog');
    await quietSettings.locator('#play-limit-table [data-limit="games"] button').click();
    await quietDialog.locator('input').fill('50');
    await quietDialog.getByRole('button', { name: 'Continue' }).click();
    await quietDialog.getByRole('button', { name: 'Set limit' }).click();
    await quietDialog.waitFor({ state: 'hidden' });
    await quietGame.goto('http://127.0.0.1:8099/');
    await quietGame.waitForFunction(() => !document.documentElement.classList.contains('game-booting'));
    assert.equal(await quietGame.locator('#play-limits-use').innerText(), 'today: 0 of 50 games');
    // Written straight to the stores, as if every message were lost.
    const storeQuietly = (page, writes) => page.evaluate((writes) => new Promise((resolve, reject) => {
      const tx = db.transaction([USERDATA_STORE, PLAY_SPAN_STORE], 'readwrite');
      if (writes.span !== undefined) {
        const now = Date.now();
        tx.objectStore(PLAY_SPAN_STORE).put({ startedAt: now - 200000, lastSeenAt: now - 50000, endedAt: now - 50000,
          width: 9, height: 9, mines: 10, playMode: 'standard', ending: 'finished', safeRevealed: 5 });
      }
      for (const [kind, value] of Object.entries(writes.userdata ?? {})) tx.objectStore(USERDATA_STORE).put(value, kind);
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    }), writes);
    await storeQuietly(quietSettings, { span: true });
    await quietSettings.bringToFront();
    await quietSettings.locator('#play-limit-table [data-limit="games"] button').click();
    await quietDialog.locator('input').fill('60');
    await quietDialog.getByRole('button', { name: 'Continue' }).click();
    assert.match(await quietDialog.innerText(), /Confirm again/, 'this page has not heard of the board');
    await quietDialog.getByRole('button', { name: 'Set limit' }).click();
    await quietDialog.locator('text=Raising is locked: over 2m 00s played today').waitFor();
    assert.equal(await quietSettings.evaluate(() => playLimits.games), 50);
    await quietSettings.keyboard.press('Escape');

    await quietGame.bringToFront();
    assert.equal(await quietGame.locator('#play-limits-use').innerText(), 'today: 0 of 50 games', 'nothing heard yet');
    await storeQuietly(quietGame, { userdata: { playLimits: { games: 1 }, playLimitPenalty: 'closed' } });
    await quietGame.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await quietGame.waitForSelector('#play-limit-closed:not([hidden])');
    assert.equal(await quietGame.locator('#play-limits-use').innerText(), 'limit reached: 1 of 1 games');
    await storeQuietly(quietGame, { userdata: { playLimits: { games: 50 } } });
    await quietGame.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    await quietGame.waitForSelector('#play-limit-closed', { state: 'hidden' });
    assert.equal(await quietGame.locator('#play-limits-use').innerText(), 'today: 1 of 50 games');
    await quiet.close();

    assert.deepEqual(errors, []);
    console.log('play-limits browser check passed');
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
