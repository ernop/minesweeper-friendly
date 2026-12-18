'use strict';

// Authoritative room and board state for LAN Co-op mode.
// Runs in Node.js only (not shipped to browsers) and reuses the exact pure
// RNG, board generator, Guardian Angel, solver, and 3BV modules from the game.

const crypto = require('node:crypto');
if (typeof globalThis.crypto === 'undefined') globalThis.crypto = crypto.webcrypto;
const GameRandom = require('./rng.js');
const BoardGenerators = require('./generators.js');
const GuardianAngel = require('./guardian-angel.js');
const Solver = require('./solver.js');
const Pregen = require('./pregen.js');

const PLAYER_COLORS = [
  '#1976d2',
  '#2e7d32',
  '#e65100',
  '#7b1fa2',
  '#00796b',
  '#6d4c41',
  '#c2185b',
  '#455a64',
];

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_CODE_LENGTH = 4;
const MAX_PLAYERS = 8;
// Different players one room's session may seat (each a Session total row,
// and a departed row on the board they acted on): a join under ever new
// names cannot grow what the room keeps and every broadcast carries.
const MAX_SESSION_PLAYERS = 64;
const MAX_OBSERVERS = 16;
const MAX_ROOMS = 64;
const MAX_HISTORY = 200;
const EMPTY_ROOM_TTL_MS = 60000;
const DEATH_LOCKOUT_MS = 10000;
const MAX_NAME_LENGTH = 20;
const MAX_HANDOFF_ELAPSED_MS = 86400000;
const MAX_GUARDIAN_ANGEL_COUNT = 10000;
const BITSTRING_RE = /^[01]*$/;
// A handoff's ownerStats: the solo page's own click counts.
const HANDOFF_COUNTS = Object.freeze(['clicks', 'reveals', 'chords', 'flagsPlaced', 'flagsRemoved']);

const DEFAULT_CONFIG = Object.freeze({ width: 9, height: 9, mines: 10 });

function sanitizePlayerName(raw, fallbackNumber = 1) {
  if (typeof raw !== 'string') return 'Player ' + fallbackNumber;
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'Player ' + fallbackNumber;
  return cleaned.slice(0, MAX_NAME_LENGTH);
}

function normalizeRoomCode(raw) {
  if (typeof raw !== 'string') return null;
  const code = raw.trim().toUpperCase();
  return /^[A-Z2-9]{4}$/.test(code) ? code : null;
}

function validBoardConfig(cfg) {
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return null;
  const { width, height, mines } = cfg;
  if (!Number.isInteger(width) || width < 8 || width > 100) return null;
  if (!Number.isInteger(height) || height < 1 || height > 100) return null;
  const maxMines = Math.max(1, (width - 1) * (height - 1));
  if (!Number.isInteger(mines) || mines < 1 || mines > maxMines) return null;
  return { width, height, mines };
}

function validateGeneratorConfig(rawGen, cfg) {
  if (rawGen === undefined || rawGen === null) {
    return { ok: true, generator: BoardGenerators.uniformGenerator() };
  }
  if (typeof rawGen !== 'object' || Array.isArray(rawGen) || typeof rawGen.id !== 'string') {
    return { ok: false, code: 'invalid_generator', message: 'Invalid board generator.' };
  }
  let spec;
  try {
    spec = BoardGenerators.byId(rawGen.id);
  } catch (err) {
    return { ok: false, code: 'invalid_generator', message: err.message };
  }
  // A page sends only valid parameters; anything else (a string, an
  // out-of-range or fractional count) could hang or throw in placement, which
  // runs inside the server's message handler and would stop every room.
  if (rawGen.params !== undefined && !BoardGenerators.validParamsBlock({ [spec.id]: rawGen.params })) {
    return { ok: false, code: 'invalid_generator', message: `${spec.label}: invalid parameters.` };
  }
  const params = BoardGenerators.paramsFrom(spec.id, rawGen.params);
  const generator = { id: spec.id, params };
  const infeasible = BoardGenerators.infeasibleReason(generator, cfg.width, cfg.height, cfg.mines);
  if (infeasible !== null) {
    return {
      ok: false,
      code: 'infeasible_generator',
      message: `${spec.label} cannot run on ${cfg.width}\u00d7${cfg.height} with ${cfg.mines} mines: ${infeasible}`,
    };
  }
  return { ok: true, generator };
}

function emptyGameStats() {
  return {
    clicks: 0,
    reveals: 0,
    chords: 0,
    flagsPlaced: 0,
    flagsRemoved: 0,
    openedSafe: 0,
    bv3: 0,
    mineHits: 0,
  };
}

function emptySessionStats() {
  return {
    gamesPlayed: 0,
    wins: 0,
    losses: 0,
    openedSafe: 0,
    bv3: 0,
    winBv3: 0,
    winTimeMs: 0,
    totalTimeMs: 0,
    clicks: 0,
    reveals: 0,
    flagsPlaced: 0,
    flagsRemoved: 0,
    chords: 0,
    mineHits: 0,
  };
}

// Actions name the board they were made on, so one delayed past a rematch
// cannot open or flag the next board.
function otherBoardAction(board, gameNumber) {
  if (!Number.isInteger(gameNumber) || gameNumber < 1) {
    return { ok: false, code: 'invalid_game', message: 'Invalid game number.' };
  }
  if (gameNumber !== board.gameNumber) return { ok: true, kind: 'noop', reason: 'other-game', seq: board.seq };
  return null;
}

function createBoardState(cfg, gameNumber) {
  const size = cfg.width * cfg.height;
  const seed = GameRandom.createSeed();
  return {
    gameNumber,
    seq: 0,
    state: 'ready', // ready | playing | won | lost
    seed,
    rng: GameRandom.fromSeed(seed),
    minesPlaced: false,
    mines: new Array(size).fill(false),
    adjacent: new Array(size).fill(0),
    revealed: new Array(size).fill(false),
    revealedBy: new Array(size).fill(null),
    revealedSeq: new Array(size).fill(0),
    flagged: new Array(size).fill(false),
    flagOwner: new Array(size).fill(null),
    // The board sequence number of each square's latest flag change, placed
    // or removed (0 when never changed): an action made before it acts on a
    // flag its sender never saw.
    flagChangedSeq: new Array(size).fill(0),
    exploded: new Array(size).fill(false),
    explodedBy: new Array(size).fill(null),
    revealedCount: 0,
    flagsCount: 0,
    explodedCount: 0,
    startedAt: 0,
    endedAt: 0,
    guardianAngelCount: 0,
    lockouts: new Map(),
    mineHits: [],
    hitMines: [],
    lossDetail: null,
    summary: null,
    departedParticipants: new Map(),
  };
}

function buildPlayerView(room) {
  const { config, board } = room;
  return {
    width: config.width,
    height: config.height,
    mines: config.mines,
    revealed: board.revealed,
    adjacent: board.adjacent,
    ...(board.explodedCount > 0 ? { knownMines: board.exploded } : {}),
  };
}

function boardNeighbors(index, width, height) {
  return GuardianAngel.neighbors(index, width, height);
}

function activeLockout(board, playerId, nowMs) {
  const entry = board.lockouts.get(playerId);
  if (!entry) return null;
  if (nowMs >= entry.until) {
    board.lockouts.delete(playerId);
    return null;
  }
  return entry;
}

function publicLockouts(room, nowMs) {
  const activePlayerIds = new Set(room.players.map((p) => p.id));
  const list = [];
  for (const [playerId, entry] of room.board.lockouts) {
    if (nowMs >= entry.until) {
      room.board.lockouts.delete(playerId);
      continue;
    }
    // A departed player's lockout is kept, unlisted, for a return under the
    // same name (seatPlayer resumes the id): leaving does not end it.
    if (!activePlayerIds.has(playerId)) continue;
    list.push({
      playerId,
      remainingMs: Math.max(0, entry.until - nowMs),
      until: entry.until,
      cell: entry.cell,
      action: entry.action,
    });
  }
  return list;
}

