#!/usr/bin/env node
'use strict';

// Local HTTP + WebSocket server for minesweeper-friendly LAN Co-op mode.
// Serves static runtime files from the repo root (matching python3 http.server
// behavior on 127.0.0.1:8018) plus /api/coop/info and /api/coop/ws, guarded
// against DNS rebinding and cross-site requests.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const { CoopRoomManager } = require('./coop-room.js');

const DEFAULT_BIND = '0.0.0.0';
const DEFAULT_PORT = 8018;
const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_WS_PAYLOAD_BYTES = 64 * 1024;
const HEARTBEAT_INTERVAL_MS = 20000;
const HEARTBEAT_TIMEOUT_MS = 45000;

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
});

function parseIpv4Parts(host) {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  const nums = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    if (part.length > 1 && part.startsWith('0')) return null;
    const val = Number(part);
    if (val < 0 || val > 255) return null;
    nums.push(val);
  }
  return nums;
}

function isAllowedIpv4(host) {
  const parts = parseIpv4Parts(host);
  if (!parts) return false;
  const [a, b] = parts;
  if (a === 127) return true;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  return false;
}

function isAllowedIpv6(host) {
  let clean = host.toLowerCase();
  if (clean.includes('%')) clean = clean.slice(0, clean.indexOf('%'));
  if (clean.startsWith('::ffff:')) {
    const mapped = clean.slice('::ffff:'.length);
    if (isAllowedIpv4(mapped)) return true;
  }
  if (clean === '::1') return true;
  // Unique-local fc00::/7 and link-local fe80::/10
  if (/^(?:fc|fd)[0-9a-f]{2}:/.test(clean)) return true;
  if (/^fe[89ab][0-9a-f]:/.test(clean)) return true;
  return false;
}

function hostWithoutPort(rawHost) {
  if (typeof rawHost !== 'string') return '';
  const trimmed = rawHost.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('[')) {
    const end = trimmed.indexOf(']');
    if (end === -1) return '';
    const rest = trimmed.slice(end + 1);
    if (rest && !/^:\d+$/.test(rest)) return '';
    return trimmed.slice(1, end);
  }
  const colonCount = (trimmed.match(/:/g) || []).length;
  if (colonCount === 0) return trimmed;
  if (colonCount === 1) {
    const idx = trimmed.indexOf(':');
    const portPart = trimmed.slice(idx + 1);
    if (!/^\d+$/.test(portPart)) return '';
    return trimmed.slice(0, idx);
  }
  // Unbracketed IPv6 literal
  return trimmed;
}

function hostIsAllowed(rawHost) {
  const name = hostWithoutPort(rawHost).toLowerCase();
  if (!name) return false;
  if (name === 'localhost' || name.endsWith('.localhost')) return true;
  if (isAllowedIpv4(name)) return true;
  if (isAllowedIpv6(name)) return true;
  return false;
}

function originIsAllowed(rawOrigin) {
  if (rawOrigin === undefined || rawOrigin === null) return true;
  if (typeof rawOrigin !== 'string' || !rawOrigin.trim()) return false;
  let parsed;
  try {
    parsed = new URL(rawOrigin);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  return hostIsAllowed(parsed.host);
}

function discoverLanUrls(port, bind) {
  if (bind === '127.0.0.1' || bind === '::1') {
    return [`http://${bind === '::1' ? '[::1]' : bind}:${port}/`];
  }
  const ifaces = os.networkInterfaces();
  const candidates = [];
  for (const [name, addrs] of Object.entries(ifaces)) {
    if (!Array.isArray(addrs)) continue;
    if (/^(?:lo|docker|br-|veth|virbr|tailscale|wg|tun|tap)/i.test(name)) continue;
    for (const addr of addrs) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      if (!isAllowedIpv4(addr.address)) continue;
      const priority = /^(?:en|eth)/.test(name) ? 0 : /^wl/.test(name) ? 1 : 2;
      candidates.push({ address: addr.address, priority, name });
    }
  }
  candidates.sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name));
  const seen = new Set();
  const urls = [];
  for (const c of candidates) {
    if (seen.has(c.address)) continue;
    seen.add(c.address);
    urls.push(`http://${c.address}:${port}/`);
  }
  if (urls.length === 0) urls.push(`http://127.0.0.1:${port}/`);
  return urls;
}

