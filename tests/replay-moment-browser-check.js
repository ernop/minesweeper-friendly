'use strict';
// The replay draws the game as it looked while it was played. Only on the
// permanent test origin and in an isolated profile: one seeded Beginner game
// is played with real mouse input (proven-safe squares opened, proven mines
// flagged, satisfied numbers chorded), and before and during every press the
// live board is recorded with the trace-clock moment. After the win, the
// replay is moved to each of those moments and must show, with analysis off:
// every square exactly as the live board had it (class and content, pressed
// squares included), the same mine counter and face, the game clock within
// two milliseconds of the live one, and its pointer on the square the mouse was
// over. Then: analysis on brings the marks and the Mentation panel beside the
// board; off again takes every mark away. No page errors.
//
// Usage: node tests/replay-moment-browser-check.js <playwright-core> chromium|firefox <exe> [screenshot-dir]
const assert = require('node:assert/strict');
const path = require('node:path');

const [playwrightPath, engine, executablePath, shotDir] = process.argv.slice(2);
const { TEST_ORIGIN: ORIGIN, assertServesCheckout, confineToTestOrigin, settingsStored } = require('./test-origin.js');
const SEED = '3a7e5c1d9b2f48e6a0c4d8b1f2e3a5c7';
// Moves whose live and replay frames are saved for the reference note.
const SHOT_MOVES = new Set([0, 5, 11]);

