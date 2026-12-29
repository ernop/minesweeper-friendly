'use strict';
// Two-player LAN Co-op browser verification on the test origin
// plus static-hosting unavailability check.
// Usage: node tests/coop-browser-check.js PLAYWRIGHT_CORE_DIR EXECUTABLE [chromium|firefox]

const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const playwright = require(process.argv[2]);
const executablePath = process.argv[3];
const browserName = process.argv[4]
  || (path.basename(executablePath).toLowerCase().includes('firefox') ? 'firefox' : 'chromium');
const { COOP_PROTOCOL_VERSION, createCoopServer, discoverLanUrls } = require('../coop-server.js');
const { TEST_PORT, TEST_ORIGIN: ORIGIN, assertServesCheckout, gotoStored } = require('./test-origin.js');

const ROOT = path.resolve(__dirname, '..');

function startStaticFallbackServer() {
  const mime = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.json': 'application/json; charset=utf-8',
  };
  const srv = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    if (pathname.startsWith('/api/')) {
      res.writeHead(404, { 'Content-Type': 'text/html' });
      res.end('<html><body>404 Not Found</body></html>');
      return;
    }
    const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const full = path.join(ROOT, rel);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': mime[path.extname(full)] || 'application/octet-stream' });
    fs.createReadStream(full).pipe(res);
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve(srv)));
}

// The check serves the test port itself, or uses a co-op server already
// there once it sends this checkout's files. The static test server
// (python3 -m http.server, docs/implementation/verification.md) has no co-op
// API, and the co-op steps would time out far from the cause, so it is
// refused up front.
async function ensureCoopOnTestPort() {
  // Sequential test sections all connect from 127.0.0.1 inside EMPTY_ROOM_TTL_MS.
  const { server } = createCoopServer({ bind: '127.0.0.1', port: TEST_PORT, limits: { maxRoomsPerIp: 16 } });
  const started = await new Promise((resolve, reject) => {
    server.once('error', (err) => {
      if (err.code === 'EADDRINUSE') resolve(false);
      else reject(err);
    });
    server.listen(TEST_PORT, '127.0.0.1', () => resolve(true));
  });
  if (started) return server;
  const status = await new Promise((resolve, reject) => {
    http.get(ORIGIN + 'api/coop/info', (res) => {
      res.resume();
      resolve(res.statusCode);
    }).on('error', reject);
  });
  if (status !== 200) {
    throw new Error(ORIGIN + ' is served without the co-op API (GET /api/coop/info gave ' + status
      + '), as by the static test server: stop it, and this check serves the test port with coop-server.js');
  }
  await assertServesCheckout();
  return null;
}