function buildWsFrame(opcode, payloadBuf) {
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payloadBuf]);
}

class WsConnection {
  constructor(socket, { onMessage, onClose, now = Date.now }) {
    this.socket = socket;
    this.onMessage = onMessage;
    this.onClose = onClose;
    this.now = now;
    this.buffer = Buffer.alloc(0);
    this.fragments = [];
    this.fragmentBytes = 0;
    this.expectingContinuation = false;
    this.closed = false;
    this.lastSeenAt = now();
    this.roomCode = null;
    this.playerId = null;

    socket.setNoDelay(true);
    socket.on('data', (chunk) => this._onData(chunk));
    socket.on('close', () => this._cleanup());
    socket.on('error', () => this._cleanup());
  }

  sendJson(obj) {
    if (this.closed || !this.socket.writable) return;
    const payload = Buffer.from(JSON.stringify(obj), 'utf8');
    this.socket.write(buildWsFrame(0x1, payload));
  }

  sendPing() {
    if (this.closed || !this.socket.writable) return;
    this.socket.write(buildWsFrame(0x9, Buffer.alloc(0)));
  }

  close(code = 1000, reason = '') {
    if (this.closed) return;
    this.closed = true;
    try {
      const reasonBuf = Buffer.from(String(reason).slice(0, 120), 'utf8');
      const body = Buffer.allocUnsafe(2 + reasonBuf.length);
      body.writeUInt16BE(code, 0);
      reasonBuf.copy(body, 2);
      if (this.socket.writable) this.socket.end(buildWsFrame(0x8, body));
      else this.socket.destroy();
    } catch {
      this.socket.destroy();
    }
    this.onClose(this);
  }

  _cleanup() {
    if (this.closed) return;
    this.closed = true;
    this.onClose(this);
  }

  _onData(chunk) {
    if (this.closed) return;
    this.lastSeenAt = this.now();
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);

    while (this.buffer.length >= 2 && !this.closed) {
      const b0 = this.buffer[0];
      const b1 = this.buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const rsv = b0 & 0x70;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let length = b1 & 0x7f;
      let offset = 2;

      if (rsv !== 0 || !masked) {
        this.close(1002, 'protocol error');
        return;
      }
      if (length === 126) {
        if (this.buffer.length < 4) return;
        length = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (this.buffer.length < 10) return;
        const bigLen = this.buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(MAX_WS_PAYLOAD_BYTES)) {
          this.close(1009, 'payload too large');
          return;
        }
        length = Number(bigLen);
        offset = 10;
      }

      if (length > MAX_WS_PAYLOAD_BYTES) {
        this.close(1009, 'payload too large');
        return;
      }
      if (this.buffer.length < offset + 4 + length) return;

      const mask = this.buffer.subarray(offset, offset + 4);
      const raw = this.buffer.subarray(offset + 4, offset + 4 + length);
      this.buffer = this.buffer.subarray(offset + 4 + length);

      const payload = Buffer.allocUnsafe(length);
      for (let i = 0; i < length; i++) {
        payload[i] = raw[i] ^ mask[i & 3];
      }