function publicObserver(observer) {
  return {
    id: observer.id,
    name: observer.name,
    invitedBy: observer.invitedBy
      ? { playerId: observer.invitedBy.playerId, playerName: observer.invitedBy.playerName }
      : null,
  };
}

function pickPlayerColor(room) {
  const used = new Set(room.players.map((p) => p.color));
  for (const color of PLAYER_COLORS) {
    if (!used.has(color)) return color;
  }
  return PLAYER_COLORS[room.nextPlayerSeq % PLAYER_COLORS.length];
}

function publicPlayer(player) {
  return {
    id: player.id,
    name: player.name,
    color: player.color,
    gameStats: { ...player.gameStats },
    sessionStats: { ...player.sessionStats },
  };
}

function registerSessionPlayer(room, player) {
  room.sessionPlayers.set(player.id, {
    id: player.id,
    name: player.name,
    color: player.color,
    active: true,
    sessionStats: player.sessionStats,
  });
}

// Seats a joining player. Merge by name: a player who joins under the name of
// a player who left this room resumes that player's id, color (when free),
// session counts, and counts on the board still in play, so a dropped
// connection does not split one person into two rows. No merge while an
// active player holds the name; among several departed holders, the earliest
// to join is resumed.
function resumableHolder(room, name) {
  return room.players.some((p) => p.name === name) ? undefined
    : [...room.sessionPlayers.values()].find((entry) => !entry.active && entry.name === name);
}

// Why seating `name` is refused for the session cap, or null: only a name
// that resumes no departed player adds a row.
function sessionSeatRefusal(room, name) {
  if (resumableHolder(room, name) !== undefined || room.sessionPlayers.size < MAX_SESSION_PLAYERS) return null;
  return {
    ok: false,
    code: 'session_full',
    message: `Room ${room.code} has had ${MAX_SESSION_PLAYERS} different players this session. `
      + 'Join under the name of a player who left it, or start a new room.',
  };
}

function seatPlayer(room, name, newId, nowMs) {
  const holder = resumableHolder(room, name);
  let player;
  if (holder === undefined) {
    player = {
      id: newId(),
      name,
      color: pickPlayerColor(room),
      joinedAt: nowMs,
      gameStats: emptyGameStats(),
      sessionStats: emptySessionStats(),
    };
  } else {
    const onBoard = room.board.departedParticipants.get(holder.id);
    room.board.departedParticipants.delete(holder.id);
    player = {
      id: holder.id,
      name,
      color: room.players.some((p) => p.color === holder.color) ? pickPlayerColor(room) : holder.color,
      joinedAt: nowMs,
      gameStats: onBoard === undefined ? emptyGameStats() : { ...onBoard.gameStats },
      sessionStats: holder.sessionStats,
    };
  }
  if (room.players.length === 0) room.hostId = player.id;
  room.emptySince = null;
  room.players.push(player);
  registerSessionPlayer(room, player);
  return player;
}

// Attaches each zero component and each isolated number (matching Pregen.board3BV)
// to the player who revealed its earliest cell on the board. Never call while a
// game is still playing, because zero-opening borders leak unrevealed numbers.
function computePlayer3BV(width, height, mines, adjacent, revealed, revealedBy, revealedSeq) {
  const size = width * height;
  const seenZero = new Uint8Array(size);
  const inOpening = new Uint8Array(size);
  const byPlayer = new Map();
  const credit = (pid) => {
    if (pid) byPlayer.set(pid, (byPlayer.get(pid) || 0) + 1);
  };

  let zeroRegions = 0;
  let solvedZeroRegions = 0;
  for (let i = 0; i < size; i++) {
    if (mines[i] || adjacent[i] !== 0 || seenZero[i]) continue;
    zeroRegions++;
    seenZero[i] = 1;
    inOpening[i] = 1;
    const stack = [i];
    let firstRevealedCell = -1;
    let firstRevealedSeq = Infinity;
    while (stack.length > 0) {
      const cur = stack.pop();
      if (revealed[cur]) {
        const seq = revealedSeq[cur];
        if (seq < firstRevealedSeq
            || (seq === firstRevealedSeq && (firstRevealedCell === -1 || cur < firstRevealedCell))) {
          firstRevealedSeq = seq;
          firstRevealedCell = cur;
        }
      }
      for (const nb of boardNeighbors(cur, width, height)) {
        if (mines[nb]) continue;
        inOpening[nb] = 1;
        if (adjacent[nb] === 0 && !seenZero[nb]) {
          seenZero[nb] = 1;
          stack.push(nb);
        }
      }
    }
    if (firstRevealedCell !== -1) {
      solvedZeroRegions++;
      credit(revealedBy[firstRevealedCell]);
    }
  }

  let isolatedCount = 0;
  let solvedIsolated = 0;
  for (let i = 0; i < size; i++) {
    if (mines[i] || inOpening[i]) continue;
    isolatedCount++;
    if (revealed[i]) {
      solvedIsolated++;
      credit(revealedBy[i]);
    }
  }

  return {
    totalBv3: zeroRegions + isolatedCount,
    solvedBv3: solvedZeroRegions + solvedIsolated,
    byPlayer,
  };
}

function recordParticipantStats(room, player) {
  const stats = player.gameStats;
  if (stats.clicks === 0 && stats.openedSafe === 0 && stats.mineHits === 0) return;
  room.board.departedParticipants.set(player.id, {
    id: player.id,
    name: player.name,
    color: player.color,
    gameStats: { ...stats },
  });
}

function collectParticipants(room) {
  const byId = new Map();
  for (const [id, entry] of room.board.departedParticipants) {
    byId.set(id, {
      id: entry.id,
      name: entry.name,
      color: entry.color,
      gameStats: { ...entry.gameStats },
    });
  }
  for (const player of room.players) {
    byId.set(player.id, {
      id: player.id,
      name: player.name,
      color: player.color,
      gameStats: { ...player.gameStats },
    });
  }
  return [...byId.values()];
}

