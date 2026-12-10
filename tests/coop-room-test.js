'use strict';

const assert = require('node:assert/strict');
const Solver = require('../solver.js');
const Pregen = require('../pregen.js');
const {
  PLAYER_COLORS,
  EMPTY_ROOM_TTL_MS,
  sanitizePlayerName,
  normalizeRoomCode,
  CoopRoomManager,
} = require('../coop-room.js');

let clock = 100000;
const mgr = new CoopRoomManager({ now: () => clock });

// Name sanitization and room code validation
assert.equal(sanitizePlayerName('  Alice\t\nBob  ', 1), 'Alice Bob');
assert.equal(sanitizePlayerName('   ', 3), 'Player 3');
assert.equal(sanitizePlayerName('x'.repeat(30), 1).length, 20);
assert.equal(normalizeRoomCode(' ab29 '), 'AB29');
assert.equal(normalizeRoomCode('abc'), null);
assert.equal(normalizeRoomCode('AB10'), null); // 0 and 1 excluded from alphabet

// Room lifecycle, join, host migration, empty TTL pruning
const created = mgr.createRoom({
  config: { width: 9, height: 9, mines: 10 },
  guardianAngel: true,
  hostName: 'Host One',
});
assert.equal(created.ok, true);
const room = created.room;
const p1 = created.player;
assert.match(room.code, /^[A-Z2-9]{4}$/);
assert.equal(room.hostId, p1.id);
assert.equal(p1.color, PLAYER_COLORS[0]);
assert.equal(room.board.state, 'ready');

const joined = mgr.joinRoom(room.code.toLowerCase(), { name: 'Player Two' });
assert.equal(joined.ok, true);
const p2 = joined.player;
assert.equal(p2.color, PLAYER_COLORS[1]);
assert.equal(room.players.length, 2);

// Non-host can configure when ready; locked when playing
assert.equal(mgr.configureRoom(room, p2.id, { config: { width: 8, height: 2, mines: 1 } }).ok, true);
assert.equal(room.board.gameNumber, 2);
assert.deepEqual(room.config, { width: 8, height: 2, mines: 1 });

// Snapshot hides mines during ready and playing
const snapReady = mgr.snapshotForClient(room, p1.id);
assert.equal('finalMines' in snapReady.board, false);

// Simultaneous start race: p1 opens cell 0 (seenSeq 0), then lagging p2 clicks cell 15 with seenSeq 0
const r1 = mgr.applyReveal(room, p1.id, 0, 0);
assert.equal(r1.ok, true);
assert.equal(r1.kind, 'patch');
assert.equal(room.board.state, 'playing');
assert.equal(room.board.seq, 1);

const snapPlaying = mgr.snapshotForClient(room, p2.id);
assert.equal('finalMines' in snapPlaying.board, false);

const staleStart = mgr.applyReveal(room, p2.id, 15, 0);
assert.deepEqual(staleStart, { ok: true, kind: 'noop', reason: 'stale-start', seq: 1 });
assert.equal(room.board.seq, 1);

// Non-host locked out of configure mid-game
const lockedCfg = mgr.configureRoom(room, p2.id, { guardianAngel: false });
assert.equal(lockedCfg.ok, false);
assert.equal(lockedCfg.code, 'mid_game_config_locked');

// Intent-based flags avoid double-toggle race
const unrevealedCell = room.board.revealed.findIndex((rev) => !rev);
assert(unrevealedCell >= 0);
const f1 = mgr.applyFlag(room, p1.id, unrevealedCell, true, room.board.seq);
assert.equal(f1.ok, true);
assert.equal(f1.kind, 'patch');
assert.equal(f1.flagsCount, 1);
assert.equal(f1.flagChange.ownerId, p1.id);