(async () => {
  const ownServer = await ensureCoopOnTestPort();
  const staticSrv = await startStaticFallbackServer();
  const staticPort = staticSrv.address().port;
  const { server: lanSrv } = createCoopServer({ bind: '0.0.0.0', port: 0 });
  await new Promise((resolve) => lanSrv.listen(0, '0.0.0.0', resolve));
  const lanUrl = discoverLanUrls(lanSrv.address().port, '0.0.0.0').find((u) => !u.includes('127.0.0.1'));
  assert(lanUrl, 'expected a non-loopback LAN URL for plain-HTTP non-secure context check');
  const browser = await playwright[browserName].launch({
    executablePath,
    headless: true,
    ...(browserName === 'chromium' ? { args: ['--no-sandbox'] } : {}),
  });

  try {
    // 1. Static server (no co-op API): clean inline recovery + zero pageerrors
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await gotoStored(page, `http://127.0.0.1:${staticPort}/`);
      await page.waitForFunction(() => typeof preferenceUIReady !== 'undefined' && preferenceUIReady);
      await page.selectOption('#play-mode-select', 'coop');
      await page.waitForFunction(() => document.getElementById('coop-lobby').innerText.includes('node coop-server.js'));
      assert.equal(await page.locator('#coop-lobby').innerText().then((t) => t.includes('Co-op requires a Minesweeper co-op server')), true);
      assert.equal(await page.locator('#coop-live-rooms').isVisible(), false);
      await page.locator('#coop-lobby button', { hasText: 'Back to Normal' }).click();
      await page.waitForFunction(() => settings.playMode === 'standard' && document.getElementById('game-frame').hidden === false);
      await page.locator('#board .cell').first().click();
      assert(await page.evaluate(() => revealedCount > 0));
      assert.deepEqual(errors, []);
      await ctx.close();
      console.log('Static-hosting unavailable recovery verified');
    }

    // 1b. A co-op server of another protocol version: wherever the player
    // is (main page, lobby, a room's board), the reason stays on screen with
    // Reload page, and the page sends nothing to a server that has not said
    // hello.
    {
      const pageNewer = 'This page is newer than the co-op server, which is still being updated. Reload the page in a minute.';
      const serverNewer = 'The co-op server was updated. Reload the page to play co-op.';
      const errors = [];
      const ready = async (page) => {
        page.on('pageerror', (e) => errors.push(e.message));
        await gotoStored(page, ORIGIN);
        await page.waitForFunction(() => typeof preferenceUIReady !== 'undefined' && preferenceUIReady);
      };
      const mainNotice = (page) => page.waitForFunction(() => {
        const n = document.getElementById('coop-mismatch-notice');
        return n !== null && n.closest('#coop-live-rooms').hidden === false ? n.innerText.replace(/\s+/g, ' ') : false;
      }).then((h) => h.jsonValue());

      // An older server's info: main page, then lobby, then back.
      const ctxA = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const a = await ctxA.newPage();
      await a.route('**/api/coop/info', (route) => route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ ok: true, protocol: COOP_PROTOCOL_VERSION - 1, rooms: [], lanUrls: [] }) }));
      await ready(a);
      assert.equal(await mainNotice(a), pageNewer + ' Reload page');
      await a.selectOption('#play-mode-select', 'coop');
      await a.waitForFunction(() => document.getElementById('coop-lobby').dataset.mode === 'mismatch');
      assert.equal(await a.locator('#coop-lobby').innerText().then((t) => t.includes(pageNewer)), true);
      assert.equal(await a.locator('#coop-lobby button', { hasText: 'Reload page' }).isVisible(), true);
      await a.locator('#coop-lobby button', { hasText: 'Back to Normal' }).click();
      await a.waitForFunction(() => settings.playMode === 'standard' && document.getElementById('game-frame').hidden === false);
      assert.equal(await mainNotice(a), pageNewer + ' Reload page');
      await ctxA.close();

      // A server older than the version check (no hello; rooms first): the
      // solo page publishes nothing.
      const ctxB = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const bPage = await ctxB.newPage();
      const toOldServer = [];
      await bPage.routeWebSocket(/\/api\/coop\/ws/, (ws) => {
        ws.onMessage((m) => toOldServer.push(m));
        ws.send(JSON.stringify({ type: 'rooms', rooms: [] }));
      });
      await ready(bPage);
      assert.equal(await mainNotice(bPage), pageNewer + ' Reload page');
      assert.deepEqual(toOldServer, [], 'nothing sent to a server that never said hello');
      // An info reply requested before the mismatch arrives after it: it is
      // dropped, so the reason stays.
      let releaseInfo;
      const infoHeld = new Promise((resolve) => { releaseInfo = resolve; });
      await bPage.route('**/api/coop/info', async (route) => {
        await infoHeld;
        await route.fulfill({ status: 200, contentType: 'application/json',
          body: JSON.stringify({ ok: true, protocol: COOP_PROTOCOL_VERSION, rooms: [], lanUrls: [] }) });
      });
      await bPage.evaluate(() => { window.lateInfoReply = coopFetchInfo(); });
      await bPage.evaluate(() => coopEnterMismatch(COOP_MISMATCH_PAGE_NEWER));
      releaseInfo();
      assert.equal(await bPage.evaluate(() => window.lateInfoReply), false);
      assert.equal(await bPage.evaluate(() => coopServerState), 'mismatch');
      assert.equal(await mainNotice(bPage), pageNewer + ' Reload page');
      await ctxB.close();

      // In a room when the server is replaced by a newer one: Reconnect
      // reaches it, and the board's status line keeps the reason.
      const ctxC = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const c = await ctxC.newPage();
      await ready(c);
      await c.selectOption('#play-mode-select', 'coop');
      await c.waitForSelector('#coop-create-btn');
      await c.click('#coop-create-btn');
      await c.waitForFunction(() => coopInRoom());
      const toNewServer = [];
      await c.routeWebSocket(/\/api\/coop\/ws/, (ws) => {
        ws.onMessage((m) => toNewServer.push(m));
        ws.send(JSON.stringify({ type: 'error', code: 'protocol_mismatch', message: serverNewer, protocol: COOP_PROTOCOL_VERSION + 1 }));
      });
      await c.evaluate(() => coopSocket.close());
      await c.locator('#coop-live-status button', { hasText: 'Reconnect' }).click();
      await c.waitForFunction(() => coopServerState === 'mismatch');
      assert.equal(await c.locator('#coop-live-status').innerText().then((t) => t.replace(/\s+/g, ' ')), serverNewer + ' Reload page');
      assert.equal(await c.locator('#coop-live-status button', { hasText: 'Reconnect' }).count(), 0);
      assert.deepEqual(toNewServer, [], 'the rejoin waits for hello, so nothing reached the newer server');
      await ctxC.close();
      assert.deepEqual(errors, []);
      console.log('Co-op server version mismatch recovery verified (main page, lobby, room board)');
    }

    // 1c. Connection recovery on the page. A lobby socket that fails or
    // drops says so with Reconnect, and a create it could not send is not
    // kept; leaving Co-op while a create is unanswered cancels it, and the
    // late reply does not pull the page back; a board whose rejoin the server
    // refuses sends nothing while it waits, then returns to the lobby with
    // the reason. Its own server keeps the rooms it leaves behind (an empty
    // room lasts a minute) off the test port's per-network room limit.
    {
      const { server: recoverySrv } = createCoopServer({ bind: '127.0.0.1', port: 0 });
      await new Promise((resolve) => recoverySrv.listen(0, '127.0.0.1', resolve));
      const recoveryUrl = `http://127.0.0.1:${recoverySrv.address().port}/`;
      const errors = [];
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const page = await ctx.newPage();
      page.on('pageerror', (e) => errors.push(e.message));
      let mode = 'refuse';
      let pageSide = null;
      let held = null;
      const fromPage = [];
      let onRecord = () => {};
      const record = (list, m) => {
        list.push(JSON.parse(m).type);
        onRecord();
      };
      const heldTypes = [];
      // Resolves once the given message type is on the list; fails with
      // `why` if it does not come.
      const recorded = (list, type, why) => new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(why)), 5000);
        const check = () => {
          if (!list.includes(type)) return;
          clearTimeout(timer);
          onRecord = () => {};
          resolve();
        };
        onRecord = check;
        check();
      });
      await page.routeWebSocket(/\/api\/coop\/ws/, (ws) => {
        pageSide = ws;
        if (mode === 'refuse') {
          ws.close();
          return;
        }
        if (mode === 'mock') {
          ws.onMessage((m) => record(fromPage, m));
          ws.send(JSON.stringify({ type: 'hello', protocol: COOP_PROTOCOL_VERSION }));
          return;
        }
        const server = ws.connectToServer();
        ws.onMessage((m) => {
          record(fromPage, m);
          server.send(m);
        });
        server.onMessage((m) => {
          if (held === null) {
            ws.send(m);
            return;
          }
          held.push(m);
          record(heldTypes, m);
        });
      });
      await gotoStored(page, recoveryUrl);
      await page.waitForFunction(() => typeof preferenceUIReady !== 'undefined' && preferenceUIReady);
      const lobbyConnection = () => page.waitForFunction(() => {
        const n = document.getElementById('coop-lobby-connection');
        return n !== null && !document.getElementById('coop-lobby').hidden
          ? n.innerText.replace(/\s+/g, ' ').trim() : false;
      }, null, { timeout: 5000 }).then((h) => h.jsonValue());
      const connected = () => page.waitForFunction(
        () => coopSocketConnected && document.getElementById('coop-lobby-connection') === null, null, { timeout: 5000 });

      await page.selectOption('#play-mode-select', 'coop');
      assert.equal(await lobbyConnection(), 'Could not connect to the co-op server. Reconnect');
      await page.click('#coop-create-btn');
      assert.equal(await lobbyConnection(), 'Could not connect to the co-op server. Reconnect');
      assert.equal(await page.evaluate(() => coopPendingAction), null, 'the create that could not be sent is dropped');
      mode = 'proxy';
      await page.locator('#coop-lobby-connection button', { hasText: 'Reconnect' }).click();
      await connected();
      await page.evaluate(() => coopSocket.close());
      assert.equal(await lobbyConnection(), 'Lost the connection to the co-op server. Reconnect');
      await page.locator('#coop-lobby-connection button', { hasText: 'Reconnect' }).click();
      await connected();

      held = [];
      await page.click('#coop-create-btn');
      await recorded(heldTypes, 'room-state', 'the server never answered the create');
      await page.selectOption('#play-mode-select', 'standard');
      await recorded(heldTypes, 'left', 'leaving Co-op with the create unanswered sent no leave');
      assert(fromPage.indexOf('leave') > fromPage.lastIndexOf('create'), 'the leave follows the create');
      await page.evaluate(() => {
        const handle = coopSocket.onmessage;
        window.coopCheckLeftHandled = new Promise((resolve) => {
          coopSocket.onmessage = (event) => {
            handle(event);
            if (JSON.parse(event.data).type === 'left') resolve();
          };
        });
      });
      for (const m of held) pageSide.send(m);
      held = null;
      await page.evaluate(() => window.coopCheckLeftHandled);
      assert.equal(await page.evaluate(() => settings.playMode), 'standard', 'the late room-state did not pull the page back');
      assert.equal(await page.locator('#game-frame').isVisible(), true);

      await page.selectOption('#play-mode-select', 'coop');
      await page.waitForSelector('#coop-create-btn');
      await page.click('#coop-create-btn');
      await page.waitForFunction(() => coopInRoom());
      const roomCode = await page.evaluate(() => coopRoom.code);
      mode = 'mock';
      fromPage.length = 0;
      await page.evaluate(() => coopSocket.close());
      await page.locator('#coop-live-status button', { hasText: 'Reconnect' }).click();
      await recorded(fromPage, 'join', 'Reconnect sent no join');
      assert.equal(await page.locator('#coop-live-status').innerText(), `Rejoining ${roomCode}…`);
      await page.evaluate(() => {
        window.coopCheckSent = [];
        const sock = coopSocket;
        const send = sock.send.bind(sock);
        sock.send = (data) => {
          window.coopCheckSent.push(JSON.parse(data).type);
          send(data);
        };
      });
      await page.locator('#board .cell').first().click();
      assert.deepEqual(await page.evaluate(() => window.coopCheckSent), [], 'no move is sent before the seat is confirmed');
      pageSide.send(JSON.stringify({ type: 'error', code: 'room_not_found', message: 'That room is no longer open.' }));
      await page.waitForFunction(() => !coopViewingBoard() && document.getElementById('coop-lobby-status') !== null,
        null, { timeout: 5000 });
      assert.equal(await page.locator('#coop-lobby-status').innerText(), `Could not rejoin ${roomCode}: That room is no longer open.`);
      await ctx.close();
      await new Promise((resolve) => recoverySrv.close(resolve));
      assert.deepEqual(errors, []);
      console.log('Co-op connection recovery verified (lobby failure, cancelled create, refused rejoin)');
    }

    // 2. Two-player real co-op flow on the test origin
    const ctx1 = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const ctx2 = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const p1 = await ctx1.newPage();
    const p2 = await ctx2.newPage();
    const errors1 = [];
    const errors2 = [];
    p1.on('pageerror', (e) => errors1.push(e.message));
    p2.on('pageerror', (e) => errors2.push(e.message));

    await gotoStored(p1, ORIGIN);
    await p1.waitForFunction(() => typeof preferenceUIReady !== 'undefined' && preferenceUIReady);
    assert.equal(await p1.evaluate(() => settings.playMode), 'standard');
    await p1.selectOption('#play-mode-select', 'coop');
    await p1.waitForSelector('#coop-create-btn');
    await p1.fill('#coop-name-input', 'Alice');
    await p1.click('#coop-create-btn');
    await p1.waitForFunction(() => coopInRoom() && document.querySelectorAll('#board .cell').length === 81);

    const code = await p1.evaluate(() => coopRoom.code);
    assert.match(code, /^[A-Z2-9]{4}$/);
    assert.equal(await p1.evaluate(() => new URLSearchParams(location.search).get('coop')), code);

    // Switch room to Custom 8x2 with 1 mine
    await p1.click('[data-difficulty="custom"]');
    await p1.fill('#custom-width', '8');
    await p1.fill('#custom-height', '2');
    await p1.fill('#custom-mines', '1');
    await p1.click('#custom-form button[type="submit"]');
    await p1.waitForFunction(() => document.querySelectorAll('#board .cell').length === 16);

    // Player 2 joins directly via ?coop=CODE link
    await gotoStored(p2, `${ORIGIN}?coop=${code}`);
    await p2.waitForFunction(() => typeof preferenceUIReady !== 'undefined' && preferenceUIReady && coopInRoom());
    await p2.waitForFunction(() => document.querySelectorAll('#board .cell').length === 16);
    await p1.waitForFunction(() => document.querySelectorAll('#coop-roster .coop-player-chip').length === 2);
    await p2.waitForFunction(() => document.querySelectorAll('#coop-roster .coop-player-chip').length === 2);

    // Live cursor sync from p1 to p2
    const b1 = await p1.locator('#board').boundingBox();
    await p1.mouse.move(b1.x + 30, b1.y + 15);
    await p2.waitForFunction(() => {
      const cur = document.querySelector('#coop-cursors .coop-cursor');
      return cur !== null && !cur.hidden && cur.innerText.includes('Alice');
    });

    // Typing name in #coop-inroom-name on p2 preserves focus across teammate click on p1
    await p2.focus('#coop-inroom-name');
    await p2.fill('#coop-inroom-name', '');
    await p2.type('#coop-inroom-name', 'Bo');
    await p1.evaluate(() => {
      window.__cell0Classes = [cellElements[0].className];
      const obs = new MutationObserver(() => {
        window.__cell0Classes.push(cellElements[0].className);
      });
      obs.observe(cellElements[0], { attributes: true, attributeFilter: ['class'] });
      window.__cell0Observer = obs;
    });
    await p1.locator('#board .cell').first().click();
    await p1.waitForFunction(() => cells[0].revealed);
    const cell0Trace = await p1.evaluate(() => {
      window.__cell0Observer.disconnect();
      return window.__cell0Classes;
    });
    assert.equal(cell0Trace[1], 'cell pressed', 'mouse down flattens cell 0');
    assert(cell0Trace.at(-1).startsWith('cell revealed'), 'cell 0 reveals from pressed state');
    assert(!cell0Trace.slice(1).includes('cell hidden'),
      'releasing mouse button must not bounce cell back to hidden bevel: ' + JSON.stringify(cell0Trace));
    await p2.waitForFunction(() => revealedCount > 0 && gameState === 'playing');
    const focusedId = await p2.evaluate(() => document.activeElement && document.activeElement.id);
    assert.equal(focusedId, 'coop-inroom-name', 'name input must keep focus when teammate opens cells');
    await p2.type('#coop-inroom-name', 'b');
    await p2.keyboard.press('Enter');
    await p1.waitForFunction(() => document.getElementById('coop-roster').innerText.includes('Bob'));

    // Live current-game table appears during active play with Clears and placeholder 3BV
    await p1.waitForFunction(() => {
      const liveBlock = document.getElementById('coop-live-game-block');
      return liveBlock !== null && liveBlock.innerText.includes('Clears') && liveBlock.innerText.includes('Alice');
    });

    // Right-click flag on p2 appears on p1 without an owner corner badge
    const hiddenCell = await p2.evaluate(() => cells.findIndex((c) => !c.revealed && !c.flagged));
    assert(hiddenCell >= 0);
    await p2.locator('#board .cell').nth(hiddenCell).click({ button: 'right' });
    await p1.waitForFunction((idx) => {
      const el = document.querySelectorAll('#board .cell')[idx];
      return cells[idx].flagged && !el.classList.contains('coop-flag-owned');
    }, hiddenCell);
    await p2.locator('#board .cell').nth(hiddenCell).click({ button: 'right' });
    await p1.waitForFunction((idx) => !cells[idx].flagged, hiddenCell);

    // Mid-game Space requires two presses
    await p1.keyboard.press('Space');
    await p1.waitForFunction(() => document.getElementById('coop-live-status').innerText.includes('Press again to restart for everyone'));
    assert.equal(await p1.evaluate(() => gameState), 'playing');

    // Play current 8x2/1 game (Guardian Angel is on) to a win across both players
    for (let step = 0; step < 30; step++) {
      const state = await p1.evaluate(() => gameState);
      if (state === 'won') break;
      if (state === 'lost') {
        await p1.locator('#face-button').click();
        await p1.waitForFunction(() => gameState === 'ready');
        await p2.waitForFunction(() => gameState === 'ready');
        await p1.locator('#board .cell').first().click();
        await p1.waitForFunction(() => gameState === 'playing' || gameState === 'won');
        continue;
      }
      const nextTarget = await p1.evaluate(() => {
        const covered = [];
        for (let i = 0; i < cells.length; i++) if (!cells[i].revealed && !cells[i].flagged) covered.push(i);
        if (covered.length === 0) return -1;
        const view = {
          width: config.width, height: config.height, mines: config.mines,
          revealed: cells.map((c) => c.revealed),
          adjacent: cells.map((c) => c.adjacent),
        };
        const res = Solver.classifyCells(view, covered);
        const safeIdx = res.kinds.findIndex((k) => k === 'safe');
        if (safeIdx >= 0) return covered[safeIdx];
        const unkIdx = res.kinds.findIndex((k) => k === 'unknown');
        if (unkIdx >= 0) return covered[unkIdx];
        return -1;
      });
      if (nextTarget < 0) break;
      const actor = step % 2 === 0 ? p1 : p2;
      const seqBefore = await actor.evaluate(() => coopRoom.board.seq);
      await actor.locator('#board .cell').nth(nextTarget).click();
      await p1.waitForFunction((prev) => coopRoom.board.seq > prev || gameState !== 'playing', seqBefore);
      await p2.waitForFunction((prev) => coopRoom.board.seq > prev || gameState !== 'playing', seqBefore);
    }

    assert.equal(await p1.evaluate(() => gameState), 'won');
    assert.equal(await p2.evaluate(() => gameState), 'won');
    // Unflagged mines stay covered on a win (no mine SVGs or mine-hit cells shown)
    assert.equal(await p1.locator('#board .cell.mine-hit').count(), 0);
    assert.equal(await p1.locator('#result-summary').innerText().then((t) => t.startsWith('Team win')), true);
    assert.equal(await p2.locator('#result-stats').innerText().then((t) =>
      t.includes('Bob') && t.includes('3BV') && t.includes('Session total')), true);
    assert.equal(await p1.evaluate(() => {
      const s = coopRoom.board.summary;
      return s.players.reduce((a, p) => a + p.bv3, 0) === s.bv3
        && coopRoom.sessionTotals.reduce((a, p) => a + p.bv3, 0) === s.bv3;
    }), true);
    assert.equal(await p1.locator('#result-ranks .coop-row-latest').count(), 1);

    // Start second game with 2 mines and Guardian Angel off, then verify timed lockout & simultaneous wipe
    await p1.click('#coop-ga-btn');
    await p1.waitForFunction(() => coopRoom.guardianAngel === false && gameState === 'ready');
    await p1.click('[data-difficulty="custom"]');
    await p1.fill('#custom-width', '8');
    await p1.fill('#custom-height', '2');
    await p1.fill('#custom-mines', '2');
    await p1.click('#custom-form button[type="submit"]');
    await p1.waitForFunction(() => config.mines === 2 && gameState === 'ready');
    await p2.waitForFunction(() => config.mines === 2 && gameState === 'ready');

    let verifiedLockoutAndLoss = false;
    for (let round = 0; round < 8 && !verifiedLockoutAndLoss; round++) {
      if (await p1.evaluate(() => gameState !== 'ready')) {
        await p1.locator('#face-button').click();
        await p1.waitForFunction(() => gameState === 'ready');
        await p2.waitForFunction(() => gameState === 'ready');
      }
      await p1.locator('#board .cell').first().click();
      await p1.waitForFunction(() => gameState !== 'ready');

      // Step A: p2 clicks mine #1 -> visibly exploded & locked, mine counter decrements, p2 locked out while p1 continues
      for (let step = 0; step < 25; step++) {
        const st = await p1.evaluate(() => ({ state: gameState, exploded: coopExplodedCount }));
        if (st.state !== 'playing' || st.exploded >= 1) break;
        const target = await p2.evaluate(() => {
          const covered = [];
          for (let i = 0; i < cells.length; i++) if (!cells[i].revealed && !cells[i].flagged && !cells[i].exploded) covered.push(i);
          if (covered.length === 0) return -1;
          const view = {
            width: config.width, height: config.height, mines: config.mines,
            revealed: cells.map((c) => c.revealed),
            adjacent: cells.map((c) => c.adjacent),
            knownMines: cells.map((c) => c.exploded),
          };
          const res = Solver.classifyCells(view, covered);
          const mineIdx = res.kinds.findIndex((k) => k === 'mine');
          if (mineIdx >= 0) return covered[mineIdx];
          const unkIdx = res.kinds.findIndex((k) => k === 'unknown');
          return unkIdx >= 0 ? covered[unkIdx] : covered[0];
        });
        if (target < 0) break;
        const seqBefore = await p2.evaluate(() => coopRoom.board.seq);
        await p2.locator('#board .cell').nth(target).click();
        await p1.waitForFunction((prev) => coopRoom.board.seq > prev || gameState !== 'playing', seqBefore);
        await p2.waitForFunction((prev) => coopRoom.board.seq > prev || gameState !== 'playing', seqBefore);
      }

      const afterFirstHit = await p1.evaluate(() => ({ state: gameState, exploded: coopExplodedCount }));
      if (afterFirstHit.state !== 'playing' || afterFirstHit.exploded !== 1) continue;

      assert.equal(await p1.locator('#board .cell.mine-hit').count(), 1);
      assert.equal(await p2.locator('#board .cell.mine-hit').count(), 1);
      assert.equal(await p1.evaluate(() => document.getElementById('mine-counter').dataset.value), '1');
      assert.equal(await p2.evaluate(() => document.getElementById('mine-counter').dataset.value), '1');
      await p2.waitForFunction(() => document.getElementById('board').classList.contains('coop-board-locked')
        && document.querySelector('#coop-roster .coop-player-chip.coop-self').classList.contains('coop-player-locked'));

      const hiddenForLockedP2 = await p2.evaluate(() => cells.findIndex((c) => !c.revealed && !c.flagged && !c.exploded));
      if (hiddenForLockedP2 >= 0) {
        const seqLockedBefore = await p2.evaluate(() => coopRoom.board.seq);
        await p2.locator('#board .cell').nth(hiddenForLockedP2).click();
        assert.equal(await p2.evaluate(() => coopRoom.board.seq), seqLockedBefore);
      }

      // Step B: while p2 is locked out, p1 hits mine #2 -> simultaneous wipe Team loss
      for (let step = 0; step < 25; step++) {
        if (await p1.evaluate(() => gameState !== 'playing')) break;
        const target = await p1.evaluate(() => {
          const covered = [];
          for (let i = 0; i < cells.length; i++) if (!cells[i].revealed && !cells[i].flagged && !cells[i].exploded) covered.push(i);
          if (covered.length === 0) return -1;
          const view = {
            width: config.width, height: config.height, mines: config.mines,
            revealed: cells.map((c) => c.revealed),
            adjacent: cells.map((c) => c.adjacent),
            knownMines: cells.map((c) => c.exploded),
          };
          const res = Solver.classifyCells(view, covered);
          const mineIdx = res.kinds.findIndex((k) => k === 'mine');
          if (mineIdx >= 0) return covered[mineIdx];
          const unkIdx = res.kinds.findIndex((k) => k === 'unknown');
          return unkIdx >= 0 ? covered[unkIdx] : covered[0];
        });
        if (target < 0) break;
        const seqBefore = await p1.evaluate(() => coopRoom.board.seq);
        await p1.locator('#board .cell').nth(target).click();
        await p1.waitForFunction((prev) => coopRoom.board.seq > prev || gameState !== 'playing', seqBefore);
        await p2.waitForFunction((prev) => coopRoom.board.seq > prev || gameState !== 'playing', seqBefore);
      }

      if (await p1.evaluate(() => gameState === 'lost')) {
        verifiedLockoutAndLoss = true;
      }
    }
    assert.equal(verifiedLockoutAndLoss, true, 'expected timed lockout followed by simultaneous-wipe loss');
    assert.equal(await p1.evaluate(() => gameState), 'lost');
    assert.equal(await p2.evaluate(() => gameState), 'lost');
    assert.equal(await p1.locator('#board .cell.mine-hit').count(), 2);
    assert.equal(await p2.locator('#result-summary').innerText().then((t) => t.startsWith('Team loss')), true);
    assert.equal(await p1.locator('#result-stats').innerText().then((t) => t.includes('Mine hits') && t.includes('2')), true);

    // Verify cumulative Session total table and clickable past-game breakdown in Room session
    const sessionCheck = await p1.evaluate(() => {
      const count = coopRoom.history.length;
      const sumSessionBv3 = coopRoom.sessionTotals.reduce((a, p) => a + p.bv3, 0);
      const sumHistorySolvedBv3 = coopRoom.history.reduce((a, g) => a + g.solvedBv3, 0);
      return {
        count,
        firstGameNum: coopRoom.history[0].gameNumber,
        text: document.getElementById('result-stats').innerText,
        sumSessionBv3,
        sumHistorySolvedBv3,
        team: coopRoom.sessionTeam,
        historyTeam: {
          wins: coopRoom.history.filter((g) => g.outcome === 'win').length,
          losses: coopRoom.history.filter((g) => g.outcome === 'loss').length,
          totalTimeMs: coopRoom.history.reduce((a, g) => a + g.timeMs, 0),
        },
      };
    });
    assert(sessionCheck.count >= 2);
    assert.equal(sessionCheck.sumSessionBv3, sessionCheck.sumHistorySolvedBv3);
    // Below the history cap the room's own counts equal the history's.
    assert.deepEqual(sessionCheck.team, sessionCheck.historyTeam);
    assert.equal(sessionCheck.text.includes(`Session total (${sessionCheck.count} games)`), true);

    await p1.locator(`#result-ranks tr[data-game-number="${sessionCheck.firstGameNum}"]`).click();
    await p1.waitForFunction((num) => {
      const b = document.getElementById('coop-inspect-banner');
      return b !== null && b.innerText.includes(`Game #${num}`);
    }, sessionCheck.firstGameNum);
    assert.equal(await p1.locator('#result-summary').innerText().then((t) => t.startsWith(`Game #${sessionCheck.firstGameNum}`)), true);
    await p1.click('#coop-inspect-back-btn');
    await p1.waitForFunction(() => document.getElementById('coop-inspect-banner') === null);
    assert.equal(await p1.locator('#result-summary').innerText().then((t) => t.startsWith('Team loss')), true);

    // Leaving room returns p1 to lobby cleanly and promotes p2 to host
    await p1.click('#coop-leave-btn');
    await p1.waitForFunction(() => !coopInRoom() && document.getElementById('coop-lobby').hidden === false);
    assert.equal(await p1.evaluate(() => new URLSearchParams(location.search).get('coop')), null);
    await p2.waitForFunction(() => coopRoom.players.length === 1 && coopRoom.hostId === coopRoom.selfId);

    assert.deepEqual(errors1, []);
    assert.deepEqual(errors2, []);
    await ctx1.close();
    await ctx2.close();
    console.log('coop-browser-check: two-player co-op flow passed');

    // 3. Real plain-HTTP LAN IP origin: auto-enters LAN Co-op + auto-joins single room without secure context
    {
      const ctxLan = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const pLan = await ctxLan.newPage();
      const errorsLan = [];
      pLan.on('pageerror', (e) => errorsLan.push(e.message));

      await gotoStored(pLan, lanUrl);
      await pLan.waitForFunction(() => !document.documentElement.classList.contains('game-booting')
        && typeof preferenceUIReady !== 'undefined' && preferenceUIReady);
      await pLan.waitForSelector('#coop-create-btn');
      const secState = await pLan.evaluate(() => ({
        playMode: settings.playMode,
        isSecureContext: window.isSecureContext,
        hasStorage: typeof navigator.storage !== 'undefined',
        hasErrorBar: document.querySelector('.page-errors') !== null
          && document.querySelector('.page-errors').hidden === false,
      }));
      assert.equal(secState.playMode, 'coop');
      assert.equal(secState.isSecureContext, false);
      assert.equal(secState.hasStorage, false);
      assert.equal(secState.hasErrorBar, false);

      await pLan.click('#export-btn');
      await pLan.waitForFunction(() => document.getElementById('export-file').hidden === false
        && document.getElementById('backup-status').textContent.includes('export ready to download'));

      await pLan.click('#coop-create-btn');
      await pLan.waitForFunction(() => coopInRoom() && document.querySelectorAll('#board .cell').length === 81);
      const lanCode = await pLan.evaluate(() => coopRoom.code);
      await pLan.locator('#board .cell').first().click();
      await pLan.waitForFunction(() => revealedCount > 0);

      // Second LAN visitor opening bare LAN URL auto-enters co-op and auto-joins the single open room
      const ctxLan2 = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const pLan2 = await ctxLan2.newPage();
      const errorsLan2 = [];
      pLan2.on('pageerror', (e) => errorsLan2.push(e.message));

      await gotoStored(pLan2, lanUrl);
      await pLan2.waitForFunction((expectedCode) => typeof preferenceUIReady !== 'undefined'
        && preferenceUIReady
        && coopInRoom()
        && coopRoom.code === expectedCode
        && coopRoom.players.length === 2, lanCode);
      await pLan2.click('#coop-leave-btn');
      await pLan2.waitForFunction(() => !coopInRoom() && document.getElementById('coop-lobby').hidden === false);
      await pLan2.waitForSelector('#coop-create-btn');
      await pLan2.selectOption('#play-mode-select', 'standard');
      await pLan2.waitForFunction(() => settings.playMode === 'standard' && document.getElementById('game-frame').hidden === false);
      assert.deepEqual(errorsLan2, []);
      await ctxLan2.close();

      await gotoStored(pLan, `${lanUrl}settings.html`);
      await pLan.waitForFunction(() => {
        const el = document.getElementById('archive-status-text');
        return el !== null && el.textContent.trim().length > 0;
      });
      assert.equal(await pLan.evaluate(() => {
        const bar = document.querySelector('.page-errors');
        return bar !== null && bar.hidden === false;
      }), false);
      assert.deepEqual(errorsLan, []);
      await ctxLan.close();
      console.log('LAN plain-HTTP non-secure context and auto-coop verified');
    }

    // 4. Main-page Open games list, live solo handoff, persistent private toggle, and host kick on the test origin
    {
      const ctx1 = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
      const ctx2 = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
      const ctx3 = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
      const p1 = await ctx1.newPage();
      const p2 = await ctx2.newPage();
      const p3 = await ctx3.newPage();
      const errs = [];
      for (const p of [p1, p2, p3]) p.on('pageerror', (e) => errs.push(e.message));

      await gotoStored(p1, ORIGIN);
      await p1.waitForFunction(() => typeof preferenceUIReady !== 'undefined' && preferenceUIReady
        && document.getElementById('coop-live-rooms').hidden === false
        && coopSelfPresenceCode !== null);

      // Player 1 plays solo Beginner: set name, open first square, flag a hidden square
      await p1.fill('#coop-main-name-input', 'HostA');
      await p1.locator('#board .cell').first().click();
      await p1.waitForFunction(() => gameState === 'playing' && revealedCount > 0);
      const hiddenIdx = await p1.evaluate(() => cells.findIndex((c) => !c.revealed && !c.flagged));
      assert(hiddenIdx >= 0);
      await p1.locator('#board .cell').nth(hiddenIdx).click({ button: 'right' });
      const soloSnap = await p1.evaluate((idx) => ({
        revealedCount,
        flaggedAt: cells[idx].flagged,
        code: coopSelfPresenceCode,
      }), hiddenIdx);
      assert(soloSnap.revealedCount > 0);
      assert.equal(soloSnap.flaggedAt, true);

      // Wait for presence state update (Playing)
      await gotoStored(p2, ORIGIN);
      await p2.waitForFunction(() => {
        const text = document.getElementById('coop-live-rooms').innerText;
        return text.includes('HostA') && text.includes('Playing');
      });
      await p2.fill('#coop-main-name-input', 'GuestB');

      // Player 2 clicks Join on Player 1's row -> seamless live handoff
      await p2.locator('#coop-live-rooms tr', { hasText: 'HostA' }).locator('button.coop-live-join-btn').click();
      await p1.waitForFunction(() => coopInRoom() && coopRoom.players.length === 2);
      await p2.waitForFunction(() => coopInRoom() && coopRoom.players.length === 2);

      assert.equal(await p1.locator('#coop-live-status').innerText().then((t) => t.includes('joined your game')), true);
      const p2Synced = await p2.evaluate((idx) => ({
        revealedCount,
        flaggedAt: cells[idx].flagged,
        roomCode: coopRoom.code,
      }), hiddenIdx);
      assert.equal(p2Synced.roomCode, soloSnap.code);
      assert.equal(p2Synced.revealedCount, soloSnap.revealedCount);
      assert.equal(p2Synced.flaggedAt, true);

      // Player 1 turns Allow others to join off -> Player 2 stays in & can act; Player 3 cannot see or join
      await gotoStored(p3, ORIGIN);
      await p3.waitForFunction(() => document.getElementById('coop-live-rooms').hidden === false
        && document.getElementById('coop-live-rooms').innerText.includes('HostA'));
      await p1.click('#coop-allow-join-btn');
      await p1.waitForFunction(() => coopRoom.allowJoin === false
        && document.getElementById('coop-allow-join-btn').innerText.includes('off'));
      await p2.waitForFunction(() => coopRoom.allowJoin === false
        && document.getElementById('coop-allow-join-btn').disabled === true);
      await p3.waitForFunction((code) => !coopLiveRooms.some((r) => r.code === code), soloSnap.code);

      // Guest still in room can flag while locked
      const p2FlagCell = await p2.evaluate(() => cells.findIndex((c) => !c.revealed && !c.flagged));
      assert(p2FlagCell >= 0);
      await p2.locator('#board .cell').nth(p2FlagCell).click({ button: 'right' });
      await p1.waitForFunction((idx) => cells[idx].flagged, p2FlagCell);

      // Third player trying direct ?coop=CODE link is blocked with room_closed
      const ctx3Direct = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const p3Direct = await ctx3Direct.newPage();
      p3Direct.on('pageerror', (e) => errs.push(e.message));
      await gotoStored(p3Direct, `${ORIGIN}?coop=${soloSnap.code}`);
      await p3Direct.waitForFunction(() => document.getElementById('coop-lobby').innerText.includes('turned off others joining'));
      await ctx3Direct.close();

      // Player 1 kicks Player 2 -> Player 2 returns to solo mode with visible kick notice
      await p1.locator('#coop-roster .coop-kick-btn').click();
      await p1.waitForFunction(() => coopInRoom() && coopRoom.players.length === 1);
      await p2.waitForFunction(() => !coopActive() && !coopInRoom()
        && document.getElementById('coop-main-notice').innerText.includes('You were removed from the room by the host.'));

      // Leave room & reload Player 1 at '/' -> Private status stays off persistently
      await p1.click('#coop-leave-btn');
      await p1.waitForFunction(() => !coopActive() && !coopInRoom());
      await gotoStored(p1, ORIGIN);
      await p1.waitForFunction(() => typeof preferenceUIReady !== 'undefined' && preferenceUIReady
        && document.getElementById('coop-live-rooms').hidden === false);
      assert.equal(await p1.evaluate(() => settings.coopStatus), 'private');
      assert.equal(await p1.locator('#coop-status-private-btn').getAttribute('aria-pressed'), 'true');
      assert.equal(await p3.evaluate(() => coopLiveRooms.some((r) => r.hostName === 'HostA')), false);

      // Toggling back to Open restores HostA in Open games
      await p1.click('#coop-status-open-btn');
      assert.equal(await p1.evaluate(() => settings.coopStatus), 'open');
      await p3.waitForFunction(() => coopLiveRooms.some((r) => r.hostName === 'HostA'));

      assert.deepEqual(errs, []);
      await ctx1.close();
      await ctx2.close();
      await ctx3.close();
      console.log('Public main-page Open games, live handoff, privacy status, and kick verified');
    }

    // 4b. Co-op never persists across bare-URL reloads (lobby entry, main-page join + scroll/Zoom, and legacy stored playMode:'coop')
    {
      const ctxHost = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const ctxSolo = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const pHost = await ctxHost.newPage();
      const pSolo = await ctxSolo.newPage();
      const errs = [];
      for (const p of [pHost, pSolo]) p.on('pageerror', (e) => errs.push(e.message));

      // Solo Intermediate -> Play mode: Co-op -> custom room -> scroll + Zoom -> reload bare ORIGIN lands back in solo Intermediate
      await gotoStored(pSolo, ORIGIN);
      await pSolo.waitForFunction(() => typeof preferenceUIReady !== 'undefined' && preferenceUIReady);
      await pSolo.click('[data-difficulty="intermediate"]');
      await pSolo.waitForFunction(() => settings.difficulty === 'intermediate' && settings.playMode === 'standard');

      await pSolo.selectOption('#play-mode-select', 'coop');
      await pSolo.waitForSelector('#coop-create-btn');
      await pSolo.fill('#coop-name-input', 'ReturnSolo');
      await pSolo.click('[data-difficulty="custom"]');
      await pSolo.fill('#custom-width', '8');
      await pSolo.fill('#custom-height', '2');
      await pSolo.fill('#custom-mines', '1');
      await pSolo.click('#custom-form button[type="submit"]');
      await pSolo.click('#coop-create-btn');
      await pSolo.waitForFunction(() => coopInRoom() && document.querySelectorAll('#board .cell').length === 16);
      await pSolo.selectOption('#zoom-select', '32');
      await pSolo.evaluate(() => {
        window.scrollTo(0, 80);
        flushViewPosition();
      });

      await gotoStored(pSolo, ORIGIN);
      await pSolo.waitForFunction(() => typeof preferenceUIReady !== 'undefined' && preferenceUIReady);
      assert.deepEqual(await pSolo.evaluate(() => ({
        playMode: settings.playMode,
        difficulty: settings.difficulty,
        cellSize: settings.cellSize,
        coopName: settings.coopName,
        boardHidden: document.getElementById('game-frame').hidden,
        lobbyHidden: document.getElementById('coop-lobby').hidden,
        state: gameState,
      })), {
        playMode: 'standard',
        difficulty: 'intermediate',
        cellSize: 32,
        coopName: 'ReturnSolo',
        boardHidden: false,
        lobbyHidden: true,
        state: 'ready',
      }, 'reloading bare origin after Co-op lobby/room drops immediately into solo game with personal prefs kept');

      // Join a Beginner room from main-page Open games while on solo Intermediate -> scroll/flush -> reload bare ORIGIN keeps solo Intermediate
      await gotoStored(pHost, ORIGIN);
      await pHost.waitForFunction(() => typeof preferenceUIReady !== 'undefined' && preferenceUIReady
        && coopSelfPresenceCode !== null);
      await pHost.fill('#coop-main-name-input', 'BegHost');
      await pSolo.waitForFunction(() => document.getElementById('coop-live-rooms').innerText.includes('BegHost'));
      await pSolo.locator('#coop-live-rooms tr', { hasText: 'BegHost' }).locator('button.coop-live-join-btn').click();
      await pSolo.waitForFunction(() => coopInRoom() && config.width === 9 && config.height === 9);
      await pSolo.evaluate(() => {
        window.scrollTo(0, 60);
        flushViewPosition();
      });
      await gotoStored(pSolo, ORIGIN);
      await pSolo.waitForFunction(() => typeof preferenceUIReady !== 'undefined' && preferenceUIReady);
      assert.deepEqual(await pSolo.evaluate(() => ({
        playMode: settings.playMode,
        difficulty: settings.difficulty,
        boardHidden: document.getElementById('game-frame').hidden,
        lobbyHidden: document.getElementById('coop-lobby').hidden,
      })), {
        playMode: 'standard',
        difficulty: 'intermediate',
        boardHidden: false,
        lobbyHidden: true,
      }, 'scrolling inside a joined Co-op room never leaks playMode or room size into storage');

      // Legacy IndexedDB row storing playMode:'coop' still boots immediately into a playable solo board
      await pSolo.evaluate(() => new Promise((resolve, reject) => {
        persistSettingsEntries([[['playMode'], 'coop']], resolve, () => reject(new Error('seed failed')));
      }));
      await gotoStored(pSolo, ORIGIN);
      await pSolo.waitForFunction(() => typeof preferenceUIReady !== 'undefined' && preferenceUIReady);
      assert.deepEqual(await pSolo.evaluate(() => ({
        playMode: settings.playMode,
        boardHidden: document.getElementById('game-frame').hidden,
        lobbyHidden: document.getElementById('coop-lobby').hidden,
        state: gameState,
      })), {
        playMode: 'standard',
        boardHidden: false,
        lobbyHidden: true,
        state: 'ready',
      }, 'legacy stored playMode:coop boots immediately into a playable Normal board');

      assert.deepEqual(errs, []);
      await ctxHost.close();
      await ctxSolo.close();
      console.log('Transient Co-op persistence and bare-URL solo startup verified');
    }

    // 5. "I observe" mode, passive solo observation, Invite/Decline/Accept handoff, and non-host invite in room
    {
      const ctxA = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
      const ctxB = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
      const ctxC = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
      const pA = await ctxA.newPage();
      const pB = await ctxB.newPage();
      const pC = await ctxC.newPage();
      const errs = [];
      for (const p of [pA, pB, pC]) p.on('pageerror', (e) => errs.push(e.message));

      await gotoStored(pA, ORIGIN);
      await pA.waitForFunction(() => typeof preferenceUIReady !== 'undefined' && preferenceUIReady
        && document.getElementById('coop-live-rooms').hidden === false
        && coopSelfPresenceCode !== null);
      await pA.fill('#coop-main-name-input', 'SoloPlayerA');
      await pA.locator('#board .cell').first().click();
      await pA.waitForFunction(() => gameState === 'playing' && revealedCount > 0);
      const soloCode = await pA.evaluate(() => coopSelfPresenceCode);

      // pB selects "I observe" -> pB's own board disappears from pA's Open games, and persists across reload
      await gotoStored(pB, ORIGIN);
      await pB.waitForFunction(() => typeof preferenceUIReady !== 'undefined' && preferenceUIReady
        && document.getElementById('coop-live-rooms').hidden === false
        && coopSelfPresenceCode !== null);
      await pB.fill('#coop-main-name-input', 'WatcherB');
      await pB.click('#coop-status-observe-btn');
      await pB.waitForFunction(() => settings.coopStatus === 'observe' && coopSelfPresenceCode === null);
      assert.equal(await pA.evaluate(() => coopLiveRooms.some((r) => r.hostName === 'WatcherB')), false);

      await gotoStored(pB, ORIGIN);
      await pB.waitForFunction(() => typeof preferenceUIReady !== 'undefined' && preferenceUIReady
        && document.getElementById('coop-live-rooms').hidden === false);
      assert.equal(await pB.evaluate(() => settings.coopStatus), 'observe');
      assert.equal(await pB.locator('#coop-status-observe-btn').getAttribute('aria-pressed'), 'true');
      await pB.waitForFunction((code) => coopLiveRooms.some((r) => r.code === code), soloCode);

      // pB clicks Observe -> passive solo observation; pA remains solo
      await pB.locator('#coop-live-rooms tr', { hasText: 'SoloPlayerA' }).locator('button.coop-live-observe-btn').click();
      await pB.waitForFunction((code) => coopObservingSolo()
        && coopSoloWatch.code === code
        && new URLSearchParams(location.search).get('observe') === code, soloCode);
      assert.equal(await pA.evaluate(() => !coopActive() && !coopViewingBoard()), true);
      assert.equal(await pB.locator('#coop-observing-badge').innerText(), 'Observing');
      assert.equal(await pB.locator('#board.coop-board-observing').count(), 1);
      await pA.waitForFunction(() => document.getElementById('coop-solo-observers').hidden === false
        && document.getElementById('coop-solo-observers').innerText.includes('WatcherB'));

      // pA plays further + flags + moves mouse -> pB receives live visible board & cursor while clicks on pB are ignored
      const nextHidden = await pA.evaluate(() => cells.findIndex((c) => !c.revealed && !c.flagged));
      assert(nextHidden >= 0);
      await pA.locator('#board .cell').nth(nextHidden).click({ button: 'right' });
      const bA = await pA.locator('#board').boundingBox();
      await pA.mouse.move(bA.x + 25, bA.y + 18);
      await pB.waitForFunction((idx) => cells[idx].flagged, nextHidden);
      await pB.waitForFunction(() => {
        const cur = document.querySelector('#coop-cursors .coop-cursor');
        return cur !== null && !cur.hidden && cur.innerText.includes('SoloPlayerA');
      });

      const obsClickTarget = await pB.evaluate(() => cells.findIndex((c) => !c.revealed && !c.flagged));
      const beforeObsClick = await pB.evaluate(() => ({ rev: revealedCount, flags: flagsCount }));
      await pB.locator('#board .cell').nth(obsClickTarget).click();
      assert.deepEqual(await pB.evaluate(() => ({ rev: revealedCount, flags: flagsCount })), beforeObsClick);

      // pA clicks Invite -> pB clicks Decline -> pA gets notice and stays solo while pB keeps watching
      await pA.locator('#coop-solo-observers .coop-invite-btn').click();
      await pB.waitForFunction(() => document.getElementById('coop-invite-banner').hidden === false
        && document.getElementById('coop-invite-banner').innerText.includes('SoloPlayerA invited you'));
      await pB.click('#coop-invite-decline-btn');
      await pB.waitForFunction(() => document.getElementById('coop-invite-banner').hidden === true && coopObservingSolo());
      await pA.waitForFunction(() => document.getElementById('coop-main-notice').innerText.includes('declined your invite')
        && !coopActive());

      // pA invites again -> pB clicks Accept -> seamless handoff into co-op room where pB can act
      await pA.locator('#coop-solo-observers .coop-invite-btn:not([disabled])').click();
      await pB.waitForFunction(() => document.getElementById('coop-invite-banner').hidden === false);
      await pB.click('#coop-invite-accept-btn');
      await pA.waitForFunction(() => coopInRoom() && coopRoom.players.length === 2);
      await pB.waitForFunction(() => coopInRoom() && coopRoom.selfRole === 'player' && coopRoom.players.length === 2);

      // pC observes the active co-op room, sees Observing badge; non-host pB invites pC -> pC accepts and joins as player
      await gotoStored(pC, ORIGIN);
      await pC.waitForFunction(() => typeof preferenceUIReady !== 'undefined' && preferenceUIReady
        && document.getElementById('coop-live-rooms').hidden === false);
      await pC.fill('#coop-main-name-input', 'WatcherC');
      await pC.click('#coop-status-observe-btn');
      await pC.waitForFunction((code) => coopLiveRooms.some((r) => r.code === code), soloCode);
      await pC.locator('#coop-live-rooms tr', { hasText: 'SoloPlayerA' }).locator('button.coop-live-observe-btn').click();
      await pC.waitForFunction(() => coopInRoom() && coopRoom.selfRole === 'observer');
      assert.equal(await pC.locator('#coop-observing-badge').innerText(), 'Observing');

      // Observer pC cannot click cells on the room board
      const cBlockedTarget = await pC.evaluate(() => cells.findIndex((c) => !c.revealed && !c.flagged));
      const seqBeforeObsClick = await pC.evaluate(() => coopRoom.board.seq);
      await pC.locator('#board .cell').nth(cBlockedTarget).click();
      assert.equal(await pC.evaluate(() => coopRoom.board.seq), seqBeforeObsClick);

      // Non-host pB clicks Invite on WatcherC -> pC accepts and promotes to player
      await pB.waitForFunction(() => document.querySelector('#coop-roster .coop-observer-chip .coop-invite-btn') !== null);
      await pB.locator('#coop-roster .coop-observer-chip .coop-invite-btn').click();
      await pC.waitForFunction(() => document.getElementById('coop-invite-banner').hidden === false
        && document.getElementById('coop-invite-banner').innerText.includes('WatcherB invited you'));
      await pC.click('#coop-invite-accept-btn');
      await pC.waitForFunction(() => coopInRoom() && coopRoom.selfRole === 'player' && coopRoom.players.length === 3);
      await pA.waitForFunction(() => coopRoom.players.length === 3);

      // Clean exit
      for (const p of [pC, pB, pA]) {
        await p.click('#coop-leave-btn');
        await p.waitForFunction(() => !coopViewingBoard());
      }
      assert.deepEqual(errs, []);
      await ctxA.close();
      await ctxB.close();
      await ctxC.close();
      console.log('I observe, passive solo observation, Invite/Decline/Accept handoff, and room observe/invite verified');
    }

    // 6. Multiple solo tabs in one browser context publish only one Open games row (no doubling)
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const tab1 = await ctx.newPage();
      const errs = [];
      tab1.on('pageerror', (e) => errs.push(e.message));

      await gotoStored(tab1, ORIGIN);
      await tab1.waitForFunction(() => typeof preferenceUIReady !== 'undefined' && preferenceUIReady
        && document.getElementById('coop-live-rooms').hidden === false
        && coopSelfPresenceCode !== null);
      await tab1.fill('#coop-main-name-input', 'ErnieTabs');
      await tab1.waitForFunction(() => coopLiveRooms.length === 1 && coopLiveRooms[0].hostName === 'ErnieTabs');

      // Hidden notice and observer strips must not render as empty boxes
      const hiddenDisplay = await tab1.evaluate(() => ({
        notice: getComputedStyle(document.getElementById('coop-main-notice')).display,
        observers: getComputedStyle(document.getElementById('coop-solo-observers')).display,
      }));
      assert.deepEqual(hiddenDisplay, { notice: 'none', observers: 'none' });

      // Opening a second tab in the same browser claims solo presence and withdraws tab 1
      const tab2 = await ctx.newPage();
      tab2.on('pageerror', (e) => errs.push(e.message));
      await gotoStored(tab2, ORIGIN);
      await tab2.waitForFunction(() => typeof preferenceUIReady !== 'undefined' && preferenceUIReady
        && coopSelfPresenceCode !== null
        && coopLiveRooms.length === 1
        && coopLiveRooms[0].code === coopSelfPresenceCode);
      await tab1.waitForFunction(() => coopSelfPresenceCode === null && coopLiveRooms.length === 1);
      assert.equal(await tab2.locator('#coop-live-rooms tbody tr').count(), 1);
      assert.equal(await tab2.locator('#coop-live-rooms .coop-live-self').innerText(), 'Your game');

      // Focusing tab 1 moves solo presence back to tab 1 (still 1 row total)
      await tab1.bringToFront();
      await tab1.evaluate(() => window.dispatchEvent(new Event('focus')));
      await tab1.waitForFunction(() => coopSelfPresenceCode !== null
        && coopLiveRooms.length === 1
        && coopLiveRooms[0].code === coopSelfPresenceCode);
      await tab2.waitForFunction(() => coopSelfPresenceCode === null && coopLiveRooms.length === 1);
      const tab1Code = await tab1.evaluate(() => coopSelfPresenceCode);

      // Switching status to Private in tab 1 syncs to tab 2 and leaves 0 rows
      await tab1.click('#coop-status-private-btn');
      await tab1.waitForFunction(() => settings.coopStatus === 'private' && coopSelfPresenceCode === null && coopLiveRooms.length === 0);
      await tab2.waitForFunction(() => settings.coopStatus === 'private' && coopLiveRooms.length === 0);

      // Switching back to Open in tab 1 restores 1 row; closing tab 1 hands presence to tab 2
      await tab1.click('#coop-status-open-btn');
      await tab1.waitForFunction(() => coopSelfPresenceCode !== null && coopLiveRooms.length === 1);
      await tab2.waitForFunction(() => settings.coopStatus === 'open' && coopLiveRooms.length === 1);
      await tab1.close();
      await tab2.bringToFront();
      await tab2.waitForFunction((oldCode) => coopSelfPresenceCode !== null
        && coopSelfPresenceCode !== oldCode
        && coopLiveRooms.length === 1
        && coopLiveRooms[0].code === coopSelfPresenceCode, tab1Code);

      assert.deepEqual(errs, []);
      await ctx.close();
      console.log('Multi-tab single solo presence and hidden notice/observer layout verified');
    }
  } finally {
    await browser.close();
    await new Promise((resolve) => lanSrv.close(resolve));
    await new Promise((resolve) => staticSrv.close(resolve));
    if (ownServer) await new Promise((resolve) => ownServer.close(resolve));
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
