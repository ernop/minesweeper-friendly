'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const crypto = require('node:crypto');
const { createCoopServer, hostIsAllowed, originIsAllowed } = require('../coop-server.js');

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

function buildClientWsFrame(opcode, payloadBuf) {
  const mask = crypto.randomBytes(4);
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | len;
  } else {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  }
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) masked[i] = payloadBuf[i] ^ mask[i & 3];
  return Buffer.concat([header, mask, masked]);
}

function connectWs(port, { hostHeader, originHeader } = {}) {
  return new Promise((resolve, reject) => {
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
        'GET /api/coop/ws HTTP/1.1',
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
          close: () => {
            if (socket.writable) socket.end(buildClientWsFrame(0x8, Buffer.alloc(0)));
            else socket.destroy();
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
  });
}

(async () => {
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
    c1.send({ type: 'reveal', index: 0, seenSeq: 0 });
    const p1Open = await c1.nextMessage((m) => m.type === 'patch');
    const p2Open = await c2.nextMessage((m) => m.type === 'patch');
    assert.equal(p1Open.seq, 1);
    assert.equal(p2Open.seq, 1);

    c2.send({ type: 'reveal', index: 15, seenSeq: 0 });
    const noopMsg = await c2.nextMessage((m) => m.type === 'noop');
    assert.equal(noopMsg.reason, 'stale-start');

    // Finish winning the 8x2/1 game using known server room mines
    const room = manager.getRoom(code);
    for (let i = 0; i < 16; i++) {
      if (room.board.mines[i] || room.board.revealed[i]) continue;
      c2.send({ type: 'reveal', index: i, seenSeq: room.board.seq });
      const patch = await c2.nextMessage((m) => m.type === 'patch');
      await c1.nextMessage((m) => m.type === 'patch' && m.seq === patch.seq);
    }
    assert.equal(room.board.state, 'won');
    assert.equal(room.history.length, 1);
    assert.equal(room.history[0].outcome, 'win');

    c1.close();
    const leftMsg = await c2.nextMessage((m) => m.type === 'players' && m.event === 'left');
    assert.equal(leftMsg.players.length, 1);
    assert.equal(leftMsg.hostId, s2.room.selfId);
    c2.close();

    console.log('coop-server-test: all checks passed');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
