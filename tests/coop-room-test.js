'use strict';

const assert = require('node:assert/strict');
const Solver = require('../solver.js');
const GuardianAngel = require('../guardian-angel.js');
const Pregen = require('../pregen.js');
const {
  PLAYER_COLORS,
  EMPTY_ROOM_TTL_MS,
  DEATH_LOCKOUT_MS,
  sanitizePlayerName,
  normalizeRoomCode,
  computePlayer3BV,
  MAX_SESSION_PLAYERS,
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
const r1 = mgr.applyReveal(room, p1.id, 0, 0, room.board.gameNumber);
assert.equal(r1.ok, true);
assert.equal(r1.kind, 'patch');
assert.equal(room.board.state, 'playing');
assert.equal(room.board.seq, 1);

const snapPlaying = mgr.snapshotForClient(room, p2.id);
assert.equal('finalMines' in snapPlaying.board, false);

const staleStart = mgr.applyReveal(room, p2.id, 15, 0, room.board.gameNumber);
assert.deepEqual(staleStart, { ok: true, kind: 'noop', reason: 'stale-start', seq: 1 });
assert.equal(room.board.seq, 1);

// Non-host locked out of configure mid-game
const lockedCfg = mgr.configureRoom(room, p2.id, { guardianAngel: false });
assert.equal(lockedCfg.ok, false);
assert.equal(lockedCfg.code, 'mid_game_config_locked');

// Intent-based flags avoid double-toggle race
const unrevealedCell = room.board.revealed.findIndex((rev) => !rev);
assert(unrevealedCell >= 0);
const f1 = mgr.applyFlag(room, p1.id, unrevealedCell, true, room.board.seq, room.board.gameNumber);
assert.equal(f1.ok, true);
assert.equal(f1.kind, 'patch');
assert.equal(f1.flagsCount, 1);
assert.equal(f1.flagChange.ownerId, p1.id);

const f2Duplicate = mgr.applyFlag(room, p2.id, unrevealedCell, true, room.board.seq - 1, room.board.gameNumber);
assert.equal(f2Duplicate.ok, true);
assert.equal(f2Duplicate.kind, 'noop');
assert.equal(f2Duplicate.reason, 'already-set');
assert.equal(room.board.flagsCount, 1);
assert.equal(room.board.flagOwner[unrevealedCell], p1.id);

// Reveal on a flagged cell is a harmless noop
const revFlagged = mgr.applyReveal(room, p2.id, unrevealedCell, room.board.seq, room.board.gameNumber);
assert.equal(revFlagged.kind, 'noop');
assert.equal(revFlagged.reason, 'occupied');

// Unflag cleanly
const unflag = mgr.applyFlag(room, p2.id, unrevealedCell, false, room.board.seq, room.board.gameNumber);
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
  const res = mgr.applyReveal(room, actor, idx, room.board.seq, room.board.gameNumber);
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

// Wrong-flag chord attribution + timed lockout + teammate continuation + chording off exploded mine
assert.equal(mgr.configureRoom(room, p1.id, {
  config: { width: 8, height: 2, mines: 1 },
  guardianAngel: false,
}).ok, true);
{
  const b = room.board;
  b.mines = new Array(16).fill(false);
  b.mines[15] = true;
  b.adjacent = Solver.adjacentMap(8, 2, b.mines);
  b.minesPlaced = true;
  b.state = 'playing';
  b.startedAt = clock;
  b.seq = 1;
  // Reveal 0..5, 8..13 and 14 (adjacent=1 touching 6,7,15), plus 6 (adjacent=1 touching 7,15)
  for (let i = 0; i < 16; i++) {
    if (i === 7 || i === 15) continue;
    b.revealed[i] = true;
    b.revealedBy[i] = p1.id;
    b.revealedCount++;
  }
  // p1 wrongly flags cell 7 (safe), then p2 chords on cell 6 -> hits mine at 15, locks p2 out 10s
  const wrongFlag = mgr.applyFlag(room, p1.id, 7, true, b.seq, room.board.gameNumber);
  assert.equal(wrongFlag.kind, 'patch');
  clock += 500;
  const chordHit = mgr.applyChord(room, p2.id, 6, b.seq, room.board.gameNumber);
  assert.equal(chordHit.kind, 'patch');
  assert.equal(room.board.state, 'playing');
  assert.equal(chordHit.finish, null);
  assert.deepEqual(chordHit.exploded, [15]);
  assert.equal(chordHit.explodedCount, 1);
  assert.equal(room.board.exploded[15], true);
  assert.equal(chordHit.mineHit.fatal, false);
  assert.equal(chordHit.mineHit.actorId, p2.id);
  assert.equal(chordHit.mineHit.action, 'chord');
  assert.equal(chordHit.mineHit.lockoutMs, DEATH_LOCKOUT_MS);
  assert.deepEqual(chordHit.mineHit.wrongFlagOwners, [
    { cell: 7, ownerId: p1.id, ownerName: p1.name },
  ]);
  assert.equal(chordHit.lockouts.length, 1);
  assert.equal(chordHit.lockouts[0].playerId, p2.id);
  assert.equal(chordHit.lockouts[0].remainingMs, DEATH_LOCKOUT_MS);

  // Locked-out p2 cannot reveal, flag, chord, or restart mid-game
  const lockedReveal = mgr.applyReveal(room, p2.id, 7, b.seq, room.board.gameNumber);
  assert.equal(lockedReveal.kind, 'noop');
  assert.equal(lockedReveal.reason, 'locked-out');
  assert.equal(lockedReveal.lockoutRemainingMs, DEATH_LOCKOUT_MS);
  assert.equal(mgr.applyFlag(room, p2.id, 7, false, b.seq, room.board.gameNumber).reason, 'locked-out');
  assert.equal(mgr.applyChord(room, p2.id, 14, b.seq, room.board.gameNumber).reason, 'locked-out');
  assert.equal(mgr.newBoard(room, p2.id, room.board.gameNumber).code, 'locked_out');
  // Exploded mine itself cannot be flagged or clicked
  assert.equal(mgr.applyFlag(room, p1.id, 15, true, b.seq, room.board.gameNumber).reason, 'occupied');
  assert.equal(mgr.applyReveal(room, p1.id, 15, b.seq, room.board.gameNumber).reason, 'occupied');

  // Surviving p1 removes the wrong flag on 7 and chords 14 off exploded mine 15 to WIN!
  assert.equal(mgr.applyFlag(room, p1.id, 7, false, b.seq, room.board.gameNumber).flagsCount, 0);
  const winChord = mgr.applyChord(room, p1.id, 14, b.seq, room.board.gameNumber);
  assert.equal(winChord.kind, 'patch');
  assert.equal(room.board.state, 'won');
  assert.equal(winChord.finish.outcome, 'win');
  assert.deepEqual(winChord.finish.hitMines, [15]);
  assert.equal(winChord.finish.summary.teamMineHits, 1);
  const p2Stats = winChord.finish.summary.players.find((p) => p.id === p2.id);
  assert.equal(p2Stats.mineHits, 1);
}

// A host locked out after a mine cannot reset the board by changing its
// settings either, changed or unchanged: only a teammate's new board or the
// lockout's end lets the board go.
assert.equal(mgr.configureRoom(room, p1.id, {
  config: { width: 8, height: 2, mines: 1 },
  guardianAngel: false,
}).ok, true);
{
  const b = room.board;
  b.mines = new Array(16).fill(false);
  b.mines[15] = true;
  b.adjacent = Solver.adjacentMap(8, 2, b.mines);
  b.minesPlaced = true;
  b.state = 'playing';
  b.startedAt = clock;
  b.seq = 1;
  assert.equal(room.hostId, p1.id);
  const hostHit = mgr.applyReveal(room, p1.id, 15, b.seq, room.board.gameNumber);
  assert.equal(hostHit.mineHit.fatal, false);
  const gameNumber = room.board.gameNumber;
  for (const change of [{ guardianAngel: true }, {}, { config: { width: 9, height: 9, mines: 10 } }]) {
    const refused = mgr.configureRoom(room, p1.id, change);
    assert.equal(refused.code, 'locked_out', 'a locked-out host cannot reset the board through its settings');
  }
  assert.equal(room.board.gameNumber, gameNumber, 'the board stays');
  assert.equal(room.board.state, 'playing');
  assert.deepEqual([room.guardianAngel, room.config], [false, { width: 8, height: 2, mines: 1 }], 'the settings stay');
  assert.equal(mgr.newBoard(room, p2.id, gameNumber).kind, 'new-board');
}

// Simultaneous wipe across 2 players + lockout expiry on same board
assert.equal(mgr.configureRoom(room, p1.id, {
  config: { width: 8, height: 2, mines: 2 },
  guardianAngel: false,
}).ok, true);
{
  const b = room.board;
  b.mines = new Array(16).fill(false);
  b.mines[14] = true;
  b.mines[15] = true;
  b.adjacent = Solver.adjacentMap(8, 2, b.mines);
  b.minesPlaced = true;
  b.state = 'playing';
  b.startedAt = clock;
  b.seq = 1;
  b.revealed[5] = true;
  b.revealedCount = 1;

  // p2 hits mine 14 -> locked out for 10s
  const hit1 = mgr.applyReveal(room, p2.id, 14, b.seq, room.board.gameNumber);
  assert.equal(hit1.mineHit.fatal, false);
  assert.equal(room.board.state, 'playing');

  // After DEATH_LOCKOUT_MS elapses, p2 automatically rejoins on the same board
  clock += DEATH_LOCKOUT_MS;
  assert.deepEqual(mgr.snapshotForClient(room, p2.id).board.lockouts, []);
  const p2After = mgr.applyFlag(room, p2.id, 15, true, b.seq, room.board.gameNumber);
  assert.equal(p2After.kind, 'patch');
  assert.equal(mgr.applyFlag(room, p2.id, 15, false, b.seq, room.board.gameNumber).kind, 'patch');

  // p1 hits mine 15 -> p1 locked out; while p1 is locked out, p2 hits mine... wait only 1 mine left
  // Let's configure a 2-mine simultaneous wipe directly on a fresh game:
  assert.equal(mgr.newBoard(room, p1.id, room.board.gameNumber).kind, 'new-board');
  const b2 = room.board;
  b2.mines = new Array(16).fill(false);
  b2.mines[14] = true;
  b2.mines[15] = true;
  b2.adjacent = Solver.adjacentMap(8, 2, b2.mines);
  b2.minesPlaced = true;
  b2.state = 'playing';
  b2.startedAt = clock;
  b2.seq = 1;
  b2.revealed[5] = true;
  b2.revealedCount = 1;

  const firstHit = mgr.applyReveal(room, p2.id, 14, b2.seq, room.board.gameNumber);
  assert.equal(firstHit.mineHit.fatal, false);
  assert.equal(room.board.state, 'playing');
  clock += 1000;
  // Wrong-flag chord by p1 onto 15 while p2 is still locked out -> Team loss with wrong-flag attribution
  assert.equal(mgr.applyFlag(room, p2.id, 7, true, b2.seq, room.board.gameNumber).reason, 'locked-out'); // p2 still locked
  assert.equal(mgr.applyFlag(room, p1.id, 15, false, b2.seq, room.board.gameNumber).kind, 'noop');
  // Put wrong flag at 7 by p1 and chord on 13? Wait 13 touches 4,5,6,12,14 (14 is exploded).
  // Reveal 6 (touches 5,7,13,14,15; adjacent=2 since 14 & 15 are mines), flag 7 wrongly by p1, chord 6 -> hits 15 fatally!
  b2.revealed[6] = true;
  b2.revealedCount++;
  assert.equal(mgr.applyFlag(room, p1.id, 7, true, b2.seq, room.board.gameNumber).kind, 'patch');
  const secondFatal = mgr.applyChord(room, p1.id, 6, b2.seq, room.board.gameNumber);
  assert.equal(secondFatal.mineHit.fatal, true);
  assert.equal(room.board.state, 'lost');
  assert.deepEqual(secondFatal.finish.hitMines, [14, 15]);
  assert.equal(secondFatal.finish.summary.teamMineHits, 2);
  assert.deepEqual(secondFatal.finish.lossDetail.wrongFlagOwners, [
    { cell: 7, ownerId: p1.id, ownerName: p1.name },
  ]);
}

// Authoritative Guardian Angel 50/50 save + exploded mine preservation (view.knownMines)
assert.equal(mgr.configureRoom(room, p1.id, {
  config: { width: 8, height: 2, mines: 2 },
  guardianAngel: true,
}).ok, true);
{
  const b = room.board;
  b.mines = new Array(16).fill(false);
  b.mines[0] = true; // proven mine (neighbor 8 revealed) so hitting it explodes and locks p1 out
  b.mines[6] = true; // genuine 50/50 between 6 and 14
  b.adjacent = Solver.adjacentMap(8, 2, b.mines);
  b.minesPlaced = true;
  b.state = 'playing';
  b.startedAt = clock;
  b.seq = 1;
  for (let i = 0; i < 16; i++) {
    if (i === 0 || i === 3 || i === 6 || i === 14) continue;
    b.revealed[i] = true;
    b.revealedCount++;
  }
  // p1 hits proven mine 0 -> 0 explodes and locks out p1 (Guardian Angel never saves proven mines)
  const expHit = mgr.applyReveal(room, p1.id, 0, b.seq, room.board.gameNumber);
  assert.equal(expHit.mineHit.fatal, false);
  assert.equal(room.board.exploded[0], true);
  assert.equal(room.board.state, 'playing');

  // Direct proof check with view.knownMines: if 0 is exploded and 8 is covered beside adjacent=1,
  // knownMines proves 0 is a mine (1) and 8 is safe (2).
  const proofView = {
    width: 8, height: 2, mines: 2,
    revealed: b.revealed.map((v, i) => (i === 8 ? false : v)),
    adjacent: b.adjacent,
    knownMines: b.exploded,
  };
  const proofWithExploded = GuardianAngel.proveFacts(proofView, GuardianAngel.rawClues(proofView));
  assert.equal(proofWithExploded.get(0), 1);
  assert.equal(proofWithExploded.get(8), 2);

  // p2 clicks 6 (50/50 between 6 and 14) -> GA saves 6->14 without moving exploded mine 0
  const gaRes = mgr.applyReveal(room, p2.id, 6, b.seq, room.board.gameNumber);
  assert.equal(gaRes.ok, true);
  assert.equal(gaRes.kind, 'patch');
  assert.equal(gaRes.guardianAngelSaved, true);
  assert.equal(gaRes.guardianAngelCount, 1);
  assert.equal(room.board.state, 'playing');
  assert.equal(room.board.mines[0], true);
  assert.equal(room.board.exploded[0], true);
  assert.equal(room.board.mines[6], false);
  assert.equal(room.board.mines[14], true);

  // Clicking now-proven mine 14 while p1 is still locked out causes simultaneous wipe
  const fatalRes = mgr.applyReveal(room, p2.id, 14, b.seq, room.board.gameNumber);
  assert.equal(room.board.state, 'lost');
  assert.equal(fatalRes.finish.outcome, 'loss');
  assert.deepEqual(fatalRes.finish.hitMines, [0, 14]);
}

// 1-player room loses immediately on first mine hit
{
  const soloRoom = mgr.createRoom({ config: { width: 8, height: 2, mines: 1 }, guardianAngel: false, hostName: 'SoloRoom' });
  const sb = soloRoom.room.board;
  sb.mines = new Array(16).fill(false);
  sb.mines[15] = true;
  sb.adjacent = Solver.adjacentMap(8, 2, sb.mines);
  sb.minesPlaced = true;
  sb.state = 'playing';
  sb.startedAt = clock;
  sb.seq = 1;
  sb.revealed[0] = true;
  sb.revealedCount = 1;
  const soloHit = mgr.applyReveal(soloRoom.room, soloRoom.player.id, 15, 1, soloRoom.room.board.gameNumber);
  assert.equal(soloRoom.room.board.state, 'lost');
  assert.equal(soloHit.mineHit.fatal, true);
  mgr.leaveRoom(soloRoom.room, soloRoom.player.id);
}

// Room observers & invite lifecycle (any player can invite even when allowJoin=false; host-only kick)
{
  const obsHost = mgr.createRoom({ config: { width: 8, height: 2, mines: 1 }, hostName: 'ObsHost', allowJoin: true });
  const r = obsHost.room;
  const h = obsHost.player;
  const o1 = mgr.observeRoom(r.code, { name: 'Watcher 1' });
  assert.equal(o1.ok, true);
  assert.equal(mgr.listPublicRooms().find((item) => item.code === r.code).observerCount, 1);
  assert.equal(mgr.renameObserver(r, o1.observer.id, 'Watcher Renamed').observer.name, 'Watcher Renamed');

  // Add second player p2, then turn allowJoin off: non-host p2 can still invite observer o1
  const j2 = mgr.joinRoom(r.code, { name: 'Teammate' });
  assert.equal(j2.ok, true);
  assert.equal(mgr.setAllowJoin(r, h.id, false).allowJoin, false);
  assert.equal(mgr.observeRoom(r.code, { name: 'LateWatcher' }).code, 'room_closed');
  assert.equal(mgr.observeRoom(r.code, { name: 'Migrated', bypassAllowJoin: true }).ok, true);

  // Observer cannot invite anyone; non-host p2 can invite o1
  assert.equal(mgr.inviteObserver(r, o1.observer.id, o1.observer.id).code, 'not_allowed');
  const inv = mgr.inviteObserver(r, j2.player.id, o1.observer.id);
  assert.equal(inv.ok, true);
  assert.equal(inv.inviter.id, j2.player.id);
  assert.equal(mgr.declineInvite(r, o1.observer.id).ok, true);
  assert.equal(mgr.acceptInvite(r, o1.observer.id).code, 'no_invite');

  // Re-invite + accept promotes reusing observer ID and renamed display name
  assert.equal(mgr.inviteObserver(r, j2.player.id, o1.observer.id).ok, true);
  const acc = mgr.acceptInvite(r, o1.observer.id);
  assert.equal(acc.ok, true);
  assert.equal(acc.player.id, o1.observer.id);
  assert.equal(acc.player.name, 'Watcher Renamed');
  assert.equal(r.players.length, 3);

  // Kick observer is host-only
  const migObs = r.observers[0];
  assert.equal(mgr.kickObserver(r, j2.player.id, migObs.id).code, 'not_host');
  assert.equal(mgr.kickObserver(r, h.id, migObs.id).ok, true);
  assert.equal(r.observers.length, 0);

  mgr.leaveRoom(r, h.id);
  mgr.leaveRoom(r, j2.player.id);
  mgr.leaveRoom(r, acc.player.id);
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

// Generator parameters outside the schema are refused before any board is
// placed: placement runs in the server's message handler, where a string
// scale never ends its noise loop and a fractional letter count throws.
for (const params of [{ scale: '1e999' }, { scale: 1e999 }, { scale: 1 }, { hue: 3 }, null, [], 'x']) {
  const bad = mgr.createRoom({
    config: { width: 9, height: 9, mines: 10 },
    generator: { id: 'pink-noise', params },
    hostName: 'Bad Gen',
  });
  assert.equal(bad.ok, false, `pink-noise params ${JSON.stringify(params)} refused`);
  assert.equal(bad.code, 'invalid_generator');
}
{
  const bad = mgr.createRoom({
    config: { width: 9, height: 9, mines: 10 },
    generator: { id: 'letterforms', params: { letters: 1.5 } },
    hostName: 'Bad Letters',
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'invalid_generator');
  const badHandoff = mgr.createRoomFromHandoff({
    hostName: 'Bad Handoff',
    config: { width: 9, height: 9, mines: 10 },
    generator: { id: 'pink-noise', params: { scale: '1e999' } },
    guardianAngel: false,
    snapshot: { state: 'ready', minesPlaced: false, revealedBits: '0'.repeat(81), flaggedBits: '0'.repeat(81), elapsedMs: 0 },
  });
  assert.equal(badHandoff.ok, false);
  assert.equal(badHandoff.code, 'invalid_generator');
  const badConfigure = mgr.configureRoom(pinkCreated.room, pinkCreated.player.id, {
    config: { width: 9, height: 9, mines: 10 },
    generator: { id: 'letterforms', params: { letters: 2.5 } },
  });
  assert.equal(badConfigure.ok, false);
  assert.equal(badConfigure.code, 'invalid_generator');
  const letters = mgr.createRoom({
    config: { width: 9, height: 9, mines: 10 },
    generator: { id: 'letterforms', params: { letters: 2 } },
    hostName: 'Two Letters',
  });
  assert.equal(letters.ok, true);
  assert.equal(mgr.applyReveal(letters.room, letters.player.id, 0, 0, 1).ok, true, 'a whole letter count places');
  mgr.leaveRoom(letters.room, letters.player.id);
}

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
  const firstClick = mgr.applyReveal(priv.room, guest1.player.id, 0, 0, priv.room.board.gameNumber);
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
      guardianAngelCount: 0,
      ownerStats: { clicks: 0, reveals: 0, chords: 0, flagsPlaced: 0, flagsRemoved: 0 },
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
      guardianAngelCount: 0,
      ownerStats: { clicks: 0, reveals: 0, chords: 0, flagsPlaced: 0, flagsRemoved: 0 },
    },
  });
  assert.equal(preplaced.ok, true);
  clock += 100;
  const flagStart = mgr.applyFlag(preplaced.room, preplaced.player.id, 15, true, preplaced.room.board.seq, preplaced.room.board.gameNumber);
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
      ownerStats: { clicks: 2, reveals: 1, chords: 0, flagsPlaced: 1, flagsRemoved: 0 },
    },
  });
  assert.equal(playing.ok, true);
  assert.equal(playing.player.gameStats.openedSafe, 1, 'opened squares come from the board');
  assert.equal(playing.room.board.state, 'playing');
  assert.equal(playing.room.board.revealedCount, 1);
  assert.equal(playing.room.board.flagsCount, 1);
  assert.equal(playing.room.board.guardianAngelCount, 1);
  assert.equal(playing.player.gameStats.clicks, 2);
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
      guardianAngelCount: 0,
      ownerStats: { clicks: 1, reveals: 1, chords: 0, flagsPlaced: 0, flagsRemoved: 0 },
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
      guardianAngelCount: 0,
      ownerStats: { clicks: 2, reveals: 2, chords: 0, flagsPlaced: 0, flagsRemoved: 0 },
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
  // A win needs every safe square open, and only a loss has hit mines.
  assert.equal(mgr.createRoomFromHandoff({
    config: { width: 8, height: 2, mines: 1 },
    snapshot: { state: 'won', minesPlaced: true, minesBits, revealedBits: '1'.repeat(14) + '00', flaggedBits: '0'.repeat(16) },
  }).message, 'Won game requires every safe square opened.');
  assert.equal(mgr.createRoomFromHandoff({
    config: { width: 8, height: 2, mines: 1 },
    snapshot: { state: 'won', minesPlaced: true, minesBits, revealedBits: '1'.repeat(15) + '0', flaggedBits: '0'.repeat(16), hitMines: [15] },
  }).message, 'Only a lost game has hit mines.');

  // A live board always has a safe square left: the last one's opening wins.
  const counts = { clicks: 1, reveals: 1, chords: 0, flagsPlaced: 0, flagsRemoved: 0 };
  for (const state of ['playing', 'ready']) {
    assert.equal(mgr.createRoomFromHandoff({
      config: { width: 8, height: 2, mines: 1 },
      snapshot: { state, minesPlaced: true, minesBits, revealedBits: '1'.repeat(15) + '0', flaggedBits: '0'.repeat(16),
        elapsedMs: 100, guardianAngelCount: 0, ownerStats: counts },
    }).message, 'A game still in play has a safe square left to open.', state);
  }
  // The owner's counts must be the ones solo play produces for that board.
  const handoffWith = (extra, bits = { revealedBits: '11' + '0'.repeat(14), flaggedBits: '0'.repeat(15) + '1' }) =>
    mgr.createRoomFromHandoff({
      hostName: 'Counts',
      config: { width: 8, height: 2, mines: 1 },
      snapshot: { state: 'playing', minesPlaced: true, minesBits, ...bits, elapsedMs: 100, guardianAngelCount: 0,
        ownerStats: { clicks: 2, reveals: 1, chords: 0, flagsPlaced: 1, flagsRemoved: 0 }, ...extra },
    });
  const fine = handoffWith({});
  assert.equal(fine.ok, true, 'one reveal opening two squares and one flag');
  mgr.leaveRoom(fine.room, fine.player.id);
  for (const [why, extra] of [
    ['missing counts', { ownerStats: undefined }],
    ['clicks that do not add up', { ownerStats: { clicks: 0, reveals: 500, chords: 0, flagsPlaced: 1, flagsRemoved: 0 } }],
    ['more opening clicks than squares', { ownerStats: { clicks: 4, reveals: 3, chords: 0, flagsPlaced: 1, flagsRemoved: 0 } }],
    ['flags that do not match the board', { ownerStats: { clicks: 3, reveals: 1, chords: 0, flagsPlaced: 2, flagsRemoved: 0 } }],
    ['a fractional count', { ownerStats: { clicks: 2.5, reveals: 1.5, chords: 0, flagsPlaced: 1, flagsRemoved: 0 } }],
    ['an extra count', { ownerStats: { clicks: 2, reveals: 1, chords: 0, flagsPlaced: 1, flagsRemoved: 0, openedSafe: 9 } }],
    ['a string Guardian Angel count', { guardianAngelCount: '1' }],
    ['a missing elapsed time', { elapsedMs: undefined }],
    ['a negative elapsed time', { elapsedMs: -5 }],
  ]) {
    assert.equal(handoffWith(extra).code, 'invalid_snapshot', why);
  }
  // An elapsed time past a day is refused, not cut short to one.
  const dayLong = handoffWith({ elapsedMs: 86400000 });
  assert.equal(dayLong.ok, true, 'a day in play is accepted');
  mgr.leaveRoom(dayLong.room, dayLong.player.id);
  assert.equal(handoffWith({ elapsedMs: 86400001 }).message, 'A game in play over a day cannot be handed off.');

  // The state's own facts. A board not started yet has no time, no Guardian
  // Angel save and no opening click, though it may hold flags placed before
  // the first click; a board in play has had a click or an open square.
  const readyWith = (extra) => mgr.createRoomFromHandoff({
    hostName: 'NotStarted',
    config: { width: 8, height: 2, mines: 1 },
    snapshot: { state: 'ready', minesPlaced: false, revealedBits: '0'.repeat(16), flaggedBits: '0'.repeat(15) + '1',
      elapsedMs: 0, guardianAngelCount: 0, ownerStats: { clicks: 1, reveals: 0, chords: 0, flagsPlaced: 1, flagsRemoved: 0 },
      ...extra },
  });
  const flaggedFirst = readyWith({});
  assert.equal(flaggedFirst.ok, true, 'a board flagged before its first click');
  mgr.leaveRoom(flaggedFirst.room, flaggedFirst.player.id);
  for (const [why, extra] of [
    ['elapsed time', { elapsedMs: 1000 }],
    ['a Guardian Angel save', { guardianAngelCount: 1 }],
    ['an opening click', { minesPlaced: true, minesBits, revealedBits: '1' + '0'.repeat(15), flaggedBits: '0'.repeat(16),
      ownerStats: { clicks: 1, reveals: 1, chords: 0, flagsPlaced: 0, flagsRemoved: 0 } }],
  ]) {
    assert.equal(readyWith(extra).message, 'A game not started yet has no time, Guardian Angel saves or opening clicks.', why);
  }
  const playingWith = (bits, ownerStats) => mgr.createRoomFromHandoff({
    hostName: 'InPlay',
    config: { width: 8, height: 2, mines: 1 },
    snapshot: { state: 'playing', minesPlaced: true, minesBits, revealedBits: '0'.repeat(16), ...bits,
      elapsedMs: 100, guardianAngelCount: 0, ownerStats },
  });
  const flagStarted = playingWith({ flaggedBits: '0'.repeat(15) + '1' },
    { clicks: 1, reveals: 0, chords: 0, flagsPlaced: 1, flagsRemoved: 0 });
  assert.equal(flagStarted.ok, true, 'a pre-placed board started by a flag');
  mgr.leaveRoom(flagStarted.room, flagStarted.player.id);
  assert.equal(playingWith({ flaggedBits: '0'.repeat(16) },
    { clicks: 0, reveals: 0, chords: 0, flagsPlaced: 0, flagsRemoved: 0 }).message,
  'A game in play has had a click or an open square.');
}