      this._handleFrame(fin, opcode, payload);
    }
  }

  _handleFrame(fin, opcode, payload) {
    if (opcode >= 0x8) {
      if (!fin || payload.length > 125) {
        this.close(1002, 'invalid control frame');
        return;
      }
      if (opcode === 0x8) {
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1000;
        this.close(code, '');
        return;
      }
      if (opcode === 0x9) {
        if (this.socket.writable) this.socket.write(buildWsFrame(0xA, payload));
        return;
      }
      if (opcode === 0xA) {
        this.lastSeenAt = this.now();
        return;
      }
      this.close(1002, 'unknown control opcode');
      return;
    }

    if (opcode === 0x2) {
      this.close(1003, 'binary frames unsupported');
      return;
    }
    if (opcode === 0x1) {
      if (this.expectingContinuation) {
        this.close(1002, 'unexpected new text frame');
        return;
      }
      this.fragments = [payload];
      this.fragmentBytes = payload.length;
      this.expectingContinuation = !fin;
    } else if (opcode === 0x0) {
      if (!this.expectingContinuation) {
        this.close(1002, 'unexpected continuation frame');
        return;
      }
      this.fragmentBytes += payload.length;
      if (this.fragmentBytes > MAX_WS_PAYLOAD_BYTES) {
        this.close(1009, 'message too large');
        return;
      }
      this.fragments.push(payload);
      this.expectingContinuation = !fin;
    } else {
      this.close(1002, 'unknown opcode');
      return;
    }

    if (fin) {
      const full = this.fragments.length === 1 ? this.fragments[0] : Buffer.concat(this.fragments);
      this.fragments = [];
      this.fragmentBytes = 0;
      this.expectingContinuation = false;
      this.onMessage(this, full.toString('utf8'));
    }
  }
}

function logRejection(status, code, req) {
  const host = String(req.headers.host || '').slice(0, 120);
  const origin = String(req.headers.origin || '').slice(0, 120);
  const url = String(req.url || '').slice(0, 120);
  process.stderr.write(
    `[coop-server] ${status} ${code} method=${req.method} path=${JSON.stringify(url)} host=${JSON.stringify(host)} origin=${JSON.stringify(origin)}\n`
  );
}

