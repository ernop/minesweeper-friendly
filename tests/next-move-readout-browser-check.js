'use strict';
// Replay next-move readout end to end, only on the permanent test origin and
// in an isolated profile. Earlier traced games come from the switch-cost
// fixture (a scripted player on seed-built boards); then one Intermediate and
// one Beginner game are played in the page with the solver. Section 4 of the
// replay Mentation panel must equal NextMove run in Node on the same games:
// every cell of the table, the rank line, and the fit line on Intermediate,
// whose earlier games pass NextMove.MIN_POSITIONS, with a traced game that
// ended while the played one was open left out of the fit; "not enough games" with
// the exact count on Beginner, whose earlier games do not; and no prediction
// before the first opening click. No page errors.
//
// Usage: node tests/next-move-readout-browser-check.js <playwright-core> chromium|firefox <exe>
const assert = require('node:assert/strict');
const vm = require('node:vm');
const MindMap = require('../mind-map.js');
const NextMove = require('../next-move.js');
// The worker's globals (mind-map.js, guardian-angel.js, training-core.js)
// and replay deps, as the offline row builder sets them up.
const { deps } = require('../analysis/mentation_eval/build-steps.js').loadModules();
const { source } = require('./game-source.js');
const { switchCostFixtureGames } = require('./switch-cost-fixture.js');

const [playwrightPath, engine, executablePath] = process.argv.slice(2);
const { TEST_ORIGIN: ORIGIN, assertServesCheckout, confineToTestOrigin, gotoStored, reloadStored } = require('./test-origin.js');
const SEED = '3a7e5c1d9b2f48e6a0c4d8b1f2e3a5c7';

// The page's own helpers, from game/*.js, so expected text is built the way
// the panel builds it.
function functionSource(name) {
  const start = source.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`game source has no function ${name}`);
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`function ${name} does not close`);
}
function constSource(name) {
  const match = new RegExp(`const ${name} = Object\\.freeze\\(\\{[\\s\\S]*?\\}\\);`).exec(source);
  if (match === null) throw new Error(`game source has no frozen const ${name}`);
  return match[0];
}
const helperContext = vm.createContext({});
vm.runInContext([constSource('NEXT_MOVE_GROUP_WORDS'), constSource('NEXT_MOVE_KIND_WORDS'),
  ...['pathDecisionEvents', 'boardInputIndexBefore', 'nextMovePercent', 'nextMoveGroupWords', 'nextMoveWhy'].map(functionSource),
  'this.helpers = { NEXT_MOVE_KIND_WORDS, pathDecisionEvents, boardInputIndexBefore, nextMovePercent, nextMoveWhy };'].join('\n'),
helperContext);
const { NEXT_MOVE_KIND_WORDS, pathDecisionEvents, boardInputIndexBefore, nextMovePercent, nextMoveWhy } = helperContext.helpers;

const fixture = switchCostFixtureGames();
const lastFixtureEndedAt = Math.max(...fixture.map((g) => g.record.endedAt));
function fitOn(key) {
  const games = fixture.filter((g) => g.key === key).sort((a, b) => a.record.endedAt - b.record.endedAt)
    .map((g) => ({ endedAt: g.record.endedAt, startedAt: g.record.endedAt - g.record.timeMs,
      rows: NextMove.gameRows(g.trace, MindMap.KEYS[key], deps, NextMove.NO_HOOKS).rows }));
  return NextMove.fit(games, MindMap.KEYS[key]);
}

