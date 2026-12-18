# Daily play limits — implementation notes

Spec: [docs/product/play-limits.md](../product/play-limits.md). Index: [AGENTS.md](../../AGENTS.md).

- `play-limits.js` (root, pure, loaded by the game and settings pages after
  `settings-core.js`, whose `DIFFICULTIES` it reads) holds the rules:
  `PLAY_LIMIT_KINDS` (ids `playMinutes`, `games`, `beginnerGames`,
  `intermediateGames`, `expertGames`, `stopAt`; types minutes / games /
  clock), `playLimitsFrom` (validates userdata `playLimits`; throws on an
  unknown id or invalid value), `playDayStart` / `nextPlayDayStart` (local
  4:00 via `setHours`, so clock changes give 23- or 25-hour days),
  `playDayUse` (play time and game counts from the spans started since
  `playDayStart`), `playLimitReached`, `reachedPlayLimits`,
  `nextPlayLimitChange` (next 4:00 or stop time), `playLimitLoosens`,
  `playLimitLoosenLock` ('played' over `PLAY_LIMIT_LOOSEN_MAX_PLAYED_MS`,
  'reached', or null), and the shared formatters. Stop times are minutes
  after local midnight; `playDayMinuteOf` reorders them from 4:00 so 1:00
  is later than 23:00. `playDayStopStart` is the moment the play day
  reaches a stop time, which both `playLimitReached` (reached from then
  until 4:00, so the hour a fall-back repeats cannot reopen it) and
  `nextPlayLimitChange` use: `setHours` on the play day's date, which
  resolves a repeated time to its first showing; a time a spring-forward
  skips resolves past the jump, so a binary search over the play day finds
  the jump itself. The penalty (2026-10-14): `PLAY_LIMIT_PENALTIES`
  (ids `no-flags-first`, the `DEFAULT_PLAY_LIMIT_PENALTY`, and `closed`),
  `playLimitPenaltySpec` / `playLimitPenaltyFrom` (userdata
  `playLimitPenalty`, absent = the default, unknown id throws),
  `playLimitNoFlagsAmount` (half the limit in its unit, games rounded up, 0
  for a stop time), `playLimitClosingUse`, `playLimitStage` ('open',
  'no-flags', 'closed'), `playDayStage` (the strictest set limit),
  `playLimitPenaltyLoosens`, and `playLimitPenaltyLoosenLock` (any reached
  limit counts as 'reached').
