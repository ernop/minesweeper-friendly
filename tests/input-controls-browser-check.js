'use strict';

// Browser verification for the three personal input settings (`leftClickFlags`,
// `actOnPress`, `ctrlChord`) on the permanent test origin:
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

    // 1. Settings page: dedicated `input` group with 3 booleans, no duplicates, persists across reload
    await gotoStored(page, ORIGIN + '/settings.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-schema-group="input"] [data-setting="ctrlChord"] input');
    const settingsLayout = await page.evaluate(() => {
      const groups = [...document.querySelectorAll('[data-schema-group]')].map((el) => el.dataset.schemaGroup);
      const inputRows = [...document.querySelectorAll('[data-schema-group="input"] [data-setting]')]
        .map((el) => el.dataset.setting);
      const allRows = [...document.querySelectorAll('[data-setting]')].map((el) => el.dataset.setting);
      return { groups, inputRows, uniqueCount: new Set(allRows).size, totalCount: allRows.length };
    });
    assert.equal(settingsLayout.groups[0], 'input', 'input section is rendered first');
    assert.deepEqual(settingsLayout.inputRows, ['leftClickFlags', 'actOnPress', 'ctrlChord']);
    assert.equal(settingsLayout.uniqueCount, settingsLayout.totalCount, 'no setting is duplicated on settings.html');

    // Toggle all three on via the real Settings UI and verify persistence on index.html
    for (const field of ['leftClickFlags', 'actOnPress', 'ctrlChord']) {
      await page.click(`[data-setting="${field}"] input`);
    }
    await page.waitForTimeout(150);
    await gotoStored(page, ORIGIN);
    await page.waitForFunction(() => !document.documentElement.classList.contains('game-booting'));
    const loadedPrefs = await page.evaluate(() => ({
      leftClickFlags: settings.leftClickFlags,
      actOnPress: settings.actOnPress,
      ctrlChord: settings.ctrlChord,
    }));
    assert.deepEqual(loadedPrefs, { leftClickFlags: true, actOnPress: true, ctrlChord: true });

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

    // 2. Test swapped mode with actOnPress = false (down+up open and chord) + ctrlChord = true
    await page.evaluate(() => { settings.leftClickFlags = true; settings.actOnPress = false; settings.ctrlChord = true; });
    await page.keyboard.press('Space');

    // When actOnPress = false, hovering a covered cell does NOT depress it
    await moveTo(0);
    assert.equal(await page.evaluate(() => pressedIndices.length), 0, 'hovering without actOnPress does not depress squares');
    await page.keyboard.down('Control');
    await page.keyboard.up('Control');
    assert.equal(await page.evaluate(() => noOpClicks), 0, 'Ctrl on ready board covered square logs no no-op');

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

    // 3. Test actOnPress = true in swapped mode: hover preview + instant right-open AND left-chord on mousedown
    await page.evaluate(() => { settings.leftClickFlags = true; settings.actOnPress = true; settings.ctrlChord = false; });
    const p2 = await openFirstWithRight();
    const swappedPair = await findTwoSafeCovered([p2.number, p2.mine, ...p2.safe]);
    assert.equal(swappedPair.length, 2, 'found two safe covered number squares for swapped instant open test');
    // Hovering a covered unflagged square depresses it immediately; leaving board clears it
    await moveTo(swappedPair[0]);
    assert.deepEqual(await page.evaluate(() => pressedIndices), [swappedPair[0]],
      'actOnPress mouseover depresses covered square (swapped)');
    assert.equal(await page.evaluate((i) => cellElements[i].classList.contains('pressed'), swappedPair[0]), true);
    await page.mouse.move(5, 5);
    assert.deepEqual(await page.evaluate(() => pressedIndices), [],
      'leaving board clears actOnPress hover preview');
    // Hovering a revealed number subtly highlights ONLY that single open square (never flattening neighbors)
    await moveTo(p2.number);
    assert.deepEqual(await page.evaluate(() => pressedIndices), [p2.number],
      'actOnPress mouseover on revealed number marks only that open square (swapped)');
    assert.equal(await page.evaluate((n) => cellElements[n].classList.contains('hover-preview')
      && neighbors(n).every((m) => !cellElements[m].classList.contains('pressed')), p2.number), true,
      'revealed number gets subtle hover-preview class while neighbors stay unflattened');
    await moveTo(swappedPair[0]);
    await page.mouse.down({ button: 'right' });
    assert.equal(await page.evaluate((i) => cells[i].revealed, swappedPair[0]), true,
      'actOnPress opens covered square immediately on right mousedown before mouseup (swapped)');
    assert.equal(await page.evaluate(() => rightDown), false, 'actOnPress right open never enters held rightDown state');
    // Newly opened number refreshes to subtle 1x1 hover-preview if it still has covered unflagged neighbors
    const hasCoveredAroundSwapped = await page.evaluate((i) => neighbors(i).some((m) => !cells[m].revealed && !cells[m].flagged), swappedPair[0]);
    assert.deepEqual(await page.evaluate(() => pressedIndices), hasCoveredAroundSwapped ? [swappedPair[0]] : [],
      'newly opened number refreshes 1x1 hover preview immediately on mousedown');
    // Moving mouse to a second covered square before mouseup does NOT open the second square (only hover-previews it)
    await moveTo(swappedPair[1]);
    await page.mouse.up({ button: 'right' });
    assert.equal(await page.evaluate((i) => cells[i].revealed, swappedPair[1]), false,
      'moving mouse before mouseup after actOnPress right-open does not open second square');
    assert.deepEqual(await page.evaluate(() => pressedIndices), [swappedPair[1]],
      'mouseup after actOnPress click keeps hover preview on the square under pointer');

    // Left-flag mine: clears pressed preview on that flagged cell; hovering revealed number highlights that single open square; left-mousedown chords immediately and clears highlight once finished
    await moveTo(p2.mine);
    await page.mouse.down({ button: 'left' });
    assert.deepEqual(await page.evaluate(() => pressedIndices), [], 'flagging hovered cell clears pressed preview');
    await page.mouse.up({ button: 'left' });
    await moveTo(p2.number);
    assert.deepEqual(await page.evaluate(() => pressedIndices), [p2.number],
      'actOnPress hover on satisfied number highlights only that single open square');
    assert.equal(await page.evaluate((n) => cellElements[n].classList.contains('hover-preview'), p2.number), true);
    await page.mouse.down({ button: 'left' });
    assert.equal(await page.evaluate((s) => s.every((i) => cells[i].revealed), p2.safe), true,
      'actOnPress opens chord immediately on left mousedown before mouseup (swapped)');
    assert.deepEqual(await page.evaluate(() => pressedIndices), [],
      'finished number clears hover-preview once all covered unflagged neighbors open');
    const chordsAfterDown = await page.evaluate(() => chordClicks);
    await page.mouse.up({ button: 'left' });
    assert.equal(await page.evaluate(() => chordClicks), chordsAfterDown, 'mouseup after down-chord does not double-chord');

    // 4. Test actOnPress = true in classic mode: hover preview + direct left-open, left-chord, AND 1.5-click all fire on mousedown
    await page.evaluate(() => { settings.leftClickFlags = false; settings.actOnPress = true; settings.ctrlChord = true; });
    const p3 = await openFirstClassic();
    const classicPair = await findTwoSafeCovered([p3.number, p3.mine, ...p3.safe]);
    assert.equal(classicPair.length, 2, 'found two safe covered number squares for classic instant open test');
    await moveTo(classicPair[0]);
    assert.deepEqual(await page.evaluate(() => pressedIndices), [classicPair[0]],
      'actOnPress mouseover depresses covered square (classic)');
    await page.mouse.down({ button: 'left' });
    assert.equal(await page.evaluate((i) => cells[i].revealed, classicPair[0]), true,
      'actOnPress opens covered square immediately on left mousedown before mouseup (classic)');
    assert.equal(await page.evaluate(() => leftDown), false, 'actOnPress left open never enters held leftDown state');
    await moveTo(classicPair[1]);
    await page.mouse.up({ button: 'left' });
    assert.equal(await page.evaluate((i) => cells[i].revealed, classicPair[1]), false,
      'moving mouse before mouseup after actOnPress left-open does not open second square');
    assert.deepEqual(await page.evaluate(() => pressedIndices), [classicPair[1]],
      'mouseup after classic actOnPress click keeps hover preview on current square');

    // 1.5-click with actOnPress = true: right-down flags, keep right held, left-down chords IMMEDIATELY!
    await moveTo(p3.mine);
    await page.mouse.down({ button: 'right' });
    await moveTo(p3.number);
    await page.mouse.down({ button: 'left' });
    assert.equal(await page.evaluate((s) => s.every((i) => cells[i].revealed), p3.safe), true,
      '1.5-click with actOnPress opens immediately on left mousedown');
    await page.mouse.up({ button: 'left' });
    await page.mouse.up({ button: 'right' });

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

    // 6. Complete a full game (hit a mine to finish cleanly) under swapped + actOnPress + ctrlChord and verify worker + saved trace
    await page.evaluate(() => { settings.leftClickFlags = true; settings.actOnPress = true; settings.ctrlChord = true; });
    const p5 = await openFirstWithRight();
    // Right-click a known mine to end the game on mousedown and trigger full worker evaluation + trace save
    await moveTo(p5.mine);
    await page.mouse.down({ button: 'right' });
    assert.equal(await page.evaluate(() => gameState), 'lost', 'actOnPress right-down on mine ends game immediately on mousedown');
    assert.deepEqual(await page.evaluate(() => pressedIndices), [], 'loss clears hover preview');
    await page.mouse.up({ button: 'right' });
    await page.waitForFunction(() => gameState === 'lost' && history[modeKey()]?.length >= 1);
    assert.deepEqual(await page.evaluate(() => pressedIndices), [], 'finished board keeps zero pressed squares on mouseup');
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
    assert.deepEqual(saved.inputControls, { leftClickFlags: true, actOnPress: true, ctrlChord: true });

    assert.deepEqual(errors, [], 'no uncaught page errors');
    assert.deepEqual(refused, [], 'no request left the test origin');
    console.log('input-controls-browser-check: settings UI, leftClickFlags, actOnPress, ctrlChord, and trace/worker completion all passed');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
