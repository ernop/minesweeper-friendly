# Minesweeper problems: implementation

Spec: [docs/product/problems.md](../product/problems.md).

## Page

- `problems.html` loads `style.css` (base font, `#board` and `.cell` look,
  return-to-game dress), `problems.css`, then `board-icons.js`,
  `problems-core.js`, and `problems-page.js`. It loads neither `storage.js`
  nor the game's settings scripts.
- `board-icons.js`: the flag and mine styles and the glyph sizes (`flagSvg`,
  `setFlagSize`, `CLASSIC_FLAG`, `mineSvg`, `wrongFlagSvg`, `setMineSize`,
  `setNumberSize`, `OWN_SIZE_PERCENT`), shared with the game and settings
  pages (moved out of `settings-core.js`, which only hosted them). This page
  does not read the game's settings: it draws `mineSvg('classic')` and the
  `CLASSIC_FLAG` flag, and at load calls `setFlagSize` for that flag and
  `setMineSize` and `setNumberSize` with `OWN_SIZE_PERCENT`.
- `problems-core.js` (pure, no DOM, globals like `self-check-core.js`):
  - protocol constants `PROBLEM_PROTOCOL` (`problems-v2`, the one the page
    runs), `PROBLEM_RECORDED_PROTOCOLS` (what a stored attempt may carry),
    `PROBLEM_PREVIEW_MS`, `PROBLEM_TIMEOUT_MS`, `PROBLEM_ONSET_CELLS`,
    `PROBLEM_FOCUS_MARGIN`; `problemFocusBox(bank, problem)` gives the focus
    box in squares; set constants
    `PROBLEM_SET_SIZE`, `PROBLEM_SET_ONE_NUMBER`; `PROBLEM_CELL_SIZES`;
    `PROBLEM_LEVEL_MIN_MOVES`;
  - `readProblemBank` validates the bank and decodes each problem's hex square
    maps (`problemBits`, four squares per hex digit, most significant first)
    and adjacency once; `problemBoard` gives the board before the start square;
  - `problemActionTargets(board, kind, cell)`: the squares an open or a chord
    opens directly (shared by `applyProblemAction` and the missed-pattern
    judge);
  - `applyProblemAction(board, kind, cell)` returns `{ opened, mineHit,
    flagChanged }` with the game's rules (chain opening from zeros, chords only
    with exactly the number's flags); `problemSolved`; `answersProblem`;
  - `problemMovementSplit` (reaction, travel, hover), `summarizeAttempt`
    (replays an attempt's clicks), `problemProfile` (per class, grouped by the
    problem's class in the current bank), `levelThinkMs`, `pickProblemSet`,
    `describeProblemClass`;
  - `ladderLayout(values, heightPx, gapPx)`: exact positions on a time scale
    (fastest at the top, 8% padding), label positions pushed apart in order
    within the drawing, and ticks;
  - `validProblemAttempt(attempt, width, height)` (every action's square on
    the bank's board, which all its problems and positions share, since one
    off it would crash the replay), `problemAttemptsFile(attempts, pointingRuns,
    exportedAt)`, `readProblemAttemptsFile(json, width, height)`;
  - last-flag drill: `LAST_FLAG_PROTOCOL`, `LAST_FLAG_TIMEOUT_MS`,
    `LAST_FLAG_SET_SIZE`; `readProblemBank` decodes and validates
    `bank.lastFlag` into the problem shape (`freshSafe` = the number's safe
    squares, `freshMines` = its missing mine, `mineCell`, `number`) with
    `bank.lastFlagById`; `summarizeDrillAttempt`, `validDrillAttempt(attempt, width, height)`
    (dispatches on protocol to `validLastFlagAttempt`, with the same board
    bound, or
    `validMissedPatternAttempt`), `pickDrillSet` (both drills pick through
    `leastTriedFirst`);
  - missed-pattern drill: `MISSED_PATTERN_PROTOCOL`,
    `MISSED_PATTERN_TIMEOUT_MS`, `MISSED_PATTERN_SET_SIZE`,
    `MISSED_PATTERN_FAMILIES`, `MISSED_PATTERN_OUTCOMES` (adds `guessed`),
    `MISSED_PATTERN_BOARDS`; `missedPatternPositionProblem` (what is wrong
    with a position as `pattern-worker.js` builds it, or null: Standard size,
    id `endedAt-k`, the board's mine count, sorted square lists, safe squares
    covered and mine-free, proven mines mined, the game's move),
    `missedPatternBoard`, `missedPatternProven` (the covered squares
    `GuardianAngel.proveLevels` proves from the position alone, flags
    ignored; `safe` must equal its mine-free ones exactly, and every
    `patternMines` square must be among them, unflagged; about 0.25 ms per
    real position, 23 ms for all 95 on the 2026-12-12 history, so
    `problems.html` loads `guardian-angel.js` before `problems-core.js`),
    `judgeMissedPatternAction` (`solved`, `mine`, `guessed`, or null for a
    click that opens nothing), `replayMissedPatternAttempt` (null unless the
    outcome is the first decision and made by the last click, and every
    click is one the page records: a chord on an open square, an open on a
    covered one, a flag on an unflagged covered square, an unflag on a
    flag),
    `validMissedPatternAttempt` (also times: every press at or after time
    zero and after the click before it ended, no release before its press,
    a decided attempt ending at its deciding click, a timeout ending at
    exactly `startT + MISSED_PATTERN_TIMEOUT_MS` with every click before
    it, any other outcome before it and no earlier than its last click),
    `pickMissedPatternSet`, `missedPatternProfile`;
  - pointing test: `POINTING_PROTOCOL`, `POINTING_START`, `POINTING_MOVES`,
    `pointingTargets(width, height)`, `movementSplitAt(samples, startT,
    clickT, square)` (the same split from any start time),
    `summarizePointing(run, width, height)`, `pointingBySize(runs, width,
    height)` (rendered by the page's `pointingSizeComparison`),
    `validPointingRun`;
  - cluttered sub-board & mentation skill drills: `SKILL_DRILL_SET_SIZE` (`8`),
    `SKILL_DRILL_SPECS` (each lists its result `notes` kinds),
    `SKILL_DRILL_BY_ID`, the rule bounds `SKILL_DRILL_SPACE_BAIL_MS`,
    `SKILL_DRILL_CLICK_BAIL_MS`, `SKILL_DRILL_LATE_DEPARTURE_MS` and
    `SKILL_DRILL_DRIFT_RATIO`; `SKILL_DRILL_NOTES` (every result note's text
    and the value the page reserves it at: the rule's bound for a fast bail,
    an eyes-ahead departure and a straight path; the round's timeout for a
    late departure, which input handled before a delayed timeout can pass;
    else `SKILL_DRILL_RESERVED_DIGITS` integer digits for flag and no-op
    counts and the drifting path ratio), `skillDrillNote(kind, value)`,
    `skillDrillResultLine(passedRule, note)` and `skillDrillResultLines(spec)`
    (every line a round can show, numbers at their widest);
    `buildSkillDrillSet(bank, drillId, random)`, and
    `summarizeSkillDrillAttempt(bank, problem, attempt)` (rendered by
    `renderSkillDrillsHome`, `beginSkillDrill`, `finishSkillDrillAttempt`, and
    `renderSkillDrillResult` in `problems-page.js`, persisted under key
    `'skillDrills'` in `PREFERENCE_STORE`).
- `problems-page.js`:
  - opens IndexedDB `minesweeper-problems` version 3 (stores `attempts`,
    `pointingRuns`, `drillAttempts`, and `preferences`, keys `cellPx`,
    `gameCellPxSeen`, and `skillDrills`), reads the player's regular game
    board appearance, input controls, and `cellSize` from `minesweeper-friendly`
    (`BoardSettings.readExisting()`) when
    that database already exists on the origin (applying the saved visual look
    via `BoardUI.applyLook` / `BoardUI.paintCell`, honoring `leftClickFlags` /
    `actOnPress` / `ctrlChord` / `recoverEarlyMineMarkings` / `recoverEarlyChords` / `hoverStyle`, syncing `cellPx` whenever the
    game's `cellSize` changes, a save startup waits for so a failed one stops
    it, and exposing live resizing during play via
    `#problems-play-cell-size` and `applyLiveCellSize`), and fetches
    `problems-bank.json` together (both database opens past
    `PROBLEMS_OPEN_NOTICE_MS`, 10 s, show a close-other-tabs notice with a
    reload button, unless a failure is already shown, and restore the
    loading text once both settle); any failure (including a game database
    that exists but fails to open or read, or a blocked problem-database
    upgrade asking to close the other tabs of this site) shows in the status
    line with a reload button and throws (a blocked open that later unblocks
    aborts any pending upgrade and closes its handle). Both `onversionchange`
    and `onclose` (forced browser close on site-data clear or storage failure)
    record `problemDbClosedReason` and surface the reload button; every
    transaction goes through `openProblemTransaction`, and writes report
    through `onabort` (`showTransactionAbort`, commit-time failures included),
    so operations after close fail with that reason instead of a raw
    `InvalidStateError`. Startup reads resolve through `requestResult` on
    their own transaction's `oncomplete` and reject on its `onabort`, so a
    read whose transaction aborts after the request succeeded stops startup.
    `saveCellSize` shows the choice in both controls at once but sets
    `cellPx` and resizes a live board (`applyLiveCellSize`) only in
    `oncomplete`; on abort, or when the database has closed, it puts the
    controls back (`showCellSizeControls(cellPx)`).
    `loadMissedPositions` sets `missed.status` to `waiting` (a
    close-other-tabs notice with a reload button) while `readGameDatabase`
    is still open after `PROBLEMS_OPEN_NOTICE_MS`, and back to `loading`
    once it settles. `importAttempts` merges by `startedAt` inside one
    readwrite transaction (each item read by key, stored only when absent),
    so items another tab saved count as already here; `recordSkillDrillStat`
    applies one attempt to the stored `skillDrills` value in one
    transaction, keeping another tab's drills, and updates the page's copy
    once committed;
  - phases per problem: `waiting` → `preview` (cursor in the start square;
    `previewT` is that mousemove's `timeStamp`) → `running` → `done`.
    `previewFrame` runs every animation frame of the preview
    (`live.previewFrame`, cancelled by `cancelPreview` and `stopSet`): a
    frame where the latest mousemove's point (`cursorClient`) is not over
    the start square cancels the preview, since a scroll moving the square
    away from a still cursor, and back, sends no mousemove; the first frame
    at or after `previewT + PROBLEM_PREVIEW_MS` opens the square and its
    timestamp is `startT`. The pointer leaving the window sends no mousemove either (only
    `mouseout` and `mouseleave`), so the root element's `mouseleave`
    (`onPointerLeave`) clears `cursorClient` and cancels a preview;
  - positions come from `clientX`/`clientY` against the first square's
    rectangle read at each event (`gridPosition`), with the square size
    measured once per problem (`measureGrid`), so scrolling or the board
    moving cannot shift them; the square under the cursor is computed from
    the same numbers;
  - `squareInArea` places the ring and the focus box from square rectangles in
    the board area's coordinates (including its sideways scroll), so they sit
    exactly over the squares inside the board's bevel;
  - clicks: board `mousedown` (right press flags at once, or marks a chord
    gesture when the left button is down; left press starts a click and marks a
    gesture if the right button is down) and document `mouseup` (left release:
    chord after a gesture, otherwise open or chord);
  - `finishAttempt` builds and validates the record, `add`s it, and renders the
    result only after the transaction completes (`saveFinishedAttempt`, shared
    with `finishDrillAttempt` and `finishMissedPatternAttempt`): until then
    `live.saving` holds `nextProblem` back, and `stopSet` (Stop, Esc) sets
    `live.stopAfterSave` so the summary follows the commit, so no key
    pressed during the save opens a screen the save then replaces or
    files the attempt in another set; `visibilitychange` to hidden
    and window `blur` interrupt a running attempt and restart a preview;
  - `reportPlayStatistics` sends one play-statistics event on each saved
    attempt or run, from `finishAttempt`, `finishDrillAttempt`, and
    `finishPointing`, and `finishMissedPatternAttempt` (mode
    `missed-pattern-drill`) ([hosting](hosting.md#play-statistics-2026-10-11));
  - `renderLadder` draws a ladder from `ladderLayout` (band with ticks, dots,
    SVG leaders, labels); `levelEntries` supplies the levels with enough
    corpus moves and names the rest;
  - drills run through the set flow with `run.mode` / `live.mode` `drill`:
    `beginDrill`, `startDrillPosition` (the board appears in the next frame,
    time zero), `finishCurrent` (dispatches to `finishDrillAttempt` or
    `finishAttempt`), `renderDrillResult`, `renderDrillHome`; `act` records
    `gesture: true` on both-button chords; database version 3 adds the
    `drillAttempts` store;
  - the missed-pattern drill (`run.mode` / `live.mode` `missed-pattern`):
    `loadMissedPositions` (after the home renders) opens the game database
    with `readGameDatabase` (current version, never created: an aborted
    first upgrade means no database; a version below
    `OLDEST_GAME_DB_VERSION` is refused with the game page's reason, since
    its records use retired field names), starts `pattern-worker.js` with job
    `missed`, and keeps `missed` (`loading` with progress, `none`, `ready`
    with `positions`, `games`, `from`, `notReplayed`, or `error` via
    `missedFailed`, which renders a reload and throws for the error bar);
    every position is checked with `missedPatternPositionProblem`.
    `GAME_DB_NAME`, `GAME_RECORD_STORE`, `GAME_TRACE_STORE` and
    `OLDEST_GAME_DB_VERSION` repeat `storage.js`'s names and minimum
    (`tests/problems-game-db-test.js`).
    `beginMissedDrill`, `showProblem` (`missedPatternBoard`, a board of the
    position's size via `buildBoard(width, height)`, ring at
    `MISSED_RING_AT`, no focus box), `startDrillPosition` (time zero,
    `MISSED_PATTERN_TIMEOUT_MS`), `onBoardMouseDown` (in this mode drops a
    press stamped before `live.startT`), `actOnMissedPattern` (a click
    handled at or after the deadline, by `performance.now()` whatever its
    event time, ends the attempt instead; judges with
    `judgeMissedPatternAction` before applying; opens and chords keep
    `pressT`, the left press, from `live.leftDownT`),
    `finishMissedPatternAttempt` (into `drillAttempts`; any end at or after
    the deadline is a timeout at the deadline, and `Esc` still ends the
    set),
    `renderMissedPatternResult`, `renderMissedHome` (also after a backup
    import); `renderSummary` has a
    `missed-pattern` table. After the first home render the page scrolls to
    the card named by `location.hash` (Training-page links);
  - the play head: `#problems-play-count` and `#problems-play-instruction`
    each share a `.problems-play-slot` grid cell with an `aria-hidden`
    `.problems-play-sizer` (`visibility: hidden`, one span per line, all
    overlaid), so the slot is as tall and wide as its longest line and the
    board below never moves. `setPlayHeadReserve(counts, instructions)` fills
    both sizers: `showProblem` with the run's count at its last round and
    every instruction its mode shows (`PLAY_INSTRUCTIONS`, every
    `OUTCOME_TEXT`, or for a skill drill `spec.instruction`,
    `skillDrillResultLines(spec)` and `run.resultLines`, which
    `renderSkillDrillResult` appends each shown line to), and `beginPointing`
    with the pointing test's counts and instructions. The instruction uses
    `tabular-nums`, so a number reserved at its widest digit count covers every
    value with as many digits. Result screens focus Next with
    `preventScroll` (`focusNext`), so a short window does not scroll the board
    away when a round ends;
  - `boardShape` (set by `buildBoard`) sizes `measureGrid` and `squareAt`;
    the bank's problems, both bank drills, and the pointing test build the
    bank's `30x16`;
  - database version 2 adds the `pointingRuns` store; `beginPointing`,
    `showNextTarget` (draws a target in the next frame and stamps `shownT`),
    `onPointingMove`, `onPointingPress`, `finishPointing` (sets
    `pointing.saving` until the run's transaction completes; Esc, Enter
    and Done meanwhile set `pointing.homeAfterSave` or wait, so the commit
    alone shows the result or goes home), `renderPointingResult`,
    `renderPointingHome`, and `pointingLadders`
    (the bank's `travelByLevel` against the run's `byDistance`); the shared
    square size in `boardGrid` from `measureGrid` serves both flows, and
    `gridPosition` reads the board's rectangle at each event, so page or
    board-area scrolling and layout shifts never change the square under
    the cursor or the recorded positions.

## Bank

`problems-bank.json` (runtime file) is generated, never edited by hand:

```text
node analysis/skill-comparison/situations.js SITUATIONS.json CORPUS.jsonl SELF.jsonl
node analysis/skill-comparison/problems_bank.js SITUATIONS.json problems-bank.json BANK_ID CORPUS.jsonl
```

- Format `minesweeper-problems-bank` version 3 (version 2 added
  `travelByLevel`: each level's median in-game travel and move count by move
  length, for the pointing test; version 3 added `lastFlag`: drill positions
  with `id`, `videoId`, `sourceBvs`, hex square maps, `number`, `mine`, `safe`,
  `start`, `startAt`, and `originalMs`): `bankId`, `source`,
  `corpusGames`, board size, `levels` (3BV/s bands), `fluentMarginMs`,
  `classes` (keyed by family key, or `one`; `family`; `byLevel[level]` with
  `medianThinkMs`, `freshMoves`, and for families `fluentShare` and
  `judgedMoves`), and `problems` (`id` = replay id and move index, `classId`,
  `pattern` (the exact pair key, families only), `videoId`, `sourceBvs`, hex
  `mines`/`opened`/`flags`, `start`, `startAt`, `freshSafe`, `freshMines`,
  `original` with the first answer `{ cell, kind, ms, immediate, thinkMs,
  travelMs }` and `doneMs`).
- Selection: per class, moments the original player answered with the very
  next click come first, then faster games; one moment per game per class; the
  full solver (`GuardianAngel.proveFacts` with the search) must find exactly the
  two-number-strength answer set, or the moment is skipped.
- Level statistics come only from the saolei.wang corpus; the player's own
  games are never written into the public bank.
- The replay corpus stays outside the repository
  (`~/.cache/minesweeper-friendly/saolei`); see
  `analysis/skill-comparison/NOTES.md`.

## Tests

- `node tests/problems-core-test.js`: frozen protocol constants, bank decoding,
  every problem's answers re-proved with `guardian-angel.js` at two-number strength
  (safe after the new number, not provable before), click semantics on a hand
  board, answer crediting, the movement split, attempt summaries, profile
  grouping across banks, set picking, the ladder layout, class names,
  validation, backup files, and loud bank failures.
- `node tests/problems-core-test.js` also builds a missed-pattern position
  from `tests/pattern-finds-fixture.js` through `pattern-finds.js` and checks
  the deciding-click judge, attempt replay and validation (outcome equals the
  first decision, made by the last click; opens need `pressT`; every timing
  rule), a chord find after flags (on a later position of the same game,
  since every chord in the first opens an unproven square too), a chord
  guess, a wrong flag taken off a proven-safe square, an Expert-size copy
  of the position (`widePosition`), forged answer keys and proven mines
  rejected, dispatch with last-flag attempts, set picking, and the home
  profile.
- `node tests/problems-game-db-test.js`: the page's game-database names equal
  `storage.js`'s.
- `node tests/missed-pattern-browser-check.js PLAYWRIGHT_CORE_DIR CHROMIUM [SCREENSHOT_DIR]`
  on `http://127.0.0.1:8099/`: no game database (and none created), then the
  two fixture Beginner games seeded through `storage.js`: two positions, the
  game's board size, no focus box, a flag deciding nothing, a find, a guess,
  saved records with positions and press times, the answer key and game
  text, the summary, the home figures, the Expert-size copy played at
  480 squares, a click made before the deadline but handled after it
  recorded as a timeout, a backup export, clear, and import updating the home
  figures without a reload, and a `#problems-missed` link scrolling to the
  card.
- `node tests/problems-browser-check.js PLAYWRIGHT_CORE_DIR CHROMIUM [SCREENSHOT_DIR]`
  on `http://127.0.0.1:8099/`: the ring, the preview and its cancel (also
  when the board scrolls the start square away from a still cursor, and
  away and back, or the pointer leaves the window), the timed
  opening, solving, a mine, the 1.5 click, an interruption, Esc, saved records,
  profile and history, the square size preference, and the backup round trip;
  at 360, 420, 600, 700, 800, 900, 1000 and 1400 px it sets every count,
  instruction and result line each mode can show and checks the board never
  moves, and in a 600 px tall window at 360 and 420 px it plays a problem
  (resting, the start square opening, the result with Next below the window,
  the next problem) with the board fixed in the window and, at 360 px, a
  skill-drill round whose 40-digit flag count lengthens the head, which the
  next round keeps.
