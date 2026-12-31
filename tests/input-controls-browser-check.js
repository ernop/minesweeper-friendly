'use strict';

// Browser verification for the personal input settings (`leftClickFlags`,
// `actOnPress`, `ctrlChord`, `recoverEarlyMineMarkings`, `recoverEarlyChords`,
// `hoverStyle`) on the permanent test origin:
// - settings.html renders one dedicated `input` group with all three toggles,
//   persists changes to IndexedDB, and index.html applies them on load;
// - leftClickFlags: right-click opens on release when actOnPress is off (with
//   drag-off cancel), left press flags/unflags covered squares immediately,
//   left click on revealed number chords (and never reveals if dragged onto a
//   covered square), right click on a flag/open cell is a safe no-op, unseen
//   right release clears;
// - actOnPress: both opens and chords fire immediately on mousedown before
//   mouseup in both standard and swapped schemes (plus 1.5-click), and moving
//   before mouseup never redirects the action to a second square;
// - ctrlChord: pressing Ctrl chords the hovered revealed number immediately,
//   ignores key repeat, never reveals covered squares, ignores ready boards and
//   focused text inputs;
// - finishing a game with the new controls completes analysis-worker cleanly
//   with captureVersion 9 and inputControls recorded, and zero page errors.
//
// Usage: node tests/input-controls-browser-check.js /path/to/playwright-core /path/to/chromium
const assert = require('node:assert/strict');
const { chromium } = require(process.argv[2]);

const { TEST_ORIGIN: ORIGIN, assertServesCheckout, confineToTestOrigin, gotoStored } = require('./test-origin.js');

