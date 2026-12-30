# Personal settings — implementation notes

Spec: [docs/product/settings.md](../product/settings.md). Index: [AGENTS.md](../../AGENTS.md).

- Personal settings ([Personal settings](../product/settings.md)): the RAM `settings`
  object lives in `settings-core.js` (userdata 'settings', filled by each
  page's `userdataReady` via `settingsFrom`, which fills absent fields
  from `SETTINGS_SCHEMA` defaults). `SETTINGS_SCHEMA`, `SETTINGS_GROUPS`,
  `SHOWN_THINGS_*`, `RESULT_SECTION_GROUPS` (with `resultSectionSwitch`,
  `resultSectionShown`, `setResultSectionShown`), `REPORT_SCOPE_CHOICES`,
  `settingsFrom`, `saveSettings`, `cleanTransferredSettings`, and non-board
  preference choices/bounds live in `settings-core.js`, shared by both pages.
  The 14 board look/size/input field definitions (`cellSize`, `leftClickFlags`,
  `actOnPress`, `ctrlChord`, `recoverEarlyMineMarkings`, `recoverEarlyChords`, `hoverStyle`, `numberDisplay`, `numberSize`, `flagStyle`,
  `flagSize`, `flagIntensity`, `mineStyle`, `mineSize`), their choices/scales
  (`CELL_SIZE_CHOICES`, `HOVER_STYLE_CHOICES`, `NUMBER_DISPLAY_CHOICES`, `FLAG_STYLE_CHOICES`,
  `MINE_STYLE_CHOICES`, `*_SCALE`), `BoardSettings.fromStored`, and the
  non-creating readonly reader `BoardSettings.readExisting()` live once in
  `board-settings.js` (pulled into `SETTINGS_SCHEMA` via
  `BoardSettings.fieldSchema`). `MINE_STYLE_CHOICES` and `FLAG_STYLE_CHOICES`
  derive from `board-icons.js`, so pages and node tests load `board-icons.js`
  before `board-settings.js` (and `board-ui.js` for board rendering) before
  `settings-core.js`. Both load `generators.js` for the shared registry;
  its browser load does not require a solver unless actually placing boards.
  Every schema validator runs on either page. `settingsFrom` rejects malformed
  fields to defaults and clones object values; schema `migrate` handles older
  forms. A field flagged `independentMembers` (its members are separate
  choices) fills absent members from its default and keeps only members
  its default names (`knownMembers`; a field with an empty default, trial
  sections, keeps all). `saveSettings` normalizes the same flat object and
  writes only the fields that differ from `settingsSaved`, each as its own
  userdata entry, and of an `independentMembers` field only the differing
  members, each as its own entry
  ([storage implementation](storage-and-history.md)). `settingsSaved` holds
  the values of the last save sent (saves commit in the order sent, so
  overlapping saves end as the page shows); a failed save's paths go into
  `settingsUnsaved` (from `persistSettingsEntries`' `onFailed`), each with
  the number of the newest save that failed carrying it
  (`settingsSavesSent`), and the next save writes them whatever
  `settingsSaved` says; they stay marked until a save carrying them commits
  (sending one clears nothing, since it can fail too), and a save that
  commits clears only marks from saves sent before it: a newer save can fail
  at once (its transaction never opens) while an older one is in flight,
  whose commit stores the older value; loading
  writes only
  to split the older single settings entry. `cellSize` defaults to 28 and permits 16–96 px through
  the schema's choices. `initCellSizeControl` builds Zoom from those choices;
  `applyCellSize` updates CSS, selection, position, and trace geometry at load,
  change, and import without starting a game. The data-format card derives
  its setting/default/meaning table from the schema. `tests/settings-state-test.js`
  covers both-page validation, defaults, migration, cloning, and round trips;
  `tests/preferences-browser-check.js` covers real IndexedDB restoration,
  drafts, replay, scrolling, separate transfers, and existing tags on 8099.
  `preferences-game.js`, loaded before the game runtime, owns control bindings,
  restoration guards, and scroll/focus capture. The schema also owns board
  presets, drafts, path/overlay choices, disclosure state, and player tags.
  `loadSettings` splits the older single 'settings' entry, whole entries of
  `independentMembers` fields, and the former `userdata.states` record into
  field and member entries (`settings.playerStates`) using one atomic
  transaction (`moveLegacySettings`). `restorePreferredResult`
  reads a saved finished-board snapshot and trace, rebuilding its metric
  series from stored sample times; those are game data, never preferences.
  The controls themselves are `settings.html` +
  `settings-page.js` (2026-08-23; the in-page drawer is gone):
  `#settings-btn` on the game page is now a plain `<a>` to settings.html.
  The page (the demo world is gone; see [Personal settings](../product/settings.md)) has a slim
  `#settings-titlebar`, then fluid `#settings-layout`: top return link,
  page title + automatic-save note, `#settings-column`, and bottom return
  link. Esc navigates back too. `buildSettingsColumn` renders one
  `.settings-group` panel per `SETTINGS_GROUPS` entry (`section.id = groupId` for
  deep links such as `settings.html#coach-sounds`), marked
  `data-schema-group`, and inserts them before the static
  `#preferences-transfer` group inside `#settings-column`. Rebuilds remove
  only marked groups, so an import keeps the backup form and its focus.
  `#settings-column` is a CSS multi-column flow (`columns: 760px`) with
  unbroken groups. Each switch from
  `buildSettingRow` is one wide label with its name left, checkbox at the
  far right, and an optional schema `hint` in a dedicated middle column
  (`leftClickFlags`, `actOnPress`, `ctrlChord`, `recoverEarlyMineMarkings`, `recoverEarlyChords`, `guardianAngel`, `quietWhilePlaying`); `describe`
  remains the name's title tooltip.
  `buildChoiceRow` puts its radio group to the right of the setting name.
  A field listed in `CHOICE_PREVIEWS` (`hoverStyle`, `numberDisplay`, `flagStyle`,
  `mineStyle`) also shows each choice as `.cell` squares in a
  `.setting-choice-preview` grid (28 px for `hoverStyle`, 36 px for look styles) between the radio and the label:
  a live-hoverable board in play (`HOVER_STYLE_DEMO_BOARD`, applying each style through `BoardUI.applyHover`),
  the counts 1–8 through `BoardUI.paintCell`, or a demo board
  (`FLAG_STYLE_DEMO_BOARD` in play, `MINE_STYLE_DEMO_BOARD` lost; counts
  computed from their mines) drawn by `demoBoardCells` with the player's
  other choices. `renderBoardLook` applies `BoardUI.applyLook` and refills
  every preview after each build, choice change, and slider movement.
  Control `slider` (`coachSoundVolume`, `numberSize`, `flagSize`, `flagIntensity`, `mineSize`;
  schema `scale` = min, max,
  step, labelStep, unit, validated by `onScale`) renders through
  `buildSliderRow`: the value beside the name, a range input, and a notch
  and number scale positioned by `--at`, inset by half the thumb. `input`
  updates RAM and the demos; `change` saves (and previews `'easy-here'` for
  `coachSoundVolume`). For `coach-sounds`, `buildCoachSoundPreviewsRow`
  appends six `.coach-sound-preview-btn` buttons calling
  `CoachSounds.preview(cue.id, settings.coachSoundVolume)`. `COACH_SOUND_MODES`
  and `COACH_SOUND_VOLUME_SCALE` live in `settings-core.js` so Node test
  harnesses that vm-load `settings-core.js` without `coach-sounds.js` stay
  self-contained.
  `RESULT_SECTION_GROUPS` (`shownThings.*` and `collapseDuplicateCharts`,
  all schema `control: 'none'` since 2026-11-24 Option S1) now renders only
  on the game page in `<dialog id="results-config">` (`renderResultsConfig` /
  `openResultsConfig` in `game/results.js`), opened from the compact
  `configure` buttons beside `rankings` and `This board`, the
  `#results-config-btn` ("configure results") button in `#settings-row`, or
  any result section's right-click menu. `settings-page.js` renders only
  global settings (`control !== 'none'`: the `input` group — `leftClickFlags`,
  `actOnPress`, `ctrlChord`, `recoverEarlyMineMarkings`, `recoverEarlyChords`, `hoverStyle` — plus
  `guardianAngel`, `quietWhilePlaying`, `coachSounds`, `coachSoundVolume`,
  board look/sizes, and `reportScope`, alongside Daily limits, Preferences backup, and
  Archive). `tests/report-settings-test.js` checks that every result-section
  switch is in exactly one group and has schema `control: 'none'`;
  `tests/settings-one-place-test.js` enforces strict separation both ways —
  game-page code never writes any field shown on `settings.html` or renders
  `REPORT_SCOPE_CHOICES`, and `settings-page.js` never renders
  `RESULT_SECTION_GROUPS`, `SHOWN_THINGS_OPTIONS`, or `setResultSectionShown`.
  Shared explicit right-click menus live in `openContextMenu` /
  `closeContextMenu` (`game/charts.js`), mounting inside `event.target.closest('dialog') || document.body`
  so modal `<dialog>` inertness never blocks clicks or focus, and bypassing
  when `event.shiftKey` is held. Right-click → hide/remove is wired on Game
  Data band/distribution rows and switch cost (`game/game-data-chart.js`),
  live perf chart legend entries and title (`game/during-game-chart.js`),
  full score-list optional column headers (`game/score-list.js`), and lower
  result tables, charts, backfill box, and section headings (`game/results.js`,
  `game/rankings.js`, `game/result-ranks.js`, `game/charts.js`,
  `board-metrics-ui.js`). A change just saves; the static note beside the
  page title explains the absent save button. No hover behavior at all — no
  hover-injected or hover-swapped text, ever (two note mechanisms were
  removed for this on 2026-08-23), and no hover-only hide chips (`#region-hide-chip`
  retired 2026-08-23).
  `numberDisplay` (digits / letters / dots, drawn through `BoardUI.paintCell`)
  repaints in place on settings import (`repaintRevealedCells`). The raw
  scatter block is gated by
  shownThings.relationshipCharts since 2026-08-23. Preferences transfer as
  a separate plain JSON object through `exportPreferences`,
  `preferencesFromText` (validation, which throws on any invalid or unknown
  field), and `importPreferences(source, onSettled)` on the Settings page;
  `saveSettingsFields`' `onSettled(stored)` runs as its save settles (just
  before a failure's `storageFailure`) or, with nothing new to write, as the
  newest save in flight settles (`newestSettingsSave`); `stored` is true only
  when `settingsUnsaved` is then empty, since an earlier failed save may have
  carried a value this one left out. In `initPreferencesTransfer` ownership
  (`importsStarted`) is assigned at submit or file selection (after
  `requireOpenDatabase`), so an older file read that resolves or rejects after
  a newer import started does nothing, and a delayed rejection or completion
  after `databaseClosedReason !== null` leaves the reload notice intact. Only
  the newest import (while the database stays open) acts on `true`: it clears
  the box and the draft, each only while it still holds the imported text, and
  shows `Preferences imported.`. `importHistory` ignores
  old embedded settings.
  `reportScopeFromStored` maps the retired `shownThings.endVerdict` /
  `reportCategories` forms to the nearest tier; explicit modern
  `reportScope` always wins. `gameDataMetricsFromStored` merges the retired
  `gameDataLifetimeMetrics` / `gameDataSessionMetrics` selections into
  `gameDataMetrics` (shown in either stays shown); a stored
  `gameDataMetrics` always wins. It and `duringGameRowsFromStored` rename
  the measurement ids of 2026-10-26 (`RENAMED_MEASUREMENT_IDS`,
  `withCurrentMeasurementIds`; [measurement catalog](measurement-catalog.md)). Retired
  `panels` members (`replay`, `reviewOptions`, `gameDetails`) stay stored
  but never reach RAM (`knownMembers`). `difficulty` and `playMode` are
  independent preferences (decoupled 2026-12-01; previously `saveSettings`
  restricted preset difficulties to `standard` via `presetModeAsCustom`). `STORED_PLAY_MODE_IDS` excludes `'coop'`, so `settingsFrom` normalizes any legacy stored `playMode: 'coop'` to `'standard'` and `preferencesFromText` rejects it on import; while a Co-op session is active in RAM, `settingsStorageOverlay` holds the underlying solo `playMode`, `difficulty`, `customBoard`, `customBoardDraft`, `boardGenerator`, and `boardGeneratorParams` so `saveSettings` and `exportPreferences` persist unrelated edits (`cellSize`, `coopName`, `coopStatus`, `viewPosition`, etc.) without overwriting stored solo board/mode choices.
  `guardianAngel` is frozen into `guardianAngelEnabledForGame` at first reveal —
  a change on the settings page applies from the next game (the old
  drawer's mid-game lock UI retired with the drawer).
  `collapseDuplicateCharts` gates the progressive-disclosure dedupe in
  `renderRanks` ("lifetime" is exempt: always shown, and identical
  windows collapse into it).

- Saved-board restoration separates interactive setup from statistics.
  `restorePreferredResult` loads the board/trace and restores replay controls,
  while `restoredAnalysisReady` reconstructs metrics and reports in workers.
  `init` asks `savedResultToShow()` first and calls `newGame(false)` when a
  saved game will take the board's place, so no opened board is dealt
  under it (2026-11-07); before that first board no generator is frozen,
  so the lookup's key uses `activeGenerator()`. `savedResultToShow`
  returns `{ record, key }` with the key of the history holding the game
  (a `?replay=` link finds it in any mode's), and `showSavedGame(record,
  key, ...)` (shared with the old games of the full score lists) draws
  the stored finished board and its result and saves restored
  measurements to that history, not the chosen mode's
  (`tests/replay-restore-key-browser-check.js`). `resultView` is `'game'`, `'scores'`, or
  `'review'` (an old game, with `reviewList` naming the full list it came
  from); `scoreListColumns` and `scoreListSort` are the full lists' column
  choice and sort ([rankings notes](rankings.md)).
  `initGamePreferences` releases startup after control layout; it applies saved
  scroll/focus again after report completion only until the first pointer,
  key, wheel, or touch input. A late reply never pulls the player back after
  restarting or navigating the current view.
