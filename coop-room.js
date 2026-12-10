'use strict';

// Authoritative room and board state for LAN Co-op mode.
// Runs in Node.js only (not shipped to browsers) and reuses the exact pure
// RNG, board generator, Guardian Angel, solver, and 3BV modules from the game.

const crypto = require('node:crypto');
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
const MAX_ROOMS = 32;
const MAX_HISTORY = 200;
const EMPTY_ROOM_TTL_MS = 60000;
const MAX_NAME_LENGTH = 20;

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
  };
}

function emptySessionStats() {
  return {
    gamesPlayed: 0,
    wins: 0,
    losses: 0,
    openedSafe: 0,
    clicks: 0,
    flagsPlaced: 0,
    chords: 0,
  };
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
    flagged: new Array(size).fill(false),
    flagOwner: new Array(size).fill(null),
    flagSeq: new Array(size).fill(0),
    revealedCount: 0,
    flagsCount: 0,
    startedAt: 0,
    endedAt: 0,
    guardianAngelCount: 0,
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
  };
}

function boardNeighbors(index, width, height) {
  return GuardianAngel.neighbors(index, width, height);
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

function recordParticipantStats(room, player) {
  const stats = player.gameStats;
  if (stats.clicks === 0 && stats.openedSafe === 0) return;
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

  const timeMs = board.startedAt > 0 ? Math.max(0, nowMs - board.startedAt) : 0;
  const bv3 = Pregen.board3BV(config.width, config.height, board.mines);
  const totalSafe = config.width * config.height - config.mines;
  const participants = collectParticipants(room);

  let teamClicks = 0;
  let teamChords = 0;
  let teamFlagsPlaced = 0;
  let teamFlagsRemoved = 0;
  for (const participant of participants) {
    const g = participant.gameStats;
    teamClicks += g.clicks;
    teamChords += g.chords;
    teamFlagsPlaced += g.flagsPlaced;
    teamFlagsRemoved += g.flagsRemoved;
  }

  for (const player of room.players) {
    const g = player.gameStats;
    const s = player.sessionStats;
    s.gamesPlayed++;
    if (outcome === 'win') s.wins++;
    else s.losses++;
    s.openedSafe += g.openedSafe;
    s.clicks += g.clicks;
    s.flagsPlaced += g.flagsPlaced;
    s.chords += g.chords;
  }

  const playersSummary = participants
    .filter((p) => p.gameStats.clicks > 0 || p.gameStats.openedSafe > 0 || room.players.some((ap) => ap.id === p.id))
    .map((p) => ({
      id: p.id,
      name: p.name,
      color: p.color,
      openedSafe: p.gameStats.openedSafe,
      share: totalSafe > 0 ? p.gameStats.openedSafe / totalSafe : 0,
      clicks: p.gameStats.clicks,
      reveals: p.gameStats.reveals,
      chords: p.gameStats.chords,
      flagsPlaced: p.gameStats.flagsPlaced,
      flagsRemoved: p.gameStats.flagsRemoved,
    }))
    .sort((a, b) => b.openedSafe - a.openedSafe || b.clicks - a.clicks || a.name.localeCompare(b.name));

  const summary = {
    gameNumber: board.gameNumber,
    endedAt: nowMs,
    outcome,
    timeMs,
    bv3,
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
    if (board.revealed[idx] || board.flagged[idx]) continue;
    board.revealed[idx] = true;
    board.revealedBy[idx] = playerId;
    board.revealedCount++;
    opened.push([idx, board.adjacent[idx]]);
    if (board.adjacent[idx] === 0) {
      for (const nb of boardNeighbors(idx, config.width, config.height)) {
        if (!board.revealed[nb] && !board.flagged[nb]) stack.push(nb);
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
  constructor({ now = Date.now, randomBytes = crypto.randomBytes } = {}) {
    this.now = now;
    this.randomBytes = randomBytes;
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

  createRoom({ config, generator, guardianAngel = true, hostName } = {}) {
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

    const code = this._generateCode();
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
      config: cfg,
      generator: genCheck.generator,
      guardianAngel: Boolean(guardianAngel),
      players: [player],
      nextPlayerSeq: 1,
      board: createBoardState(cfg, 1),
      history: [],
      emptySince: null,
      createdAt: this.now(),
    };
    this.rooms.set(code, room);
    return { ok: true, room, player };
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
    if (room.players.length >= MAX_PLAYERS) {
      return { ok: false, code: 'room_full', message: `Room ${code} already has ${MAX_PLAYERS} players.` };
    }
    const fallbackNum = room.nextPlayerSeq + 1;
    room.nextPlayerSeq++;
    const player = {
      id: this._newPlayerId(),
      name: sanitizePlayerName(name, fallbackNum),
      color: pickPlayerColor(room),
      joinedAt: this.now(),
      gameStats: emptyGameStats(),
      sessionStats: emptySessionStats(),
    };
    if (room.players.length === 0) room.hostId = player.id;
    room.emptySince = null;
    room.players.push(player);
    return { ok: true, room, player };
  }

  leaveRoom(room, playerId) {
    const idx = room.players.findIndex((p) => p.id === playerId);
    if (idx === -1) return { remainingCount: room.players.length, hostChanged: false };
    const [removed] = room.players.splice(idx, 1);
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

  _dealFreshBoard(room) {
    const nextNum = room.board.gameNumber + 1;
    room.board = createBoardState(room.config, nextNum);
    for (const p of room.players) {
      p.gameStats = emptyGameStats();
    }
  }

  newBoard(room, playerId, seenGameNumber) {
    if (!this.getPlayer(room, playerId)) {
      return { ok: false, code: 'not_in_room', message: 'Player is not in this room.' };
    }
    if (Number.isInteger(seenGameNumber) && seenGameNumber !== room.board.gameNumber) {
      return { ok: true, kind: 'noop', reason: 'already-restarted', gameNumber: room.board.gameNumber };
    }
    this._dealFreshBoard(room);
    return { ok: true, kind: 'new-board', gameNumber: room.board.gameNumber };
  }

  applyReveal(room, playerId, index, seenSeq) {
    const player = this.getPlayer(room, playerId);
    if (!player) return { ok: false, code: 'not_in_room', message: 'Player is not in this room.' };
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
    if (seenSeq === 0 && board.seq > 0 && board.state === 'playing') {
      return { ok: true, kind: 'noop', reason: 'stale-start', seq: board.seq };
    }
    if (board.revealed[index] || board.flagged[index]) {
      return { ok: true, kind: 'noop', reason: 'occupied', seq: board.seq };
    }

    const nowMs = this.now();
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
    }

    let guardianAngelSaved = false;
    if (board.mines[index] && room.guardianAngel && board.seq > 0) {
      const view = buildPlayerView(room);
      const cert = GuardianAngel.certifyEntry(view, index);
      if (cert !== null) {
        const redrawn = GuardianAngel.redrawEntry(cert, index, board.mines, board.rng);
        if (!Solver.layoutAgrees(view, redrawn) || redrawn[index]) {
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
      const lossDetail = {
        actorId: player.id,
        actorName: player.name,
        actorColor: player.color,
        action: 'reveal',
        cell: index,
        wrongFlagOwners: [],
      };
      finishBoard(room, 'loss', [index], lossDetail, nowMs);
      return {
        ok: true,
        kind: 'patch',
        gameNumber: board.gameNumber,
        seq: board.seq,
        actorId: player.id,
        actorName: player.name,
        actorColor: player.color,
        action: 'reveal',
        focusCell: index,
        startedAt,
        opened: [],
        flagChange: null,
        flagsCount: board.flagsCount,
        revealedCount: board.revealedCount,
        guardianAngelSaved,
        guardianAngelCount: board.guardianAngelCount,
        finish: finalizeOutcomePayload(room),
      };
    }

    const opened = floodRevealCells(room, player.id, index);
    player.gameStats.openedSafe += opened.length;

    let finish = null;
    if (board.revealedCount === size - config.mines) {
      finishBoard(room, 'win', [], null, nowMs);
      finish = finalizeOutcomePayload(room);
    }

    return {
      ok: true,
      kind: 'patch',
      gameNumber: board.gameNumber,
      seq: board.seq,
      actorId: player.id,
      actorName: player.name,
      actorColor: player.color,
      action: 'reveal',
      focusCell: index,
      startedAt,
      opened,
      flagChange: null,
      flagsCount: board.flagsCount,
      revealedCount: board.revealedCount,
      guardianAngelSaved,
      guardianAngelCount: board.guardianAngelCount,
      finish,
    };
  }

  applyFlag(room, playerId, index, wantFlagged, seenSeq) {
    const player = this.getPlayer(room, playerId);
    if (!player) return { ok: false, code: 'not_in_room', message: 'Player is not in this room.' };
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
    if (board.revealed[index]) {
      return { ok: true, kind: 'noop', reason: 'revealed', seq: board.seq };
    }
    if (board.flagged[index] === wantFlagged) {
      return { ok: true, kind: 'noop', reason: 'already-set', seq: board.seq };
    }

    board.seq++;
    board.flagged[index] = wantFlagged;
    if (wantFlagged) {
      board.flagOwner[index] = player.id;
      board.flagSeq[index] = board.seq;
      board.flagsCount++;
      player.gameStats.flagsPlaced++;
    } else {
      board.flagOwner[index] = null;
      board.flagSeq[index] = 0;
      board.flagsCount--;
      player.gameStats.flagsRemoved++;
    }
    player.gameStats.clicks++;

    return {
      ok: true,
      kind: 'patch',
      gameNumber: board.gameNumber,
      seq: board.seq,
      actorId: player.id,
      actorName: player.name,
      actorColor: player.color,
      action: wantFlagged ? 'flag-place' : 'flag-remove',
      focusCell: index,
      startedAt: null,
      opened: [],
      flagChange: {
        cell: index,
        flagged: wantFlagged,
        ownerId: wantFlagged ? player.id : null,
      },
      flagsCount: board.flagsCount,
      revealedCount: board.revealedCount,
      guardianAngelSaved: false,
      guardianAngelCount: board.guardianAngelCount,
      finish: null,
    };
  }

  applyChord(room, playerId, index, seenSeq) {
    const player = this.getPlayer(room, playerId);
    if (!player) return { ok: false, code: 'not_in_room', message: 'Player is not in this room.' };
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
    if (board.state !== 'playing' || !board.revealed[index] || board.adjacent[index] === 0) {
      return { ok: true, kind: 'noop', reason: 'chord-unavailable', seq: board.seq };
    }

    const around = boardNeighbors(index, config.width, config.height);
    const flaggedCount = around.reduce((n, nb) => n + (board.flagged[nb] ? 1 : 0), 0);
    if (flaggedCount !== board.adjacent[index]) {
      return { ok: true, kind: 'noop', reason: 'chord-unavailable', seq: board.seq };
    }
    const toReveal = around.filter((nb) => !board.revealed[nb] && !board.flagged[nb]);
    if (toReveal.length === 0) {
      return { ok: true, kind: 'noop', reason: 'chord-unavailable', seq: board.seq };
    }

    const nowMs = this.now();
    player.gameStats.clicks++;
    player.gameStats.chords++;
    board.seq++;

    const hitMines = toReveal.filter((nb) => board.mines[nb]);
    if (hitMines.length > 0) {
      const lossDetail = {
        actorId: player.id,
        actorName: player.name,
        actorColor: player.color,
        action: 'chord',
        cell: index,
        wrongFlagOwners: wrongFlagOwnersForChord(room, index),
      };
      finishBoard(room, 'loss', hitMines, lossDetail, nowMs);
      return {
        ok: true,
        kind: 'patch',
        gameNumber: board.gameNumber,
        seq: board.seq,
        actorId: player.id,
        actorName: player.name,
        actorColor: player.color,
        action: 'chord',
        focusCell: index,
        startedAt: null,
        opened: [],
        flagChange: null,
        flagsCount: board.flagsCount,
        revealedCount: board.revealedCount,
        guardianAngelSaved: false,
        guardianAngelCount: board.guardianAngelCount,
        finish: finalizeOutcomePayload(room),
      };
    }

    const opened = [];
    for (const target of toReveal) {
      opened.push(...floodRevealCells(room, player.id, target));
    }
    player.gameStats.openedSafe += opened.length;

    let finish = null;
    if (board.revealedCount === size - config.mines) {
      finishBoard(room, 'win', [], null, nowMs);
      finish = finalizeOutcomePayload(room);
    }

    return {
      ok: true,
      kind: 'patch',
      gameNumber: board.gameNumber,
      seq: board.seq,
      actorId: player.id,
      actorName: player.name,
      actorColor: player.color,
      action: 'chord',
      focusCell: index,
      startedAt: null,
      opened,
      flagChange: null,
      flagsCount: board.flagsCount,
      revealedCount: board.revealedCount,
      guardianAngelSaved: false,
      guardianAngelCount: board.guardianAngelCount,
      finish,
    };
  }

  snapshotForClient(room, selfId = null) {
    const { board } = room;
    const revealedCells = [];
    const flags = [];
    for (let i = 0; i < board.revealed.length; i++) {
      if (board.revealed[i]) revealedCells.push([i, board.adjacent[i]]);
      else if (board.flagged[i]) flags.push([i, board.flagOwner[i]]);
    }
    const finished = board.state === 'won' || board.state === 'lost';
    return {
      code: room.code,
      selfId,
      hostId: room.hostId,
      config: { ...room.config },
      generator: { id: room.generator.id, params: { ...room.generator.params } },
      guardianAngel: room.guardianAngel,
      players: room.players.map(publicPlayer),
      board: {
        gameNumber: board.gameNumber,
        seq: board.seq,
        state: board.state,
        elapsedMs: board.state === 'playing' && board.startedAt > 0
          ? Math.max(0, this.now() - board.startedAt)
          : (finished && board.startedAt > 0 ? Math.max(0, board.endedAt - board.startedAt) : 0),
        revealedCount: board.revealedCount,
        flagsCount: board.flagsCount,
        guardianAngelCount: board.guardianAngelCount,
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
      if (room.players.length === 0) continue;
      const host = this.getPlayer(room, room.hostId) || room.players[0];
      out.push({
        code: room.code,
        hostName: host.name,
        width: room.config.width,
        height: room.config.height,
        mines: room.config.mines,
        generatorId: room.generator.id,
        guardianAngel: room.guardianAngel,
        state: room.board.state,
        playerCount: room.players.length,
        players: room.players.map((p) => ({ name: p.name, color: p.color })),
        gamesPlayed: room.history.length,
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
  MAX_ROOMS,
  MAX_HISTORY,
  EMPTY_ROOM_TTL_MS,
  MAX_NAME_LENGTH,
  DEFAULT_CONFIG,
  sanitizePlayerName,
  normalizeRoomCode,
  validBoardConfig,
  validateGeneratorConfig,
  CoopRoomManager,
};
