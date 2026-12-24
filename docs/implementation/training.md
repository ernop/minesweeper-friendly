# Training page implementation

Specification: [docs/product/training.md](../product/training.md).

## Files

| File | Role |
| --- | --- |
| `training.html` | page shell, the plan's static text, section containers |
| `training.css` | page layout; `style.css` still supplies the base font and the shared `.return-to-game` dress |
| `training-page.js` | renderer; defines `userdataReady` / `storageFailure` for `storage.js`; starts `training-worker.js`, `mind-map-worker.js`, `switch-cost-worker.js`, and `pattern-worker.js` in parallel; renders classic mini-board diagrams using `board-icons.js` |
| `training-worker.js` | reads IndexedDB (`30x16/99@standard` and all `@coach-*` records), replays Expert games, posts the training summary |
| `saved-games-read.js` | the four workers' reads of the game database: `openSavedDatabase` (installs `onversionchange` to close immediately and fail reads if a game tab upgrades the schema), `readRequests` (the results of the requests queued on one read transaction, handed over only once it has completed; rejects if it aborts or after `versionchange`), and `readTraces` (traces by `endedAt`, `SAVED_TRACE_BATCH` = 5 per transaction); `tests/saved-games-read-test.js` keeps every worker that reads the database on it (no worker opens its own transaction or installs its own `onversionchange`) and checks the helper's order, batches, completion gating, error bubbling, `versionchange` close-and-fail, and abort rejection on a fake database |
| `training-core.js` | pure measurements (`TrainingCore`), loaded by the workers and by Node tests; delegates coaching summaries to `coach.js` |
| `mind-map-worker.js` | reads recent traced Standard wins across Beginner (`<= 100`), Intermediate (`<= 100`), and Expert (`<= 80`) plus late Expert losses (`<= 60`, `>= 20 s`) from IndexedDB, runs `MindMap.analyzeGame`, `MindMap.analyzeLoss`, and `MindMap.summarize` off-thread and posts one summary, after which the page ends it; on the game page `game/replay-view.js` starts it for `{ action: 'next-move' }` replay readouts (`next-move.js`; [replay.md](replay.md)) |
| `mind-map.js` | pure cross-size trace mind-map (`MindMap`): exact `GuardianAngel.proveLevels` technique classification with `deducible-since` fresh-vs-queued information age, press-to-press (`ldown`/`rdown`) timing and pre-down hover separation, 24 canonical visual board diagrams + 5x5 real-game board crops, `BoardGrid.cellGrid`-mapped per-sample layout cursor speed/clue-reading/drift/detour/eyes-ahead/chunking mentation profile, pre-death flow breakdown across late losses (`analyzeLoss` / `summarizePreDeath`), endgame pointless-flagging audit, ranked traits, notable highlights, and single-game episode reconstruction (`MODEL_VERSION = 'mentation-v1'`) |
| `coach.js` | pure coaching engine (`Coach`): live detectors plus `summarizePractice`, `summarizeTransfer`, `summarizeStateSamples`, and `diagnoseRecommendation` |
| `switch-cost-worker.js` | reads flagged standard records & traces from IndexedDB, filters short-range `flag`/`chord` pairs (`<= 2` cells), fits latest & earlier 500 windows |
| `switch-cost.js` | pure switch-cost transition extractor, short-range filter, P1 OLS fit (`msPerSwitchLow`/`High`), and two-sample `compare` (`factorChangePercent` and its interval, all from `deltaBeta`; rejects non-finite inputs or results) |
| `pattern-worker.js` | the page's copy reads every judged Standard record (all three sizes) and splits the games among up to 8 child copies of the same file (`navigator.hardwareConcurrency` caps the count; child `i` takes every n-th game from `i`); each child reads its traces 5 at a time through `readTraces` (`saved-games-read.js`), each read inside one of the parent's `PATTERN_READS_IN_FLIGHT` (2) slots (`withReadSlot`: `{ readSlot: 'take' }`, the parent answers `'granted'` at once or when a slot frees, `'free'` after the read), then runs `PatternFinds.gameEpisodes`; the parent sums progress into `{ progress }`, merges the games in finish order, and posts `{ patternFinds }` (summary plus `records`, `untraced`, `notReplayed` by status) |
| `pattern-finds.js` | pure `PatternFinds`: per-move rows through `NextMove.gameRows` hooks (press-to-press gap; `mindMapClassifyStep` classes only where no counting reveal is on offer), the stuck-episode state machine (`episodes`, port of `analysis/mentation_eval/patterns.py`), and `summary` (per family alone and any pattern: find rate with seeded Poisson game-bootstrap intervals, median find time, lost games; latest `LATEST_GAMES` vs earlier games with the change once each side has `MIN_COMPARE` decided episodes) |