const f2Duplicate = mgr.applyFlag(room, p2.id, unrevealedCell, true, room.board.seq - 1);
assert.equal(f2Duplicate.ok, true);
assert.equal(f2Duplicate.kind, 'noop');
assert.equal(f2Duplicate.reason, 'already-set');
assert.equal(room.board.flagsCount, 1);
assert.equal(room.board.flagOwner[unrevealedCell], p1.id);

// Reveal on a flagged cell is a harmless noop
const revFlagged = mgr.applyReveal(room, p2.id, unrevealedCell, room.board.seq);
assert.equal(revFlagged.kind, 'noop');
assert.equal(revFlagged.reason, 'occupied');

// Unflag cleanly
const unflag = mgr.applyFlag(room, p2.id, unrevealedCell, false, room.board.seq);
assert.equal(unflag.kind, 'patch');
assert.equal(unflag.flagsCount, 0);

// Complete win across two players on 8x2/1
const mineCell = room.board.mines.findIndex((m) => m);
const safeToOpen = [];
for (let i = 0; i < 16; i++) {
  if (!room.board.mines[i] && !room.board.revealed[i]) safeToOpen.push(i);
}
for (let k = 0; k < safeToOpen.length; k++) {
  const idx = safeToOpen[k];
  if (room.board.revealed[idx]) continue;
  clock += 150;
  const actor = k % 2 === 0 ? p1.id : p2.id;
  const res = mgr.applyReveal(room, actor, idx, room.board.seq);
  assert.equal(res.ok, true);
}
assert.equal(room.board.state, 'won');
assert.equal(room.history.length, 1);
assert.equal(room.history[0].outcome, 'win');
assert.equal(room.history[0].bv3, Pregen.board3BV(8, 2, room.board.mines));
const totalShare = room.history[0].players.reduce((s, p) => s + p.share, 0);
assert(Math.abs(totalShare - 1) < 1e-9);
assert.equal(Array.isArray(mgr.snapshotForClient(room, p1.id).board.finalMines), true);
assert.equal(mgr.snapshotForClient(room, p1.id).board.state, 'won');

// Duplicate newBoard guard
const currentGame = room.board.gameNumber;
const nb1 = mgr.newBoard(room, p1.id, currentGame);
assert.equal(nb1.kind, 'new-board');
assert.equal(room.board.gameNumber, currentGame + 1);
const nbDup = mgr.newBoard(room, p2.id, currentGame);
assert.deepEqual(nbDup, { ok: true, kind: 'noop', reason: 'already-restarted', gameNumber: currentGame + 1 });

// Wrong-flag chord attribution across teammates
assert.equal(mgr.configureRoom(room, p1.id, {
  config: { width: 8, height: 2, mines: 1 },
  guardianAngel: false,
}).ok, true);
// Set deterministic board: mine at 15, open 0..13 (avoiding 7 and 14 so we have covered cells)
{
  const b = room.board;
  b.mines = new Array(16).fill(false);
  b.mines[15] = true;
  b.adjacent = Solver.adjacentMap(8, 2, b.mines);
  b.minesPlaced = true;
  b.state = 'playing';
  b.startedAt = clock;
  b.seq = 1;
  // Open cell 5 (adjacent=0, floods 0..5 & 8..13, leaving 6(1), 14(1), 7(1), 15(mine)? Wait: 15 only touches 6,7,14!)
  // So cell 5 has adjacent=0 and flood stops before 6,7,14,15; wait let's open cell 6 manually (adjacent=1)
  b.revealed[6] = true;
  b.revealedBy[6] = p1.id;
  b.revealedCount = 1;
  // p1 wrongly flags cell 7 (safe), then p2 chords on cell 6 -> hits mine at 15!
  const wrongFlag = mgr.applyFlag(room, p1.id, 7, true, b.seq);
  assert.equal(wrongFlag.kind, 'patch');
  clock += 500;
  const chordLoss = mgr.applyChord(room, p2.id, 6, b.seq);
  assert.equal(chordLoss.kind, 'patch');
  assert.equal(room.board.state, 'lost');
  assert.equal(chordLoss.finish.state, 'lost');
  assert.equal(chordLoss.finish.outcome, 'loss');
  assert.deepEqual(chordLoss.finish.hitMines, [15]);
  assert.equal(chordLoss.finish.lossDetail.actorId, p2.id);
  assert.equal(chordLoss.finish.lossDetail.action, 'chord');
  assert.deepEqual(chordLoss.finish.lossDetail.wrongFlagOwners, [
    { cell: 7, ownerId: p1.id, ownerName: p1.name },
  ]);
}

