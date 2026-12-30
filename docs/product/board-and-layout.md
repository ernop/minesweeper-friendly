# Board and layout

Product spec section; index: [PRODUCT.md](../../PRODUCT.md). Implementation notes: [docs/implementation/board-and-layout.md](../implementation/board-and-layout.md).

## Goals

- **Effortless, classic play:** give players an immediate, crisp classic-Windows Minesweeper surface with zero visual clutter and zero dependencies.
- **Flexible personal ergonomics:** let every player tune scale, iconography, legibility, and board placement so they can balance cursor travel, click precision, peripheral vision, and eyesight to play at their best.
- **Rock-steady spatial stability:** the board is the physical anchor of the page; controls, stats, replays, and overlays adapt around it and never shift it under the cursor.
- **Instant responsiveness:** play and board input must never wait on analytics, rendering, or storage.

---

## Board feel and visual customization

### Core look and mechanics
- **Classic readability:** tactile raised bevels, high-contrast chunky numbers in the classic color palette, red seven-segment LCD counters with clear digit separation, inline vector graphics, a calm dove status button (steady in play, olive branch on win, broken heart on loss), and a raised classic-cell SVG favicon (`favicon.svg`, blocky blue `M`) linked from every app page.
- **Standard mechanics and optional input modes:** first click never a mine, flood fill on zeros, flag placed/removed immediately on press over a covered square (with no action on release no matter where the pointer moves; when `recover early mine markings` is enabled, on by default, a classic right-press that lands early on an already-open square or the board border without a left press joining a 1.5-click and releases over an unmarked covered square marks that square on release), chording with press preview via left click or both buttons held together (so the 1.5-click works seamlessly; once both buttons are down, releasing only chords and never reveals; when `recover early chords` is enabled, on by default, a left-press that lands early on the board border — or, with `act on button down`, on a flag, zero, finished number, unsatisfied number, or covered square during a both-button chord — and releases over a satisfied revealed number still chords that number without ever opening a covered square; a button released outside the window, or while another window has focus, counts as released at the next mouse movement or press, so it never turns a later press into a chord or a later click into a no-op), and loss showing the hit square plus crossed-out wrong flags. Players can configure six personal input controls in Settings (`input` section): swapping buttons so left-click marks covered squares and chords numbers while right-click opens covered squares, acting immediately on button down for both opens and chords (disabling release-wait / drag-to-cancel across both button schemes), chording the square under the mouse pointer with `Ctrl`, recovering early mine markings on right-button release (`on` by default), recovering early chords on left-button release (`on` by default), and choosing a passive mouseover effect (`off` by default, or nine low-glare and classic pointer cues — soft shade, warm tint, corner brackets, inner frame, center cross, fade in, row & column guides, chord neighbors, or classic depress — independent of acting on button down).
- **Honest won state:** winning leaves the board exactly as the player finished it — unflagged mines stay covered and the mine counter reflects mines minus flags actually placed — so play history, markless wins, and flag efficiency remain truthful.
- **Frictionless restart:** clicking anywhere on the top status panel or pressing `Space` starts a new board immediately (except while typing in a text field or activating a button; a focused link never blocks `Space` or scrolls the page).

### Visual and ergonomic flexibility
Every visual preference saves automatically, travels with preference exports, and updates live previews in Settings so players see what each change does without guessing:

- **Board scale (Zoom):** let players scale cell size across a wide practical range to trade mouse movement distance and peripheral scan width against click target precision and visual comfort. Zoom resizes the board in place and keeps trace geometry accurate.
- **Effective display scale readout:** display the browser's live device pixel ratio (`pixel ratio`) beside the display controls so players can verify their actual rendered scale across monitors and browser zoom levels. Never label it `"browser zoom"`: browsers expose only the combined product of OS display scale and browser zoom, so `"browser zoom"` would falsely read `200%` on a 2x display.
- **Number display and sizing:** support classic digits alongside alternative count encodings (letters `A–H` or color-only dots, all sharing the classic color palette) and let players scale glyph size relative to the square so numbers stay effortless to read at any zoom.
- **Unmistakable flags:** reserve magenta exclusively for flags so they never collide visually with number colors, hit mines, wrong-flag crosses, or replay overlays. Let players tune flag style, relative size, and color strength so marks stand out cleanly at their preferred visual weight.
- **Clear mine iconography:** offer distinct, high-contrast mine styles (plus relative sizing) that remain legible on both normal revealed squares and red hit squares, matching the visual weight of the player's chosen numbers.
- **Fixed reference tools:** companion drill pages (`problems.html`, judgment tool) keep fixed classic defaults so cross-player or longitudinal measurements stay consistent.

---

## Startup readiness and responsiveness

- **No half-ready board:** conceal the board and restart chrome behind a space-reserving loading state until saved settings, history, and layout are restored, so the first visible frame accepts input immediately without shifting surrounding content. `Space` stays inactive during startup, and any loading failure is shown directly.
- **Play never waits on analysis:** evaluation, trend fitting, trace reconstruction, motion stats, rankings, charts, and board metrics run off the UI thread in workers. Finishing a game writes only that game (never rewriting full history), shows win/loss immediately, and fills in tables and charts progressively as worker replies arrive without blocking the next board.
- **Exact calculations, fast algorithms:** speed comes from better algorithms and worker isolation, never from approximating reported measurements or falling back to degraded paths. Motion stats pause computation completely while collapsed.
- **Guarded latency budgets:** maintain tight, per-machine regression budgets on startup, new game, clicks (within two display frames at most), game-end freezes, and full Expert result completion, checked as gameplay or result code changes so slowdowns are caught at the source.
- **Late input is said, wherever it comes from:** a player feels a delay in the mouse, its driver, the desktop, or the browser as the game lagging, and no check of the game's own code can see it. Every finished game judges how long its real presses and releases took to arrive; a late game says so in one line under the board, with the measured times and their limits. A game whose input came on time shows nothing.

