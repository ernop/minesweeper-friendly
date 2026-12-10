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
const HEARTBEAT_INTERVAL_MS = 20000;
const HEARTBEAT_TIMEOUT_MS = 45000;
const HANDOFF_TIMEOUT_MS = 3000;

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
  constructor(socket, { onMessage, onClose, now = Date.now, ip = 'unknown', limits = DEFAULT_LIMITS }) {
    this.socket = socket;
    this.onMessage = onMessage;
    this.onClose = onClose;
    this.now = now;
    this.ip = ip;
    this.buffer = Buffer.alloc(0);
    this.fragments = [];
    this.fragmentBytes = 0;
    this.expectingContinuation = false;
    this.closed = false;
    this.lastSeenAt = now();
    this.roomCode = null;
    this.playerId = null;
    this.presenceCode = null;
    this.defaultSoloSeq = 0;
    this.cursorBucket = { tokens: limits.cursorBurst, lastAt: this.lastSeenAt };
    this.cmdBucket = { tokens: limits.commandBurst, lastAt: this.lastSeenAt };
    this.rateViolations = 0;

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
  const liveSoloEntries = new Map(); // code -> { code, client, ip, name, config, generator, guardianAngel, state }
  const pendingHandoffs = new Map(); // code -> { handoffId, code, hostClient, joiners: [{ client, name }], timer }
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

  function countClientsForIp(ip) {
    let count = 0;
    for (const c of clients) {
      if (!c.closed && c.ip === ip) count++;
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
      if (!c.closed) c.sendJson(payload);
    }
  }

  function scheduleRoomsBroadcast() {
    if (roomsBroadcastTimer !== null) return;
    roomsBroadcastTimer = setImmediate(flushRoomsBroadcast);
    if (typeof roomsBroadcastTimer.unref === 'function') roomsBroadcastTimer.unref();
  }

  function sendWsError(client, code, message) {
    process.stderr.write(`[coop-server] ws_error code=${code} room=${client.roomCode || '-'} msg=${JSON.stringify(String(message).slice(0, 120))}\n`);
    client.sendJson({ type: 'error', code, message });
  }

  function broadcastRoomState(room) {
    const urls = shareUrls();
    for (const c of roomClients(room.code)) {
      c.sendJson({
        type: 'room-state',
        room: manager.snapshotForClient(room, c.playerId),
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

  function cancelPendingHandoff(code, errorCode, errorMessage) {
    const pending = pendingHandoffs.get(code);
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingHandoffs.delete(code);
    for (const j of pending.joiners) {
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

  function removeSoloPresence(client, reason = 'withdrawn') {
    let changed = false;
    if (client.presenceCode !== null) {
      const code = client.presenceCode;
      client.presenceCode = null;
      const existing = liveSoloEntries.get(code);
      if (existing && existing.client === client) {
        liveSoloEntries.delete(code);
        changed = true;
      }
      if (reason !== 'handoff-complete') {
        const errorCode = reason === 'room_closed' ? 'room_closed' : 'room_unavailable';
        const errorMsg = reason === 'room_closed'
          ? 'The room owner turned off others joining.'
          : 'That game is no longer available to join.';
        cancelPendingHandoff(code, errorCode, errorMsg);
      }
    }
    return changed;
  }

  function detachClientFromRoom(client) {
    if (client.roomCode === null || client.playerId === null) return false;
    const room = manager.getRoom(client.roomCode);
    const oldPlayerId = client.playerId;
    client.roomCode = null;
    client.playerId = null;
    if (!room) return false;
    const res = manager.leaveRoom(room, oldPlayerId);
    if (res.remainingCount > 0) {
      if (res.hostChanged) {
        const newHost = roomClients(room.code).find((c) => c.playerId === room.hostId);
        if (newHost) roomCreatorIp.set(room.code, newHost.ip);
      }
      broadcastPlayers(room, 'left');
    } else {
      pruneRoomTracking();
    }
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

    if (parsedType === 'cursor') {
      if (!consumeToken(client.cursorBucket, limits.cursorBurst, limits.cursorRatePerSec, now())) {
        return;
      }
    } else if (!consumeToken(client.cmdBucket, limits.commandBurst, limits.commandRatePerSec, now())) {
      client.rateViolations++;
      if (client.rateViolations > limits.maxRateViolations) {
        client.close(1008, 'rate limit exceeded');
        return;
      }
      sendWsError(client, 'rate_limited', 'Too many messages; slow down.');
      return;
    }

    if (parsedType === null) {
      sendWsError(client, 'invalid_message', 'Message must be an object with a string type.');
      return;
    }

    if (msg.type === 'presence') {
      if (client.roomCode !== null) return;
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
      const nextEntry = {
        code: client.presenceCode,
        client,
        ip: client.ip,
        name: sanitizePlayerName(msg.name, client.defaultSoloSeq || 1),
        config: cfg,
        generator: genCheck.generator,
        guardianAngel: Boolean(msg.guardianAngel),
        state: msg.state,
      };
      const visibleChanged = !prev
        || prev.name !== nextEntry.name
        || prev.state !== nextEntry.state
        || prev.guardianAngel !== nextEntry.guardianAngel
        || prev.config.width !== nextEntry.config.width
        || prev.config.height !== nextEntry.config.height
        || prev.config.mines !== nextEntry.config.mines
        || JSON.stringify(prev.generator) !== JSON.stringify(nextEntry.generator);
      liveSoloEntries.set(client.presenceCode, nextEntry);
      client.sendJson({ type: 'presence-ack', code: nextEntry.code, name: nextEntry.name });
      if (visibleChanged) scheduleRoomsBroadcast();
      return;
    }

    if (msg.type === 'handoff-decline') {
      const pending = [...pendingHandoffs.values()].find(
        (p) => p.hostClient === client && p.handoffId === msg.handoffId);
      if (!pending) return;
      clearTimeout(pending.timer);
      pendingHandoffs.delete(pending.code);
      if (msg.reason === 'room_closed') {
        const entry = liveSoloEntries.get(pending.code);
        if (entry && entry.client === client) liveSoloEntries.delete(pending.code);
        if (client.presenceCode === pending.code) client.presenceCode = null;
      }
      for (const j of pending.joiners) {
        if (!j.client.closed) {
          sendWsError(j.client, 'room_closed', 'The room owner turned off others joining.');
        }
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
      if (soloEntry && soloEntry.client === client) liveSoloEntries.delete(pending.code);
      if (client.presenceCode === pending.code) client.presenceCode = null;

      if (msg.allowJoin === false) {
        for (const j of pending.joiners) {
          if (!j.client.closed) {
            sendWsError(j.client, 'room_closed', 'The room owner turned off others joining.');
          }
        }
        scheduleRoomsBroadcast();
        return;
      }
      if (countRoomsForIp(client.ip) >= limits.maxRoomsPerIp) {
        sendWsError(client, 'too_many_rooms_for_ip', 'Too many active rooms from your network.');
        for (const j of pending.joiners) {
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
        for (const j of pending.joiners) {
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

      const joinedClients = [];
      const joinedNames = [];
      for (const j of pending.joiners) {
        if (j.client.closed) continue;
        detachClientFromRoom(j.client);
        removeSoloPresence(j.client, 'joined');
        const jres = manager.joinRoom(created.room.code, { name: j.name });
        if (!jres.ok) {
          sendWsError(j.client, jres.code, jres.message);
          continue;
        }
        j.client.roomCode = created.room.code;
        j.client.playerId = jres.player.id;
        joinedClients.push(j.client);
        joinedNames.push(jres.player.name);
      }

      const urls = shareUrls();
      client.sendJson({
        type: 'room-state',
        room: manager.snapshotForClient(created.room, client.playerId),
        lanUrls: urls,
        ...(joinedNames.length > 0 ? { joinedNotice: joinedNames.join(', ') + ' joined your game' } : {}),
      });
      for (const jc of joinedClients) {
        jc.sendJson({
          type: 'room-state',
          room: manager.snapshotForClient(created.room, jc.playerId),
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
        if (removedSolo || detached) scheduleRoomsBroadcast();
        sendWsError(client, res.code, res.message);
        return;
      }
      roomCreatorIp.set(res.room.code, client.ip);
      client.roomCode = res.room.code;
      client.playerId = res.player.id;
      client.sendJson({
        type: 'room-state',
        room: manager.snapshotForClient(res.room, res.player.id),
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
        if (client.roomCode !== code) {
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
        client.sendJson({
          type: 'room-state',
          room: manager.snapshotForClient(res.room, res.player.id),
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
        if (1 + existingPending.joiners.length >= MAX_PLAYERS) {
          sendWsError(client, 'room_full', `Room ${code} already has ${MAX_PLAYERS} players.`);
          return;
        }
        removeWaitingJoiner(client);
        removeSoloPresence(client, 'joined');
        detachClientFromRoom(client);
        existingPending.joiners.push({ client, name: msg.name });
        scheduleRoomsBroadcast();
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
        const soloChanged = removeSoloPresence(client, 'joined');
        const roomChanged = detachClientFromRoom(client);
        const handoffId = crypto.randomBytes(8).toString('hex');
        const timer = setTimeout(() => {
          const entry = pendingHandoffs.get(code);
          if (!entry || entry.handoffId !== handoffId) return;
          pendingHandoffs.delete(code);
          const staleSolo = liveSoloEntries.get(code);
          if (staleSolo && staleSolo.client === solo.client) {
            liveSoloEntries.delete(code);
            if (solo.client.presenceCode === code) solo.client.presenceCode = null;
          }
          for (const j of entry.joiners) {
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
          joiners: [{ client, name: msg.name }],
          timer,
        });
        solo.client.sendJson({
          type: 'handoff-request',
          handoffId,
          code,
          joinerName: sanitizePlayerName(msg.name, 2),
        });
        if (soloChanged || roomChanged) scheduleRoomsBroadcast();
        return;
      }

      sendWsError(client, 'room_not_found', `Room ${code} was not found.`);
      return;
    }

    if (msg.type === 'leave') {
      removeWaitingJoiner(client);
      if (detachClientFromRoom(client)) scheduleRoomsBroadcast();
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
      scheduleRoomsBroadcast();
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
      const target = roomClients(room.code).find((c) => c.playerId === msg.playerId);
      if (target) {
        target.roomCode = null;
        target.playerId = null;
        target.sendJson({
          type: 'kicked',
          code: room.code,
          message: 'You were removed from the room by the host.',
        });
      }
      const players = publicPlayersList(room);
      for (const c of roomClients(room.code)) {
        c.sendJson({
          type: 'players',
          event: 'kicked',
          hostId: room.hostId,
          players,
          kickedName: res.kicked.name,
        });
      }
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
        version: 1,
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
    const clientIp = clientIpOf(req, trustProxy);
    if (clients.size >= limits.maxTotalClients || countClientsForIp(clientIp) >= limits.maxClientsPerIp) {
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
        const soloChanged = removeSoloPresence(c, 'disconnected');
        const roomChanged = detachClientFromRoom(c);
        if (soloChanged || roomChanged) scheduleRoomsBroadcast();
      },
    });
    clients.add(conn);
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
  DEFAULT_LIMITS,
  hostIsAllowed,
  originIsAllowed,
  clientIpOf,
  discoverLanUrls,
  createCoopServer,
  parseCliArgs,
};