The game page links it from `#site-footer` (2026-10-20; from 2026-10-14
`#other-pages-menu` in `#top-bar`; the `#training-btn` button in
`#top-right` before). All five files are in
`deploy/runtime-files.json`; the release validator checks the page's `src`/`href`
references, the `new Worker(...)` literal, and the worker's `importScripts`.

## Data flow

1. `storage.js` opens (and, if needed, upgrades) the database exactly as on the
   other pages, then calls `userdataReady`.
2. The page posts `{ name: DB_NAME, version: db.version, userdataStore,
   traceStore, historyKey: 'history' }` to `training-worker.js`. Passing the
   opened version keeps storage schema knowledge in `storage.js` only.
3. The worker opens the same version (an `upgradeneeded` there means the
   database was deleted meanwhile; it aborts rather than create an empty one),
   reads the `history` userdata value in one transaction and the latest
   `TrainingCore.RECENT_WINS` Expert wins' traces by `endedAt` in another, closes
   the connection, and posts `TrainingCore.summary(records, traces, deps)`.
   The page never deserializes the history on its own thread.
4. `deps` injects `Solver.randomPlacement`, `GameRandom.fromSeed`/`VERSION`, and
   `fatalKindOf` built from `fatalEvaluationOf` + `fatalActionStatusKind`
   (`game/evaluation.js`, legacy fatal records → `undefined`). The worker loads
   `guardian-angel.js` before `solver.js` because `solver.js` expects `GuardianAngel`.
5. `loadProblemsDrillProgress` reads the problems page's drill counts when
   that page's database exists (started before the userdata read, which
   `loadTraining` makes last after the workers, so a userdata read that
   fails or cannot start leaves them and the workers running): it opens without a version and aborts the
   upgrade that would create it, so an absent one (never opened, or deleted
   by another tab just after a listing named it) is never created empty
   (store names from `problems-storage.js`). The read is one transaction
   that resolves on completion;
   an aborted read or failed open sets `problemsDrillFailure`, shown above
   the skill drill table (whose drill cells then read `unread`), and is
   thrown for the error bar; the status line belongs to the summary.
   `problemsDrillState` is `reading` until the read settles (drill cells and
   the Last-flag count read `reading…`, never as none), then `read` or
   `failed`; a versionless open waits silently behind another tab's
   upgrade or deletion, so a read still running after
   `PROBLEMS_DRILL_WAIT_MS` (10 s) turns `waiting`: above the table it says
   another tab may be updating or deleting the counts and to close the
   site's other tabs and reload, with a reload button, until the read
   settles (`tests/training-browser-check.js` blocks an upgrade).
6. A launch button clicked before `storage.js` has opened the database is
   kept in `pendingLaunch`; `userdataReady` then saves its mode and opens the
   game instead of drawing the page, so the game never opens without the
   chosen mode. An open reported as failed or blocked
   (`storageOpenFailureShown`, from `storage.js`) keeps its message in view; a
   blocked open can still finish, and the launch then goes ahead. A launch
   still waiting after `TRAINING_LAUNCH_WAIT_MS` (10 s) says that another
   tab may hold the data and to close the site's other tabs and reload.
   While a launch saves its mode (`launching`), another click starts
   nothing; a failed save, or the page's return from the back-forward
   cache (`pageshow` with `persisted`), allows another try. A pending
   launch is spent once taken, and since it went ahead in place of
   `loadTraining` (`trainingLoaded` still false), the return loads
   Training, which first puts back the reading status; a failed save
   leaves Training unloaded as well
   (`tests/training-browser-check.js` holds the page's database open back
   to click first).
