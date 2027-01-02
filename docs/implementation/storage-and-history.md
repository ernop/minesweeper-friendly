# Storage, traces, and backup — implementation notes

Spec: [docs/product/storage-and-history.md](../product/storage-and-history.md). Index: [AGENTS.md](../../AGENTS.md).

- Storage ([Storage](../product/storage-and-history.md)): one IndexedDB database
  (`minesweeper-friendly`, version 9), five stores. The version-9 upgrade
  moves the play spans, inside the upgrade transaction, to a `playSpans`
  store recreated with keyPath `id` (`newPlaySpanId`: 128 random bits as
  hex from `crypto.getRandomValues`, which the LAN origin has; it is not a
  secure context, so `randomUUID` is unavailable) and the
  `PLAY_SPAN_START_INDEX` index on `startedAt`, which every span read
  goes through; the store keeps its name, so readers that take every value
  of `playSpans` (`analysis/mentation_eval/extract_idb.py`, pinned copies
  included) see the same spans with one more field. A database below
  `OLDEST_DB_VERSION` (8) still holds the field names retired on 2026-10-27
  and 2026-11-23 (`clicks`, `justice*`, ...; the upgrade that renamed them
  was removed on 2026-12-16, Overseer decision 13), and history still in
  `localStorage` (`LEGACY_LOCALSTORAGE_HISTORY_KEY`, before 2026-08-20) is
  older yet. `onupgradeneeded` aborts for `0 < oldVersion < 8`
  (`RETIRED_DATABASE_FAILURE`) and for a new database while that
  `localStorage` history exists (`LEGACY_HISTORY_FAILURE`); either stays as
  it was, and the open fails with the reason through
  `reportStorageOpenFailure`. Every remaining step therefore runs on a new
  database, except the version-9 move from version 8. The problems page,
  which reads the game database without `storage.js`, refuses the same
  versions (`OLDEST_GAME_DB_VERSION`). A record holding a retired name
  (`RETIRED_RECORD_FIELDS`, `retiredRecordFieldsIn` in `game/history.js`)
  is refused on import by `cleanTransferredGameRecord` (counted as
  `retiredRecords`, reported by the import status), and makes
  `normalizeGameRecord` throw on load. The load check covers the one way a
  version-9 database can hold such a record: build 6e739f4, served on the
  player origin from 2026-12-16 and on the public site from its push at
  2026-12-16T22:38Z until the deploy after the next push
  (2026-12-20T16:40Z), moved
  `localStorage` history into a new database unconverted
  (`tests/self-check-browser-check.js` seeds that database). The version-6 upgrade
  creates `playSpans` (`PLAY_SPAN_STORE`, keyPath `startedAt` until version
  9; read with `readPlayLimitState` on both pages, written with `persistPlaySpan`;
  [play limits implementation](play-limits.md)). The version-5 upgrade
  creates `records` and `selfChecks` (`SELF_CHECK_STORE`, keyPath `startedAt`,
  [self-check implementation](self-check.md)). The open, upgrade,
  `readAllUserdata`, `updateUserdataKinds`/`updateUserdata`, `claimUserdata`,
  `readGameRecord`, `readGameRecords`, `addGameRecords`, `updateGameRecords`,
  and `moveGameRecords` live in `storage.js`
  (2026-08-23, shared with the settings page and, since 2026-09-26, the
  self-check page). Its open success also calls `navigator.storage.persist()`;
  a rejection is a `storageFailure`. `settings-page.js` reads
  `navigator.storage.persisted()` into `#storage-persistence-text`. Each page
  defines two
  late-bound hooks: `storageFailure(what)` (announce + throw) and
  `userdataReady()` (called once BOTH the db is open and this callback has
  been declared — the open can otherwise race later deferred scripts;
  `readyState` cannot signal this because it is already interactive during
  defer execution). `storageOpenFailureShown` is set when an open failure
  reaches `storageFailure`; only a blocked upgrade can open after that, so
  the open's success withdraws `BLOCKED_UPGRADE_FAILURE` from the error bar
  (`withdrawPageError`, `page-errors.js`) and each page's `userdataReady`
  clears that notice when it is set (the game
  page also frees `#startup-status` for a later failure;
  `tests/board-metrics-browser-check.js`, `tests/preferences-browser-check.js`
  and `tests/self-check-browser-check.js` cover the three pages).
  Every transaction on the game database starts in
  `storageTransaction(what, storeNames, mode, onFailed)`: once the browser
  has begun closing the connection and before its close event, the spec
  makes `transaction()` throw, and the helper reports that, or a database
  already closed or never opened (`closedDatabaseFailure`, the wording
  `requireOpenDatabase` also uses), through `storageFailure` after
  `onFailed(message)` (so a settings save stays in `settingsUnsaved`, and
  `loadArchive` shows the archive failed). `tests/storage-transaction-test.js` allows a raw
  `db.transaction(` only in functions that handle the throw themselves (the
  claims chain, the board-metrics backfill, `saved-games-read.js`). `userdata` holds one
  entry per kind — 'trial', 'playLimits', 'playLimitPenalty',
  and 'mentationFeedback' (replay calibration ratings, read at startup by
  the game and Training pages)
  (absent until the player first changes it) — one entry per
  preference, keyed ['settings', field], and for a preference made of
  independent choices (schema flag `independentMembers`: open panels,
  shown columns and rows, drafts, trial sections) one entry per member,
  keyed ['settings', field, member] (`settingsEntryKeys()` is the key
  range of both); `readAllUserdata` hands them over as one `settings`
  object, laid over the single 'settings' entry that older saves used
  until `moveLegacySettings` (run by `loadSettings`) splits it, member
  entries over their field (keys sort a field before its members); its
  optional `onFailed(message)` runs just before `storageFailure` (the
  Training page marks its ratings scoreboard unread with it). A
  member entry of a retired choice stays stored; `settingsFrom` keeps
  only members the field's defaults name (`knownMembers`), and a rename
  migration lets a choice stored under the new id win
  (`withCurrentMeasurementIds`). The keys ['transition', kind, from]
  (`claimUserdata`) are never read, only added; retired 'states' and
  'rankavgSort' keys remain readable for existing data (`USERDATA_KINDS`);
  `records` holds one game record per out-of-line key [history key,
  endedAt], so a key range reads one mode in play order; `traces` holds one entry per game. Userdata
  is RAM-first: the game page's `userdataReady` fills the active RAM objects
  (`settings`, then `history` from `readGameRecords`) via
  `readAllUserdata`, then calls `init()` (states panel, first board —
  everything that reads userdata waits there; only static chrome builds
  at parse). All reads touch RAM synchronously. A userdata write is an
  operation on the stored value, never the page's RAM copy written over
  it, because another open tab or a page restored from the back-forward
  cache may have stored newer data since the page read it:
  `updateUserdataKinds(kinds, change, onStored, onFailed)` reads the
  kinds, applies `change(stored)`, and writes its result in one readwrite
  transaction (IndexedDB serializes readwrite transactions on a store
  across tabs), then hands the stored values to `onStored` once committed;
  `onFailed`, when given, runs just before `storageFailure` reports a
  failure; `updateUserdata(kind, change, onStored, onFailed)` is the
  one-kind form. Settings
  saves put only the fields and members that differ from the page's
  `settingsSaved` copy, each as its own entry (a member the page no longer
  holds is deleted), without reading first (`saveSettingsFields` ->
  `persistSettingsEntries`), so the transaction is short and a save made
  just before navigating away (a draft typed, then reload) may finish
  before the page is discarded (nothing guarantees it; see below);
  feedback merges entries (`mentationFeedbackWith`); a trial step
  is a claimed move (`saveTrialStep` -> `claimUserdata`): one transaction
  adds the key ['transition', 'trial', progress before the step] and puts
  a copy of the session, so the add fails with ConstraintError when a
  page already moved the session on from that progress, nothing is
  written, and the tab takes the stored session (`takeStoredTrial`, which
  re-deals a board in play of the same trial board and mode) and says so
  in `#trial-notice`. A progress string ('none' or startedAt:nextIndex:
  endedHow) never repeats, because a stored trial is never deleted, so
  claims are kept (a back-forward-cache page may hold any old progress);
  a trial step adds about one small key. A page's claims of one kind are
  chained, because a later step starts from a progress only the earlier
  claim stores: steps in one task (a last result, then the end) are one
  claim from the first step's progress, sent in a microtask after the
  task's code (so the progress between them, never stored, is never
  claimed), and a step
  made while a claim is in flight waits for it and is dropped with it if
  it is refused or fails. From a refusal until the stored session has been
  taken back, steps start from the refused progress and are dropped (the
  tab then shows the notice); steps `takeStoredTrial` makes start from the
  stored session and go on. After a failed save or recovery read, or a
  claim or read transaction that cannot be made (a connection closed for
  another tab's upgrade), every later step of that kind is a
  `storageFailure` until the page reloads, because the page's session was
  never stored. A step whose claim is unfinished or still waiting when the
  page is discarded is lost, as if made a moment later (see the next
  point). Play-limit and penalty changes
  check their lock against the stored limits in the writing transaction
  and broadcast only after it commits; the single 'settings' entry, whole
  entries of member fields, and the retired 'states' entry move into
  field and member entries in one transaction that reads the entries
  first, so an entry another tab saved stays, and a field with a whole
  entry takes nothing from the single entry (a member the newer whole
  entry dropped stays dropped) (`moveLegacySettings`). A
  read-then-write save needs the page open for its read (a few
  milliseconds): a page unloaded first aborts it. The saves made just
  before leaving a page (settings drafts, the scroll position) never read
  first, which keeps their transactions short, so they may finish while a
  reload or link fetches the next page; nothing guarantees it.
  When a page is discarded (closed, reloaded, or left without the
  back-forward cache), the browser closes its database connections by
  force and aborts every transaction not yet finished, including those
  made in `pagehide`, `visibilitychange`, or `unload` or in a microtask
  after them, and one still queued behind another tab's write (headless
  Chromium and Firefox, Playwright reload and navigation, 2026-12-15). In
  those probes the `pagehide` flushes (a pending result, its trial step,
  play-span progress) kept nothing when the page was discarded (BACKLOG).
  The Problems page, which opens the game
  database without `storage.js`, reads `['settings', 'cellSize']` and
  then the single entry. A saved game record changes the same way: a
  change (new measurements, normalization) is a function applied to the
  stored record inside the writing transaction (`updateGameRecords`,
  `updateGameRecord`), so a measurement another tab added to the same
  record stays. A pending game's completion is such a change too
  (`completionOf`, saved with its trace by `storeCompletedGame`). Only
  records new to the store are put whole: a finished game (`storeGame`)
  and an imported game where none is stored (`addGameRecords`, whose
  callback puts the added and the already-stored records into RAM unless
  history already holds them, as after an overlapping import, so an import
  never replaces a game another tab saved). Writes are async
  fire-and-forget (IndexedDB clones at put() time, so later RAM mutations
  cannot race).
  Every transaction reports failure from `onabort`, which fires for a
  failed request and a failed commit alike. Before opening a transaction,
  `requireOpenDatabase` (`storage.js`) fails loudly through `storageFailure`
  when the database never opened or was closed for another tab's upgrade
  (`databaseClosedReason`), instead of letting `db.transaction` throw a raw
  `InvalidStateError`. A forced close by the browser (site data cleared, a
  storage failure) sets the same reason from the connection's `close`
  event; it aborts open transactions before that event, so no `onabort`
  handler starts another transaction (`persistSettingsEntries` calls
  `onFailed` just before `storageFailure`, so `settingsUnsaved`, the
  Training launch guard and Training's held status stay accurate). The game
  page's `storageFailure` announces in `#backup-status` (and, while booting,
  as "Could not load your saved game." on `#startup-status`) with a reload
  button; the settings page's does the same in `#settings-status` and in
  any open daily-limit dialog — no silent storage loss. `analysisFailure`
  adds a reload button too, leaves an existing closed-database notice in
  `#backup-status` intact, and reports each error instance at most once;
  `worker.onerror` rejects pending requests for their callers to report and
  calls `analysisFailure` directly only when the worker dies idle.
  `storeGame`, `storeCompletedGame`, `addGameRecords`, `updateGameRecords`,
  `moveGameRecords`, `persistSettingsEntries`, `persistPlaySpan`,
  `updatePlayLimitKinds`, `updateUserdataKinds`, and `moveLegacySettings`
  install transaction handlers before queuing requests and abort the
  transaction on any synchronous setup throw (reporting via
  `onAborted`/`onFailed`/`storageFailure` in a `finally` block even if
  `abort()` itself throws), so a failing setup step never leaves earlier
  requests committed alone or bypasses storage failure reporting (the three
  record writers look up their store inside that setup too).
  `updateGameRecords` also passes `onAborted` to `storageTransaction`, so it
  runs before every failure, a transaction that cannot open included, and
  its callers' catches only keep the thrown error for rethrowing. Reads
  (`readAllUserdata`, `readGameRecords`, `readPlayLimitState`) have no setup
  catch: they write nothing, and a throw there surfaces as an uncaught
  error. `sendClaim` likewise finalizes `failClaims` in a `finally` block
  around `tx.abort()`.
  `reportResult` files a judged game in RAM
  (`complete`, `addGameRecord`, the result view) only once
  `storeCompletedGame` commits, so history, its exports and the archive
  agree with the disk. If the initial pending save (`storeGame`) cannot start
  or aborts, `reportResult` replaces the shown game's `.result-loading` line
  at once and skips `storeCompletedGame` instead of failing a second time on
  a missing stored record. A completion that cannot start (its synchronous
  throw reaches the error bar without passing through `analysisFailure`,
  which would relabel it) or that aborts leaves the game out of history
  and `evaluationPending` on disk, so the next load judges it again; any
  other error in the filing still goes through `analysisFailure`. Each of
  these failures — as well as a failed saved-game restore in `showSavedGame`
  (whose rejection `initGamePreferences` clears `waitingForRestoredLayout` on
  without calling `analysisFailure` a second time) and any rendering or
  rankings rejection in `renderResultAsync` while its view revision is still
  current (which also clears `aria-busy` on `#result-ranks`) — replaces the
  shown game's `.result-loading` line with "Results not shown: …" and a
  reload button (`showResultLoadingFailure`; aborts and setup throws reach
  it through `storeGame`'s and `storeCompletedGame`'s `onAborted`).
  `completePendingGames` likewise waits for each completion's commit, so an
  aborted one stops startup on the failure, as an aborted read does.
  Every transaction abort handler across all pages and workers falls back to
  `"transaction aborted"` when `tx.error` is `null` (`transactionAbortError`,
  enforced by `tests/storage-transaction-test.js`; `readStoredTrace` rejects
  with an `Error`, never `null`). Any other error in
  `init()` goes to `startupFailure`: "The game failed to start: …" on
  `#startup-status` with a reload button (a storage failure shown first
  stays), then the original error is rethrown so the error bar names where
  it was thrown. Until 2026-10-21 `init().catch` passed every error to
  `storageFailure`, so a startup bug read as a storage failure.
  The version-2 upgrade carries the pre-2026-08-20 localStorage keys
  (`LEGACY_LOCALSTORAGE_KEYS`) into `userdata` once, removing them after
  the upgrade transaction commits; deletable once every player's origin
  has upgraded. The version-4 upgrade (2026-09-26) moves the former
  whole-history userdata value into `records` inside the upgrade
  transaction, keeping the first of two records sharing a key as
  normalization always did, and deletes the old value. Game records are
  written by `appendGameRecord`, the finished-game worker reply
  (`reportResult`), restored-trace measurements and board-metric backfill
  (`updateGameRecord`), a pending game's completion at load
  (`storeCompletedGame`), and import (`addGameRecords`). Load-time normalization returns the exact `rewrites` and
  legacy-key `moves` it implies; `updateGameRecords` and `moveGameRecords`
  apply `normalizeGameRecord` again to what is stored when they write, and
  a move leaves a record already under the modern key in place (it is the
  newer copy) and skips a record another tab opening at the same time
  already moved. Normalization never clears the store, so a record or
  measurement another tab saved between this page's read and its write
  survives. `updateGameRecords` issues every read and put in one
  transaction, so a normalization that rewrites many records stalls that
  load once. The 2026-10-26 fastclick cleanup was measured in Firefox on a test
  profile seeded with the creator's 2026-10-11 export (5,945 of 8,203
  games rewritten): one extra 979 ms stall, beside the 1.0-1.05 s that
  every load spends reading those records. The training
  worker reads only its mode's key range. Cross-page consistency: each page reads settings fresh
  at load and writes through immediately. Two game tabs are two live RAM
  copies: each writes only its own games' records, so neither erases the
  other's; each shows the other's games after a reload.