(async () => {
  await assertServesCheckout();
  const browser = await require(playwrightPath)[engine].launch({ executablePath, headless: true,
    ...(engine === 'chromium' ? { args: ['--no-sandbox'] } : {}) });
  const refused = [];
  await confineToTestOrigin(browser, refused);
  try {
    const page = await (await browser.newContext({ viewport: { width: 1500, height: 1000 }, locale: 'en-US' })).newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    // The static test server has no co-op API; its 404 is expected.
    const coopProbe = ORIGIN + 'api/coop/info';
    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      if (message.location().url === coopProbe && message.text().includes('status of 404')) return;
      errors.push(message.text());
    });
    const ready = () => page.waitForFunction(() => typeof db !== 'undefined' && db !== null
      && !document.getElementById('face-button').disabled);
    await page.goto(ORIGIN);
    await ready();
    await page.evaluate(() => updateSettings({ difficulty: 'beginner', replayAnalysis: false }));
    await page.waitForFunction(() => document.querySelector('[aria-busy="true"]') === null);
    await settingsStored(page);
    await page.goto(ORIGIN);
    await ready();
    await page.evaluate((seed) => { GameRandom.createSeed = () => seed; }, SEED);
    const center = (selector) => page.evaluate((s) => {
      const r = document.querySelector(s).getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2];
    }, selector);
    await page.mouse.click(...await center('#face-button'));
    await page.waitForFunction((seed) => gameSeed === seed && gameState === 'ready', SEED);

    // A pointer move reaches its handler with the next animation frame in
    // Chromium, so a read waits for two.
    const nextFrames = () => page.evaluate(() => new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const shoot = async (name) => {
      if (!shotDir) return;
      const box = await page.evaluate(() => {
        const r = document.getElementById('game-frame').getBoundingClientRect();
        return { x: r.left - 8, y: r.top - 8, width: r.width + 16, height: r.height + 16 };
      });
      await page.screenshot({ path: path.join(shotDir, name), clip: box });
    };
    const capture = () => page.evaluate(() => ({
      t: performance.now() - trace.t0,
      clockMs: gameState === 'playing' ? elapsedMs() : null,
      cells: [...document.querySelectorAll('#board .cell')].map((c) => c.className + '|' + c.innerHTML),
      mines: document.getElementById('mine-counter').dataset.value,
      timer: Number(document.getElementById('timer').dataset.value),
      face: document.getElementById('face-button').innerHTML,
    }));

    // The next move: every fourth, a satisfied number with covered squares
    // around it is chorded; every third, a proven mine is flagged; else a
    // proven-safe square opens (the first click opens the middle).
    const nextMove = (n) => page.evaluate((moveNumber) => {
      if (gameState === 'won' || gameState === 'lost') return null;
      const around = (i) => neighbors(i);
      let target = Math.floor(config.height / 2) * config.width + Math.floor(config.width / 2);
      let kind = 'open';
      if (gameState === 'playing') {
        const view = { width: config.width, height: config.height, mines: config.mines,
          revealed: cells.map((c) => c.revealed), adjacent: cells.map((c) => (c.revealed ? c.adjacent : 0)) };
        const facts = [...GuardianAngel.proveFacts(view, GuardianAngel.rawClues(view))].filter(([cell]) => !cells[cell].flagged);
        const mine = facts.find(([, fact]) => fact === 1);
        const safe = facts.find(([, fact]) => fact === 2);
        const chord = cells.findIndex((c, i) => c.revealed && c.adjacent > 0
          && around(i).filter((j) => cells[j].flagged).length === c.adjacent
          && around(i).some((j) => !cells[j].revealed && !cells[j].flagged));
        if (moveNumber % 4 === 3 && chord !== -1) [target, kind] = [chord, 'chord'];
        else if (mine !== undefined && (moveNumber % 3 === 2 || safe === undefined)) [target, kind] = [mine[0], 'flag'];
        else target = safe !== undefined ? safe[0] : cells.findIndex((c) => !c.revealed && !c.mine);
      }
      const r = cellElements[target].getBoundingClientRect();
      return { at: [r.left + r.width / 2, r.top + r.height / 2], kind, target };
    }, n);

    const moments = [];
    const kinds = new Set();
    let n = 0;
    for (let move = await nextMove(n); move !== null; move = await nextMove(++n)) {
      await page.mouse.move(...move.at, { steps: 8 });
      await nextFrames();
      moments.push({ ...await capture(), move: n, target: move.target, held: false });
      if (SHOT_MOVES.has(n)) await shoot(`live-move-${n + 1}-hover.png`);
      const button = move.kind === 'flag' ? 'right' : 'left';
      await page.mouse.down({ button });
      await nextFrames();
      moments.push({ ...await capture(), move: n, target: move.target, held: true });
      if (SHOT_MOVES.has(n)) await shoot(`live-move-${n + 1}-held.png`);
      await page.mouse.up({ button });
      kinds.add(move.kind);
    }
    assert.equal(await page.evaluate(() => gameState), 'won', 'the scripted game is won');
    assert.deepEqual([...kinds].sort(), ['chord', 'flag', 'open'], 'the game opens, flags, and chords');
    await page.waitForFunction(() => !document.getElementById('replay-controls').hidden && replayDecisionCount() > 0);
    await page.mouse.move(5, 5);

    const replayAt = (t, target) => page.evaluate(([at, cell]) => {
      setReplayTime(at);
      const timeline = currentReplayTimeline();
      const pointer = document.getElementById('replay-pointer');
      let pointerCell = null;
      if (pointer !== null) {
        const tip = pointer.getBoundingClientRect();
        const r = cellElements[cell].getBoundingClientRect();
        pointerCell = tip.left >= r.left && tip.left < r.right && tip.top >= r.top && tip.top < r.bottom ? cell : -1;
      }
      return {
        clockMs: replayClockMs(timeline, replayTimeMs),
        cells: [...document.querySelectorAll('#board .cell')].map((c) => c.className + '|' + c.innerHTML),
        mines: document.getElementById('mine-counter').dataset.value,
        timer: Number(document.getElementById('timer').dataset.value),
        face: document.getElementById('face-button').innerHTML,
        pointerCell,
        status: document.getElementById('replay-status').textContent,
      };
    }, [t, target]);

    let pressedMoments = 0;
    for (const moment of moments) {
      const replay = await replayAt(moment.t, moment.target);
      const label = `move ${moment.move + 1} ${moment.held ? 'held' : 'hover'}`;
      assert.deepEqual(replay.cells, moment.cells, `${label}: every square as the live board had it`);
      assert.equal(replay.mines, moment.mines, `${label}: the mine counter`);
      assert.equal(replay.face, moment.face, `${label}: the face`);
      if (moment.clockMs === null) {
        assert(replay.clockMs < 0 && replay.timer === 0, `${label}: before the clock started`);
      } else {
        // Firefox reads performance.now() in whole milliseconds, and the clock's
        // start and each capture are two readings apart.
        assert(Math.abs(replay.clockMs - moment.clockMs) <= 2, `${label}: clock ${replay.clockMs} vs ${moment.clockMs}`);
        assert.equal(replay.timer, Math.floor(replay.clockMs / 1000), `${label}: the timer reads whole seconds`);
        // The live counter ticks every 200 ms, so it can still show the second before.
        assert(moment.timer === replay.timer || moment.timer === replay.timer - 1, `${label}: timer ${moment.timer} vs ${replay.timer}`);
      }
      assert.equal(replay.pointerCell, moment.target, `${label}: the pointer is on the square the mouse was over`);
      assert.match(replay.status, / of \d+ actions done · /, `${label}: the status line`);
      if (moment.cells.some((cell) => cell.startsWith('cell pressed'))) pressedMoments++;
      if (SHOT_MOVES.has(moment.move)) await shoot(`replay-move-${moment.move + 1}-${moment.held ? 'held' : 'hover'}.png`);
    }
    assert(pressedMoments >= n / 2, `held presses show pressed squares (${pressedMoments} moments)`);

    // Analysis on: marks on the board, the panel heading the details column
    // beside the board. Off: no mark left.
    const chordMoment = moments.find((m) => m.held && m.cells.filter((c) => c.startsWith('cell pressed')).length > 1);
    assert(chordMoment !== undefined, 'a chord press shows its neighbors pressed');
    await replayAt(chordMoment.t, chordMoment.target);
    if (shotDir) await page.screenshot({ path: path.join(shotDir, 'replay-page.png') });
    await page.click('#replay-analysis');
    const analysis = await page.evaluate(() => {
      const panel = document.getElementById('replay-mentation-panel');
      const board = document.getElementById('board').getBoundingClientRect();
      const box = panel.getBoundingClientRect();
      return { shown: !panel.hidden, beside: box.left >= board.right && box.top < board.bottom,
        marks: document.querySelectorAll('#board .cell[class*="replay-"]').length,
        rows: !document.getElementById('replay-overlay-control').hidden, saved: settings.replayAnalysis };
    });
    assert.deepEqual(analysis, { shown: true, beside: true, marks: analysis.marks, rows: true, saved: true });
    assert(analysis.marks > 0, 'analysis marks the board');
    if (shotDir) await page.screenshot({ path: path.join(shotDir, 'replay-page-analysis.png') });
    await page.click('#replay-analysis');
    const plain = await page.evaluate(() => ({
      marks: document.querySelectorAll('#board .cell[class*="replay-"]').length,
      panel: document.getElementById('replay-mentation-panel').hidden,
      canvas: document.getElementById('path-canvas') === null,
      rows: document.getElementById('replay-overlay-control').hidden,
    }));
    assert.deepEqual(plain, { marks: 0, panel: true, canvas: true, rows: true }, 'analysis off takes every mark away');

    assert.deepEqual(errors, []);
    assert.deepEqual(refused, [], 'no request left the test origin');
    console.log(`replay moments (${engine}): ${moments.length} live moments of ${n} moves (${pressedMoments} with a`
      + ' held press) replayed with identical squares, counters, face, and pointer square; analysis on and off; no page errors');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