---

## Navigation and progressive disclosure

- **Orthogonal size, mode, and generator controls, zero clutter for normal play:** four size links (`Beginner`, `Intermediate`, `Expert`, `Custom`) sit beside the flat play-mode dropdown (default `Normal`, bolded when an alternate mode is active) and the `Generator` dropdown (default `Default`, bolded when non-default, hidden in Trial modes). Size, mode, and generator change independently, and `Beginner`/`Intermediate`/`Expert` show zero extra setup rows above the board in `Normal`, `Angelic`, `Mine-marking`, or `Coach:*` modes with `Default` generation.
- **Conditional `#mode-options` row:** `Custom` dimensions (`#custom-form`), non-default generator play controls (`#generator-play-controls`: parameter summary, `tune`, and `preview solved`), and active mode progress readouts appear cleanly in a single row directly beneath the mode bar only when needed.
- **Clear role separation:**
  - **Top bar:** live play context (player state tags and popover editor, score-list access, live daily-limit usage once limits are configured, and entry to Daily limits and Settings).
  - **Page-foot settings row:** global per-session and display preferences (`session` window, Zoom, board `position`, pixel ratio, and local `configure results` dialog opener), cleanly grouped without mixing in per-mode options.
  - **Footer:** quiet links to companion pages (`self-check`, `training`, `problems`) and the hosted site.

---

## Board-first adaptive layout

- **Board placement first:** the board occupies the primary full-width top stage first, defaulting to centered. Players can position the board anywhere inside the viewport (via drag, arrow keys, sliders, or numeric offsets) to suit their posture, monitor, and dominant hand. Applied placement keeps fitting boards inside the viewport and clear of top controls without overwriting the player's preferred offset on smaller windows; a board wider than the stage overflows only to the right, where the page scrolls, and never moves left of its natural place, so every column stays in reach.
- **Adaptive post-game layout (two flanks, split flank, rail, and below-board):** the vital post-game signal — `Game data` (vertical `game summary perf` + `board traits` comparator, or `this game` on losses), `ranks won in session`, `live perf charts`, and `session` — adapts to the free space around the board without ever moving the board:
  - **Two flanks (`both`):** when both flanks hold at least `320 px` beside the board, `Game data` (or `this game` on losses) occupies the primary dock (`#game-sidebar`, right on centered boards) alone with full viewport height so its bottom never clips, while `ranks won in session` and `live perf charts` occupy the opposite flank (`#side-results`) with independent resize grips on both flanks; `session` sits in the `#under-board` corridor under replay controls when Expert/Intermediate leave a wide center column, or joins `#side-results` when that flank is at least `520 px` wide (e.g. centered Beginner at 1080p), or falls back to the overview row below.
  - **Split wide flank (`split`):** when the board is moved off-center so one flank holds at least `660 px`, that single flank splits into two side-by-side columns (`Game data` beside `ranks won in session` + `live perf charts`, both lifted beside the board when docked left).
  - **Single flank (`single`):** when one flank holds at least `320 px` (and `< 660 px`), `Game data` docks there while `ranks won in session` and `live perf charts` sit directly under the replay controls (or flow below if the board corridor is narrower than `320 px`).
  - **Narrow left rail (`rail`):** when neither flank fits `320 px` but the left flank holds at least `200 px` (e.g. centered Expert on `1440 px` screens), `ranks won in session` docks in a compact left rail beside the board so top session ranks stay visible above the fold, while `Game data` and `live perf charts` flow side by side below.
  - **Below board (`below`):** on narrower viewports, `ranks won in session` sits directly beneath the compact replay transport (at `<= 700 px` or when under-board is unavailable, everything flows full-width in order), followed by `Game data` and `live perf charts` below. Do not show a redundant `"Win beginner."` outcome banner in the dock (only High scores and Old game views carry a header line, since nothing else marks them as non-current views).
- **Stable anchor:** appearing or disappearing results, replay controls, hover cards, or lower sections never move the board; the scrollbar gutter is always reserved, and the top stage reserves room for both docked flanks, left rail overhang, and any Guardian Angel callout so lower sections and `#under-board` never collide with them.
- **Active-play chrome quieting (`quietWhilePlaying`, default on):** during active solo play (`gameState === 'playing'`), non-play navigation, setup, footer, and open-games chrome fade softly after a `4 s` grace delay so fast restarts never flicker, restoring immediately on hover, keyboard `:focus-visible`, open menus, restart, or game end with zero layout shift and zero click-blocking. Active-play indicators (`#play-limits-use`, `#archive-chip`, `#coach-bar`, `#mode-options`, `#coop-main-notice`) never dim.
- **Predictable post-game flow:**
  - **Compact replay transport** sits centered directly under the board once a game ends, following the board's offset and placing the five transport buttons, scrubber, and `show analysis` toggle on one compact row on wide boards (or a tight multi-row grid on narrow boards).
  - **After-board sections** stack cleanly at full page width in consistent order: after-game report (when enabled), overview row (holding whichever of `session`, `ranks won in session`, or loss `this game` is not mounted in the top stage), rankings, board traits (`This board`), performance and relationship chart grids, `Open games` (which stays directly under the board while ready/playing and drops below post-game results once results appear), motion stats, backup row, settings row, and footer — each with consistent typography, collapsible openers, and hover definitions that never reflow layout.