// A room's session holds at most MAX_SESSION_PLAYERS different players:
// joining, acting and leaving under ever new names cannot grow its rows and
// the departed counts every broadcast carries. A name that left still
// rejoins into its own row.
{
  const busy = mgr.createRoom({ config: { width: 8, height: 2, mines: 1 }, hostName: 'BusyHost', allowJoin: true });
  const busyRoom = busy.room;
  for (let i = 1; i < MAX_SESSION_PLAYERS; i++) {
    const visitor = mgr.joinRoom(busyRoom.code, { name: 'Visitor ' + i });
    assert.equal(visitor.ok, true);
    assert.equal(mgr.applyFlag(busyRoom, visitor.player.id, i % 16, i % 2 === 1, busyRoom.board.seq, busyRoom.board.gameNumber).ok, true);
    mgr.leaveRoom(busyRoom, visitor.player.id);
  }
  assert.equal(busyRoom.sessionPlayers.size, MAX_SESSION_PLAYERS);
  const refused = mgr.joinRoom(busyRoom.code, { name: 'One Too Many' });
  assert.equal(refused.code, 'session_full', 'a new name past the session cap is refused');
  assert.equal(busyRoom.sessionPlayers.size, MAX_SESSION_PLAYERS);
  assert(busyRoom.board.departedParticipants.size < MAX_SESSION_PLAYERS);
  const returning = mgr.joinRoom(busyRoom.code, { name: 'Visitor 3' });
  assert.equal(returning.ok, true, 'a name that left still rejoins');
  assert.equal(busyRoom.sessionPlayers.size, MAX_SESSION_PLAYERS);
  mgr.leaveRoom(busyRoom, returning.player.id);
  mgr.leaveRoom(busyRoom, busy.player.id);
}

