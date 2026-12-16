'use strict';
// storage.js writes to stored values, on a fake IndexedDB that applies a
// transaction's puts only when it commits: updateUserdataKinds reads and
// writes in one transaction and reports what is stored only once
// committed; a failed commit or a throwing change reaches storageFailure
// through onabort and stores nothing; mentationFeedbackWith keeps stored
// entries; a settings save puts field and member entries without reading,
// and reads lay them over the older single entry; moveLegacySettings splits
// that entry, whole entries of member fields, and the retired states entry,
// keeping entries already saved; claimUserdata writes a move once and hands
// a refused page what is stored; updateGameRecords changes the stored
// record, and moveGameRecords keeps a record already under the modern key. The two-tab behavior runs in a real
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
  // A browser reports a microtask's exception and goes on.
  queueMicrotask: (task) => queueMicrotask(() => {
    try { task(); } catch (thrown) { reported.push(thrown.message); }
  }),
  // The ranges storage.js asks for: every ['settings', ...] key, and play
  // spans from a start time (play spans are not modeled).
  IDBKeyRange: { bound: (lower) => ({ arrayKeysUnder: lower[0] }), lowerBound: (lower) => ({ lowerBound: lower }) },
  Error,
});
// Fake store keys: strings as they are, array keys as their JSON.
const keyOf = (key) => (typeof key === 'string' ? key : JSON.stringify(key));
let gets = 0;
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'storage.js'), 'utf8'), context);