function createCoopServer({
  bind = DEFAULT_BIND,
  port = DEFAULT_PORT,
  rootDir = __dirname,
  now = Date.now,
} = {}) {
  const rootRealPath = fs.realpathSync(path.resolve(rootDir));
  const manager = new CoopRoomManager({ now });
  const clients = new Set();

  function activePort() {
    const addr = server.address();
    return addr && typeof addr === 'object' ? addr.port : port;
  }

  function roomClients(code) {
    const list = [];
    for (const c of clients) {
      if (!c.closed && c.roomCode === code) list.push(c);
    }
    return list;
  }

  function sendWsError(client, code, message) {
    process.stderr.write(`[coop-server] ws_error code=${code} room=${client.roomCode || '-'} msg=${JSON.stringify(String(message).slice(0, 120))}\n`);
    client.sendJson({ type: 'error', code, message });
  }

  function broadcastRoomState(room) {
    for (const c of roomClients(room.code)) {
      c.sendJson({
        type: 'room-state',
        room: manager.snapshotForClient(room, c.playerId),
        lanUrls: discoverLanUrls(activePort(), bind),
      });
    }
  }

  function publicPlayersList(room) {
    return room.players.map((p) => ({
      id: p.id,
      name: p.name,
      color: p.color,
      gameStats: { ...p.gameStats },
      sessionStats: { ...p.sessionStats },
    }));
  }

  function broadcastPlayers(room, eventKind = 'players', excludeClient = null) {
    const players = publicPlayersList(room);
    for (const c of roomClients(room.code)) {
      if (c === excludeClient) continue;
      c.sendJson({
        type: 'players',
        event: eventKind,
        hostId: room.hostId,
        players,
      });
    }
  }

  function detachClientFromRoom(client) {
    if (client.roomCode === null || client.playerId === null) return;
    const room = manager.getRoom(client.roomCode);
    const oldPlayerId = client.playerId;
    client.roomCode = null;
    client.playerId = null;
    if (!room) return;
    const res = manager.leaveRoom(room, oldPlayerId);
    if (res.remainingCount > 0) {
      broadcastPlayers(room, 'left');
    } else {
      manager.pruneExpiredRooms();
    }
  }

  function handleWsMessage(client, text) {
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      sendWsError(client, 'invalid_json', 'Malformed JSON message.');
      return;
    }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.type !== 'string') {
      sendWsError(client, 'invalid_message', 'Message must be an object with a string type.');
      return;
    }

    if (msg.type === 'create') {
      detachClientFromRoom(client);
      const res = manager.createRoom({
        config: msg.config,
        generator: msg.generator,
        guardianAngel: msg.guardianAngel,
        hostName: msg.name,
      });
      if (!res.ok) {
        sendWsError(client, res.code, res.message);
        return;
      }
      client.roomCode = res.room.code;
      client.playerId = res.player.id;
      client.sendJson({
        type: 'room-state',
        room: manager.snapshotForClient(res.room, res.player.id),
        lanUrls: discoverLanUrls(activePort(), bind),
      });
      return;
    }

    if (msg.type === 'join') {
      detachClientFromRoom(client);
      const res = manager.joinRoom(msg.code, { name: msg.name });
      if (!res.ok) {
        sendWsError(client, res.code, res.message);
        return;
      }
      client.roomCode = res.room.code;
      client.playerId = res.player.id;
      client.sendJson({
        type: 'room-state',
        room: manager.snapshotForClient(res.room, res.player.id),
        lanUrls: discoverLanUrls(activePort(), bind),
      });
      broadcastPlayers(res.room, 'joined', client);
      return;
    }

    if (msg.type === 'leave') {
      detachClientFromRoom(client);
      client.sendJson({ type: 'left' });
      return;
    }

    if (client.roomCode === null || client.playerId === null) {
      sendWsError(client, 'not_in_room', 'Join or create a room first.');
      return;
    }
    const room = manager.getRoom(client.roomCode);
    if (!room) {
      client.roomCode = null;
      client.playerId = null;
      sendWsError(client, 'room_not_found', 'That room no longer exists.');
      return;
    }

    if (msg.type === 'rename') {
      const res = manager.renamePlayer(room, client.playerId, msg.name);
      if (!res.ok) {
        sendWsError(client, res.code, res.message);
        return;
      }
      broadcastPlayers(room, 'renamed');
      return;
    }

    if (msg.type === 'configure') {
      const res = manager.configureRoom(room, client.playerId, {
        config: msg.config,
        generator: msg.generator,
        guardianAngel: msg.guardianAngel,
      });
      if (!res.ok) {
        sendWsError(client, res.code, res.message);
        return;
      }
      broadcastRoomState(room);
      return;
    }

    if (msg.type === 'new-game') {
      const res = manager.newBoard(room, client.playerId, msg.seenGameNumber);
      if (!res.ok) {
        sendWsError(client, res.code, res.message);
        return;
      }
      if (res.kind === 'new-board') broadcastRoomState(room);
      else client.sendJson({ type: 'noop', reason: res.reason, gameNumber: res.gameNumber });
      return;
    }

    if (msg.type === 'reveal' || msg.type === 'flag' || msg.type === 'chord') {
      let res;
      try {
        if (msg.type === 'reveal') {
          res = manager.applyReveal(room, client.playerId, msg.index, msg.seenSeq);
        } else if (msg.type === 'flag') {
          res = manager.applyFlag(room, client.playerId, msg.index, msg.flagged, msg.seenSeq);
        } else {
          res = manager.applyChord(room, client.playerId, msg.index, msg.seenSeq);
        }
      } catch (err) {
        sendWsError(client, 'action_failed', err.message);
        return;
      }
      if (!res.ok) {
        sendWsError(client, res.code, res.message);
        return;
      }
      if (res.kind === 'noop') {
        client.sendJson({ type: 'noop', reason: res.reason, seq: res.seq });
        return;
      }
      const packet = { ...res, type: 'patch', players: publicPlayersList(room) };
      for (const c of roomClients(room.code)) {
        c.sendJson(packet);
      }
      return;
    }

    if (msg.type === 'cursor') {
      const player = manager.getPlayer(room, client.playerId);
      if (!player) return;
      const inside = Boolean(msg.inside);
      const col = typeof msg.col === 'number' && Number.isFinite(msg.col)
        ? Math.max(-2, Math.min(room.config.width + 2, msg.col)) : 0;
      const row = typeof msg.row === 'number' && Number.isFinite(msg.row)
        ? Math.max(-2, Math.min(room.config.height + 2, msg.row)) : 0;
      const packet = {
        type: 'cursor',
        playerId: player.id,
        name: player.name,
        color: player.color,
        col: Math.round(col * 100) / 100,
        row: Math.round(row * 100) / 100,
        inside,
      };
      for (const peer of roomClients(room.code)) {
        if (peer !== client) peer.sendJson(packet);
      }
      return;
    }

    sendWsError(client, 'unknown_type', `Unsupported message type: ${msg.type}`);
  }

  function replyJson(req, res, status, obj, errorCode = null) {
    if (status >= 400 && errorCode !== null) logRejection(status, errorCode, req);
    const body = Buffer.from(JSON.stringify(obj), 'utf8');
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Length': body.length,
    });
    if (req.method === 'HEAD') res.end();
    else res.end(body);
  }

  function resolveStaticPath(urlPath) {
    let decoded;
    try {
      decoded = decodeURIComponent(urlPath);
    } catch {
      return null;
    }
    if (decoded.includes('\0')) return null;
    if (decoded === '/') decoded = '/index.html';
    const rel = decoded.replace(/^\/+/, '');
    if (!rel) return path.join(rootRealPath, 'index.html');
    const segments = rel.split('/');
    if (segments.some((s) => s === '' || s === '.' || s === '..' || s.startsWith('.'))) {
      return null;
    }
    const candidate = path.resolve(rootRealPath, ...segments);
    if (!candidate.startsWith(rootRealPath + path.sep)) return null;
    let stat;
    try {
      stat = fs.lstatSync(candidate);
    } catch {
      return null;
    }
    if (stat.isSymbolicLink() || !stat.isFile()) return null;
    let real;
    try {
      real = fs.realpathSync(candidate);
    } catch {
      return null;
    }
    if (real !== candidate) return null;
    return real;
  }

  const server = http.createServer((req, res) => {
    if (!hostIsAllowed(req.headers.host)) {
      replyJson(req, res, 403, { error: 'forbidden_host', detail: 'Local or LAN Host required.' }, 'forbidden_host');
      return;
    }
    const method = req.method || 'GET';
    const safeMethod = method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
    if (!safeMethod) {
      if (!originIsAllowed(req.headers.origin)) {
        replyJson(req, res, 403, { error: 'forbidden_origin', detail: 'Cross-origin writes are refused.' }, 'forbidden_origin');
        return;
      }
      if (req.headers['sec-fetch-site'] === 'cross-site') {
        replyJson(req, res, 403, { error: 'cross_site', detail: 'Cross-site requests are refused.' }, 'cross_site');
        return;
      }
    }

    let pathname;
    try {
      pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    } catch {
      replyJson(req, res, 400, { error: 'bad_url', detail: 'Invalid request URL.' }, 'bad_url');
      return;
    }

    if (pathname === '/api/coop/info') {
      if (method !== 'GET' && method !== 'HEAD') {
        replyJson(req, res, 405, { error: 'method_not_allowed', detail: 'Use GET.' }, 'method_not_allowed');
        return;
      }
      replyJson(req, res, 200, {
        ok: true,
        version: 1,
        port: activePort(),
        bind,
        lanUrls: discoverLanUrls(activePort(), bind),
        rooms: manager.listPublicRooms(),
      });
      return;
    }

    if (pathname === '/api/coop/ws') {
      replyJson(req, res, 426, { error: 'upgrade_required', detail: 'WebSocket upgrade required.' }, 'upgrade_required');
      return;
    }

    if (method !== 'GET' && method !== 'HEAD') {
      replyJson(req, res, 405, { error: 'method_not_allowed', detail: 'Static paths accept GET/HEAD only.' }, 'method_not_allowed');
      return;
    }

    const filePath = resolveStaticPath(pathname);
    if (filePath === null) {
      replyJson(req, res, 404, { error: 'not_found', detail: 'File not found.' }, 'not_found');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const data = fs.readFileSync(filePath);
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Content-Length': data.length,
    });
    if (method === 'HEAD') res.end();
    else res.end(data);
  });

  server.on('upgrade', (req, socket) => {
    const refuseUpgrade = (status, text, code) => {
      logRejection(status, code, req);
      if (socket.writable) {
        socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Type: text/plain\r\n\r\n${code}\n`);
      } else {
        socket.destroy();
      }
    };

    let pathname;
    try {
      pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    } catch {
      refuseUpgrade(400, 'Bad Request', 'bad_url');
      return;
    }
    if (pathname !== '/api/coop/ws') {
      refuseUpgrade(404, 'Not Found', 'not_found');
      return;
    }
    if (!hostIsAllowed(req.headers.host)) {
      refuseUpgrade(403, 'Forbidden', 'forbidden_host');
      return;
    }
    if (!originIsAllowed(req.headers.origin)) {
      refuseUpgrade(403, 'Forbidden', 'forbidden_origin');
      return;
    }
    if (req.headers['sec-fetch-site'] === 'cross-site') {
      refuseUpgrade(403, 'Forbidden', 'cross_site');
      return;
    }
    const upgradeHeader = String(req.headers.upgrade || '').toLowerCase();
    const wsKey = req.headers['sec-websocket-key'];
    const wsVer = req.headers['sec-websocket-version'];
    if (upgradeHeader !== 'websocket' || wsVer !== '13' || typeof wsKey !== 'string' || !wsKey.trim()) {
      refuseUpgrade(400, 'Bad Request', 'invalid_websocket_handshake');
      return;
    }

    const accept = crypto.createHash('sha1').update(wsKey.trim() + WS_MAGIC).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n'
      + 'Upgrade: websocket\r\n'
      + 'Connection: Upgrade\r\n'
      + `Sec-WebSocket-Accept: ${accept}\r\n`
      + '\r\n'
    );

    const conn = new WsConnection(socket, {
      now,
      onMessage: handleWsMessage,
      onClose: (c) => {
        clients.delete(c);
        detachClientFromRoom(c);
      },
    });
    clients.add(conn);
  });

  const heartbeat = setInterval(() => {
    const current = now();
    for (const c of clients) {
      if (current - c.lastSeenAt > HEARTBEAT_TIMEOUT_MS) {
        c.close(1001, 'heartbeat timeout');
      } else {
        c.sendPing();
      }
    }
    manager.pruneExpiredRooms();
  }, HEARTBEAT_INTERVAL_MS);
  if (typeof heartbeat.unref === 'function') heartbeat.unref();

  const origClose = server.close.bind(server);
  server.close = (cb) => {
    clearInterval(heartbeat);
    for (const c of [...clients]) c.close(1001, 'server shutting down');
    return origClose(cb);
  };

  return { server, manager, clients };
}

function parseCliArgs(argv) {
  let bind = DEFAULT_BIND;
  let port = DEFAULT_PORT;
  let dir = __dirname;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--bind' && i + 1 < argv.length) {
      bind = argv[++i];
    } else if (arg === '--port' && i + 1 < argv.length) {
      port = Number(argv[++i]);
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        throw new Error('Invalid --port: ' + argv[i]);
      }
    } else if (arg === '--dir' && i + 1 < argv.length) {
      dir = argv[++i];
    } else {
      throw new Error('Unknown or incomplete argument: ' + arg);
    }
  }
  return { bind, port, dir };
}

if (require.main === module) {
  const { bind, port, dir } = parseCliArgs(process.argv.slice(2));
  const { server } = createCoopServer({ bind, port, rootDir: dir });
  server.listen(port, bind, () => {
    const actualPort = server.address().port;
    const urls = discoverLanUrls(actualPort, bind);
    process.stdout.write(`minesweeper-friendly co-op server listening on http://${bind}:${actualPort}/ (LAN: ${urls.join(', ')})\n`);
  });
}

module.exports = {
  hostIsAllowed,
  originIsAllowed,
  discoverLanUrls,
  createCoopServer,
};
