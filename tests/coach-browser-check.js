'use strict';
// End-to-end browser verification of the Coaching practice modes, quick state
// sampling, Scan shield interception, wrong-flag brake, post-game Coach recap
// with replay jump, and Training page transfer + state-sample tables.
// Runs only against the permanent test origin in an isolated browser profile.
//
// Usage: node tests/coach-browser-check.js /path/to/playwright-core /path/to/chromium

const assert = require('node:assert/strict');
const { chromium } = require(process.argv[2]);

const { TEST_ORIGIN: ORIGIN, assertServesCheckout, confineToTestOrigin, gotoStored } = require('./test-origin.js');

(async () => {
  await assertServesCheckout();
  const browser = await chromium.launch({
    executablePath: process.argv[3],
    headless: true,
    args: ['--no-sandbox'],
  });
  const refused = [];
  await confineToTestOrigin(browser, refused);
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    // The static test server has no co-op API; its 404 is expected.
    const coopProbe = ORIGIN + 'api/coop/info';
    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      if (message.location().url === coopProbe && message.text().includes('status of 404')) return;
      errors.push(message.text());
    });

    await gotoStored(page, ORIGIN);
    await page.waitForFunction(() => typeof preferenceUIReady !== 'undefined' && preferenceUIReady, null, { timeout: 10000 });

    // 1. Preset Standard hides the coach bar completely.
    assert.equal(await page.locator('#coach-bar').isVisible(), false, 'Standard preset hides coach bar');
    assert.equal(await page.locator('#mode-options').isVisible(), false, 'Standard preset hides mode options');

    // 2. Quick state check-in lives inside edit states and reflects in play-context.
    await page.locator('#states-edit-btn').click();
    await page.locator('#state-sample-focus button', { hasText: '4' }).click();
    await page.locator('#state-sample-pace button', { hasText: 'flowing' }).click();
    const contextText = await page.locator('#play-context').innerText();
    assert.match(contextText, /focus 4\/5 · flowing/, 'sampled state renders as plain tag in play context');
    await page.locator('#state-sample-clear').click();
    assert.equal(await page.locator('#play-context').isVisible(), false, 'clearing sample hides empty play context');
    await page.locator('#state-sample-focus button', { hasText: '5' }).click();
    await page.locator('#state-sample-pace button', { hasText: 'calm' }).click();
    await page.keyboard.press('Escape');

    // 3. Coach: No-waste mode on Beginner size (9x9/10 kept automatically) with flag cap + no-op cue.
    await page.selectOption('#play-mode-select', 'coach-no-waste');
    assert.equal(await page.locator('#coach-bar').isVisible(), true, 'Coach: No-waste shows coach bar');
    assert.equal(await page.locator('#mode-options').isVisible(), false, 'Beginner Coach keeps mode options hidden');
    assert.deepEqual(await page.evaluate(() => config), { width: 9, height: 9, mines: 10 });
    assert.equal(await page.locator('#coach-flag-budget-wrap').isVisible(), true, 'No-waste shows Flag cap');
    assert.equal(await page.locator('#coach-bail-delay-wrap').isVisible(), false, 'No-waste hides Bail cue');
    assert.match(await page.locator('#coach-state-readout').innerText(), /state: focus 5\/5 · calm/);
    assert.equal(await page.locator('#coach-sounds-link').isVisible(), true, 'Coach bar shows read-only sounds link');
    assert.equal(await page.locator('#coach-sounds-link').getAttribute('href'), 'settings.html#coach-sounds');
    assert.equal(await page.locator('#coach-sounds-link').innerText(), 'sounds: off');
    await page.evaluate(() => { updateSettings({ coachSounds: 'corrections' }); renderCoachBar(); });
    assert.equal(await page.locator('#coach-sounds-link').innerText(), 'sounds: corrections');
    await page.evaluate(() => { updateSettings({ coachSounds: 'off' }); renderCoachBar(); });
    assert.equal(await page.locator('#coach-sounds-link').innerText(), 'sounds: off');

    // Set flag cap to 0 (no flags) and confirm right-click is refused without tracing.
    await page.selectOption('#coach-flag-budget-select', '0');
    await page.locator('#board .cell').first().click({ button: 'right' });
    assert.match(await page.locator('#coach-live-cue').innerText(), /flag cap reached \(0\/0\)/);
    assert.equal(await page.evaluate(() => flagsPlaced), 0, 'flag cap 0 refuses new flag');
    assert.equal(await page.evaluate(() => coachCounters.flagBudgetRefusals), 1);

    // Switch cap back to unlimited, open board, trigger a no-op click on an open cell.
    await page.selectOption('#coach-flag-budget-select', 'unlimited');
    await page.locator('#board .cell').nth(40).click();
    const openCell = await page.evaluate(() => cells.findIndex((c) => c.revealed));
    await page.locator('#board .cell').nth(openCell).click();
    assert.match(await page.locator('#coach-live-cue').innerText(), /^no-op:/);
    assert.equal(await page.evaluate(() => coachCounters.noOpCues), 1);
    console.log('Coach: No-waste flag cap and no-op cues verified');

    // 3b. Coach: Strict hybrid blocks move-2 adjacent opening trap and low-value flags, while allowing 2+-cell flags.
    await page.selectOption('#play-mode-select', 'coach-strict-hybrid');
    assert.equal(await page.locator('#coach-flag-budget-wrap').isVisible(), true, 'Strict hybrid shows Flag cap');
    assert.equal(await page.locator('#coach-penalty-wrap').isVisible(), false, 'Strict hybrid hides Shield penalty');
    // Find a numbered start at (0,0) to verify move-2 opening-trap block.
    let numberedStart = false;
    for (let attempt = 0; attempt < 40 && !numberedStart; attempt++) {
      if (attempt > 0) await page.keyboard.press('Space');
      await page.locator('#board .cell').nth(0).click();
      numberedStart = await page.evaluate(() => gameState === 'playing' && cells[0].revealed && cells[0].adjacent > 0);
    }
    assert.equal(numberedStart, true, 'found a numbered start at (0,0)');
    await page.locator('#board .cell').nth(1).click();
    assert.equal(await page.evaluate(() => cells[1].revealed), false, 'Strict hybrid blocked move-2 adjacent click');
    assert.equal(await page.evaluate(() => coachCounters.openingTrapBlocks), 1);
    assert.match(await page.locator('#coach-live-cue').innerText(), /^opening trap blocked:/);
    // Jumping to an untouched corner (index 8) is allowed.
    await page.locator('#board .cell').nth(8).click();
    assert.equal(await page.evaluate(() => cells[8].revealed || gameState === 'lost'), true, 'far corner move-2 click proceeds');

    // Find a board with both a low-value flag candidate (maxChordOpens <= 1) and a useful flag candidate (maxChordOpens >= 2).
    let flagTargets = null;
    for (let attempt = 0; attempt < 40 && flagTargets === null; attempt++) {
      await page.keyboard.press('Space');
      await page.locator('#board .cell').nth(40).click();
      flagTargets = await page.evaluate(() => {
        if (gameState !== 'playing') return null;
        const view = playerView();
        const flagged = cells.map((c) => c.flagged);
        let low = -1;
        let useful = -1;
        for (let i = 0; i < cells.length; i++) {
          if (cells[i].revealed || cells[i].flagged) continue;
          const res = Coach.checkStrictFlagPlacement(view, flagged, i);
          if (res.block && low === -1) low = i;
          if (!res.block && res.maxChordOpens >= 2 && useful === -1) useful = i;
        }
        return low !== -1 && useful !== -1 ? { low, useful } : null;
      });
    }
    assert.notEqual(flagTargets, null, 'found both a low-value and a useful flag target');
    await page.locator('#board .cell').nth(flagTargets.low).click({ button: 'right' });
    assert.equal(await page.evaluate((i) => cells[i].flagged, flagTargets.low), false, 'Strict hybrid blocked low-value flag');
    assert.equal(await page.evaluate(() => coachCounters.blockedLowValueFlags), 1);
    assert.match(await page.locator('#coach-live-cue').innerText(), /flag blocked/);
    // Strict hybrid must execute zero live GuardianAngel.proveFacts calls on accepted flags (Astra #9),
    // and refusing a recovered early right-press flag from an open square must leave zero phantom inputs (Astra #1).
    const beforeStrict = await page.evaluate(() => ({
      inputActionCount,
      rdowns: trace.events.filter((e) => e.kind === 'rdown').length,
      openIdx: cells.findIndex((c) => c.revealed),
    }));
    const openBox = await page.locator('#board .cell').nth(beforeStrict.openIdx).boundingBox();
    const lowBox = await page.locator('#board .cell').nth(flagTargets.low).boundingBox();
    await page.mouse.move(openBox.x + openBox.width / 2, openBox.y + openBox.height / 2);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(lowBox.x + lowBox.width / 2, lowBox.y + lowBox.height / 2);
    await page.mouse.up({ button: 'right' });
    const afterRefusedRecovery = await page.evaluate((lowIdx) => ({
      flagged: cells[lowIdx].flagged,
      inputActionCount,
      actingRdowns: trace.events.filter((e) => e.kind === 'rdown' && e.actsOnRelease !== true && e.flagOnRelease !== true).length,
      refusedRdowns: trace.events.filter((e) => e.kind === 'right-press-refused').length,
      blockedLow: coachCounters.blockedLowValueFlags,
    }), flagTargets.low);
    assert.equal(afterRefusedRecovery.flagged, false, 'recovered low-value flag is refused in Strict hybrid');
    assert.equal(afterRefusedRecovery.inputActionCount, beforeStrict.inputActionCount, 'refused recovered flag leaves zero phantom inputActionCount');
    assert.equal(afterRefusedRecovery.actingRdowns, beforeStrict.rdowns, 'refused recovered flag leaves zero acting rdown events');
    assert.equal(afterRefusedRecovery.refusedRdowns, 1, 'refused recovered flag relabels pending rdown to right-press-refused');
    assert.equal(afterRefusedRecovery.blockedLow, 2);

    const proveCallsOnAcceptedFlag = await page.evaluate((usefulIdx) => {
      const orig = GuardianAngel.proveFacts;
      let calls = 0;
      GuardianAngel.proveFacts = (...args) => { calls++; return orig(...args); };
      try {
        flagCell(usefulIdx);
      } finally {
        GuardianAngel.proveFacts = orig;
      }
      return calls;
    }, flagTargets.useful);
    assert.equal(proveCallsOnAcceptedFlag, 0, 'Strict hybrid accepted flag invokes zero GuardianAngel.proveFacts calls');
    assert.equal(await page.evaluate((i) => cells[i].flagged, flagTargets.useful), true, 'Strict hybrid allowed useful 2+-cell flag');
    console.log('Coach: Strict hybrid opening-trap, recovered-flag refusal, zero live solver, and low-value flag blocking verified');

    // 4. Coach: Scan shield intercepts unproven click / proven mine, warns on wrong flag, and tracks discipline penalty.
    await page.selectOption('#play-mode-select', 'coach-scan-shield');
    assert.equal(await page.locator('#coach-flag-budget-wrap').isVisible(), false);
    assert.equal(await page.locator('#coach-penalty-wrap').isVisible(), true, 'Scan shield shows Shield penalty');
    assert.equal(await page.locator('#coach-penalty-select').inputValue(), '20', 'default shield penalty is +20 s');
    // Find a board position with at least one counting-safe cell and one mine cell.
    let targets = null;
    for (let attempt = 0; attempt < 25 && targets === null; attempt++) {
      if (attempt > 0) await page.keyboard.press('Space');
      await page.locator('#board .cell').nth(0).click();
      targets = await page.evaluate(() => {
        if (gameState !== 'playing') return null;
        const view = playerView();
        const clues = GuardianAngel.rawClues(view);
        const facts = GuardianAngel.proveFacts(view, clues, GuardianAngel.DEDUCTION_LEVELS[0].proof);
        const safe = [];
        const mines = [];
        for (const [cell, fact] of facts) {
          if (view.revealed[cell]) continue;
          if (fact === 2) safe.push(cell);
          else if (fact === 1) mines.push(cell);
        }
        const unproven = cells.findIndex((c, i) => !c.revealed && !facts.has(i));
        if (safe.length === 0 || (mines.length === 0 && unproven === -1)) return null;
        return { safeCell: safe[0], badCell: mines.length > 0 ? mines[0] : unproven };
      });
    }
    assert.notEqual(targets, null, 'found a board with a counting-safe move and an unproven/mined cell');

    // Click the bad cell -> Scan shield must intercept it and keep the game playing!
    await page.locator('#board .cell').nth(targets.badCell).click();
    assert.equal(await page.evaluate(() => gameState), 'playing', 'Scan shield kept the practice game alive');
    assert.match(await page.locator('#coach-live-cue').innerText(), /^shield saved:/);
    assert.equal(await page.evaluate(() => coachCounters.shieldSaves), 1);
    // Its release is traced as refused (capture version 8): the press ends
    // there, and nothing reads it as a reveal.
    const shieldButtons = await page.evaluate(() => trace.events
      .filter((e) => ['ldown', 'lup', 'left-release-refused'].includes(e.kind)).slice(-2).map((e) => [e.kind, e.index]));
    assert.deepEqual(shieldButtons, [['ldown', targets.badCell], ['left-release-refused', targets.badCell]]);

    // Place a wrong flag on the counting-safe cell -> wrong-flag brake warns immediately!
    await page.locator('#board .cell').nth(targets.safeCell).click({ button: 'right' });
    assert.match(await page.locator('#coach-live-cue').innerText(), /^wrong flag/);
    assert.equal(await page.evaluate(() => coachCounters.wrongFlagWarnings), 1);
    assert.match(await page.locator('#coach-penalty-status').innerText(), /penalty \+40 s/);

    // Unflag it, simulate that a Coach audio cue played during this game while
    // PipeWire observed sound, then win the board without another shield save:
    // each click is a safe square the shield lets through (proven safe, or a
    // forced guess when nothing is proven), so the counts above stay at one.
    // Because a Coach sound played and the sample was positive, musicPlaying
    // must be omitted rather than recorded as a false positive.
    await page.evaluate(() => {
      musicObservations = [true];
      coachSoundPlayedInGame = true;
    });
    await page.locator('#board .cell').nth(targets.safeCell).click({ button: 'right' });
    for (;;) {
      const next = await page.evaluate(() => {
        if (gameState !== 'playing') return null;
        const view = playerView();
        return cells.findIndex((c, i) => !c.revealed && !c.mine && !Coach.checkScanShield(view, i).block);
      });
      if (next === null) break;
      assert.notEqual(next, -1, 'some safe square is one the shield lets through');
      await page.locator('#board .cell').nth(next).click();
      // Each pass opens a new square, so the loop ends within the board.
      assert.equal(await page.evaluate((i) => cells[i].revealed, next), true, 'the click opens square ' + next);
    }
    await page.waitForFunction(() => gameState === 'won' && document.querySelector('.coach-recap') !== null,
      null, { timeout: 10000 });
    const recapText = await page.locator('.coach-recap').innerText();
    assert.match(recapText, /Coach: Scan shield recap/);
    assert.match(recapText, /Shield saves\s+1/);
    assert.match(recapText, /Wrong-flag warnings\s+1/);
    assert.match(recapText, /Discipline penalty\s+\+\d+ s \(effective /);

    // Click the first replay jump chip and verify replay enters frame mode and marks target cells (Astra #8).
    const momentCount = await page.locator('.coach-moment-btn').count();
    assert.ok(momentCount >= 2, 'recap lists clickable shield-save and wrong-flag moments');
    await page.locator('.coach-moment-btn').first().click();
    assert.equal(await page.evaluate(() => replayEnabled), true, 'moment button jumped into replay frame');
    assert.ok(await page.evaluate(() => coachBoardMarks.length > 0), 'moment jump highlights saved target cells on replay board');

    // Confirm record saved under coach key (not standard) with coach + stateSample!
    const saved = await page.evaluate(() => ({
      standardCount: (history['9x9/10@standard'] || []).length,
      coachRecords: history['9x9/10@coach-scan-shield'] || [],
    }));
    assert.equal(saved.standardCount, 0, 'Coach games never contaminate Standard history');
    assert.equal(saved.coachRecords.length, 1);
    assert.equal(saved.coachRecords[0].coach.shieldSaves, 1);
    assert.equal(saved.coachRecords[0].coach.wrongFlagWarnings, 1);
    assert.equal('musicPlaying' in saved.coachRecords[0], false,
      'musicPlaying is omitted when a Coach audio cue played and music sample was positive');
    assert.equal(saved.coachRecords[0].stateSample.focus, 5);
    assert.equal(saved.coachRecords[0].stateSample.pace, 'calm');
    console.log('Coach: Scan shield, wrong-flag brake, recap, replay jump, and separate storage verified');

    // 5. Verify Training page renders Coach drills, Transfer, and Sampled state tables!
    const now = Date.now();
    await page.evaluate(async (baseNow) => {
      const day = 86400000;
      const stdRec = (endedAt, timeMs, noOpClicks, focus, pace) => ({
        endedAt,
        outcome: 'win',
        timeMs,
        bv3: 160,
        boardChangingClicks: 200,
        noOpClicks,
        flagsPlaced: 80,
        flagChordGapMs: 240,
        moveGapMedianMs: 850,
        movesLeftHardWork: 2,
        actionEvaluations: [],
        stateSample: { sampledAt: endedAt - 60000, focus, pace },
      });
      await new Promise((resolve, reject) => {
        const tx = db.transaction([RECORD_STORE], 'readwrite');
        const store = tx.objectStore(RECORD_STORE);
        // 5 pre-coach Expert wins (2 days ago) + 10 post-coach Expert wins (after our coach game)
        for (let i = 0; i < 5; i++) {
          store.put(stdRec(baseNow - 2 * day + i * 60000, 96000, 32, 3, 'calm'),
            ['30x16/99@standard', baseNow - 2 * day + i * 60000]);
        }
        for (let i = 0; i < 10; i++) {
          store.put(stdRec(baseNow + 60000 + i * 60000, 82000, 10, 5, 'flowing'),
            ['30x16/99@standard', baseNow + 60000 + i * 60000]);
        }
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    }, now);

    await gotoStored(page, ORIGIN + 'training.html');
    await page.waitForFunction(() => /Computed from/.test(document.getElementById('training-status').textContent),
      null, { timeout: 10000 });
    assert.equal(await page.locator('#training-coach').isVisible(), true);
    const coachSectionText = await page.locator('#training-coach').innerText();
    assert.match(coachSectionText, /Recommended next drill:/);
    assert.match(coachSectionText, /Practice drills played \([12] games/);
    assert.match(coachSectionText, /Coach: Scan shield/);
    const expectedPenaltyS = Math.round(saved.coachRecords[0].coach.disciplinePenaltyMs / 1000);
    assert.ok(expectedPenaltyS >= 40, 'Scan shield recorded at least +40 s for shield save + wrong flag');
    assert.match(coachSectionText, new RegExp('penalty/game: \\+' + expectedPenaltyS + ' s'));
    assert.match(coachSectionText, /Transfer to Standard Expert/);
    assert.match(coachSectionText, /Comparing 5 pre-coach Standard Expert wins against 10 post-coach wins/);
    assert.match(coachSectionText, /Sampled state vs Standard Expert \(15 sampled games\)/);
    assert.match(coachSectionText, /focus 5\/5/);
    assert.match(coachSectionText, /flowing/);
    assert.deepEqual(refused, [], 'no request left the test origin');
    console.log('Training page coaching drills, transfer comparison, and state samples verified');

    // 6. Contrasting musicPlaying case: if every sample heard silence while a
    // Coach audio cue played, musicPlaying === false is still preserved.
    await gotoStored(page, ORIGIN);
    await page.waitForFunction(() => typeof preferenceUIReady !== 'undefined' && preferenceUIReady, null, { timeout: 10000 });
    await page.selectOption('#play-mode-select', 'coach-no-waste');
    await page.locator('#board .cell').nth(0).click();
    const mineIdx = await page.evaluate(() => {
      musicObservations = [false, false];
      coachSoundPlayedInGame = true;
      return cells.findIndex((c) => c.mine);
    });
    await page.locator('#board .cell').nth(mineIdx).click();
    await page.waitForFunction(() => gameState === 'lost' && (history['9x9/10@coach-no-waste'] || []).length > 0,
      null, { timeout: 10000 });
    const silentRec = await page.evaluate(() => (history['9x9/10@coach-no-waste'] || []).at(-1));
    assert.equal(silentRec.musicPlaying, false,
      'all-silence music samples still record musicPlaying: false even when a Coach sound played');
    console.log('Coach: musicPlaying silence preservation verified');

    assert.deepEqual(errors, [], 'no page or console errors');
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
