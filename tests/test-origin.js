'use strict';
// The test origin for browser checks: the one origin that may hold test
// storage (never the player's 127.0.0.1:8018), and the code it gives the
// pages must be this checkout's. A check either serves this checkout's files
// itself (serveCheckout) or first confirms the server on the test port sends
// them (assertServesCheckout); tests/test-origin-test.js holds every check to
// this.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const TEST_PORT = 8099;
const TEST_ORIGIN = `http://127.0.0.1:${TEST_PORT}/`;
const REPO = path.join(__dirname, '..');

// Every file a page or worker can load, relative to the repo root: what a
// release holds besides VERSION and release.json.
function runtimeFiles() {
  return JSON.parse(fs.readFileSync(path.join(REPO, 'deploy/runtime-files.json'), 'utf8'));
}

// Those and the test fixture pages.
function servedFiles() {
  const fixtures = fs.readdirSync(path.join(REPO, 'tests')).filter((f) => f.endsWith('.html')).map((f) => `tests/${f}`);
  return [...runtimeFiles(), ...fixtures];
}

// A server left running on another checkout would pass or fail the check for
// code that is not this one. A check of a built release, which holds no
// fixture pages, passes runtimeFiles().
async function assertServesCheckout(files = servedFiles()) {
  for (const file of files) {
    let response;
    try {
      response = await fetch(TEST_ORIGIN + file, { cache: 'no-store' });
    } catch (error) {
      throw new Error(`nothing answers at ${TEST_ORIGIN}: serve this checkout there with `
        + `python3 -m http.server ${TEST_PORT} --bind 127.0.0.1 from ${REPO}`, { cause: error });
    }
    assert.equal(response.status, 200, `${TEST_ORIGIN}${file} answers ${response.status}`);
    const served = Buffer.from(await response.arrayBuffer());
    assert.ok(served.equals(fs.readFileSync(path.join(REPO, file))),
      `${TEST_ORIGIN} serves another ${file} than ${REPO}: serve this checkout on port ${TEST_PORT}`);
  }
}

// Fulfills every test-origin request in `context` from this checkout ("/" is
// index.html; `pages` maps a path to { contentType, body } for pages that
// exist only in the check) and refuses every other request, adding its URL
// to `refused`, which the check must find empty.
async function serveCheckout(context, refused, pages = {}) {
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin + '/' !== TEST_ORIGIN) {
      refused.push(url.href);
      return route.abort();
    }
    if (Object.hasOwn(pages, url.pathname)) return route.fulfill(pages[url.pathname]);
    const file = path.join(REPO, decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
    if (!file.startsWith(REPO + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404, body: 'not found' });
    return route.fulfill({ path: file });
  });
}

// Firefox before 157 (firefox-1538) does not route requests made by workers,
// so they would bypass the refusal below unseen.
const FIREFOX_ROUTES_WORKERS = 157;

// Lets the pages and workers of every context `browser` opens from now on
// (browser.newPage opens one too) reach the test origin only: every other
// request, a navigation or a worker's, is refused and its URL added to
// `refused`, which the check must find empty.
async function confineToTestOrigin(browser, refused) {
  const engine = browser.browserType().name();
  const major = Number.parseInt(browser.version(), 10);
  assert.ok(engine !== 'firefox' || major >= FIREFOX_ROUTES_WORKERS,
    `Firefox ${browser.version()} lets worker requests bypass routing: run this check with firefox-1555 or later`);
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (options) => {
    const context = await newContext(options);
    await context.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin + '/' === TEST_ORIGIN) return route.fallback();
      refused.push(url.href);
      return route.abort();
    });
    return context;
  };
}

// updateSettings returns before IndexedDB holds the change, so a reload right
// after it can bring the old value back. saveSettings(onSettled), with
// nothing new to write, settles once the newest save in flight does.
async function settingsStored(page) {
  assert.equal(await page.evaluate(() => new Promise((resolve) => saveSettings(resolve))), true,
    'every settings change is stored');
}

module.exports = { TEST_PORT, TEST_ORIGIN, runtimeFiles, assertServesCheckout, serveCheckout, confineToTestOrigin, settingsStored };
