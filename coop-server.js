#!/usr/bin/env node
'use strict';

// HTTP + WebSocket server for minesweeper-friendly Co-op mode (local LAN and
// public origin behind nginx). Serves static runtime files when not in
// --api-only mode, plus /api/coop/info and /api/coop/ws guarded against DNS
// rebinding, cross-site requests, and public flood abuse.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const net = require('node:net');
const {
  PLAYER_COLORS,
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH,
  MAX_PLAYERS,
  MAX_OBSERVERS,
  CoopRoomManager,
  sanitizePlayerName,
  normalizeRoomCode,
  validBoardConfig,
  validateGeneratorConfig,
} = require('./coop-room.js');

const DEFAULT_BIND = '0.0.0.0';
const DEFAULT_PORT = 8018;
const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_WS_PAYLOAD_BYTES = 64 * 1024;
// Frames in one unfinished message. Bytes alone do not bound it: empty
// continuation frames add none. Browsers send each message as one frame.
const MAX_WS_FRAGMENTS = 64;
const HEARTBEAT_INTERVAL_MS = 20000;
const HEARTBEAT_TIMEOUT_MS = 45000;
const HANDOFF_TIMEOUT_MS = 3000;
// The message set a page and this server share. Raise it with any change a
// page loaded earlier would mishandle; game/coop.js COOP_PROTOCOL_VERSION
// must equal it (tests/coop-server-test.js). The server is updated apart
// from the static deploy, so a mismatch shows the player a reload prompt.
const COOP_PROTOCOL_VERSION = 3;
const PROTOCOL_MESSAGE_SERVER_NEWER = 'The co-op server was updated. Reload the page to play co-op.';
const PROTOCOL_MESSAGE_PAGE_NEWER = 'This page is newer than the co-op server, which is still being updated. Reload the page in a minute.';

const DEFAULT_LIMITS = Object.freeze({
  maxTotalClients: 256,
  maxClientsPerIp: 8,
  maxRoomsPerIp: 4,
  maxSoloPresencePerIp: 4,
  maxTotalSoloPresence: 128,
  cursorBurst: 50,
  cursorRatePerSec: 50,
  commandBurst: 60,
  commandRatePerSec: 25,
  maxRateViolations: 120,
  // Unsent bytes a socket may hold before it is cut off: a peer that stops
  // reading would otherwise grow its queue without bound. About 20 of the
  // largest room snapshot (a 100x100 board, ~53 KB), so a slow reader keeps up.
  maxBufferedBytes: 1024 * 1024,
  // A closed socket the peer never finishes closing (it stops reading, or
  // never sends its own FIN) is destroyed this long after its close frame.
  closeDeadlineMs: 5000,
});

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

function normalizePublicHosts(raw) {
  const list = Array.isArray(raw) ? raw : (typeof raw === 'string' ? [raw] : []);
  const out = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    for (const part of item.split(',')) {
      const name = hostWithoutPort(part).toLowerCase();
      if (name && !out.includes(name)) out.push(name);
    }
  }
  return out;
}

function normalizePublicOrigin(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string') throw new Error('Invalid --public-origin');
  let parsed;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new Error('Invalid --public-origin URL: ' + raw);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Public origin must use http: or https:');
  }
  return parsed.origin;
}

function normalizeIp(raw) {
  if (typeof raw !== 'string') return '';
  let trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.toLowerCase().startsWith('::ffff:')) {
    const mapped = trimmed.slice('::ffff:'.length);
    if (net.isIPv4(mapped)) trimmed = mapped;
  }
  return trimmed;
}

function isLoopbackIp(ip) {
  return ip === '127.0.0.1' || ip === '::1';
}

function clientIpOf(req, trustProxy) {
  const remote = normalizeIp(req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : '');
  if (trustProxy && isLoopbackIp(remote)) {
    const forwarded = req.headers['x-real-ip'];
    if (typeof forwarded === 'string') {
      const candidate = normalizeIp(forwarded.split(',')[0]);
      if (net.isIP(candidate)) return candidate;
    }
  }
  return remote || 'unknown';
}

function hostIsPublicMatch(rawHost, publicHosts = []) {
  const name = hostWithoutPort(rawHost).toLowerCase();
  if (!name) return false;
  const list = Array.isArray(publicHosts) ? publicHosts : normalizePublicHosts(publicHosts);
  return list.includes(name);
}

function hostIsAllowed(rawHost, publicHosts = []) {
  const name = hostWithoutPort(rawHost).toLowerCase();
  if (!name) return false;
  if (name === 'localhost' || name.endsWith('.localhost')) return true;
  if (isAllowedIpv4(name)) return true;
  if (isAllowedIpv6(name)) return true;
  if (hostIsPublicMatch(name, publicHosts)) return true;
  return false;
}