// Authoritative Guardian Angel 50/50 save
assert.equal(mgr.configureRoom(room, p1.id, {
  config: { width: 8, height: 2, mines: 2 },
  guardianAngel: true,
}).ok, true);
{
  const b = room.board;
  b.mines = new Array(16).fill(false);
  b.mines[0] = true; // proven mine (covered) so game continues after 50/50 resolves
  b.mines[6] = true; // 50/50 between 6 and 14
  b.adjacent = Solver.adjacentMap(8, 2, b.mines);
  b.minesPlaced = true;
  b.state = 'playing';
  b.startedAt = clock;
  b.seq = 1;
  for (let i = 0; i < 16; i++) {
    if (i === 0 || i === 8 || i === 6 || i === 14) continue;
    b.revealed[i] = true;
    b.revealedCount++;
  }
  const gaRes = mgr.applyReveal(room, p2.id, 6, b.seq);
  assert.equal(gaRes.ok, true);
  assert.equal(gaRes.kind, 'patch');
  assert.equal(gaRes.guardianAngelSaved, true);
  assert.equal(gaRes.guardianAngelCount, 1);
  assert.equal(room.board.state, 'playing');
  assert.equal(room.board.mines[6], false);
  assert.equal(room.board.mines[14], true);
  // Clicking the now-proven mine 14 still kills
  const fatalRes = mgr.applyReveal(room, p1.id, 14, b.seq);
  assert.equal(room.board.state, 'lost');
  assert.equal(fatalRes.finish.outcome, 'loss');
}

// Non-default generator and infeasible rejection
const pinkCreated = mgr.createRoom({
  config: { width: 9, height: 9, mines: 10 },
  generator: { id: 'pink-noise', params: { alpha: 1.5 } },
  guardianAngel: false,
  hostName: 'Pink Host',
});
assert.equal(pinkCreated.ok, true);
assert.equal(pinkCreated.room.generator.id, 'pink-noise');
assert.equal(pinkCreated.room.generator.params.alpha, 1.5);
const infeasible = mgr.configureRoom(pinkCreated.room, pinkCreated.player.id, {
  config: { width: 8, height: 1, mines: 1 },
  generator: { id: 'weird-8' },
});
assert.equal(infeasible.ok, false);
assert.equal(infeasible.code, 'infeasible_generator');
assert.equal(pinkCreated.room.config.width, 9);