// One store; transactions run one at a time in the order they were made; a
// transaction's requests succeed one task apart, in order; a failed request
// fires its error handler, then aborts the transaction; writes reach the
// store only when it commits. failCommit(n) fails the commit of the nth
// transaction made; afterError(method, key) runs right after a request's
// error handler, in its task.
function fakeDb(data, { failCommit = () => false, afterError = () => {} } = {}) {
  let made = 0;
  let previous = Promise.resolve();
  // A browser reports an event handler's exception and goes on.
  const call = (handler) => {
    if (handler === null) return;
    try { handler(); } catch (thrown) { reported.push(thrown.message); }
  };
  return {
    transaction() {
      const n = made++;
      const ready = previous;
      let finish;
      previous = new Promise((resolve) => { finish = resolve; });
      const writes = [];
      const requests = [];
      const tx = { error: null, oncomplete: null, onabort: null, commit() {} };
      let pending = 0;
      let aborted = false;
      let completed = false;
      const abort = (error) => {
        if (aborted) return;
        aborted = true;
        tx.error = error;
        for (const r of requests.filter((q) => !q.done)) {
          r.done = true;
          pending--;
          r.error = { name: 'AbortError' };
          setImmediate(() => call(r.onerror));
        }
        setImmediate(() => { call(tx.onabort); finish(); });
      };
      tx.abort = () => {
        if (aborted || completed) throw new Error('InvalidStateError: the transaction has finished');
        abort(null);
      };
      const settle = () => setImmediate(() => {
        if (aborted || completed || pending > 0) return;
        completed = true;
        if (failCommit(n)) { abort('QuotaExceededError: the quota was exceeded'); return; }
        for (const write of writes) write();
        call(tx.oncomplete);
        finish();
      });
      ready.then(settle);
      // run() returns the result, or { failed: error } for a failed request.
      const request = (method, key, run) => {
        const r = { result: undefined, error: null, onsuccess: null, onerror: null, done: false };
        pending++;
        requests.push(r);
        ready.then(() => setImmediate(() => {
          if (r.done) return;
          r.done = true;
          pending--;
          const outcome = run();
          if (outcome !== null && typeof outcome === 'object' && 'failed' in outcome) {
            r.error = outcome.failed;
            call(r.onerror);
            abort(outcome.failed);
            afterError(method, key);
            return;
          }
          r.result = outcome;
          if (r.onsuccess !== null) {
            try {
              r.onsuccess();
            } catch (error) {
              // An exception in a success handler aborts the transaction.
              abort('AbortError: ' + error.message);
              return;
            }
          }
          settle();
        }));
        return r;
      };
      const inRange = (range) => [...data.keys()].filter((key) => key.startsWith('['))
        .map((key) => JSON.parse(key)).filter((key) => key[0] === range.arrayKeysUnder).sort();
      tx.objectStore = () => ({
        get: (key) => { gets++; return request('get', key, () => structuredClone(data.get(keyOf(key)))); },
        getAllKeys: (range) => request('getAllKeys', range, () => inRange(range)),
        getAll: (range) => request('getAll', range, () => inRange(range).map((key) => structuredClone(data.get(keyOf(key))))),
        put: (value, key) => {
          writes.push(() => data.set(keyOf(key), structuredClone(value)));
          return request('put', key, () => key);
        },
        add: (value, key) => request('add', key, () => {
          if (data.has(keyOf(key))) return { failed: { name: 'ConstraintError', toString: () => 'ConstraintError: the key already exists' } };
          writes.push(() => data.set(keyOf(key), structuredClone(value)));
          return key;
        }),
        delete: (key) => { writes.push(() => data.delete(keyOf(key))); return request('delete', key, () => undefined); },
        // Play spans are not modeled: an index read finds none.
        index: () => ({ getAll: (range) => request('getAll', range, () => []) }),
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
  context.db = fakeDb(data, { failCommit: () => true });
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

  // A settings save puts each changed field or member as its own entry without reading first.
  data = new Map([['settings', { cellSize: 32, boardOffsetX: 5, panels: { states: true, dataFormat: true } }],
    ['["settings","drafts","stateName"]', 'old']]);
  context.db = fakeDb(data);
  run('db = globalThis.db');
  gets = 0;
  await new Promise((resolve) => {
    context.resolve = resolve;
    context.saveFailed = () => assert.fail('the save commits');
    run(`persistSettingsEntries([[['cellSize'], 40], [['coopStatus'], 'private'], [['panels', 'states'], false],
      [['drafts', 'stateName'], undefined]], resolve, saveFailed)`);
  });
  assert.equal(gets, 0, 'a settings save never waits on a read');
  assert.deepEqual([data.get('["settings","cellSize"]'), data.get('["settings","coopStatus"]'),
    data.get('["settings","panels","states"]')], [40, 'private', false]);
  assert.equal(data.has('["settings","drafts","stateName"]'), false, 'an undefined value deletes the entry');
  assert.deepEqual(data.get('settings'), { cellSize: 32, boardOffsetX: 5, panels: { states: true, dataFormat: true } },
    'the older single entry is not rewritten');

  // Reading lays the field entries over the older single entry, and member entries over their field.
  data.set('["settings","replayOverlays"]', { moves: false, mines: true });
  data.set('["settings","replayOverlays","mines"]', false);
  data.set('["settings","drafts","historyImport"]', '{');
  const got = await new Promise((resolve) => {
    context.resolve = resolve;
    run('readAllUserdata(resolve)');
  });
  assert.deepEqual(JSON.parse(JSON.stringify(got.settings)), { cellSize: 40, boardOffsetX: 5, coopStatus: 'private',
    panels: { states: false, dataFormat: true }, replayOverlays: { moves: false, mines: false }, drafts: { historyImport: '{' } });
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
    run("db = globalThis.db; moveLegacySettings(new Set(['panels', 'drafts', 'trialSections']))");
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
  // A field of independent members splits into member entries; a member
  // entry already saved stays, and a whole entry of such a field (newer than
  // the single entry) splits too and is deleted, and the single entry adds
  // nothing to that field: a member the whole entry dropped stays dropped.
  assert.deepEqual(await move([['settings', { panels: { states: true, dataFormat: true }, drafts: 'bad' }],
    ['["settings","panels","states"]', false]]),
  { '["settings","panels","states"]': false, '["settings","panels","dataFormat"]': true });
  assert.deepEqual(await move([['settings', { panels: { states: true, dataFormat: true } }],
    ['["settings","panels"]', { dataFormat: false }]]),
  { '["settings","panels","dataFormat"]': false });
  assert.deepEqual(await move([['settings', { trialSections: { x: true } }], ['["settings","trialSections"]', {}]]), {});
  // Another tab already moved them: nothing changes.
  assert.deepEqual(await move([['["settings","cellSize"]', 40], ['trial', { nextIndex: 3 }]]),
    { '["settings","cellSize"]': 40, trial: { nextIndex: 3 } });
  // A claimed move writes once; a page claiming the same move again is
  // refused, writes nothing, and gets what is stored.
  data = new Map([['trial', { nextIndex: 0 }]]);
  context.db = fakeDb(data);
  const claim = (from, value) => new Promise((resolve) => {
    context.args = { from, value, resolve };
    run("db = globalThis.db; claimUserdata('trial', args.from, args.value, () => args.resolve(['stored']), (stored) => args.resolve(['taken', stored]))");
  }).then((outcome) => JSON.parse(JSON.stringify(outcome)));
  assert.deepEqual(await claim('s:0:null', { nextIndex: 1 }), ['stored']);
  assert.deepEqual(data.get('["transition","trial","s:0:null"]'), true);
  assert.deepEqual(await claim('s:0:null', { nextIndex: 9 }), ['taken', { nextIndex: 1 }]);
  assert.deepEqual(data.get('trial'), { nextIndex: 1 }, 'a refused move writes nothing');
  assert.deepEqual(await claim('s:1:null', { nextIndex: 2 }), ['stored']);
  assert.deepEqual(failures, []);
  // A failed commit is a loud failure, not a refusal.
  context.db = fakeDb(data, { failCommit: () => true });
  run("db = globalThis.db; claimUserdata('trial', 's:2:null', { nextIndex: 3 }, () => {}, () => { throw new Error('taken'); })");
  await settle();
  assert.deepEqual(failures.splice(0), ['trial save failed: QuotaExceededError: the quota was exceeded']);
  reported.splice(-1);
  assert.deepEqual(data.get('trial'), { nextIndex: 2 });
  // Its state was never stored: every later move fails loudly until reload.
  assert.throws(() => run("claimUserdata('trial', 's:3:null', { nextIndex: 4 }, () => {}, () => {})"), /an earlier save failed/);
  assert.deepEqual(failures.splice(0), ['trial not saved: an earlier save failed; reload the page']);
  await settle();
  assert.deepEqual(data.get('trial'), { nextIndex: 2 });
  run('claimChains.clear()');

  // Moves made in one task are one claim from the first move's state, so
  // the state between them (never stored) is never claimed.
  data = new Map([['trial', { nextIndex: 0 }]]);
  context.db = fakeDb(data);
  run("db = globalThis.db; claimUserdata('trial', 's:0:null', { nextIndex: 1 }, () => {}, () => {}); claimUserdata('trial', 's:1:null', { nextIndex: 1, endedHow: 'completed' }, () => {}, () => {})");
  await settle();
  assert.deepEqual(Object.fromEntries(data), { trial: { nextIndex: 1, endedHow: 'completed' }, '["transition","trial","s:0:null"]': true });
  // A move made while a claim is in flight waits for it: stored after it,
  // or dropped with it when it is refused (another tab moved on first).
  const chain = async (claimed) => {
    data = new Map([['trial', { nextIndex: 5 }], ...claimed.map((from) => [JSON.stringify(['transition', 'trial', from]), true])]);
    context.db = fakeDb(data);
    context.taken = [];
    run("db = globalThis.db; claimUserdata('trial', 's:0:null', { nextIndex: 1 }, () => {}, (stored) => taken.push(stored))");
    await null;
    run("claimUserdata('trial', 's:1:null', { nextIndex: 2 }, () => {}, (stored) => taken.push(stored))");
    await settle();
    return [data.get('trial'), data.has('["transition","trial","s:1:null"]'), JSON.parse(JSON.stringify(context.taken))];
  };
  assert.deepEqual(await chain([]), [{ nextIndex: 2 }, true, []]);
  assert.deepEqual(await chain(['s:0:null']), [{ nextIndex: 5 }, false, [{ nextIndex: 5 }]],
    'a move after a refused one is dropped, and the page takes what is stored once');
  // A refused add ends its transaction before the abort event: a move made
  // in between starts from the refused state and is dropped.
  data = new Map([['trial', { nextIndex: 5 }], ['["transition","trial","s:0:null"]', true]]);
  context.db = fakeDb(data, { afterError: () => run("claimUserdata('trial', 's:1:null', { nextIndex: 2 }, () => {}, () => {})") });
  context.taken = [];
  run('claimChains.clear()');
  run("db = globalThis.db; claimUserdata('trial', 's:0:null', { nextIndex: 1 }, () => {}, (stored) => taken.push(stored))");
  await settle();
  assert.deepEqual([data.get('trial'), data.has('["transition","trial","s:1:null"]'), context.taken.length, failures],
    [{ nextIndex: 5 }, false, 1, []]);
  // A transaction that cannot be made (a connection closed for another
  // tab's upgrade) fails the chain like a failed save, and so does a
  // recovery read that cannot be made.
  data = new Map([['trial', { nextIndex: 5 }], ['["transition","trial","s:0:null"]', true]]);
  for (const [refuse, message] of [[() => true, 'trial save failed: Error: InvalidStateError: the connection is closed'],
    [(mode) => mode === undefined, 'trial load failed: Error: InvalidStateError: the connection is closed']]) {
    const open = fakeDb(data);
    context.db = { transaction: (store, mode) => {
      if (refuse(mode)) throw new Error('InvalidStateError: the connection is closed');
      return open.transaction(store, mode);
    } };
    run("db = globalThis.db; claimUserdata('trial', 's:0:null', { nextIndex: 1 }, () => {}, () => {})");
    await settle();
    assert.deepEqual(failures.splice(0), [message]);
    reported.splice(-1);
    assert.throws(() => run("claimUserdata('trial', 's:5:null', { nextIndex: 6 }, () => {}, () => {})"), /an earlier save failed/);
    failures.splice(0);
    run('claimChains.clear()');
  }
  assert.deepEqual(data.get('trial'), { nextIndex: 5 });
  // A put that throws after the claim's add was queued (a value that cannot
  // be cloned) aborts the claim: nothing is stored, and a fresh page claims
  // the same move.
  data = new Map([['trial', { nextIndex: 5 }]]);
  const cloning = fakeDb(data);
  context.db = { transaction: (...args) => {
    const tx = cloning.transaction(...args);
    const objectStore = tx.objectStore;
    tx.objectStore = () => ({ ...objectStore(), put: () => { throw new Error('DataCloneError: the value could not be cloned'); } });
    return tx;
  } };
  run("db = globalThis.db; claimUserdata('trial', 's:5:null', { nextIndex: 6 }, () => {}, () => {})");
  await settle();
  assert.deepEqual(failures.splice(0), ['trial save failed: Error: DataCloneError: the value could not be cloned']);
  reported.splice(-1);
  assert.deepEqual(Object.fromEntries(data), { trial: { nextIndex: 5 } }, 'the claim\'s add is not stored alone');
  run('claimChains.clear()');
  context.db = fakeDb(data);
  run("db = globalThis.db; claimUserdata('trial', 's:5:null', { nextIndex: 6 }, () => {}, () => {})");
  await settle();
  assert.deepEqual(data.get('trial'), { nextIndex: 6 });
  // A move made after a refusal, before the page has the stored state back,
  // starts from the refused state and is dropped; a move onTaken makes
  // starts from the stored state and is saved.
  data = new Map([['trial', { nextIndex: 5 }], ['["transition","trial","s:0:null"]', true]]);
  const refusing = fakeDb(data);
  let duringRead = () => run("claimUserdata('trial', 's:1:null', { nextIndex: 2 }, () => {}, () => {})");
  context.db = { transaction: (...args) => {
    const tx = refusing.transaction(...args);
    if (args[1] === undefined && duringRead !== null) { setImmediate(duringRead); duringRead = null; }
    return tx;
  } };
  context.taken = [];
  run(`db = globalThis.db; claimUserdata('trial', 's:0:null', { nextIndex: 1 }, () => {}, (stored) => {
    taken.push(stored);
    claimUserdata('trial', 's:5:null', { nextIndex: 6 }, () => {}, () => {});
  })`);
  await settle();
  assert.deepEqual([data.get('trial'), data.has('["transition","trial","s:1:null"]'), data.has('["transition","trial","s:5:null"]')],
    [{ nextIndex: 6 }, false, true]);
  assert.equal(context.taken.length, 1);

  // A record change applies to the stored record, so a measurement another tab added stays.
  data = new Map([['["9x9/10@standard",5]', { endedAt: 5, timeMs: 900, hzini: 12 }]]);
  context.db = fakeDb(data);
  context.recordEvents = [];
  run('db = globalThis.db; updateGameRecord("9x9/10@standard", 5, (stored) => Object.assign(stored, { movesMovedOn: 3 }), () => recordEvents.push("stored"), (reason) => recordEvents.push(reason))');
  await settle();
  assert.deepEqual(data.get('["9x9/10@standard",5]'), { endedAt: 5, timeMs: 900, hzini: 12, movesMovedOn: 3 });
  assert.deepEqual(context.recordEvents.splice(0), ['stored']);
  // A record that is not stored is a loud failure, and nothing is written;
  // onAborted runs before storageFailure reports the abort.
  context.db = fakeDb(data);
  context.failureCount = () => failures.length;
  run('db = globalThis.db; updateGameRecords([["9x9/10@standard", 5, (stored) => Object.assign(stored, { hzini: 13 })], ["9x9/10@standard", 6, (stored) => stored]], () => recordEvents.push("stored"), (reason) => recordEvents.push("aborted:" + failureCount() + ":" + reason))');
  await settle();
  assert.equal(data.get('["9x9/10@standard",5]').hzini, 12);
  assert.deepEqual(context.recordEvents.splice(0), ['aborted:0:game record update failed: AbortError: game record 9x9/10@standard 6 is not stored']);
  assert.deepEqual(failures.splice(0), ['game record update failed: AbortError: game record 9x9/10@standard 6 is not stored']);
  reported.splice(-1);
  // A transaction aborted with a null error reports "transaction aborted", never "null".
  const abortingDb = fakeDb(data);
  context.db = { transaction: (...args) => {
    const tx = abortingDb.transaction(...args);
    queueMicrotask(() => tx.abort());
    return tx;
  } };
  run('db = globalThis.db; updateGameRecord("9x9/10@standard", 5, (stored) => Object.assign(stored, { hzini: 14 }), () => recordEvents.push("stored"), (reason) => recordEvents.push(reason))');
  await settle();
  assert.equal(data.get('["9x9/10@standard",5]').hzini, 12);
  assert.deepEqual(context.recordEvents.splice(0), ['game record update failed: transaction aborted']);
  assert.deepEqual(failures.splice(0), ['game record update failed: transaction aborted']);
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

  // Operations on a database closed for another tab's upgrade fail loudly
  // through storageFailure instead of throwing raw InvalidStateError, and
  // persistSettingsEntries runs onFailed before throwing.
  let closedTxCalls = 0;
  context.db = { transaction: () => { closedTxCalls++; throw new Error('InvalidStateError'); } };
  context.closedOnFailed = 0;
  run(`db = globalThis.db; databaseClosedReason = 'database changed in another tab; reload this page'`);
  assert.throws(() => run(`persistSettingsEntries([[['cellSize'], 40]], () => {}, () => { closedOnFailed++; })`),
    /settings not saved: database changed in another tab; reload this page/);
  assert.equal(context.closedOnFailed, 1, 'persistSettingsEntries calls onFailed when the database is closed');
  assert.throws(() => run(`addGameRecords([['9x9/10@standard', { endedAt: 1 }]], () => {})`),
    /games not imported: database changed in another tab; reload this page/);
  assert.throws(() => run(`updateUserdataKinds(['archive'], () => ({}), () => {})`),
    /archive not saved: database changed in another tab; reload this page/);
  assert.throws(() => run(`readPlayLimitState(null, () => {})`),
    /daily limits load failed: database changed in another tab; reload this page/);
  run(`claimUserdata('trial', 's:6:null', { nextIndex: 7 }, () => {}, () => {})`);
  await settle();
  assert.deepEqual(failures.splice(0), [
    'settings not saved: database changed in another tab; reload this page',
    'games not imported: database changed in another tab; reload this page',
    'archive not saved: database changed in another tab; reload this page',
    'daily limits load failed: database changed in another tab; reload this page',
    'trial not saved: database changed in another tab; reload this page',
  ]);
  reported.splice(-1);
  assert.equal(closedTxCalls, 0, 'closed database operations never call db.transaction');
  run('databaseClosedReason = null; claimChains.clear()');

  // Every storage.js abort handler falls back to "transaction aborted" when
  // tx.error is null (never surfacing raw "null").
  const nullAbortBacking = fakeDb(data);
  context.db = { transaction: (...args) => {
    const tx = nullAbortBacking.transaction(...args);
    queueMicrotask(() => tx.abort());
    return tx;
  } };
  run(`db = globalThis.db;
    readAllUserdata(() => {});
    persistSettingsEntries([[['cellSize'], 40]], () => {}, () => {});
    readGameRecords(() => {});
    addGameRecords([['9x9/10@standard', { endedAt: 9 }]], () => {});
    moveGameRecords([['9x9/10', '9x9/10@standard', 5, (s) => s]]);
    persistPlaySpan({ id: 'p1', startedAt: 1, endedAt: 2 }, () => {});
    readPlayLimitState(null, () => {});
    updatePlayLimitKinds(0, () => ({}), () => {});
    updateUserdataKinds(['archive'], () => ({}), () => {});
    claimUserdata('trial', 's:0:null', { nextIndex: 1 }, () => {}, () => {});
    moveLegacySettings(new Set(['panels']));`);
  await settle();
  const nullAbortFailures = failures.splice(0);
  assert.equal(nullAbortFailures.length, 11);
  for (const message of nullAbortFailures) {
    assert.ok(message.includes('transaction aborted'), 'expected transaction aborted in: ' + message);
    assert.ok(!message.includes(': null'), 'raw null surfaced in: ' + message);
  }
  reported.splice(-11);
  run('claimChains.clear()');

  // Synchronous setup throws in addGameRecords, updateGameRecords, and
  // moveGameRecords abort the transaction so earlier queued requests never
  // commit partial writes, and still report via storageFailure (and onAborted)
  // even when tx.abort() itself throws.
  for (const abortThrows of [false, true]) {
    data = new Map([['["9x9/10@standard",1]', { endedAt: 1, outcome: 'win', hzini: 5 }]]);
    const backing = fakeDb(data);
    let getCount = 0;
    context.db = {
      transaction: (...args) => {
        const tx = backing.transaction(...args);
        const origStore = tx.objectStore.bind(tx);
        tx.objectStore = (name) => {
          const s = origStore(name);
          const origGet = s.get.bind(s);
          s.get = (key) => {
            if (++getCount === 2) throw new Error('deliberate key error');
            return origGet(key);
          };
          return s;
        };
        if (abortThrows) {
          const origAbort = tx.abort.bind(tx);
          tx.abort = () => { origAbort(); throw new Error('deliberate abort error'); };
        }
        return tx;
      },
    };
    context.syncEvents = [];
    getCount = 0;
    assert.throws(() => run(`db = globalThis.db; addGameRecords([['9x9/10@standard', { endedAt: 2 }], ['9x9/10@standard', { endedAt: 3 }]],
      () => syncEvents.push('added'))`), /game import failed: deliberate key error/);
    await settle();
    assert.equal(data.has('["9x9/10@standard",2]'), false, 'earlier queued import entry does not commit after sync throw');
    assert.deepEqual(context.syncEvents.splice(0), []);
    assert.deepEqual(failures.splice(0), ['game import failed: deliberate key error']);
    getCount = 0;
    assert.throws(() => run(`updateGameRecords([['9x9/10@standard', 1, (s) => ({ ...s, hzini: 99 })], ['9x9/10@standard', 2, (s) => s]],
      () => syncEvents.push('updated'), (reason) => syncEvents.push(reason))`), /game record update failed: deliberate key error/);
    await settle();
    assert.equal(data.get('["9x9/10@standard",1]').hzini, 5, 'earlier queued update does not commit after sync throw');
    assert.deepEqual(context.syncEvents.splice(0), ['game record update failed: deliberate key error']);
    assert.deepEqual(failures.splice(0), ['game record update failed: deliberate key error']);
    getCount = 0;
    assert.throws(() => run(`moveGameRecords([['9x9/10@standard', '9x9/10@angelic', 1, (s) => s]])`),
      /game record move failed: deliberate key error/);
    await settle();
    assert.equal(data.has('["9x9/10@standard",1]'), true, 'source record survives when move setup throws');
    assert.equal(data.has('["9x9/10@angelic",1]'), false, 'destination record not written when move setup throws');
    assert.deepEqual(failures.splice(0), ['game record move failed: deliberate key error']);
  }

  // An objectStore() lookup that throws is a setup throw like any other:
  // nothing is written and each writer reports it (updates through onAborted
  // first). A transaction that cannot open runs onAborted too.
  data = new Map([['["9x9/10@standard",1]', { endedAt: 1, outcome: 'win', hzini: 5 }]]);
  const lookupBacking = fakeDb(data);
  context.db = { transaction: (...args) => {
    const tx = lookupBacking.transaction(...args);
    tx.objectStore = () => { throw new Error('deliberate lookup error'); };
    return tx;
  } };
  context.syncEvents = [];
  assert.throws(() => run(`db = globalThis.db; addGameRecords([['9x9/10@standard', { endedAt: 2 }]], () => syncEvents.push('added'))`),
    /game import failed: deliberate lookup error/);
  assert.throws(() => run(`updateGameRecords([['9x9/10@standard', 1, (s) => ({ ...s, hzini: 99 })]],
    () => syncEvents.push('updated'), (reason) => syncEvents.push(reason))`), /game record update failed: deliberate lookup error/);
  assert.throws(() => run(`moveGameRecords([['9x9/10@standard', '9x9/10@angelic', 1, (s) => s]])`),
    /game record move failed: deliberate lookup error/);
  await settle();
  assert.deepEqual(context.syncEvents.splice(0), ['game record update failed: deliberate lookup error']);
  assert.deepEqual(failures.splice(0), ['game import failed: deliberate lookup error',
    'game record update failed: deliberate lookup error', 'game record move failed: deliberate lookup error']);
  assert.deepEqual([...data.keys()], ['["9x9/10@standard",1]']);
  assert.equal(data.get('["9x9/10@standard",1]').hzini, 5, 'a lookup failure writes nothing');
  context.db = { transaction: () => { throw new Error('InvalidStateError: the connection is closing'); } };
  const notOpened = 'game records not saved: Error: InvalidStateError: the connection is closing; reload this page';
  assert.throws(() => run(`db = globalThis.db; updateGameRecords([['9x9/10@standard', 1, (s) => s]],
    () => syncEvents.push('updated'), (reason) => syncEvents.push(reason))`), /game records not saved/);
  assert.deepEqual(context.syncEvents.splice(0), [notOpened], 'a transaction that cannot open runs onAborted');
  assert.deepEqual(failures.splice(0), [notOpened]);

  // persistSettingsEntries aborts and runs onFailed + storageFailure on a
  // synchronous setup throw (even when tx.abort() throws), so an earlier
  // queued put never commits partially.
  for (const abortThrows of [false, true]) {
    data = new Map();
    const backing = fakeDb(data);
    let putCount = 0;
    context.db = {
      transaction: (...args) => {
        const tx = backing.transaction(...args);
        const origStore = tx.objectStore.bind(tx);
        tx.objectStore = (name) => {
          const s = origStore(name);
          const origPut = s.put.bind(s);
          s.put = (value, key) => {
            if (++putCount === 2) throw new Error('deliberate put error');
            return origPut(value, key);
          };
          return s;
        };
        if (abortThrows) {
          const origAbort = tx.abort.bind(tx);
          tx.abort = () => { origAbort(); throw new Error('deliberate abort error'); };
        }
        return tx;
      },
    };
    context.settingsSetupEvents = [];
    assert.throws(() => run(`db = globalThis.db; persistSettingsEntries([[['cellSize'], 40], [['coopStatus'], 'private']],
      () => settingsSetupEvents.push('stored'), () => settingsSetupEvents.push('failed'))`),
      /settings save failed: deliberate put error/);
    await settle();
    assert.equal(data.has('["settings","cellSize"]'), false, 'earlier queued settings entry does not commit after sync throw');
    assert.deepEqual(context.settingsSetupEvents, ['failed']);
    assert.deepEqual(failures.splice(0), ['settings save failed: deliberate put error; change a setting to save again, or reload this page']);
  }

  // sendClaim still transitions the chain to failed and reports via
  // storageFailure when tx.abort() throws after a setup error.
  data = new Map([['trial', { nextIndex: 5 }]]);
  const abortThrowingClaim = fakeDb(data);
  context.db = { transaction: (...args) => {
    const tx = abortThrowingClaim.transaction(...args);
    const origStore = tx.objectStore.bind(tx);
    tx.objectStore = (name) => ({ ...origStore(name), put: () => { throw new Error('DataCloneError: bad value'); } });
    const origAbort = tx.abort.bind(tx);
    tx.abort = () => { origAbort(); throw new Error('deliberate abort error'); };
    return tx;
  } };
  run("db = globalThis.db; claimChains.clear(); claimUserdata('trial', 's:5:null', { nextIndex: 6 }, () => {}, () => {})");
  await settle();
  assert.deepEqual(failures.splice(0), ['trial save failed: Error: DataCloneError: bad value']);
  reported.splice(-1);
  assert.deepEqual(Object.fromEntries(data), { trial: { nextIndex: 5 } }, 'aborted claim writes nothing');
  assert.throws(() => run("claimUserdata('trial', 's:5:null', { nextIndex: 6 }, () => {}, () => {})"),
    /trial not saved: an earlier save failed; reload the page/);
  assert.deepEqual(failures.splice(0), ['trial not saved: an earlier save failed; reload the page']);
  run('claimChains.clear()');

  // Setup throws in persistPlaySpan, updatePlayLimitKinds, updateUserdataKinds,
  // and moveLegacySettings abort and report through storageFailure (and onFailed).
  for (const abortThrows of [false, true]) {
    data = new Map();
    const backing = fakeDb(data);
    context.db = {
      transaction: (...args) => {
        const tx = backing.transaction(...args);
        const origStore = tx.objectStore.bind(tx);
        tx.objectStore = (name) => {
          const s = origStore(name);
          s.put = () => { throw new Error('deliberate setup error'); };
          s.get = () => { throw new Error('deliberate setup error'); };
          return s;
        };
        if (abortThrows) {
          const origAbort = tx.abort.bind(tx);
          tx.abort = () => { origAbort(); throw new Error('deliberate abort error'); };
        }
        return tx;
      },
    };
    context.otherSetupEvents = [];
    assert.throws(() => run(`db = globalThis.db; persistPlaySpan({ id: 'p1', startedAt: 1, endedAt: 2 },
      () => otherSetupEvents.push('span'))`), /play time save failed: deliberate setup error/);
    assert.throws(() => run(`updatePlayLimitKinds(0, () => ({}), () => otherSetupEvents.push('limits'))`),
      /daily limits save failed: deliberate setup error/);
    assert.throws(() => run(`updateUserdataKinds(['archive'], () => ({}), () => otherSetupEvents.push('userdata'),
      () => otherSetupEvents.push('userdata-failed'))`), /archive save failed: deliberate setup error/);
    assert.throws(() => run(`moveLegacySettings(new Set(['panels']))`),
      /settings move to field entries failed: deliberate setup error/);
    await settle();
    assert.deepEqual(context.otherSetupEvents, ['userdata-failed']);
    assert.deepEqual(failures.splice(0), [
      'play time save failed: deliberate setup error',
      'daily limits save failed: deliberate setup error; try again, or reload this page',
      'archive save failed: deliberate setup error',
      'settings move to field entries failed: deliberate setup error',
    ]);
  }

  assert.deepEqual(failures, []);
  assert.deepEqual(reported, ['settings save failed: QuotaExceededError: the quota was exceeded',
    'settings save failed: AbortError: userdata trial written without being read']);
  console.log('stored-writes: one-transaction updates, abort reporting, rating merges, read-free settings saves, the single settings entry split, claimed moves, and record updates and moves passed');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