- History: the RAM `history` maps mode key to a
  chronological array of game records, one per finished game:
  {endedAt, outcome: 'win'|'loss', timeMs, bv3, boardChangingClicks, noOpClicks,
  misclicks, flagsPlaced, flagsRemoved, unusedCorrectFlags (wins only), mousePathPx,
  states, guardianAngel,
  guardianAngelEnabled, seed, firstRevealIndex (absent on Endgame drill games),
  rngVersion, boardVersion, guardianAngelVersion,
  maxAdjacent, hasSeven, zeroCount, islandCount, largestIsland,
  playMode, identityIndex, transform, trialStartedAt, givenOpening,
  givenOpeningBv3, guesses,
  guessIdealRisk, guessNonideal, guessPerfect, lifeLost, lifeNeedless,
  oddsVersion, actionEvaluations,
  fastclickGapMs, fastclickGapVersion, musicPlaying, flagsBlocked (only `true`, on games a daily
  limit's no-flags penalty dealt without flags; 2026-10-14)} —
  (`justiceSaves` is historical: written only during part of 2026-08-23,
  no longer recorded or shown; the schema still accepts it) —
  primary measurements only
  (later-added fields may be absent on earlier records; see
  `GAME_RECORD_SCHEMA`). The mode key is the top score key: board
  parameters, play mode, and board generator (`modeKey()`, e.g.
  `9x9/10@standard`, or with a non-default generator
  `9x9/10@standard+pink-noise(alpha=1,scale=8,contrast=2)`); keys
  without `@` mean Standard, keys without `+` mean the default uniform
  generator. Difficulty names are display-only. Timestamps are epoch
  ms; all calendar math is done in the viewer's local timezone at read
  time. This schema replaced the `scores.v1`/`losses.v1` pair
  (2026-08-19, data-structure rectification); the old keys are not read
  and any data under them is ignored.
- Raw input traces ([Raw input traces](../product/storage-and-history.md)): `beginTrace` (end of
  newGame's board build) starts {startedAt, t0, t/x/y sample arrays,
  sourceT/sampleTrusted, the replaced observations mergedSample/mergedX/
  mergedY/mergedSourceT/mergedTrusted, initialPageState, events}; the
  document mousemove handler calls `traceMove` while
  `tracing()` (ready or playing). `traceEvent` logs 'ldown'/'lup'/'rdown'
  from the board handlers (document mouseup catches off-cell releases,
  index null) and returns the logged event, so a right press can be marked
  `chordGesture` when a left press joins it; `traceUnseenLeftRelease` logs
  'left-release-unseen' (capture version 5) when `endUnseenLeftRelease` in
  `game/controls.js`, a document capture listener on mousedown, mouseover,
  mousemove, and mouseup, finds a held left press whose release no page
  saw: the first event whose `buttons` show the left button up, or a new
  left press. The board's release handler relabels its logged 'lup'
  'left-release-refused' (capture version 8) when Scan shield refuses the
  reveal (`coachInterceptReveal`), after the check so the event keeps the
  release's own time; no reader replays it as a reveal. Every reader that
  pairs presses and releases ends the open press at either marker, so a
  later 'lup' without its own 'ldown' has no press: the click features,
  Hevelius (held-button interval, verification press, click slip), the
  replay's press preview, `switchCostPresses`, the planned pairs'
  `pairClickOf` in `during-game.js`, `patternFindsPressTimes` (which reads
  each move's press at its own input, NextMove's `input` position in
  `trace.events`, or `patternFindsFirstRevealInput` for the first reveal,
  since a release, the next press and its marker, or a no-op release and the
  move after it, can share a millisecond), `buildPressMap`
  in `analysis/mentation_eval/build-corner-clue.js`, and
  `analysis/biometrics/extract_features.py` (BACKLOG holds the pinned
  readers). Both markers clear `leftDown`, so the page records no release
  without a newer press after one: on recorded traces this changes no
  reading; `traceDecision` logs every accepted action's exact pre-action
  visible position, measured choices, evidence, and result;
  `recordLayout` logs board-geometry events (newGame,
  scroll, resize, zoom), and `recordLayoutIfMoved` (2026-08-23)
  re-records whenever the board's rect differs from the last layout
  event — called from `traceEvent` and `syncBoardLayout`, scheduled by
  ResizeObserver when the panel or surrounding controls change size.
  Stats sampling never triggers a layout pass.
  `node tests/trace-layout-test.js` freezes these
  rules. `storedTraceOf(record, key)` builds the stored trace
  {endedAt, mode, outcome, startedAt, sampleT/sampleX/sampleY as typed
  arrays, events, captureVersion, clock, initialPageState, sampleSourceT,
  sampleTrusted, mergedSample/mergedX/mergedY/mergedSourceT/mergedTrusted,
  metricSampleTimes, finalBoard, evaluationPending: true}, keyPath endedAt.
  `storeGame(key, record, stored, onStored)` puts the record and the trace
  in one readwrite transaction over the `records` and `traces` stores, so
  neither is ever stored without the other (since 2026-11-03; until then
  `saveTrace` stored the trace alone after the record). `reportResult`
  calls it as soon as the record is built, with `evaluationPending` on
  both. When the reports worker's `finished-game` reply arrives,
  `completionOf` completes the trace (deleting its mark) and returns the
  change that completes a record; it is applied to the page's record and,
  by `storeCompletedGame`, to the stored record in the transaction that
  puts the trace, so a measurement another tab added meanwhile stays. Only
  then does the record join `history` (`addGameRecord`); a trial review
  reads each attempt's `actionEvaluations` from that record
  (`trialAttemptRecord`). `completePendingGames` (game/main.js, run by
  `userdataReady` before `normalizeHistory`) judges every record still
  marked, one at a time, from `readStoredTrace`, with the same job, and
  stores it complete the same way. It sends the trace's events through
  `stringFormatTraceEvents`, so a game left pending under a build from
  before capture version 2 is judged from string boards, and stops startup
  naming the game when a marked record's trace is missing.
  `cleanTransferredGameRecord` drops an invalid optional field but refuses a
  record whose invalid field is marked `identity` in `GAME_RECORD_SCHEMA`
  (`generator`, whose absence means uniform), counted with the skipped
  records. It also refuses a record still marked (counted as
  `unjudgedRecords`, reported apart from malformed ones): a transfer
  carries no traces, so an imported pending record could never be judged
  and would stop every startup (`tests/history-transfer-test.js`;
  `tests/action-evaluation-migration-test.js` runs `completePendingGames`).
  Saved boards and square lists (2026-10-26; product spec, Storage):
  `visiblePositionSnapshot`, `addAlternative`, and `setDecisionChoices` in
  game/evaluation.js write the strings, and the verdict section's
  `positionNumbers` (open square to number, a Map), `positionFlags` (a Set),
  `positionOpenCount`, `squareList`, and `positionView` read them, on the
  page, in the workers, and in the offline tools alike. No reader decodes a
  board it does not show, so loading the history decodes none.
  `TRACE_CAPTURE_VERSION` (8 since 2026-12-17, 'left-release-refused' events; 7 since 2026-12-15, every event's `cursorObservationsBefore`
  from `cursorObservationsReceived()`, samples plus merged observations received
  before the event, a decision copying its input's; 6 the same day, button events
  only; 5 the same day, 'left-release-unseen' events; 4 the same day, layout events' `cellSize`
  for `board-grid.js`; 3 since 2026-10-27, the merged observations; 2
  brought these strings) stamps new traces. Step 1 of the conversion is
  `stringFormatEvaluation` (returns the evaluation itself when it is already
  strings, and throws on a board no string can hold). `normalizeGameRecord`
  runs it on every current-version evaluation before the fatal proof tiers,
  so records convert on load and import; `validActionEvaluations` accepts
  either form at import; `stringFormatTraceEvents` (game/input-trace.js)
  converts a version-1 trace's decisions where the page reads stored traces
  (`preferences-game.js` restoring a saved game, `loadTracesByEndedAt` for
  trial overlays). The training and switch-cost workers read only a trace's
  input and layout events, and board metrics only its final board, so they
  need no conversion. The offline tools (analysis/history/summarize-history.js,
  analysis/judgment/build-problems.js) convert the exports they read; the
  problem builder writes boards back as pairs, the form judge.js and the
  checked-in judgment-problems.json use. Both tools' output on the creator's
  2026-10-11 export was identical before and after, apart from its timestamp.
  Only the active trace remains in RAM during play. Failures go through `storageFailure`
  (#backup-status + throw) — no silent trace loss. "export traces"
  (#export-traces-btn + #export-traces-file) downloads every trace as a
  JSON array with the typed arrays converted back to plain arrays.
- Trace timestamp invariant ([Raw input traces](../product/storage-and-history.md)): the document
  `traceMove` recorder merges events whose precision-reduced
  performance.now() equals the previous sample's (latest position wins,
  the replaced one kept in the merged arrays since capture version 3),
  so sampleT is strictly increasing by construction. This is what keeps
  every dt > 0 (no Infinity speeds/jerk in the motion stats — the
  2026-08-20 bug, then in the left stats panel) and satisfies the offline extractor's validation.
  Simulated-input tests must dispatch mousemoves with real delays
  (~12ms sleeps) or they exercise exactly this coalescing path.
- Capture v1 ([contract](../product/storage-and-history.md#capture-provenance)):
  `traceEventSource` preserves browser timestamp/type/trust independently of
  the existing receipt-time fields. `traceMove` merges only equal receipt times:
  it pushes the replaced observation (its sample's index, position, source
  time, and trust) onto the `merged*` arrays, then overwrites the sample
  (until capture version 3 it counted merges in `sampleMergeCount`).
  It stores each position as `Math.fround(event.clientX)` (and Y), the
  Float32 value `storedTraceOf` keeps, so `DuringGame.cursorTravelPx` gives the
  record's `mousePathPx` bit for bit equal to the same function over the
  restored trace (`tests/during-game-browser-check.js` asserts it).
  `storedTraceOf` writes source times as Float64Array, trust as Uint8Array,
  `mergedSample` as Uint32Array, `mergedX`/`mergedY` as Float32Array like
  the samples, `mergedSourceT` as Float64Array, and `mergedTrusted` as
  Uint8Array; `game/backup.js` converts every typed array for JSON export.
  No database upgrade or historical rewrite is needed for these new fields.
  `traceRightButton` runs in document capture listeners before gameplay's
  board mousedown handler (the right press); distinct kinds prevent duplicate
  action counts.
  `tracePageEvent` records window focus/blur and pagehide/pageshow, plus document
  visibility changes. Existing flush/cancel behavior remains in those handlers.
  Page-state collection schedules no analysis on its own; the next existing
  live update/final save includes it. All handlers stop recording at game end.
  Existing workers, replay, and offline feature formulas continue to select
  their named action kinds and receipt-time sample arrays. The Python
  extractor explicitly recognizes the new non-action kinds and decision events;
  it still rejects unknown kinds. Provenance collection performs no analytics.
  `tests/trace-layout-test.js` checks clock separation, sample merging/provenance,
  state transitions and stop boundaries; `tests/trace-capture-browser-check.js`
  checks real right-click events, queued source time, listener wiring, IndexedDB,
  export, and worker equality with/without added non-action observations.
- Backup: `#backup` controls; `importHistory` and `#import-file-input` check
  `requireOpenDatabase` and assign ownership (`historyImportsStarted`) at click
  or file selection so an older file read that resolves or rejects after a newer
  import started does nothing and two pending file reads never share an id.
  `importHistory` validates the whole blob
  before writing (arrays of well-formed records only, loud error naming the
  offending mode otherwise), dedupes by `endedAt` within each mode, and
  re-sorts each mode chronologically after a merge. Every committed import
  merges its stored records into RAM history and triggers `requestArchiveSync`,
  while only the newest import (while the database remains open) clears the
  saved `historyImport` draft and `#import-text` (each only while still holding
  the imported text), closes `#import-panel` when `#import-text` is empty, and
  writes `#backup-status`; unreadable file rejections likewise leave newer
  imports and closed-database notices intact. Export writes with
  `navigator.clipboard` only; a rejection surfaces its error message.
  `#format-panel` (toggled by `#format-btn`) is the data-format reference
  card, generated at init by `buildFormatPanel` from `GAME_RECORD_SCHEMA`,
  the recent-games format constants, and `DIFFICULTIES` — the same schema
  `importHistory` and `importRecentGames` validate against —
  so the card, the validator, and the writer cannot drift apart. Its last
  paragraph, `statisticsNote`, is the fixed play-statistics disclosure
  ([hosting](hosting.md#play-statistics-2026-10-11)).
- Recent-games transfer (`#export-recent-btn`, `#export-recent-file`,
  `exportRecentGames`, `importRecentGamesFile`, `importRecentGames` in
  `game/backup.js`; pure validators/serializers in `game/history.js`;
  batched IndexedDB helpers `readRecentExportContext`, `readStoredTracesBatch`,
  `importRecentBatch`, `mentationFeedbackWithMissing` in `storage.js`):
  - Window: `RECENT_GAMES_WINDOW_DAYS` (30 days) before `exportedAt`
    (`recentGamesCutoffMs`).
  - Format: gzip-compressed UTF-8 JSON Lines (`.jsonl.gz`), line 1 header
    `{ format: 'minesweeper-friendly-recent-games', formatVersion: 1,
    exportedAt, sinceMs, windowDays: 30 }`, followed by `{ type: 'record',
    mode, record }`, `{ type: 'playSpan', span }`, `{ type: 'feedback',
    entry }`, and `{ type: 'trace', trace }` lines. Streaming line-by-line
    through `CompressionStream('gzip')` / `DecompressionStream('gzip')` +
    `TextDecoderStream` avoids building a single giant JSON string for a
    month of full input traces.
  - Export filters `history` via `filterRecentHistory` + `cleanTransferredHistory`,
    reads recent `playSpans` (`PLAY_SPAN_START_INDEX` lower-bound scan, excluding
    live in-progress spans where `endedAt === null && playSpanLive(...)`) and
    `mentationFeedback` via `readRecentExportContext`, then reads each exported
    game's trace in batches of `RECENT_TRACE_READ_BATCH` (20) via
    `readStoredTracesBatch` and converts typed arrays with
    `serializeTraceForTransfer`.
  - Import (`#import-file-input` accepts `.json,.jsonl,.gz`, and `importHistory`
    also detects pasted uncompressed `.jsonl` starting with the header) checks
    gzip magic bytes (`0x1f 0x8b`), validates the header before writing, cleans
    records (`cleanTransferredGameRecord`), traces (`cleanTransferredTrace`,
    restoring all 10 native typed arrays in `TRACE_TYPED_ARRAY_FIELDS` and
    enforcing sample/merged length and bounds), play spans
    (`cleanTransferredPlaySpan`), and replay ratings
    (`cleanTransferredFeedbackEntry`), writes in `RECENT_IMPORT_BATCH` (25)
    transactions via `importRecentBatch` without overwriting stored records or
    traces and keeping `playSpanFurtherOn` spans, merges missing feedback via
    `mentationFeedbackWithMissing`, updates RAM `history`/`playSpans`/
    `replayFeedback`, broadcasts today's imported spans on `playLimitsChannel`,
    refreshes `renderPlayLimits`, and triggers `requestArchiveSync`.
  - Tests: `tests/history-transfer-test.js` (pure transfer helpers) and
    `tests/recent-games-transfer-browser-check.js` (end-to-end Chromium and
    Firefox transfer, replay restoration, deduping, trace backfill, and
    corrupt-file refusal).
- Archive folder ([Archive folder](../product/storage-and-history.md#archive-folder)):
  - `archive.js` (page side; loaded by index.html, settings.html, and
    self-check.html right after `storage.js`/`observation-context.js`):
    - `archiveState` holds status, detail, worker, the running, queued, and
      suspended flags, and `folderGeneration`.
    - `loadArchive(render)` reads userdata kind `archive` (`{ handle,
      chosenAt }`) on transaction completion and calls `queryPermission`,
      ignoring replies from an earlier `folderGeneration`. A read that
      aborts sets status `error` (folder still `null`) before
      `storageFailure`. `retryArchive`, behind every page's retry control
      (game chip, Settings' `#archive-now`, which shows on `error` even
      without a folder, and self-check's button), reads the folder again
      when none is loaded and otherwise calls `runArchiveSync`.
    - `requestArchiveSync` is called after saves when status is `syncing` or
      `up-to-date` (not `needs-permission` or `error`). `runArchiveSync`
      queues exactly one more sync while one runs; any failed or
      permission-blocked sync clears `syncAgain` so the failure stays visible
      until explicit recovery (`retryArchive` from the retry chip/button,
      `resumeArchive`, or `chooseArchiveFolder`). Once `databaseClosedReason`
      is set after another tab's upgrade, `runArchiveSync` starts no sync and
      drops any queued one, reporting `error` with that reason unless a sync
      is running; `resumeArchive` reports the same, and `chooseArchiveFolder`
      fails before opening the picker. A running sync is left to end by
      itself: the worker's own connection closes on `versionchange`
      (`saved-games-read.js`), so it never blocks the upgrade, and its next
      read fails, or it finishes with what it had read; either way it posts
      `done` or `error` once it runs, so the status leaves syncing (a sync
      waiting for another tab's archive lock keeps waiting for it first).
    - `chooseArchiveFolder` uses `showDirectoryPicker`, id
      `minesweeper-friendly-archive`; a cancelled picker changes nothing.
      A picker that fails otherwise leaves the folder and any running sync
      as they were, so its failure goes to `archiveState.folderChoiceError`
      (shown by the settings page in `#archive-choice-error`), not the sync
      status a sync's outcome would replace; each new choice clears it.
    - `useArchiveFolder(handle)` persists the handle first and, once stored,
      increments `folderGeneration`, terminates any running worker still
      syncing the previous folder, and starts syncing the new folder. Tests
      pass an origin-private directory handle here.
    - `resumeArchive` calls `requestPermission` and ignores replies from an
      earlier `folderGeneration`.
    - `suspendArchiveSync`/`releaseArchiveSync` bracket the self-check's
      timed test.
    - `archiveStatusText` gives the sentence every page shows.
    - Rejections and worker errors become status `error`, with the browser
      error's name and message.
  - `archive-worker.js`:
    - opens and reads the databases first, then takes `navigator.locks`
      lock `minesweeper-friendly-archive-sync` for the folder work alone
      (`readItems`, then `writeMissing`);
    - opens the game database at the version the page sends with
      `openSavedDatabase` and reads it through `readRequests` and
      `readTraces` (`saved-games-read.js`: results only once the
      transaction has completed, a rejection on abort or `versionchange`),
      so filtering, conversion, and serialization never hold a game tab's
      save back. An open queued behind another tab's upgrade or deletion
      waits until every other connection has closed; every connection the
      app opens closes on `versionchange` before anything else can run
      (`storage.js`, `saved-games-read.js`, `openProblemDb` in
      `problems-page.js`, the worker's and the Training page's problems
      reads), but a stale or unresponsive tab can keep one open. Such a
      wait holds no lock, so other tabs' syncs go on, and this sync goes on
      once the open settles (the game database's open, at the page's
      version, then fails with the new version and the sync reports
      `error`). The worker posts `opening` (with `games` or `problems`)
      before each open and `opened` after it; an open still waiting after
      `ARCHIVE_OPEN_NOTICE_MS` (10 s) puts which data it waits for, and
      closing the site's other tabs, in the syncing status and sets
      `archiveState.waitingForOpen` until `opened`, the sync's end, or a
      stopped worker;
    - reads every game record with its `[history key, endedAt]` key, the
      trace keys, and every self-check;
    - `readProblemItems`: opens `minesweeper-problems` without a version
      (`openProblemsDatabase`, closing on `versionchange` and aborting an
      `oldVersion === 0` upgrade so an absent or concurrently deleted
      database is never created), then reads the attempt, pointing-run, and
      drill stores it has in one transaction;
    - lists each month directory with every file's size once per worker
      lifetime (the `listings` cache, reset when the folder changes, any
      sync fails, or the page sends `recheck`), keeping the names of
      non-empty files (`completeNames`). Each later sync walks to the month
      directory from the folder again with `create: true` (a month folder
      deleted outside the browser leaves the cached handle pointing at
      nothing, and the walk makes it again, empty) and lists the names
      again (`directoryNames`, no file read): a name gone from the folder
      leaves `complete`, so its item is written again, and since the archive
      never deletes a file, a directory missing a known name changed outside
      it, so every size in it is read again (`completeNames`; handles name
      paths, so a folder deleted and made again by another tab, perhaps with
      a cut-off write's empty file, looks the same); a name not yet
      read non-empty, such as a file another tab wrote, is read for size
      when an item needs it (`unread`). `retryArchive` (Archive now and
      every retry button) sets `archiveState.recheckNext`, which the next
      sync sent carries as `recheck`, so a file emptied outside the
      browser is found on request;
    - writes the missing items through `CompressionStream('gzip')` and
      `createWritable`, whose swap file leaves a cut-off write's file empty,
      never partial. Every cut-off write ends the worker (a closed tab,
      `suspendArchiveSync`, a worker error) or fails its sync, so the next
      listing reads sizes afresh and the empty file is written again; an
      empty file another browser profile left is found by any browser
      holding that item. Reading sizes costs about 0.5 s per 13,680 files
      once per worker, and listing the names again about 0.3 s per sync
      (headless Chromium 1248, origin-private folder: 0.26–0.47 s to list
      names, 0.83–0.88 s with sizes);
    - rejects two items mapping to one path, and writes `README.txt` when it
      is absent or its text differs from `ARCHIVE_README_TEXT`
      (`readmeCurrent`);
    - reports `progress` every 25 files, then `done` with per-kind written
      and present counts, or `error` (`NotAllowedError` means the page must
      ask for permission again).
  - `archive-format.js` (pure, loaded by the worker and by tests): paths,
    `archiveNameSlug`, the document builders (`ARCHIVE_PROBLEM_KINDS` with
    `archiveProblemItemPath` and `archiveProblemItemDocument` for the problems
    page's three kinds), and `ARCHIVE_README_TEXT`.
  - Triggers:
    - game page: the completion of a judged game's `storeGame` (at its end
      or by `completePendingGames`), `importHistory`, and
      `loadArchive(renderArchiveChip)` at the end of `init` (`game/backup.js`
      renders `#archive-chip` and `#archive-status`, the archive's own line
      beside `#backup-status`, which nothing else writes: the last failure
      (`archiveFailureText`, kept through a retry's `syncing`, waits
      included, until another status) followed by a sync's
      `waitingForOpen` notice; a waiting sync's chip reads `archive
      waiting` and scrolls that line into view. Storage failures, with
      their reload button, and export or import messages stay in
      `#backup-status`). `readCompleteGames` (archive-worker.js)
      reads records and trace keys in one transaction and leaves out every
      record still `evaluationPending`, and every trace (keyed by `endedAt`
      alone) at the `endedAt` of such a record, so an archived file, written
      once, always holds a judged game; a judged record of another mode
      ending in the same millisecond is archived;
    - settings page: `renderArchiveSettings` in `settings-page.js`;
    - self-check page: `renderSelfCheckArchive`, a sync after each saved
      check and after an import, and suspension from `startVigilance` until
      the saved check's transaction completes.
  - Tests: `tests/archive-format-test.js` and `tests/archive-browser-check.js`.
