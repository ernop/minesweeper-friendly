# Play modes — implementation notes

Spec: [docs/product/play-modes.md](../product/play-modes.md). Index: [AGENTS.md](../../AGENTS.md).

- Choosing a mode and size (split orthogonally 2026-12-01): `buildPlayModeSwitcher`
  (`game/play-modes.js`) fills `#play-mode-select` directly with every
  `PLAY_MODES` entry (`standard` labeled `"Normal"`). A mode change calls
  `chooseGame(settings.difficulty, playModeSelect.value)` and a size tab click
  calls `chooseGame(tab.dataset.difficulty, settings.playMode)` (GAME CHOICE
  section of `game/controls.js`, described in
  [board and layout](board-and-layout.md)). Preset sizes (`beginner`,
  `intermediate`, `expert`) pair freely with every `playMode`; `saveSettings`
  (`settings-core.js`) validates both fields independently without
  `presetModeAsCustom`. `syncModeOptionsVisibility` (`game/controls.js`) shows
  `#mode-options` only when `#custom-form` (`difficulty === 'custom'`),
  `#generator-play-controls` (playable non-default generator mode), or a mode
  progress span (`#trial-progress`, `#pregen-progress`, `#endgame-drill-info`)
  is visible. `#board-generator` lives in `#difficulty-tabs` and hides only when
  `!generatorAppliesToMode`. `Board lab` uses `#custom-form` only when
  `Custom` size is active, and `#board-lab-panel` holds any infeasible notice,
  the note, the generator's parameter sliders (`labSliderRow`),
  `"make new board"`, and `"play boards like this"` (returning to
  `lastPlayableMode`). In playable modes, `#board-lab-panel` opens for
  `settings.panels.generatorParams` (`#generator-tune-btn`) or infeasible notices.
- Play modes ([Play modes](../product/play-modes.md)): `settings.playMode` plus history
  key `WxH/M@id`. `solver.js` holds first-click-safe placement, the
  Angelic open (`angelicOpen(view, mines, squares, rng)`: clears the squares
  in order, redrawing with `GuardianAngel.drawLayout` whenever the next one
  is mined, and returns the layout and the first square it cannot clear;
  `revealCell` and `chord` apply that layout before any loss), misclick
  classification, and the cell
  classes the endgame drill asks for. The removed no-guess modes' ids and
  names stay in `REMOVED_PLAY_MODES` (`settings-core.js`):
  `RECORD_PLAY_MODE_IDS` validates a saved record's `playMode`, and
  `playModeLabel` names it. Their generator (`Solver.analyze` /
  `generate` / `tunnelPlacement`) and Proof-or-die's click rules were
  deleted; the verdicts for saved Proof-or-die games stay in
  `game/evaluation.js`. `trial.js`
  holds the 25×4 and 4×4 sessions, dihedral maps, identity grouping,
  and replay of opens/flags from stored traces for overlay charts
  (`replayProgress`, which as in live play takes neither half of a
  two-button chord as a flag or reveal, on `playedMines`: the trace's
  `finalBoard` layout, since Guardian Angel moves guessed mines; traces
  saved before 2026-09-21 have none and replay the presented layout, which
  stops at a first save as at a mine: `progressStopsAtSave` tells that stop,
  a mine hit the game survived (`playedOn` or a win), from a loss, and the
  review names each run it cuts short; a chord onto a mine opens nothing,
  as in live play); its
  running path and speed (`runningPath`, `runningSpeed`) add each
  sample's `sampleTravelPx`, and `statsOfAttempts` / `sessionSummary`
  take the page's 3BV/s function (`shownMeasurement(attempt,
  'bvPerSecond')` in game/trial-review.js), so the review reads the catalog.
  `setupTrialBoard` (game/play-modes.js) keeps `givenOpening` and the
  squares the opening left open (`openedAtStart`) on `trialPresentation`;
  `reportResult` stores `givenOpeningBv3 = DuringGame.bv3SolvedBy(...)` of
  those squares, and the restore path measures it for older records with
  `DuringGame.bv3SolvedAtStart` (the open squares of the trace's first
  decision position). `hadGivenOpening` and `solvedBv3Of` in game-data.js
  decide which games have one and what 3BV their measurements divide.
  `node tests/solver-test.js` and `node tests/trial-test.js`.
- Endgame drill mode ([Play modes](../product/play-modes.md)): `endgame.js` is the pure
  dealing module (`EndgameDrill` global / CommonJS, loaded with the other
  board modules; everything injected — rng, `BoardGenerators.place`,
  `Solver.classifyCells`). `deal` draws a seed, places a full board with
  the frozen generator, then rejection-samples border-flush remnant
  windows (sized from a covered-safe budget scaled by mine density):
  accept only 4–45 covered safe cells after opening-closure erosion,
  ≥1 mine in the window, ≥1 covered numbered safe cell, and pure-deduction
  finishability (iterated `classifyCells` with real flood semantics; a
  work-limit hit rejects). One rng stream drives placement and window
  search, so the accepted seed replays the whole presentation. Budget
  exhaustion throws. In `game/play-modes.js`, `setupEndgameDrill` (called from
  `newGame` like the pregen hook) applies the deal, marks the presented
  cells revealed, and leaves `gameState` 'ready' with mines placed — the
  existing reveal/flag ready-branches start the timer on first input (an
  accepted chord can never be first: it needs a flag, which already
  started the game). `drillCurrent` carries `remaining3BV` (stored as the
  record's `bv3`) and `safeLeft` for the `#endgame-drill-info` chrome.
  Drill records omit `zini`/`hzini`, `stnbOf` returns undefined for them,
  and `guessLedgerAppliesToMode` includes the mode. Dealing measured ~2 ms
  per expert deal. `node tests/endgame-drill-test.js` (known-answer
  remaining 3BV, closure, 50/50 rejection, full deals through the real
  stack on three sizes, seed-replay determinism).