7. The status line (`renderTrainingStatus`) shows the newest error still
   held (`heldStatusErrors`), with `#training-status-reload`, else the
   page's own status (`trainingPageStatus`: reading, waiting to open, or
   the summary's counts). `showTrainingStatus(text, true)` holds an error
   until its operation succeeds: `userdataReady` releases those reported
   while `db` was null (a blocked open, the launch wait); for a save that
   can be tried again (`retriedSave`: a launch's mode, `launchModeSaves`;
   a feedback import, `feedbackImportSaves`), an attempt that saves
   releases the failures of that kind's attempts started before it, never
   a later one's (an import still in flight when the database closes can
   finish after a later import was refused). Each held error records its
   attempt (`failingSaveAttempt`, set by the attempt's `onFailed`, which
   `persistSettingsEntries` and `updateUserdata` run just before
   `storageFailure`). The rest (a closed database, a failed read, a failed
   worker) hold until reload. A
   summary arriving after any of them changes only the page's own status,
   so it never hides a failure or its reload button.

## Replay (`trainingReplay`)

Inputs are trace events of kind `lup` or `rdown` with an integer `index`,
the same events the board handlers in `game/controls.js` log after their
early-return checks, except a right press marked `chordGesture` (the right
half of a both-button chord, not an input of its own). Semantics mirror
`revealCell`/`floodReveal`, `chordTargets`/`chord`, and `toggleFlag`: a left
release on a covered unflagged cell reveals and floods zeros (skipping flags);
on a revealed number it chords when flags equal the number and covered
unflagged neighbors remain; otherwise it is a no-op classified as missing flag,
extra flag, finished (nothing left to open), blank, or on a flag. A left
release marked `chordGesture` never reveals: over an unopened cell it is the
no-op `noop-chord-on-unopened`. A right press toggles a covered cell's flag or
is a no-op on an open one.

Layout: `trace.finalBoard.cells[i].mine` when saved (post-Guardian-Angel, and every
recorded input replays identically on it because redraws only rearrange covered
sealed pockets consistently with revealed numbers); otherwise, for
`uniform-first-safe-fisher-yates-v1` traces with the current RNG version, the
board rebuilt from `seed` and the first reveal (the first left release on a cell
not flagged before the start). Any other trace is `no-layout`. A win must end
with every safe cell open and no mine; a loss must end on the explosion; inputs
after an explosion or a mismatch are `diverged`. Nothing is approximated.

On the 2026-09-26 history this reproduced 973 of 995 Expert traces; the 22
diverged were Guardian Angel redraws on seed-rebuilt boards.

Each replay step carries `{ kind, gapMs, t, index }`: the input kind, the gap
since the previous input, the trace time, and the cell.

## Openings (`trainingOpenings`)

`summary.openings` counts the Expert records carrying `firstRevealIndex`.
Each is rebuilt with `deps.randomPlacement` from its seed when its board
version is `TRAINING_UNIFORM_BOARD_VERSION` and its RNG version matches (the
others count in `notRebuildable`); `trainingCellPlace` names corner, edge, or
inside, and the start opened a zero when no neighbor of the first cell is a
mine. The page renders it in `#training-openings` with
`renderTrainingOpenings`.

## Player states compared (`trainingStateComparisons`)

`summary.stateComparisons` holds one entry per state found on the Expert
records, most recently used first. `trainingStateComparison` builds blocks
from the records sorted by `endedAt` on the days the state was used, a
game's day being `Coach.localDay` (`endedAt` shifted by its recorded
`utcOffsetMin`, the Coach transfer table's rule), pairs each day's blocks in
order, and computes
`trainingGroupStats` per condition (`trainingWinPace`, `flagsPlaced` over the
wins that carry it, `trainingShortChords`, `trainingRuns`). The rule
constants are `TRAINING_RULE_PAIRS` (4) and `TRAINING_RULE_FASTER` (3); each
entry carries `rulePairs` because the page does not load `training-core.js`.
`rule.stateBetter` is `null` when one side of the four pairs has no game
reaching 20 s. `winTimeDifference` is `trainingPairedInterval` over every
comparable pair's difference (null under 3 pairs); its quantile comes from
`trainingT975`, bisection on the exact two-sided Student t tail through
`trainingIncompleteBeta` (continued fraction with a Lanczos log-gamma). `trainingShortChords` counts no-op evaluations with reason
`chord-short-of-flags` and returns `undefined` for a record without a ledger
or with a `chord-unavailable` no-op (the reason before the 2026-09-26 split).
A record without `utcOffsetMin` (saved before 2026-09-26, or imported with an
invalid one, which `cleanTransferredGameRecord` drops) has no day and
joins no block: `unplacedWithState` counts those with the state, and
`unplacedWithoutState` those without it that `trainingCouldFallOnDay` places
within reach of a state day under some valid offset
(`TRAINING_MAX_UTC_OFFSET_MIN`, ±14 h, which `training-core-test.js` checks
against `validUtcOffsetMin`). A state whose games all lack an offset has 0
days and 0 blocks. Such a record on the other side from the open block sets
`interrupted`, so the next placed record starts a new block, and the pairing
loop pairs two neighbouring blocks only when their sides differ. `lastUsedAt` is a
reduce, since `Math.max(...)` throws past the engine's argument limit.
The page renders them in `#training-states` with `renderTrainingStates`;
`trainingStateUnplacedText` adds the not-counted line when either count is
above 0.

