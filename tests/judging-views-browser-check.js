'use strict';
// Views of a board's history opened while a finished game is still being
// judged (docs/product/results.md), in a fresh profile on the test origin:
// the worker's judgment of each win is held back until released. High
// scores opened before the first win is judged says "No wins yet" and
// shows that win once it is; an old game opened from High scores while the
// next win is judged is ranked again with that win once it is, also when
// the judgment returns before the old game's own restore does, which then
// still installs the old game's motion stats.
//
//   node tests/judging-views-browser-check.js <playwright-core> <chromium|firefox> <browser executable>
const assert = require('node:assert/strict');

const [playwrightPath, engine, executablePath] = process.argv.slice(2);
if (!['chromium', 'firefox'].includes(engine) || !executablePath) {
  throw new Error('usage: node tests/judging-views-browser-check.js <playwright-core> <chromium|firefox> <browser executable>');
}
const ORIGIN = 'http://127.0.0.1:8099/';

(async () => {
  const browser = await require(playwrightPath)[engine].launch({ executablePath, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1680, height: 1000 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.stack));
    const ready = () => page.waitForFunction(() => typeof preferenceUIReady !== 'undefined' && preferenceUIReady
      && !document.documentElement.classList.contains('game-booting'), null, { timeout: 20000 });
    await page.goto(ORIGIN);
    await ready();
    await page.evaluate(() => updateSettings({ difficulty: 'beginner', guardianAngel: false }));
    await page.reload();
    await ready();
    // Each finished game's judgment waits in heldJudgments until released,
    // and while holdRestores is set, each old game's restore reply waits in
    // heldRestores: the restore itself reaches the worker in order, ahead of
    // the old game's later requests, as in play.
    await page.evaluate(() => {
      const judge = analysisTask;
      window.heldJudgments = [];
      window.heldRestores = [];
      window.holdRestores = false;
      analysisTask = (lane, kind, payload) => (kind === 'finished-game'
        ? new Promise((resolve) => heldJudgments.push(resolve)).then(() => judge(lane, kind, payload))
        : kind === 'restore-trace' && holdRestores
          ? judge(lane, kind, payload).then((reply) => new Promise((resolve) => heldRestores.push(() => resolve(reply))))
          : judge(lane, kind, payload));
    });

    // A Beginner win with the mouse, left waiting for its judgment.
    const winHeld = async () => {
      await page.locator('#face-button').click();
      const press = async (index, button = 'left') => {
        const [x, y] = await page.evaluate((i) => {
          const r = cellElements[i].getBoundingClientRect();
          return [r.left + r.width / 2, r.top + r.height / 2];
        }, index);
        await page.mouse.click(x, y, { button });
      };
      await press(40);
      await press(await page.evaluate(() => cells.findIndex((c) => c.mine)), 'right');
      for (let next = 0; next !== -1;) {
        next = await page.evaluate(() => (gameState === 'playing' ? cells.findIndex((c) => !c.mine && !c.revealed) : -1));
        if (next !== -1) await press(next);
      }
      assert.equal(await page.evaluate(() => gameState), 'won');
      await page.waitForFunction(() => heldJudgments.length === 1);
      return page.evaluate(() => duringGameSourceId);
    };
    const release = async (endedAt) => {
      await page.evaluate(() => heldJudgments.shift()());
      await page.waitForFunction((ended) => (history[modeKey()] || []).some((r) => r.endedAt === ended)
        && document.querySelector('[aria-busy="true"]') === null, endedAt, { timeout: 30000 });
    };
    const summary = () => page.evaluate(() => document.getElementById('result-summary').textContent.replace(/\s+/g, ' ').trim());
    // The shown game's lifetime table, drawn, holds `rows` wins.
    const lifetimeHolds = (rows) => page.waitForFunction((count) => {
      const table = [...document.querySelectorAll('#result-ranks .rank-list')]
        .find((list) => list.querySelector('h4')?.textContent === 'lifetime');
      return table !== undefined && table.querySelectorAll('.rank-row').length === count
        && document.querySelector('[aria-busy="true"]') === null;
    }, rows, { timeout: 30000 });

    // High scores opened before the first win is judged.
    const firstWin = await winHeld();
    await page.locator('#see-scores-btn').click();
    assert.match(await summary(), /No wins yet/, 'nothing is judged yet');
    await release(firstWin);
    await page.waitForFunction((ended) => renderedResult !== null && renderedResult.record.endedAt === ended
      && renderedResult.options.historyView === true, firstWin, { timeout: 30000 });
    assert.match(await summary(), /Latest win/, 'High scores shows the win once it is judged');

    // An old game opened from High scores while the next win is judged.
    const secondWin = await winHeld();
    await page.locator('#see-scores-btn').click();
    await page.waitForFunction((ended) => renderedResult !== null && renderedResult.record.endedAt === ended
      && document.querySelector('[aria-busy="true"]') === null, firstWin, { timeout: 30000 });
    await page.evaluate(() => [...document.querySelectorAll('#result-ranks .rank-list.opens-list')]
      .find((list) => list.querySelector('h4').textContent === 'lifetime').click());
    await page.waitForFunction(() => document.getElementById('score-list').open);
    await page.evaluate((ended) => {
      const at = scoreListShown.rows.findIndex((row) => row.record.endedAt === ended);
      document.querySelectorAll('#score-list-scroll tbody tr')[at].click();
    }, firstWin);
    await page.waitForFunction((ended) => !document.getElementById('score-list').open && settings.resultView === 'review'
      && renderedResult.record.endedAt === ended, firstWin, { timeout: 30000 });
    await lifetimeHolds(1);
    await release(secondWin);
    await lifetimeHolds(2);
    assert.equal(await page.evaluate(() => renderedResult.record.endedAt), firstWin, 'the old game stays shown');
    assert.match(await summary(), /Old game/);

    // The same while the old game's restore is still out when the judgment
    // returns: the judged win redraws the old game first, and the restore,
    // returning after, installs its motion stats and draws it with them.
    const thirdWin = await winHeld();
    await page.locator('#see-scores-btn').click();
    await page.waitForFunction((ended) => renderedResult !== null && renderedResult.record.endedAt === ended
      && document.querySelector('[aria-busy="true"]') === null, secondWin, { timeout: 30000 });
    await page.evaluate(() => [...document.querySelectorAll('#result-ranks .rank-list.opens-list')]
      .find((list) => list.querySelector('h4').textContent === 'lifetime').click());
    await page.waitForFunction(() => document.getElementById('score-list').open);
    await page.evaluate(() => { holdRestores = true; });
    await page.evaluate((ended) => {
      const at = scoreListShown.rows.findIndex((row) => row.record.endedAt === ended);
      document.querySelectorAll('#score-list-scroll tbody tr')[at].click();
    }, secondWin);
    await page.waitForFunction(() => heldRestores.length === 1, null, { timeout: 30000 });
    await release(thirdWin);
    await page.evaluate(() => { holdRestores = false; heldRestores.shift()(); });
    await page.waitForFunction((ended) => finalMotion !== null && finalMotion.gameId === ended, secondWin, { timeout: 30000 });
    await lifetimeHolds(3);
    assert.equal(await page.evaluate(() => renderedResult.record.endedAt), secondWin, 'the old game stays shown');

    assert.deepEqual(errors, []);
    console.log(`judging views (${engine}): High scores and an old game opened during judgment are drawn again with the judged win, `
      + 'also when the judgment returns before the old game\u2019s restore, which still installs its motion stats');
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
