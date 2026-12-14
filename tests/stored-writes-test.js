'use strict';
// storage.js writes to stored values, on a fake IndexedDB that applies a
// transaction's puts only when it commits: updateUserdataKinds reads and
// writes in one transaction and reports what is stored only once
// committed; a failed commit or a throwing change reaches storageFailure
// through onabort and stores nothing; mentationFeedbackWith keeps stored
// entries; a settings save puts field entries without reading, and reads
// lay them over the older single entry; moveLegacySettings splits that
// entry and the retired states entry, keeping field entries already saved;
// updateGameRecords changes the stored record, and moveGameRecords keeps a
// record already under the modern key. The two-tab behavior runs in a real
// browser in stored-writes-browser-check.js.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const failures = [];
const reported = [];
const context = vm.createContext({
  indexedDB: { open: () => ({}) },
  document: { addEventListener: () => {} },
  navigator: {},
  localStorage: { getItem: () => null, removeItem: () => {} },
  storageFailure: (what) => { failures.push(what); throw new Error(what); },
  // The one range storage.js asks for: every ['settings', field] key.
  IDBKeyRange: { bound: (lower) => ({ arrayKeysUnder: lower[0] }) },
  Error,
});
// Fake store keys: strings as they are, array keys as their JSON.
const keyOf = (key) => (typeof key === 'string' ? key : JSON.stringify(key));
let gets = 0;
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'storage.js'), 'utf8'), context);

// One store; a transaction's requests succeed one task apart, in order; its
// writes reach the store only when it commits.
function fakeDb(data, { failCommit = false } = {}) {
  return {
    transaction() {
      const writes = [];
      const tx = { error: null, oncomplete: null, onabort: null, commit() {} };
      let pending = 0;
      let aborted = false;
      const abort = (error) => {
        if (aborted) return;
        aborted = true;
        tx.error = error;
        // A browser reports an event handler's exception and goes on.
        setImmediate(() => { try { if (tx.onabort) tx.onabort(); } catch (thrown) { reported.push(thrown.message); } });
      };
      const settle = () => setImmediate(() => {
        if (aborted || pending > 0) return;
        if (failCommit) { abort('QuotaExceededError: the quota was exceeded'); return; }
        for (const write of writes) write();
        if (tx.oncomplete) tx.oncomplete();
      });
      const request = (result) => {
        const r = { result: undefined, onsuccess: null };
        pending++;
        setImmediate(() => {
          pending--;
          if (aborted) return;
          r.result = result();
          try {
            if (r.onsuccess) r.onsuccess();
          } catch (error) {
            // An exception in a success handler aborts the transaction.
            abort('AbortError: ' + error.message);
            return;
          }
          settle();
        });
        return r;
      };
      const inRange = (range) => [...data.keys()].filter((key) => key.startsWith('['))
        .map((key) => JSON.parse(key)).filter((key) => key[0] === range.arrayKeysUnder).sort();
      tx.objectStore = () => ({
        get: (key) => { gets++; return request(() => structuredClone(data.get(keyOf(key)))); },
        getAllKeys: (range) => request(() => inRange(range)),
        getAll: (range) => request(() => inRange(range).map((key) => structuredClone(data.get(keyOf(key))))),
        put: (value, key) => { writes.push(() => data.set(keyOf(key), structuredClone(value))); return request(() => key); },
        delete: (key) => { writes.push(() => data.delete(keyOf(key))); return request(() => undefined); },
      });
      return tx;
    },
  };
}