## Button switch cost

`userdataReady` launches `switch-cost-worker.js` in parallel with
`training-worker.js` with the same `{ name, version, recordStore, traceStore }`
database descriptor and terminates it on reply. The worker reads judged
standard records across `SwitchCost.KEYS` (`9x9/10@standard`,
`16x16/40@standard`, `30x16/99@standard`) where `flagsPlaced > 0 &&
!flagsBlocked`, sorts newest first, walks `SwitchCost.windows` (up to 500
`latest` + 500 `earlier` games with saved traces and qualifying transitions),
applies `SwitchCost.shortRangeRows` (`prev !== 'reveal' && next !== 'reveal' &&
cellDistance <= 2`), fits both windows with `SwitchCost.fit` + `perGame`,
compares them with `SwitchCost.compare` (two-sample 95% interval on
`latest.beta - earlier.beta` with `seDelta = hypot(latest.se, earlier.se)`;
it reports only functions of that difference: `factorChangePercent` =
`100 * expm1(deltaBeta)` with `factorChangePercentLow`/`High` from the
interval ends, and `direction` `lower`/`higher`/`unchanged`), and posts `{ switchCost }`. `renderTrainingSwitchCost` renders
`#training-switch-cost` (hidden when `totalFlaggedGames === 0`; sets
`data-status` to `empty`, `ready`, or `error`).

## Offline comparison pipeline (plan v2)

`analysis/skill-comparison/` compares the player's exported games with
published expert replays (commands, data rules, and measurement notes in its
NOTES.md; design and results in reference/skill-comparison-2026-09-26.md).
`user_games.js` converts the game's history and traces exports through
`TrainingCore.replay`; `corpus_actions.py` converts saolei.wang replays through
`ms_toollib`; `compare.py` measures both identically. Trace layout events
measure `#board`'s border box, so the converter finds the cell grid inside
the bevel with `board-grid.js` and rejects any game with a click more than
1 px outside its own cell.

## Patterns you find