- 3BV countdown mode (id `pregen-10-3bv-desc`; "Pregen 10" until
  2026-10-20, still "pregen" in the code): `pregen.js` provides pure 3BV scoring and descending
  seed ranking. The game page creates ten independently seeded candidates
  through the selected generator with `width - 1` (upper right) safe, deals
  each by regenerating its map from the ranked seed, and automatically opens
  that cell without adding a player click. The per-page batch is replaced
  after ten deals or when its board/generator key changes. `#pregen-charts`
  stays below the board during and after play: `Pregen.chartWins` scopes the
  current batch by `pregenBatch.startedAt` and the whole day by local midnight,
  then the existing `buildScatter` grammar renders 3BV → time once each scope
  has the normal two-win minimum. `Pregen.progressRows` feeds the adjacent
  run/3BV/time table from completed `pregenBatch.results` only — no live clock
  or active-board row. Its latest completed row keeps the `--this-game`
  `me` marker during the next game. This is deal order, so the percentage
  and podium treatments used for performance rankings do not apply.
  `node tests/pregen-test.js`.
- Coaching practice modes (`coach-no-waste`, `coach-strict-hybrid`,
  `coach-early-bail`, `coach-scan-shield`, `coach-full`): `coach.js` holds the
  pure engine (`Coach`: mode registry, `validCoachRecord`,
  `evaluateFlagPlacement`, `checkStrictFlagPlacement`,
  `hasNonAdjacentOpeningTarget`, `checkOpeningTrap`, `isExhaustiveHighNumber`,
  `findSkippedHighNumbers`, `evaluateChordEfficiency`, `analyzeBoardState`,
  `classifyPatternAt`, `checkScanShield`, plus `summarizePractice`,
  `summarizeTransfer`, `summarizeStateSamples`, `diagnoseRecommendation`).
  `game/coach.js` wires `#coach-bar` (including `#coach-penalty-select` and
  always-reserved `#coach-penalty-status`), zero-reflow inset-ring cell cues,
  non-spoiling off-frame (`setTimeout(..., 0)`) counting+overlap analysis for
  Early bail and blind spots (skipped entirely in live `coach-strict-hybrid` so
  it performs zero live solver proofs), synchronous visible-geometry
  `findSkippedHighNumbers` evaluation from `coachLastAnchors` (with `4–7`
  bounds, simultaneous-skip accounting, flag-prohibition exemption, and endgame
  precedence), flag interception (`coachInterceptFlag` for Flag cap and Strict
  hybrid's pure visible-geometry `maxChordOpens <= 1` refusal, clearing any
  pending recovered right press via `refusePendingRightPress` so zero phantom
  inputs are traced or counted), reveal interception (`coachInterceptReveal`
  for move-2 opening-trap blocking and Scan shield; releases traced as
  `*-refused`, no reveal, so saved traces stay replayable), discipline penalty
  tracking (`disciplinePenaltyMs`, keeping raw `timeMs` untouched and verified
  against charged counters in `validCoachRecord`), and `buildCoachRecap` with
  time-exact `coachJumpToMoment` replay buttons that also highlight saved
  target cells. Every gameplay hook fast-path returns immediately when
  `!coachActive()`, adding zero overhead to Standard play. `analyzeBoardState`
  lists a ready chord only when overlap proof (which includes counting) proves
  every square it opens safe; `evaluateFlagPlacement` sets `wrongFlag` only for
  a new flag proven safe and returns `overflaggedNumbers` with all their
  `conflictingFlags`; `summarizePractice` averages optional counters strictly
  over measured records (never diluting with absent legacy v1 fields);
  `summarizeTransfer` buckets coach days with `coachLocalDay` (`endedAt`
  shifted by the record's `utcOffsetMin`). `node tests/coach-test.js`;
  `node tests/coach-bail-test.js` runs `game/coach.js`'s Early bail timing,
  wrong-flag exclusion, and non-spoiling marks with stand-in analysis and
  timers.
- Mine-marking mode (`mine-marking`): `mineMarkingActive`
  (`game/play-modes.js`), `runMineMarkingAutoChords` (`game/play.js`, called
  from `revealCell` on newly revealed numbers and from `flagCell` in
  `game/controls.js` on adjacent revealed numbers before `recordActionEvaluation`
  and `checkWin`). Auto-opens mark contributing flags via `markChordFlagUsage`
  without incrementing `boardChangingClicks` or `chordClicks`, record
  `evidence.autoOpenedCount` (checked by `actionOpenedSquares` in
  `during-game.js`), and classify wrong-flag auto-open deaths via
  `chord-wrong-flag-outcome` / `isAutoChordDeath` (`game/evaluation.js`,
  `game/results.js`) as `'flag-wrong'`. `guardianAngelAppliesToMode` and
  `guessLedgerAppliesTo` include `mine-marking` for plain reveals.
  `node tests/mine-marking-test.js`.
- Co-op mode (`coop`) and main-page live rooms: authoritative room/board state lives in Node-only
  `coop-room.js` (`CoopRoomManager`, reusing `rng.js`, `generators.js`,
  `guardian-angel.js`, `solver.js`, and `pregen.js`; never added to
  `deploy/runtime-files.json`). `coop-server.js` serves `/api/coop/info` and RFC 6455 WebSocket `/api/coop/ws` (plus static runtime files unless `--api-only` is set) with zero npm
  dependencies, `Host` + `Origin` + `Sec-Fetch-Site` guards (`--public-host`, `--public-origin`, `--trust-proxy` for nginx reverse proxying on `https://minesweeper-friendly.fuseki.net/`), and per-IP/token-bucket rate limits. A message may span at most `MAX_WS_FRAGMENTS` (64) frames, since empty continuation frames add no bytes; a socket whose unsent bytes pass `limits.maxBufferedBytes` (1 MiB, about 20 of the largest room snapshot) is destroyed (`ws_closed code=send_backlog`), so a peer that stops reading cannot grow its queue; every refusal of a peer's frames logs `ws_closed code=<close code>`. A backlog cutoff only destroys the socket, and a socket error (logged `ws_socket_error`) only marks the connection closed; room cleanup (`onClose`) runs at the socket's close event, which follows both, after the broadcast whose write overflowed or failed. Admission limits (`maxClientsPerIp`, `maxTotalClients`) count `admitted` connections, whose sockets are still open, and a socket the peer never finishes closing is destroyed `limits.closeDeadlineMs` (5 s) after its close frame, so a peer that ignores closes cannot reconnect past them. A refused upgrade (`refuseUpgrade`: bad path, host, origin, too many connections, bad handshake) gets its own `error` listener, since the HTTP server removes its socket listeners before `upgrade` and a peer's reset would otherwise end the process (logged `refused_socket_error`), and its socket is destroyed once its reply is flushed (`finish`), waiting for no FIN from the peer, or at `limits.closeDeadlineMs` when the reply cannot flush (queued behind output the peer will not read; logged `refused_socket_deadline`), so refused sockets are never held beside the admitted ones the limits count. `validateGeneratorConfig` refuses generator parameters outside the schema (`BoardGenerators.validParamsBlock`; `letters` must be whole), because placement runs inside the message handler, where a string scale never ends the noise loop and a fractional letter count throws. Client logic
  lives in `game/coop.js` (`coopActive` in `game/play-modes.js`, hooks in
  `play.js`, `controls.js`, `results.js`, `layout.js`, and `main.js`).
  `coopStartOnPageReady()` probes `/api/coop/info` asynchronously via `setTimeout(..., 0)` after `game-booting` is removed (keeping solo startup and solo click latency at zero network overhead), renders `#coop-live-rooms` below `#top-stage`, and publishes `presence` at low-frequency transitions (`coopScheduleSoloPresence`). Tabs in the same browser coordinate solo presence over `BroadcastChannel` (`COOP_PRESENCE_CHANNEL`): the active/focused tab claims the slot with a `(ts, tabId)` total order (`coopClaimPresenceSlot`), background tabs withdraw theirs (`coopWithdrawSoloPresence`), `pagehide` posts `release` so another visible tab can take over, and `prefs` broadcasts keep `settings.coopStatus` and `settings.coopName` aligned across open tabs. `settings.coopStatus` (`'open' | 'observe' | 'private'`, migrating legacy `coopAllowJoin`) controls whether live solo boards publish `presence`; `#coop-solo-observers` inside `#coop-live-rooms` avoids shifting `#top-stage`. `observe` (or `?observe=CODE`) attaches read-only observers to either a co-op room (`selfRole: 'observer'`, guarded by `observer_read_only`) or a live solo entry (`observe-solo-state` / `observe-solo-update` with compact 1-char-per-cell `cellsState` validated against hidden-mine leaks in `validateSoloView`, plus throttled `solo-cursor` only while `observers.size > 0`). Joining or accepting a solo invite triggers `handoff-request` -> validated `handoff-state` (`createRoomFromHandoff`, which refuses a ready or playing board with every safe square open and requires `ownerStats` of exactly `HANDOFF_COUNTS` with `clicks` = reveals + chords + flags placed + flags removed, flags placed − removed = flags on the board, and reveals + chords ≤ opened squares + hit mines, plus an integer `guardianAngelCount` and a finite `elapsedMs`), promoting joiners to players and migrating remaining solo observers into `room.observers`; in active rooms `invite-observer` works from any player (even when `allowJoin` is off), `accept-invite` promotes observers reusing ID/name (the socket takes the seated player's id, which is a departed player's when the name returns), kicking a solo observer drops it from a pending handoff (`removeWaitingJoiner`), `decline-invite` notifies players without disturbing solo hosts, and `set-allow-join` / `kick` / `kick-observer` handle host privacy and moderation. `board.flagChangedSeq` holds each square's latest flag change; `applyFlag` refuses one made before it (`noop: 'stale-flag'`) and `applyChord` one made before any flag around the number changed (`noop: 'chord-unavailable'` with `staleFlags: true`, a reason every page already releases its held press for). In `coop-room.js`, mine hits check non-locked-out teammates: if at least one remains, `_handleMineHit` marks `board.exploded[m]` (satisfied by adjacent chords and passed via `view.knownMines` into `GuardianAngel` so exploded mines never move during redraws) and applies a `DEATH_LOCKOUT_MS` (`10000` ms) per-player lockout (`noop: 'locked-out'`, `newBoard` `locked_out`; kept in `board.lockouts` when the player leaves or is kicked, unlisted by `publicLockouts`, so `seatPlayer` resuming the id keeps it); otherwise (solo room or simultaneous wipe) the board finishes as `'lost'`.
  `coopIsLanHost()` + `coopDetectUrlJoin()` auto-enter `coop` when opened via a
  LAN IP (`?replay=` excluded) and arm a one-shot auto-join when exactly one
  room is open; loopback (`127.0.0.1`) and public origins stay in solo mode unless `?coop=`
  is present. Every `reveal`/`flag`/`chord` carries the `gameNumber` of the
  board it was made on (`invalid_game` without one; `other-game` no-op once a
  new board replaced it, so a late action never touches the next board);
  `applyReveal` guards simultaneous opening clicks (`seenSeq === 0` while
  `board.seq > 0` and `playing`) as `stale-start` no-ops; `applyFlag` takes
  explicit boolean `flagged` intent; `newBoard` guards duplicate restarts via
  `seenGameNumber`; `createRoomFromHandoff` takes the owner's opened count
  from the board and refuses a `won` snapshot without every safe square open
  or hit mines on anything but a loss, a `ready` one with elapsed time,
  Guardian Angel saves or opening clicks (flags before the first click stay
  allowed), a `playing` one with neither a click nor an open square, and an
  elapsed time over `MAX_HANDOFF_ELAPSED_MS` (a day; refused, not cut short); room Guardian Angel toggles live solely on server room
  state without mutating `settings.guardianAngel`. `computePlayer3BV` in `coop-room.js` credits each zero component (by earliest `revealedSeq`) and each isolated safe number only in `finishBoard` (so hidden zeros never leak mid-game), populates `summary.players` with per-player `bv3`/`bvs`/`efficiency`, accumulates per-player totals (preserving departed contributors) in `room.sessionPlayers` -> `sessionTotals` and the room's wins, losses, and summed game time in `room.sessionTeam` (every finished game; `room.history` keeps the last `MAX_HISTORY` = 200, so the `Session total` footer and `Open games` counts read `sessionTeam`), and `game/coop.js` renders live `Current game`, post-game per-player + `Session total`, and clickable `Room session` inspection (`coopInspectedGameNumber`). Verified by
  `tests/coop-room-test.js`, `tests/coop-server-test.js`, and
  `tests/coop-browser-check.js`. `seatPlayer` (used by `joinRoom` and
  `acceptInvite`) merges by name: an inactive `room.sessionPlayers` entry with
  the joining name hands over its id, `sessionStats` object, color when free,
  and its `board.departedParticipants` counts (removed from that map); the
  earliest such entry wins when several share the name. `sessionSeatRefusal`
  (`joinRoom`, `inviteObserver`, `acceptInvite`) refuses a name that resumes
  no departed player (`resumableHolder`) once `room.sessionPlayers` holds
  `MAX_SESSION_PLAYERS` (64), code `session_full`, which bounds the session
  rows and the board's `departedParticipants` that broadcasts carry. `coop-server.js` and `coop-room.js` are not
  part of the static deploy: a change to them reaches players only after
  `systemctl --user restart minesweeper-friendly.service` (PC; it serves this
  checkout) and `~/proj/fuseki4_ai/scripts/install_minesweeper_coop.sh`
  (tpbeta; copies the committed backend to root-owned `/srv/minesweeper-coop/`,
  restarts `minesweeper-friendly-coop.service`, and health-checks it; a plain
  restart there reloads the old copy). Both servers' `/api/coop/info` report
  `protocol` once updated. The page and the server name one
  `COOP_PROTOCOL_VERSION` (`game/coop.js`, `coop-server.js`; equal by
  `tests/coop-server-test.js`); raise it with any message change a page loaded
  earlier would mishandle. `/api/coop/info` reports it and the page sends it
  as `?protocol=` on `/api/coop/ws`. A matching connection gets `hello` first,
  and the page sends nothing (`coopSocketConnected` stays false) until it
  does. A socket the page did not close runs `handleDisconnect` once (error
  and close both fire): it sets `coopSocketFailure` (the lobby's
  `#coop-lobby-connection` notice with `Reconnect`, cleared by the next
  attempt), drops `coopPendingAction` and `coopPendingInvite`, and on a board
  sets `coopRejoinCode`, which makes `coopIsActivePlayer()` false until the
  rejoin's `room-state` or `observe-solo-state`; an `error` while it is set
  exits with `Could not rejoin`. Every leave goes through `coopSendLeave`,
  and `coopExitMode` sends one even with no room yet (the server's `leave`
  cancels a pending join, watch, or accepted invitation and always answers
  `left`, even over the command rate limit, where it still counts as a
  violation; protocol 3 marks servers that do, since a page relies on it);
  until that `left`, `COOP_MEMBERSHIP_MESSAGES` are dropped
  (`coopAwaitingLeft`). A page of another version gets a `protocol_mismatch` error (with the
  server's `protocol`) and stays connected, receiving the same error for every
  command and no room or `rooms` traffic, so a page loaded before the check
  keeps seeing the reason instead of "Disconnected"; pages of this version
  and of another one meet the connection limits separately (`countClients`),
  so such sockets never refuse a current page and both kinds stay bounded. On a mismatch from the
  info probe, a `protocol_mismatch` error, or a first message other than
  `hello` (a server older than the check), `coopEnterMismatch` drops the socket,
  queued intents, and any info reply still in flight (`coopInfoRequest`) and shows the reason with `Reload page` in the lobby
  (`mismatch` state, plus `Back to Normal`), on a room's status line, or in
  place of the main page's `Open games`, so either deploy order between page
  and server leaves a reload prompt, not a broken game. Co-op never persists across bare-URL reloads: `STORED_PLAY_MODE_IDS` (`settings-core.js`) excludes `'coop'`, `coopRememberSoloReturn` stores the solo board/mode choices in `settingsStorageOverlay` for every entry path (`coopEnterLobby`, `coopDetectUrlJoin`, main-page `Join`/`Observe`, and solo handoff) while `coopReturnToSoloOnLeave` decides whether leaving a room returns to solo play or to `#coop-lobby`, and `saveSettings` writes `settingsForStorage()` so scrolling (`flushViewPosition`) or changing Zoom/name/status in Co-op never leaks `playMode: 'coop'` or room dimensions into IndexedDB.
