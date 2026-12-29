'use strict';
// Daily play limits end to end on the permanent test origin with a fresh
// profile: setting a limit through both confirmations, a double click that
// must not confirm, play spans shared live between a game tab and the
// settings tab, the closed board, tightening while locked, the reached and
// two-minute locks, persistence across a reload, and missed and late
// messages: a lock found from stored spans no message announced, a
// proposal reading limits this page missed, a late copy of an ended board,
// a game tab reading limits when shown again, restored, or told, two
// reads answered out of order, two boards started in one millisecond, and
// limits tightened while the game page starts.
//
// Usage: node tests/play-limits-browser-check.js PLAYWRIGHT_CORE_DIR EXECUTABLE [SCREENSHOT_DIR]
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require(process.argv[2]);
const { TEST_ORIGIN: ORIGIN, assertServesCheckout, confineToTestOrigin, gotoStored, reloadStored } = require('./test-origin.js');
const shots = process.argv[4];

(async () => {
  await assertServesCheckout();
  const browser = await chromium.launch({ executablePath: process.argv[3],
    headless: true, args: ['--no-sandbox'] });
  const refused = [];
  await confineToTestOrigin(browser, refused);
  try {
    const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
    const errors = [];
    const watch = (page) => page.on('pageerror', (error) => errors.push(error.message));
    // Waits until locator's text matches re: a proposal reads the store
    // before its dialog answers.
    const shows = (locator, re) => locator.evaluate((element, [source, flags]) => new Promise((resolve, reject) => {
      const deadline = Date.now() + 10000;
      const check = () => {
        if (new RegExp(source, flags).test(element.innerText)) resolve();
        else if (Date.now() > deadline) reject(new Error('never showed /' + source + '/; shows: ' + element.innerText));
        else setTimeout(check, 20);
      };
      check();
    }), [re.source, re.flags]);
    const shot = async (page, name, locator) => {
      if (shots === undefined) return;
      await (locator === undefined ? page : page.locator(locator))
        .screenshot({ path: path.join(shots, name + '.png') });
    };

    const settingsPage = await context.newPage();
    watch(settingsPage);
    await gotoStored(settingsPage, ORIGIN + 'settings.html');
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
    await shows(dialog, /Confirm again[\s\S]*2 games per day/);
    assert.equal(await dialog.evaluate((d) => d.open), true, 'a double click must not confirm');
    assert.equal(await rowText('games'), 'games|0|none|Set', 'a double click must not confirm');
    await shot(settingsPage, 'dialog-step-2', '#play-limit-dialog');
    await dialog.getByRole('button', { name: 'Set limit' }).click();
    // The dialog closes once the change is stored.
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await rowText('games'), 'games|0|2|Change');

    // The game tab sees the limit and records its boards as play spans.
    const gamePage = await context.newPage();
    watch(gamePage);
    await gotoStored(gamePage, ORIGIN);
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
    // Lose on a mine beside an open number so the record is written: it states
    // that flags were blocked. Under Guardian Angel v5 a symmetric first-click
    // mine can be saved once, so click again if the game is still playing.
    while (await gamePage.evaluate(() => gameState === 'playing')) {
      const target = await gamePage.evaluate(() => {
        const adj = cells.findIndex((cell, index) => cell.mine && neighbors(index).some((n) => cells[n].revealed));
        return adj !== -1 ? adj : cells.findIndex((cell) => cell.mine);
      });
      await clickCell(target);
    }
    await gamePage.waitForFunction(() => gameState === 'lost'
      && history !== null && history[modeKey()] !== undefined && history[modeKey()].at(-1).flagsBlocked === true);
    // Each saved span says how its board left play, which the session
    // results count abandoned boards by.
    assert.deepEqual(await gamePage.evaluate(() => new Promise((resolve) => readPlayLimitState(null, (stored, spans) =>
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
    await shows(dialog, /Removing is locked: reached, so locked until 4:00/);
    await dialog.locator('input').fill('5');
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await shows(dialog, /Raising is locked/);
    await dialog.locator('input').fill('1');
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await shows(dialog, /1 games per day[\s\S]*Already reached today/);
    await dialog.getByRole('button', { name: 'Set limit' }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await rowText('games'), 'games|3|1|closed locked until 4:00 Change');
    await gamePage.waitForFunction(() => document.getElementById('play-limits-use').textContent
      === 'limit reached: 3 of 1 games and 1 without flags');

    // More than two minutes of play locks raising any limit, reached or not.
    await gamePage.evaluate(() => {
      const now = Date.now();
      savePlaySpan({ id: newPlaySpanId(), startedAt: now - 200000, lastSeenAt: now - 50000, endedAt: now - 50000,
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
    await shows(dialog, /Removing is locked: over 2m 00s played today/);
    await settingsPage.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(settingsPage.url(), ORIGIN + 'settings.html', 'Esc closes only the dialog');

    // The penalty: closing at once tightens, so it works any time; going
    // back to no flags first is then locked for the day.
    const penaltyLine = settingsPage.locator('#play-limit-penalty');
    assert.equal((await penaltyLine.innerText()).replace(/\s+/g, ' '), 'when a limit is reached no flags first Change');
    await penaltyLine.getByRole('button', { name: 'Change' }).click();
    await dialog.getByLabel(/closed at once/).check();
    await shot(settingsPage, 'penalty-dialog', '#play-limit-dialog');
    await dialog.getByRole('button', { name: 'Continue' }).dblclick();
    await shows(dialog, /Confirm again[\s\S]*When a limit is reached: closed at once/);
    assert.equal(await dialog.evaluate((d) => d.open), true, 'a double click must not confirm the penalty');
    await dialog.getByRole('button', { name: 'Change' }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal((await penaltyLine.innerText()).replace(/\s+/g, ' '),
      'when a limit is reached closed at once locked until 4:00 Change');
    await penaltyLine.getByRole('button', { name: 'Change' }).click();
    await dialog.getByLabel(/no flags first/).check();
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await shows(dialog, /Going back to no flags first is locked: over 2m 00s played today/);
    await settingsPage.keyboard.press('Escape');

    await gamePage.bringToFront();
    await reloadStored(gamePage);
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
    await gotoStored(freshGame, ORIGIN);
    await freshGame.waitForFunction(() => !document.documentElement.classList.contains('game-booting'));
    assert.equal(await freshGame.locator('#top-bar #play-limits-btn').isVisible(), true,
      'with no limit set the top bar still links to the limits');
    assert.equal(await freshGame.locator('#play-limits-use').isVisible(), false,
      'with no limit set there is no use to show');
    await shot(freshGame, 'game-no-limits-link', '#top-bar');
    await freshSettings.bringToFront();
    await gotoStored(freshSettings, ORIGIN + 'settings.html');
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

    // Missed and late messages. Each step writes straight to the stores, so
    // no page hears of it unless the step says so.
    const quiet = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
    const quietSettings = await quiet.newPage();
    const quietGame = await quiet.newPage();
    watch(quietSettings);
    watch(quietGame);
    await gotoStored(quietSettings, ORIGIN + 'settings.html');
    await quietSettings.waitForSelector('#play-limit-table [data-limit="games"]');
    const quietDialog = quietSettings.locator('#play-limit-dialog');
    const proposeGames = async (value) => {
      await quietSettings.locator('#play-limit-table [data-limit="games"] button').click();
      await quietDialog.locator('input').fill(String(value));
      await quietDialog.getByRole('button', { name: 'Continue' }).click();
    };
    await proposeGames(50);
    await quietDialog.getByRole('button', { name: 'Set limit' }).click();
    await quietDialog.waitFor({ state: 'hidden' });
    await gotoStored(quietGame, ORIGIN);
    await quietGame.waitForFunction(() => !document.documentElement.classList.contains('game-booting'));
    assert.equal(await quietGame.locator('#play-limits-use').innerText(), 'today: 0 of 50 games');
    // A finished board of 150 s, a second board started in the same
    // millisecond as another (its twin), or stored limits and penalty; a
    // span can be announced as a game tab announces it. Resolves with the
    // span.
    const storeQuietly = (page, writes) => page.evaluate((writes) => new Promise((resolve, reject) => {
      const tx = db.transaction([USERDATA_STORE, PLAY_SPAN_STORE], 'readwrite');
      const now = Date.now();
      const span = writes.span ? { id: newPlaySpanId(), startedAt: now - 200000, lastSeenAt: now - 50000,
        endedAt: now - 50000, width: 9, height: 9, mines: 10, playMode: 'standard', ending: 'finished', safeRevealed: 5 }
        : writes.twinOf !== undefined ? { ...writes.twinOf, id: newPlaySpanId() } : null;
      if (span !== null) tx.objectStore(PLAY_SPAN_STORE).put(span);
      for (const [kind, value] of Object.entries(writes.userdata ?? {})) tx.objectStore(USERDATA_STORE).put(value, kind);
      tx.oncomplete = () => {
        if (writes.announce) new BroadcastChannel(PLAY_LIMITS_CHANNEL).postMessage({ span });
        resolve(span);
      };
      tx.onabort = () => reject(tx.error);
    }), writes);
    const post = (page, message) => page.evaluate((message) => new BroadcastChannel(PLAY_LIMITS_CHANNEL).postMessage(message), message);
    const dialogShows = (re) => quietSettings.waitForFunction(([source, flags]) =>
      new RegExp(source, flags).test(document.getElementById('play-limit-dialog').innerText), [re.source, re.flags]);

    // A board stored between the two confirmations, unheard, still locks the
    // raise: the second confirmation checks the stored spans.
    await quietSettings.bringToFront();
    await proposeGames(60);
    await dialogShows(/Confirm again/);
    const quietSpan = await storeQuietly(quietGame, { span: true });
    await quietDialog.getByRole('button', { name: 'Set limit' }).click();
    await dialogShows(/Raising is locked: over 2m 00s played today/);
    assert.equal(await quietSettings.evaluate(() => playLimits.games), 50);
    await quietSettings.keyboard.press('Escape');

    // The first confirmation reads the store too: with the board now heard
    // of, a limit another tab raised to 100 unheard makes 60 a lowering,
    // not a locked raise from 50.
    await post(quietGame, { span: quietSpan });
    await quietSettings.waitForFunction(() => document.querySelector(
      '#play-limit-table [data-limit="games"] .play-limit-used').textContent === '1');
    await storeQuietly(quietGame, { userdata: { playLimits: { games: 100 } } });
    await proposeGames(60);
    await dialogShows(/Confirm again[\s\S]*60 games per day/);
    await quietDialog.getByRole('button', { name: 'Set limit' }).click();
    await quietDialog.waitFor({ state: 'hidden' });
    assert.equal(await quietSettings.evaluate(() => playLimits.games), 60);

    // A late copy of the board from before it ended never undoes the end,
    // on either page.
    await quietGame.bringToFront();
    await quietGame.waitForFunction((id) => playSpans.get(id)?.endedAt !== null
      && document.getElementById('play-limits-use').textContent === 'today: 1 of 60 games', quietSpan.id);
    // A board another tab started in the same millisecond is a second span,
    // not a replacement. Announced after the late copy, it shows when the
    // late copy has been heard.
    const twin = await storeQuietly(quietGame, { twinOf: quietSpan });
    assert.equal(await quietGame.evaluate((startedAt) => new Promise((resolve) => readPlayLimitState(null, (stored, spans) =>
      resolve(spans.filter((span) => span.startedAt === startedAt).length))), quietSpan.startedAt), 2,
    'both boards started in one millisecond are stored');
    await post(quietSettings, { span: { ...quietSpan, lastSeenAt: quietSpan.startedAt + 1000, endedAt: null, ending: null } });
    await post(quietSettings, { span: twin });
    for (const page of [quietGame, quietSettings]) {
      await page.waitForFunction((id) => playSpans.has(id), twin.id);
      assert.equal(await page.evaluate((id) => playSpans.get(id).endedAt !== null, quietSpan.id), true,
        'a late unfinished copy leaves the board ended');
    }

    // A game tab shown again, restored from the back-forward cache, or told
    // that limits were stored reads them. Playwright turns real back-forward
    // restores off in both browsers, so the restore is the pageshow event a
    // restore fires.
    await storeQuietly(quietGame, { userdata: { playLimits: { games: 2 }, playLimitPenalty: 'closed' } });
    assert.equal(await quietGame.locator('#play-limits-use').innerText(), 'today: 2 of 60 games', 'nothing heard yet');
    await quietGame.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await quietGame.waitForSelector('#play-limit-closed:not([hidden])');
    assert.equal(await quietGame.locator('#play-limits-use').innerText(), 'limit reached: 2 of 2 games');
    await storeQuietly(quietGame, { userdata: { playLimits: { games: 50 } } });
    await quietGame.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    await quietGame.waitForSelector('#play-limit-closed', { state: 'hidden' });
    assert.equal(await quietGame.locator('#play-limits-use').innerText(), 'today: 2 of 50 games');
    await storeQuietly(quietGame, { userdata: { playLimits: { games: 2 } } });
    await post(quietSettings, { limitsStored: true });
    await quietGame.waitForSelector('#play-limit-closed:not([hidden])');

    // Two reads answered out of order: the earlier one, older, is dropped.
    await quietGame.evaluate(() => {
      const read = readPlayLimitState;
      window.heldRead = null;
      readPlayLimitState = (from, onLoaded) => read(from, (stored, spans) => {
        if (window.heldRead === null) window.heldRead = () => onLoaded(stored, spans);
        else onLoaded(stored, spans);
      });
    });
    await quietGame.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await quietGame.waitForFunction(() => window.heldRead !== null);
    await storeQuietly(quietGame, { userdata: { playLimits: { games: 50 } } });
    await quietGame.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await quietGame.waitForSelector('#play-limit-closed', { state: 'hidden' });
    await quietGame.evaluate(() => window.heldRead());
    assert.equal(await quietGame.locator('#play-limits-use').innerText(), 'today: 2 of 50 games',
      'the earlier read, answered last, is dropped');
    assert.equal(await quietGame.locator('#play-limit-closed').isVisible(), false);

    // The settings page drops a late read the same way, and a proposal's
    // reply for a dialog closed meanwhile changes nothing, even with another
    // dialog open in the same place.
    await quietSettings.bringToFront();
    await quietSettings.evaluate(() => {
      const read = readPlayLimitState;
      window.heldRead = null;
      window.holdNextRead = true;
      readPlayLimitState = (from, onLoaded) => read(from, (stored, spans) => {
        if (window.holdNextRead) {
          window.holdNextRead = false;
          window.heldRead = () => onLoaded(stored, spans);
        } else {
          onLoaded(stored, spans);
        }
      });
    });
    await post(quietGame, { limitsStored: true });
    await quietSettings.waitForFunction(() => window.heldRead !== null);
    await storeQuietly(quietGame, { userdata: { playLimits: { games: 40 } } });
    await post(quietGame, { limitsStored: true });
    await quietSettings.waitForFunction(() => playLimits.games === 40);
    await quietSettings.evaluate(() => window.heldRead());
    assert.equal(await quietSettings.evaluate(() => playLimits.games), 40, 'the earlier read, answered last, is dropped');
    assert.match(await quietSettings.locator('#play-limit-table [data-limit="games"]').innerText(), /40/);
    await quietSettings.evaluate(() => {
      window.heldRead = null;
      window.holdNextRead = true;
    });
    await proposeGames(30);
    await quietSettings.waitForFunction(() => window.heldRead !== null);
    await quietSettings.keyboard.press('Escape');
    await quietDialog.waitFor({ state: 'hidden' });
    await quietSettings.locator('#play-limit-penalty').getByRole('button', { name: 'Change' }).click();
    await quietSettings.evaluate(() => window.heldRead());
    const penaltyText = await quietDialog.innerText();
    assert.match(penaltyText, /When a limit is reached/, 'the penalty dialog stays');
    assert.doesNotMatch(penaltyText, /30 games per day/, 'the closed proposal\u2019s reply draws nothing');
    await quietSettings.keyboard.press('Escape');
    // A save stored after its dialog was closed and another opened leaves
    // that dialog alone; a refusal it meets is said on the page instead.
    await quietSettings.evaluate(() => {
      const update = updatePlayLimitKinds;
      window.heldSave = null;
      updatePlayLimitKinds = (from, change, onStored) => update(from, change, (stored) => {
        window.heldSave = () => onStored(stored);
      });
    });
    const openPenalty = () => quietSettings.locator('#play-limit-penalty').getByRole('button', { name: 'Change' }).click();
    const openGames = () => quietSettings.locator('#play-limit-table [data-limit="games"] button').click();
    const holdSaveThenOpen = async (confirmName, openOther) => {
      await quietSettings.evaluate(() => { window.heldSave = null; });
      await quietDialog.getByRole('button', { name: confirmName }).click();
      await quietSettings.waitForFunction(() => window.heldSave !== null);
      await quietSettings.keyboard.press('Escape');
      await quietDialog.waitFor({ state: 'hidden' });
      await openOther();
      const shown = await quietDialog.innerHTML();
      await quietSettings.evaluate(() => window.heldSave());
      assert.equal(await quietDialog.evaluate((d) => d.open), true, 'the dialog opened since stays open');
      assert.equal(await quietDialog.innerHTML(), shown, 'the closed dialog’s save draws nothing in the open one');
      await quietSettings.keyboard.press('Escape');
    };
    await proposeGames(35);
    await dialogShows(/Confirm again[\s\S]*35 games per day/);
    await holdSaveThenOpen('Set limit', openPenalty);
    assert.equal(await quietSettings.evaluate(() => playLimits.games), 35);
    assert.match(await quietSettings.locator('#play-limit-table [data-limit="games"]').innerText(), /35/);
    assert.equal(await quietSettings.locator('#settings-status').isVisible(), false, 'a stored change says nothing more');
    await proposeGames(30);
    await dialogShows(/Confirm again[\s\S]*30 games per day/);
    await storeQuietly(quietGame, { userdata: { playLimits: { games: 20 } } });
    await holdSaveThenOpen('Set limit', openPenalty);
    assert.equal(await quietSettings.evaluate(() => playLimits.games), 20);
    assert.match(await quietSettings.locator('#settings-status').innerText(),
      /^The daily games limit was not changed\. Raising is locked: over 2m 00s played today/);
    await storeQuietly(quietGame, { userdata: { playLimitPenalty: 'no-flags-first' } });
    await post(quietGame, { limitsStored: true });
    await quietSettings.waitForFunction(() => playLimitPenalty === 'no-flags-first');
    await openPenalty();
    await quietDialog.getByLabel(/closed at once/).check();
    await quietDialog.getByRole('button', { name: 'Continue' }).click();
    await dialogShows(/Confirm again[\s\S]*When a limit is reached: closed at once/);
    await holdSaveThenOpen('Change', openGames);
    assert.equal(await quietSettings.evaluate(() => playLimitPenalty), 'closed');
    // Reopened on the same limit, the dialog keeps the new edit.
    await proposeGames(15);
    await dialogShows(/Confirm again[\s\S]*15 games per day/);
    await holdSaveThenOpen('Set limit', openGames);
    assert.equal(await quietSettings.evaluate(() => playLimits.games), 15);
    // A refusal arriving after the dialog closed but before its close event
    // fires is said on the page too.
    await quietSettings.evaluate(() => {
      settingsStatus.hidden = true;
      settingsStatus.textContent = '';
      window.heldSave = null;
    });
    await proposeGames(12);
    await dialogShows(/Confirm again[\s\S]*12 games per day/);
    await storeQuietly(quietGame, { userdata: { playLimits: { games: 10 } } });
    await quietDialog.getByRole('button', { name: 'Set limit' }).click();
    await quietSettings.waitForFunction(() => window.heldSave !== null);
    await quietSettings.evaluate(() => {
      playLimitDialog.close();
      window.heldSave();
    });
    assert.match(await quietSettings.locator('#settings-status').innerText(),
      /^The daily games limit was not changed\. Raising is locked/);
    // A penalty change refused after its dialog closed is said on the page.
    await storeQuietly(quietGame, { userdata: { playLimitPenalty: 'no-flags-first' } });
    await post(quietGame, { limitsStored: true });
    await quietSettings.waitForFunction(() => playLimitPenalty === 'no-flags-first');
    await openPenalty();
    await quietDialog.getByLabel(/closed at once/).check();
    await quietDialog.getByRole('button', { name: 'Continue' }).click();
    await dialogShows(/Confirm again[\s\S]*When a limit is reached: closed at once/);
    await storeQuietly(quietGame, { userdata: { playLimitPenalty: 'closed' } });
    await holdSaveThenOpen('Change', openGames);
    assert.equal(await quietSettings.locator('#settings-status').innerText(),
      'The choice for when a limit is reached was not changed. That is the current choice.');
    // Closed and the other editor opened in one task, before the close
    // event: a late proposal or save reply leaves the new dialog alone, and
    // the close event, when it comes, leaves the new edit in place.
    const reopenBeforeCloseEvent = (release) => quietSettings.evaluate((release) => {
      window.closeFired = new Promise((resolve) => playLimitDialog.addEventListener('close', resolve, { once: true }));
      playLimitDialog.close();
      [...document.querySelectorAll('#play-limit-penalty button')].find((button) => button.textContent === 'Change').click();
      const shown = playLimitDialog.innerHTML;
      window[release]();
      return playLimitDialog.open && playLimitDialog.innerHTML === shown;
    }, release);
    await quietSettings.evaluate(() => {
      window.heldRead = null;
      window.holdNextRead = true;
    });
    await proposeGames(9);
    await quietSettings.waitForFunction(() => window.heldRead !== null);
    assert.equal(await reopenBeforeCloseEvent('heldRead'), true, 'a late proposal reply draws nothing in the new dialog');
    await quietSettings.evaluate(() => window.closeFired);
    assert.equal(await quietSettings.evaluate(() => playLimitPenaltyEdit !== null), true, 'the late close event keeps the new edit');
    await quietSettings.keyboard.press('Escape');
    await proposeGames(9);
    await dialogShows(/Confirm again[\s\S]*9 games per day/);
    await quietSettings.evaluate(() => { window.heldSave = null; });
    await quietDialog.getByRole('button', { name: 'Set limit' }).click();
    await quietSettings.waitForFunction(() => window.heldSave !== null);
    assert.equal(await reopenBeforeCloseEvent('heldSave'), true, 'a late save reply draws nothing in the new dialog');
    await quietSettings.evaluate(() => window.closeFired);
    assert.equal(await quietSettings.evaluate(() => [playLimits.games, playLimitPenaltyEdit !== null].join()), '9,true');
    await quietSettings.keyboard.press('Escape');
    // Two submissions before either reply: only the later one answers, even
    // when the earlier one's reply, a refusal, comes first.
    await quietSettings.evaluate(() => {
      const read = readPlayLimitState;
      window.heldReads = [];
      window.holdReads = true;
      readPlayLimitState = (from, onLoaded) => read(from, (stored, spans) => {
        if (window.holdReads) window.heldReads.push(() => onLoaded(stored, spans));
        else onLoaded(stored, spans);
      });
    });
    await openGames();
    await quietDialog.locator('input').fill('9');
    await quietDialog.getByRole('button', { name: 'Continue' }).click();
    await quietDialog.locator('input').fill('8');
    await quietDialog.getByRole('button', { name: 'Continue' }).click();
    await quietSettings.waitForFunction(() => window.heldReads.length === 2);
    await quietSettings.evaluate(() => {
      window.holdReads = false;
      for (const release of window.heldReads) release();
    });
    await dialogShows(/Confirm again[\s\S]*8 games per day/);
    // A second click on the confirm button while the change saves starts
    // nothing, so nothing says the stored change was refused.
    await quietSettings.evaluate(() => {
      const update = updatePlayLimitKinds;
      window.saves = 0;
      window.heldSave = null;
      settingsStatus.hidden = true;
      settingsStatus.textContent = '';
      updatePlayLimitKinds = (...args) => {
        window.saves++;
        return update(...args);
      };
    });
    await quietDialog.getByRole('button', { name: 'Set limit' }).dblclick();
    await quietSettings.waitForFunction(() => window.heldSave !== null);
    await quietSettings.evaluate(() => window.heldSave());
    await quietDialog.waitFor({ state: 'hidden' });
    assert.equal(await quietSettings.evaluate(() => [window.saves, playLimits.games, settingsStatus.hidden].join()), '1,8,true');
    // The page's next transaction of a mode fails: a read-write one aborts
    // in place of its commit, a read-only one once its requests are made.
    const failNextTransaction = (mode) => quietSettings.evaluate((mode) => {
      const transaction = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function (stores, txMode) {
        const tx = transaction.call(this, stores, txMode);
        if ((txMode ?? 'readonly') !== mode) return tx;
        IDBDatabase.prototype.transaction = transaction;
        if (mode === 'readwrite') tx.commit = () => tx.abort();
        else queueMicrotask(() => tx.abort());
        return tx;
      };
    }, mode);
    const alerts = () => quietDialog.locator('p[role="alert"]').count();
    // A save that fails says so in its dialog (the page's status line is
    // behind it), whose confirm button then tries again.
    await openGames();
    await quietDialog.locator('input').fill('7');
    await quietDialog.getByRole('button', { name: 'Continue' }).click();
    await dialogShows(/Confirm again[\s\S]*7 games per day/);
    await failNextTransaction('readwrite');
    await quietDialog.getByRole('button', { name: 'Set limit' }).click();
    await dialogShows(/Confirm again[\s\S]*7 games per day[\s\S]*Not saved \(transaction aborted\)\. Set limit tries again\./);
    assert.deepEqual(errors.splice(0).map((message) => /^daily limits save failed/.test(message)), [true]);
    await quietSettings.evaluate(() => { window.heldSave = null; });
    await quietDialog.getByRole('button', { name: 'Set limit' }).click();
    await quietSettings.waitForFunction(() => window.heldSave !== null);
    await quietSettings.evaluate(() => window.heldSave());
    await quietDialog.waitFor({ state: 'hidden' });
    assert.equal(await quietSettings.evaluate(() => playLimits.games), 7, 'tried again, the change is stored');
    // A proposal whose read fails says so in its dialog, keeping the value
    // entered, and Continue then reads again.
    await openGames();
    await quietDialog.locator('input').fill('6');
    await failNextTransaction('readonly');
    await quietDialog.getByRole('button', { name: 'Continue' }).click();
    await dialogShows(/The limits could not be read \(transaction aborted\)\. Continue tries again\./);
    assert.deepEqual(errors.splice(0).map((message) => /^daily limits load failed/.test(message)), [true]);
    assert.equal(await quietDialog.locator('input').inputValue(), '6', 'the value entered stays');
    await quietDialog.getByRole('button', { name: 'Continue' }).click();
    await dialogShows(/Confirm again[\s\S]*6 games per day/);
    assert.equal(await alerts(), 0);
    // Another read's failure is the status line's alone: a save in flight
    // still closes its dialog once stored, and a value typed but not sent
    // stays.
    const backgroundReadFails = async () => {
      await quietSettings.evaluate(() => { settingsStatus.textContent = ''; });
      await failNextTransaction('readonly');
      await post(quietGame, { limitsStored: true });
      await quietSettings.waitForFunction(() => /^daily limits load failed/.test(settingsStatus.textContent));
      assert.deepEqual(errors.splice(0).map((message) => /^daily limits load failed/.test(message)), [true]);
      assert.equal(await alerts(), 0, 'nothing is said in the dialog');
    };
    await quietSettings.evaluate(() => { window.heldSave = null; });
    await quietDialog.getByRole('button', { name: 'Set limit' }).click();
    await quietSettings.waitForFunction(() => window.heldSave !== null);
    await backgroundReadFails();
    await quietSettings.evaluate(() => window.heldSave());
    await quietDialog.waitFor({ state: 'hidden' });
    assert.equal(await quietSettings.evaluate(() => playLimits.games), 6);
    await openGames();
    await quietDialog.locator('input').fill('4');
    await backgroundReadFails();
    assert.equal(await quietDialog.locator('input').inputValue(), '4', 'the value typed stays');
    // The database closed for another tab's upgrade is said in the open
    // dialog, and in every draw of it after: Back, Continue, and reopening.
    await quietDialog.getByRole('button', { name: 'Continue' }).click();
    await dialogShows(/Confirm again[\s\S]*4 games per day/);
    await quietSettings.evaluate(() => setTimeout(() => db.onversionchange()));
    const closedNotice = /database changed in another tab; reload this page/;
    await dialogShows(closedNotice);
    assert.equal(await quietSettings.locator('#settings-status button', { hasText: 'Reload the page' }).count(), 1,
      'settings status offers a reload button after storage failure');
    assert.equal(await quietDialog.locator('p[role="alert"] button', { hasText: 'Reload the page' }).count(), 1,
      'open limit dialog offers a reload button when the database closed');
    assert.deepEqual(errors.splice(0), ['database changed in another tab; reload this page']);
    await quietDialog.getByRole('button', { name: 'Set limit' }).click();
    assert.match(await quietDialog.innerText(), closedNotice);
    await quietDialog.getByRole('button', { name: 'Back' }).click();
    assert.match(await quietDialog.innerText(), closedNotice);
    await quietDialog.getByRole('button', { name: 'Continue' }).click();
    assert.match(await quietDialog.innerText(), closedNotice);
    await quietSettings.keyboard.press('Escape');
    await openPenalty();
    assert.match(await quietDialog.innerText(), closedNotice);
    await quietDialog.getByRole('button', { name: 'Continue' }).click();
    assert.match(await quietDialog.innerText(), closedNotice);
    assert.deepEqual(errors, [], 'nothing is started on the closed database');
    // Once closed, refreshes no one waits on read nothing, on this page or
    // a game tab: a message, the page shown again, a back-forward restore.
    await quietGame.evaluate(() => setTimeout(() => db.onversionchange()));
    await quietGame.waitForFunction(() => databaseClosedReason !== null);
    assert.deepEqual(errors.splice(0), ['database changed in another tab; reload this page']);
    for (const page of [quietSettings, quietGame]) {
      await page.evaluate(() => {
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      });
    }
    // The page's own channel was opened first, so it has the notice by the
    // time a channel opened now does.
    for (const [to, from] of [[quietSettings, quietGame], [quietGame, quietSettings]]) {
      await to.evaluate(() => {
        window.noticeHeard = new Promise((resolve) => { new BroadcastChannel(PLAY_LIMITS_CHANNEL).onmessage = resolve; });
      });
      await post(from, { limitsStored: true });
      await to.evaluate(() => window.noticeHeard);
    }
    assert.deepEqual(errors, [], 'no read is started on the closed database');
    await quiet.close();

    // Limits another tab stores while the game page starts close the day
    // before the first board is dealt: 3BV countdown opens its own board
    // when dealt, so it must not start one. The game page's first readonly
    // transaction over holdStores is held while the other tab stores the
    // change. Held at the game-records read, after the userdata read, the
    // change is never announced (a tab that stored but has not posted, or a
    // notice not yet delivered), so only a read taken after it refuses the
    // board. Held at the startup read of the limits themselves, the change
    // postdates that read and the notice is received before it loads.
    async function startupCase(holdStores, announce) {
      const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
      await context.addInitScript((hold) => {
        if (location.pathname !== '/') return;
        const transaction = IDBDatabase.prototype.transaction;
        let held = false;
        window.releaseStartupRead = null;
        IDBDatabase.prototype.transaction = function (stores, mode) {
          const tx = transaction.call(this, stores, mode);
          // storageTransaction passes readonly explicitly.
          if (!held && mode === 'readonly' && [stores].flat().join() === hold) {
            held = true;
            let onComplete = null;
            Object.defineProperty(tx, 'oncomplete', { get: () => onComplete, set: (handler) => { onComplete = handler; } });
            tx.addEventListener('complete', (event) => {
              window.releaseStartupRead = () => onComplete.call(tx, event);
            });
          }
          return tx;
        };
      }, holdStores.join());
      const other = await context.newPage();
      const game = await context.newPage();
      watch(other);
      watch(game);
      await gotoStored(other, ORIGIN + 'settings.html');
      await other.waitForSelector('#play-limit-table [data-limit="games"]');
      await other.evaluate(() => new Promise((resolve, reject) => {
        const tx = db.transaction([PLAY_SPAN_STORE], 'readwrite');
        const now = Date.now();
        tx.objectStore(PLAY_SPAN_STORE).put({ id: newPlaySpanId(), startedAt: now - 60000, lastSeenAt: now - 30000,
          endedAt: now - 30000, width: 9, height: 9, mines: 10, playMode: 'standard', ending: 'finished', safeRevealed: 71 });
        tx.oncomplete = () => persistSettingsEntries([[['playMode'], 'pregen-10-3bv-desc']], resolve, reject);
        tx.onabort = () => reject(tx.error);
      }));
      await gotoStored(game, ORIGIN);
      await game.waitForFunction(() => window.releaseStartupRead !== null);
      await other.evaluate((post) => new Promise((resolve, reject) => {
        const tx = db.transaction([USERDATA_STORE], 'readwrite');
        tx.objectStore(USERDATA_STORE).put({ games: 1 }, 'playLimits');
        tx.objectStore(USERDATA_STORE).put('closed', 'playLimitPenalty');
        tx.oncomplete = () => {
          if (post) new BroadcastChannel(PLAY_LIMITS_CHANNEL).postMessage({ limitsStored: true });
          resolve();
        };
        tx.onabort = () => reject(tx.error);
      }), announce);
      if (announce) await game.waitForFunction(() => playLimitsStoredDuringStartup);
      assert.equal(await game.evaluate(() => playLimits), null, 'the held read is before the limits load');
      await game.evaluate(() => window.releaseStartupRead());
      await game.waitForFunction(() => !document.documentElement.classList.contains('game-booting'));
      assert.deepEqual(await game.evaluate(() => [settings.playMode, gameState, currentPlaySpan]),
        ['pregen-10-3bv-desc', 'ready', null], 'no board starts on limits stored during startup: ' + holdStores);
      assert.equal(await game.locator('#play-limit-closed').isVisible(), true);
      assert.equal(await game.locator('#play-limits-use').innerText(), 'limit reached: 1 of 1 games');
      await context.close();
    }
    await startupCase(['userdata'], false);
    await startupCase(['userdata', 'playSpans'], true);

    assert.deepEqual(errors, []);
    assert.deepEqual(refused, [], 'no request left the test origin');
    console.log('play-limits browser check passed');
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