// Private rooms (`allowJoin`), locking mid-room (`setAllowJoin`), and individual `kickPlayer`
{
  const priv = mgr.createRoom({
    config: { width: 9, height: 9, mines: 10 },
    hostName: 'PrivateHost',
    allowJoin: false,
  });
  assert.equal(priv.ok, true);
  assert.equal(priv.room.allowJoin, false);
  assert.equal(mgr.listPublicRooms().some((r) => r.code === priv.room.code), false);
  const rejJoin = mgr.joinRoom(priv.room.code, { name: 'Intruder' });
  assert.equal(rejJoin.ok, false);
  assert.equal(rejJoin.code, 'room_closed');

  assert.equal(mgr.setAllowJoin(priv.room, priv.player.id, true).ok, true);
  assert.equal(mgr.listPublicRooms().some((r) => r.code === priv.room.code), true);
  const guest1 = mgr.joinRoom(priv.room.code, { name: 'Guest One' });
  assert.equal(guest1.ok, true);
  assert.equal(mgr.setAllowJoin(priv.room, guest1.player.id, false).code, 'not_host');

  // Turning off allowJoin hides room from public list, blocks new joins, keeps Guest One in
  assert.equal(mgr.setAllowJoin(priv.room, priv.player.id, false).allowJoin, false);
  assert.equal(mgr.listPublicRooms().some((r) => r.code === priv.room.code), false);
  assert.equal(priv.room.players.length, 2);
  assert.equal(mgr.joinRoom(priv.room.code, { name: 'Blocked Two' }).code, 'room_closed');

  // Guest cannot kick anyone; host cannot kick self; host kicks Guest One and records stats
  assert.equal(mgr.kickPlayer(priv.room, guest1.player.id, priv.player.id).code, 'not_host');
  assert.equal(mgr.kickPlayer(priv.room, priv.player.id, priv.player.id).code, 'cannot_kick_self');
  const firstClick = mgr.applyReveal(priv.room, guest1.player.id, 0, 0);
  assert.equal(firstClick.ok, true);
  const kickRes = mgr.kickPlayer(priv.room, priv.player.id, guest1.player.id);
  assert.equal(kickRes.ok, true);
  assert.equal(kickRes.kicked.name, 'Guest One');
  assert.equal(priv.room.players.length, 1);
  assert.equal(priv.room.board.departedParticipants.has(guest1.player.id), true);
  mgr.leaveRoom(priv.room, priv.player.id);
}

