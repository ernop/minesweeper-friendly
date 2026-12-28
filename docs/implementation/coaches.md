# AI Coaching Programs — Implementation & Plugin Contract

## Architecture

- **Root page (`coaches.html`):** Sits at repo root per `deploy/build-release.py`. Loads blocking `pages-redirect.js` and `page-errors.js` before stylesheets, then `coaches-storage.js` and `coaches-page.js`.
- **Static registry (`coaches/registry.js`):** ES module exporting `COACH_PROGRAMS`. Each entry names `{ id, title, model, date, version, datasetVersion, targetFocus, summary, entry, css, assets }` with explicit `?v=` tags.
- **Lazy program loading:** `coaches-page.js` imports `coaches/registry.js` and the selected program's `entry` via native `import()`, swaps its `<link>` stylesheet, and calls `mount(container, host)`. Programs never import each other and never touch live gameplay code.
- **Host API passed to `mount(container, host)`:**
  - `host.program` — registry metadata for the mounted program.
  - `host.recordEvent(input)` — validates via `buildCoachingEvent` (`coaches-storage.js`) and writes an immutable `schemaVersion: 1` event to `minesweeper-coaching`.
  - `host.listEvents(activityId?)` / `host.listAllEvents()` — reads saved coaching events.
  - `host.evaluateProgram(programSpec, options?)` — runs `coaches-worker.js` against both `minesweeper-friendly` (`30x16/99@standard`, read-only via `saved-games-read.js`) and `minesweeper-coaching`.
  - `host.getPreference(key, defaultValue)` / `host.setPreference(key, value)` — per-program UI preferences in `minesweeper-coaching`.
  - `host.onEventRecorded(fn)` — subscribes to new saved events; returns an unsubscribe function.
- **Cleanup contract:** `mount(container, host)` returns a `cleanup()` function that clears timers, removes window listeners, and unsubscribes from host events before another program mounts.

## IndexedDB & Archive Format

- **Database:** `minesweeper-coaching` (`COACHING_DB_VERSION = 1`), separate from the game database so study writes never contend with game saves.
- **Stores:**
  - `events` (`keyPath: 'id'`, 32-hex ID from `crypto.getRandomValues`): indexes `byStartedAt` (`startedAt`), `byProgramTime` (`[programId, startedAt]`), and `byProgramActivityTime` (`[programId, activityId, startedAt]`).
  - `preferences` (`keyPath: 'key'`).
- **Event record (`schemaVersion: 1`):** `{ id, schemaVersion, programId, programVersion, activityId, runId, kind, startedAt, endedAt, status, metrics, tags, detail }`, where `kind` is one of `run`, `rep`, `checkIn`, `experimentChange`, `study`.
- **Archive sync (`ARCHIVE_FORMAT_VERSION = 4`):** `archive-worker.js` opens `minesweeper-coaching` read-only with absent-DB abort before taking the folder lock and writes missing events to `coaching/YYYY/MM/<startedAt>-<id>.json.gz` (`format: 'minesweeper-coaching-event'`).

## Integrating Future Model Deliverables

Evaluated models in `minesweeper-coaching-eval` stay naive of this host. To integrate a finished run as Program #N:
1. Create `coaches/<YYYY-MM-DD>-<model-slug>/` with `program.js` (`export async function mount(container, host)`), `program.css` (scoped under a unique root class), and any program-local data/charts/drill modules using plain player words (`tests/player-words-test.js`).
2. Add one entry to `coaches/registry.js` with exact `?v=` tags and complete `assets` list.
3. Add those asset paths to `deploy/runtime-files.json` and run `python3 tests/hosting-release-test.py` plus the Node test suite (`tests/agent-docs-test.js`, `tests/player-words-test.js`, `tests/coaches-eval-core-test.js`, `tests/coaches-game-db-test.js`).