(async () => {
  await assertServesCheckout();
  const browser = await require(playwrightPath)[engine].launch({ executablePath, headless: true,
    ...(engine === 'chromium' ? { args: ['--no-sandbox'] } : {}) });
  const refused = [];
  await confineToTestOrigin(browser, refused);
  try {
    const page = await (await browser.newContext({ viewport: { width: 1500, height: 1200 }, locale: 'en-US' })).newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    // The test origin's static server has no co-op API: the page's open-games
    // probe gets a 404, which it shows as co-op unavailable, and Chromium also
    // logs that response. Any other failed load still counts.
    const coopProbe = ORIGIN + 'api/coop/info';
    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      if (message.location().url === coopProbe && message.text().includes('status of 404')) return;
      errors.push(message.text());
    });

    await gotoStored(page, ORIGIN);
    await page.waitForFunction(() => typeof db !== 'undefined' && db !== null);
    await page.evaluate(async (games) => {
      await new Promise((resolve, reject) => {
        const tx = db.transaction([RECORD_STORE, TRACE_STORE], 'readwrite');
        for (const { key, record, trace } of games) {
          tx.objectStore(RECORD_STORE).put(record, [key, record.endedAt]);
          tx.objectStore(TRACE_STORE).put(trace);
        }
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    }, fixture);

    // Leaving a page while it still loads a worker aborts the load, which the
    // page reports as a worker error: navigate only once nothing is busy.
    const settle = () => page.waitForFunction(() => document.querySelector('[aria-busy="true"]') === null
      && [...analysisLanes.values()].every((lane) => lane.pending.size === 0), null, { polling: 100, timeout: 30000 });

    // Plays one game of `difficulty` on a fixed board to a win: a proven mine
    // is flagged every third move, else a proven-safe square opened, else a
    // safe square as a lucky guess. Returns the game's stored trace once its
    // judged record is saved.
    const play = async (difficulty, key) => {
      await page.evaluate((d) => updateSettings({ difficulty: d }), difficulty);
      // The bare origin: a ?replay= link would deal the replayed game's board.
      await settle();
      await gotoStored(page, ORIGIN);
      // Startup enables the face button when it is done, after settings load.
      await page.waitForFunction(() => typeof db !== 'undefined' && db !== null
        && !document.getElementById('face-button').disabled);
      const { width, height, mines } = MindMap.KEYS[key];
      assert.deepEqual(await page.evaluate(() => ({ ...config })), { width, height, mines }, `the page deals ${key}`);
      await page.evaluate((seed) => { GameRandom.createSeed = () => seed; }, SEED);
      const faceAt = await page.evaluate(() => {
        const r = document.getElementById('face-button').getBoundingClientRect();
        return [r.left + r.width / 2, r.top + r.height / 2];
      });
      await page.mouse.click(...faceAt);
      await page.waitForFunction((seed) => gameSeed === seed && gameState === 'ready', SEED, { timeout: 5000 });
      const nextMove = (n) => page.evaluate((moveNumber) => {
        if (gameState === 'won' || gameState === 'lost') return null;
        let target = Math.floor(config.height / 2) * config.width + Math.floor(config.width / 2);
        let flag = false;
        if (gameState === 'playing') {
          const view = { width: config.width, height: config.height, mines: config.mines,
            revealed: cells.map((c) => c.revealed), adjacent: cells.map((c) => (c.revealed ? c.adjacent : 0)) };
          const facts = [...GuardianAngel.proveFacts(view, GuardianAngel.rawClues(view))].filter(([cell]) => !cells[cell].flagged);
          const mine = facts.find(([, fact]) => fact === 1);
          const safe = facts.find(([, fact]) => fact === 2);
          if (mine !== undefined && (moveNumber % 3 === 2 || safe === undefined)) [target, flag] = [mine[0], true];
          else target = safe !== undefined ? safe[0] : cells.findIndex((c) => !c.revealed && !c.mine);
        }
        const r = cellElements[target].getBoundingClientRect();
        return { at: [r.left + r.width / 2, r.top + r.height / 2], flag };
      }, n);
      let n = 0;
      for (let move = await nextMove(n); move !== null; move = await nextMove(++n)) {
        await page.mouse.click(...move.at, { button: move.flag ? 'right' : 'left' });
      }
      assert.equal(await page.evaluate(() => gameState), 'won', `the ${difficulty} game ended in a win`);
      // The record joins history once judged, in the task that starts saving
      // it with its trace; a read transaction opened later sees that save.
      await page.waitForFunction(({ k, after }) => history[k].some((r) => r.endedAt > after && r.evaluationPending !== true),
        { k: key, after: lastFixtureEndedAt }, { polling: 100, timeout: 30000 });
      const stored = await page.evaluate(async ({ k, after }) => {
        const played = history[k].filter((r) => r.endedAt > after);
        if (played.length !== 1) throw new Error(`${played.length} played ${k} games in history`);
        const trace = await new Promise((resolve, reject) => {
          const request = db.transaction(TRACE_STORE).objectStore(TRACE_STORE).get(played[0].endedAt);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        return JSON.parse(JSON.stringify(trace, (_, v) => (ArrayBuffer.isView(v) ? Array.from(v) : v)));
      }, { k: key, after: lastFixtureEndedAt });
      assert.equal(stored.evaluationPending, undefined, `the played ${difficulty} game's trace is saved judged`);
      return stored;
    };
    const section = async (endedAt, step) => {
      // The Mentation panel shows with the replay's analysis.
      await page.evaluate(() => updateSettings({ replayAnalysis: true }));
      await settle();
      await gotoStored(page, `${ORIGIN}?replay=${endedAt}&step=${step}`);
      await page.waitForFunction(() => {
        const label = document.querySelector('.replay-tom-next-move .replay-tom-label');
        return label !== null && !label.textContent.endsWith('fitting');
      }, null, { timeout: 30000 });
      return page.evaluate(() => {
        const sec = document.querySelector('.replay-tom-next-move');
        return { label: sec.querySelector('.replay-tom-label').textContent,
          rows: [...sec.querySelectorAll('tr')].map((tr) => [...tr.children].map((td) => td.textContent)),
          detail: sec.querySelector('.replay-tom-detail').textContent };
      });
    };

    // Intermediate: the earlier games are enough, so the table shows.
    const intermediate = '16x16/40@standard';
    const model = fitOn(intermediate);
    assert.ok(model.ready, `the fixture's Intermediate games give ${model.positions} positions, below the minimum`);
    const trace = await play('intermediate', intermediate);
    // A traced game that ended 1 ms before the played one, while it was open
    // (another tab): not a game before it, so the fit still equals the
    // fixture's.
    const playedTimeMs = await page.evaluate(({ k, e }) => history[k].find((r) => r.endedAt === e).timeMs,
      { k: intermediate, e: trace.endedAt });
    assert.ok(playedTimeMs > 1, `the played Intermediate game took ${playedTimeMs} ms`);
    const openDuring = fixture.filter((g) => g.key === intermediate).at(-1);
    await page.evaluate(async ({ key, record, trace: t }) => {
      await new Promise((resolve, reject) => {
        const tx = db.transaction([RECORD_STORE, TRACE_STORE], 'readwrite');
        tx.objectStore(RECORD_STORE).put(record, [key, record.endedAt]);
        tx.objectStore(TRACE_STORE).put(t);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    }, { key: intermediate, record: { ...openDuring.record, endedAt: trace.endedAt - 1 },
      trace: { ...openDuring.trace, endedAt: trace.endedAt - 1 } });
    const board = MindMap.KEYS[intermediate];
    const own = NextMove.gameRows(trace, board, deps, NextMove.NO_HOOKS);
    assert.equal(own.status, 'replayed');
    const readout = NextMove.readout(own.rows, board, model);
    const decisions = pathDecisionEvents(trace.events);
    const rowOf = (step) => readout.find((r) => r.input === boardInputIndexBefore(trace.events, trace.events.indexOf(decisions[step])));
    // The page's join against one by input time, which is unambiguous here
    // (no two inputs of this game share a time), so a fault inside the
    // shared helper cannot pass unseen.
    const inputTimes = trace.events.filter((e) => e.kind === 'lup' || e.kind === 'rdown').map((e) => e.t);
    assert.equal(new Set(inputTimes).size, inputTimes.length, 'the played game has no two inputs at one time');
    decisions.forEach((d, i) => assert.equal(rowOf(i), readout.find((r) => trace.events[r.input].t === d.t),
      `move ${i + 1} joins the same row by input time`));
    // A move the model ranked below its top three, so the table also carries
    // the player's own move as a fourth row.
    const step = decisions.findIndex((d, i) => rowOf(i) !== undefined && rowOf(i).rank > 3);
    assert.ok(step > 0, `no move of the played game ranked below third: ${decisions.length} decisions,`
      + ` ${readout.length} readout rows, ${decisions.filter((_, i) => rowOf(i) !== undefined).length} joined,`
      + ` candidate counts ${JSON.stringify(readout.map((r) => r.candidateCount))}, trace ${trace.endedAt} event kinds`
      + ` ${JSON.stringify(trace.events.reduce((n, e) => ({ ...n, [e.kind]: (n[e.kind] || 0) + 1 }), {}))}`);
    const want = rowOf(step);
    const coord = (index) => `(${(index % board.width) + 1}, ${Math.floor(index / board.width) + 1})`;
    const shown = await section(trace.endedAt, step);
    assert.equal(shown.label, '4. What your habits predicted: ' + (want.rank === 0
      ? `your move was none of the ${want.candidateCount} candidate moves`
      : `your move ranked ${want.rank} of ${want.candidateCount} candidate moves`));
    assert.deepEqual(shown.rows, [
      ...want.candidates.map((c) => [String(c.rank), `${NEXT_MOVE_KIND_WORDS[c.kind]} ${coord(c.index)}${c.isActual ? ' (your move)' : ''}`,
        nextMovePercent(c.probability), nextMoveWhy(c.reasons)]),
      ['', 'any other move' + (want.rank === 0 ? ' (your move)' : ''), nextMovePercent(want.outsideShare),
        'a guess, a flag no number proves, or removing a flag'],
    ]);
    // Each chance read back against its probability, apart from the shared
    // formatter: whole percents, with <1% and >99% at the ends.
    const chances = [...want.candidates.map((c) => c.probability), want.outsideShare];
    shown.rows.forEach((row, i) => {
      const m = /^(<1|>99|\d{1,3})%$/.exec(row[2]);
      assert.ok(m !== null, `chance cell ${row[2]}`);
      const p = chances[i] * 100;
      if (m[1] === '<1') assert.ok(p > 0 && p < 0.5, `${row[2]} for ${p}`);
      else if (m[1] === '>99') assert.ok(p >= 99.5 && p < 100, `${row[2]} for ${p}`);
      else assert.ok(Math.abs(Number(m[1]) - p) <= 0.5, `${row[2]} for ${p}`);
    });
    assert.equal(shown.detail, `Fit on your ${model.games.toLocaleString('en-US')} traced Intermediate games before this one`
      + ` (${model.positions.toLocaleString('en-US')} moves).`);
    const first = await section(trace.endedAt, 0);
    assert.deepEqual(first, { label: '4. What your habits predicted: no prediction', rows: [],
      detail: 'Predictions start after your first opening click.' });

    // Beginner: too few earlier positions, with the exact count.
    const beginner = fitOn('9x9/10@standard');
    assert.ok(!beginner.ready, `the fixture's Beginner games give ${beginner.positions} positions, at or above the minimum`);
    const beginnerTrace = await play('beginner', '9x9/10@standard');
    assert.deepEqual(await section(beginnerTrace.endedAt, 1), { label: '4. What your habits predicted: not enough games', rows: [],
      detail: `Needs ${NextMove.MIN_POSITIONS.toLocaleString('en-US')} moves from your earlier traced Beginner games;`
        + ` there are ${beginner.positions.toLocaleString('en-US')}.` });

    // A calibration rating saves at once and shows again after a reload
    // (ratings load with the rest of userdata, before any replay renders).
    await page.click('#replay-mentation-panel button[data-verdict="accurate"]');
    await page.waitForFunction(() => document.querySelector('.replay-tom-badge').textContent === 'Saved: ACCURATE');
    const ratings = await page.evaluate(() => new Promise((resolve, reject) => {
      const req = db.transaction(USERDATA_STORE).objectStore(USERDATA_STORE).get('mentationFeedback');
      req.onsuccess = () => resolve(Object.values(req.result.entries).map((e) => [e.endedAt, e.stepIndex, e.verdict]));
      req.onerror = () => reject(req.error);
    }));
    assert.deepEqual(ratings, [[beginnerTrace.endedAt, 1, 'accurate']]);
    // As before every navigation here: in Firefox, leaving while a worker
    // the page just started is still loading aborts its script and reports
    // that as the worker failing.
    await settle();
    await reloadStored(page);
    await page.waitForSelector('#replay-mentation-panel:not([hidden]) .replay-tom-badge', { timeout: 30000 });
    assert.equal(await page.textContent('.replay-tom-badge'), 'Saved: ACCURATE', 'a saved rating shows after a reload');

    // The replayed game keeps its identity when the result panel moves on:
    // with High scores showing a newer Beginner win (added to the page's
    // history only), a rating made after stepping the replay is saved under
    // the replayed game, not the win.
    const beginnerKey = '9x9/10@standard';
    const newerWin = await page.evaluate(({ k, e }) => {
      const win = history[k].find((r) => r.outcome === 'win' && r.endedAt !== e);
      history[k].push({ ...win, endedAt: e + 1 });
      return e + 1;
    }, { k: beginnerKey, e: beginnerTrace.endedAt });
    await page.evaluate(() => showScoresForCurrentMode());
    assert.equal(await page.evaluate(() => renderedResult.record.endedAt), newerWin, 'High scores shows the newer win');
    await page.click('#replay-next');
    await page.click('#replay-prev');
    await page.waitForFunction(() => document.querySelector('.replay-tom-badge').textContent === 'Saved: ACCURATE');
    await page.click('#replay-mentation-panel button[data-verdict="wrong"]');
    await page.waitForFunction(() => document.querySelector('.replay-tom-badge').textContent === 'Saved: WRONG');
    const afterScores = await page.evaluate(() => new Promise((resolve, reject) => {
      const req = db.transaction(USERDATA_STORE).objectStore(USERDATA_STORE).get('mentationFeedback');
      req.onsuccess = () => resolve(Object.values(req.result.entries).map((e) => [e.endedAt, e.stepIndex, e.verdict]));
      req.onerror = () => reject(req.error);
    }));
    assert.deepEqual(afterScores, [[beginnerTrace.endedAt, 1, 'wrong']]);

    assert.deepEqual(errors, []);
    assert.deepEqual(refused, [], 'no request left the test origin');
    console.log(`next-move readout (${engine}): Intermediate move ${step + 1} ranked ${want.rank} of ${want.candidateCount}`
      + ` equals Node (fit on ${model.games} games, ${model.positions} moves); first click and Beginner`
      + ` (${beginner.positions} moves) states; a rating saves and shows after reload; a replayed game's rating stays its own under High scores; no page errors`);
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