- Storage: database version 6 adds the `playSpans` store (`PLAY_SPAN_STORE`),
  keyed by `id` since version 9 with an index on `startedAt` (before, keyed
  by `startedAt`, two boards started in one millisecond kept one span);
  both pages hold spans in a `Map` by `id`; userdata gains the `playLimits` kind, and on
  2026-10-14 `playLimitPenalty` (no database version change: userdata kinds
  are keys in one store).
  `persistPlaySpan` puts one span and calls back once it is stored;
  `readPlayLimitState` reads the limits, penalty, and spans since a time
  (every span when the time is `null`, as the game page's startup reads
  them for the session results' abandoned boards) in one transaction; `updatePlayLimitKinds` applies a change to the limits or
  penalty in one readwrite transaction over userdata and the spans, given
  the spans stored since a time. A span is
  `{ id, startedAt, lastSeenAt, endedAt | null, width, height, mines,
  playMode, generator?, ending, safeRevealed? }` (`id` since version 9,
  from `newPlaySpanId` in `playSpanBegin`; `generator` and `ending` since
  2026-10-20; `safeRevealed` since 2026-11-25, updated on begin, heartbeat,
  pagehide, and end — never on gameplay clicks; `generator` only when not the
  default, as on a record; `ending` null in play, else one of
  `PLAY_SPAN_ENDINGS`).
  Play time derives from the timestamps (`playSpanPlayedMs`): an unfinished
  span seen within `PLAY_SPAN_LIVE_MS` (70 s, above a hidden tab's
  once-a-minute timer; `playSpanLive`) counts to now, an older one to
  `lastSeenAt`. `playSpanAbandonedAt(span, nowMs)` is `endedAt` for
  'restarted' and 'trial-ended', `lastSeenAt` for a null ending no longer
  live (its page closed in play), else null (finished, in play, or saved
  before endings were recorded). `playSpanAbandonedKind(span, nowMs)` classifies
  abandoned spans into `'abandoned-restarted-opening'` (`safeRevealed / safeTotal < 0.1`,
  matching `EARLY_GAME_MAX_PROGRESS`), `'abandoned-restarted-after'`,
  `'abandoned-restarted'` (pre-2026-11-25 restarts without `safeRevealed`),
  `'abandoned-page-closed'`, and `'abandoned-trial-ended'`.
- Game page, `game/play-limits.js`: `playSpanBegin` (from `startTimer`)
  saves a span and rewrites it every `PLAY_SPAN_HEARTBEAT_MS` (5 s);
  `playSpanEnd(ending)` closes it, from `finish` ('finished'), the top of
  `newGame` ('restarted'), `endTrial` ('trial-ended'), and `game/coop.js`
  when a solo board enters a Co-op room or observation (`room-state` /
  `observe-solo-state`, 'restarted'), not at the handoff request, so a
  handoff the server refuses or that times out keeps counting play;
  `tests/play-limits-test.js` checks those calls and that every ending
  passed is in `PLAY_SPAN_ENDINGS`. `savePlaySpanProgress` runs from the page-lifecycle handlers in
  `controls.js` on hide and pagehide. Each save, once stored, posts a copy
  of the span as stored on the `BroadcastChannel` `PLAY_LIMITS_CHANNEL`, so
  every open game or settings tab counts every tab's stored play live; a
  heard or read span replaces the one held only when `playSpanFurtherOn`
  (pure, `play-limits.js`: an ended span is final, otherwise the later
  `lastSeenAt` wins), since messages and reads arrive out of order. After
  storing a limit or penalty change the settings page posts only
  `{ limitsStored: true }`, and every page that hears it reads the store
  (`refreshPlayLimits` on each page), so a late message cannot undo a
  newer change. Each page starts listening before its startup read
  (`listenPlayLimits` first in the game page's `userdataReady`;
  `startPlayLimits` on the settings page), so every change is in that read
  or heard. The game page's `userdataReady` reads the limits last, after
  `completePendingGames` (which can wait on the reports worker), with only
  microtasks between that read and `init` dealing the first board, so 3BV
  countdown never opens a board on limits stored before it, whether or not
  the notice has arrived (a broadcast's delivery is not ordered with
  storage reads). A notice heard before that read loads
  (`playLimitsStoredDuringStartup`) may postdate it, so `loadPlayLimits`
  reads again and the first board waits for that read too. Each page also
  refreshes when shown
  again (`visibilitychange`), and when restored from the back-forward
  cache (`pageshow` with `persisted`). These refreshes and the
  `limitsStored` notice go through `refreshPlayLimitsInBackground`, which
  reads nothing once the database is closed for another tab's upgrade
  (`databaseClosedReason`; the page already says to reload). Reads are numbered as created; a
  read sees every write committed before it was created, so a read that
  completes after a later-created one was applied is dropped. The game
  page reads spans from the day's start or its earliest unfinished span. `playLimitBlocksStart()` (ready board and
  `playDayStage` 'closed') guards `revealCell`, `toggleFlag`, and the three
  board press handlers. The no-flags stage: `playSpanBegin` fixes
  `boardFlagsBlocked` from the day's stage before saving the board's span
  (so the stage counts the boards before it); `flagPlacementBlocked()` is
  the live stage on a ready board and `boardFlagsBlocked` after; `rightPress`
  in `controls.js` returns before tracing when it would place a flag on a
  covered square, calling `showFlagRefused` (the `.refused` outline on
  `#play-limits-use` for 1.2 s). `reportResult` writes `flagsBlocked: true`
  from `boardFlagsBlocked`; `GAME_RECORD_SCHEMA` accepts only `true` or
  absent.
  `newGame` sets `boardDealtClosed` and skips `setupTrialBoard` /
  `setupPregenBoard` while closed, because those deal an opened board and
  start its clock; `renderPlayLimits` calls `newGame` once the limits
  reopen on a board dealt closed. `renderPlayLimits` (end of `newGame`,
  span begin/end, after the startup result restore, each broadcast, and a
  timer at `nextPlayLimitChange`) draws `#play-limits-use` (the first child
  of `#top-bar`, hidden while no limit is set, `.reached` in red; its parts
  come from `playLimitUsePart`) and `#play-limit-closed`, absolutely
  positioned over `#game-frame`. The link `#play-limits-btn` (fixed text
  "daily limits", never hidden) is static markup in `#top-bar` between the
  use and `#settings-btn` (2026-10-22; from 2026-10-14 it followed the use
  there too, and from 2026-10-20 to 2026-10-22 it was the first group of
  `#settings-row`).
