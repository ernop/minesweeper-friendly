'use strict';
// Chromium and Firefox run exactly the scripts tests/html-scripts-sample.js
// lists as running, so the reader's expectations in html-scripts-test.js
// are what browsers do, not what the reader does.
//
// Usage: node tests/html-scripts-browser-check.js PLAYWRIGHT_CORE_DIR CHROMIUM FIREFOX

const assert = require('assert');
const sample = require('./html-scripts-sample.js');

const [playwrightDir, chromiumPath, firefoxPath] = process.argv.slice(2);
if (!playwrightDir || !chromiumPath || !firefoxPath) {
  throw new Error('usage: node tests/html-scripts-browser-check.js PLAYWRIGHT_CORE_DIR CHROMIUM FIREFOX');
}
const playwright = require(playwrightDir);

(async () => {
  for (const [engine, executablePath] of [['chromium', chromiumPath], ['firefox', firefoxPath]]) {
    const browser = await playwright[engine].launch({
      executablePath,
      headless: true,
      args: engine === 'chromium' ? ['--no-sandbox'] : [],
    });
    try {
      const page = await browser.newPage();
      await page.setContent(sample.html, { waitUntil: 'load' });
      const ran = await page.evaluate(() => window.ran);
      assert.deepStrictEqual(ran.slice().sort(), sample.running.slice().sort(), engine + ' runs the listed scripts');
      for (const fixture of [...sample.separatePages, ...sample.unmodeled]) {
        const fixturePage = await browser.newPage();
        try {
          await fixturePage.setContent(fixture.html, { waitUntil: 'load' });
          const unmodeledRan = await fixturePage.evaluate(() => window.ran);
          assert.deepStrictEqual(unmodeledRan.slice().sort(), fixture.running.slice().sort(),
            engine + ' separate page: ' + fixture.why);
        } finally {
          await fixturePage.close();
        }
      }
    } finally {
      await browser.close();
    }
  }
  console.log('html-scripts browser check: Chromium and Firefox run exactly the ' + sample.running.length
    + ' listed scripts, and run what each of the ' + (sample.separatePages.length + sample.unmodeled.length)
    + ' separate pages lists');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