// A lockout outlives leaving: a player who hit a mine, left, and rejoined
// under the same name is still locked out until it expires.
{
  const lr = mgr.createRoom({ config: { width: 8, height: 2, mines: 2 }, guardianAngel: false, hostName: 'Stayer' });
  const stayer = lr.player;
  const quitter = mgr.joinRoom(lr.room.code, { name: 'Quitter' }).player;
  const b = lr.room.board;
  b.mines = new Array(16).fill(false);
  b.mines[14] = true;
  b.mines[15] = true;
  b.adjacent = Solver.adjacentMap(8, 2, b.mines);
  b.minesPlaced = true;
  b.state = 'playing';
  b.startedAt = clock;
  b.seq = 1;
  b.revealed[0] = true;
  b.revealedCount = 1;
  assert.equal(mgr.applyReveal(lr.room, quitter.id, 14, b.seq, b.gameNumber).mineHit.fatal, false);
  mgr.leaveRoom(lr.room, quitter.id);
  assert.deepEqual(mgr.snapshotForClient(lr.room, stayer.id).board.lockouts, [], 'a departed player is not listed');
  clock += 1000;
  const back = mgr.joinRoom(lr.room.code, { name: 'Quitter' }).player;
  assert.equal(back.id, quitter.id, 'the same name resumes the player');
  const blocked = mgr.applyReveal(lr.room, back.id, 1, b.seq, b.gameNumber);
  assert.equal(blocked.reason, 'locked-out', 'rejoining does not end the lockout');
  assert.equal(blocked.lockoutRemainingMs, DEATH_LOCKOUT_MS - 1000);
  assert.equal(mgr.snapshotForClient(lr.room, back.id).board.lockouts[0].playerId, back.id);
  clock += DEATH_LOCKOUT_MS;
  assert.equal(mgr.applyReveal(lr.room, back.id, 1, b.seq, b.gameNumber).kind, 'patch', 'it expires on time');
  mgr.leaveRoom(lr.room, back.id);
  mgr.leaveRoom(lr.room, stayer.id);
}