const run = (source) => vm.runInContext(source, context);
const update = (kinds, change) => new Promise((resolve) => {
  context.args = { kinds, change, resolve };
  run('updateUserdataKinds(args.kinds, args.change, args.resolve)');
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

(async () => {
  // Reads and writes in one transaction; onStored gets what is stored.
  let data = new Map([['playLimits', { games: 20 }], ['playLimitPenalty', 'closed']]);
  context.db = fakeDb(data);
  run('db = globalThis.db');
  const stored = await update(['playLimits', 'playLimitPenalty'], (s) => ({ playLimits: { ...s.playLimits, playMinutes: 90 } }));
  assert.deepEqual(JSON.parse(JSON.stringify(stored)), { playLimits: { games: 20, playMinutes: 90 }, playLimitPenalty: 'closed' });
  assert.deepEqual(data.get('playLimits'), { games: 20, playMinutes: 90 });

  // updateUserdata: returning the stored value stores nothing.
  let puts = 0;
  const countingDb = fakeDb(data);
  context.db = { transaction() {
    const tx = countingDb.transaction();
    const objectStore = tx.objectStore;
    tx.objectStore = () => { const s = objectStore(); const put = s.put; s.put = (...a) => { puts++; return put(...a); }; return s; };
    return tx;
  } };
  run('db = globalThis.db');
  const same = await new Promise((resolve) => {
    context.resolve = resolve;
    run("updateUserdata('playLimitPenalty', (s) => s, resolve)");
  });
  assert.equal(same, 'closed');
  assert.equal(puts, 0);

  // A failed commit or a change that writes an unread kind stores nothing and is reported.
  data = new Map([['settings', { cellSize: 32 }]]);
  context.db = fakeDb(data, { failCommit: true });
  run('db = globalThis.db');
  context.onStored = () => assert.fail('a failed commit is never reported as stored');
  run("updateUserdata('settings', (s) => ({ ...s, cellSize: 40 }), onStored)");
  await settle();
  assert.deepEqual(failures.splice(0), ['settings save failed: QuotaExceededError: the quota was exceeded']);
  assert.deepEqual(data.get('settings'), { cellSize: 32 });
  context.db = fakeDb(data);
  run('db = globalThis.db');
  run("updateUserdataKinds(['settings'], () => ({ trial: {} }), onStored)");
  await settle();
  assert.deepEqual(failures.splice(0), ['settings save failed: AbortError: userdata trial written without being read']);
  assert.equal(data.has('trial'), false);

  // Ratings merge into the stored map.
  const merged = run(`mentationFeedbackWith({ version: 1, entries: { '1:2': { endedAt: 1, stepIndex: 2, verdict: 'wrong' } } },
    [{ endedAt: 3, stepIndex: 4, verdict: 'accurate' }, { endedAt: 1, stepIndex: 2, verdict: 'partly' }])`);
  assert.deepEqual(JSON.parse(JSON.stringify(merged)), { version: 1, entries: {
    '1:2': { endedAt: 1, stepIndex: 2, verdict: 'partly' }, '3:4': { endedAt: 3, stepIndex: 4, verdict: 'accurate' } } });
  assert.deepEqual(Object.keys(run('mentationFeedbackWith(undefined, [])')), ['version', 'entries']);

  // A settings save puts each changed field as its own entry without reading first.
  data = new Map([['settings', { cellSize: 32, boardOffsetX: 5 }]]);
  context.db = fakeDb(data);
  run('db = globalThis.db');
  gets = 0;
  await new Promise((resolve) => {
    context.resolve = resolve;
    run("persistSettingsFields({ cellSize: 40, coopStatus: 'private' }, resolve)");
  });
  assert.equal(gets, 0, 'a settings save never waits on a read');
  assert.deepEqual([data.get('["settings","cellSize"]'), data.get('["settings","coopStatus"]')], [40, 'private']);
  assert.deepEqual(data.get('settings'), { cellSize: 32, boardOffsetX: 5 }, 'the older single entry is not rewritten');

  // Reading lays the field entries over the older single entry.
  const got = await new Promise((resolve) => {
    context.resolve = resolve;
    run('readAllUserdata(resolve)');
  });
  assert.deepEqual(JSON.parse(JSON.stringify(got.settings)), { cellSize: 40, boardOffsetX: 5, coopStatus: 'private' });
  data = new Map([['settings', { cellSize: 32 }], ['trial', { nextIndex: 3 }]]);
  context.db = fakeDb(data);
  run('db = globalThis.db');
  const plainGot = await new Promise((resolve) => {
    context.resolve = resolve;
    run('readAllUserdata(resolve)');
  });
  assert.deepEqual(JSON.parse(JSON.stringify([plainGot.settings, plainGot.trial])), [{ cellSize: 32 }, { nextIndex: 3 }]);

  // The single settings entry splits into field entries; a field already saved as its own entry is newer and stays.
  const move = async (entries) => {
    data = new Map(entries);
    context.db = fakeDb(data);
    run('db = globalThis.db; moveLegacySettings()');
    await settle();
    return Object.fromEntries(data);
  };
  assert.deepEqual(await move([['settings', { cellSize: 32, coopStatus: 'open' }], ['["settings","cellSize"]', 40]]),
    { '["settings","cellSize"]': 40, '["settings","coopStatus"]': 'open' });
  // The retired states entry moves into playerStates unless settings already hold tags.
  assert.deepEqual(await move([['settings', { cellSize: 40 }], ['states', ['tired']]]),
    { '["settings","cellSize"]': 40, '["settings","playerStates"]': ['tired'] });
  assert.deepEqual(await move([['states', ['tired']]]), { '["settings","playerStates"]': ['tired'] });
  assert.deepEqual(await move([['settings', { playerStates: ['rested'] }], ['states', ['tired']]]),
    { '["settings","playerStates"]': ['rested'] });
  assert.deepEqual(await move([['["settings","playerStates"]', ['rested']], ['states', ['tired']]]),
    { '["settings","playerStates"]': ['rested'] });
  // Another tab already moved them: nothing changes.
  assert.deepEqual(await move([['["settings","cellSize"]', 40], ['trial', { nextIndex: 3 }]]),
    { '["settings","cellSize"]': 40, trial: { nextIndex: 3 } });
  // A record change applies to the stored record, so a measurement another tab added stays.
  data = new Map([['["9x9/10@standard",5]', { endedAt: 5, timeMs: 900, hzini: 12 }]]);
  context.db = fakeDb(data);
  run('db = globalThis.db; updateGameRecord("9x9/10@standard", 5, (stored) => Object.assign(stored, { movesMovedOn: 3 }))');
  await settle();
  assert.deepEqual(data.get('["9x9/10@standard",5]'), { endedAt: 5, timeMs: 900, hzini: 12, movesMovedOn: 3 });
  // A record that is not stored is a loud failure, and nothing is written.
  context.db = fakeDb(data);
  run('db = globalThis.db; updateGameRecords([["9x9/10@standard", 5, (stored) => Object.assign(stored, { hzini: 13 })], ["9x9/10@standard", 6, (stored) => stored]])');
  await settle();
  assert.equal(data.get('["9x9/10@standard",5]').hzini, 12);
  assert.deepEqual(failures.splice(0), ['game record update failed: AbortError: game record 9x9/10@standard 6 is not stored']);
  reported.splice(-1);

  // Moves: an absent destination takes the changed record; a stored one stays; an already-moved record is skipped.
  const legacy = (endedAt) => [JSON.stringify(['9x9/10', endedAt]), { endedAt, outcome: 'win' }];
  data = new Map([legacy(5), legacy(7), ['["9x9/10@standard",5]', { endedAt: 5, outcome: 'win', hzini: 12 }]]);
  context.db = fakeDb(data);
  run(`db = globalThis.db; moveGameRecords([5, 7, 8].map((endedAt) => ['9x9/10', '9x9/10@standard', endedAt,
    (stored) => ({ ...stored, actionEvaluations: [] })]))`);
  await settle();
  assert.deepEqual(Object.fromEntries(data), {
    '["9x9/10@standard",5]': { endedAt: 5, outcome: 'win', hzini: 12 },
    '["9x9/10@standard",7]': { endedAt: 7, outcome: 'win', actionEvaluations: [] },
  });

  assert.deepEqual(failures, []);
  assert.deepEqual(reported, ['settings save failed: QuotaExceededError: the quota was exceeded',
    'settings save failed: AbortError: userdata trial written without being read']);
  console.log('stored-writes: one-transaction updates, abort reporting, rating merges, read-free settings saves, the single settings entry split, and record updates and moves passed');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
