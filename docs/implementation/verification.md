# Local tooling and verification

Index: [AGENTS.md](../../AGENTS.md).

## Origins and local servers

- **Player origin (`http://127.0.0.1:8018/`):** canonical local play origin, owned on PC by the enabled systemd user unit `minesweeper-friendly.service` (`systemd/minesweeper-friendly.service`, `Linger=yes`). Manage with `systemctl --user status/restart minesweeper-friendly.service` and `journalctl --user -u minesweeper-friendly.service`; never start a second manual server on `8018`, and never use `localhost:8018` (IndexedDB is origin-scoped).
  - Read-only verification on `8018` is permitted only when it persists nothing (`updateUserdata` and `storeGame` untouched). **Never scroll the player's live page on `8018`:** scrolling persists `settings.viewPosition` after `150 ms` (`flushViewPosition`). To screenshot the full page read-only, capture `document.documentElement.outerHTML`, strip `<script>` tags, prepend `<base href="http://127.0.0.1:8018/">`, and render in Playwright Chromium.
- **Test origin (`http://127.0.0.1:8099/`):** single permanent origin for anything writing storage (imports, played test games, settings changes, browser checks). Serve the repo root with:
  ```bash
  python3 -m http.server 8099 --bind 127.0.0.1
  ```
  Browser checks take the origin from `tests/test-origin.js` (`tests/test-origin-test.js` holds them to it):
  - A check either serves this checkout's files itself by request routing (`serveCheckout`), or first confirms that every runtime file and `tests/*.html` fixture the server sends matches this checkout byte for byte (`assertServesCheckout`). A server left running on another checkout fails it at once.
  - A check on a server also refuses every request off the test origin from each context it opens (`confineToTestOrigin`), navigations and worker requests included, and asserts none were refused. The exceptions are the timed checks (`latency`, `game-end-performance`), `promo-screenshots.js`, and the co-op check (servers on other ports).
  - A check's own routes match test-origin URLs only (`onTestOrigin`) and pass requests on with `route.fallback()`, so the refusal still sees them.
  - Every navigation goes through `gotoStored`, `reloadStored`, or, for one the page makes itself (a link, a button, a key), `navigateStored`. Each first waits until every settings save the page sent is stored (`settingsStored`, which writes nothing itself and also waits for a save that a settled save's callback sends, as an import clearing its draft does), however the change was made: a control, an import, or `updateSettings`. A check that fails a save on purpose leaves through `reloadAfterFailedSave`; `tests/stored-writes-browser-check.js` alone reloads during a save, on purpose.
  - Screenshots go only to a directory the run names, never to a fixed `/tmp` path.

## Standard Node & CI suites (~25 s total)

Run before every push (matches `.github/workflows/hosting.yml`):

```bash
python3 tests/hosting-release-test.py
for t in tests/*-test.js; do node "$t"; done
```

Quick syntax check: `for f in game/*.js; do node --check "$f"; done`.

Offline metric parity checks (`tests/metrics-*-parity.js`) compare in-page metrics against offline pipelines ([offline-analysis.md](offline-analysis.md)).

## Browser checks and speed rules

- **Run only checks covering the changed code** (~10 s each; running all takes `> 2 min`).
- **Never wait out a stall:** a command expected under 1 min still running at 2 min is stalled — stop it and diagnose before rerunning.
- **Machine Playwright & browser paths:**
  - `linux-pc`: Playwright `/home/ef/proj/voice-wei/node_modules/playwright-core`; Firefox (player's engine) `/home/ef/.cache/ms-playwright/firefox-1538/firefox/firefox` (also `firefox-1555`, which every check confined by `confineToTestOrigin` needs: Firefox 153 lets worker requests bypass routing, so the helper refuses it; checks using `page.route`, such as `tests/page-errors-browser-check.js`, need it too, since Playwright 1.64.1 sends routing fields firefox-1538 rejects); Chromium headless shell `/home/ef/.cache/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-linux64/chrome-headless-shell` (also `1248`; pass `--no-sandbox` under AppArmor userns restrictions); Chromium full `/home/ef/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome` (also `1248`).
  - `windows-laptop`: Playwright `C:\Users\ernes\AppData\Local\npm-cache\_npx\e41f203b7505f1fb\node_modules\playwright-core`; Firefox `%LOCALAPPDATA%\ms-playwright\firefox-1543\firefox\firefox.exe`.
  - `cloud-vm`: 2-vCPU Ubuntu 24.04 cloud agent VM; Playwright from `voice-wei/node_modules/playwright-core`; Firefox 157 `/opt/ms-playwright/firefox-1555/firefox/firefox` (~22 s latency run; all 16 metrics budgeted).

### Browser check entry points

- **Require `127.0.0.1:8099` server** (`node <check> <playwright-core> <chromium-exe> [SCREENSHOT_DIR]`; checks that take screenshots take them only into a directory given, and a failed one fails the check):
  - `tests/startup-browser-check.js`
  - `tests/trace-capture-browser-check.js`
  - `tests/board-time-profile-browser-check.js` (also runs `tests/session-placement-layout-test.html`)
  - `tests/rank-highlight-browser-check.js`
  - `tests/preferences-browser-check.js`
  - `tests/board-metrics-browser-check.js`
  - `tests/training-browser-check.js`
  - `tests/chord-buttons-browser-check.js`
  - `tests/angelic-browser-check.js PLAYWRIGHT_CORE_DIR chromium|firefox EXE` (Angelic saves and chords over wrong flags on three fixed seeds, so each run plays the same games; each chord death checked by a search over the raw numbers and mine total; a failure names its seed)
  - `tests/coach-browser-check.js`
  - `tests/during-game-browser-check.js`
  - `tests/play-limits-browser-check.js`
  - `tests/problems-browser-check.js`
  - `tests/analysis-isolation-browser-check.js`
  - `tests/game-end-performance-browser-check.js` (2,000-record fixture; poisons main-thread analytics)
- **Take engine argument (`node <check> <playwright-core> chromium|firefox <exe>`, require `8099`):**
  - `tests/page-errors-browser-check.js` — run in **both** `chromium` and `firefox` after changing `page-errors.js` (stacks differ by engine).
  - `tests/html-scripts-browser-check.js PLAYWRIGHT_CORE_DIR CHROMIUM FIREFOX` — after changing `tests/html-scripts.js` or `tests/html-scripts-sample.js`: both engines run exactly the sample's `running` list, which `tests/html-scripts-test.js` holds the reader to, and run what each separate page lists: `separatePages` (forms needing a page of their own, such as `<plaintext>`, which the reader must read the same way) and `unmodeled` (forms the reader refuses, which the node test requires it to throw on).
  - `tests/score-list-browser-check.js` (~5 s Chromium, ~7 s Firefox).
  - `tests/replay-moment-browser-check.js` (~15 s; optional 4th arg: screenshot directory) — after changing the replay's moment, frame, or counters: plays a seeded Beginner game with real mouse input and compares the live board at every hover and press with the replay at the same trace moment (squares, pressed squares, counters, face, clock, pointer square), then the analysis switch.
  - `tests/stored-writes-browser-check.js` (~10 s) — after changing how a page saves userdata or game records: two tabs on one profile change ratings, settings fields and panel members, trial steps, and play limits, and each keeps the other's writes; a stale tab's trial steps are refused, alone or two in a row; two overlapping imports add each game once and keep a game another tab stored; a settings save or trial step followed at once by a reload is kept. Run it in **both** `chromium` and `firefox` (Firefox once committed a refused claim when the transaction called `commit()`).
  - `tests/board-grid-browser-check.js` (~25 s) — after changing `board-grid.js`, the board's bevel, or cell sizes: launches the browser at device scales 0.25, 0.5, 1, 1.5 and 2 (Chromium `--force-device-scale-factor`, Firefox `layout.css.devPixelsPerPx`; an emulated `deviceScaleFactor` rounds the bevel to CSS pixels at every ratio, unlike real zoom), renders every cell size, and checks the grid found in `#board`'s rect against the drawn squares: with the recorded cell size always, and inferred (older traces) matching or refused, matching from 0.5 up; a game in play changes zoom through the zoom control and each traced layout must record its cell size and map to the drawn squares (run in both engines).
  - `tests/judging-views-browser-check.js` (~5 s) — after changing how a finished game's judgment reaches the page or what the worker holds for the result: holds the judgment back, opens High scores and then an old game during it, and checks each is drawn again with the judged win.
  - `tests/next-move-readout-browser-check.js` (~10 s) — after changing `next-move.js`, the mind-map worker's `next-move` job, or the replay readout: seeds the switch-cost fixture's traced games, plays an Intermediate and a Beginner game, and compares section 4 with `NextMove` in Node.
  - `tests/replay-restore-key-browser-check.js` (~10 s) — after changing how a saved game is restored or where its restored measurements are saved: wins a Coach No-waste game, deletes its ZiNi, chooses Normal, opens the game by its `?replay=` link, and checks the recomputed ZiNi is saved to that game's history and still there after a reload.
  - `tests/chart-help-touch-browser-check.js` (~3 s) — after changing `chartHelpButton` or the help tip: taps a help button with touch input (shown, then put away), then checks mouse hover and click and Tab and Enter.
- **Self-routed (no `8099` server needed in Chromium; route requests under exact `http://127.0.0.1:8099/`):**
  - `tests/self-check-browser-check.js`
  - `tests/switch-cost-browser-check.js` (optional 3rd arg: screenshot path)
  - `tests/trial-opening-browser-check.js`
  - `tests/late-input-browser-check.js` (~40 s) — after changing the late-input notice or what draws `#result-analysis`: plays Test trials in two tabs, the late games with right releases sent 30 ms late (Chromium's `Input.dispatchMouseEvent` timestamp), and checks the notice after an earlier game, none after a game on time, the last game's above the trial review, drawn again and after a reload, and none in a tab still showing its own late game when it takes a trial another tab finished without that game.
  - `tests/archive-browser-check.js`
  - *Note:* Playwright request routing does not intercept worker requests in Firefox 153 (`firefox-1538`); Firefox 157 (`firefox-1555`) routes them, so run Firefox worker checks with it.
- **Serves `8099` with `coop-server.js` (`node <check> <playwright-core> <exe> [chromium|firefox]`):**
  - `tests/coop-browser-check.js` — after changing co-op or board input: it starts `coop-server.js` on `8099` (and on ephemeral ports for the LAN and static-hosting cases), or uses a co-op server already there; it refuses a `8099` server without the co-op API, such as the static test server, which must be stopped first.
- **HTML fixtures:** each refuses to run on any origin but `8099`, and each stores test-origin data (preferences its controls change, the page's view position, a closed play span), so open them in a fresh profile:
  - `tests/session-placement-layout-test.html` (run inside `tests/board-time-profile-browser-check.js`; board-first layout, adaptive right/left/below dock, overview band, rankings opener, closed-table width lock, replay transport and playback; keeps fixed-height results box above the iframe so Firefox does not throttle off-screen iframe `requestAnimationFrame`).
  - `tests/scroll-position-test.html` (scroll retention across layout and motion-stats updates; each requested scroll must reach a position above 0).
  - `tests/metrics-updates-test.html` (the open motion stats section's DOM identity, idle work, and game lifecycle).

## Firefox latency check (`tests/latency-browser-check.js`)

Spec: [Startup readiness and responsiveness](../product/board-and-layout.md#startup-readiness-and-responsiveness).

```bash
node tests/latency-browser-check.js \
  /home/ef/proj/voice-wei/node_modules/playwright-core \
  firefox \
  /home/ef/.cache/ms-playwright/firefox-1538/firefox/firefox \
  [--record]
```

- Requires `127.0.0.1:8099` server and gitignored `tests/latency-machine.txt` (`linux-pc`, `windows-laptop`, or `cloud-vm`; exits immediately if missing). Takes ~15 s on `linux-pc` (~22 s on `cloud-vm`).
- Measures startup, new game, first click, 12 clicks, mine reveal, board-size switch to Expert, post-loss freeze (`10 ms` timer gaps over `2 s`), plus a full flagged Expert win (`229` clicks, 3BV `193`): `winClickWorkMs`, `winClickMs`, `afterWinFreezeMs`, and `expertWinResultsMs` (winning click until full results complete with no `aria-busy`, including worker tasks).
- **Blind to real input:** its clicks are made inside the browser, so the mouse, its driver, and the desktop add nothing to them. In December 2026 real releases came 13 ms late, at times 30, while every budget passed. Real games are judged in play: [Late input](board-and-layout.md#late-input-2026-12-23).
- **Strict pass thresholds (`tests/latency-budgets.json`, per machine):** budgets sit just above worst measured Firefox runs (tighten when faster; loosen only by recorded creator decision; only `expertWinResultsMs` may loosen while play/win-click/freeze stay tight).
  - Run unrecorded when finishing any change to gameplay, game end, storage, startup, or result layout.
  - Before pushing, commit code changes first, run with `--record` against `HEAD`, and commit the single appended `tests/latency-history.jsonl` line separately as `"Record latency for <commit>: ..."`.
  - Inspect history against budgets with `node tests/latency-history.js`.
  - `windows-laptop` currently lacks `expertWinResultsMs` / `winClick*` / `afterWinFreezeMs` budgets (prints measurements until three runs set them).
- `node tests/performance-benchmark.js <solver-baseline-rev>` compares exact outputs and median-of-three Node computation times: the trend-fit, streak and trace-restoration sections always against `7ca3198` (the commit before the refactor they measure; streaks compared under the current equal-streak order, trace restoration checked against the working tree's own full recompute since a567b18 changed Fitts values), the action-evidence section against the revision given (53555e7 or later, where the solver modules have their current names) (informational, not pass thresholds).

## Hosting and deploy checks

- Every push to `master` runs `.github/workflows/hosting.yml` and deploys to `https://minesweeper-friendly.fuseki.net/`. Confirm with `gh run list` / `gh run watch <id> --exit-status`, and optionally spot-check with `curl -sI https://minesweeper-friendly.fuseki.net/VERSION`.
- `tests/hosting-browser-check.js` asserts live response headers on `8099` (plain `http.server` lacks those headers; use a header-injecting local server matching `curl -sI https://minesweeper-friendly.fuseki.net/`).
- `python3 tests/hosting-http-check.py` tests the isolated nginx fixture against forbidden files and symlink probes ([hosting implementation](hosting.md)).

## Tolerance checks and NaN

`tests/tolerance-checks-test.js` asks the tests whether a NaN measurement would pass them. Every CI test (`tests/*-test.js`) first runs unchanged under a preload hook (given through `NODE_OPTIONS`, so it also covers child node processes) and must pass; the hook records each `tests/` `.js`/`.mjs`/`.cjs` file the run reads through `fs.readFileSync` (which is also how `require` and `import` load modules), `fs.readFile` or `fs.promises.readFile`, so helpers run with `vm` or in a child process count; reaching one by `open` or a stream, or importing one without it being read that way, is refused, since the check could not rewrite it. Then each `Math.abs` reference in those files (any spacing or comments around the dot, `?.`, calls and references such as `.map(Math.abs)`) is pointed in turn at a function that returns NaN and records that it was called, and every test reading the file runs again. A test that called it and still passed is blind there (`if (Math.abs(d) > tol) throw` is; `assert(Math.abs(d) > tol)` is not; write failure tests as `!(Math.abs(actual - want) <= tol)`), whatever the other tests do; a test that failed without calling it was broken by the rewrite (for example by reading its own source), and a run in which any node process was killed (at the 120 s timeout, by a signal, or by a test's own timeout on a child; the hook marks each process's start, and its exit once every exit handler has returned; a process whose exit handler throws gets no mark, since the throw may be caught by code that keeps running) is unchecked; both fail the check instead of counting as detections. Reaching `abs` another way (`.abs` off anything but `Math`, the string `"abs"`, destructuring `abs`, `with (Math)`) is refused. About 12 s on 32 cores; browser checks, scripts outside `*-test.js` that no test reads (such as `tests/metrics-biometrics-parity.js`) and the product code under test are not covered.

## Running `game/` scripts in Node harnesses

Load `game/` scripts in `index.html` order via `vm.runInThisContext` (not `eval` — `'use strict'` scopes `eval` declarations locally). `tests/game-source.js` exports `{ files, texts, source }` in exact load order, read through `tests/html-scripts.js` `activeScripts` (the `<script src>` elements in document order as the HTML tokenizer finds them: not in comments or bogus comments, script text, raw-text elements or `template` at any depth, nor a script left open at the end, nor anything after `<plaintext>`; attributes by the HTML tokenizer's attribute states, so a quote inside a name stays part of it; it throws on forms it does not model: `<!--` inside a script, `&` in a script attribute, scripts, raw-text elements, templates, `<plaintext>` or CDATA inside `<svg>`/`<math>`, and a foreign end tag that is not the innermost open one) and `runsAsClassicScript` (the standard's `type`/`language`/`nomodule` rules), which every test reading a page's scripts uses; it refuses a `game/` script not run as a deferred classic script.

- Required shims: `document` (`getElementById` memoized per id, `createElement`/`createElementNS`, `querySelector`/`querySelectorAll` returning 3 elements for LCD digits, `documentElement.style.setProperty`, `readyState` past `'loading'`), `localStorage` (DB v2 upgrade), `navigator.clipboard.writeText` (via `Object.defineProperty` on Node 22), `URL.createObjectURL`/`revokeObjectURL`, `performance.now`, `window.addEventListener`, and an async `indexedDB` shim (`onupgradeneeded` + `onsuccess` + `oncomplete` on microtask/timer). Load `storage.js`, `settings-core.js`, and `preferences-game.js` before `game/` scripts, then await a timer tick for `userdataReady` → `init()`.

## Mocking real history & retaking promo screenshots

- **Persistent Firefox profile mock on `8099`:** open `http://127.0.0.1:8099/` in a Playwright Firefox persistent profile under `/tmp`, call `importPreferences` (`viewPosition` zeroed) and `importHistory`, reload until counts match, and play one game. Only one Firefox process can hold a profile at once; **delete `<profile>/cache2` before each launch** because `http.server` sends no cache headers.
- **README & promo screenshots (~30 s, requires `8099` server + Pillow):**
  ```bash
  node tests/promo-screenshots.js \
    /home/ef/proj/voice-wei/node_modules/playwright-core \
    /home/ef/.cache/ms-playwright/firefox-1538/firefox/firefox \
    <history-export.json> <YYYY-MM-DD>
  ```
  Writes 7 PNGs into `promo/` under `<YYYY-MM-DD>` (shifting `Date` to 7 min after the export's last game, scripting a realistic 10–12 3BV Beginner win at `2.35` 3BV/s with `2` flags, and capturing 1920×1080 full layout, 2560×1440 hero, Game Data band/distributions/card, live perf charts, and relationship charts). After retaking, delete old date-stamped PNGs and update image paths and alt texts in [README.md](../../README.md) and [promo/PROMO.md](../../promo/PROMO.md).