// An action made on a board older than a square's latest flag change acts
// on flags its sender never saw: a chord opens nothing (chord-unavailable,
// staleFlags) and a removal takes nothing (stale-flag).
{
  const sr = mgr.createRoom({ config: { width: 8, height: 2, mines: 1 }, guardianAngel: false, hostName: 'Seer' });
  const seer = sr.player;
  const mate = mgr.joinRoom(sr.room.code, { name: 'Mate' }).player;
  const b = sr.room.board;
  b.mines = new Array(16).fill(false);
  b.mines[2] = true;
  b.adjacent = Solver.adjacentMap(8, 2, b.mines);
  b.minesPlaced = true;
  b.state = 'playing';
  b.startedAt = clock;
  b.seq = 1;
  for (const i of [9, 10]) {
    b.revealed[i] = true;
    b.revealedCount++;
  }
  // The seer sees Mate's correct flag on the mine at 2 beside the 1 at 9.
  assert.equal(mgr.applyFlag(sr.room, mate.id, 2, true, b.seq, b.gameNumber).kind, 'patch');
  const seen = b.seq;
  // Before the seer's chord arrives, Mate moves the flag to the safe 1.
  assert.equal(mgr.applyFlag(sr.room, mate.id, 2, false, b.seq, b.gameNumber).kind, 'patch');
  assert.equal(mgr.applyFlag(sr.room, mate.id, 1, true, b.seq, b.gameNumber).kind, 'patch');
  const staleChord = mgr.applyChord(sr.room, seer.id, 9, seen, b.gameNumber);
  assert.equal(staleChord.reason, 'chord-unavailable', 'the chord the seer counted on flag 2 opens nothing');
  assert.equal(staleChord.staleFlags, true);
  assert.equal(b.exploded[2], false, 'no mine hit, no blame');
  assert.equal(b.state, 'playing');
  // Mate puts a flag back on 2 (a replacement): the seer's removal, made
  // on the board with Mate's first flag there, takes nothing.
  assert.equal(mgr.applyFlag(sr.room, mate.id, 1, false, b.seq, b.gameNumber).kind, 'patch');
  assert.equal(mgr.applyFlag(sr.room, mate.id, 2, true, b.seq, b.gameNumber).kind, 'patch');
  assert.equal(mgr.applyFlag(sr.room, seer.id, 2, false, seen, b.gameNumber).reason, 'stale-flag');
  assert.equal(b.flagged[2], true, 'the replacement flag stays');
  const freshChord = mgr.applyChord(sr.room, seer.id, 9, b.seq, b.gameNumber);
  assert.equal(freshChord.kind, 'patch', 'a chord on the current board opens');
  assert.equal(b.revealed[0] && b.revealed[1] && b.revealed[8], true);
  mgr.leaveRoom(sr.room, mate.id);
  mgr.leaveRoom(sr.room, seer.id);
}