function finishBoard(room, outcome, hitMines, lossDetail, nowMs) {
  if (outcome !== 'win' && outcome !== 'loss') {
    throw new Error('invalid co-op board outcome: ' + outcome);
  }
  const { config, board, generator } = room;
  board.state = outcome === 'win' ? 'won' : 'lost';
  board.endedAt = nowMs;
  board.hitMines = hitMines.slice();
  board.lossDetail = lossDetail || null;
  board.lockouts.clear();

  const timeMs = board.startedAt > 0 ? Math.max(0, nowMs - board.startedAt) : 0;
  // Every finished game counts here; room.history keeps only the last MAX_HISTORY.
  room.sessionTeam[outcome === 'win' ? 'wins' : 'losses']++;
  room.sessionTeam.totalTimeMs += timeMs;
  const bv3 = Pregen.board3BV(config.width, config.height, board.mines);
  const bv3Res = computePlayer3BV(
    config.width, config.height, board.mines, board.adjacent,
    board.revealed, board.revealedBy, board.revealedSeq);
  if (bv3Res.totalBv3 !== bv3) {
    throw new Error(`3BV attribution mismatch: ${bv3Res.totalBv3} !== ${bv3}`);
  }
  const totalSafe = config.width * config.height - config.mines;
  const participants = collectParticipants(room);

  let teamClicks = 0;
  let teamChords = 0;
  let teamFlagsPlaced = 0;
  let teamFlagsRemoved = 0;
  for (const participant of participants) {
    const g = participant.gameStats;
    g.bv3 = bv3Res.byPlayer.get(participant.id) || 0;
    teamClicks += g.clicks;
    teamChords += g.chords;
    teamFlagsPlaced += g.flagsPlaced;
    teamFlagsRemoved += g.flagsRemoved;
  }

  const activeById = new Map();
  for (const player of room.players) {
    player.gameStats.bv3 = bv3Res.byPlayer.get(player.id) || 0;
    activeById.set(player.id, player);
  }

  const playersSummary = participants
    .filter((p) => p.gameStats.clicks > 0 || p.gameStats.openedSafe > 0 || p.gameStats.mineHits > 0
      || activeById.has(p.id))
    .map((p) => {
      const g = p.gameStats;
      let sessionEntry = room.sessionPlayers.get(p.id);
      if (!sessionEntry) {
        sessionEntry = {
          id: p.id,
          name: p.name,
          color: p.color,
          active: activeById.has(p.id),
          sessionStats: emptySessionStats(),
        };
        room.sessionPlayers.set(p.id, sessionEntry);
      }
      const s = sessionEntry.sessionStats;
      s.gamesPlayed++;
      if (outcome === 'win') {
        s.wins++;
        s.winBv3 += g.bv3;
        s.winTimeMs += timeMs;
      } else {
        s.losses++;
      }
      s.openedSafe += g.openedSafe;
      s.bv3 += g.bv3;
      s.totalTimeMs += timeMs;
      s.clicks += g.clicks;
      s.reveals += g.reveals;
      s.flagsPlaced += g.flagsPlaced;
      s.flagsRemoved += g.flagsRemoved;
      s.chords += g.chords;
      s.mineHits += g.mineHits;

      return {
        id: p.id,
        name: p.name,
        color: p.color,
        openedSafe: g.openedSafe,
        share: totalSafe > 0 ? g.openedSafe / totalSafe : 0,
        bv3: g.bv3,
        bv3Share: bv3Res.solvedBv3 > 0 ? g.bv3 / bv3Res.solvedBv3 : 0,
        bvs: timeMs > 0 ? g.bv3 / (timeMs / 1000) : 0,
        efficiency: g.clicks > 0 ? g.bv3 / g.clicks : 0,
        clicks: g.clicks,
        reveals: g.reveals,
        chords: g.chords,
        flagsPlaced: g.flagsPlaced,
        flagsRemoved: g.flagsRemoved,
        mineHits: g.mineHits,
      };
    })
    .sort((a, b) => b.bv3 - a.bv3 || b.openedSafe - a.openedSafe || b.clicks - a.clicks || a.name.localeCompare(b.name));

  const summary = {
    gameNumber: board.gameNumber,
    endedAt: nowMs,
    outcome,
    timeMs,
    bv3,
    solvedBv3: bv3Res.solvedBv3,
    width: config.width,
    height: config.height,
    mines: config.mines,
    generator: { id: generator.id, params: { ...generator.params } },
    guardianAngel: room.guardianAngel,
    guardianAngelCount: board.guardianAngelCount,
    revealedCount: board.revealedCount,
    totalSafe,
    teamClicks,
    teamChords,
    teamFlagsPlaced,
    teamFlagsRemoved,
    teamMineHits: board.mineHits.length,
    mineHits: board.mineHits.slice(),
    players: playersSummary,
    lossDetail: board.lossDetail,
  };
  board.summary = summary;
  room.history.push(summary);
  if (room.history.length > MAX_HISTORY) room.history.shift();
  return summary;
}

function floodRevealCells(room, playerId, startIndex) {
  const { config, board } = room;
  const stack = [startIndex];
  const opened = [];
  while (stack.length > 0) {
    const idx = stack.pop();
    if (board.revealed[idx] || board.flagged[idx] || board.exploded[idx]) continue;
    board.revealed[idx] = true;
    board.revealedBy[idx] = playerId;
    board.revealedSeq[idx] = board.seq;
    board.revealedCount++;
    opened.push([idx, board.adjacent[idx]]);
    if (board.adjacent[idx] === 0) {
      for (const nb of boardNeighbors(idx, config.width, config.height)) {
        if (!board.revealed[nb] && !board.flagged[nb] && !board.exploded[nb]) stack.push(nb);
      }
    }
  }
  return opened;
}

function wrongFlagOwnersForChord(room, chordIndex) {
  const { config, board } = room;
  const byId = new Map();
  for (const p of collectParticipants(room)) byId.set(p.id, p);
  const wrong = [];
  for (const nb of boardNeighbors(chordIndex, config.width, config.height)) {
    if (!board.flagged[nb] || board.mines[nb]) continue;
    const ownerId = board.flagOwner[nb];
    const owner = ownerId !== null ? byId.get(ownerId) : null;
    wrong.push({
      cell: nb,
      ownerId,
      ownerName: owner ? owner.name : 'Teammate',
    });
  }
  return wrong;
}

function finalizeOutcomePayload(room) {
  const { board } = room;
  return {
    state: board.state,
    outcome: board.summary.outcome,
    endedAt: board.endedAt,
    finalMines: board.mines.slice(),
    hitMines: board.hitMines.slice(),
    lossDetail: board.lossDetail,
    summary: board.summary,
  };
}

class CoopRoomManager {
  constructor({ now = Date.now, randomBytes = crypto.randomBytes, lockoutMs = DEATH_LOCKOUT_MS } = {}) {
    this.now = now;
    this.randomBytes = randomBytes;
    this.lockoutMs = Number.isInteger(lockoutMs) && lockoutMs >= 0 ? lockoutMs : DEATH_LOCKOUT_MS;
    this.rooms = new Map();
  }

