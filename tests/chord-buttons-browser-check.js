'use strict';
// Both-button chording and the 1.5 click, only on the permanent test origin
// in an isolated profile: a right press flags at once; right-press-to-flag,
// hold, left press on the number, release chords; a both-button chord that
// starts with the right button counts no wasted click; a lone right press on
// an open cell does; a both-button release over an unopened cell never reveals;
// a plain left click on a satisfied number still chords. A release no page
// saw (sent through the DevTools protocol as a move with the button up and
// no release, as when the button is let go outside the window) ends the
// press at that move: the next right press flags, the next left click
// reveals, and the trace marks the release.
//
// Usage: node tests/chord-buttons-browser-check.js /path/to/playwright-core /path/to/chromium
const assert = require('node:assert/strict');
const { chromium } = require(process.argv[2]);

const { TEST_ORIGIN: ORIGIN, assertServesCheckout, confineToTestOrigin, gotoStored } = require('./test-origin.js');

(async () => {
  await assertServesCheckout();
  const browser = await chromium.launch({ executablePath: process.argv[3], headless: true, args: ['--no-sandbox'] });
  const refused = [];
  await confineToTestOrigin(browser, refused);
  try {
    const page = await (await browser.newContext({ viewport: { width: 1600, height: 1000 } })).newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await gotoStored(page, ORIGIN);
    await page.waitForFunction(() => !document.documentElement.classList.contains('game-booting'));
    await page.click('#difficulty-tabs a[data-difficulty="expert"]');
    // The tab keeps focus after its click; Space still deals a new game, and
    // the page does not scroll under the cursor.
    const gameBefore = await page.evaluate(() => gameSeed);
    await page.keyboard.press('Space');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.difficulty), 'expert');
    assert.notEqual(await page.evaluate(() => gameSeed), gameBefore, 'Space on a focused tab deals a new game');
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => window.scrollY), 0, 'Space does not scroll the page');

    const center = async (index) => page.evaluate((i) => {
      const r = document.querySelectorAll('#board .cell')[i].getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, index);
    const moveTo = async (index) => { const p = await center(index); await page.mouse.move(p.x, p.y); };
    const counters = () => page.evaluate(() => ({ clicks: boardChangingClicks, wasted: noOpClicks, chords: chordClicks,
      flags: flagsPlaced, revealed: revealedCount, state: gameState }));

    // A number whose single adjacent mine is still covered and which still
    // touches covered safe cells: flag the mine, and the chord has something to
    // open. Chosen just before each use, because an earlier chord's cascade can
    // open a later target's cells; a new board is dealt when none is left.
    const findPlans = () => page.evaluate(() => {
      const plans = [];
      for (let n = 0; n < cells.length; n++) {
        if (!cells[n].revealed || cells[n].adjacent !== 1) continue;
        const covered = neighbors(n).filter((m) => !cells[m].revealed && !cells[m].flagged);
        const mines = covered.filter((m) => cells[m].mine);
        const safe = covered.filter((m) => !cells[m].mine);
        if (mines.length === 1 && safe.length >= 1) plans.push({ number: n, mine: mines[0], safe });
      }
      return plans;
    });
    const nextPlan = async () => {
      for (let deal = 0; deal < 40; deal++) {
        const plans = await findPlans();
        if ((await counters()).state === 'playing' && plans.length > 0) return plans[0];
        await page.keyboard.press('Space');
        await moveTo(0);
        await page.mouse.down();
        await page.mouse.up();
      }
      throw new Error('no Expert board with a single-mine number to chord in 40 deals');
    };

    const first = await nextPlan();
    const lastReason = () => page.evaluate(() =>
      trace.events.findLast((event) => event.kind === 'decision').evaluation.evidence.reason);

    // A click on the number one flag short changes nothing and says why.
    await moveTo(first.number);
    await page.mouse.down({ button: 'left' });
    await page.mouse.up({ button: 'left' });
    assert.equal(await lastReason(), 'chord-short-of-flags', 'a chord tried before the last flag is recorded as such');

    // A right press flags at once; 1.5 click: keep holding, press left on the number, release both.
    let before = await counters();
    await moveTo(first.mine);
    await page.mouse.down({ button: 'right' });
    assert.equal(await page.evaluate((i) => cells[i].flagged, first.mine), true, 'the right press itself flags');
    await moveTo(first.number);
    await page.mouse.down({ button: 'left' });
    await page.mouse.up({ button: 'left' });
    await page.mouse.up({ button: 'right' });
    let after = await counters();
    assert.ok(await page.evaluate((cellsToOpen) => cellsToOpen.every((i) => cells[i].revealed), first.safe),
      '1.5 click chords the number');
    assert.deepEqual([after.clicks - before.clicks, after.chords - before.chords, after.wasted - before.wasted],
      [2, 1, 0], 'flag + chord, nothing wasted');
    const marks = await page.evaluate(() => {
      const board = trace.events.filter((e) => e.kind === 'lup' || e.kind === 'rdown');
      return board.slice(-2).map((e) => [e.kind, e.chordGesture === true]);
    });
    assert.deepEqual(marks, [['rdown', false], ['lup', true]], 'the flag press is an input; the release is the chord');

    // Classic both-button chord started with the right button on the satisfied number.
    const second = await nextPlan();
    await moveTo(second.mine);
    await page.mouse.down({ button: 'right' });
    await page.mouse.up({ button: 'right' });
    before = await counters();
    await moveTo(second.number);
    await page.mouse.down({ button: 'right' });
    await page.mouse.down({ button: 'left' });
    await page.mouse.up({ button: 'left' });
    await page.mouse.up({ button: 'right' });
    after = await counters();
    assert.ok(await page.evaluate((cellsToOpen) => cellsToOpen.every((i) => cells[i].revealed), second.safe),
      'both-button chord opens the neighbors');
    assert.deepEqual([after.chords - before.chords, after.wasted - before.wasted], [1, 0],
      'the right half of the chord is not a wasted click');

    // A lone right press on an open cell is one wasted click, recorded on release.
    before = await counters();
    await moveTo(second.number);
    await page.mouse.down({ button: 'right' });
    assert.equal((await counters()).wasted, before.wasted, 'undecided while held');
    await page.mouse.up({ button: 'right' });
    assert.equal((await counters()).wasted, before.wasted + 1, 'wasted once released alone');
    assert.equal(await lastReason(), 'flagged-revealed-cell');

    // Both buttons released over an unopened safe cell never reveal it.
    const third = await nextPlan();
    const unopened = third.safe[0];
    before = await counters();
    await moveTo(unopened);
    await page.mouse.down({ button: 'left' });
    await page.mouse.down({ button: 'right' });
    await page.mouse.up({ button: 'left' });
    await page.mouse.up({ button: 'right' });
    after = await counters();
    assert.equal(await page.evaluate((i) => cells[i].revealed, unopened), false, 'no reveal from a chord gesture');
    assert.equal(after.wasted, before.wasted + 1, 'the chord attempt changed nothing');
    assert.equal(await lastReason(), 'chord-over-covered');

    // Left-click chording still works: flag the third mine, then click the number.
    await moveTo(third.mine);
    await page.mouse.down({ button: 'right' });
    await page.mouse.up({ button: 'right' });
    before = await counters();
    await moveTo(third.number);
    await page.mouse.down({ button: 'left' });
    await page.mouse.up({ button: 'left' });
    after = await counters();
    assert.ok(await page.evaluate((cellsToOpen) => cellsToOpen.every((i) => cells[i].revealed), third.safe),
      'left click on a satisfied number chords');
    assert.equal(after.chords, before.chords + 1);

    // Releases no page saw. Raw protocol input leaves Playwright's own mouse
    // state untouched, so page.mouse stays a clean mouse afterward.
    const cdp = await page.context().newCDPSession(page);
    const raw = async (type, index, button, buttons) => {
      const p = await center(index);
      await cdp.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button, buttons, clickCount: 1 });
    };
    const held = () => page.evaluate(() => ({ leftDown, chordGesture, pressed: pressedIndices.length,
      unseen: trace.events.filter((event) => event.kind === 'left-release-unseen').length }));
    const coveredSafe = () => page.evaluate(() => {
      const safe = [];
      for (let i = 0; i < cells.length; i++) if (!cells[i].revealed && !cells[i].flagged && !cells[i].mine) safe.push(i);
      return safe;
    });
    // A chord started and let go outside the window: the next left click
    // on a covered square opens it.
    let plan = await nextPlan();
    let unseenBefore = (await held()).unseen;
    await raw('mousePressed', plan.number, 'left', 1);
    await raw('mousePressed', plan.number, 'right', 3);
    let state = await held();
    assert.deepEqual([state.leftDown, state.chordGesture], [true, true], 'both buttons down chord');
    let [open] = await coveredSafe();
    await raw('mouseMoved', open, 'none', 0);
    state = await held();
    assert.deepEqual([state.leftDown, state.chordGesture, state.pressed, state.unseen - unseenBefore], [false, false, 0, 1],
      'the move with no button held ends the chord, clears its preview, and marks the unseen release');
    await moveTo(open);
    await page.mouse.down({ button: 'left' });
    await page.mouse.up({ button: 'left' });
    assert.equal(await page.evaluate((i) => cells[i].revealed, open), true, 'the next left click reveals');

    // A left press let go outside the window: the next right press flags.
    plan = await nextPlan();
    [open] = await coveredSafe();
    await raw('mousePressed', open, 'left', 1);
    await raw('mouseMoved', plan.mine, 'none', 0);
    await moveTo(plan.mine);
    await page.mouse.down({ button: 'right' });
    assert.equal(await page.evaluate((i) => cells[i].flagged, plan.mine), true, 'the next right press flags');
    await page.mouse.up({ button: 'right' });
    assert.equal(await page.evaluate((i) => cells[i].revealed, open), false, 'the abandoned press opened nothing');

    // A new left press while an earlier one is still held: the earlier
    // release was missed, and the new press acts alone.
    [open] = await coveredSafe();
    unseenBefore = (await held()).unseen;
    await raw('mousePressed', open, 'left', 1);
    await raw('mousePressed', open, 'left', 1);
    assert.equal((await held()).unseen - unseenBefore, 1, 'a second left press marks the missed release');
    await raw('mouseReleased', open, 'left', 0);
    assert.equal(await page.evaluate((i) => cells[i].revealed, open), true, 'the second press reveals on release');

    // A script's mouse event reports no buttons held; it ends no real press.
    [open] = await coveredSafe();
    await raw('mousePressed', open, 'left', 1);
    await page.evaluate(() => document.dispatchEvent(new MouseEvent('mousemove', { clientX: 1, clientY: 1 })));
    assert.equal((await held()).leftDown, true, 'an untrusted move leaves the press held');
    await raw('mouseReleased', open, 'left', 0);
    assert.equal(await page.evaluate((i) => cells[i].revealed, open), true, 'the real release still reveals');

    // Left let go inside, right let go outside: the chord is over, so the
    // next left click on a covered square opens it.
    plan = await nextPlan();
    await raw('mousePressed', plan.number, 'left', 1);
    await raw('mousePressed', plan.number, 'right', 3);
    await raw('mouseReleased', plan.number, 'left', 2);
    [open] = await coveredSafe();
    await raw('mouseMoved', open, 'none', 0);
    await moveTo(open);
    await page.mouse.down({ button: 'left' });
    await page.mouse.up({ button: 'left' });
    assert.equal(await page.evaluate((i) => cells[i].revealed, open), true,
      'a chord whose right release was missed does not swallow the next click');
    await cdp.detach();

    // At large zoom and 120% number size, a revealed number's taller font box
    // must not steal a click near the bottom edge of the covered square above it.
    await page.evaluate(() => {
      updateSettings({ cellSize: 48, numberSize: 120 });
      applyCellSize();
      setNumberSize(120);
    });
    let aboveNumber = null;
    for (let deal = 0; deal < 20 && aboveNumber === null; deal++) {
      aboveNumber = await page.evaluate(() => {
        for (let i = config.width; i < cells.length; i++) {
          if (!cells[i].revealed || cells[i].adjacent === 0) continue;
          const up = i - config.width;
          if (!cells[up].revealed && !cells[up].flagged && !cells[up].mine) {
            const r = cellElements[up].getBoundingClientRect();
            return { up, below: i, x: r.left + r.width / 2, y: r.bottom - 1 };
          }
        }
        return null;
      });
      if (aboveNumber === null) {
        await page.keyboard.press('Space');
        await moveTo(await page.evaluate(() => Math.floor(cells.length / 2)));
        await page.mouse.down();
        await page.mouse.up();
      }
    }
    assert.ok(aboveNumber !== null, 'found a covered safe square directly above a revealed number');
    await page.mouse.move(aboveNumber.x, aboveNumber.y);
    await page.mouse.down({ button: 'left' });
    await page.mouse.up({ button: 'left' });
    assert.equal(await page.evaluate((i) => cells[i].revealed, aboveNumber.up), true,
      'clicking the bottom edge of a covered square above a large revealed number opens that square');

    assert.deepEqual(errors, []);
    assert.deepEqual(refused, [], 'no request left the test origin');
    console.log('chording: right press flags; 1.5 click; both-button chord without waste; lone right press wasted; '
      + 'gesture never reveals; left-click chord kept; releases no page saw end the press; '
      + 'large revealed number does not steal clicks above it');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