// Per-player 3BV attribution, wrong-flag split opening no-double-count, partial loss 3BV, and sessionTotals + departed contributors
{
  const sr = mgr.createRoom({ config: { width: 8, height: 2, mines: 2 }, guardianAngel: false, hostName: 'Alpha' });
  const rm = sr.room;
  const pa = sr.player;
  const pb = mgr.joinRoom(rm.code, { name: 'Beta' }).player;

  // Deterministic 8x2/2 board:
  // Mines at 7 and 15 (rightmost column).
  // Adjacent: col 6 (6, 14) = 2; cols 0..5 = 0 (one big zero opening covering cols 0..6!).
  // Board 3BV = 1 (entire opening)!
  // Let's also test multiple regions: put mines at 2 and 10 (splitting board into left 2x2 zero opening at 0,8,
  // isolated border at 1,9? Wait: 2(1),10(1) -> neighbors of mines are col 1 (1,9) and col 3 (3,11).
  // Col 0 (0,8) = 0 -> covers cols 0..1 -> 1 zero region!
  // Cols 4..7 (4,5,6,7,12,13,14,15) = 0? No, col 3 has mines at 2,10 -> col 3 adjacent=2, cols 4..7 = 0!
  // So left zero opening (0,8 -> covers 0,1,8,9), middle isolated? Wait: every cell in col 3 touches col 4 (0)!
  // So cols 4..7 + col 3 = 1 zero opening! Total 3BV = 2 zero openings!
  // Plus let's add a third mine at 7 so 6,14,15 touch mine 7 (15 is beside zero? Wait 14 is in col 6 which touches 5 (0)).
  // Wait let's use 8x3/2? Even simpler: mines at 2 and 11 on 8x2:
  // Row 0: 0 1 2* 3  4  5  6  7
  // Row 1: 8 9 10 11* 12 13 14 15
  // 0, 8 = 0 (touches 1, 9; opening covers 0,1,8,9).
  // 10 touches 2* and 11* -> isolated number! (Wait: 10 only touches 1,2*,3,8(0)! Wait 8 is 0 so 10 touches zero 8? Wait: 8 touches 9,0,1 — NOT 10! Yes, (0,1) does NOT touch (2,1)!)
  // Wait: what touches 10? (1,0)=1, (2,0)=2*, (3,0)=3, (1,1)=9, (3,1)=11*. Zero cells are at 0,8 (don't touch 10) and 5,6,7,13,14,15 (col 5..7 don't touch col 2)!
  //Wait: col 4 (4,12) touches 3,5,11*,13 -> 4 and 12 have adjacent=1! So 5,6,7,13,14,15 are ALL 0! And 3 has adjacent=2 (touches 2*,11*) and DOES NOT touch col 5!
  // So isolated numbers: 3 and 10 (2 isolated) + 2 zero openings ({0,1,8,9} and {4..7,12..15}) -> total 3BV = 4!
  const b = rm.board;
  b.mines = new Array(16).fill(false);
  b.mines[2] = true;
  b.mines[11] = true;
  b.adjacent = Solver.adjacentMap(8, 2, b.mines);
  b.minesPlaced = true;
  b.state = 'ready';

  // Wrong flag on zero cell 8 by pb splits left opening {0, 8} temporarily: pa opens 0 at seq 1, pb opens 8 later -> left opening must credit pa ONCE
  clock += 100;
  assert.equal(mgr.applyFlag(rm, pb.id, 8, true, 0, rm.board.gameNumber).flagsCount, 1);
  clock += 100;
  const openLeft = mgr.applyReveal(rm, pa.id, 0, rm.board.seq, rm.board.gameNumber);
  assert.equal(openLeft.kind, 'patch');
  assert.equal(rm.board.revealed[8], false); // paused by flag
  // Verify during active play gameStats.bv3 stays 0 (no hidden-zero info exposed)
  assert.equal(pa.gameStats.bv3, 0);

  // pb unflags 8 and reveals 8 (second click in same left opening!), plus reveals isolated cell 3
  assert.equal(mgr.applyFlag(rm, pb.id, 8, false, rm.board.seq, rm.board.gameNumber).flagsCount, 0);
  assert.equal(mgr.applyReveal(rm, pb.id, 8, rm.board.seq, rm.board.gameNumber).kind, 'patch');
  assert.equal(mgr.applyReveal(rm, pb.id, 3, rm.board.seq, rm.board.gameNumber).kind, 'patch');

  // pb leaves mid-game after contributing; pa finishes right opening (5) and isolated cell 10 -> WIN!
  assert.equal(mgr.leaveRoom(rm, pb.id).remainingCount, 1);
  // While pb left mid-game after finishing 0 prior games, sessionTotals still includes pa (active)
  assert.equal(mgr.applyReveal(rm, pa.id, 5, rm.board.seq, rm.board.gameNumber).kind, 'patch');
  clock += 1900;
  const winLast = mgr.applyReveal(rm, pa.id, 10, rm.board.seq, rm.board.gameNumber);
  assert.equal(rm.board.state, 'won');
  assert.equal(winLast.finish.summary.bv3, 4);
  assert.equal(winLast.finish.summary.solvedBv3, 4);

  const paSum1 = winLast.finish.summary.players.find((p) => p.id === pa.id);
  const pbSum1 = winLast.finish.summary.players.find((p) => p.id === pb.id);
  // Left opening credited ONCE to pa (opened 0 before pb opened 8); right opening (5) + isolated (10) -> pa = 3; isolated (3) -> pb = 1
  assert.equal(paSum1.bv3, 3);
  assert.equal(pbSum1.bv3, 1);
  assert.equal(paSum1.bv3 + pbSum1.bv3, winLast.finish.summary.bv3);

  // Departed contributor pb is preserved in room sessionTotals with active: false!
  const sess1 = mgr.publicSessionTotals(rm);
  const pbSess = sess1.find((s) => s.id === pb.id);
  const paSess = sess1.find((s) => s.id === pa.id);
  assert.equal(pbSess.active, false);
  assert.equal(pbSess.gamesPlayed, 1);
  assert.equal(pbSess.wins, 1);
  assert.equal(pbSess.bv3, 1);
  assert.equal(paSess.bv3, 3);
  assert.equal(paSess.wins, 1);

  // Rename updates sessionTotals name; second game loss adds partial solvedBv3 & accumulates losses/hits
  mgr.renamePlayer(rm, pa.id, 'AlphaRenamed');
  const pc = mgr.joinRoom(rm.code, { name: 'Gamma' }).player;
  assert.equal(mgr.newBoard(rm, pa.id, rm.board.gameNumber).kind, 'new-board');
  const b2 = rm.board;
  b2.mines = new Array(16).fill(false);
  b2.mines[2] = true;
  b2.mines[11] = true;
  b2.adjacent = Solver.adjacentMap(8, 2, b2.mines);
  b2.minesPlaced = true;
  b2.state = 'ready';

  assert.equal(mgr.applyReveal(rm, pc.id, 5, 0, rm.board.gameNumber).kind, 'patch'); // right opening (+1 solvedBv3)
  clock += 500;
  // pc hits mine 2 (locks out pc), then pa hits mine 11 -> Team loss with partial solvedBv3 = 1 < 4!
  assert.equal(mgr.applyReveal(rm, pc.id, 2, rm.board.seq, rm.board.gameNumber).mineHit.fatal, false);
  const loss2 = mgr.applyReveal(rm, pa.id, 11, rm.board.seq, rm.board.gameNumber);
  assert.equal(rm.board.state, 'lost');
  assert.equal(loss2.finish.summary.bv3, 4);
  assert.equal(loss2.finish.summary.solvedBv3, 1);
  assert.equal(loss2.finish.summary.players.find((p) => p.id === pc.id).bv3, 1);
  assert.equal(loss2.finish.summary.players.find((p) => p.id === pa.id).bv3, 0);

  const sess2 = mgr.publicSessionTotals(rm);
  const paSess2 = sess2.find((s) => s.id === pa.id);
  assert.equal(paSess2.name, 'AlphaRenamed');
  assert.equal(paSess2.gamesPlayed, 2);
  assert.equal(paSess2.wins, 1);
  assert.equal(paSess2.losses, 1);
  assert.equal(paSess2.bv3, 3);
  assert.equal(paSess2.mineHits, 1);
  assert.equal(sess2.find((s) => s.id === pb.id).gamesPlayed, 1); // pb did not participate in game 2
  assert.equal(sess2.find((s) => s.id === pc.id).bv3, 1);

  // Direct check of computePlayer3BV against Pregen.board3BV
  const checkRes = computePlayer3BV(8, 2, b2.mines, b2.adjacent, b2.revealed, b2.revealedBy, b2.revealedSeq);
  assert.equal(checkRes.totalBv3, Pregen.board3BV(8, 2, b2.mines));
  assert.equal(checkRes.solvedBv3, 1);

  mgr.leaveRoom(rm, pa.id);
  mgr.leaveRoom(rm, pc.id);
}

