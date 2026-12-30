# Runtime Companion Pages & Worker Inventory

Canonical inventory of companion pages, workers, and shared runtime assets outside `game/`. Kept here so `AGENTS.md` stays under its 18 KB startup budget (`tests/agent-docs-test.js`).

## Companion Pages

- **`settings.html` + `settings-page.js`:** loads `style.css`, `storage.js`, `archive.js`, `generators.js`, `game-data.js`, `during-game.js`, `board-icons.js`, `board-settings.js`, `board-ui.js`, `coach-sounds.js`, `settings-core.js`, `play-limits.js`, `fuseki-stats.js`.
- **`training.html` + `training-page.js`:** loads `style.css`, `training.css`, `storage.js`, `board-icons.js`, `board-settings.js`, `board-ui.js`, `problems-storage.js`, `fuseki-stats.js`; starts read-only workers `training-worker.js`, `mind-map-worker.js`, `switch-cost-worker.js`, `pattern-worker.js` in parallel.
- **`problems.html` + `problems-page.js`:** loads `style.css`, `problems.css`, `board-icons.js`, `board-settings.js`, `board-ui.js`, `guardian-angel.js`, `problems-core.js`, `problems-storage.js`, `problems-bank.json`, `fuseki-stats.js`; owns separate `minesweeper-problems` IndexedDB, reads saved board look/input preferences from `minesweeper-friendly` without creating it (`BoardSettings.readExisting`), and reads games through `pattern-worker.js`.
- **`coaches.html` + `coaches-page.js`:** loads `style.css`, `coaches.css`, `board-icons.js`, `board-settings.js`, `board-ui.js`, `coaches-storage.js`, `fuseki-stats.js`; reads saved board look/input preferences via `BoardSettings.readExisting()`, lazy-loads `coaches/registry.js` and per-program modules under `coaches/<program-id>/`, owns separate `minesweeper-coaching` IndexedDB, and runs read-only correlation evaluation in `coaches-worker.js` (`coaches-eval-core.js`).
- **`self-check.html` + `self-check-page.js`:** loads `style.css`, `storage.js`, `observation-context.js`, `archive.js`, `self-check-core.js`, `fuseki-stats.js`.
- **`guardian-angel-help.html` + `guardian-angel-help-page.js`:** playable interactive guide linked from `#site-footer` and subpage navigation; loads `style.css`, `guardian-angel-help.css`, `rng.js`, `guardian-angel.js`, `solver.js`, `odds.js`, `board-icons.js`, `board-settings.js`, `board-ui.js`, `fuseki-stats.js`; reads existing board look/input preferences via `BoardSettings.readExisting()` without loading `storage.js` or creating IndexedDB.

## Web Workers

- **`analysis-worker.js`** (`analysis-client.js`): imports `worker-version.js`, `trend-fit.js`, and shared model modules.
- **`board-metrics-worker.js`** (`board-metrics-ui.js`): computes board metrics off-thread.
- **`archive-worker.js`** (`archive.js`): imports `worker-version.js`, `saved-games-read.js`, `archive-format.js`, `problems-storage.js`, `coaches-storage.js`.
- **`training-worker.js`** (`training-page.js`): imports `worker-version.js`, `saved-games-read.js`, `training-core.js`.
- **`mind-map-worker.js`** (`training-page.js`, `game/replay-view.js`): imports `worker-version.js`, `saved-games-read.js`, `board-grid.js`, `mind-map.js`, `next-move.js`.
- **`switch-cost-worker.js`** (`training-page.js`): imports `worker-version.js`, `saved-games-read.js`, `board-grid.js`, `switch-cost.js`.
- **`pattern-worker.js`** (`training-page.js`, `problems-page.js`): imports `worker-version.js`, `saved-games-read.js`, `pattern-finds.js`, `board-grid.js`, `mind-map.js`, `next-move.js`.
- **`coaches-worker.js`** (`coaches-page.js`): imports `worker-version.js`, `saved-games-read.js`, `coaches-storage.js`, `coaches-eval-core.js`.