`userdataReady` starts `pattern-worker.js` beside the other three workers
with the same database descriptor. Short read transactions matter: a game
tab's `storeGame` waits for every read transaction already queued on the
trace store, and a promise resolved in a request's success callback runs
its continuation (the replay or the whole mind-map analysis) before that
transaction can finish. All four workers therefore read records and
traces through `readRequests` in `saved-games-read.js`, which resolves on
the transaction's completion (traces 5 per transaction). Measured in headless Firefox on the
full 2026-12-12 history, a trace-store write every 50 ms from a separate
worker while the page loads: with the committed readers before this
helper, one wait of 3.6 s at page start (the mind-map worker's analysis
inside its read of about 340 traces); with it, the training, mind-map, and
switch-cost workers alone give a median wait of 2 ms and a worst of
0.2 s. Replaying inside the read transaction had held saves for a
median 612 ms in the Patterns load alone. With the Patterns children's
reads uncapped, a save waited a median 30–37 ms, 99th percentile
388–602 ms, worst 0.46–0.85 s (headless Firefox 153, 6 loads of a profile seeded
with the full-history extract, 6,788 traced games, page ready in
29.3–33.1 s): a read waits for the
database to serve the page's other readers first (in no fixed order), so
its time tracked the other readers' bytes served meanwhile (correlation
0.93–0.95), not its own (0.29–0.33). `PATTERN_READS_IN_FLIGHT` = 2 gives a
median of 13–15 ms, 99th percentile 198–255 ms, worst 0.32–0.53 s, ready
in 29.1–32.4 s (5 loads), the switch-cost section finishing about 10 s
sooner, with an identical table. A cap shared by every reader through
Web Locks was rejected: it slowed the load to 76–86 s and one save waited
5 s, and plain-HTTP LAN origins have no Web Locks. `openSavedDatabase` closes any
read-only worker's connection and fails its in-flight or next read when a game
tab upgrades the database (`versionchange`), so no reader (`training`,
`mind-map`, `switch-cost`, or `pattern`) keeps an upgrade waiting past its
current step: the close runs once the worker's event loop is free (after the
synchronous replay of the batch in hand) and then waits for the read
transactions it has in flight. The child workers exist for load time: in headless
Firefox on the full 2026-12-12 history (6,788 traced games, 32-thread PC),
one thread took 89 s (27 s of it reading and unpacking traces, which runs
on the reading worker's own thread, so prefetching the next batch saved
only 6 s), 4 threads 25 s, and 8 threads 19 s; the whole page reached
`ready` in 21 s against 96 s with one worker, with a byte-identical table
(24 s with 5-trace batches).
The summary depends only on the merged games in finish order, so the
child count never changes a number. `renderTrainingPatternsProgress`,
`renderTrainingPatternsError` (inline message and reload button, then
throws for the error bar), and `renderTrainingPatterns` fill
`#training-patterns` (`data-status` `loading`, `error`, `ready`, or
`empty` with the section hidden when no judged Standard record exists).
Lost games use the record's outcome, as `patterns.py` used the history's.
`patternFindsRateDraws` keeps bootstrap draws in draw order, because a
change subtracts the latest and earlier windows' draws pairwise; the
intervals sort copies.

The same worker serves the problems page's missed-pattern drill (job
`missed`, [problems.md](problems.md)): the parent keeps the judged records
whose trace exists (`getAllKeys` on the trace store, read with the records),
takes the latest `PatternFinds.LATEST_GAMES`, and the children return
`PatternFinds.missedPositions` per game (the episode's `startRow` row's
`view`, candidates, and `proven` (every covered square with a proven fact,
flags ignored, kept on rows with no counting reveal; its mine-free squares
are the answer key, so a square under a wrong flag stays in it), its
`endRow` move, and the mine layout from `trainingMineLayout`). On the full 2026-12-12 history in headless Firefox:
95 positions (88 with a 1-1, 7 with a 1-2) from the latest 1,000 traced
games in 3.0 s, every one valid.

`node analysis/mentation_eval/pattern-finds-check.js DATA_DIR SNAPSHOT_JSON`
runs `PatternFinds` on an extract (`extract_idb.py`) and requires
`patterns.py`'s counts: on the 2026-12-12 extract all 9 rows (any pattern
and the 8 families alone: episodes, decided, found, lost games, timed
finds, median find time) match `patterns-2026-12-12.json` exactly
(6,788 games replayed). The intervals differ from the study's by
resampling noise (a different random stream).

## Tests

- `node tests/training-core-test.js`: hand-built 5x4 known answers for every
  input kind, gap timing, flag classes, removable counts; outcome and
  divergence checks; seed-rebuilt Expert boards (right and wrong seed, saved
  final board); record pace, runs through the real verdict code, weeks; stage
  status; player states compared (scope days, blocks and pairs, the rule
  decided on the first four pairs only, the old no-op reason unmeasured); an
  end-to-end summary; a loud failure when trace slots do not match the recent
  wins.
- `node tests/pattern-finds-test.js`: the episode rules on hand-built rows
  (found, guessed, opened a mine, left, ready chords, chords during an
  episode, timing, lost games, loud failures), two real 9x9 games through
  the replay (`tests/pattern-finds-fixture.js`: a 1-1 found and missed), and
  the summary's rates, windows, change rule, and repeatable resampling.
- `node tests/training-browser-check.js PLAYWRIGHT CHROMIUM [SCREENSHOT]` (8099
  only, isolated profile): empty state; a seeded synthetic flagger history with
  deliberate no-ops and a state on alternate wins, plus the two 9x9 fixture
  games; worker summary from IndexedDB; the Patterns table (rows, diagram,
  coverage line); stage, budget, week, and states rendering; every neutral
  text element pure black; Esc returns to the game.