- Settings page, `settings-page.js` "DAILY LIMITS": `#play-limit-table` is
  one CSS grid (rows `display: contents`) built by `renderPlayLimitTable`;
  `#play-limit-dialog` is a modal `<dialog>` drawn by
  `renderPlayLimitDialog` from `playLimitEdit` (`step` edit / confirm).
  `proposePlayLimit` validates, reads the store (`refreshPlayLimits`), and
  checks `playLimitChangeRefusal` against what it read (a reply for a
  dialog since closed or reopened is dropped: opening either editor clears
  the other's edit, and the close event clears both unless the dialog was
  opened again before it fired); `applyPlayLimit` checks it again
  inside `updatePlayLimitKinds`, against the stored limits and the day's
  stored spans (a board another tab stored without this page hearing of it
  still counts), persists, and broadcasts. Its outcome goes to the dialog
  only while that edit is still shown there (`playLimitEditShown`, which
  also checks `playLimitDialog.open`, since the close event that clears the
  edits comes after the dialog has closed): saved after the dialog was
  closed (and perhaps another opened), the change updates the table, and a
  refusal it met is said in `#settings-status` (`sayClosedLimitRefusal`)
  instead. The proposal replies check the same. Each submission is its own
  edit object, so of two Continues sent before either reply only the later
  one answers, and a second click on the confirm button while its change
  saves starts nothing (`applying`). `#settings-status` sits behind the
  modal dialog, so a proposal's read or a change's save that fails is also
  said in the dialog that sent it, if still shown: `readPlayLimitState` and
  `updatePlayLimitKinds` return their transaction, whose `abort` the
  proposal or change watches (`showPlayLimitOperationFailure`, in place,
  so nothing typed since is lost); the edit loses `applying` and can be
  sent again. Another read's failure (a background refresh) is the status
  line's alone and leaves the dialog and any save in flight untouched. A
  database closed for another tab's upgrade (`databaseClosedReason`, set
  in `storage.js`) is said in every draw of the dialog until reload
  (`playLimitDialogProblem`), and its buttons then start nothing. Esc closes
  only the dialog while it is open. The penalty line `#play-limit-penalty`
  (`renderPlayLimitPenaltyLine`, from `renderPlayLimitTable`) opens the same
  `<dialog>`, drawn by `renderPlayLimitPenaltyDialog` from
  `playLimitPenaltyEdit` (radio choices, then the confirm step);
  `proposePlayLimitPenalty` and `applyPlayLimitPenalty` check
  `playLimitPenaltyChangeRefusal` the same way.
- Tests: `tests/play-limits-test.js` (rules, clock changes in
  America/Los_Angeles, and the game hooks by source);
  `tests/play-limits-browser-check.js PLAYWRIGHT_CORE_DIR EXECUTABLE
  [SCREENSHOT_DIR]` runs the whole flow on 8099 across a game tab and a
  settings tab, including play and limits written with no message sent.
