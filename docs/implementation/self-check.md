# Self-check: implementation

Spec: [docs/product/self-check.md](../product/self-check.md).

- `self-check.html` loads `style.css`, `storage.js`, `observation-context.js`,
  `archive.js`, `self-check-core.js`, and `self-check-page.js`, in that order.
  It does not load the game's settings or game-data scripts.
- `self-check-core.js` (pure, no DOM): `SLEEPINESS_SCALE`,
  `ALERTNESS_PROTOCOL` (10 stimuli), `VIGILANCE_INTERRUPTIONS`,
  `drawVigilanceIsiMs`, `scoreVigilance`, `routineBaseline` (up to
  `SELF_CHECK_BASELINE_COUNT` = 10
  earlier complete routine checks), `validSelfCheck` (with
  `vigilanceTimelineOrdered`: the run's monotonic times in the order the
  page makes them, each stimulus after the start and after the event that
  ended the one before, nothing after `endT`, and a complete run ending a
  feedback after its last stimulus ended; wall-clock `startedAt`/`endedAt`
  stay free to jump), and the backup format
  (`selfCheckFile`, `readSelfCheckFile`). It uses the validators from
  `observation-context.js`.
- `self-check-page.js` defines `storageFailure` and `userdataReady`, which
  `storage.js` calls. `userdataReady` reads the whole `selfChecks` store,
  validates each record, and renders the history.
  - Views (`SELF_CHECK_VIEWS`): home, checkin, instructions, test, and result.
    The body class `vigilance-running` hides the titlebar and heading.
  - Check-in: `beginSelfCheck(occasion)` stamps `startedAt` and the time zone;
    `selectSleepiness`; Continue validates the sleep hours, including
    `validity.badInput`.
  - Test: `startVigilance(startT)` uses the Begin click's `timeStamp`.
    `scheduleNextStimulus(anchorT, feedbackText)` draws each interval.
    `onVigilanceFrame(frameT)` is the only per-frame work: it records the frame
    interval, shows a due stimulus, updates the counter, and applies the
    timeout and the end (once the 10th stimulus's feedback has shown).
    `onVigilancePointerDown` (capture phase, button 0) records the response or
    early press; presses after the 10th stimulus is resolved are not recorded.
    `interruptVigilance(type, t)` handles Esc, `visibilitychange` to hidden,
    window `blur`, and `pagehide`.
  - `finishVigilance(status, endT)` builds the record, validates it (failure
    is a visible error), and `add`s it to the store. The result and history
    render only after the transaction completes, which also sends the
    status and duration as play statistics
    ([hosting](hosting.md#play-statistics-2026-10-11)).
  - `importSelfChecks` merges by `startedAt` in one transaction: each
    check is read by key and stored only when absent, so a check another
    tab saved counts as already present instead of aborting the import
    (no `tx.commit()`: the puts follow the reads). It checks
    `requireOpenDatabase` before opening the transaction so an import after
    another tab's upgrade reports through `storageFailure` with its reload
    button. An unreadable import file
    shows an inline message in `#self-check-transfer-status` so the player can
    choose the file again. `userdataReady` reads
    the checks on the transaction's completion; every failure
    (`storageFailure`) shows a reload button.
  - Archive (`archive.js`): `userdataReady` calls
    `loadArchive(renderSelfCheckArchive)`. `startVigilance` calls
    `suspendArchiveSync()`. The saved check's transaction completion calls
    `requestArchiveSync()` and then `releaseArchiveSync()`, so exactly one
    sync runs; a check that fails validation, or a save that aborts, also
    calls `releaseArchiveSync()` before failing. A check that ends after
    another tab's upgrade closed the connection (`databaseClosedReason`,
    `storage.js`) is reported not saved, and archive sync stays stopped:
    the page must reload, and a sync from it would ask for the replaced
    database version. An import also requests a sync.
- `storage.js`: database version 4 creates `SELF_CHECK_STORE` (`selfChecks`,
  keyPath `startedAt`). Every page's `storage.js` cache tag moved together,
  because a stale copy would request version 3 and fail against version 4.
- Game page context (same change): `observation-context.js` loads right after
  `storage.js`. `reportResult` spreads `observedTimeZone(endedAt)` into the
  record. `GAME_RECORD_SCHEMA` validates `timeZone` and `utcOffsetMin`.
  `beginTrace` captures `observedEnvironment()`, and `storedTraceOf` stores it as
  `environment`.

## Tests

- `node tests/self-check-core-test.js`: freezes the released constants and
  covers known-answer scoring (including the exact 100 ms and 355 ms
  boundaries), validation, the backup round trip, and the baseline window.
- `node tests/self-check-browser-check.js PLAYWRIGHT_CORE_DIR CHROMIUM`:
  - covers the version-3 to version-4 upgrade keeping existing userdata, the
    check-in, answered stimuli with plausible reactions, an early press, a
    stop, stored fields, history, cancel storing nothing, and the backup round
    trip into an emptied store;
  - a complete 10-counter test (about 30 s);
  - the released test's behavior on both saved runs (`assertReleasedTiming`),
    checked exactly against every animation frame the browser produced (an
    init script runs its own frame loop from before any page script, so a
    page that skipped frames is caught, and a ResizeObserver on a probe that
    changes width every frame reads the counter each frame paints, after all
    its frame callbacks and layout): each interval runs from the event that
    ended the one before (start, response, early press 300 ms after a response, a 30 s
    timeout) and its stimulus is the first frame once the drawn interval has
    passed and is painted (counter at 0) in that frame, its next frame the
    one after; a complete test ends on the first
    frame once its last feedback has shown; a right click or key press on a
    shown stimulus is neither a response nor an early press. Dropping the
    early press's rescheduling, anchoring intervals at the stimulus onset,
    anchoring a timeout at the frame that noticed it, asking for a frame only
    every 100 ms, or writing the counter only after the onset frame (in the
    next frame or from a timer) each fails it (the
    stopped run's 30 s timeout puts the check at about 80 s);
  - it serves the working tree through Playwright request routing under the
    exact origin `http://127.0.0.1:8099/` and aborts every other request, so
    it needs no server and cannot reach whatever listens on that port.
