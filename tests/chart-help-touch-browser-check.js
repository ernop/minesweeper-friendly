'use strict';
// Chart help buttons (game/charts.js chartHelpButton) under touch, mouse
// and keys: a first tap leaves the help shown and a second puts it away; a
// mouse shows it on hover and its click puts it away; Tab shows it and
// Enter puts it away. Only on the permanent test origin and in an isolated
// profile; the button is the page's own, on a blank spot of the page.
//
// Usage: node tests/chart-help-touch-browser-check.js <playwright-core> chromium|firefox <exe>
const assert = require('node:assert/strict');

const [playwrightPath, engine, executablePath] = process.argv.slice(2);
const { TEST_ORIGIN: ORIGIN, assertServesCheckout, confineToTestOrigin, gotoStored } = require('./test-origin.js');

(async () => {
  await assertServesCheckout();
  const browser = await require(playwrightPath)[engine].launch({ executablePath, headless: true,
    ...(engine === 'chromium' ? { args: ['--no-sandbox'] } : {}) });
  const refused = [];
  await confineToTestOrigin(browser, refused);
  try {
    const open = async (contextOptions) => {
      const page = await (await browser.newContext({ viewport: { width: 900, height: 900 }, ...contextOptions })).newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await gotoStored(page, ORIGIN);
      await page.waitForFunction(() => typeof preferenceUIReady !== 'undefined' && preferenceUIReady);
      await page.evaluate(() => {
        const wrap = chartHelpButton('Wins per day over the last month.');
        wrap.id = 'help-under-test';
        Object.assign(wrap.style, { position: 'fixed', left: '40px', top: '820px', zIndex: '1000' });
        document.body.append(wrap);
      });
      return { page, errors, button: page.locator('#help-under-test button') };
    };
    const shown = (page) => page.evaluate(() => {
      const tip = document.querySelector('.chart-help-tip');
      return tip !== null && !tip.hidden && tip.textContent === 'Wins per day over the last month.';
    });

    {
      const { page, errors, button } = await open({ hasTouch: true, isMobile: engine === 'chromium' });
      await button.tap();
      assert.equal(await shown(page), true, 'a first tap shows the help');
      await button.tap();
      assert.equal(await shown(page), false, 'a second tap puts it away');
      await button.tap();
      assert.equal(await shown(page), true, 'a third tap shows it again');
      assert.deepEqual(errors, []);
    }
    {
      const { page, errors, button } = await open({});
      await button.hover();
      assert.equal(await shown(page), true, 'hover shows the help');
      await button.click();
      assert.equal(await shown(page), false, 'a click on the shown help puts it away');
      await button.click();
      assert.equal(await shown(page), true, 'another click shows it');
      await page.mouse.move(600, 100);
      await page.locator('body').click({ position: { x: 600, y: 100 } });
      assert.equal(await shown(page), false, 'leaving and clicking elsewhere puts it away');
      await button.focus();
      assert.equal(await shown(page), true, 'focus shows the help');
      await page.keyboard.press('Enter');
      assert.equal(await shown(page), false, 'Enter puts it away');
      await page.keyboard.press('Enter');
      assert.equal(await shown(page), true, 'Enter again shows it');
      assert.deepEqual(errors, []);
    }
    assert.deepEqual(refused, []);
    console.log(`chart-help-touch (${engine}): a first tap shows the help, a second puts it away; mouse and keys toggle it`);
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