// Actions carry their board's game number: one that arrives after a rematch
// is a no-op on the new board. Room game counts cover every finished game,
// past the history list's cap.
{
  const made = mgr.createRoom({ config: { width: 8, height: 2, mines: 1 }, hostName: 'Rematcher' });
  const rm = made.room;
  const pr = made.player;
  const plant = () => {
    rm.board.mines = new Array(16).fill(false);
    rm.board.mines[15] = true;
    rm.board.adjacent = Solver.adjacentMap(8, 2, rm.board.mines);
    rm.board.minesPlaced = true;
  };
  plant();
  assert.equal(mgr.applyReveal(rm, pr.id, 0, 0).code, 'invalid_game', 'an action without a game number is refused');
  for (let i = 0; i < 200; i++) rm.history.push({ placeholder: i });
  clock += 100;
  assert.equal(mgr.applyReveal(rm, pr.id, 0, 0, 1).kind, 'patch');
  clock += 1000;
  const winSeq = rm.board.seq;
  assert.notEqual(mgr.applyReveal(rm, pr.id, 7, winSeq, 1).finish, null);
  assert.equal(rm.history.length, 200);
  assert.deepEqual(rm.sessionTeam, { wins: 1, losses: 0, totalTimeMs: 1000 });
  assert.deepEqual(mgr.snapshotForClient(rm, pr.id).sessionTeam, rm.sessionTeam);
  assert.equal(mgr.listPublicRooms().find((r) => r.code === rm.code).gamesPlayed, 1);

  assert.equal(mgr.newBoard(rm, pr.id, 1).kind, 'new-board');
  plant();
  const late = mgr.applyReveal(rm, pr.id, 0, winSeq, 1);
  assert.deepEqual([late.kind, late.reason], ['noop', 'other-game']);
  assert.equal(mgr.applyFlag(rm, pr.id, 3, true, winSeq, 1).reason, 'other-game');
  assert.equal(mgr.applyChord(rm, pr.id, 6, winSeq, 1).reason, 'other-game');
  assert.deepEqual([rm.board.revealedCount, rm.board.flagsCount, rm.board.seq, rm.board.state], [0, 0, 0, 'ready']);
  assert.equal(pr.gameStats.clicks, 0, 'a late action is not credited on the new board');
  clock += 100;
  assert.equal(mgr.applyReveal(rm, pr.id, 15, 0, 2).finish.outcome, 'loss');
  assert.deepEqual(rm.sessionTeam, { wins: 1, losses: 1, totalTimeMs: 1000 });
  mgr.leaveRoom(rm, pr.id);
}

