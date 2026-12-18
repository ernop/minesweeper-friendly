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

// Those, the test fixture pages, and the scripts those pages add to the game
// page (tests/*-fixture.js; tests/test-origin-test.js checks each script a
// fixture loads is one).
function servedFiles() {
  const fixtures = fs.readdirSync(path.join(REPO, 'tests'))
    .filter((f) => f.endsWith('.html') || f.endsWith('-fixture.js')).map((f) => `tests/${f}`);
  return [...runtimeFiles(), ...fixtures];
}

// A route pattern for files on the test origin only: a pattern such as
// '**/game/main.js?*' also matches the same path on any other origin, whose
// request would then never reach confineToTestOrigin's refusal.
function onTestOrigin(pattern) {
  assert.ok(!pattern.startsWith('/') && !pattern.includes('://'), `${pattern}: give a path below the test origin`);
  return TEST_ORIGIN + pattern;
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
// `refused`, which the check must find empty. A check's own routes run first,
// so they match the test origin only (onTestOrigin) and pass requests on with
// route.fallback(), never route.continue(), which would skip this one.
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

// A settings change (from a control, an import, or updateSettings) returns
// before IndexedDB holds it, so leaving the page right after it can lose it.
// This waits, writing nothing itself, until the newest save the page sent
// has settled (settings-core.js), and requires every change sent to be
// stored. A page without the settings module sends no saves.
async function settingsStored(page) {
  assert.equal(await settingsSettled(page), true, `every settings change ${page.url()} sent is stored`);
}

// Whether every settings change the page sent is stored, once the newest
// save has settled. A settled save's callbacks can send another (an import
// clears its draft), so once they have all run the newest save is looked at
// again. That look is queued ahead of the page's own callbacks, so one that
// throws (a save failing at once stops with storageFailure) cannot keep it
// from happening; the page's error is left to throw.
function settingsSettled(page) {
  return page.evaluate(() => new Promise((resolve) => {
    if (typeof newestSettingsSave === 'undefined') {
      resolve(true);
      return;
    }
    const settleNewest = () => {
      const save = newestSettingsSave;
      if (save === null || save.settled) resolve(settingsUnsaved.size === 0);
      else save.waiters.unshift(() => queueMicrotask(settleNewest));
    };
    settleNewest();
  }));
}

// Every navigation in a check goes through these, so none leaves a page with
// a settings save in flight (tests/test-origin-test.js).
async function gotoStored(page, url, options) {
  await settingsStored(page);
  return page.goto(url, options);
}

async function reloadStored(page, options) {
  await settingsStored(page);
  return page.reload(options);
}

// A navigation the page makes itself (a link, a button, a key, its own
// code): `start` runs once the page's settings saves are stored, and this
// resolves when the page reaches a URL matching `arrival`, or with no
// pattern, when its next document has loaded.
async function navigateStored(page, start, arrival = undefined) {
  await settingsStored(page);
  await Promise.all([arrival === undefined ? page.waitForEvent('load') : page.waitForURL(arrival), start()]);
}

// A check that made a settings save fail on purpose reloads through this, as
// the page's own recovery does: it waits for the saves in flight, and the
// failure must still be there.
async function reloadAfterFailedSave(page, options) {
  assert.equal(await settingsSettled(page), false, `${page.url()} holds no failed settings save`);
  return page.reload(options);
}

module.exports = {
  TEST_PORT, TEST_ORIGIN, runtimeFiles, servedFiles, assertServesCheckout, serveCheckout, onTestOrigin,
  confineToTestOrigin, settingsStored, gotoStored, reloadStored, navigateStored, reloadAfterFailedSave,
};
