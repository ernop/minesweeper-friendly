'use strict';
// Two-player LAN Co-op browser verification on http://127.0.0.1:8099/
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
const { createCoopServer, discoverLanUrls } = require('../coop-server.js');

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

async function ensureCoop8099() {
  const { server } = createCoopServer({ bind: '127.0.0.1', port: 8099 });
  const started = await new Promise((resolve, reject) => {
    server.once('error', (err) => {
      if (err.code === 'EADDRINUSE') resolve(false);
      else reject(err);
    });
    server.listen(8099, '127.0.0.1', () => resolve(true));
  });
  return started ? server : null;
}

(async () => {
  const own8099 = await ensureCoop8099();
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
      await page.goto(`http://127.0.0.1:${staticPort}/`);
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

    // 2. Two-player real co-op flow on http://127.0.0.1:8099/
    const ctx1 = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const ctx2 = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const p1 = await ctx1.newPage();
    const p2 = await ctx2.newPage();
    const errors1 = [];
    const errors2 = [];
    p1.on('pageerror', (e) => errors1.push(e.message));
    p2.on('pageerror', (e) => errors2.push(e.message));

    await p1.goto('http://127.0.0.1:8099/');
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
    await p2.goto(`http://127.0.0.1:8099/?coop=${code}`);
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
    assert.equal(await p2.locator('#result-stats').innerText().then((t) => t.includes('Bob')), true);
    assert.equal(await p1.locator('#result-ranks .coop-row-latest').count(), 1);

    // Start second game, disable Guardian Angel, and trigger a real loss
    await p1.click('#coop-ga-btn');
    await p1.waitForFunction(() => coopRoom.guardianAngel === false && gameState === 'ready');
    await p2.waitForFunction(() => coopRoom.guardianAngel === false && gameState === 'ready');
    await p1.locator('#board .cell').first().click();
    await p1.waitForFunction(() => gameState !== 'ready');
    for (let step = 0; step < 30; step++) {
      const state = await p1.evaluate(() => gameState);
      if (state === 'lost') break;
      if (state === 'won') {
        await p1.locator('#face-button').click();
        await p1.waitForFunction(() => gameState === 'ready');
        await p1.locator('#board .cell').first().click();
        await p1.waitForFunction(() => gameState !== 'ready');
        continue;
      }
      const nextTarget = await p2.evaluate(() => {
        const covered = [];
        for (let i = 0; i < cells.length; i++) if (!cells[i].revealed && !cells[i].flagged) covered.push(i);
        const view = {
          width: config.width, height: config.height, mines: config.mines,
          revealed: cells.map((c) => c.revealed),
          adjacent: cells.map((c) => c.adjacent),
        };
        const res = Solver.classifyCells(view, covered);
        const mineIdx = res.kinds.findIndex((k) => k === 'mine');
        if (mineIdx >= 0) return covered[mineIdx];
        const unkIdx = res.kinds.findIndex((k) => k === 'unknown');
        return unkIdx >= 0 ? covered[unkIdx] : covered[0];
      });
      await p2.locator('#board .cell').nth(nextTarget).click();
      await p1.waitForFunction((idx) => cells[idx].revealed || gameState !== 'playing', nextTarget);
      await p2.waitForFunction((idx) => cells[idx].revealed || gameState !== 'playing', nextTarget);
    }
    assert.equal(await p1.evaluate(() => gameState), 'lost');
    assert.equal(await p2.evaluate(() => gameState), 'lost');
    assert.equal(await p1.locator('#board .cell.mine-hit').count() >= 1, true);
    assert.equal(await p2.locator('#result-summary').innerText().then((t) => t.startsWith('Team loss')), true);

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

      await pLan.goto(lanUrl);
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

      await pLan2.goto(lanUrl);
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

      await pLan.goto(`${lanUrl}settings.html`);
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

    // 4. Main-page Open games list, live solo handoff, persistent private toggle, and host kick on http://127.0.0.1:8099/
    {
      const ctx1 = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
      const ctx2 = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
      const ctx3 = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
      const p1 = await ctx1.newPage();
      const p2 = await ctx2.newPage();
      const p3 = await ctx3.newPage();
      const errs = [];
      for (const p of [p1, p2, p3]) p.on('pageerror', (e) => errs.push(e.message));

      await p1.goto('http://127.0.0.1:8099/');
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
      await p2.goto('http://127.0.0.1:8099/');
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
      await p3.goto('http://127.0.0.1:8099/');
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
      await p3Direct.goto(`http://127.0.0.1:8099/?coop=${soloSnap.code}`);
      await p3Direct.waitForFunction(() => document.getElementById('coop-lobby').innerText.includes('turned off others joining'));
      await ctx3Direct.close();

      // Player 1 kicks Player 2 -> Player 2 returns to solo mode with visible kick notice
      await p1.locator('#coop-roster .coop-kick-btn').click();
      await p1.waitForFunction(() => coopInRoom() && coopRoom.players.length === 1);
      await p2.waitForFunction(() => !coopActive() && !coopInRoom()
        && document.getElementById('coop-main-notice').innerText.includes('You were removed from the room by the host.'));

      // Leave room & reload Player 1 at '/' -> Allow others to join stays off (private) persistently
      await p1.click('#coop-leave-btn');
      await p1.waitForFunction(() => !coopActive() && !coopInRoom());
      await p1.goto('http://127.0.0.1:8099/');
      await p1.waitForFunction(() => typeof preferenceUIReady !== 'undefined' && preferenceUIReady
        && document.getElementById('coop-live-rooms').hidden === false);
      assert.equal(await p1.evaluate(() => settings.coopAllowJoin), false);
      assert.equal(await p1.locator('#coop-solo-allow-join-btn').innerText().then((t) => t.includes('off')), true);
      assert.equal(await p3.evaluate(() => coopLiveRooms.some((r) => r.hostName === 'HostA')), false);

      // Toggling back on restores HostA in Open games
      await p1.click('#coop-solo-allow-join-btn');
      await p3.waitForFunction(() => coopLiveRooms.some((r) => r.hostName === 'HostA'));

      assert.deepEqual(errs, []);
      await ctx1.close();
      await ctx2.close();
      await ctx3.close();
      console.log('Public main-page Open games, live handoff, privacy toggle, and kick verified');
    }
  } finally {
    await browser.close();
    await new Promise((resolve) => lanSrv.close(resolve));
    await new Promise((resolve) => staticSrv.close(resolve));
    if (own8099) await new Promise((resolve) => own8099.close(resolve));
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