(async () => {
  await assertServesCheckout();
  const browser = await chromium.launch({ executablePath: process.argv[3], headless: true, args: ['--no-sandbox'] });
  const refused = [];
  await confineToTestOrigin(browser, refused);
  try {
    const context = await browser.newContext({ viewport: { width: 1400, height: 950 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));

    // 1. Settings page: dedicated `input` group with 3 toggles + hoverStyle choice, no duplicates, persists across reload
    await gotoStored(page, ORIGIN + '/settings.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-schema-group="input"] [data-setting="hoverStyle"] .setting-choice-preview');
    const settingsLayout = await page.evaluate(() => {
      const groups = [...document.querySelectorAll('[data-schema-group]')].map((el) => el.dataset.schemaGroup);
      const inputRows = [...document.querySelectorAll('[data-schema-group="input"] [data-setting]')]
        .map((el) => el.dataset.setting);
      const hoverValues = [...document.querySelectorAll('.setting-choice-preview[data-field="hoverStyle"]')]
        .map((el) => el.dataset.value);
      const allRows = [...document.querySelectorAll('[data-setting]')].map((el) => el.dataset.setting);
      return { groups, inputRows, hoverValues, uniqueCount: new Set(allRows).size, totalCount: allRows.length };
    });
    assert.equal(settingsLayout.groups[0], 'input', 'input section is rendered first');
    assert.deepEqual(settingsLayout.inputRows, [
      'leftClickFlags', 'actOnPress', 'ctrlChord',
      'recoverEarlyMineMarkings', 'recoverEarlyChords', 'hoverStyle',
    ]);
    assert.equal(await page.locator('[data-setting="recoverEarlyMineMarkings"] input').isChecked(), true,
      'recover early mine markings defaults to checked');
    assert.equal(await page.locator('[data-setting="recoverEarlyChords"] input').isChecked(), true,
      'recover early chords defaults to checked');
    assert.equal(settingsLayout.hoverValues[0], 'off', 'off is the first mouseover option');
    assert.ok(settingsLayout.hoverValues.length >= 8, 'variety of mouseover options rendered with previews');
    assert.equal(settingsLayout.uniqueCount, settingsLayout.totalCount, 'no setting is duplicated on settings.html');

    // Interactive mini-board hover preview on settings.html responds live and restores default demo square on leave
    const bracketPreview = page.locator('.setting-choice-preview[data-field="hoverStyle"][data-value="corner-brackets"]');
    await bracketPreview.locator('.cell[data-index="7"]').hover();
    assert.equal(await bracketPreview.locator('.cell[data-index="7"]').evaluate((el) => el.classList.contains('hover-corner-brackets')), true,
      'hovering a revealed number inside the corner-brackets preview highlights it live');
    await page.mouse.move(5, 5);
    assert.equal(await bracketPreview.locator('.cell[data-index="8"]').evaluate((el) => el.classList.contains('hover-corner-brackets')), true,
      'leaving the preview restores its default demo hover square');

    // Toggle all five checkboxes from their defaults and pick a non-default hoverStyle via the real Settings UI
    for (const field of ['leftClickFlags', 'actOnPress', 'ctrlChord', 'recoverEarlyMineMarkings', 'recoverEarlyChords']) {
      await page.click(`[data-setting="${field}"] input`);
    }
    await page.locator('.setting-choice:has(.setting-choice-preview[data-field="hoverStyle"][data-value="corner-brackets"]) input[type="radio"]').check();
    await page.waitForTimeout(150);
    await gotoStored(page, ORIGIN);
    await page.waitForFunction(() => !document.documentElement.classList.contains('game-booting'));
    const loadedPrefs = await page.evaluate(() => ({
      leftClickFlags: settings.leftClickFlags,
      actOnPress: settings.actOnPress,
      ctrlChord: settings.ctrlChord,
      recoverEarlyMineMarkings: settings.recoverEarlyMineMarkings,
      recoverEarlyChords: settings.recoverEarlyChords,
      hoverStyle: settings.hoverStyle,
    }));
    assert.deepEqual(loadedPrefs, {
      leftClickFlags: true,
      actOnPress: true,
      ctrlChord: true,
      recoverEarlyMineMarkings: false,
      recoverEarlyChords: false,
      hoverStyle: 'corner-brackets',
    });

    const center = async (index) => page.evaluate((i) => {
      const r = document.querySelectorAll('#board .cell')[i].getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, index);
    const moveTo = async (index) => { const p = await center(index); await page.mouse.move(p.x, p.y); };
    const lastReason = () => page.evaluate(() =>
      trace.events.findLast((event) => event.kind === 'decision')?.evaluation?.evidence?.reason ?? null);

    // Helper: deal a board with a 1 touching 1 mine and >=1 covered safe cell
    const findPlan = () => page.evaluate(() => {
      for (let n = 0; n < cells.length; n++) {
        if (!cells[n].revealed || cells[n].adjacent !== 1) continue;
        const cov = neighbors(n).filter((m) => !cells[m].revealed && !cells[m].flagged);
        const mines = cov.filter((m) => cells[m].mine);
        const safe = cov.filter((m) => !cells[m].mine);
        if (mines.length === 1 && safe.length >= 1) return { number: n, mine: mines[0], safe };
      }
      return null;
    });
    const findTwoSafeCovered = (exclude = []) => page.evaluate((skip) => {
      const skipSet = new Set(skip);
      const out = [];
      for (let i = 0; i < cells.length && out.length < 2; i++) {
        if (!skipSet.has(i) && !cells[i].revealed && !cells[i].flagged && !cells[i].mine && cells[i].adjacent > 0) {
          out.push(i);
        }
      }
      return out;
    }, exclude);
    const openFirstWithRight = async () => {
      for (let deal = 0; deal < 40; deal++) {
        const p = await findPlan();
        if (await page.evaluate(() => gameState === 'playing') && p !== null) return p;
        await page.keyboard.press('Space');
        await moveTo(0);
        await page.mouse.down({ button: 'right' });
        await page.mouse.up({ button: 'right' });
      }
      throw new Error('no board with a single-mine number to chord in 40 deals');
    };
    const openFirstClassic = async () => {
      for (let deal = 0; deal < 40; deal++) {
        const p = await findPlan();
        if (await page.evaluate(() => gameState === 'playing') && p !== null) return p;
        await page.keyboard.press('Space');
        await moveTo(0);
        await page.mouse.down({ button: 'left' });
        await page.mouse.up({ button: 'left' });
      }
      throw new Error('no classic board with a chordable number');
    };

    // 2. Test swapped mode with actOnPress = false (down+up open and chord) + ctrlChord = true + hoverStyle = 'off'
    await page.evaluate(() => { settings.leftClickFlags = true; settings.actOnPress = false; settings.ctrlChord = true; settings.hoverStyle = 'off'; });
    await page.keyboard.press('Space');

    // When hoverStyle = 'off', hovering a covered cell applies zero hover or pressed classes
    await moveTo(0);
    assert.equal(await page.evaluate(() => pressedIndices.length === 0 && hoverPreviewState === null), true, 'hovering with hoverStyle=off marks nothing');
    await page.keyboard.down('Control');
    await page.keyboard.up('Control');
    assert.equal(await page.evaluate(() => noOpClicks), 0, 'Ctrl on ready board covered square logs no no-op');

    // Independent hoverStyle works even when actOnPress = false, and clears when a button is held
    await page.evaluate(() => { settings.hoverStyle = 'crosshair'; });
    await moveTo(1);
    assert.equal(await page.evaluate(() => boardElement.classList.contains('hover-crosshair-active') && cellElements[1].classList.contains('hover-crosshair')), true,
      'crosshair hover works independently when actOnPress is off');
    await page.mouse.move(5, 5);
    assert.equal(await page.evaluate(() => boardElement.classList.contains('hover-crosshair-active') === false && hoverPreviewState === null), true,
      'leaving board clears crosshair hover');
    await page.evaluate(() => { settings.hoverStyle = 'off'; });

    // Swapped mode: left press on covered cell flags immediately without opening
    await moveTo(1);
    await page.mouse.down({ button: 'left' });
    assert.equal(await page.evaluate(() => cells[1].flagged && !cells[1].revealed), true, 'left press flags covered cell');
    await page.mouse.up({ button: 'left' });
    assert.equal(await page.evaluate(() => cells[1].flagged), true, 'left release does not toggle flag twice');
    // Unflag with left press
    await page.mouse.down({ button: 'left' });
    await page.mouse.up({ button: 'left' });
    assert.equal(await page.evaluate(() => cells[1].flagged), false, 'second left click unflags');

    // Swapped mode (actOnPress = false): right press previews WITHOUT opening until release; dragging off cancels
    await moveTo(0);
    await page.mouse.down({ button: 'right' });
    assert.equal(await page.evaluate(() => !cells[0].revealed && pressedIndices.includes(0)), true, 'right press previews covered cell');
    await page.mouse.move(5, 5);
    await page.mouse.up({ button: 'right' });
    assert.equal(await page.evaluate(() => !cells[0].revealed && pressedIndices.length === 0), true, 'dragging right off board cancels reveal');

    // Now open and find a chordable number
    const p1 = await openFirstWithRight();
    // Right-clicking a revealed cell is a safe no-op (`right-clicked-revealed`)
    await moveTo(p1.number);
    await page.mouse.down({ button: 'right' });
    await page.mouse.up({ button: 'right' });
    assert.equal(await lastReason(), 'right-clicked-revealed');

    // Flag the mine with left press, then right-click that flag -> `right-clicked-flag` (never explodes)
    await moveTo(p1.mine);
    await page.mouse.down({ button: 'left' });
    await page.mouse.up({ button: 'left' });
    await page.mouse.down({ button: 'right' });
    await page.mouse.up({ button: 'right' });
    assert.equal(await page.evaluate(() => gameState), 'playing');
    assert.equal(await lastReason(), 'right-clicked-flag');

    // Left press on satisfied number (actOnPress = false): previews on down, does NOT open until up
    await moveTo(p1.number);
    await page.mouse.down({ button: 'left' });
    assert.equal(await page.evaluate((s) => s.every((i) => !cells[i].revealed), p1.safe), true, 'down+up chord waits for release');
    assert.equal(await page.evaluate((s) => s.every((i) => pressedIndices.includes(i)), p1.safe), true, 'chord neighbors show pressed preview');
    // Drag off onto covered safe cell and release -> NEVER reveals, records chord-over-covered
    await moveTo(p1.safe[0]);
    await page.mouse.up({ button: 'left' });
    assert.equal(await page.evaluate((i) => cells[i].revealed, p1.safe[0]), false, 'swapped left chord dragged to covered square never reveals');
    assert.equal(await lastReason(), 'chord-over-covered');

    // Now left click & release on the satisfied number -> chords!
    await moveTo(p1.number);
    await page.mouse.down({ button: 'left' });
    await page.mouse.up({ button: 'left' });
    assert.equal(await page.evaluate((s) => s.every((i) => cells[i].revealed), p1.safe), true, 'swapped left click on open number chords');

    // Unseen right release via CDP clears rightDown cleanly
    const cdp = await context.newCDPSession(page);
    const covIdx = await page.evaluate(() => cells.findIndex((c) => !c.revealed && !c.flagged && !c.mine));
    const covPt = await center(covIdx);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: covPt.x, y: covPt.y, button: 'right', buttons: 2, clickCount: 1 });
    assert.equal(await page.evaluate(() => rightDown), true);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: covPt.x + 2, y: covPt.y, button: 'none', buttons: 0, clickCount: 0 });
    assert.equal(await page.evaluate(() => rightDown === false && pressedIndices.length === 0), true, 'unseen right release clears rightDown');
    await cdp.detach();

    // 3. Test actOnPress = true in swapped mode: hoverStyle = 'off' disables mouseover even with actOnPress = true,
    // and explicit hoverStyle = 'depress' / 'chord-neighbors' highlights cleanly
    await page.evaluate(() => { settings.leftClickFlags = true; settings.actOnPress = true; settings.ctrlChord = false; settings.hoverStyle = 'off'; });
    const p2 = await openFirstWithRight();
    const swappedPair = await findTwoSafeCovered([p2.number, p2.mine, ...p2.safe]);
    assert.equal(swappedPair.length, 2, 'found two safe covered number squares for swapped instant open test');
    await moveTo(swappedPair[0]);
    assert.equal(await page.evaluate(() => hoverPreviewState === null && pressedIndices.length === 0), true,
      'hoverStyle=off disables mouseover even when actOnPress is enabled');

    await page.evaluate(() => { settings.hoverStyle = 'depress'; });
    await page.mouse.move(5, 5);
    await moveTo(swappedPair[0]);
    assert.equal(await page.evaluate((i) => cellElements[i].classList.contains('hover-depress') && pressedIndices.length === 0, swappedPair[0]), true,
      'hoverStyle=depress marks covered square with hover-depress (without conflating held pressedIndices)');
    await page.mouse.move(5, 5);
    assert.equal(await page.evaluate(() => hoverPreviewState === null), true,
      'leaving board clears hover effect');
    // Hovering a revealed number under depress marks nothing; under chord-neighbors frames the number + covered neighbors
    await moveTo(p2.number);
    assert.equal(await page.evaluate(() => hoverPreviewState === null), true,
      'depress mouseover on revealed number marks nothing');
    await page.evaluate(() => { settings.hoverStyle = 'chord-neighbors'; });
    await page.mouse.move(5, 5);
    await moveTo(p2.number);
    assert.equal(await page.evaluate(([num, cov]) => cellElements[num].classList.contains('hover-chord-neighbors')
      && cov.every((c) => cellElements[c].classList.contains('hover-chord-neighbor')), [p2.number, [p2.mine, ...p2.safe]]), true,
      'chord-neighbors frames active revealed number and places calm dots on covered neighbors');
    await page.evaluate(() => { settings.hoverStyle = 'soft-shade'; });
    await moveTo(swappedPair[0]);
    await page.mouse.down({ button: 'right' });
    assert.equal(await page.evaluate((i) => cells[i].revealed, swappedPair[0]), true,
      'actOnPress opens covered square immediately on right mousedown before mouseup (swapped)');
    assert.equal(await page.evaluate(() => rightDown), false, 'actOnPress right open never enters held rightDown state');
    assert.equal(await page.evaluate(() => hoverPreviewState === null), true,
      'opening a hovered square clears its covered hover cue immediately');
    // Moving mouse to a second covered square before mouseup does NOT open the second square (only hovers it)
    await moveTo(swappedPair[1]);
    await page.mouse.up({ button: 'right' });
    assert.equal(await page.evaluate((i) => cells[i].revealed, swappedPair[1]), false,
      'moving mouse before mouseup after actOnPress right-open does not open second square');
    assert.equal(await page.evaluate((i) => cellElements[i].classList.contains('hover-soft-shade'), swappedPair[1]), true,
      'mouseup after actOnPress click keeps soft-shade hover on the covered square under pointer');

    // Left-flag mine: clears covered-only hover on that flagged cell; left-mousedown chords immediately
    await moveTo(p2.mine);
    await page.mouse.down({ button: 'left' });
    assert.equal(await page.evaluate(() => hoverPreviewState === null), true, 'flagging hovered cell clears covered-only hover cue');
    await page.mouse.up({ button: 'left' });
    await moveTo(p2.number);
    assert.equal(await page.evaluate(() => hoverPreviewState === null), true,
      'soft-shade hover on satisfied number leaves nothing marked');
    await page.mouse.down({ button: 'left' });
    assert.equal(await page.evaluate((s) => s.every((i) => cells[i].revealed), p2.safe), true,
      'actOnPress opens chord immediately on left mousedown before mouseup (swapped)');
    assert.equal(await page.evaluate(() => hoverPreviewState === null), true,
      'chording leaves no hover cue on open square');
    const chordsAfterDown = await page.evaluate(() => chordClicks);
    await page.mouse.up({ button: 'left' });
    assert.equal(await page.evaluate(() => chordClicks), chordsAfterDown, 'mouseup after down-chord does not double-chord');

    // 4. Test actOnPress = true in classic mode: warm-tint hover + direct left-open, left-chord, AND 1.5-click all fire on mousedown
    await page.evaluate(() => { settings.leftClickFlags = false; settings.actOnPress = true; settings.ctrlChord = true; settings.hoverStyle = 'warm-tint'; });
    const p3 = await openFirstClassic();
    const classicPair = await findTwoSafeCovered([p3.number, p3.mine, ...p3.safe]);
    assert.equal(classicPair.length, 2, 'found two safe covered number squares for classic instant open test');
    await moveTo(classicPair[0]);
    assert.equal(await page.evaluate((i) => cellElements[i].classList.contains('hover-warm-tint'), classicPair[0]), true,
      'warm-tint mouseover marks covered square (classic)');
    await page.mouse.down({ button: 'left' });
    assert.equal(await page.evaluate((i) => cells[i].revealed, classicPair[0]), true,
      'actOnPress opens covered square immediately on left mousedown before mouseup (classic)');
    assert.equal(await page.evaluate(() => leftDown), false, 'actOnPress left open never enters held leftDown state');
    await moveTo(classicPair[1]);
    await page.mouse.up({ button: 'left' });
    assert.equal(await page.evaluate((i) => cells[i].revealed, classicPair[1]), false,
      'moving mouse before mouseup after actOnPress left-open does not open second square');
    assert.equal(await page.evaluate((i) => cellElements[i].classList.contains('hover-warm-tint'), classicPair[1]), true,
      'mouseup after classic actOnPress click keeps warm-tint hover on current square');

    // 1.5-click with actOnPress = true: right-down flags, keep right held, left-down chords IMMEDIATELY!
    await moveTo(p3.mine);
    await page.mouse.down({ button: 'right' });
    await moveTo(p3.number);
    await page.mouse.down({ button: 'left' });
    assert.equal(await page.evaluate((s) => s.every((i) => cells[i].revealed), p3.safe), true,
      '1.5-click with actOnPress opens immediately on left mousedown');
    await page.mouse.up({ button: 'left' });
    await page.mouse.up({ button: 'right' });

    // 4b. Classic right-click flag-on-down-or-up rules (on & off) & sub-pixel seam hit testing
    {
      await page.evaluate(() => {
        settings.leftClickFlags = false;
        settings.actOnPress = true;
        settings.ctrlChord = false;
        settings.recoverEarlyMineMarkings = true;
        settings.hoverStyle = 'off';
      });
      const pf = await openFirstClassic();
      const extraCov = await findTwoSafeCovered([pf.number, pf.mine, ...pf.safe]);
      assert.equal(extraCov.length, 2, 'found two extra covered squares for flag-on-down-or-up test');

      // Case A: right-down on revealed number -> drag onto unmarked covered square -> right-up flags it (no revealed-cell no-op!)
      const noOpsBeforeA = await page.evaluate(() => noOpClicks);
      await moveTo(pf.number);
      await page.mouse.down({ button: 'right' });
      assert.equal(await page.evaluate((i) => cells[i].flagged, pf.mine), false, 'right-down on revealed square does not flag yet');
      await moveTo(pf.mine);
      await page.mouse.up({ button: 'right' });
      assert.equal(await page.evaluate((i) => cells[i].flagged, pf.mine), true, 'right-up on unmarked covered square after revealed-cell right-down flags it');
      assert.equal(await page.evaluate(() => noOpClicks), noOpsBeforeA, 'successful release-flag cancels flagged-revealed-cell no-op');

      // Case B: right-down on revealed number -> drag onto ALREADY-FLAGGED square -> right-up does NOT unflag it!
      await moveTo(pf.number);
      await page.mouse.down({ button: 'right' });
      await moveTo(pf.mine);
      await page.mouse.up({ button: 'right' });
      assert.equal(await page.evaluate((i) => cells[i].flagged, pf.mine), true, 'right-up on already-flagged square after revealed-cell right-down never unflags it');
      assert.equal(await lastReason(), 'flagged-revealed-cell');

      // Case C: right-down on UNMARKED covered square -> flags IMMEDIATELY on down; dragging to another unmarked square and releasing has NO effect!
      await moveTo(extraCov[0]);
      await page.mouse.down({ button: 'right' });
      assert.equal(await page.evaluate((i) => cells[i].flagged, extraCov[0]), true, 'right-down on unmarked square flags immediately on down');
      await moveTo(extraCov[1]);
      await page.mouse.up({ button: 'right' });
      assert.equal(await page.evaluate((i) => cells[i].flagged, extraCov[1]), false, 'right-up after covered-square down-flag never flags a second square');

      // Case D: right-down on FLAGGED square -> unflags IMMEDIATELY on down; releasing on the same now-unmarked square has NO effect (never re-flags!)
      await moveTo(extraCov[0]);
      await page.mouse.down({ button: 'right' });
      assert.equal(await page.evaluate((i) => cells[i].flagged, extraCov[0]), false, 'right-down on flagged square unflags immediately on down');
      await page.mouse.up({ button: 'right' });
      assert.equal(await page.evaluate((i) => cells[i].flagged, extraCov[0]), false, 'right-up after down-unflag never re-flags the square');

      // Case E: right-down on revealed number + left-down joins (1.5-click) -> releasing right on unmarked square never drops a stray flag
      await moveTo(pf.number);
      await page.mouse.down({ button: 'right' });
      await page.mouse.down({ button: 'left' });
      await page.mouse.up({ button: 'left' });
      await moveTo(extraCov[1]);
      await page.mouse.up({ button: 'right' });
      assert.equal(await page.evaluate((i) => cells[i].flagged, extraCov[1]), false, '1.5-click cancels pending release-flag');

      // Case F: sub-pixel seam hit targeting #board itself still resolves the cell inside the inner grid
      const seamResolved = await page.evaluate((idx) => {
        const r = cellElements[idx].getBoundingClientRect();
        return cellIndexFromEvent({ target: boardElement, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 });
      }, extraCov[1]);
      assert.equal(seamResolved, extraCov[1], 'sub-pixel seam targeting #board resolves exact cell index inside inner grid');

      // Case G: recoverEarlyMineMarkings = false disables release-flagging while preserving immediate covered-square down-flagging
      await page.evaluate(() => { settings.recoverEarlyMineMarkings = false; });
      const noOpsBeforeG = await page.evaluate(() => noOpClicks);
      await moveTo(pf.number);
      await page.mouse.down({ button: 'right' });
      await moveTo(extraCov[1]);
      await page.mouse.up({ button: 'right' });
      assert.equal(await page.evaluate((i) => cells[i].flagged, extraCov[1]), false, 'recoverEarlyMineMarkings=false does not flag on release after revealed-cell right-down');
      assert.equal(await page.evaluate(() => noOpClicks), noOpsBeforeG + 1, 'recoverEarlyMineMarkings=false records flagged-revealed-cell no-op');
      assert.equal(await lastReason(), 'flagged-revealed-cell');
      await moveTo(extraCov[1]);
      await page.mouse.down({ button: 'right' });
      assert.equal(await page.evaluate((i) => cells[i].flagged, extraCov[1]), true, 'recoverEarlyMineMarkings=false still flags immediately on covered-square right-down');
      await page.mouse.up({ button: 'right' });
      await page.evaluate(() => { settings.recoverEarlyMineMarkings = true; });
    }

    // 4c. Early left-press chord recovery (`recoverEarlyChords`, default true, plus off & swapped mode)
    {
      const boardBorderPt = () => page.evaluate(() => {
        const r = boardElement.getBoundingClientRect();
        return { x: r.left + 1, y: r.top + 1 };
      });
      const findNonChordingRevealed = (exclude) => page.evaluate((skip) => {
        const skipSet = new Set(skip);
        for (let i = 0; i < cells.length; i++) {
          if (!skipSet.has(i) && cells[i].revealed && chordTargets(i) === null) return i;
        }
        return null;
      }, exclude);
      const dealFreshClassic = async () => {
        await page.keyboard.press('Space');
        return openFirstClassic();
      };
      const dealFreshSwapped = async () => {
        await page.keyboard.press('Space');
        return openFirstWithRight();
      };

      // Case H1: actOnPress + recoverEarlyChords = true (classic): early left-down on a flagged cell,
      // release on a satisfied revealed number -> chords cleanly with zero no-op!
      await page.evaluate(() => {
        settings.leftClickFlags = false;
        settings.actOnPress = true;
        settings.ctrlChord = false;
        settings.recoverEarlyMineMarkings = true;
        settings.recoverEarlyChords = true;
        settings.hoverStyle = 'off';
      });
      const h1 = await dealFreshClassic();
      await moveTo(h1.mine);
      await page.mouse.down({ button: 'right' });
      await page.mouse.up({ button: 'right' });
      const noOpsBeforeH1 = await page.evaluate(() => noOpClicks);
      await moveTo(h1.mine);
      await page.mouse.down({ button: 'left' });
      assert.equal(await page.evaluate((s) => s.every((i) => !cells[i].revealed), h1.safe), true,
        'H1: early left-down on flag does not open safe neighbors before release');
      await moveTo(h1.number);
      await page.mouse.up({ button: 'left' });
      assert.equal(await page.evaluate((s) => s.every((i) => cells[i].revealed), h1.safe), true,
        'H1: releasing over ready number after early left-down on flag recovers chord');
      assert.equal(await page.evaluate(() => noOpClicks), noOpsBeforeH1,
        'H1: recovered early chord cancels left-clicked-flag no-op');
      const h1Trace = await page.evaluate(() => {
        const ldown = trace.events.findLast((e) => e.kind === 'ldown');
        const lup = trace.events.findLast((e) => e.kind === 'lup');
        return {
          downChordOnRelease: Boolean(ldown && ldown.chordOnRelease),
          downActed: Boolean(ldown && ldown.actedOnDown),
          upChordGesture: Boolean(lup && lup.chordGesture),
          upChordOnRelease: Boolean(lup && lup.chordOnRelease),
        };
      });
      assert.deepEqual(h1Trace, {
        downChordOnRelease: true, downActed: false, upChordGesture: true, upChordOnRelease: true,
      }, 'H1: trace pairs non-acting ldown(chordOnRelease) with lup(chordGesture, chordOnRelease)');

      // Case H2: actOnPress + recoverEarlyChords = true (classic): early left-down on a non-chording revealed cell,
      // release on a satisfied revealed number -> chords cleanly with zero no-op!
      let h2 = null;
      let h2NonChord = null;
      for (let tries = 0; tries < 20; tries++) {
        h2 = await dealFreshClassic();
        await moveTo(h2.mine);
        await page.mouse.down({ button: 'right' });
        await page.mouse.up({ button: 'right' });
        h2NonChord = await findNonChordingRevealed([h2.number]);
        if (h2NonChord !== null) break;
      }
      assert.notEqual(h2NonChord, null, 'H2: found non-chording revealed square');
      const noOpsBeforeH2 = await page.evaluate(() => noOpClicks);
      await moveTo(h2NonChord);
      await page.mouse.down({ button: 'left' });
      await moveTo(h2.number);
      await page.mouse.up({ button: 'left' });
      assert.equal(await page.evaluate((s) => s.every((i) => cells[i].revealed), h2.safe), true,
        'H2: releasing over ready number after early left-down on non-chording revealed cell recovers chord');
      assert.equal(await page.evaluate(() => noOpClicks), noOpsBeforeH2,
        'H2: recovered early chord records zero no-op');

      // Case H3: safety invariant — early left-down on a flagged cell, release on a covered safe square ->
      // NEVER opens the covered square, settles left-clicked-flag no-op with actedOnDown=true!
      const h3 = await dealFreshClassic();
      await moveTo(h3.mine);
      await page.mouse.down({ button: 'right' });
      await page.mouse.up({ button: 'right' });
      const noOpsBeforeH3 = await page.evaluate(() => noOpClicks);
      await moveTo(h3.mine);
      await page.mouse.down({ button: 'left' });
      await moveTo(h3.safe[0]);
      await page.mouse.up({ button: 'left' });
      assert.equal(await page.evaluate((i) => cells[i].revealed, h3.safe[0]), false,
        'H3: releasing early left-press on covered safe square never opens it');
      assert.equal(await page.evaluate(() => noOpClicks), noOpsBeforeH3 + 1,
        'H3: unrecovered early left-press settles its press-time no-op');
      assert.equal(await lastReason(), 'left-clicked-flag');
      assert.equal(await page.evaluate(() => Boolean(trace.events.findLast((e) => e.kind === 'ldown')?.actedOnDown)), true,
        'H3: settled unrecovered ldown is marked actedOnDown=true');

      // Case H4: early left-down on the outer board border (under BOTH actOnPress=true and actOnPress=false):
      // release over a covered square NEVER opens it (0 no-ops); release over a ready number chords cleanly!
      for (const fastMode of [true, false]) {
        await page.evaluate((fast) => { settings.actOnPress = fast; }, fastMode);
        const h4 = await dealFreshClassic();
        await moveTo(h4.mine);
        await page.mouse.down({ button: 'right' });
        await page.mouse.up({ button: 'right' });
        const bp = await boardBorderPt();
        const inputsBeforeSafe = await page.evaluate(() => ({ inputs: inputActionCount, noOps: noOpClicks }));
        await page.mouse.move(bp.x, bp.y);
        await page.mouse.down({ button: 'left' });
        await moveTo(h4.safe[0]);
        await page.mouse.up({ button: 'left' });
        assert.equal(await page.evaluate((i) => cells[i].revealed, h4.safe[0]), false,
          `H4(actOnPress=${fastMode}): border left-down released on covered square never opens it`);
        assert.deepEqual(await page.evaluate(() => ({ inputs: inputActionCount, noOps: noOpClicks })), inputsBeforeSafe,
          `H4(actOnPress=${fastMode}): border left-down released on covered square logs zero inputs or no-ops`);
        await page.mouse.move(bp.x, bp.y);
        await page.mouse.down({ button: 'left' });
        await moveTo(h4.number);
        await page.mouse.up({ button: 'left' });
        assert.equal(await page.evaluate((s) => s.every((i) => cells[i].revealed), h4.safe), true,
          `H4(actOnPress=${fastMode}): border left-down released on ready number recovers chord`);
      }

      // Case H5: immediate valid chord on down still acts immediately and ignores release
      await page.evaluate(() => { settings.actOnPress = true; settings.recoverEarlyChords = true; });
      const h5 = await dealFreshClassic();
      await moveTo(h5.mine);
      await page.mouse.down({ button: 'right' });
      await page.mouse.up({ button: 'right' });
      await moveTo(h5.number);
      await page.mouse.down({ button: 'left' });
      assert.equal(await page.evaluate((s) => s.every((i) => cells[i].revealed), h5.safe), true,
        'H5: ready number still chords immediately on left-down');
      const chordsAfterH5Down = await page.evaluate(() => chordClicks);
      await moveTo(h5.number);
      await page.mouse.up({ button: 'left' });
      assert.equal(await page.evaluate(() => chordClicks), chordsAfterH5Down,
        'H5: releasing after immediate down-chord does not double-chord');

      // Case H6: recoverEarlyChords = false disables both cell-started and border-started recovery
      await page.evaluate(() => { settings.actOnPress = true; settings.recoverEarlyChords = false; });
      const h6 = await dealFreshClassic();
      await moveTo(h6.mine);
      await page.mouse.down({ button: 'right' });
      await page.mouse.up({ button: 'right' });
      const noOpsBeforeH6 = await page.evaluate(() => noOpClicks);
      await moveTo(h6.mine);
      await page.mouse.down({ button: 'left' });
      assert.equal(await page.evaluate(() => noOpClicks), noOpsBeforeH6 + 1,
        'H6: recoverEarlyChords=false records left-clicked-flag immediately on down');
      await moveTo(h6.number);
      await page.mouse.up({ button: 'left' });
      assert.equal(await page.evaluate((s) => s.every((i) => !cells[i].revealed), h6.safe), true,
        'H6: recoverEarlyChords=false does not chord on release after early left-down on flag');
      const bp6 = await boardBorderPt();
      await page.mouse.move(bp6.x, bp6.y);
      await page.mouse.down({ button: 'left' });
      await moveTo(h6.number);
      await page.mouse.up({ button: 'left' });
      assert.equal(await page.evaluate((s) => s.every((i) => !cells[i].revealed), h6.safe), true,
        'H6: recoverEarlyChords=false does not chord on release after border left-down');

      // Case H7: swapped mode (leftClickFlags=true, actOnPress=true, recoverEarlyChords=true):
      // early left-down on non-chording revealed cell, release on satisfied number -> recovers chord!
      await page.evaluate(() => {
        settings.leftClickFlags = true;
        settings.actOnPress = true;
        settings.recoverEarlyChords = true;
      });
      let h7 = null;
      let h7NonChord = null;
      for (let tries = 0; tries < 20; tries++) {
        h7 = await dealFreshSwapped();
        await moveTo(h7.mine);
        await page.mouse.down({ button: 'left' });
        await page.mouse.up({ button: 'left' });
        h7NonChord = await findNonChordingRevealed([h7.number]);
        if (h7NonChord !== null) break;
      }
      assert.notEqual(h7NonChord, null, 'H7: found non-chording revealed square in swapped mode');
      const noOpsBeforeH7 = await page.evaluate(() => noOpClicks);
      await moveTo(h7NonChord);
      await page.mouse.down({ button: 'left' });
      await moveTo(h7.number);
      await page.mouse.up({ button: 'left' });
      assert.equal(await page.evaluate((s) => s.every((i) => cells[i].revealed), h7.safe), true,
        'H7: swapped mode recovers early left-down from non-chording revealed cell onto ready number');
      assert.equal(await page.evaluate(() => noOpClicks), noOpsBeforeH7,
        'H7: swapped mode recovered chord cancels press-time no-op');

      // Case H8: chording an unsatisfied open number flexes its unflagged covered neighbors cleanly
      // under actOnPress (with recoverEarlyChords both on and off), swapped mode, and Ctrl-chord,
      // pops back up quickly on its own, and cancels immediately on any next click!
      await page.evaluate(() => {
        settings.leftClickFlags = false;
        settings.actOnPress = true;
        settings.ctrlChord = true;
        settings.recoverEarlyChords = true;
        settings.hoverStyle = 'off';
      });
      const h8 = await dealFreshClassic();
      const h8Expected = [h8.mine, ...h8.safe].sort((a, b) => a - b);
      await moveTo(h8.number);
      await page.mouse.down({ button: 'left' });
      assert.deepEqual(
        await page.evaluate(() => [...pressedIndices].sort((a, b) => a - b)),
        h8Expected,
        'H8a: actOnPress + recoverEarlyChords depresses unflagged covered neighbors on left-down over unsatisfied number',
      );
      await page.mouse.up({ button: 'left' });
      await page.waitForFunction(() => pressedIndices.length === 0, null, { timeout: 1000 });
      assert.equal(await lastReason(), 'chord-short-of-flags', 'H8a: unsatisfied tap settles chord-short-of-flags');
      assert.equal(await page.evaluate((ids) => ids.every((i) => cellElements[i].classList.contains('hidden') && !cellElements[i].classList.contains('pressed')), h8Expected), true,
        'H8a: flexed neighbors return to hidden state cleanly');

      // H8b: actOnPress with recoverEarlyChords=false still flexes briefly on down and restores cleanly
      await page.evaluate(() => { settings.recoverEarlyChords = false; });
      await moveTo(h8.number);
      await page.mouse.down({ button: 'left' });
      assert.deepEqual(
        await page.evaluate(() => [...pressedIndices].sort((a, b) => a - b)),
        h8Expected,
        'H8b: actOnPress with recoverEarlyChords=false flexes unsatisfied chord neighbors on press',
      );
      await page.mouse.up({ button: 'left' });
      await page.waitForFunction(() => pressedIndices.length === 0, null, { timeout: 1000 });

      // H8c: Ctrl-chord over an unsatisfied number flexes briefly and cancels immediately if the player right-clicks a neighbor
      await moveTo(h8.number);
      await page.keyboard.down('Control');
      assert.deepEqual(
        await page.evaluate(() => [...pressedIndices].sort((a, b) => a - b)),
        h8Expected,
        'H8c: Ctrl-chord over unsatisfied number flexes unflagged covered neighbors',
      );
      await page.keyboard.up('Control');
      await moveTo(h8.mine);
      await page.mouse.down({ button: 'right' });
      assert.equal(await page.evaluate((m) => cells[m].flagged && pressedIndices.length === 0, h8.mine), true,
        'H8c: right-clicking a flexed neighbor immediately cancels the flex and places the flag');
      await page.mouse.up({ button: 'right' });

      // H8d: swapped mode (leftClickFlags=true, actOnPress=true) also flexes unsatisfied open number on left-down
      await page.evaluate(() => { settings.leftClickFlags = true; settings.recoverEarlyChords = true; });
      const h8s = await dealFreshSwapped();
      const h8sExpected = [h8s.mine, ...h8s.safe].sort((a, b) => a - b);
      await moveTo(h8s.number);
      await page.mouse.down({ button: 'left' });
      assert.deepEqual(
        await page.evaluate(() => [...pressedIndices].sort((a, b) => a - b)),
        h8sExpected,
        'H8d: swapped actOnPress flexes unsatisfied chord neighbors on left-down',
      );
      await page.mouse.up({ button: 'left' });
      await page.waitForFunction(() => pressedIndices.length === 0, null, { timeout: 1000 });
    }

    // Classic mode with actOnPress = false still waits for release (drag-to-cancel intact)
    await page.evaluate(() => { settings.leftClickFlags = false; settings.actOnPress = false; settings.ctrlChord = true; });
    const p3b = await openFirstClassic();
    await moveTo(p3b.safe[0]);
    await page.mouse.down({ button: 'left' });
    assert.equal(await page.evaluate((i) => cells[i].revealed, p3b.safe[0]), false, 'classic direct reveal waits for release when actOnPress is off');
    await page.mouse.move(5, 5);
    await page.mouse.up({ button: 'left' });
    assert.equal(await page.evaluate((i) => cells[i].revealed, p3b.safe[0]), false, 'dragging off board cancels classic direct reveal when actOnPress is off');

    // 5. Test ctrlChord = true: hover revealed number + press Control -> chords immediately!
    const p4 = await openFirstClassic();
    await moveTo(p4.mine);
    await page.mouse.down({ button: 'right' });
    await page.mouse.up({ button: 'right' });
    // First test covered square with Ctrl: never reveals, logs chord-over-covered
    await moveTo(p4.safe[0]);
    await page.keyboard.down('Control');
    await page.keyboard.up('Control');
    assert.equal(await page.evaluate((i) => cells[i].revealed, p4.safe[0]), false, 'Ctrl over covered cell never reveals');
    assert.equal(await lastReason(), 'chord-over-covered');

    // Now hover the satisfied number and press Control -> chords!
    await moveTo(p4.number);
    await page.keyboard.down('Control');
    assert.equal(await page.evaluate((s) => s.every((i) => cells[i].revealed), p4.safe), true,
      'pressing Ctrl chords hovered revealed number immediately');
    // Dispatch repeated keydown: must be ignored
    const noOpsBeforeRepeat = await page.evaluate(() => noOpClicks);
    await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Control', repeat: true, bubbles: true })));
    assert.equal(await page.evaluate(() => noOpClicks), noOpsBeforeRepeat, 'Control key repeat is ignored');
    await page.keyboard.up('Control');

    // 6. Complete a full game (hit a mine to finish cleanly) under swapped + actOnPress + ctrlChord + hoverStyle and verify worker + saved trace
    await page.evaluate(() => {
      settings.leftClickFlags = true;
      settings.actOnPress = true;
      settings.ctrlChord = true;
      settings.recoverEarlyMineMarkings = false;
      settings.recoverEarlyChords = false;
      settings.hoverStyle = 'corner-brackets';
    });
    const p5 = await openFirstWithRight();
    // Right-click a known mine to end the game on mousedown and trigger full worker evaluation + trace save
    await moveTo(p5.mine);
    await page.mouse.down({ button: 'right' });
    assert.equal(await page.evaluate(() => gameState), 'lost', 'actOnPress right-down on mine ends game immediately on mousedown');
    assert.equal(await page.evaluate(() => pressedIndices.length === 0 && hoverPreviewState === null), true, 'loss clears hover cue');
    await page.mouse.up({ button: 'right' });
    await page.waitForFunction(() => gameState === 'lost' && history[modeKey()]?.length >= 1);
    assert.equal(await page.evaluate(() => pressedIndices.length === 0 && hoverPreviewState === null), true, 'finished board keeps zero pressed or hovered squares on mouseup');
    // Wait for analysis worker completion (evaluationPending cleared)
    const saved = await page.evaluate(async () => {
      const record = history[modeKey()][history[modeKey()].length - 1];
      for (let i = 0; i < 60; i++) {
        const got = await readStoredTrace(record.endedAt);
        if (got && !got.evaluationPending) return { version: got.captureVersion, inputControls: got.inputControls };
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error('trace evaluation did not complete');
    });
    assert.equal(saved.version, 9);
    assert.deepEqual(saved.inputControls, {
      leftClickFlags: true,
      actOnPress: true,
      ctrlChord: true,
      recoverEarlyMineMarkings: false,
      recoverEarlyChords: false,
      hoverStyle: 'corner-brackets',
    });

    assert.deepEqual(errors, [], 'no uncaught page errors');
    assert.deepEqual(refused, [], 'no request left the test origin');
    console.log('input-controls-browser-check: settings UI, leftClickFlags, actOnPress, ctrlChord, and trace/worker completion all passed');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
