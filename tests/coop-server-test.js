'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { Duplex } = require('node:stream');
const {
  COOP_PROTOCOL_VERSION, DEFAULT_LIMITS, MAX_WS_FRAGMENTS, WsConnection,
  createCoopServer, hostIsAllowed, originIsAllowed, clientIpOf, parseCliArgs,
} = require('../coop-server.js');

function httpRequest({ port, method = 'GET', path = '/', headers = {} }) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      method,
      path,
      headers: { Host: `127.0.0.1:${port}`, ...headers },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('error', reject);
    req.end();
  });
}

function buildClientWsFrame(opcode, payloadBuf, fin = true) {
  const mask = crypto.randomBytes(4);
  const len = payloadBuf.length;
  const b0 = (fin ? 0x80 : 0) | opcode;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = b0;
    header[1] = 0x80 | len;
  } else {
    header = Buffer.allocUnsafe(4);
    header[0] = b0;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  }
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) masked[i] = payloadBuf[i] ^ mask[i & 3];
  return Buffer.concat([header, mask, masked]);
}

// protocol: the page's COOP_PROTOCOL_VERSION in the URL; null leaves it out
// (a page from before the version check).
function connectWs(port, { hostHeader, originHeader, protocol = COOP_PROTOCOL_VERSION } = {}) {
  return new Promise((resolve, reject) => {
    let socketClosed = false;
    const socket = net.connect(port, '127.0.0.1');
    const key = crypto.randomBytes(16).toString('base64');
    let rawBuf = Buffer.alloc(0);
    let handshakeDone = false;
    const queue = [];
    const waiters = [];

    const deliver = (msg) => {
      if (waiters.length > 0) {
        const w = waiters.shift();
        w(msg);
      } else {
        queue.push(msg);
      }
    };

    const parseFrames = () => {
      while (rawBuf.length >= 2) {
        const b0 = rawBuf[0];
        const b1 = rawBuf[1];
        const opcode = b0 & 0x0f;
        let len = b1 & 0x7f;
        let offset = 2;
        if (len === 126) {
          if (rawBuf.length < 4) return;
          len = rawBuf.readUInt16BE(2);
          offset = 4;
        } else if (len === 127) {
          if (rawBuf.length < 10) return;
          len = Number(rawBuf.readBigUInt64BE(2));
          offset = 10;
        }
        if (rawBuf.length < offset + len) return;
        const payload = rawBuf.subarray(offset, offset + len);
        rawBuf = rawBuf.subarray(offset + len);
        if (opcode === 0x1) {
          deliver(JSON.parse(payload.toString('utf8')));
        } else if (opcode === 0x8) {
          socket.destroy();
        } else if (opcode === 0x9) {
          socket.write(buildClientWsFrame(0xA, payload));
        }
      }
    };

    socket.on('connect', () => {
      const lines = [
        `GET /api/coop/ws${protocol === null ? '' : `?protocol=${protocol}`} HTTP/1.1`,
        `Host: ${hostHeader || `127.0.0.1:${port}`}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${key}`,
        'Sec-WebSocket-Version: 13',
      ];
      if (originHeader !== undefined) lines.push(`Origin: ${originHeader}`);
      lines.push('', '');
      socket.write(lines.join('\r\n'));
    });

    socket.on('data', (chunk) => {
      rawBuf = Buffer.concat([rawBuf, chunk]);
      if (!handshakeDone) {
        const idx = rawBuf.indexOf('\r\n\r\n');
        if (idx === -1) return;
        const head = rawBuf.subarray(0, idx).toString('utf8');
        rawBuf = rawBuf.subarray(idx + 4);
        handshakeDone = true;
        if (!head.startsWith('HTTP/1.1 101')) {
          socket.destroy();
          reject(new Error('WS handshake rejected: ' + head.split('\r\n')[0]));
          return;
        }
        resolve({
          send: (obj) => socket.write(buildClientWsFrame(0x1, Buffer.from(JSON.stringify(obj), 'utf8'))),
          nextMessage: (predicate = () => true, timeoutMs = 4000) => new Promise((resMsg, rejMsg) => {
            for (let i = 0; i < queue.length; i++) {
              if (predicate(queue[i])) {
                resMsg(queue.splice(i, 1)[0]);
                return;
              }
            }
            const timer = setTimeout(() => rejMsg(new Error('Timed out waiting for WS message')), timeoutMs);
            const waitFn = (msg) => {
              if (predicate(msg)) {
                clearTimeout(timer);
                resMsg(msg);
              } else {
                queue.push(msg);
                waiters.push(waitFn);
              }
            };
            waiters.push(waitFn);
          }),
          // Resolves once the socket is gone, and so no longer counts against
          // the server's per-network limit for the next connection.
          close: () => {
            const gone = socketClosed ? Promise.resolve() : new Promise((done) => socket.once('close', done));
            if (socket.writable) socket.end(buildClientWsFrame(0x8, Buffer.alloc(0)));
            else socket.destroy();
            return gone;
          },
        });
        parseFrames();
      } else {
        parseFrames();
      }
    });

    socket.on('error', (err) => {
      if (!handshakeDone) reject(err);
    });
    socket.on('close', () => { socketClosed = true; });
  });
}

// A socket whose peer never reads: everything written stays queued.
class StalledSocket extends EventEmitter {
  constructor() {
    super();
    this.writable = true;
    this.writableLength = 0;
    this.destroyed = false;
    this.ended = false;
  }
  setNoDelay() {}
  write(buf) {
    this.writableLength += buf.length;
    return false;
  }
  end(buf) {
    if (buf !== undefined) this.write(buf);
    this.ended = true;
    this.writable = false;
  }
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.writable = false;
    // As net.Socket: 'close' follows destroy() asynchronously.
    process.nextTick(() => this.emit('close'));
  }
}