function originIsAllowed(rawOrigin, publicHosts = []) {
  if (rawOrigin === undefined || rawOrigin === null) return true;
  if (typeof rawOrigin !== 'string' || !rawOrigin.trim()) return false;
  let parsed;
  try {
    parsed = new URL(rawOrigin);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  return hostIsAllowed(parsed.host, publicHosts);
}

function consumeToken(bucket, burst, ratePerSec, nowMs) {
  const elapsedSec = Math.max(0, (nowMs - bucket.lastAt) / 1000);
  bucket.tokens = Math.min(burst, bucket.tokens + elapsedSec * ratePerSec);
  bucket.lastAt = nowMs;
  if (bucket.tokens < 1) return false;
  bucket.tokens -= 1;
  return true;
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
  // onClose runs once when the connection stops serving (room cleanup);
  // onSocketClosed runs when the socket itself is gone, which can be later:
  // admission limits count sockets until then.
  constructor(socket, { onMessage, onClose, onSocketClosed, now = Date.now, ip = 'unknown', limits = DEFAULT_LIMITS }) {
    this.socket = socket;
    this.onMessage = onMessage;
    this.onClose = onClose;
    this.onSocketClosed = onSocketClosed;
    this.now = now;
    this.ip = ip;
    this.buffer = Buffer.alloc(0);
    this.fragments = [];
    this.fragmentBytes = 0;
    this.expectingContinuation = false;
    this.closed = false; // no more reads or writes
    this.finished = false; // onClose has run
    this.closeDeadline = null;
    this.lastSeenAt = now();
    this.roomCode = null;
    this.playerId = null;
    this.role = null; // 'player' | 'observer' | null
    this.presenceCode = null;
    this.observingSoloCode = null;
    this.protocolMismatch = null; // the reload reason for a page of another protocol version
    this.soloObserverId = null;
    this.soloObserverName = null;
    this.defaultSoloSeq = 0;
    this.cursorBucket = { tokens: limits.cursorBurst, lastAt: this.lastSeenAt };
    this.viewBucket = { tokens: limits.cursorBurst, lastAt: this.lastSeenAt };
    this.cmdBucket = { tokens: limits.commandBurst, lastAt: this.lastSeenAt };
    this.rateViolations = 0;
    this.maxBufferedBytes = limits.maxBufferedBytes;
    this.closeDeadlineMs = limits.closeDeadlineMs;

    socket.setNoDelay(true);
    socket.on('data', (chunk) => this._onData(chunk));
    socket.on('close', () => {
      if (this.closeDeadline !== null) clearTimeout(this.closeDeadline);
      this.closed = true;
      this._finish();
      this.onSocketClosed(this);
    });
    // Room cleanup waits for 'close', which follows every error: an error
    // raised inside a write would otherwise clean up in the middle of the
    // broadcast making that write.
    socket.on('error', (error) => {
      process.stderr.write(`[coop-server] ws_socket_error code=${error.code || 'unknown'} room=${this.roomCode || '-'}\n`);
      this.closed = true;
    });
  }

  sendJson(obj) {
    if (this.closed || !this.socket.writable) return;
    this._write(buildWsFrame(0x1, Buffer.from(JSON.stringify(obj), 'utf8')));
  }

  sendPing() {
    if (this.closed || !this.socket.writable) return;
    this._write(buildWsFrame(0x9, Buffer.alloc(0)));
  }

  _write(frame) {
    this.socket.write(frame);
    if (this.socket.writableLength <= this.maxBufferedBytes) return;
    // Destroyed, not ended: a close frame would wait behind the backlog.
    // Room cleanup waits for the socket's close event, after the broadcast
    // that overflowed it, so that broadcast cannot resume on stale state.
    process.stderr.write(`[coop-server] ws_closed code=send_backlog room=${this.roomCode || '-'} bufferedBytes=${this.socket.writableLength}\n`);
    this.closed = true;
    this.socket.destroy();
  }

  _finish() {
    if (this.finished) return;
    this.finished = true;
    this.onClose(this);
  }

  // A server-side refusal of what the peer sent: logged, then closed.
  _fail(code, reason) {
    process.stderr.write(`[coop-server] ws_closed code=${code} reason=${JSON.stringify(reason)} room=${this.roomCode || '-'}\n`);
    this.close(code, reason);
  }

  close(code = 1000, reason = '') {
    if (this.closed) return;
    this.closed = true;
    try {
      const reasonBuf = Buffer.from(String(reason).slice(0, 120), 'utf8');
      const body = Buffer.allocUnsafe(2 + reasonBuf.length);
      body.writeUInt16BE(code, 0);
      reasonBuf.copy(body, 2);
      if (this.socket.writable) {
        this.socket.end(buildWsFrame(0x8, body));
        this.closeDeadline = setTimeout(() => this.socket.destroy(), this.closeDeadlineMs);
        if (typeof this.closeDeadline.unref === 'function') this.closeDeadline.unref();
      } else {
        this.socket.destroy();
      }
    } catch {
      this.socket.destroy();
    }
    this._finish();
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
        this._fail(1002, 'protocol error');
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
          this._fail(1009, 'payload too large');
          return;
        }
        length = Number(bigLen);
        offset = 10;
      }

      if (length > MAX_WS_PAYLOAD_BYTES) {
        this._fail(1009, 'payload too large');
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
        this._fail(1002, 'invalid control frame');
        return;
      }
      if (opcode === 0x8) {
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1000;
        this.close(code, '');
        return;
      }
      if (opcode === 0x9) {
        if (this.socket.writable) this._write(buildWsFrame(0xA, payload));
        return;
      }
      if (opcode === 0xA) {
        this.lastSeenAt = this.now();
        return;
      }
      this._fail(1002, 'unknown control opcode');
      return;
    }

    if (opcode === 0x2) {
      this._fail(1003, 'binary frames unsupported');
      return;
    }
    if (opcode === 0x1) {
      if (this.expectingContinuation) {
        this._fail(1002, 'unexpected new text frame');
        return;
      }
      this.fragments = [payload];
      this.fragmentBytes = payload.length;
      this.expectingContinuation = !fin;
    } else if (opcode === 0x0) {
      if (!this.expectingContinuation) {
        this._fail(1002, 'unexpected continuation frame');
        return;
      }
      this.fragmentBytes += payload.length;
      if (this.fragmentBytes > MAX_WS_PAYLOAD_BYTES) {
        this._fail(1009, 'message too large');
        return;
      }
      if (this.fragments.length >= MAX_WS_FRAGMENTS) {
        this._fail(1009, 'too many fragments');
        return;
      }
      this.fragments.push(payload);
      this.expectingContinuation = !fin;
    } else {
      this._fail(1002, 'unknown opcode');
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
  publicHosts = [],
  publicOrigin = null,
  apiOnly = false,
  trustProxy = false,
  limits: rawLimits = {},
} = {}) {
  const limits = { ...DEFAULT_LIMITS, ...rawLimits };
  const normalizedPublicOrigin = normalizePublicOrigin(publicOrigin);
  const allowedPublicHosts = normalizePublicHosts(publicHosts);
  if (normalizedPublicOrigin !== null) {
    const originHost = new URL(normalizedPublicOrigin).hostname.toLowerCase();
    if (!allowedPublicHosts.includes(originHost)) allowedPublicHosts.push(originHost);
  }
  const rootRealPath = apiOnly ? null : fs.realpathSync(path.resolve(rootDir));
  const manager = new CoopRoomManager({ now });
  const clients = new Set();
  const admitted = new Set(); // connections whose socket is still open (admission limits)
  const liveSoloEntries = new Map(); // code -> { code, client, ip, name, config, generator, guardianAngel, state, observers, lastBoardView }
  const pendingHandoffs = new Map(); // code -> { handoffId, code, hostClient, joiners: [{ client, name, fromObserverId? }], timer }
  const roomCreatorIp = new Map();   // roomCode -> ip
  let nextSoloPlayerSeq = 1;
  let roomsBroadcastTimer = null;
  let lastBroadcastRoomsJson = null;

  function activePort() {
    const addr = server.address();
    return addr && typeof addr === 'object' ? addr.port : port;
  }

  function shareUrls() {
    if (normalizedPublicOrigin !== null) return [normalizedPublicOrigin + '/'];
    return discoverLanUrls(activePort(), bind);
  }

  function roomClients(code) {
    const list = [];
    for (const c of clients) {
      if (!c.closed && c.roomCode === code) list.push(c);
    }
    return list;
  }

  // Pages of this protocol version and pages of another one meet the
  // connection limits separately. A page of another version keeps its
  // socket open (heartbeats keep it alive) only to go on showing the reload
  // reason, which a close would replace with "Disconnected" on a page from
  // before the version check; counted apart, such sockets never refuse a
  // current page, and both kinds stay bounded.
  function countClients(mismatched, ip = null) {
    let count = 0;
    for (const c of admitted) {
      if ((c.protocolMismatch !== null) === mismatched && (ip === null || c.ip === ip)) count++;
    }
    return count;
  }

  function pruneRoomTracking() {
    manager.pruneExpiredRooms();
    for (const code of roomCreatorIp.keys()) {
      if (!manager.rooms.has(code)) roomCreatorIp.delete(code);
    }
  }

  function countRoomsForIp(ip) {
    pruneRoomTracking();
    let count = 0;
    for (const [code, ownerIp] of roomCreatorIp) {
      if (ownerIp === ip && manager.rooms.has(code)) count++;
    }
    return count;
  }

  function countSoloPresenceForIp(ip) {
    let count = 0;
    for (const entry of liveSoloEntries.values()) {
      if (entry.ip === ip) count++;
    }
    return count;
  }

  function allocateUniqueCode() {
    for (let attempt = 0; attempt < 200; attempt++) {
      const bytes = crypto.randomBytes(ROOM_CODE_LENGTH);
      let code = '';
      for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
        code += ROOM_CODE_ALPHABET[bytes[i] % ROOM_CODE_ALPHABET.length];
      }
      if (!manager.rooms.has(code) && !liveSoloEntries.has(code) && !pendingHandoffs.has(code)) {
        return code;
      }
    }
    throw new Error('Could not allocate a unique co-op code');
  }

  function listAllPublicGames() {
    pruneRoomTracking();
    const out = manager.listPublicRooms();
    for (const e of liveSoloEntries.values()) {
      out.push({
        code: e.code,
        kind: 'solo',
        hostName: e.name,
        width: e.config.width,
        height: e.config.height,
        mines: e.config.mines,
        generatorId: e.generator.id,
        generatorParams: { ...e.generator.params },
        guardianAngel: e.guardianAngel,
        allowJoin: true,
        state: e.state,
        playerCount: 1,
        observerCount: e.observers ? e.observers.size : 0,
        players: [{ name: e.name, color: PLAYER_COLORS[0] }],
        gamesPlayed: 0,
      });
    }
    out.sort((a, b) => a.code.localeCompare(b.code));
    return out;
  }

  function flushRoomsBroadcast() {
    roomsBroadcastTimer = null;
    const rooms = listAllPublicGames();
    const json = JSON.stringify(rooms);
    if (json === lastBroadcastRoomsJson) return;
    lastBroadcastRoomsJson = json;
    const payload = { type: 'rooms', rooms };
    for (const c of clients) {
      if (!c.closed && c.protocolMismatch === null) c.sendJson(payload);
    }
  }

  function scheduleRoomsBroadcast() {
    if (roomsBroadcastTimer !== null) return;
    roomsBroadcastTimer = setImmediate(flushRoomsBroadcast);
    if (typeof roomsBroadcastTimer.unref === 'function') roomsBroadcastTimer.unref();
  }

  function sendWsError(client, code, message, extra = {}) {
    process.stderr.write(`[coop-server] ws_error code=${code} room=${client.roomCode || '-'} msg=${JSON.stringify(String(message).slice(0, 120))}\n`);
    client.sendJson({ type: 'error', code, message, ...extra });
  }

  function broadcastRoomState(room) {
    const urls = shareUrls();
    for (const c of roomClients(room.code)) {
      c.sendJson({
        type: 'room-state',
        room: manager.snapshotForClient(room, c.playerId, c.role || 'player'),
        lanUrls: urls,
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

  function broadcastPlayers(room, eventKind = 'players', excludeClient = null, extra = {}) {
    const players = publicPlayersList(room);
    const observers = manager.publicObserversList(room);
    const sessionTotals = manager.publicSessionTotals(room);
    const departedPlayers = manager.publicDepartedPlayers(room);
    for (const c of roomClients(room.code)) {
      if (c === excludeClient) continue;
      c.sendJson({
        type: 'players',
        event: eventKind,
        hostId: room.hostId,
        players,
        observers,
        sessionTotals,
        departedPlayers,
        ...extra,
      });
    }
  }

  function soloObserversPayload(solo) {
    const list = [];
    for (const obs of solo.observers.values()) {
      list.push({ id: obs.id, name: obs.name, invited: Boolean(obs.invited) });
    }
    return list;
  }

  function notifySoloObserversList(solo) {
    const observers = soloObserversPayload(solo);
    if (!solo.client.closed) {
      solo.client.sendJson({ type: 'solo-observers', code: solo.code, observers });
    }
    for (const obs of solo.observers.values()) {
      if (!obs.client.closed) {
        obs.client.sendJson({
          type: 'observe-solo-observers',
          code: solo.code,
          hostName: solo.name,
          observers,
        });
      }
    }
  }

  function validateSoloView(rawView, soloConfig) {
    if (!rawView || typeof rawView !== 'object' || Array.isArray(rawView)) return null;
    if (rawView.width !== soloConfig.width || rawView.height !== soloConfig.height || rawView.mines !== soloConfig.mines) {
      return null;
    }
    const size = soloConfig.width * soloConfig.height;
    if (!['ready', 'playing', 'won', 'lost'].includes(rawView.state)) return null;
    if (typeof rawView.cellsState !== 'string' || rawView.cellsState.length !== size) return null;
    const pattern = rawView.state === 'lost' ? /^[0-8F.MHW]+$/ : /^[0-8F.]+$/;
    if (!pattern.test(rawView.cellsState)) return null;
    const gameNumber = Number.isInteger(rawView.gameNumber) && rawView.gameNumber >= 0
      ? Math.min(rawView.gameNumber, 1000000) : 0;
    const elapsedMs = typeof rawView.elapsedMs === 'number' && Number.isFinite(rawView.elapsedMs) && rawView.elapsedMs >= 0
      ? Math.min(Math.round(rawView.elapsedMs), 86400000) : 0;
    const flagsCount = Number.isInteger(rawView.flagsCount) && rawView.flagsCount >= 0
      ? Math.min(rawView.flagsCount, size) : 0;
    const revealedCount = Number.isInteger(rawView.revealedCount) && rawView.revealedCount >= 0
      ? Math.min(rawView.revealedCount, size) : 0;
    const guardianAngelCount = Number.isInteger(rawView.guardianAngelCount) && rawView.guardianAngelCount >= 0
      ? Math.min(rawView.guardianAngelCount, 10000) : 0;
    const genCheck = validateGeneratorConfig(rawView.generator, soloConfig);
    const generator = genCheck.ok ? genCheck.generator : { id: 'uniform', params: {} };
    return {
      width: soloConfig.width,
      height: soloConfig.height,
      mines: soloConfig.mines,
      generator,
      guardianAngel: Boolean(rawView.guardianAngel),
      state: rawView.state,
      gameNumber,
      elapsedMs,
      flagsCount,
      revealedCount,
      guardianAngelCount,
      cellsState: rawView.cellsState,
    };
  }

  function clearClientSoloObservationFields(client) {
    client.observingSoloCode = null;
    client.soloObserverId = null;
    client.soloObserverName = null;
  }

  function detachFromSoloObservation(client) {
    if (client.observingSoloCode === null || client.soloObserverId === null) return false;
    const code = client.observingSoloCode;
    const obsId = client.soloObserverId;
    clearClientSoloObservationFields(client);
    const solo = liveSoloEntries.get(code);
    if (!solo) return false;
    const deleted = solo.observers.delete(obsId);
    if (deleted) notifySoloObserversList(solo);
    return deleted;
  }

  function cancelPendingHandoff(code, errorCode, errorMessage) {
    const pending = pendingHandoffs.get(code);
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingHandoffs.delete(code);
    for (const j of pending.joiners) {
      if (j.fromObserverId) clearClientSoloObservationFields(j.client);
      if (!j.client.closed) sendWsError(j.client, errorCode, errorMessage);
    }
  }

  function removeWaitingJoiner(client) {
    for (const [code, pending] of pendingHandoffs) {
      const next = pending.joiners.filter((j) => j.client !== client);
      if (next.length !== pending.joiners.length) {
        pending.joiners = next;
        if (next.length === 0) {
          clearTimeout(pending.timer);
          pendingHandoffs.delete(code);
        }
      }
    }
  }

  function notifyAndClearSoloObservers(solo, code, reason, message, excludeClients = null) {
    if (!solo || solo.observers.size === 0) return;
    for (const obs of solo.observers.values()) {
      const c = obs.client;
      clearClientSoloObservationFields(c);
      if (excludeClients && excludeClients.has(c)) continue;
      if (!c.closed) c.sendJson({ type: 'observe-ended', code, reason, message });
    }
    solo.observers.clear();
  }

  function removeSoloPresence(client, reason = 'withdrawn') {
    let changed = false;
    if (client.presenceCode !== null) {
      const code = client.presenceCode;
      client.presenceCode = null;
      const existing = liveSoloEntries.get(code);
      const joinerClients = new Set();
      if (reason !== 'handoff-complete') {
        const pending = pendingHandoffs.get(code);
        if (pending) {
          for (const j of pending.joiners) joinerClients.add(j.client);
        }
        const errorCode = reason === 'room_closed' ? 'room_closed' : 'room_unavailable';
        const errorMsg = reason === 'room_closed'
          ? 'The room owner turned off others joining.'
          : 'That game is no longer available to join.';
        cancelPendingHandoff(code, errorCode, errorMsg);
      }
      if (existing && existing.client === client) {
        liveSoloEntries.delete(code);
        changed = true;
        if (reason !== 'handoff-complete') {
          const obsMsg = reason === 'room_closed'
            ? 'The player made their game private.'
            : 'That game is no longer open to observe.';
          notifyAndClearSoloObservers(existing, code, reason, obsMsg, joinerClients);
          if (!client.closed) client.sendJson({ type: 'solo-observers', code, observers: [] });
        }
      }
    }
    return changed;
  }

  function detachClientFromRoom(client) {
    if (client.roomCode === null || client.playerId === null) return false;
    const room = manager.getRoom(client.roomCode);
    const oldId = client.playerId;
    const oldRole = client.role || 'player';
    client.roomCode = null;
    client.playerId = null;
    client.role = null;
    if (!room) return false;
    if (oldRole === 'observer') {
      const res = manager.leaveObserver(room, oldId);
      if (res.removed) broadcastPlayers(room, 'observer-left');
      return Boolean(res.removed);
    }
    const res = manager.leaveRoom(room, oldId);
    if (res.remainingCount > 0) {
      if (res.hostChanged) {
        const newHost = roomClients(room.code).find((c) => c.role !== 'observer' && c.playerId === room.hostId);
        if (newHost) roomCreatorIp.set(room.code, newHost.ip);
      }
      broadcastPlayers(room, 'left');
    } else {
      for (const peer of roomClients(room.code)) {
        peer.roomCode = null;
        peer.playerId = null;
        peer.role = null;
        peer.sendJson({
          type: 'observe-ended',
          code: room.code,
          reason: 'host_left',
          message: 'All players left that game.',
        });
      }
      room.observers = [];
      pruneRoomTracking();
    }
    return true;
  }

  function startSoloHandoff(solo, joinerEntry) {
    const code = solo.code;
    const existingPending = pendingHandoffs.get(code);
    if (existingPending) {
      if (existingPending.joiners.some((j) => j.client === joinerEntry.client)) {
        return true;
      }
      if (1 + existingPending.joiners.length >= MAX_PLAYERS) {
        sendWsError(joinerEntry.client, 'room_full', `Room ${code} already has ${MAX_PLAYERS} players.`);
        return false;
      }
      existingPending.joiners.push(joinerEntry);
      return true;
    }

    const handoffId = crypto.randomBytes(8).toString('hex');
    const timer = setTimeout(() => {
      const entry = pendingHandoffs.get(code);
      if (!entry || entry.handoffId !== handoffId) return;
      pendingHandoffs.delete(code);
      const staleSolo = liveSoloEntries.get(code);
      const joinerSet = new Set(entry.joiners.map((j) => j.client));
      if (staleSolo && staleSolo.client === solo.client) {
        liveSoloEntries.delete(code);
        if (solo.client.presenceCode === code) solo.client.presenceCode = null;
        notifyAndClearSoloObservers(
          staleSolo, code, 'room_unavailable', 'The game owner did not answer in time.', joinerSet);
      }
      for (const j of entry.joiners) {
        if (j.fromObserverId) clearClientSoloObservationFields(j.client);
        if (!j.client.closed) {
          sendWsError(j.client, 'room_unavailable', 'The game owner did not answer in time.');
        }
      }
      scheduleRoomsBroadcast();
    }, HANDOFF_TIMEOUT_MS);
    if (typeof timer.unref === 'function') timer.unref();
    pendingHandoffs.set(code, {
      handoffId,
      code,
      hostClient: solo.client,
      joiners: [joinerEntry],
      timer,
    });
    solo.client.sendJson({
      type: 'handoff-request',
      handoffId,
      code,
      joinerName: sanitizePlayerName(joinerEntry.name, 2),
      fromInvite: Boolean(joinerEntry.fromObserverId),
    });
    return true;
  }

  function handleWsMessage(client, text) {
    let parsedType = null;
    let msg;
    try {
      msg = JSON.parse(text);
      if (msg && typeof msg === 'object' && !Array.isArray(msg) && typeof msg.type === 'string') {
        parsedType = msg.type;
      }
    } catch {
      if (!consumeToken(client.cmdBucket, limits.commandBurst, limits.commandRatePerSec, now())) {
        client.rateViolations++;
        if (client.rateViolations > limits.maxRateViolations) {
          client.close(1008, 'rate limit exceeded');
          return;
        }
        sendWsError(client, 'rate_limited', 'Too many messages; slow down.');
        return;
      }
      sendWsError(client, 'invalid_json', 'Malformed JSON message.');
      return;
    }

    if (parsedType === 'cursor' || parsedType === 'solo-cursor') {
      if (!consumeToken(client.cursorBucket, limits.cursorBurst, limits.cursorRatePerSec, now())) {
        return;
      }
    } else if (parsedType === 'solo-view') {
      if (!consumeToken(client.viewBucket, limits.cursorBurst, limits.cursorRatePerSec, now())) {
        return;
      }
    } else if (!consumeToken(client.cmdBucket, limits.commandBurst, limits.commandRatePerSec, now())) {
      client.rateViolations++;
      if (client.rateViolations > limits.maxRateViolations) {
        client.close(1008, 'rate limit exceeded');
        return;
      }
      // A leave over the limit still counts against the socket but is carried
      // out: the page has already left and drops room traffic until `left`, so
      // refusing it would keep the seat and swallow the next join's replies.
      if (parsedType !== 'leave') {
        sendWsError(client, 'rate_limited', 'Too many messages; slow down.');
        return;
      }
    }

    if (parsedType === null) {
      sendWsError(client, 'invalid_message', 'Message must be an object with a string type.');
      return;
    }

    if (client.protocolMismatch !== null) {
      // A page of another version: every command gets the reload reason
      // again (cursor and view streams are dropped), and nothing reaches rooms.
      if (parsedType !== 'cursor' && parsedType !== 'solo-cursor' && parsedType !== 'solo-view') {
        sendWsError(client, 'protocol_mismatch', client.protocolMismatch, { protocol: COOP_PROTOCOL_VERSION });
      }
      return;
    }

    if (msg.type === 'presence') {
      if (client.roomCode !== null || client.observingSoloCode !== null) return;
      if (msg.active === false) {
        const changed = removeSoloPresence(client, 'room_closed');
        client.sendJson({ type: 'presence-ack', code: null });
        if (changed) scheduleRoomsBroadcast();
        return;
      }
      const cfg = validBoardConfig(msg.config);
      if (cfg === null) {
        sendWsError(client, 'invalid_config', 'Invalid board dimensions or mine count.');
        return;
      }
      const genCheck = validateGeneratorConfig(msg.generator, cfg);
      if (!genCheck.ok) {
        sendWsError(client, genCheck.code, genCheck.message);
        return;
      }
      if (!['ready', 'playing', 'won', 'lost'].includes(msg.state)) {
        sendWsError(client, 'invalid_state', 'Invalid game state for presence.');
        return;
      }
      if (client.presenceCode === null) {
        if (liveSoloEntries.size >= limits.maxTotalSoloPresence) {
          sendWsError(client, 'too_many_presence', 'Too many public solo games active right now.');
          return;
        }
        if (countSoloPresenceForIp(client.ip) >= limits.maxSoloPresencePerIp) {
          sendWsError(client, 'too_many_presence', 'Too many open solo games from your network.');
          return;
        }
        client.presenceCode = allocateUniqueCode();
        if (client.defaultSoloSeq === 0) client.defaultSoloSeq = nextSoloPlayerSeq++;
      }
      const prev = liveSoloEntries.get(client.presenceCode);
      const sameBoardSpec = prev
        && prev.config.width === cfg.width
        && prev.config.height === cfg.height
        && prev.config.mines === cfg.mines
        && JSON.stringify(prev.generator) === JSON.stringify(genCheck.generator);
      const nextEntry = {
        code: client.presenceCode,
        client,
        ip: client.ip,
        name: sanitizePlayerName(msg.name, client.defaultSoloSeq || 1),
        config: cfg,
        generator: genCheck.generator,
        guardianAngel: Boolean(msg.guardianAngel),
        state: msg.state,
        observers: prev ? prev.observers : new Map(),
        lastBoardView: sameBoardSpec ? prev.lastBoardView : null,
      };
      const visibleChanged = !prev
        || prev.name !== nextEntry.name
        || prev.state !== nextEntry.state
        || prev.guardianAngel !== nextEntry.guardianAngel
        || !sameBoardSpec;
      liveSoloEntries.set(client.presenceCode, nextEntry);
      client.sendJson({ type: 'presence-ack', code: nextEntry.code, name: nextEntry.name });
      if (prev && prev.name !== nextEntry.name && nextEntry.observers.size > 0) {
        notifySoloObserversList(nextEntry);
      }
      if (visibleChanged) scheduleRoomsBroadcast();
      return;
    }

    if (msg.type === 'solo-view') {
      if (client.roomCode !== null || client.presenceCode === null) return;
      const solo = liveSoloEntries.get(client.presenceCode);
      if (!solo || solo.client !== client) return;
      const cleanView = validateSoloView(msg.view, solo.config);
      if (cleanView === null) {
        sendWsError(client, 'invalid_solo_view', 'Invalid solo board snapshot.');
        return;
      }
      solo.lastBoardView = cleanView;
      if (solo.observers.size > 0) {
        const update = {
          type: 'observe-solo-update',
          code: solo.code,
          hostName: solo.name,
          view: cleanView,
        };
        for (const obs of solo.observers.values()) {
          if (!obs.client.closed) obs.client.sendJson(update);
        }
      }
      return;
    }

    if (msg.type === 'solo-cursor') {
      if (client.roomCode !== null || client.presenceCode === null) return;
      const solo = liveSoloEntries.get(client.presenceCode);
      if (!solo || solo.client !== client || solo.observers.size === 0) return;
      const inside = Boolean(msg.inside);
      const col = typeof msg.col === 'number' && Number.isFinite(msg.col)
        ? Math.max(-2, Math.min(solo.config.width + 2, msg.col)) : 0;
      const row = typeof msg.row === 'number' && Number.isFinite(msg.row)
        ? Math.max(-2, Math.min(solo.config.height + 2, msg.row)) : 0;
      const packet = {
        type: 'cursor',
        playerId: 'solo-host',
        name: solo.name,
        color: PLAYER_COLORS[0],
        col: Math.round(col * 100) / 100,
        row: Math.round(row * 100) / 100,
        inside,
      };
      for (const obs of solo.observers.values()) {
        if (!obs.client.closed) obs.client.sendJson(packet);
      }
      return;
    }

    if (msg.type === 'handoff-decline') {
      const pending = [...pendingHandoffs.values()].find(
        (p) => p.hostClient === client && p.handoffId === msg.handoffId);
      if (!pending) return;
      clearTimeout(pending.timer);
      pendingHandoffs.delete(pending.code);
      const solo = liveSoloEntries.get(pending.code);
      const errorCode = msg.reason === 'room_closed' ? 'room_closed' : 'room_unavailable';
      const errorMsg = msg.reason === 'room_closed'
        ? 'The room owner turned off others joining.'
        : 'That game is no longer available to join.';
      const joinerSet = new Set(pending.joiners.map((j) => j.client));
      if (msg.reason === 'room_closed') {
        if (solo && solo.client === client) {
          liveSoloEntries.delete(pending.code);
          notifyAndClearSoloObservers(
            solo, pending.code, 'room_closed', 'The player made their game private.', joinerSet);
        }
        if (client.presenceCode === pending.code) client.presenceCode = null;
        for (const j of pending.joiners) {
          if (j.fromObserverId) clearClientSoloObservationFields(j.client);
          if (!j.client.closed) sendWsError(j.client, errorCode, errorMsg);
        }
      } else {
        for (const j of pending.joiners) {
          if (j.fromObserverId && solo) {
            const obs = solo.observers.get(j.fromObserverId);
            if (obs) obs.invited = false;
          }
          if (!j.client.closed) sendWsError(j.client, errorCode, errorMsg);
        }
        if (solo) notifySoloObserversList(solo);
      }
      scheduleRoomsBroadcast();
      return;
    }

    if (msg.type === 'handoff-state') {
      const pending = [...pendingHandoffs.values()].find(
        (p) => p.hostClient === client && p.handoffId === msg.handoffId);
      if (!pending) {
        sendWsError(client, 'handoff_expired', 'Join request already expired.');
        return;
      }
      clearTimeout(pending.timer);
      pendingHandoffs.delete(pending.code);
      const soloEntry = liveSoloEntries.get(pending.code);
      const soloObserversBefore = soloEntry ? [...soloEntry.observers.values()] : [];
      if (soloEntry && soloEntry.client === client) liveSoloEntries.delete(pending.code);
      if (client.presenceCode === pending.code) client.presenceCode = null;
      const joinerSet = new Set(pending.joiners.map((j) => j.client));

      if (msg.allowJoin === false) {
        if (soloEntry) {
          notifyAndClearSoloObservers(
            soloEntry, pending.code, 'room_closed', 'The player made their game private.', joinerSet);
        }
        for (const j of pending.joiners) {
          if (j.fromObserverId) clearClientSoloObservationFields(j.client);
          if (!j.client.closed) {
            sendWsError(j.client, 'room_closed', 'The room owner turned off others joining.');
          }
        }
        scheduleRoomsBroadcast();
        return;
      }
      if (countRoomsForIp(client.ip) >= limits.maxRoomsPerIp) {
        sendWsError(client, 'too_many_rooms_for_ip', 'Too many active rooms from your network.');
        if (soloEntry) {
          notifyAndClearSoloObservers(
            soloEntry, pending.code, 'room_unavailable', 'Could not start shared room from that game.', joinerSet);
        }
        for (const j of pending.joiners) {
          if (j.fromObserverId) clearClientSoloObservationFields(j.client);
          if (!j.client.closed) {
            sendWsError(j.client, 'room_unavailable', 'Could not start shared room from that game.');
          }
        }
        scheduleRoomsBroadcast();
        return;
      }

      detachClientFromRoom(client);
      const created = manager.createRoomFromHandoff({
        code: pending.code,
        hostName: msg.name || (soloEntry ? soloEntry.name : ''),
        allowJoin: true,
        config: msg.config,
        generator: msg.generator,
        guardianAngel: msg.guardianAngel,
        snapshot: msg.snapshot,
      });
      if (!created.ok) {
        sendWsError(client, created.code, created.message);
        if (soloEntry) {
          notifyAndClearSoloObservers(
            soloEntry, pending.code, 'handoff_failed', 'Could not observe that board: ' + created.message, joinerSet);
        }
        for (const j of pending.joiners) {
          if (j.fromObserverId) clearClientSoloObservationFields(j.client);
          if (!j.client.closed) {
            sendWsError(j.client, 'handoff_failed', 'Could not join that board: ' + created.message);
          }
        }
        scheduleRoomsBroadcast();
        return;
      }

      roomCreatorIp.set(created.room.code, client.ip);
      client.roomCode = created.room.code;
      client.playerId = created.player.id;
      client.role = 'player';

      const joinedClients = [];
      const joinedNames = [];
      const promotedSet = new Set();
      for (const j of pending.joiners) {
        if (j.client.closed) continue;
        clearClientSoloObservationFields(j.client);
        detachClientFromRoom(j.client);
        removeSoloPresence(j.client, 'joined');
        const jres = manager.joinRoom(created.room.code, { name: j.name });
        if (!jres.ok) {
          sendWsError(j.client, jres.code, jres.message);
          promotedSet.add(j.client);
          continue;
        }
        j.client.roomCode = created.room.code;
        j.client.playerId = jres.player.id;
        j.client.role = 'player';
        joinedClients.push(j.client);
        joinedNames.push(jres.player.name);
        promotedSet.add(j.client);
      }

      const migratedObservers = [];
      for (const obs of soloObserversBefore) {
        if (obs.client.closed || promotedSet.has(obs.client)) continue;
        clearClientSoloObservationFields(obs.client);
        detachClientFromRoom(obs.client);
        removeSoloPresence(obs.client, 'joined');
        const ores = manager.observeRoom(created.room.code, {
          name: obs.name,
          forcedId: obs.id,
          invitedBy: obs.invited
            ? { playerId: created.player.id, playerName: created.player.name, atMs: now() }
            : null,
          bypassAllowJoin: true,
        });
        if (!ores.ok) {
          obs.client.sendJson({
            type: 'observe-ended',
            code: created.room.code,
            reason: ores.code,
            message: ores.message,
          });
          continue;
        }
        obs.client.roomCode = created.room.code;
        obs.client.playerId = ores.observer.id;
        obs.client.role = 'observer';
        migratedObservers.push(obs.client);
      }

      const urls = shareUrls();
      client.sendJson({
        type: 'room-state',
        room: manager.snapshotForClient(created.room, client.playerId, 'player'),
        lanUrls: urls,
        ...(joinedNames.length > 0 ? { joinedNotice: joinedNames.join(', ') + ' joined your game' } : {}),
      });
      for (const jc of joinedClients) {
        jc.sendJson({
          type: 'room-state',
          room: manager.snapshotForClient(created.room, jc.playerId, 'player'),
          lanUrls: urls,
        });
      }
      for (const oc of migratedObservers) {
        oc.sendJson({
          type: 'room-state',
          room: manager.snapshotForClient(created.room, oc.playerId, 'observer'),
          lanUrls: urls,
        });
      }
      scheduleRoomsBroadcast();
      return;
    }

    if (msg.type === 'create') {
      if (countRoomsForIp(client.ip) >= limits.maxRoomsPerIp) {
        sendWsError(client, 'too_many_rooms_for_ip', 'Too many active rooms from your network.');
        return;
      }
      removeWaitingJoiner(client);
      const obsChanged = detachFromSoloObservation(client);
      const removedSolo = removeSoloPresence(client, 'created');
      const detached = detachClientFromRoom(client);
      const res = manager.createRoom({
        config: msg.config,
        generator: msg.generator,
        guardianAngel: msg.guardianAngel,
        hostName: msg.name,
        allowJoin: msg.allowJoin === undefined ? true : Boolean(msg.allowJoin),
      });
      if (!res.ok) {
        if (obsChanged || removedSolo || detached) scheduleRoomsBroadcast();
        sendWsError(client, res.code, res.message);
        return;
      }
      roomCreatorIp.set(res.room.code, client.ip);
      client.roomCode = res.room.code;
      client.playerId = res.player.id;
      client.role = 'player';
      client.sendJson({
        type: 'room-state',
        room: manager.snapshotForClient(res.room, res.player.id, 'player'),
        lanUrls: shareUrls(),
      });
      scheduleRoomsBroadcast();
      return;
    }

    if (msg.type === 'join') {
      const code = normalizeRoomCode(msg.code);
      if (code === null) {
        sendWsError(client, 'invalid_room_code', 'Room code must be 4 letters or numbers.');
        return;
      }
      const existingRoom = manager.getRoom(code);
      if (existingRoom) {
        if (client.roomCode === code && client.role !== 'observer') {
          client.sendJson({
            type: 'room-state',
            room: manager.snapshotForClient(existingRoom, client.playerId, 'player'),
            lanUrls: shareUrls(),
          });
          return;
        }
        if (client.roomCode !== code || client.role === 'observer') {
          if (!existingRoom.allowJoin) {
            sendWsError(client, 'room_closed', 'The room owner turned off others joining.');
            return;
          }
          if (existingRoom.players.length >= MAX_PLAYERS) {
            sendWsError(client, 'room_full', `Room ${code} already has ${MAX_PLAYERS} players.`);
            return;
          }
        }
        removeWaitingJoiner(client);
        detachFromSoloObservation(client);
        removeSoloPresence(client, 'joined');
        detachClientFromRoom(client);
        const res = manager.joinRoom(code, { name: msg.name });
        if (!res.ok) {
          scheduleRoomsBroadcast();
          sendWsError(client, res.code, res.message);
          return;
        }
        client.roomCode = res.room.code;
        client.playerId = res.player.id;
        client.role = 'player';
        client.sendJson({
          type: 'room-state',
          room: manager.snapshotForClient(res.room, res.player.id, 'player'),
          lanUrls: shareUrls(),
        });
        broadcastPlayers(res.room, 'joined', client);
        scheduleRoomsBroadcast();
        return;
      }

      const existingPending = pendingHandoffs.get(code);
      if (existingPending) {
        if (existingPending.hostClient === client) {
          sendWsError(client, 'cannot_join_self', 'You cannot join your own solo game.');
          return;
        }
        if (existingPending.joiners.some((j) => j.client === client)) {
          return;
        }
        if (1 + existingPending.joiners.length >= MAX_PLAYERS) {
          sendWsError(client, 'room_full', `Room ${code} already has ${MAX_PLAYERS} players.`);
          return;
        }
        removeWaitingJoiner(client);
        const obsChanged = detachFromSoloObservation(client);
        const soloChanged = removeSoloPresence(client, 'joined');
        const roomChanged = detachClientFromRoom(client);
        existingPending.joiners.push({ client, name: msg.name });
        if (obsChanged || soloChanged || roomChanged) scheduleRoomsBroadcast();
        return;
      }

      const solo = liveSoloEntries.get(code);
      if (solo) {
        if (solo.client === client) {
          sendWsError(client, 'cannot_join_self', 'You cannot join your own solo game.');
          return;
        }
        if (countRoomsForIp(solo.ip) >= limits.maxRoomsPerIp) {
          sendWsError(client, 'room_unavailable', 'That host already has too many active rooms.');
          return;
        }
        removeWaitingJoiner(client);
        const obsChanged = detachFromSoloObservation(client);
        const soloChanged = removeSoloPresence(client, 'joined');
        const roomChanged = detachClientFromRoom(client);
        startSoloHandoff(solo, { client, name: msg.name });
        if (obsChanged || soloChanged || roomChanged) scheduleRoomsBroadcast();
        return;
      }

      sendWsError(client, 'room_not_found', `Room ${code} was not found.`);
      return;
    }

    if (msg.type === 'observe') {
      const code = normalizeRoomCode(msg.code);
      if (code === null) {
        sendWsError(client, 'invalid_room_code', 'Room code must be 4 letters or numbers.');
        return;
      }
      const existingRoom = manager.getRoom(code);
      if (existingRoom) {
        if (client.roomCode === code && client.role !== 'observer') {
          sendWsError(client, 'cannot_observe_own_room', 'You are already playing in that room.');
          return;
        }
        if (!existingRoom.allowJoin) {
          sendWsError(client, 'room_closed', 'The room owner turned off others joining.');
          return;
        }
        if (existingRoom.observers.length >= MAX_OBSERVERS) {
          sendWsError(client, 'observers_full', `Room ${code} already has ${MAX_OBSERVERS} observers.`);
          return;
        }
        removeWaitingJoiner(client);
        detachFromSoloObservation(client);
        removeSoloPresence(client, 'joined');
        detachClientFromRoom(client);
        const res = manager.observeRoom(code, { name: msg.name });
        if (!res.ok) {
          scheduleRoomsBroadcast();
          sendWsError(client, res.code, res.message);
          return;
        }
        client.roomCode = res.room.code;
        client.playerId = res.observer.id;
        client.role = 'observer';
        client.sendJson({
          type: 'room-state',
          room: manager.snapshotForClient(res.room, res.observer.id, 'observer'),
          lanUrls: shareUrls(),
        });
        broadcastPlayers(res.room, 'observer-joined', client);
        scheduleRoomsBroadcast();
        return;
      }

      const solo = liveSoloEntries.get(code);
      if (solo) {
        if (solo.client === client) {
          sendWsError(client, 'cannot_observe_self', 'You cannot observe your own solo game.');
          return;
        }
        if (solo.observers.size >= MAX_OBSERVERS) {
          sendWsError(client, 'observers_full', `Game ${code} already has ${MAX_OBSERVERS} observers.`);
          return;
        }
        removeWaitingJoiner(client);
        detachFromSoloObservation(client);
        removeSoloPresence(client, 'joined');
        detachClientFromRoom(client);
        const obsId = crypto.randomBytes(8).toString('hex');
        const obsName = sanitizePlayerName(msg.name, solo.observers.size + 1);
        solo.observers.set(obsId, { id: obsId, client, name: obsName, invited: false });
        client.observingSoloCode = code;
        client.soloObserverId = obsId;
        client.soloObserverName = obsName;
        client.sendJson({
          type: 'observe-solo-state',
          code,
          hostName: solo.name,
          config: solo.config,
          generator: solo.generator,
          guardianAngel: solo.guardianAngel,
          view: solo.lastBoardView,
          observers: soloObserversPayload(solo),
          selfId: obsId,
          invited: false,
        });
        notifySoloObserversList(solo);
        if (!solo.client.closed) solo.client.sendJson({ type: 'solo-view-request', code });
        scheduleRoomsBroadcast();
        return;
      }

      sendWsError(client, 'room_not_found', `Room ${code} was not found.`);
      return;
    }

    if (msg.type === 'invite-observer') {
      if (client.roomCode === null && client.presenceCode !== null) {
        const solo = liveSoloEntries.get(client.presenceCode);
        if (!solo || solo.client !== client) {
          sendWsError(client, 'not_allowed', 'Solo game is no longer open.');
          return;
        }
        const obs = typeof msg.observerId === 'string' ? solo.observers.get(msg.observerId) : null;
        if (!obs) {
          sendWsError(client, 'observer_not_found', 'Observer was not found.');
          return;
        }
        obs.invited = true;
        if (!obs.client.closed) {
          obs.client.sendJson({
            type: 'invite-received',
            code: solo.code,
            fromName: solo.name,
            fromId: null,
          });
        }
        notifySoloObserversList(solo);
        return;
      }
      if (client.roomCode !== null && client.role === 'player') {
        const room = manager.getRoom(client.roomCode);
        if (!room) {
          sendWsError(client, 'room_not_found', 'That room no longer exists.');
          return;
        }
        const res = manager.inviteObserver(room, client.playerId, msg.observerId);
        if (!res.ok) {
          sendWsError(client, res.code, res.message);
          return;
        }
        const target = roomClients(room.code).find(
          (c) => c.role === 'observer' && c.playerId === msg.observerId);
        if (target) {
          target.sendJson({
            type: 'invite-received',
            code: room.code,
            fromName: res.inviter.name,
            fromId: res.inviter.id,
          });
        }
        broadcastPlayers(room, 'observer-invited');
        return;
      }
      sendWsError(client, 'not_allowed', 'Only active players can invite observers.');
      return;
    }

    if (msg.type === 'accept-invite') {
      if (client.observingSoloCode !== null) {
        const solo = liveSoloEntries.get(client.observingSoloCode);
        const obs = solo ? solo.observers.get(client.soloObserverId) : null;
        if (!solo || !obs) {
          clearClientSoloObservationFields(client);
          sendWsError(client, 'room_not_found', 'That game is no longer available.');
          return;
        }
        if (!obs.invited) {
          sendWsError(client, 'no_invite', 'You have not been invited to play in this game.');
          return;
        }
        if (countRoomsForIp(solo.ip) >= limits.maxRoomsPerIp) {
          sendWsError(client, 'room_unavailable', 'That host already has too many active rooms.');
          return;
        }
        startSoloHandoff(solo, { client, name: obs.name, fromObserverId: obs.id });
        return;
      }
      if (client.roomCode !== null && client.role === 'observer') {
        const room = manager.getRoom(client.roomCode);
        if (!room) {
          client.roomCode = null;
          client.playerId = null;
          client.role = null;
          sendWsError(client, 'room_not_found', 'That room no longer exists.');
          return;
        }
        const res = manager.acceptInvite(room, client.playerId);
        if (!res.ok) {
          sendWsError(client, res.code, res.message);
          return;
        }
        // A returning name resumes its departed player's id, not the observer's.
        client.playerId = res.player.id;
        client.role = 'player';
        client.sendJson({
          type: 'room-state',
          room: manager.snapshotForClient(room, client.playerId, 'player'),
          lanUrls: shareUrls(),
          joinedNotice: 'You joined the game.',
        });
        broadcastPlayers(room, 'promoted', client, { promotedName: res.player.name });
        scheduleRoomsBroadcast();
        return;
      }
      if (client.roomCode !== null && client.role === 'player') {
        return;
      }
      sendWsError(client, 'no_invite', 'No active invite to accept.');
      return;
    }

    if (msg.type === 'decline-invite') {
      if (client.observingSoloCode !== null) {
        const solo = liveSoloEntries.get(client.observingSoloCode);
        const obs = solo ? solo.observers.get(client.soloObserverId) : null;
        if (solo && obs && obs.invited) {
          obs.invited = false;
          notifySoloObserversList(solo);
          if (!solo.client.closed) {
            solo.client.sendJson({
              type: 'invite-declined',
              observerId: obs.id,
              observerName: obs.name,
            });
          }
        }
        return;
      }
      if (client.roomCode !== null && client.role === 'observer') {
        const room = manager.getRoom(client.roomCode);
        if (!room) return;
        const res = manager.declineInvite(room, client.playerId);
        if (!res.ok) return;
        broadcastPlayers(room, 'invite-declined', null, { declinedName: res.observer.name });
        return;
      }
      return;
    }

    if (msg.type === 'kick-observer') {
      if (client.roomCode === null && client.presenceCode !== null) {
        const solo = liveSoloEntries.get(client.presenceCode);
        if (!solo || solo.client !== client) {
          sendWsError(client, 'not_allowed', 'Solo game is no longer open.');
          return;
        }
        const obs = typeof msg.observerId === 'string' ? solo.observers.get(msg.observerId) : null;
        if (!obs) {
          sendWsError(client, 'observer_not_found', 'Observer was not found.');
          return;
        }
        solo.observers.delete(obs.id);
        // An invitation it already accepted must not seat it at the handoff.
        removeWaitingJoiner(obs.client);
        clearClientSoloObservationFields(obs.client);
        if (!obs.client.closed) {
          obs.client.sendJson({
            type: 'kicked',
            code: solo.code,
            message: 'You were removed by the player.',
          });
        }
        notifySoloObserversList(solo);
        scheduleRoomsBroadcast();
        return;
      }
      if (client.roomCode !== null && client.role === 'player') {
        const room = manager.getRoom(client.roomCode);
        if (!room) {
          sendWsError(client, 'room_not_found', 'That room no longer exists.');
          return;
        }
        const res = manager.kickObserver(room, client.playerId, msg.observerId);
        if (!res.ok) {
          sendWsError(client, res.code, res.message);
          return;
        }
        const target = roomClients(room.code).find(
          (c) => c.role === 'observer' && c.playerId === msg.observerId);
        if (target) {
          target.roomCode = null;
          target.playerId = null;
          target.role = null;
          target.sendJson({
            type: 'kicked',
            code: room.code,
            message: 'You were removed from the room by the host.',
          });
        }
        broadcastPlayers(room, 'observer-kicked', null, { kickedName: res.kicked.name });
        scheduleRoomsBroadcast();
        return;
      }
      sendWsError(client, 'not_host', 'Only the room host can remove observers.');
      return;
    }

    if (msg.type === 'leave') {
      removeWaitingJoiner(client);
      const obsChanged = detachFromSoloObservation(client);
      const roomChanged = detachClientFromRoom(client);
      if (obsChanged || roomChanged) scheduleRoomsBroadcast();
      client.sendJson({ type: 'left' });
      return;
    }

    if (msg.type === 'rename' && client.observingSoloCode !== null) {
      const solo = liveSoloEntries.get(client.observingSoloCode);
      const obs = solo ? solo.observers.get(client.soloObserverId) : null;
      if (!solo || !obs) {
        clearClientSoloObservationFields(client);
        sendWsError(client, 'room_not_found', 'That game is no longer open to observe.');
        return;
      }
      const nextName = sanitizePlayerName(msg.name, 1);
      obs.name = nextName;
      client.soloObserverName = nextName;
      notifySoloObserversList(solo);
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
      client.role = null;
      sendWsError(client, 'room_not_found', 'That room no longer exists.');
      return;
    }

    if (msg.type === 'rename') {
      if (client.role === 'observer') {
        const res = manager.renameObserver(room, client.playerId, msg.name);
        if (!res.ok) {
          sendWsError(client, res.code, res.message);
          return;
        }
        broadcastPlayers(room, 'observer-renamed');
        return;
      }
      const res = manager.renamePlayer(room, client.playerId, msg.name);
      if (!res.ok) {
        sendWsError(client, res.code, res.message);
        return;
      }
      broadcastPlayers(room, 'renamed');
      scheduleRoomsBroadcast();
      return;
    }

    if (client.role === 'observer') {
      if (msg.type === 'cursor') return;
      sendWsError(client, 'observer_read_only', 'Observers cannot change the board. Wait for an invite or join to play.');
      return;
    }

    if (msg.type === 'set-allow-join') {
      const res = manager.setAllowJoin(room, client.playerId, msg.allowJoin);
      if (!res.ok) {
        sendWsError(client, res.code, res.message);
        return;
      }
      for (const c of roomClients(room.code)) {
        c.sendJson({ type: 'room-meta', allowJoin: res.allowJoin, hostId: room.hostId });
      }
      scheduleRoomsBroadcast();
      return;
    }

    if (msg.type === 'kick') {
      const res = manager.kickPlayer(room, client.playerId, msg.playerId);
      if (!res.ok) {
        sendWsError(client, res.code, res.message);
        return;
      }
      const target = roomClients(room.code).find(
        (c) => c.role !== 'observer' && c.playerId === msg.playerId);
      if (target) {
        target.roomCode = null;
        target.playerId = null;
        target.role = null;
        target.sendJson({
          type: 'kicked',
          code: room.code,
          message: 'You were removed from the room by the host.',
        });
      }
      broadcastPlayers(room, 'kicked', null, { kickedName: res.kicked.name });
      scheduleRoomsBroadcast();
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
      scheduleRoomsBroadcast();
      return;
    }

    if (msg.type === 'new-game') {
      const res = manager.newBoard(room, client.playerId, msg.seenGameNumber);
      if (!res.ok) {
        sendWsError(client, res.code, res.message);
        return;
      }
      if (res.kind === 'new-board') {
        broadcastRoomState(room);
        scheduleRoomsBroadcast();
      } else {
        client.sendJson({ type: 'noop', reason: res.reason, gameNumber: res.gameNumber });
      }
      return;
    }

    if (msg.type === 'reveal' || msg.type === 'flag' || msg.type === 'chord') {
      let res;
      try {
        if (msg.type === 'reveal') {
          res = manager.applyReveal(room, client.playerId, msg.index, msg.seenSeq, msg.gameNumber);
        } else if (msg.type === 'flag') {
          res = manager.applyFlag(room, client.playerId, msg.index, msg.flagged, msg.seenSeq, msg.gameNumber);
        } else {
          res = manager.applyChord(room, client.playerId, msg.index, msg.seenSeq, msg.gameNumber);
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
        client.sendJson({
          type: 'noop',
          reason: res.reason,
          seq: res.seq,
          ...(res.lockoutRemainingMs !== undefined ? { lockoutRemainingMs: res.lockoutRemainingMs } : {}),
          ...(res.staleFlags === true ? { staleFlags: true } : {}),
        });
        return;
      }
      const packet = {
        ...res,
        type: 'patch',
        players: publicPlayersList(room),
        ...(res.finish !== null
          ? { sessionTotals: manager.publicSessionTotals(room), sessionTeam: { ...room.sessionTeam } } : {}),
      };
      for (const c of roomClients(room.code)) {
        c.sendJson(packet);
      }
      if (res.startedAt !== null || res.finish !== null) scheduleRoomsBroadcast();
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
    if (rootRealPath === null) return null;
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
    if (!hostIsAllowed(req.headers.host, allowedPublicHosts)) {
      replyJson(req, res, 403, { error: 'forbidden_host', detail: 'Allowed Host required.' }, 'forbidden_host');
      return;
    }
    const method = req.method || 'GET';
    const safeMethod = method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
    if (!safeMethod) {
      if (!originIsAllowed(req.headers.origin, allowedPublicHosts)) {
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
        protocol: COOP_PROTOCOL_VERSION,
        port: activePort(),
        bind,
        publicOrigin: normalizedPublicOrigin,
        lanUrls: shareUrls(),
        rooms: listAllPublicGames(),
      });
      return;
    }

    if (pathname === '/api/coop/ws') {
      replyJson(req, res, 426, { error: 'upgrade_required', detail: 'WebSocket upgrade required.' }, 'upgrade_required');
      return;
    }

    if (apiOnly) {
      replyJson(req, res, 404, { error: 'not_found', detail: 'Not found.' }, 'not_found');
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
    const clientIp = clientIpOf(req, trustProxy);
    // The HTTP server drops its own socket listeners before 'upgrade', so a
    // refused socket needs its own error listener: a peer resetting it would
    // otherwise end the process. A refusal waits for no FIN from the peer:
    // the socket is destroyed once its short reply is flushed, so a peer
    // cannot hold refused sockets open beside its admitted ones. A reply
    // that cannot flush (queued behind output the peer will not read) is cut
    // off at the close deadline, as an admitted socket's close frame is.
    const refuseUpgrade = (status, text, code) => {
      logRejection(status, code, req);
      socket.on('error', (error) => {
        process.stderr.write(`[coop-server] refused_socket_error code=${error.code || 'unknown'} refusal=${code}\n`);
      });
      if (!socket.writable) {
        socket.destroy();
        return;
      }
      const deadline = setTimeout(() => {
        process.stderr.write(`[coop-server] refused_socket_deadline refusal=${code}\n`);
        socket.destroy();
      }, limits.closeDeadlineMs);
      deadline.unref();
      socket.once('close', () => clearTimeout(deadline));
      socket.once('finish', () => socket.destroy());
      socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Type: text/plain\r\n\r\n${code}\n`);
    };

    let pathname;
    let pageProtocol;
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      pathname = url.pathname;
      pageProtocol = Number(url.searchParams.get('protocol'));
    } catch {
      refuseUpgrade(400, 'Bad Request', 'bad_url');
      return;
    }
    if (pathname !== '/api/coop/ws') {
      refuseUpgrade(404, 'Not Found', 'not_found');
      return;
    }
    if (!hostIsAllowed(req.headers.host, allowedPublicHosts)) {
      refuseUpgrade(403, 'Forbidden', 'forbidden_host');
      return;
    }
    const isPublicRequest = allowedPublicHosts.length > 0 && hostIsPublicMatch(req.headers.host, allowedPublicHosts);
    if (isPublicRequest && (typeof req.headers.origin !== 'string' || !req.headers.origin.trim())) {
      refuseUpgrade(403, 'Forbidden', 'forbidden_origin');
      return;
    }
    if (!originIsAllowed(req.headers.origin, allowedPublicHosts)) {
      refuseUpgrade(403, 'Forbidden', 'forbidden_origin');
      return;
    }
    if (req.headers['sec-fetch-site'] === 'cross-site') {
      refuseUpgrade(403, 'Forbidden', 'cross_site');
      return;
    }
    const mismatched = pageProtocol !== COOP_PROTOCOL_VERSION;
    if (countClients(mismatched) >= limits.maxTotalClients
        || countClients(mismatched, clientIp) >= limits.maxClientsPerIp) {
      refuseUpgrade(429, 'Too Many Requests', 'too_many_connections');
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
      ip: clientIp,
      limits,
      onMessage: handleWsMessage,
      onClose: (c) => {
        clients.delete(c);
        removeWaitingJoiner(c);
        const obsChanged = detachFromSoloObservation(c);
        const soloChanged = removeSoloPresence(c, 'disconnected');
        const roomChanged = detachClientFromRoom(c);
        if (obsChanged || soloChanged || roomChanged) scheduleRoomsBroadcast();
      },
      onSocketClosed: (c) => admitted.delete(c),
    });
    clients.add(conn);
    admitted.add(conn);
    if (mismatched) {
      // Kept open rather than refused or closed: a page loaded before this
      // check shows "Disconnected" on close, so it would lose the reason. It
      // gets the reason now and on each command, and no room traffic.
      conn.protocolMismatch = Number.isInteger(pageProtocol) && pageProtocol > COOP_PROTOCOL_VERSION
        ? PROTOCOL_MESSAGE_PAGE_NEWER : PROTOCOL_MESSAGE_SERVER_NEWER;
      sendWsError(conn, 'protocol_mismatch', conn.protocolMismatch, { protocol: COOP_PROTOCOL_VERSION });
      return;
    }
    // The page sends nothing until hello: a server without it is of another version.
    conn.sendJson({ type: 'hello' });
    conn.sendJson({ type: 'rooms', rooms: listAllPublicGames() });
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
    const beforeRooms = manager.rooms.size;
    pruneRoomTracking();
    if (manager.rooms.size !== beforeRooms) scheduleRoomsBroadcast();
  }, HEARTBEAT_INTERVAL_MS);
  if (typeof heartbeat.unref === 'function') heartbeat.unref();

  const origClose = server.close.bind(server);
  server.close = (cb) => {
    clearInterval(heartbeat);
    if (roomsBroadcastTimer !== null) {
      clearImmediate(roomsBroadcastTimer);
      roomsBroadcastTimer = null;
    }
    for (const pending of pendingHandoffs.values()) clearTimeout(pending.timer);
    pendingHandoffs.clear();
    liveSoloEntries.clear();
    for (const c of [...clients]) c.close(1001, 'server shutting down');
    return origClose(cb);
  };

  return { server, manager, clients, liveSoloEntries };
}

function parseCliArgs(argv) {
  let bind = DEFAULT_BIND;
  let port = DEFAULT_PORT;
  let dir = __dirname;
  const publicHosts = [];
  let publicOrigin = null;
  let apiOnly = false;
  let trustProxy = false;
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
    } else if (arg === '--public-host' && i + 1 < argv.length) {
      publicHosts.push(argv[++i]);
    } else if (arg === '--public-origin' && i + 1 < argv.length) {
      publicOrigin = normalizePublicOrigin(argv[++i]);
    } else if (arg === '--api-only') {
      apiOnly = true;
    } else if (arg === '--trust-proxy') {
      trustProxy = true;
    } else {
      throw new Error('Unknown or incomplete argument: ' + arg);
    }
  }
  return { bind, port, dir, publicHosts, publicOrigin, apiOnly, trustProxy };
}

if (require.main === module) {
  const { bind, port, dir, publicHosts, publicOrigin, apiOnly, trustProxy } = parseCliArgs(process.argv.slice(2));
  const { server } = createCoopServer({ bind, port, rootDir: dir, publicHosts, publicOrigin, apiOnly, trustProxy });
  server.listen(port, bind, () => {
    const actualPort = server.address().port;
    const urls = publicOrigin ? [publicOrigin + '/'] : discoverLanUrls(actualPort, bind);
    process.stdout.write(`minesweeper-friendly co-op server listening on http://${bind}:${actualPort}/ (${apiOnly ? 'api-only' : 'static+api'}; share: ${urls.join(', ')})\n`);
  });
}

module.exports = {
  COOP_PROTOCOL_VERSION,
  DEFAULT_LIMITS,
  MAX_WS_FRAGMENTS,
  WsConnection,
  hostIsAllowed,
  originIsAllowed,
  clientIpOf,
  discoverLanUrls,
  createCoopServer,
  parseCliArgs,
};