// Merge by name: a player who rejoins under the same name resumes the
// departed player (id, color when free, session counts, counts on the board in
// play), through a join or an accepted invite; no merge while an active player
// holds the name.
{
  const made = mgr.createRoom({ config: { width: 8, height: 2, mines: 2 }, hostName: 'Ana' });
  const rm = made.room;
  const ana = made.player;
  const plant = () => {
    rm.board.mines = new Array(16).fill(false);
    rm.board.mines[2] = true;
    rm.board.mines[11] = true;
    rm.board.adjacent = Solver.adjacentMap(8, 2, rm.board.mines);
    rm.board.minesPlaced = true;
  };
  plant();
  const bo = mgr.joinRoom(rm.code, { name: 'Bo' }).player;
  assert.equal(bo.color, PLAYER_COLORS[1]);
  clock += 100;
  assert.equal(mgr.applyReveal(rm, bo.id, 0, 0, 1).kind, 'patch'); // left opening: 4 safe squares
  mgr.leaveRoom(rm, bo.id);
  assert.equal(mgr.publicDepartedPlayers(rm).length, 1);

  const back = mgr.joinRoom(rm.code, { name: ' Bo ' }).player;
  assert.equal(back.id, bo.id, 'the same name resumes the departed player');
  assert.equal(back.color, PLAYER_COLORS[1]);
  assert.deepEqual([back.gameStats.openedSafe, back.gameStats.clicks], [4, 1], 'counts on the board in play return');
  assert.deepEqual(mgr.publicDepartedPlayers(rm), [], 'no separate (left) row for the current game');
  assert.deepEqual(mgr.publicSessionTotals(rm).filter((s) => s.name === 'Bo').map((s) => s.active), [true]);

  clock += 1000;
  for (const cell of [3, 5]) assert.equal(mgr.applyReveal(rm, ana.id, cell, rm.board.seq, 1).kind, 'patch');
  const win = mgr.applyReveal(rm, ana.id, 10, rm.board.seq, 1);
  assert.equal(win.finish.outcome, 'win');
  assert.deepEqual(win.finish.summary.players.filter((p) => p.name === 'Bo').map((p) => [p.id, p.bv3, p.openedSafe]),
    [[bo.id, 1, 4]], 'one row credits the left opening to the resumed player');

  // Leave after the game; another player takes the free color; the rejoin keeps
  // the session counts with a new color.
  mgr.leaveRoom(rm, bo.id);
  assert.equal(mgr.newBoard(rm, ana.id, 1).kind, 'new-board');
  const cy = mgr.joinRoom(rm.code, { name: 'Cy' }).player;
  assert.equal(cy.color, PLAYER_COLORS[1]);
  const again = mgr.joinRoom(rm.code, { name: 'Bo' }).player;
  assert.equal(again.id, bo.id);
  assert.equal(again.color, PLAYER_COLORS[2], 'a color taken meanwhile is not reused');
  assert.deepEqual([again.gameStats.openedSafe, again.sessionStats.wins, again.sessionStats.gamesPlayed], [0, 1, 1]);
  const boTotals = mgr.publicSessionTotals(rm).filter((s) => s.name === 'Bo');
  assert.deepEqual(boTotals.map((s) => [s.id, s.active, s.wins, s.color]), [[bo.id, true, 1, PLAYER_COLORS[2]]]);

  // An active holder of the name blocks the merge.
  const twin = mgr.joinRoom(rm.code, { name: 'Bo' }).player;
  assert.notEqual(twin.id, bo.id);
  assert.equal(mgr.publicSessionTotals(rm).filter((s) => s.name === 'Bo').length, 2);
  mgr.leaveRoom(rm, twin.id);

  // An accepted invite resumes the departed player too.
  mgr.leaveRoom(rm, bo.id);
  const watcher = mgr.observeRoom(rm.code, { name: 'Bo' }).observer;
  assert.equal(mgr.inviteObserver(rm, ana.id, watcher.id).ok, true);
  const accepted = mgr.acceptInvite(rm, watcher.id);
  assert.equal(accepted.player.id, bo.id);
  assert.equal(accepted.player.sessionStats.wins, 1);
  assert.equal(mgr.publicSessionTotals(rm).filter((s) => s.name === 'Bo').length, 1);

  for (const p of [...rm.players]) mgr.leaveRoom(rm, p.id);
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