function stalledConnection(limits = DEFAULT_LIMITS) {
  const socket = new StalledSocket();
  const seen = { messages: [], closes: 0, socketCloses: 0 };
  const conn = new WsConnection(socket, {
    limits,
    onMessage: (c, text) => seen.messages.push(text),
    onClose: () => { seen.closes++; },
    onSocketClosed: () => { seen.socketCloses++; },
  });
  return { socket, conn, seen };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Completes the WebSocket handshake and then neither reads frames nor ever
// closes its side: a peer that leaves the server's close half-finished.
function connectSilentWs(port) {
  return new Promise((resolve, reject) => {
    // allowHalfOpen: Node would otherwise answer the server's FIN with its own.
    const socket = net.connect({ port, host: '127.0.0.1', allowHalfOpen: true });
    let head = '';
    const onData = (chunk) => {
      head += chunk.toString('latin1');
      if (!head.includes('\r\n\r\n')) return;
      socket.off('data', onData);
      if (!head.startsWith('HTTP/1.1 101')) reject(new Error('WS handshake rejected: ' + head.split('\r\n')[0]));
      else resolve(socket);
    };
    socket.on('data', onData);
    socket.on('error', reject);
    socket.on('connect', () => socket.write([
      `GET /api/coop/ws?protocol=${COOP_PROTOCOL_VERSION} HTTP/1.1`,
      `Host: 127.0.0.1:${port}`, 'Upgrade: websocket', 'Connection: Upgrade',
      `Sec-WebSocket-Key: ${crypto.randomBytes(16).toString('base64')}`, 'Sec-WebSocket-Version: 13',
      `Origin: http://127.0.0.1:${port}`, '', ''].join('\r\n')));
  });
}

(async () => {
  // An unfinished message is refused at the fragment cap: empty
  // continuation frames add no bytes, so a byte count alone never ends it.
  {
    const { socket, conn, seen } = stalledConnection();
    socket.emit('data', buildClientWsFrame(0x1, Buffer.from('{"type":'), false));
    for (let i = 1; i < MAX_WS_FRAGMENTS; i++) socket.emit('data', buildClientWsFrame(0x0, Buffer.alloc(0), false));
    assert.equal(conn.closed, false, 'a message of the cap\'s frames stays open');
    socket.emit('data', buildClientWsFrame(0x0, Buffer.alloc(0), false));
    assert.equal(conn.closed, true, 'one more fragment closes the connection');
    assert.equal(seen.closes, 1);
    assert.equal(seen.messages.length, 0);
  }
  // A message of the cap's frames still arrives whole.
  {
    const { socket, seen } = stalledConnection();
    socket.emit('data', buildClientWsFrame(0x1, Buffer.from('{"type":'), false));
    for (let i = 2; i < MAX_WS_FRAGMENTS; i++) socket.emit('data', buildClientWsFrame(0x0, Buffer.alloc(0), false));
    socket.emit('data', buildClientWsFrame(0x0, Buffer.from('"x"}'), true));
    assert.deepEqual(seen.messages, ['{"type":"x"}']);
  }
  // A peer that stops reading is cut off once its unsent bytes pass the cap,
  // whatever fills the queue: messages, pings, or pongs to its pings.
  for (const fill of ['messages', 'pongs']) {
    const { socket, conn, seen } = stalledConnection();
    let sends = 0;
    while (!conn.closed && sends < 100000) {
      if (fill === 'messages') conn.sendJson({ type: 'room-state', pad: 'x'.repeat(4000) });
      else socket.emit('data', buildClientWsFrame(0x9, Buffer.alloc(125)));
      sends++;
    }
    assert.equal(conn.closed, true, `${fill}: the stalled socket is closed`);
    assert.equal(socket.destroyed, true, `${fill}: destroyed, not left to drain`);
    // Room cleanup waits for the socket's close event, so a broadcast that
    // overflowed this socket finishes before cleanup broadcasts again.
    assert.equal(seen.closes, 0, `${fill}: no cleanup inside the write`);
    await tick();
    assert.equal(seen.closes, 1);
    assert.equal(seen.socketCloses, 1);
    assert(socket.writableLength > DEFAULT_LIMITS.maxBufferedBytes
      && socket.writableLength <= DEFAULT_LIMITS.maxBufferedBytes + 4100, `${fill}: cut off at the cap`);
    const queued = socket.writableLength;
    conn.sendJson({ type: 'rooms' });
    conn.sendPing();
    assert.equal(socket.writableLength, queued, `${fill}: nothing more is queued`);
  }
  // A write error, even one raised inside the write itself, leaves room
  // cleanup to the socket's close event, which follows every error: cleanup
  // inside the write would broadcast a newer roster before the broadcast in
  // progress sends its older one.
  {
    const { socket, conn, seen } = stalledConnection();
    socket.write = () => {
      socket.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
      socket.destroy();
      return false;
    };
    conn.sendJson({ type: 'players' });
    assert.equal(conn.closed, true, 'the errored connection sends nothing more');
    assert.equal(seen.closes, 0, 'no cleanup inside the write that errored');
    await tick();
    assert.equal(seen.closes, 1, 'cleanup once, at the close event');
    assert.equal(seen.socketCloses, 1);
  }
  // A close the peer never finishes is destroyed at the deadline; until the
  // socket is gone it still counts as open.
  {
    const { socket, conn, seen } = stalledConnection({ ...DEFAULT_LIMITS, closeDeadlineMs: 30 });
    conn.close(1008, 'rate limit exceeded');
    assert.equal(socket.ended, true);
    assert.equal(seen.closes, 1, 'room cleanup at once');
    assert.equal(seen.socketCloses, 0, 'the socket is still open');
    await sleep(60);
    assert.equal(socket.destroyed, true, 'destroyed at the deadline');
    assert.equal(seen.socketCloses, 1);
    assert.equal(seen.closes, 1, 'cleanup ran once');
  }

  // Admission limits count a socket until it is gone: a peer that never
  // finishes the server's close cannot reconnect past the per-network limit.
  {
    const { server: limited } = createCoopServer({
      bind: '127.0.0.1', port: 0, limits: { maxClientsPerIp: 2, closeDeadlineMs: 400 },
    });
    await new Promise((resolve) => limited.listen(0, '127.0.0.1', resolve));
    const limitedPort = limited.address().port;
    const silent = await connectSilentWs(limitedPort);
    const second = await connectWs(limitedPort, { originHeader: `http://127.0.0.1:${limitedPort}` });
    // An unmasked frame is a protocol error: the server closes, the peer never does.
    silent.write(Buffer.from([0x81, 0x00]));
    await sleep(50);
    await assert.rejects(() => connectWs(limitedPort, { originHeader: `http://127.0.0.1:${limitedPort}` }), /429/,
      'a half-closed socket still counts against its network');
    await sleep(450);
    const third = await connectWs(limitedPort, { originHeader: `http://127.0.0.1:${limitedPort}` });
    assert.equal((await third.nextMessage()).type, 'hello', 'admitted once the stalled socket is destroyed');
    await third.close();
    await second.close();
    silent.destroy();
    await new Promise((resolve) => limited.close(resolve));
  }

  // A refused upgrade is not held open: its socket is destroyed once its
  // reply is sent, so a peer that never sends its FIN cannot keep refused
  // sockets beside its admitted ones, and one that resets its refused socket
  // does not take the server down with an unhandled error.
  {
    const { server: refusing } = createCoopServer({
      bind: '127.0.0.1', port: 0, limits: { maxClientsPerIp: 2 },
    });
    await new Promise((resolve) => refusing.listen(0, '127.0.0.1', resolve));
    const refusingPort = refusing.address().port;
    const connections = () => new Promise((resolve, reject) => refusing.getConnections((error, count) => (error ? reject(error) : resolve(count))));
    const refusedRequest = 'GET /not-coop HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n';
    const openRefused = async () => {
      const raw = net.connect({ port: refusingPort, host: '127.0.0.1', allowHalfOpen: true });
      raw.reply = '';
      raw.on('error', () => {});
      raw.on('data', (chunk) => { raw.reply += chunk.toString('latin1'); });
      await new Promise((resolve) => raw.on('connect', resolve));
      raw.write(refusedRequest);
      return raw;
    };
    // Two admitted sockets fill this network's limit; refused ones never add to them.
    const admittedPair = [await connectWs(refusingPort, { originHeader: `http://127.0.0.1:${refusingPort}` }),
      await connectWs(refusingPort, { originHeader: `http://127.0.0.1:${refusingPort}` })];
    const held = [];
    for (let i = 0; i < 4; i++) held.push(await openRefused());
    await sleep(100);
    assert.equal(await connections(), 2, 'refused sockets whose peers never close are gone once refused');
    assert(held.every((raw) => raw.reply.startsWith('HTTP/1.1 404 Not Found')), 'each refusal still got its reply');
    for (const client of admittedPair) await client.close();
    const reset = await openRefused();
    reset.resetAndDestroy();
    await sleep(100);
    const after = await connectWs(refusingPort, { originHeader: `http://127.0.0.1:${refusingPort}` });
    assert.equal((await after.nextMessage()).type, 'hello', 'the server still serves after a refused socket was reset');
    await after.close();
    for (const raw of held) raw.destroy();
    await new Promise((resolve) => refusing.close(resolve));
  }

  // A refusal whose reply cannot be sent (queued behind output the peer
  // never reads, so 'finish' never comes) is cut off at the close deadline,
  // as an admitted socket's close frame is.
  {
    const { server: refusing } = createCoopServer({
      bind: '127.0.0.1', port: 0, limits: { closeDeadlineMs: 50 },
    });
    const stuck = new Duplex({ read() {}, write() {} });
    stuck.remoteAddress = '127.0.0.1';
    refusing.emit('upgrade', { url: '/not-coop', method: 'GET', headers: { host: '127.0.0.1' }, socket: stuck }, stuck);
    await sleep(20);
    assert.equal(stuck.destroyed, false, 'a refusal waits for its reply before the deadline');
    await sleep(80);
    assert.equal(stuck.destroyed, true, 'a refusal whose reply never flushes is destroyed at the close deadline');
  }

  // Guard unit assertions
  assert.equal(hostIsAllowed('127.0.0.1:8018'), true);
  assert.equal(hostIsAllowed('localhost:8018'), true);
  assert.equal(hostIsAllowed('[::1]:8018'), true);
  assert.equal(hostIsAllowed('192.168.1.27:8018'), true);
  assert.equal(hostIsAllowed('10.0.0.5:8018'), true);
  assert.equal(hostIsAllowed('172.16.4.2:8018'), true);
  assert.equal(hostIsAllowed('172.32.0.1:8018'), false);
  assert.equal(hostIsAllowed('8.8.8.8:8018'), false);
  assert.equal(hostIsAllowed('rebind-check.invalid:8018'), false);
  assert.equal(originIsAllowed('http://192.168.1.27:8018'), true);
  assert.equal(originIsAllowed('https://evil.example'), false);
  assert.equal(hostIsAllowed('minesweeper-friendly.fuseki.net', ['minesweeper-friendly.fuseki.net']), true);
  assert.equal(originIsAllowed('https://minesweeper-friendly.fuseki.net', ['minesweeper-friendly.fuseki.net']), true);
  assert.equal(originIsAllowed('https://other.fuseki.net', ['minesweeper-friendly.fuseki.net']), false);

  // Proxy IP validation + CLI parsing
  assert.equal(clientIpOf({ socket: { remoteAddress: '::ffff:127.0.0.1' }, headers: { 'x-real-ip': '203.0.113.9' } }, true), '203.0.113.9');
  assert.equal(clientIpOf({ socket: { remoteAddress: '198.51.100.2' }, headers: { 'x-real-ip': '203.0.113.9' } }, true), '198.51.100.2');
  assert.equal(clientIpOf({ socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-real-ip': 'not-an-ip' } }, true), '127.0.0.1');
  const parsedCli = parseCliArgs([
    '--bind', '127.0.0.1',
    '--port', '8705',
    '--api-only',
    '--trust-proxy',
    '--public-host', 'minesweeper-friendly.fuseki.net',
    '--public-origin', 'https://minesweeper-friendly.fuseki.net/',
  ]);
  assert.equal(parsedCli.port, 8705);
  assert.equal(parsedCli.apiOnly, true);
  assert.equal(parsedCli.trustProxy, true);
  assert.equal(parsedCli.publicOrigin, 'https://minesweeper-friendly.fuseki.net');
  assert.deepEqual(parsedCli.publicHosts, ['minesweeper-friendly.fuseki.net']);

  const { server, manager } = createCoopServer({ bind: '127.0.0.1', port: 0 });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  try {
    // Static files + security headers + Host guard
    const idx = await httpRequest({ port, path: '/' });
    assert.equal(idx.status, 200);
    assert.match(idx.headers['content-type'], /text\/html/);
    assert.equal(idx.headers['cache-control'], 'no-cache');
    assert.equal(idx.headers['x-content-type-options'], 'nosniff');

    const jsRes = await httpRequest({ port, path: '/game/coop.js?v=test' });
    assert.equal(jsRes.status, 200);
    assert.match(jsRes.headers['content-type'], /application\/javascript/);

    const rebind = await httpRequest({ port, path: '/', headers: { Host: `rebind-check.invalid:${port}` } });
    assert.equal(rebind.status, 403);

    const badOriginPost = await httpRequest({
      port,
      method: 'POST',
      path: '/api/coop/info',
      headers: { Origin: 'https://attacker.example' },
    });
    assert.equal(badOriginPost.status, 403);

    for (const badPath of ['/.git/HEAD', '/..%2fpackage.json', '/missing-file.js']) {
      const r = await httpRequest({ port, path: badPath });
      assert.equal(r.status, 404);
    }

    const infoEmpty = await httpRequest({ port, path: '/api/coop/info' });
    assert.equal(infoEmpty.status, 200);
    const infoJson = JSON.parse(infoEmpty.body);
    assert.equal(infoJson.ok, true);
    assert.deepEqual(infoJson.rooms, []);

    // The page and the server name one protocol version. A page of this
    // version gets hello first; a page of another version is told which side
    // to update, again on each command, and gets no room traffic.
    const pageSource = fs.readFileSync(path.join(__dirname, '..', 'game', 'coop.js'), 'utf8');
    assert.equal(Number(/^const COOP_PROTOCOL_VERSION = (\d+);$/m.exec(pageSource)[1]), COOP_PROTOCOL_VERSION,
      'game/coop.js and coop-server.js name the same protocol version');
    assert.equal(infoJson.protocol, COOP_PROTOCOL_VERSION);
    const current = await connectWs(port, { originHeader: `http://127.0.0.1:${port}` });
    assert.equal((await current.nextMessage()).type, 'hello');
    assert.equal((await current.nextMessage()).type, 'rooms');
    await current.close();
    for (const [protocol, text] of [[null, 'The co-op server was updated. Reload the page to play co-op.'],
      [COOP_PROTOCOL_VERSION - 1, 'The co-op server was updated. Reload the page to play co-op.'],
      [COOP_PROTOCOL_VERSION + 1, 'This page is newer than the co-op server, which is still being updated. Reload the page in a minute.']]) {
      const stale = await connectWs(port, { originHeader: `http://127.0.0.1:${port}`, protocol });
      const expected = { type: 'error', code: 'protocol_mismatch', message: text, protocol: COOP_PROTOCOL_VERSION };
      assert.deepEqual(await stale.nextMessage(), expected, `protocol ${protocol}`);
      stale.send({ type: 'create', name: 'Stale', config: { width: 9, height: 9, mines: 10 } });
      assert.deepEqual(await stale.nextMessage(), expected, `protocol ${protocol}: a command gets the reason again`);
      stale.send({ type: 'cursor', col: 1, row: 1, inside: true });
      stale.send({ type: 'join', code: 'ABCD', name: 'Stale' });
      assert.deepEqual(await stale.nextMessage(), expected, `protocol ${protocol}: cursor moves get no reply`);
      await stale.close();
    }
    assert.deepEqual(JSON.parse((await httpRequest({ port, path: '/api/coop/info' })).body).rooms, [],
      'pages of another version created no room');

    // WebSocket Upgrade rejects foreign Host / Origin
    await assert.rejects(() => connectWs(port, { hostHeader: `rebind-check.invalid:${port}` }), /403/);
    await assert.rejects(() => connectWs(port, { originHeader: 'https://evil.example' }), /403/);

    // Two-player WebSocket session
    const c1 = await connectWs(port, { originHeader: `http://127.0.0.1:${port}` });
    const c2 = await connectWs(port, { originHeader: `http://192.168.1.27:${port}` });

    c1.send({ type: 'create', name: 'Alice', config: { width: 8, height: 2, mines: 1 }, guardianAngel: false });
    const s1 = await c1.nextMessage((m) => m.type === 'room-state');
    const code = s1.room.code;
    assert.equal(s1.room.players.length, 1);
    assert.equal(s1.room.players[0].name, 'Alice');

    // Open rooms endpoint lists the room
    const infoWithRoom = JSON.parse((await httpRequest({ port, path: '/api/coop/info' })).body);
    assert.equal(infoWithRoom.rooms.length, 1);
    assert.equal(infoWithRoom.rooms[0].code, code);

    c2.send({ type: 'join', code, name: 'Bob' });
    const s2 = await c2.nextMessage((m) => m.type === 'room-state');
    const p1Notice = await c1.nextMessage((m) => m.type === 'players');
    assert.equal(s2.room.players.length, 2);
    assert.equal(p1Notice.players.length, 2);

    // Cursor relay goes to peer, not sender
    c1.send({ type: 'cursor', col: 3.5, row: 1.2, inside: true });
    const cursorMsg = await c2.nextMessage((m) => m.type === 'cursor');
    assert.equal(cursorMsg.name, 'Alice');
    assert.equal(cursorMsg.col, 3.5);
    assert.equal(cursorMsg.inside, true);

    // Simultaneous start: c1 opens 0, c2 sends lagging reveal on 15 with seenSeq 0
    c1.send({ type: 'reveal', index: 0, seenSeq: 0, gameNumber: 1 });
    const p1Open = await c1.nextMessage((m) => m.type === 'patch');
    const p2Open = await c2.nextMessage((m) => m.type === 'patch');
    assert.equal(p1Open.seq, 1);
    assert.equal(p2Open.seq, 1);

    c2.send({ type: 'reveal', index: 15, seenSeq: 0, gameNumber: 1 });
    const noopMsg = await c2.nextMessage((m) => m.type === 'noop');
    assert.equal(noopMsg.reason, 'stale-start');

    // Finish winning the 8x2/1 game using known server room mines
    const room = manager.getRoom(code);
    for (let i = 0; i < 16; i++) {
      if (room.board.mines[i] || room.board.revealed[i]) continue;
      c2.send({ type: 'reveal', index: i, seenSeq: room.board.seq, gameNumber: room.board.gameNumber });
      const patch = await c2.nextMessage((m) => m.type === 'patch');
      const peerPatch = await c1.nextMessage((m) => m.type === 'patch' && m.seq === patch.seq);
      if (patch.finish !== null) {
        assert.equal(patch.finish.summary.solvedBv3, patch.finish.summary.bv3);
        const sumBv3 = patch.finish.summary.players.reduce((a, p) => a + p.bv3, 0);
        assert.equal(sumBv3, patch.finish.summary.bv3);
        assert.equal(Array.isArray(patch.sessionTotals), true);
        assert.equal(Array.isArray(peerPatch.sessionTotals), true);
        const sessSum = patch.sessionTotals.reduce((a, p) => a + p.bv3, 0);
        assert.equal(sessSum, patch.finish.summary.bv3);
        assert.equal(patch.sessionTotals.every((p) => p.wins === 1 && p.gamesPlayed === 1), true);
      }
    }
    assert.equal(room.board.state, 'won');
    assert.equal(room.history.length, 1);
    assert.equal(room.history[0].outcome, 'win');

    await c1.close();
    const leftMsg = await c2.nextMessage((m) => m.type === 'players' && m.event === 'left');
    assert.equal(leftMsg.players.length, 1);
    assert.equal(leftMsg.hostId, s2.room.selfId);
    await c2.close();

    // Solo presence -> live `rooms` broadcast -> seamless `handoff-request`/`handoff-state` -> lock & kick
    {
      const h1 = await connectWs(port, { originHeader: `http://127.0.0.1:${port}` });
      await h1.nextMessage((m) => m.type === 'rooms');
      const g2 = await connectWs(port, { originHeader: `http://127.0.0.1:${port}` });
      await g2.nextMessage((m) => m.type === 'rooms');

      h1.send({
        type: 'presence',
        active: true,
        name: 'SoloHost',
        config: { width: 8, height: 2, mines: 1 },
        generator: { id: 'uniform', params: {} },
        guardianAngel: true,
        state: 'playing',
      });
      const ack = await h1.nextMessage((m) => m.type === 'presence-ack');
      assert.match(ack.code, /^[A-Z2-9]{4}$/);
      const roomsBroadcast = await g2.nextMessage(
        (m) => m.type === 'rooms' && m.rooms.some((r) => r.code === ack.code && r.kind === 'solo'));
      assert.equal(roomsBroadcast.rooms.find((r) => r.code === ack.code).hostName, 'SoloHost');

      // g2 joins h1's solo game -> triggers handoff-request to h1
      g2.send({ type: 'join', code: ack.code, name: 'JoinerG2' });
      const hreq = await h1.nextMessage((m) => m.type === 'handoff-request' && m.code === ack.code);
      assert.equal(hreq.joinerName, 'JoinerG2');

      const minesBits = '0'.repeat(15) + '1';
      h1.send({
        type: 'handoff-state',
        handoffId: hreq.handoffId,
        name: 'SoloHost',
        allowJoin: true,
        config: { width: 8, height: 2, mines: 1 },
        generator: { id: 'uniform', params: {} },
        guardianAngel: true,
        snapshot: {
          state: 'playing',
          minesPlaced: true,
          minesBits,
          revealedBits: '1' + '0'.repeat(15),
          flaggedBits: '0000000000000010',
          elapsedMs: 1200,
          guardianAngelCount: 0,
          ownerStats: { clicks: 2, reveals: 1, chords: 0, flagsPlaced: 1, flagsRemoved: 0 },
        },
      });
      const hState = await h1.nextMessage((m) => m.type === 'room-state');
      const gState = await g2.nextMessage((m) => m.type === 'room-state');
      assert.equal(hState.joinedNotice, 'JoinerG2 joined your game');
      assert.equal(hState.room.board.revealedCells.length, 1);
      assert.equal(gState.room.board.flags.length, 1);

      // h1 turns allowJoin off -> broadcasts room-meta, delists room, blocks g3 while keeping g2 in + preserving g3 solo presence
      const g3 = await connectWs(port, { originHeader: `http://127.0.0.1:${port}` });
      await g3.nextMessage((m) => m.type === 'rooms');
      g3.send({
        type: 'presence',
        active: true,
        name: 'WatcherG3',
        config: { width: 9, height: 9, mines: 10 },
        generator: { id: 'uniform', params: {} },
        guardianAngel: true,
        state: 'ready',
      });
      const g3Ack = await g3.nextMessage((m) => m.type === 'presence-ack');

      h1.send({ type: 'set-allow-join', allowJoin: false });
      const meta1 = await h1.nextMessage((m) => m.type === 'room-meta');
      const meta2 = await g2.nextMessage((m) => m.type === 'room-meta');
      assert.equal(meta1.allowJoin, false);
      assert.equal(meta2.allowJoin, false);
      await g3.nextMessage((m) => m.type === 'rooms' && !m.rooms.some((r) => r.code === ack.code));

      g3.send({ type: 'join', code: ack.code, name: 'LateG3' });
      const closedErr = await g3.nextMessage((m) => m.type === 'error');
      assert.equal(closedErr.code, 'room_closed');
      // g3's own solo presence must still be intact after joining a closed room failed
      const infoAfterClosed = JSON.parse((await httpRequest({ port, path: '/api/coop/info' })).body);
      assert.equal(infoAfterClosed.rooms.some((r) => r.code === g3Ack.code), true);

      // h1 kicks g2 individually
      h1.send({ type: 'kick', playerId: gState.room.selfId });
      const kickedMsg = await g2.nextMessage((m) => m.type === 'kicked');
      assert.equal(kickedMsg.code, ack.code);
      const kickPlayersMsg = await h1.nextMessage((m) => m.type === 'players' && m.event === 'kicked');
      assert.equal(kickPlayersMsg.kickedName, 'JoinerG2');
      assert.equal(kickPlayersMsg.players.length, 1);

      // Solo handoff decline case
      g2.send({ type: 'join', code: g3Ack.code, name: 'RetryG2' });
      const reqG3 = await g3.nextMessage((m) => m.type === 'handoff-request');
      g3.send({ type: 'handoff-decline', handoffId: reqG3.handoffId, reason: 'room_closed' });
      const declErr = await g2.nextMessage((m) => m.type === 'error');
      assert.equal(declErr.code, 'room_closed');

      await h1.close();
      await g2.close();
      await g3.close();
    }

    // Passive solo observation, hidden-mine leak prevention, invite/decline/accept migration, & room observer controls
    {
      const soloHost = await connectWs(port, { originHeader: `http://127.0.0.1:${port}` });
      await soloHost.nextMessage((m) => m.type === 'rooms');
      const obs1 = await connectWs(port, { originHeader: `http://127.0.0.1:${port}` });
      await obs1.nextMessage((m) => m.type === 'rooms');
      const obs2 = await connectWs(port, { originHeader: `http://127.0.0.1:${port}` });
      await obs2.nextMessage((m) => m.type === 'rooms');
      const bystander = await connectWs(port, { originHeader: `http://127.0.0.1:${port}` });
      await bystander.nextMessage((m) => m.type === 'rooms');

      soloHost.send({
        type: 'presence',
        active: true,
        name: 'StreamSolo',
        config: { width: 8, height: 2, mines: 1 },
        generator: { id: 'uniform', params: {} },
        guardianAngel: true,
        state: 'playing',
      });
      const soloAck = await soloHost.nextMessage((m) => m.type === 'presence-ack');
      await obs1.nextMessage((m) => m.type === 'rooms' && m.rooms.some((r) => r.code === soloAck.code));

      // obs1 starts watching -> receives observe-solo-state, soloHost receives solo-observers + solo-view-request
      obs1.send({ type: 'observe', code: soloAck.code, name: 'WatcherOne' });
      const initWatch = await obs1.nextMessage((m) => m.type === 'observe-solo-state' && m.code === soloAck.code);
      assert.equal(initWatch.hostName, 'StreamSolo');
      const hostObsList = await soloHost.nextMessage((m) => m.type === 'solo-observers' && m.observers.length === 1);
      const obs1Id = hostObsList.observers[0].id;
      await soloHost.nextMessage((m) => m.type === 'solo-view-request' && m.code === soloAck.code);

      // Server rejects solo-view leaking hidden 'M' during 'playing'
      soloHost.send({
        type: 'solo-view',
        code: soloAck.code,
        view: {
          width: 8, height: 2, mines: 1,
          generator: { id: 'uniform', params: {} },
          guardianAngel: true,
          state: 'playing',
          gameNumber: 1,
          elapsedMs: 500,
          flagsCount: 0,
          revealedCount: 1,
          guardianAngelCount: 0,
          cellsState: '0' + '.'.repeat(14) + 'M',
        },
      });
      const leakErr = await soloHost.nextMessage((m) => m.type === 'error');
      assert.equal(leakErr.code, 'invalid_solo_view');

      // Valid visible-only solo-view & solo-cursor stream cleanly to obs1
      const cleanCells = '1F' + '.'.repeat(14);
      soloHost.send({
        type: 'solo-view',
        code: soloAck.code,
        view: {
          width: 8, height: 2, mines: 1,
          generator: { id: 'uniform', params: {} },
          guardianAngel: true,
          state: 'playing',
          gameNumber: 1,
          elapsedMs: 900,
          flagsCount: 1,
          revealedCount: 1,
          guardianAngelCount: 0,
          cellsState: cleanCells,
        },
      });
      const streamUpd = await obs1.nextMessage((m) => m.type === 'observe-solo-update' && m.code === soloAck.code);
      assert.equal(streamUpd.view.cellsState, cleanCells);

      soloHost.send({ type: 'solo-cursor', col: 2.5, row: 0.5, inside: true });
      const soloCur = await obs1.nextMessage((m) => m.type === 'cursor');
      assert.equal(soloCur.playerId, 'solo-host');
      assert.equal(soloCur.col, 2.5);

      // Invite -> Decline keeps solo host running and obs1 watching read-only
      soloHost.send({ type: 'invite-observer', observerId: obs1Id });
      const inv1 = await obs1.nextMessage((m) => m.type === 'invite-received');
      assert.equal(inv1.fromName, 'StreamSolo');
      obs1.send({ type: 'decline-invite' });
      const declNotice = await soloHost.nextMessage((m) => m.type === 'invite-declined');
      assert.equal(declNotice.observerName, 'WatcherOne');
      const checkStillOpen = JSON.parse((await httpRequest({ port, path: '/api/coop/info' })).body);
      assert.equal(checkStillOpen.rooms.some((r) => r.code === soloAck.code && r.kind === 'solo'), true);

      // Second observer joins; re-invite + double accept-invite hands off cleanly AND migrates obs2 into room.observers
      obs2.send({ type: 'observe', code: soloAck.code, name: 'WatcherTwo' });
      await obs2.nextMessage((m) => m.type === 'observe-solo-state' && m.code === soloAck.code);
      await soloHost.nextMessage((m) => m.type === 'solo-observers' && m.observers.length === 2);

      soloHost.send({ type: 'invite-observer', observerId: obs1Id });
      await obs1.nextMessage((m) => m.type === 'invite-received');
      obs1.send({ type: 'accept-invite' });
      obs1.send({ type: 'accept-invite' }); // double click must be idempotent
      const handReq = await soloHost.nextMessage((m) => m.type === 'handoff-request' && m.code === soloAck.code);
      assert.equal(handReq.fromInvite, true);

      soloHost.send({
        type: 'handoff-state',
        handoffId: handReq.handoffId,
        name: 'StreamSolo',
        allowJoin: true,
        config: { width: 8, height: 2, mines: 1 },
        generator: { id: 'uniform', params: {} },
        guardianAngel: true,
        snapshot: {
          state: 'playing',
          minesPlaced: true,
          minesBits: '0'.repeat(15) + '1',
          revealedBits: '1' + '0'.repeat(15),
          flaggedBits: '01' + '0'.repeat(14),
          elapsedMs: 1100,
          guardianAngelCount: 0,
          ownerStats: { clicks: 2, reveals: 1, chords: 0, flagsPlaced: 1, flagsRemoved: 0 },
        },
      });
      const hostRoom = await soloHost.nextMessage((m) => m.type === 'room-state');
      const obs1Room = await obs1.nextMessage((m) => m.type === 'room-state');
      const obs2Room = await obs2.nextMessage((m) => m.type === 'room-state');
      assert.equal(hostRoom.room.selfRole, 'player');
      assert.equal(obs1Room.room.selfRole, 'player');
      assert.equal(obs2Room.room.selfRole, 'observer');
      assert.equal(hostRoom.room.players.length, 2);
      assert.equal(hostRoom.room.observers.length, 1);

      // Observer cannot mutate the board
      for (const action of [
        { type: 'reveal', index: 2, seenSeq: hostRoom.room.board.seq, gameNumber: hostRoom.room.board.gameNumber },
        { type: 'flag', index: 2, flagged: true, seenSeq: hostRoom.room.board.seq, gameNumber: hostRoom.room.board.gameNumber },
        { type: 'chord', index: 0, seenSeq: hostRoom.room.board.seq, gameNumber: hostRoom.room.board.gameNumber },
        { type: 'new-game', seenGameNumber: hostRoom.room.board.gameNumber },
      ]) {
        obs2.send(action);
        const roErr = await obs2.nextMessage((m) => m.type === 'error');
        assert.equal(roErr.code, 'observer_read_only');
      }

      // Host locks room -> bystander observe rejected, but non-host player obs1 can still invite obs2!
      soloHost.send({ type: 'set-allow-join', allowJoin: false });
      await obs2.nextMessage((m) => m.type === 'room-meta' && m.allowJoin === false);
      bystander.send({ type: 'observe', code: soloAck.code, name: 'LockedOut' });
      assert.equal((await bystander.nextMessage((m) => m.type === 'error')).code, 'room_closed');

      const obs2Id = obs2Room.room.selfId;
      obs1.send({ type: 'invite-observer', observerId: obs2Id });
      const inv2 = await obs2.nextMessage((m) => m.type === 'invite-received');
      assert.equal(inv2.fromName, 'WatcherOne');
      obs2.send({ type: 'accept-invite' });
      const obs2Promoted = await obs2.nextMessage((m) => m.type === 'room-state' && m.room.selfRole === 'player');
      assert.equal(obs2Promoted.room.players.length, 3);

      // Open bystander as observer on a fresh room, test kick-observer & observe-ended when last player leaves
      bystander.send({ type: 'create', name: 'KickObsHost', config: { width: 8, height: 2, mines: 1 } });
      const bhRoom = await bystander.nextMessage((m) => m.type === 'room-state');
      obs2.send({ type: 'observe', code: bhRoom.room.code, name: 'Watched2' });
      const o2Watching = await obs2.nextMessage((m) => m.type === 'room-state' && m.room.selfRole === 'observer');
      bystander.send({ type: 'kick-observer', observerId: o2Watching.room.selfId });
      assert.equal((await obs2.nextMessage((m) => m.type === 'kicked')).code, bhRoom.room.code);

      obs1.send({ type: 'observe', code: bhRoom.room.code, name: 'WatcherLeftEnd' });
      await obs1.nextMessage((m) => m.type === 'room-state' && m.room.selfRole === 'observer');
      bystander.send({ type: 'leave' });
      const obsEnded = await obs1.nextMessage((m) => m.type === 'observe-ended');
      assert.equal(obsEnded.reason, 'host_left');

      await soloHost.close();
      await obs1.close();
      await obs2.close();
      await bystander.close();
    }

    // Invitations: a returning name accepted from observing plays as its
    // departed player, and kicking a solo observer cancels the handoff its
    // accepted invitation started.
    {
      const { server: inviteSrv, manager: inviteManager } = createCoopServer({ bind: '127.0.0.1', port: 0 });
      await new Promise((resolve) => inviteSrv.listen(0, '127.0.0.1', resolve));
      const ip = inviteSrv.address().port;
      const originHeader = `http://127.0.0.1:${ip}`;
      const host = await connectWs(ip, { originHeader });
      const guest = await connectWs(ip, { originHeader });
      host.send({ type: 'create', name: 'Host', config: { width: 8, height: 2, mines: 1 }, guardianAngel: false });
      const roomCode = (await host.nextMessage((m) => m.type === 'room-state')).room.code;
      guest.send({ type: 'join', code: roomCode, name: 'Returner' });
      const returnerId = (await guest.nextMessage((m) => m.type === 'room-state')).room.selfId;
      guest.send({ type: 'leave' });
      await guest.nextMessage((m) => m.type === 'left');
      guest.send({ type: 'observe', code: roomCode, name: 'Returner' });
      const watching = await guest.nextMessage((m) => m.type === 'room-state' && m.room.selfRole === 'observer');
      host.send({ type: 'invite-observer', observerId: watching.room.selfId });
      await guest.nextMessage((m) => m.type === 'invite-received');
      guest.send({ type: 'accept-invite' });
      const seated = await guest.nextMessage((m) => m.type === 'room-state' && m.room.selfRole === 'player');
      assert.equal(seated.room.selfId, returnerId, 'the returning name plays as its departed player');
      guest.send({ type: 'reveal', index: 0, seenSeq: seated.room.board.seq, gameNumber: seated.room.board.gameNumber });
      assert.equal((await guest.nextMessage((m) => m.type === 'patch' || m.type === 'error')).type, 'patch',
        'the returned player can move');
      await guest.close();
      const afterLeave = await host.nextMessage((m) => m.type === 'players' && m.players.length === 1);
      assert.deepEqual(afterLeave.players.map((pl) => pl.name), ['Host'], 'its disconnect frees the seat');
      host.send({ type: 'leave' });
      await host.nextMessage((m) => m.type === 'left');

      const soloHost = await connectWs(ip, { originHeader });
      const kicked = await connectWs(ip, { originHeader });
      soloHost.send({ type: 'presence', active: true, name: 'SoloKicker', config: { width: 8, height: 2, mines: 1 },
        generator: { id: 'uniform', params: {} }, guardianAngel: true, state: 'playing' });
      const soloCode = (await soloHost.nextMessage((m) => m.type === 'presence-ack')).code;
      kicked.send({ type: 'observe', code: soloCode, name: 'Kicked' });
      await kicked.nextMessage((m) => m.type === 'observe-solo-state');
      const kickedId = (await soloHost.nextMessage((m) => m.type === 'solo-observers' && m.observers.length === 1))
        .observers[0].id;
      soloHost.send({ type: 'invite-observer', observerId: kickedId });
      await kicked.nextMessage((m) => m.type === 'invite-received');
      kicked.send({ type: 'accept-invite' });
      const request = await soloHost.nextMessage((m) => m.type === 'handoff-request');
      soloHost.send({ type: 'kick-observer', observerId: kickedId });
      await kicked.nextMessage((m) => m.type === 'kicked');
      soloHost.send({
        type: 'handoff-state', handoffId: request.handoffId, name: 'SoloKicker', allowJoin: true,
        config: { width: 8, height: 2, mines: 1 }, generator: { id: 'uniform', params: {} }, guardianAngel: true,
        snapshot: { state: 'playing', minesPlaced: true, minesBits: '0'.repeat(15) + '1',
          revealedBits: '1' + '0'.repeat(15), flaggedBits: '0'.repeat(16), elapsedMs: 800, guardianAngelCount: 0,
          ownerStats: { clicks: 1, reveals: 1, chords: 0, flagsPlaced: 0, flagsRemoved: 0 } },
      });
      const expired = await soloHost.nextMessage((m) => m.type === 'error' || m.type === 'room-state');
      assert.equal(expired.code, 'handoff_expired', 'the kicked observer\'s handoff is cancelled');
      assert.equal([...inviteManager.rooms.values()].some((r) => r.players.some((pl) => pl.name === 'Kicked')), false,
        'no room seats the kicked observer');
      await soloHost.close();
      await kicked.close();
      await new Promise((resolve) => inviteSrv.close(resolve));
    }

    // Hardened public-host mode: --api-only, --public-host, --public-origin, --trust-proxy, per-IP limits
    {
      const { server: pubSrv } = createCoopServer({
        bind: '127.0.0.1',
        port: 0,
        apiOnly: true,
        trustProxy: true,
        publicHosts: ['minesweeper-friendly.fuseki.net'],
        publicOrigin: 'https://minesweeper-friendly.fuseki.net',
        limits: {
          maxClientsPerIp: 2,
          maxRoomsPerIp: 1,
          commandBurst: 4,
          commandRatePerSec: 1,
          maxRateViolations: 3,
        },
      });
      await new Promise((resolve) => pubSrv.listen(0, '127.0.0.1', resolve));
      const pubPort = pubSrv.address().port;
      try {
        const staticBlocked = await httpRequest({
          port: pubPort,
          path: '/',
          headers: { Host: 'minesweeper-friendly.fuseki.net' },
        });
        assert.equal(staticBlocked.status, 404);

        const pubInfoRes = await httpRequest({
          port: pubPort,
          path: '/api/coop/info',
          headers: { Host: 'minesweeper-friendly.fuseki.net' },
        });
        assert.equal(pubInfoRes.status, 200);
        const pubInfo = JSON.parse(pubInfoRes.body);
        assert.equal(pubInfo.publicOrigin, 'https://minesweeper-friendly.fuseki.net');
        assert.deepEqual(pubInfo.lanUrls, ['https://minesweeper-friendly.fuseki.net/']);

        // Public WS upgrade requires non-empty allowed Origin
        await assert.rejects(() => connectWs(pubPort, { hostHeader: 'minesweeper-friendly.fuseki.net' }), /403/);
        await assert.rejects(() => connectWs(pubPort, {
          hostHeader: 'minesweeper-friendly.fuseki.net',
          originHeader: 'https://evil.example',
        }), /403/);

        const pc1 = await connectWs(pubPort, {
          hostHeader: 'minesweeper-friendly.fuseki.net',
          originHeader: 'https://minesweeper-friendly.fuseki.net',
        });
        const pc2 = await connectWs(pubPort, {
          hostHeader: 'minesweeper-friendly.fuseki.net',
          originHeader: 'https://minesweeper-friendly.fuseki.net',
        });
        // 3rd concurrent client from same loopback IP rejected with 429
        await assert.rejects(() => connectWs(pubPort, {
          hostHeader: 'minesweeper-friendly.fuseki.net',
          originHeader: 'https://minesweeper-friendly.fuseki.net',
        }), /429/);

        // Per-IP room cap (1 room allowed)
        pc1.send({ type: 'create', name: 'Pub1', config: { width: 8, height: 2, mines: 1 } });
        const ps1 = await pc1.nextMessage((m) => m.type === 'room-state');
        assert.deepEqual(ps1.lanUrls, ['https://minesweeper-friendly.fuseki.net/']);
        pc2.send({ type: 'create', name: 'Pub2', config: { width: 8, height: 2, mines: 1 } });
        const capErr = await pc2.nextMessage((m) => m.type === 'error');
        assert.equal(capErr.code, 'too_many_rooms_for_ip');

        // Command rate limit returns rate_limited
        for (let k = 0; k < 5; k++) pc2.send({ type: 'noop-probe' });
        const rateErr = await pc2.nextMessage((m) => m.type === 'error' && m.code === 'rate_limited');
        assert.equal(rateErr.code, 'rate_limited');

        await pc1.close();
        await pc2.close();
      } finally {
        await new Promise((resolve) => pubSrv.close(resolve));
      }
    }

    // A leave over the command limit is still carried out and answered: the
    // page has already left and drops room traffic until `left`, so a refused
    // leave would keep its seat and swallow the replies to its next join.
    {
      const { server: leaveSrv } = createCoopServer({ bind: '127.0.0.1', port: 0,
        limits: { commandBurst: 3, commandRatePerSec: 20, maxRateViolations: 50 } });
      await new Promise((resolve) => leaveSrv.listen(0, '127.0.0.1', resolve));
      const leavePort = leaveSrv.address().port;
      try {
        const origin = `http://127.0.0.1:${leavePort}`;
        const host = await connectWs(leavePort, { originHeader: origin });
        const guest = await connectWs(leavePort, { originHeader: origin });
        host.send({ type: 'create', name: 'Host', config: { width: 8, height: 2, mines: 1 }, guardianAngel: false });
        const hostState = await host.nextMessage((m) => m.type === 'room-state');
        guest.send({ type: 'join', code: hostState.room.code, name: 'Guest' });
        await guest.nextMessage((m) => m.type === 'room-state');
        await host.nextMessage((m) => m.type === 'players' && m.players.length === 2);
        // Each probe is answered once; the bucket's last two tokens take two.
        for (let k = 0; k < 4; k++) guest.send({ type: 'noop-probe' });
        const probeReplies = [];
        for (let k = 0; k < 4; k++) probeReplies.push((await guest.nextMessage((m) => m.type === 'error')).code);
        assert.equal(probeReplies.includes('rate_limited'), true, 'the probes empty the command bucket: ' + probeReplies);
        guest.send({ type: 'leave' });
        const reply = await guest.nextMessage((m) => m.type === 'left' || m.type === 'error');
        assert.equal(reply.type, 'left', 'a leave over the command limit is answered with left');
        const hostSees = await host.nextMessage((m) => m.type === 'players');
        assert.equal(hostSees.players.length, 1, 'and the seat is released');
        await new Promise((resolve) => setTimeout(resolve, 250));
        guest.send({ type: 'join', code: hostState.room.code, name: 'Guest' });
        const rejoined = await guest.nextMessage((m) => m.type === 'room-state' || m.type === 'error');
        assert.equal(rejoined.type, 'room-state', 'the next join, once the limit refills, is answered');
        await host.close();
        await guest.close();
      } finally {
        await new Promise((resolve) => leaveSrv.close(resolve));
      }
    }

    // Pages of this version and of another one meet the limits separately:
    // stale pages never refuse current ones, and stay open with their reason.
    {
      const { server: capSrv } = createCoopServer({ bind: '127.0.0.1', port: 0, limits: { maxClientsPerIp: 2 } });
      await new Promise((resolve) => capSrv.listen(0, '127.0.0.1', resolve));
      const capPort = capSrv.address().port;
      try {
        const origin = `http://127.0.0.1:${capPort}`;
        const old1 = await connectWs(capPort, { originHeader: origin, protocol: null });
        const old2 = await connectWs(capPort, { originHeader: origin, protocol: null });
        await old1.nextMessage();
        await old2.nextMessage();
        await assert.rejects(() => connectWs(capPort, { originHeader: origin, protocol: null }), /429/,
          'a page of another version takes no slot from another');
        const fresh = await connectWs(capPort, { originHeader: origin });
        assert.equal((await fresh.nextMessage()).type, 'hello');
        const fresh2 = await connectWs(capPort, { originHeader: origin });
        assert.equal((await fresh2.nextMessage()).type, 'hello');
        await assert.rejects(() => connectWs(capPort, { originHeader: origin }), /429/,
          'pages of this version still meet the limit among themselves');
        old1.send({ type: 'join', code: 'ABCD', name: 'Stale' });
        assert.equal((await old1.nextMessage()).code, 'protocol_mismatch', 'the stale page stayed open with its reason');
        await old1.close();
        await old2.close();
        await fresh.close();
        await fresh2.close();
      } finally {
        await new Promise((resolve) => capSrv.close(resolve));
      }
    }

    console.log('coop-server-test: all checks passed');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