// `createRoomFromHandoff` across all 4 states + invalid snapshot rejections
{
  const unplaced = mgr.createRoomFromHandoff({
    code: 'ZZZZ',
    hostName: 'SoloReady',
    config: { width: 8, height: 2, mines: 1 },
    guardianAngel: true,
    snapshot: {
      state: 'ready',
      minesPlaced: false,
      revealedBits: '0'.repeat(16),
      flaggedBits: '0'.repeat(16),
      elapsedMs: 0,
    },
  });
  assert.equal(unplaced.ok, true);
  assert.equal(unplaced.room.code, 'ZZZZ');
  assert.equal(unplaced.room.board.state, 'ready');
  mgr.leaveRoom(unplaced.room, unplaced.player.id);

  // Ready with mines already placed (Endgame drill style) transitions to playing on reveal or flag
  const minesBits = '0'.repeat(15) + '1';
  const preplaced = mgr.createRoomFromHandoff({
    hostName: 'DrillReady',
    config: { width: 8, height: 2, mines: 1 },
    guardianAngel: false,
    snapshot: {
      state: 'ready',
      minesPlaced: true,
      minesBits,
      revealedBits: '1' + '0'.repeat(15),
      flaggedBits: '0'.repeat(16),
      elapsedMs: 0,
    },
  });
  assert.equal(preplaced.ok, true);
  clock += 100;
  const flagStart = mgr.applyFlag(preplaced.room, preplaced.player.id, 15, true, preplaced.room.board.seq);
  assert.equal(flagStart.ok, true);
  assert.equal(preplaced.room.board.state, 'playing');
  assert(flagStart.startedAt !== null);
  mgr.leaveRoom(preplaced.room, preplaced.player.id);

  // Playing handoff preserves revealed + flagged + elapsed + owner stats
  const playing = mgr.createRoomFromHandoff({
    hostName: 'SoloPlaying',
    config: { width: 8, height: 2, mines: 1 },
    guardianAngel: true,
    snapshot: {
      state: 'playing',
      minesPlaced: true,
      minesBits,
      revealedBits: '100' + '0'.repeat(13),
      flaggedBits: '000' + '0'.repeat(12) + '1',
      elapsedMs: 4200,
      guardianAngelCount: 1,
      ownerStats: { clicks: 3, reveals: 1, chords: 0, flagsPlaced: 1, flagsRemoved: 0, openedSafe: 1 },
    },
  });
  assert.equal(playing.ok, true);
  assert.equal(playing.room.board.state, 'playing');
  assert.equal(playing.room.board.revealedCount, 1);
  assert.equal(playing.room.board.flagsCount, 1);
  assert.equal(playing.room.board.guardianAngelCount, 1);
  assert.equal(playing.player.gameStats.clicks, 3);
  mgr.leaveRoom(playing.room, playing.player.id);

  // Won and Lost handoffs populate room summary & history
  const won = mgr.createRoomFromHandoff({
    hostName: 'Winner',
    config: { width: 8, height: 2, mines: 1 },
    snapshot: {
      state: 'won',
      minesPlaced: true,
      minesBits,
      revealedBits: '1'.repeat(15) + '0',
      flaggedBits: '0'.repeat(16),
      elapsedMs: 3500,
    },
  });
  assert.equal(won.ok, true);
  assert.equal(won.room.board.state, 'won');
  assert.equal(won.room.history.length, 1);
  assert.equal(won.room.history[0].outcome, 'win');
  mgr.leaveRoom(won.room, won.player.id);

  const lost = mgr.createRoomFromHandoff({
    hostName: 'Loser',
    config: { width: 8, height: 2, mines: 1 },
    snapshot: {
      state: 'lost',
      minesPlaced: true,
      minesBits,
      revealedBits: '10' + '0'.repeat(14),
      flaggedBits: '0'.repeat(16),
      hitMines: [15],
      elapsedMs: 2100,
    },
  });
  assert.equal(lost.ok, true);
  assert.equal(lost.room.board.state, 'lost');
  assert.deepEqual(lost.room.board.hitMines, [15]);
  assert.equal(lost.room.history[0].outcome, 'loss');
  mgr.leaveRoom(lost.room, lost.player.id);

  // Reject malformed snapshots cleanly
  assert.equal(mgr.createRoomFromHandoff({
    config: { width: 8, height: 2, mines: 1 },
    snapshot: { state: 'ready', minesPlaced: false, revealedBits: '01', flaggedBits: '0'.repeat(16) },
  }).code, 'invalid_snapshot');
  assert.equal(mgr.createRoomFromHandoff({
    config: { width: 8, height: 2, mines: 1 },
    snapshot: { state: 'playing', minesPlaced: true, minesBits: '0'.repeat(16), revealedBits: '1' + '0'.repeat(15), flaggedBits: '0'.repeat(16) },
  }).code, 'invalid_snapshot');
  assert.equal(mgr.createRoomFromHandoff({
    config: { width: 8, height: 2, mines: 1 },
    snapshot: { state: 'playing', minesPlaced: true, minesBits, revealedBits: '0'.repeat(15) + '1', flaggedBits: '0'.repeat(16) },
  }).code, 'invalid_snapshot');
  assert.equal(mgr.createRoomFromHandoff({
    config: { width: 8, height: 2, mines: 1 },
    snapshot: { state: 'playing', minesPlaced: true, minesBits, revealedBits: '1' + '0'.repeat(15), flaggedBits: '1' + '0'.repeat(15) },
  }).code, 'invalid_snapshot');
  assert.equal(mgr.createRoomFromHandoff({
    config: { width: 8, height: 2, mines: 1 },
    snapshot: { state: 'lost', minesPlaced: true, minesBits, revealedBits: '1' + '0'.repeat(15), flaggedBits: '0'.repeat(16), hitMines: [] },
  }).code, 'invalid_snapshot');
}

// Host migration and TTL pruning
const leaveHost = mgr.leaveRoom(room, p1.id);
assert.equal(leaveHost.hostChanged, true);
assert.equal(room.hostId, p2.id);
mgr.leaveRoom(room, p2.id);
assert.equal(room.players.length, 0);
assert.equal(mgr.listPublicRooms().some((r) => r.code === room.code), false);
clock += EMPTY_ROOM_TTL_MS + 1;
mgr.pruneExpiredRooms();
assert.equal(mgr.getRoom(room.code), null);

console.log('coop-room-test: all checks passed');