  _generateCode() {
    for (let attempt = 0; attempt < 100; attempt++) {
      const bytes = this.randomBytes(ROOM_CODE_LENGTH);
      let code = '';
      for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
        code += ROOM_CODE_ALPHABET[bytes[i] % ROOM_CODE_ALPHABET.length];
      }
      if (!this.rooms.has(code)) return code;
    }
    throw new Error('Could not allocate a unique co-op room code');
  }

  _newPlayerId() {
    return this.randomBytes(8).toString('hex');
  }

  getRoom(code) {
    const normalized = normalizeRoomCode(code);
    if (normalized === null) return null;
    return this.rooms.get(normalized) || null;
  }

  getPlayer(room, playerId) {
    return room.players.find((p) => p.id === playerId) || null;
  }

  createRoom({ config, generator, guardianAngel = true, hostName, allowJoin = true, forcedCode = null } = {}) {
    this.pruneExpiredRooms();
    if (this.rooms.size >= MAX_ROOMS) {
      return {
        ok: false,
        code: 'too_many_rooms',
        message: `At most ${MAX_ROOMS} active co-op rooms can exist at once.`,
      };
    }
    const cfg = config === undefined ? { ...DEFAULT_CONFIG } : validBoardConfig(config);
    if (cfg === null) {
      return { ok: false, code: 'invalid_config', message: 'Invalid board dimensions or mine count.' };
    }
    const genCheck = validateGeneratorConfig(generator, cfg);
    if (!genCheck.ok) return genCheck;

    let code;
    if (forcedCode !== undefined && forcedCode !== null) {
      code = normalizeRoomCode(forcedCode);
      if (code === null) {
        return { ok: false, code: 'invalid_room_code', message: 'Room code must be 4 letters or numbers.' };
      }
      if (this.rooms.has(code)) {
        return { ok: false, code: 'room_code_taken', message: `Room ${code} already exists.` };
      }
    } else {
      code = this._generateCode();
    }
    const player = {
      id: this._newPlayerId(),
      name: sanitizePlayerName(hostName, 1),
      color: PLAYER_COLORS[0],
      joinedAt: this.now(),
      gameStats: emptyGameStats(),
      sessionStats: emptySessionStats(),
    };
    const room = {
      code,
      hostId: player.id,
      allowJoin: Boolean(allowJoin),
      config: cfg,
      generator: genCheck.generator,
      guardianAngel: Boolean(guardianAngel),
      players: [player],
      observers: [],
      sessionPlayers: new Map(),
      sessionTeam: { wins: 0, losses: 0, totalTimeMs: 0 },
      nextPlayerSeq: 1,
      nextObserverSeq: 0,
      board: createBoardState(cfg, 1),
      history: [],
      emptySince: null,
      createdAt: this.now(),
    };
    registerSessionPlayer(room, player);
    this.rooms.set(code, room);
    return { ok: true, room, player };
  }

  createRoomFromHandoff({ code = null, hostName, allowJoin = true, config, generator, guardianAngel = true, snapshot } = {}) {
    this.pruneExpiredRooms();
    if (this.rooms.size >= MAX_ROOMS) {
      return {
        ok: false,
        code: 'too_many_rooms',
        message: `At most ${MAX_ROOMS} active co-op rooms can exist at once.`,
      };
    }
    const cfg = config === undefined ? { ...DEFAULT_CONFIG } : validBoardConfig(config);
    if (cfg === null) {
      return { ok: false, code: 'invalid_config', message: 'Invalid board dimensions or mine count.' };
    }
    const genCheck = validateGeneratorConfig(generator, cfg);
    if (!genCheck.ok) return genCheck;

    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
      return { ok: false, code: 'invalid_snapshot', message: 'Invalid board snapshot.' };
    }
    const { state, minesPlaced, revealedBits, flaggedBits, minesBits } = snapshot;
    if (!['ready', 'playing', 'won', 'lost'].includes(state) || typeof minesPlaced !== 'boolean') {
      return { ok: false, code: 'invalid_snapshot', message: 'Invalid board state in snapshot.' };
    }
    const size = cfg.width * cfg.height;
    if (typeof revealedBits !== 'string' || revealedBits.length !== size || !BITSTRING_RE.test(revealedBits)
        || typeof flaggedBits !== 'string' || flaggedBits.length !== size || !BITSTRING_RE.test(flaggedBits)) {
      return { ok: false, code: 'invalid_snapshot', message: 'Invalid cell state bits in snapshot.' };
    }
    if ((state === 'playing' || state === 'won' || state === 'lost') && !minesPlaced) {
      return { ok: false, code: 'invalid_snapshot', message: 'Active or finished game requires placed mines.' };
    }

    const revealed = new Array(size).fill(false);
    const flagged = new Array(size).fill(false);
    let revealedCount = 0;
    let flagsCount = 0;
    for (let i = 0; i < size; i++) {
      revealed[i] = revealedBits[i] === '1';
      flagged[i] = flaggedBits[i] === '1';
      if (revealed[i] && flagged[i]) {
        return { ok: false, code: 'invalid_snapshot', message: 'Square cannot be both revealed and flagged.' };
      }
      if (revealed[i]) revealedCount++;
      if (flagged[i]) flagsCount++;
    }
    if (!minesPlaced && revealedCount > 0) {
      return { ok: false, code: 'invalid_snapshot', message: 'Revealed cells require placed mines.' };
    }

    const mines = new Array(size).fill(false);
    if (minesPlaced) {
      if (typeof minesBits !== 'string' || minesBits.length !== size || !BITSTRING_RE.test(minesBits)) {
        return { ok: false, code: 'invalid_snapshot', message: 'Invalid mine map bits in snapshot.' };
      }
      let mineCount = 0;
      for (let i = 0; i < size; i++) {
        mines[i] = minesBits[i] === '1';
        if (mines[i]) {
          mineCount++;
          if (revealed[i]) {
            return { ok: false, code: 'invalid_snapshot', message: 'Mine cannot be revealed on a live board.' };
          }
        }
      }
      if (mineCount !== cfg.mines) {
        return { ok: false, code: 'invalid_snapshot', message: 'Snapshot mine count does not match board configuration.' };
      }
    }

    const validHitMines = [];
    if (snapshot.hitMines !== undefined) {
      if (!Array.isArray(snapshot.hitMines)) {
        return { ok: false, code: 'invalid_snapshot', message: 'Invalid hit mines list.' };
      }
      for (const idx of snapshot.hitMines) {
        if (!Number.isInteger(idx) || idx < 0 || idx >= size || !mines[idx]) {
          return { ok: false, code: 'invalid_snapshot', message: 'Invalid hit mine index.' };
        }
        if (!validHitMines.includes(idx)) validHitMines.push(idx);
      }
    }
    if (state === 'lost' && validHitMines.length === 0) {
      return { ok: false, code: 'invalid_snapshot', message: 'Lost game requires at least one hit mine.' };
    }
    if (state !== 'lost' && snapshot.hitMines !== undefined) {
      return { ok: false, code: 'invalid_snapshot', message: 'Only a lost game has hit mines.' };
    }
    if (state === 'won' && revealedCount !== size - cfg.mines) {
      return { ok: false, code: 'invalid_snapshot', message: 'Won game requires every safe square opened.' };
    }
    // The last safe square's opening wins, so a live board always has one left.
    if ((state === 'ready' || state === 'playing') && minesPlaced && revealedCount === size - cfg.mines) {
      return { ok: false, code: 'invalid_snapshot', message: 'A game still in play has a safe square left to open.' };
    }
    // The owner's counts become shared and session totals, so they must be
    // the ones solo play produces: each click is one of the four kinds, flags
    // change only by flag clicks, and each opening click opens a square or
    // hits a mine.
    const ownerStats = snapshot.ownerStats;
    if (ownerStats === null || typeof ownerStats !== 'object' || Array.isArray(ownerStats)
        || Object.keys(ownerStats).length !== HANDOFF_COUNTS.length
        || !HANDOFF_COUNTS.every((k) => Number.isSafeInteger(ownerStats[k]) && ownerStats[k] >= 0)) {
      return { ok: false, code: 'invalid_snapshot', message: 'Invalid click counts in snapshot.' };
    }
    if (ownerStats.clicks !== ownerStats.reveals + ownerStats.chords + ownerStats.flagsPlaced + ownerStats.flagsRemoved
        || ownerStats.flagsPlaced - ownerStats.flagsRemoved !== flagsCount
        || ownerStats.reveals + ownerStats.chords > revealedCount + validHitMines.length) {
      return { ok: false, code: 'invalid_snapshot', message: 'Snapshot click counts do not match its board.' };
    }
    const { guardianAngelCount, elapsedMs } = snapshot;
    if (!Number.isSafeInteger(guardianAngelCount) || guardianAngelCount < 0
        || guardianAngelCount > MAX_GUARDIAN_ANGEL_COUNT) {
      return { ok: false, code: 'invalid_snapshot', message: 'Invalid Guardian Angel count in snapshot.' };
    }
    if (typeof elapsedMs !== 'number' || !Number.isFinite(elapsedMs) || elapsedMs < 0) {
      return { ok: false, code: 'invalid_snapshot', message: 'Invalid elapsed time in snapshot.' };
    }
    if (elapsedMs > MAX_HANDOFF_ELAPSED_MS) {
      return { ok: false, code: 'invalid_snapshot', message: 'A game in play over a day cannot be handed off.' };
    }
    // Solo play's own order: the first opening click starts the clock (flags
    // may come before it), and a board in play got there by a click or
    // opened squares when it was dealt.
    if (state === 'ready' && (elapsedMs !== 0 || guardianAngelCount !== 0
        || ownerStats.reveals !== 0 || ownerStats.chords !== 0)) {
      return { ok: false, code: 'invalid_snapshot',
        message: 'A game not started yet has no time, Guardian Angel saves or opening clicks.' };
    }
    if (state === 'playing' && ownerStats.clicks === 0 && revealedCount === 0) {
      return { ok: false, code: 'invalid_snapshot', message: 'A game in play has had a click or an open square.' };
    }

    const created = this.createRoom({
      config: cfg,
      generator: genCheck.generator,
      guardianAngel,
      hostName,
      allowJoin,
      forcedCode: code,
    });
    if (!created.ok) return created;

    const { room, player } = created;
    const { board } = room;
    const nowMs = this.now();
    const handedElapsedMs = Math.round(elapsedMs);

    board.minesPlaced = minesPlaced;
    board.mines = mines;
    board.adjacent = minesPlaced ? Solver.adjacentMap(cfg.width, cfg.height, mines) : new Array(size).fill(0);
    board.revealed = revealed;
    board.flagged = flagged;
    board.revealedCount = revealedCount;
    board.flagsCount = flagsCount;
    board.guardianAngelCount = guardianAngelCount;
    board.state = state;
    board.seq = revealedCount > 0 || flagsCount > 0 || minesPlaced ? 1 : 0;
    board.startedAt = state === 'ready' ? 0 : Math.max(1, nowMs - handedElapsedMs);

    for (let i = 0; i < size; i++) {
      if (revealed[i]) {
        board.revealedBy[i] = player.id;
        board.revealedSeq[i] = 1;
      }
      if (flagged[i]) {
        board.flagOwner[i] = player.id;
        board.flagChangedSeq[i] = 1;
      }
    }

    player.gameStats = {
      clicks: ownerStats.clicks,
      reveals: ownerStats.reveals,
      chords: ownerStats.chords,
      flagsPlaced: ownerStats.flagsPlaced,
      flagsRemoved: ownerStats.flagsRemoved,
      openedSafe: revealedCount,
      bv3: 0,
      mineHits: state === 'lost' && validHitMines.length > 0 ? 1 : 0,
    };

    if (state === 'won' || state === 'lost') {
      if (state === 'lost') {
        for (const idx of validHitMines) {
          board.exploded[idx] = true;
          board.explodedBy[idx] = player.id;
        }
        board.explodedCount = validHitMines.length;
        board.mineHits.push({
          seq: board.seq,
          atMs: nowMs,
          actorId: player.id,
          actorName: player.name,
          actorColor: player.color,
          action: 'reveal',
          cell: validHitMines[0],
          cells: validHitMines.slice(),
          wrongFlagOwners: [],
          lockoutUntil: null,
          lockoutMs: 0,
          fatal: true,
        });
      }
      const lossDetail = state === 'lost'
        ? {
          actorId: player.id,
          actorName: player.name,
          actorColor: player.color,
          action: 'reveal',
          cell: validHitMines[0],
          wrongFlagOwners: [],
        }
        : null;
      finishBoard(room, state === 'won' ? 'win' : 'loss', validHitMines, lossDetail, nowMs);
    }

    return { ok: true, room, player };
  }

  setAllowJoin(room, playerId, allowJoin) {
    if (room.hostId !== playerId) {
      return {
        ok: false,
        code: 'not_host',
        message: 'Only the room host can change whether others can join.',
      };
    }
    if (typeof allowJoin !== 'boolean') {
      return { ok: false, code: 'invalid_allow_join', message: 'Allow join setting must be a boolean.' };
    }
    room.allowJoin = allowJoin;
    return { ok: true, allowJoin: room.allowJoin };
  }

  kickPlayer(room, actorId, targetPlayerId) {
    if (room.hostId !== actorId) {
      return { ok: false, code: 'not_host', message: 'Only the room host can remove players.' };
    }
    if (typeof targetPlayerId !== 'string' || !targetPlayerId) {
      return { ok: false, code: 'player_not_found', message: 'Player was not found in this room.' };
    }
    if (targetPlayerId === actorId) {
      return { ok: false, code: 'cannot_kick_self', message: 'You cannot kick yourself.' };
    }
    const idx = room.players.findIndex((p) => p.id === targetPlayerId);
    if (idx === -1) {
      return { ok: false, code: 'player_not_found', message: 'Player was not found in this room.' };
    }
    const [removed] = room.players.splice(idx, 1);
    const sessEntry = room.sessionPlayers.get(targetPlayerId);
    if (sessEntry) sessEntry.active = false;
    recordParticipantStats(room, removed);
    return { ok: true, kicked: removed, remainingCount: room.players.length };
  }

  getObserver(room, observerId) {
    return room.observers.find((o) => o.id === observerId) || null;
  }

  publicObserversList(room) {
    return room.observers.map(publicObserver);
  }

  observeRoom(rawCode, { name, forcedId = null, invitedBy = null, bypassAllowJoin = false } = {}) {
    this.pruneExpiredRooms();
    const code = normalizeRoomCode(rawCode);
    if (code === null) {
      return { ok: false, code: 'invalid_room_code', message: 'Room code must be 4 letters or numbers.' };
    }
    const room = this.rooms.get(code);
    if (!room || room.players.length === 0) {
      return { ok: false, code: 'room_not_found', message: `Room ${code} was not found.` };
    }
    if (!bypassAllowJoin && !room.allowJoin) {
      return { ok: false, code: 'room_closed', message: 'The room owner turned off others joining.' };
    }
    if (room.observers.length >= MAX_OBSERVERS) {
      return { ok: false, code: 'observers_full', message: `Room ${code} already has ${MAX_OBSERVERS} observers.` };
    }
    room.nextObserverSeq++;
    const observer = {
      id: typeof forcedId === 'string' && forcedId ? forcedId : this._newPlayerId(),
      name: sanitizePlayerName(name, room.nextObserverSeq),
      joinedAt: this.now(),
      invitedBy: invitedBy || null,
    };
    room.observers.push(observer);
    return { ok: true, room, observer };
  }

  leaveObserver(room, observerId) {
    const idx = room.observers.findIndex((o) => o.id === observerId);
    if (idx === -1) return { removed: null };
    const [removed] = room.observers.splice(idx, 1);
    return { removed };
  }

  renameObserver(room, observerId, rawName) {
    const observer = this.getObserver(room, observerId);
    if (!observer) return { ok: false, code: 'not_in_room', message: 'Observer is not in this room.' };
    observer.name = sanitizePlayerName(rawName, 1);
    return { ok: true, observer };
  }

  kickObserver(room, actorId, targetObserverId) {
    if (room.hostId !== actorId) {
      return { ok: false, code: 'not_host', message: 'Only the room host can remove observers.' };
    }
    if (typeof targetObserverId !== 'string' || !targetObserverId) {
      return { ok: false, code: 'observer_not_found', message: 'Observer was not found in this room.' };
    }
    const idx = room.observers.findIndex((o) => o.id === targetObserverId);
    if (idx === -1) {
      return { ok: false, code: 'observer_not_found', message: 'Observer was not found in this room.' };
    }
    const [removed] = room.observers.splice(idx, 1);
    return { ok: true, kicked: removed };
  }

  inviteObserver(room, actorId, targetObserverId) {
    const actor = this.getPlayer(room, actorId);
    if (!actor) {
      return { ok: false, code: 'not_allowed', message: 'Only active players can invite observers.' };
    }
    if (room.players.length >= MAX_PLAYERS) {
      return { ok: false, code: 'room_full', message: `Room ${room.code} already has ${MAX_PLAYERS} players.` };
    }
    const observer = this.getObserver(room, targetObserverId);
    if (!observer) {
      return { ok: false, code: 'observer_not_found', message: 'Observer was not found in this room.' };
    }
    const sessionFull = sessionSeatRefusal(room, observer.name);
    if (sessionFull !== null) return sessionFull;
    observer.invitedBy = {
      playerId: actor.id,
      playerName: actor.name,
      atMs: this.now(),
    };
    return { ok: true, observer, inviter: actor };
  }

  acceptInvite(room, observerId) {
    const idx = room.observers.findIndex((o) => o.id === observerId);
    if (idx === -1) {
      return { ok: false, code: 'not_in_room', message: 'Observer is not in this room.' };
    }
    const observer = room.observers[idx];
    if (!observer.invitedBy) {
      return { ok: false, code: 'no_invite', message: 'You have not been invited to play in this room.' };
    }
    if (room.players.length >= MAX_PLAYERS) {
      return { ok: false, code: 'room_full', message: `Room ${room.code} already has ${MAX_PLAYERS} players.` };
    }
    const sessionFull = sessionSeatRefusal(room, observer.name);
    if (sessionFull !== null) return sessionFull;
    room.observers.splice(idx, 1);
    const player = seatPlayer(room, observer.name, () => observer.id, this.now());
    return { ok: true, room, player };
  }

  declineInvite(room, observerId) {
    const observer = this.getObserver(room, observerId);
    if (!observer) {
      return { ok: false, code: 'not_in_room', message: 'Observer is not in this room.' };
    }
    const prevInviter = observer.invitedBy;
    observer.invitedBy = null;
    return { ok: true, observer, prevInviter };
  }

  joinRoom(rawCode, { name } = {}) {
    this.pruneExpiredRooms();
    const code = normalizeRoomCode(rawCode);
    if (code === null) {
      return { ok: false, code: 'invalid_room_code', message: 'Room code must be 4 letters or numbers.' };
    }
    const room = this.rooms.get(code);
    if (!room) {
      return { ok: false, code: 'room_not_found', message: `Room ${code} was not found.` };
    }
    if (!room.allowJoin) {
      return { ok: false, code: 'room_closed', message: 'The room owner turned off others joining.' };
    }
    if (room.players.length >= MAX_PLAYERS) {
      return { ok: false, code: 'room_full', message: `Room ${code} already has ${MAX_PLAYERS} players.` };
    }
    const seatName = sanitizePlayerName(name, room.nextPlayerSeq + 1);
    const sessionFull = sessionSeatRefusal(room, seatName);
    if (sessionFull !== null) return sessionFull;
    room.nextPlayerSeq++;
    const player = seatPlayer(room, seatName, () => this._newPlayerId(), this.now());
    return { ok: true, room, player };
  }

  leaveRoom(room, playerId) {
    const idx = room.players.findIndex((p) => p.id === playerId);
    if (idx === -1) return { remainingCount: room.players.length, hostChanged: false };
    const [removed] = room.players.splice(idx, 1);
    const sessEntry = room.sessionPlayers.get(playerId);
    if (sessEntry) sessEntry.active = false;
    recordParticipantStats(room, removed);
    let hostChanged = false;
    if (room.players.length === 0) {
      room.emptySince = this.now();
    } else if (room.hostId === playerId) {
      room.hostId = room.players[0].id;
      hostChanged = true;
    }
    return { remainingCount: room.players.length, hostChanged, removed };
  }

  renamePlayer(room, playerId, rawName) {
    const player = this.getPlayer(room, playerId);
    if (!player) return { ok: false, code: 'not_in_room', message: 'Player is not in this room.' };
    const nextName = sanitizePlayerName(rawName, 1);
    player.name = nextName;
    if (room.sessionPlayers.has(playerId)) {
      room.sessionPlayers.get(playerId).name = nextName;
    }
    if (room.board.departedParticipants.has(playerId)) {
      room.board.departedParticipants.get(playerId).name = nextName;
    }
    return { ok: true, player };
  }

  configureRoom(room, playerId, { config, generator, guardianAngel } = {}) {
    const isHost = room.hostId === playerId;
    if (room.board.state === 'playing' && !isHost) {
      return {
        ok: false,
        code: 'mid_game_config_locked',
        message: 'Only the room host can change board settings while a game is in progress.',
      };
    }
    const locked = this._lockedOutOfReset(room, playerId);
    if (locked !== null) return locked;
    const nextConfig = config === undefined ? { ...room.config } : validBoardConfig(config);
    if (nextConfig === null) {
      return { ok: false, code: 'invalid_config', message: 'Invalid board dimensions or mine count.' };
    }
    const nextGenRaw = generator === undefined ? room.generator : generator;
    const genCheck = validateGeneratorConfig(nextGenRaw, nextConfig);
    if (!genCheck.ok) return genCheck;

    const nextGA = guardianAngel === undefined ? room.guardianAngel : Boolean(guardianAngel);
    room.config = nextConfig;
    room.generator = genCheck.generator;
    room.guardianAngel = nextGA;
    this._dealFreshBoard(room);
    return { ok: true };
  }

  // A player locked out after a mine cannot end the game in play by dealing
  // a fresh board, whether by a new board or by changing the settings.
  _lockedOutOfReset(room, playerId) {
    if (room.board.state !== 'playing' || activeLockout(room.board, playerId, this.now()) === null) return null;
    return {
      ok: false,
      code: 'locked_out',
      message: 'You are locked out after hitting a mine; wait for the timer or let teammates finish.',
    };
  }

  _dealFreshBoard(room) {
    const nextNum = room.board.gameNumber + 1;
    room.board = createBoardState(room.config, nextNum);
    for (const p of room.players) {
      p.gameStats = emptyGameStats();
    }
    for (const [id, entry] of room.sessionPlayers) {
      if (!entry.active && entry.sessionStats.gamesPlayed === 0) {
        room.sessionPlayers.delete(id);
      }
    }
  }

  newBoard(room, playerId, seenGameNumber) {
    if (!this.getPlayer(room, playerId)) {
      return { ok: false, code: 'not_in_room', message: 'Player is not in this room.' };
    }
    if (Number.isInteger(seenGameNumber) && seenGameNumber !== room.board.gameNumber) {
      return { ok: true, kind: 'noop', reason: 'already-restarted', gameNumber: room.board.gameNumber };
    }
    const locked = this._lockedOutOfReset(room, playerId);
    if (locked !== null) return locked;
    this._dealFreshBoard(room);
    return { ok: true, kind: 'new-board', gameNumber: room.board.gameNumber };
  }

  _buildPatch(room, player, action, focusCell, extra, nowMs) {
    const { board } = room;
    return {
      ok: true,
      kind: 'patch',
      gameNumber: board.gameNumber,
      seq: board.seq,
      actorId: player.id,
      actorName: player.name,
      actorColor: player.color,
      action,
      focusCell,
      startedAt: extra.startedAt ?? null,
      opened: extra.opened ?? [],
      flagChange: extra.flagChange ?? null,
      exploded: extra.exploded ?? [],
      flagsCount: board.flagsCount,
      explodedCount: board.explodedCount,
      revealedCount: board.revealedCount,
      guardianAngelSaved: Boolean(extra.guardianAngelSaved),
      guardianAngelCount: board.guardianAngelCount,
      mineHit: extra.mineHit ?? null,
      lockouts: extra.finish ? [] : publicLockouts(room, nowMs),
      finish: extra.finish ?? null,
    };
  }

  _handleMineHit(room, player, action, focusCell, hitCells, wrongFlagOwners, nowMs, startedAt, guardianAngelSaved) {
    const { board } = room;
    player.gameStats.mineHits++;
    for (const m of hitCells) {
      board.exploded[m] = true;
      board.explodedBy[m] = player.id;
      if (!board.hitMines.includes(m)) board.hitMines.push(m);
    }
    board.explodedCount = board.hitMines.length;

    const aliveOthers = room.players.filter(
      (p) => p.id !== player.id && activeLockout(board, p.id, nowMs) === null);
    if (aliveOthers.length > 0) {
      const lockoutUntil = nowMs + this.lockoutMs;
      if (this.lockoutMs > 0) {
        board.lockouts.set(player.id, {
          until: lockoutUntil,
          startedAt: nowMs,
          cell: focusCell,
          action,
          wrongFlagOwners,
        });
      }
      const hitEvent = {
        seq: board.seq,
        atMs: nowMs,
        actorId: player.id,
        actorName: player.name,
        actorColor: player.color,
        action,
        cell: focusCell,
        cells: hitCells.slice(),
        wrongFlagOwners,
        lockoutUntil,
        lockoutMs: this.lockoutMs,
        fatal: false,
      };
      board.mineHits.push(hitEvent);
      return this._buildPatch(room, player, action, focusCell, {
        startedAt,
        exploded: hitCells.slice(),
        guardianAngelSaved,
        mineHit: hitEvent,
      }, nowMs);
    }

    const lossDetail = {
      actorId: player.id,
      actorName: player.name,
      actorColor: player.color,
      action,
      cell: focusCell,
      wrongFlagOwners,
    };
    const fatalEvent = {
      seq: board.seq,
      atMs: nowMs,
      actorId: player.id,
      actorName: player.name,
      actorColor: player.color,
      action,
      cell: focusCell,
      cells: hitCells.slice(),
      wrongFlagOwners,
      lockoutUntil: null,
      lockoutMs: 0,
      fatal: true,
    };
    board.mineHits.push(fatalEvent);
    finishBoard(room, 'loss', board.hitMines, lossDetail, nowMs);
    return this._buildPatch(room, player, action, focusCell, {
      startedAt,
      exploded: hitCells.slice(),
      guardianAngelSaved,
      mineHit: fatalEvent,
      finish: finalizeOutcomePayload(room),
    }, nowMs);
  }

  applyReveal(room, playerId, index, seenSeq, gameNumber) {
    const player = this.getPlayer(room, playerId);
    if (!player) return { ok: false, code: 'not_in_room', message: 'Player is not in this room.' };
    const otherBoard = otherBoardAction(room.board, gameNumber);
    if (otherBoard !== null) return otherBoard;
    const { config, board } = room;
    const size = config.width * config.height;
    if (!Number.isInteger(index) || index < 0 || index >= size) {
      return { ok: false, code: 'invalid_cell', message: 'Invalid square index.' };
    }
    if (!Number.isInteger(seenSeq) || seenSeq < 0) {
      return { ok: false, code: 'invalid_seq', message: 'Invalid board sequence number.' };
    }
    if (board.state === 'won' || board.state === 'lost') {
      return { ok: true, kind: 'noop', reason: 'game-ended', seq: board.seq };
    }
    const nowMs = this.now();
    const locked = activeLockout(board, player.id, nowMs);
    if (locked) {
      return {
        ok: true,
        kind: 'noop',
        reason: 'locked-out',
        seq: board.seq,
        lockoutRemainingMs: Math.max(0, locked.until - nowMs),
      };
    }
    if (seenSeq === 0 && board.seq > 0 && board.state === 'playing') {
      return { ok: true, kind: 'noop', reason: 'stale-start', seq: board.seq };
    }
    if (board.revealed[index] || board.flagged[index] || board.exploded[index]) {
      return { ok: true, kind: 'noop', reason: 'occupied', seq: board.seq };
    }

    let startedAt = null;
    if (!board.minesPlaced) {
      const placed = BoardGenerators.place(
        room.generator, config.width, config.height, config.mines, index, board.rng);
      board.mines = placed.map(Boolean);
      board.adjacent = Solver.adjacentMap(config.width, config.height, board.mines);
      board.minesPlaced = true;
      board.state = 'playing';
      board.startedAt = nowMs;
      startedAt = nowMs;
    } else if (board.state === 'ready') {
      board.state = 'playing';
      board.startedAt = nowMs;
      startedAt = nowMs;
    }

    let guardianAngelSaved = false;
    if (board.mines[index] && room.guardianAngel && board.seq > 0) {
      const view = buildPlayerView(room);
      const cert = GuardianAngel.certifyEntry(view, index);
      if (cert !== null) {
        const redrawn = GuardianAngel.redrawEntry(cert, index, board.mines, board.rng);
        if (!Solver.layoutAgrees(view, redrawn) || redrawn[index]
            || board.exploded.some((ex, i) => ex && !redrawn[i])) {
          throw new Error('Co-op Guardian Angel redraw contradicted the visible board');
        }
        board.mines = redrawn.map(Boolean);
        board.adjacent = Solver.adjacentMap(config.width, config.height, board.mines);
        board.guardianAngelCount++;
        guardianAngelSaved = true;
      }
    }

    player.gameStats.clicks++;
    player.gameStats.reveals++;
    board.seq++;

    if (board.mines[index]) {
      return this._handleMineHit(room, player, 'reveal', index, [index], [], nowMs, startedAt, guardianAngelSaved);
    }

    const opened = floodRevealCells(room, player.id, index);
    player.gameStats.openedSafe += opened.length;

    let finish = null;
    if (board.revealedCount === size - config.mines) {
      finishBoard(room, 'win', board.hitMines, null, nowMs);
      finish = finalizeOutcomePayload(room);
    }

    return this._buildPatch(room, player, 'reveal', index, {
      startedAt,
      opened,
      guardianAngelSaved,
      finish,
    }, nowMs);
  }

  applyFlag(room, playerId, index, wantFlagged, seenSeq, gameNumber) {
    const player = this.getPlayer(room, playerId);
    if (!player) return { ok: false, code: 'not_in_room', message: 'Player is not in this room.' };
    const otherBoard = otherBoardAction(room.board, gameNumber);
    if (otherBoard !== null) return otherBoard;
    const { config, board } = room;
    const size = config.width * config.height;
    if (!Number.isInteger(index) || index < 0 || index >= size) {
      return { ok: false, code: 'invalid_cell', message: 'Invalid square index.' };
    }
    if (!Number.isInteger(seenSeq) || seenSeq < 0) {
      return { ok: false, code: 'invalid_seq', message: 'Invalid board sequence number.' };
    }
    if (typeof wantFlagged !== 'boolean') {
      return { ok: false, code: 'invalid_flag', message: 'Flag state must be a boolean.' };
    }
    if (board.state === 'won' || board.state === 'lost') {
      return { ok: true, kind: 'noop', reason: 'game-ended', seq: board.seq };
    }
    const nowMs = this.now();
    const locked = activeLockout(board, player.id, nowMs);
    if (locked) {
      return {
        ok: true,
        kind: 'noop',
        reason: 'locked-out',
        seq: board.seq,
        lockoutRemainingMs: Math.max(0, locked.until - nowMs),
      };
    }
    if (board.revealed[index] || board.exploded[index]) {
      return { ok: true, kind: 'noop', reason: board.exploded[index] ? 'occupied' : 'revealed', seq: board.seq };
    }
    if (board.flagged[index] === wantFlagged) {
      return { ok: true, kind: 'noop', reason: 'already-set', seq: board.seq };
    }
    // The square's flag changed after the board its sender saw: removing
    // would take away a teammate's flag that sender never saw.
    if (board.flagChangedSeq[index] > seenSeq) {
      return { ok: true, kind: 'noop', reason: 'stale-flag', seq: board.seq };
    }

    let startedAt = null;
    if (board.state === 'ready' && board.minesPlaced) {
      board.state = 'playing';
      board.startedAt = nowMs;
      startedAt = nowMs;
    }

    board.seq++;
    board.flagged[index] = wantFlagged;
    board.flagChangedSeq[index] = board.seq;
    if (wantFlagged) {
      board.flagOwner[index] = player.id;
      board.flagsCount++;
      player.gameStats.flagsPlaced++;
    } else {
      board.flagOwner[index] = null;
      board.flagsCount--;
      player.gameStats.flagsRemoved++;
    }
    player.gameStats.clicks++;

    return this._buildPatch(room, player, wantFlagged ? 'flag-place' : 'flag-remove', index, {
      startedAt,
      flagChange: {
        cell: index,
        flagged: wantFlagged,
        ownerId: wantFlagged ? player.id : null,
      },
    }, nowMs);
  }

  applyChord(room, playerId, index, seenSeq, gameNumber) {
    const player = this.getPlayer(room, playerId);
    if (!player) return { ok: false, code: 'not_in_room', message: 'Player is not in this room.' };
    const otherBoard = otherBoardAction(room.board, gameNumber);
    if (otherBoard !== null) return otherBoard;
    const { config, board } = room;
    const size = config.width * config.height;
    if (!Number.isInteger(index) || index < 0 || index >= size) {
      return { ok: false, code: 'invalid_cell', message: 'Invalid square index.' };
    }
    if (!Number.isInteger(seenSeq) || seenSeq < 0) {
      return { ok: false, code: 'invalid_seq', message: 'Invalid board sequence number.' };
    }
    if (board.state === 'won' || board.state === 'lost') {
      return { ok: true, kind: 'noop', reason: 'game-ended', seq: board.seq };
    }
    const nowMs = this.now();
    const locked = activeLockout(board, player.id, nowMs);
    if (locked) {
      return {
        ok: true,
        kind: 'noop',
        reason: 'locked-out',
        seq: board.seq,
        lockoutRemainingMs: Math.max(0, locked.until - nowMs),
      };
    }
    if (board.state !== 'playing' || !board.revealed[index] || board.adjacent[index] === 0) {
      return { ok: true, kind: 'noop', reason: 'chord-unavailable', seq: board.seq };
    }

    const around = boardNeighbors(index, config.width, config.height);
    // A flag around the number changed after the board its sender saw: the
    // chord was counted on flags that are no longer there. Reported as
    // chord-unavailable, which every page releases its held press for.
    if (around.some((nb) => board.flagChangedSeq[nb] > seenSeq)) {
      return { ok: true, kind: 'noop', reason: 'chord-unavailable', staleFlags: true, seq: board.seq };
    }
    const markedCount = around.reduce((n, nb) => n + ((board.flagged[nb] || board.exploded[nb]) ? 1 : 0), 0);
    if (markedCount !== board.adjacent[index]) {
      return { ok: true, kind: 'noop', reason: 'chord-unavailable', seq: board.seq };
    }
    const toReveal = around.filter((nb) => !board.revealed[nb] && !board.flagged[nb] && !board.exploded[nb]);
    if (toReveal.length === 0) {
      return { ok: true, kind: 'noop', reason: 'chord-unavailable', seq: board.seq };
    }

    player.gameStats.clicks++;
    player.gameStats.chords++;
    board.seq++;

    const hitMines = toReveal.filter((nb) => board.mines[nb]);
    if (hitMines.length > 0) {
      return this._handleMineHit(
        room, player, 'chord', index, hitMines, wrongFlagOwnersForChord(room, index), nowMs, null, false);
    }

    const opened = [];
    for (const target of toReveal) {
      opened.push(...floodRevealCells(room, player.id, target));
    }
    player.gameStats.openedSafe += opened.length;

    let finish = null;
    if (board.revealedCount === size - config.mines) {
      finishBoard(room, 'win', board.hitMines, null, nowMs);
      finish = finalizeOutcomePayload(room);
    }

    return this._buildPatch(room, player, 'chord', index, {
      opened,
      finish,
    }, nowMs);
  }

  publicSessionTotals(room) {
    const out = [];
    for (const entry of room.sessionPlayers.values()) {
      if (!entry.active && entry.sessionStats.gamesPlayed === 0) continue;
      const s = entry.sessionStats;
      out.push({
        id: entry.id,
        name: entry.name,
        color: entry.color,
        active: entry.active,
        gamesPlayed: s.gamesPlayed,
        wins: s.wins,
        losses: s.losses,
        openedSafe: s.openedSafe,
        bv3: s.bv3,
        bvs: s.totalTimeMs > 0 ? s.bv3 / (s.totalTimeMs / 1000) : 0,
        efficiency: s.clicks > 0 ? s.bv3 / s.clicks : 0,
        clicks: s.clicks,
        reveals: s.reveals,
        flagsPlaced: s.flagsPlaced,
        flagsRemoved: s.flagsRemoved,
        chords: s.chords,
        mineHits: s.mineHits,
        totalTimeMs: s.totalTimeMs,
        winBv3: s.winBv3,
        winTimeMs: s.winTimeMs,
      });
    }
    out.sort((a, b) =>
      b.bv3 - a.bv3 || b.openedSafe - a.openedSafe || b.gamesPlayed - a.gamesPlayed || a.name.localeCompare(b.name));
    return out;
  }

  publicDepartedPlayers(room) {
    const out = [];
    for (const p of room.board.departedParticipants.values()) {
      out.push({
        id: p.id,
        name: p.name,
        color: p.color,
        gameStats: { ...p.gameStats },
      });
    }
    return out;
  }

  snapshotForClient(room, selfId = null, selfRole = 'player') {
    const { board } = room;
    const revealedCells = [];
    const flags = [];
    for (let i = 0; i < board.revealed.length; i++) {
      if (board.revealed[i]) revealedCells.push([i, board.adjacent[i]]);
      else if (board.flagged[i]) flags.push([i, board.flagOwner[i]]);
    }
    const nowMs = this.now();
    const finished = board.state === 'won' || board.state === 'lost';
    return {
      code: room.code,
      selfId,
      selfRole,
      hostId: room.hostId,
      allowJoin: room.allowJoin,
      config: { ...room.config },
      generator: { id: room.generator.id, params: { ...room.generator.params } },
      guardianAngel: room.guardianAngel,
      players: room.players.map(publicPlayer),
      sessionTotals: this.publicSessionTotals(room),
      sessionTeam: { ...room.sessionTeam },
      observers: this.publicObserversList(room),
      board: {
        gameNumber: board.gameNumber,
        seq: board.seq,
        state: board.state,
        elapsedMs: board.state === 'playing' && board.startedAt > 0
          ? Math.max(0, nowMs - board.startedAt)
          : (finished && board.startedAt > 0 ? Math.max(0, board.endedAt - board.startedAt) : 0),
        revealedCount: board.revealedCount,
        flagsCount: board.flagsCount,
        explodedCount: board.explodedCount,
        explodedMines: board.hitMines.slice(),
        guardianAngelCount: board.guardianAngelCount,
        mineHitCount: board.mineHits.length,
        lockouts: board.state === 'playing' ? publicLockouts(room, nowMs) : [],
        departedPlayers: this.publicDepartedPlayers(room),
        revealedCells,
        flags,
        ...(finished ? {
          finalMines: board.mines.slice(),
          hitMines: board.hitMines.slice(),
          lossDetail: board.lossDetail,
          summary: board.summary,
        } : {}),
      },
      history: room.history.slice(),
    };
  }

  listPublicRooms() {
    this.pruneExpiredRooms();
    const out = [];
    for (const room of this.rooms.values()) {
      if (room.players.length === 0 || !room.allowJoin) continue;
      const host = this.getPlayer(room, room.hostId) || room.players[0];
      out.push({
        code: room.code,
        kind: 'room',
        hostName: host.name,
        width: room.config.width,
        height: room.config.height,
        mines: room.config.mines,
        generatorId: room.generator.id,
        generatorParams: { ...room.generator.params },
        guardianAngel: room.guardianAngel,
        allowJoin: room.allowJoin,
        state: room.board.state,
        playerCount: room.players.length,
        observerCount: room.observers.length,
        players: room.players.map((p) => ({ name: p.name, color: p.color })),
        gamesPlayed: room.sessionTeam.wins + room.sessionTeam.losses,
      });
    }
    out.sort((a, b) => a.code.localeCompare(b.code));
    return out;
  }

  pruneExpiredRooms() {
    const cutoff = this.now() - EMPTY_ROOM_TTL_MS;
    for (const [code, room] of this.rooms) {
      if (room.players.length === 0 && room.emptySince !== null && room.emptySince <= cutoff) {
        this.rooms.delete(code);
      }
    }
  }
}

module.exports = {
  PLAYER_COLORS,
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH,
  MAX_PLAYERS,
  MAX_SESSION_PLAYERS,
  MAX_OBSERVERS,
  MAX_ROOMS,
  MAX_HISTORY,
  EMPTY_ROOM_TTL_MS,
  DEATH_LOCKOUT_MS,
  MAX_NAME_LENGTH,
  DEFAULT_CONFIG,
  sanitizePlayerName,
  normalizeRoomCode,
  validBoardConfig,
  validateGeneratorConfig,
  computePlayer3BV,
  CoopRoomManager,
};
