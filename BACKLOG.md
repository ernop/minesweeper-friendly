# Unbuilt work

Single list of unbuilt ideas, open design decisions, and pending
Step-2 cleanups. Shipped behavior lives in `docs/product/` (indexed by
[PRODUCT.md](PRODUCT.md)); do not keep shipped recaps here.

Status labels: **creator** = requested by the creator; **mapped** = proposed
or derived from research/analysis, not requested as a build; **found** =
discovered bug or gap awaiting action.

---

## Training, coaching, and mind-map

- **creator** — **Calibrate `mentation-v2` from ground-truth replay inspector
  feedback:** once the player labels `20–40` episodes across real games in
  `#training-inspector` and exports `mentation-feedback.json`, audit every
  `Partly right` and `Wrong` case, refine `mind-map.js` thresholds and claim
  rules under `MODEL_VERSION = 'mentation-v2'`, and verify accuracy gains on the
  labeled ground-truth set.
- **creator** — **Deeper mind-map shape mining & decision-order refinement:**
  automatically cluster recurring multi-clue shapes beyond the 24-technique
  catalog, reconstruct full board area-visitation order, and track pooled
  `Beg + Int + Exp` technique latencies longitudinally over time.
- **creator** — **Sub-board skill drill ARTS adaptive sequencing + 100-game
  Intermediate transfer tracking:** extend the 6 cluttered sub-board and
  mentation drills on `problems.html` ([reference/mentation-model-2026-11-26.md](reference/mentation-model-2026-11-26.md))
  with blocked-to-interleaved ARTS response-time scheduling, multi-orientation
  board symmetries, and automated before/after `Fresh Local P2P` latency & skip
  checks across `100` Intermediate games in `mind-map.js`.
- **creator** — **Shield mode `+20 s` discipline penalty & exhaustive `4/5/6/7`
  rule:** keep death protection in `Coach: Scan shield`, add a configurable
  time penalty (default `+20 s`) when skipping a ready `4/5/6/7`, jumping past
  easy local counting moves, guessing past a proven-safe square, or placing
  pointless flags with `<= 5` safe squares left.
- **creator** — **Slow-pattern Early Bail (no target-cell hints):** replace
  target-cell highlighting in `Coach: Early bail` with a non-spoiling nudge
  when lingering on a `bail first` shape (`>= 450 ms`) while counting moves
  wait elsewhere.
- **creator** — **No-Mark sharpening experiment protocol:** run alternating
  tagged blocks (`15–20 min` Intermediate no-mark warmup via `Coach: No-waste`
  `Flag cap = 0` vs standard warmup) and score Expert 3BV/s, IOE, and late
  conversion on `training.html` (`N = 2` historical long blocks, both positive).
- **mapped** — **Coach follow-ons:** export captured `>= 450 ms` overlap
  bookmarks into rotated/mirrored flashcards on `problems.html`; optional
  session/tilt guardrails (post-`> 15 s` loss reset prompt, `60–75 min`
  fatigue reminder); calibrate detectors once `>= 10` post-coach Standard
  Expert wins accumulate.
- **creator** — **Training & problems plan-v2 follow-ons:**
  - Counterfactual replay gap ranking (replace one component at a time with
    faster-level values); add board difficulty (3BV, openings) and per-class
    player effects to the corpus comparison model.
  - Own-game drills on `problems.html`: premature-chord last-flag positions,
    wrong-flag check-before-chording positions from losses, long-pause
    recognize-and-click positions, and mid-game deduction-only sprints.
  - `problems.html` upgrades: worker-run exact judgement on off-answer clicks,
    gap-weighted spaced scheduling, mine-answer and straight-edge classes, and
    archive sync initiated directly from `problems.html`.
  - Training page additions: Intermediate warm-up stats beside Expert,
    board-adjusted weekly pace and statistical plateau detection, stage-target
    review after Stage 1, backfill of pre-`firstRevealIndex` opening starts.
- **mapped** — **Keyboard keys as mouse buttons:** separate clicking from
  aiming as an alternating-block experiment.

---

## Play modes, solver, generators, and replay

- **creator (top priority for research)** — **Read the player's mind from
  the game-identical replay:** built on the replay that now looks like the
  game at every moment ([docs/product/replay.md](docs/product/replay.md)),
  characterize what is going on in the player's mind (which patterns they
  know, how well they know them) and, after that, how they are feeling.
  First study done ([reference/pattern-knowledge-2026-12-12.md](reference/pattern-knowledge-2026-12-12.md)):
  the named overlap shapes are known (about 90% found when nothing easier
  is on the board), multi-clue shapes and the mine count are weaker (82%,
  75%). The misses that cost games cluster at known shapes: releases at
  the edge facing the proven square run 3.4x the player's normal spread,
  and guesses near the pattern are as fast as finds. Drags off the proven
  square (pressed on it, released on the guess: a slip or a change of
  mind) are few: 46 guesses, 7 lost games. A follow-up (section 6,
  `pattern_misses.py`) splits off play before the first opening (502
  misses, 139 lost games). One opening click holds 242 misses and 49 lost
  games: `(2,0)` at move 4 while the 1-1 had proven `(2,1)` safe (231 and
  46 of them via the exact sequence `(0,0)->(0,1)->(0,2)->(1,2)->(2,0)`);
  on an open board the 1-1 is found 95.1% of the time. For edge guesses
  pressed on the guess, the straight line from the pointer 100 ms before
  the press crosses the proven-safe square far more often than for finds
  selected by the same release band (73.8% against 21.3% after the first
  opening; the band does not balance position within it). That fits an
  aim at the square carried past it, not stopping short; which square the
  player meant is untested, and playing that square next is no evidence
  (those finds do it at a similar rate). No day-level association of
  finding patterns was detected (unlike pace), nor a warm-up, fatigue, or
  tilt effect (report section 5; not proof of absence).
  Ernest chose (2026-12-14, Overseer decision 7) both a Training-page
  measure and a drill, the measure first. The Training page's **Patterns
  you find** section now shows each pattern's find rate, time, and games
  lost, with the latest 1,000 games against earlier ones
  ([docs/product/training.md](docs/product/training.md)), and
  `problems.html` has the missed-pattern drill built from the player's
  own positions where a 1-1 or a 1-2 was the only way forward and was
  missed ([docs/product/problems.md](docs/product/problems.md)). Open:
  whether drilling lowers in-game misses (the Patterns section's latest
  window against earlier games, once enough games follow the first
  drills); and whether to put the pattern class in the timing model
  (small held-out gain).
  An exploratory internal-state harness (`analysis/state_drift/internal_state.py`:
  carryover timescales, signal structure, within-game readability, and
  changes after stalls, guesses, detours, and no-op clicks) found that
  signals correlate within sessions and hardly across them
  (`reference/internal-state-2026-12-13.md`), partly across board sizes. A
  held-out session-pace test (`reference/session-pace-2026-12-13.md`) found
  that pooling board sizes lowers error nowhere decisively and does worse than
  same-size session pace on 4 of 12 contrasts; the Intermediate same-size
  time-left hypothesis is tracked under Lifelong self-measurement below.
  Guesses against counting reveals that opened as many squares
  (`reference/matched-events-2026-12-13.md`): from the move before a reveal
  guess to the move after it, tempo still slows and top-1 falls more, and
  over half the survived guesses are unproven flags. Matched also on the
  proven moves the next position offers
  (`reference/proven-moves-2026-12-13.md`), no slowdown is established and
  top-1 still falls about 22 points more; matched also on how many
  candidates the guess just proved (`reference/new-candidates-2026-12-13.md`),
  it still falls `15.6` points more. Told whether the previous move was a
  guess, the next-move model gains no established held-out top-1 after
  guesses (`reference/prev-guess-2026-12-13.md`); on the matched moves the
  top-1 fall comes from the move before the guess, predicted `22.9` points
  more often than before a counting reveal, while the move after is
  predicted `7.3` points more often (`reference/guess-levels-2026-12-13.md`).
  With nested cross-fitting, an index of the five core signals from a
  session's first game gains no established held-out accuracy over its move
  tempo alone; with three first games (a secondary comparison) its held-out
  error was higher (`reference/replay-index-2026-12-13.md`). Open: a shrunken or fixed-weight
  index, and targets other than the rest of the session's move tempo.
  Connected work areas and board position in the next-move model raise
  held-out top-1 by `+0.16 [+0.05, +0.26]` points, mostly from board
  position, on held-out games already used (exploratory); forced jumps gain
  nothing, and optional jumps stay near 5%
  (`reference/jump-area-2026-12-14.md`). Open: a confirming test of the
  board-position prior on games finished after 2026-12-14, with the design
  fixed first, and a model of when the player makes an optional jump.
  Facts about the previous move and the nearby and far work, tied to jump
  candidates, together predict whether the player makes an optional jump
  (held-out log-loss `-0.0122 [-0.0135, -0.0109]` nats per move, ROC-AUC
  0.776 to 0.803, on held-out games already used: exploratory; the nearby
  and far work alone `-0.0113`); optional-jump top-1 rises
  from 4.36% to 6.29% (`reference/optional-jumps-2026-12-14.md`). Open: a
  confirming test of this jump gate on games finished after 2026-12-14,
  with the design fixed first.
  Once the jump is known, its square is ranked first among the jump
  candidates about half the time; 31 landing facts lower held-out
  log-loss by `-0.0101 [-0.0111, -0.0090]` nats per move above the jump
  gate (two thirds in where the jump lands), a model fit on jumps alone
  adds 2 to 3 points of landing top-1, and forced jumps gain about 2 points
  of top-1 (exploratory; `reference/jump-landing-2026-12-14.md`).
  Of the optional jumps the model misses, the landing was right in 2,801
  and wrong in 3,218.
  A complete two-stage model (whether to jump, then which local move or
  which jump candidate, each fit on its own moves) lowers held-out
  log-loss over all scorable moves by `-0.0139 [-0.0154, -0.0126]` nats
  per move and raises top-1 by `+0.45` points over the best single model
  (exploratory; `reference/two-stage-jumps-2026-12-14.md`). The gain comes
  from fitting stays and jumps apart; the nested first stage shows no
  detectable gain on whether the player jumps. Waiting for data: the
  confirming test of the hybrid design (the single model's jump probability
  with stays and jumps fit apart) against `+gate + landing` and `base`,
  frozen in `reference/live-two-stage-2026-12-14.md`: 200 traced Standard
  games ended at or after 2026-12-16 08:00 UTC over 7 finish days, run once
  with `analysis/mentation_eval/two_stage_confirm.py` (count with
  `two_stage_count.py`).
- **creator** — **More board generators:** threshold blobs (edge-softness
  parameter), toroidal wrap, black noise (sparse tight bursts), chosen words
  in letterforms (part of the score key), flag/emblem region geometries, new
  ranked board sizes, and remaining trait-targeted generation (forbid `8`/`7` or
  cap max number, target island count, largest island, or zero count).
- **mapped** — **Solver-aware modes & rules:**
  - **Kaboom:** unfixed mines; unforced guesses kill, forced guesses survive.
  - **Guardian Angel family expansion:** evaluate unpinned groups, unevenly
    seen chains, unequal chains with extra untouched squares (needs a policy
    for unequal-odds forced guesses), and multiple untouched regions.
- **creator** — **Replay & score-list follow-ons:**
  - Open old games saved without `finalBoard` (pre-`2026-09-21`) by rebuilding
    mines from seed + input replay (decide whether replay/live-perf stay off
    for traces lacking per-move positions).
  - Full lists for streak tables (each run's length, start/end dates, link to
    last win).
- **mapped** — **Replay polish:** real/scaled-time animated cursor playback;
  wider overlay canvas showing off-board excursions (e.g. travel to face button).
- **mapped** — **Exact solver tools (from JSMinesweeper review):** per-number
  probability breakdown on hover/guess card, progress chance (candidate info
  tie-break), dead-square highlighting, manual position analyzer, MBF/ABF
  board file import/export.
- **open decision** — **Deeper than one-move perfect play (`Odds.winChances`
  `10^5` search budget):** raising the budget buys ~1% more guesses at seconds
  each (`4,184/4,266` stopped guesses require listing `>= 10^8` layouts).
  Options: (1, recommended) keep `10^5` and show exact stopped work count on
  the card; (2) run uncapped on demand when the card opens; (3) raise to `10^6`.

---

## Analytics, results, rankings, and limits

- **creator** — **Live perf charts follow-ons:** detect forks inside one work
  area (splitting one frontier by direction), backfill pre-`2026-10-20` move
  habits, calibrate near/jump/pause/undo thresholds against replays, plot
  against 3BV progress, show rows live during play, restore distinct rings on
  hovered events' left-behind squares.
- **creator** — **Session results & judgment follow-ons:**
  - Split `wrong flag` into contradicted-by-numbers vs trusted-guessed-flag.
  - Add proof tiers (`counting` / `overlap` / `whole-board`) for survived
    guesses past safe squares, plus rushed-click overlay (`< 500 ms`).
  - Compare creator's answers to the 163 local `analysis/judgment/` problems
    to settle risk thresholds, whole-board guilt, and win flag mistakes.
  - Optional: split stored `whole-board` loss tier into `all-numbers` vs
    `mine-total`; optional: file forced guesses by one-move life before lowest
    immediate risk.
- **creator** — **Deduction levels & move hierarchy unbuilt parts:** finer
  grades within `all-numbers` (minimum clue count) and `overlap` (subset vs
  partial); judge each player move against best 3BV/click (crediting flags
  with chords prepared); information-usefulness tie-break (level 6);
  output-per-hour move scoring; revisit first-reading defaults (connected guess
  definition, flag click cost, safe-only distance).
- **creator** — **Fastclick gap (planned pairs) open calibration:** compare on
  traces touching vs within-2, pooled vs same-button pairs, pair-count display,
  and rest-rule separation.
- **creator** — **Game data, rankings & board-metric follow-ons:**
  - Decide what game data supersedes vs rank tables; disambiguate shared
    `"3BV 71"` naming between board-trait rank and solve-time table; polish
    `"see scores"` standalone row alignment when no trace exists.
  - Open display polish: one-line color key, small-pool & data-sufficiency
    handling, `ranks won` row wrapping (28ch cap), unify remaining `"mark"`
    wording in evaluation/replay to `"flag"`.
  - Open ranking policy choices: small-pool first-place rules, preserving
    collapsed category names, eligibility before duplicate collapsing, current
    vs earned-at-the-time standings.
  - Record-review additions (`mapped`): click any recent rank to inspect its
    game, mini finished-board metric-cell preview, median-time delta beside
    board ranks.
  - Switch cost (`mapped`): direction/distance breakdowns with reliability
    checks, rolling 500-game history chart, cross-player comparison.
  - Research (`creator`/`mapped`): recent & per-person trait–performance
    correlations (needs explicit player identity, never conflating state tags),
    scalable exact opening-first minimum `C_0*(B)`, multifeature expected-time
    model, guess-ledger rank lists/scatters, total-click IOE cousin.
- **mapped** — **Additional daily play limits:** sitting breaks (N min play /
  M min break), allowed start-time window, losing-streak stop, weekly totals,
  wall-clock page time, per-mode limits, pre-limit warning, stop-time no-flags
  stage, and archiving play spans.

---

## Bugs, performance, and infrastructure

- **found** — **Archive sync can mark interrupted files done (Codex audit
  494):** P1: `archive-worker.js` creates each file before writing it, and
  a later sync accepts any existing file, so a write cut off by a failure
  or a closed tab stays empty and is reported up to date. P2: reads resolve
  on request success, so history filtering, trace conversion, and JSON
  serialization run while the read can still hold back game saves. Reads
  have no abort handling, opens no blocked/stalled recovery (a stalled
  open keeps the archive lock while the page shows syncing), and file-read
  failure in `game/backup.js` reaches only the global error bar, with the
  archive retry instructions in tooltips.
- **found** — **Daily limits and settings saves trust page memory (Codex
  audit 507):** daily-limit locks and game-start gates check stored limits
  against in-memory play spans, so a missed broadcast can allow loosening
  a locked limit, and a page restored from the back-forward cache does not
  refresh them. Span keys are `Date.now()`, so two tabs starting in the
  same millisecond overwrite one another, and spans are broadcast before
  their write commits. `saveSettings` advances its saved snapshot before
  the write commits, so a failed save cannot be retried. Training drill
  reads resolve open or transaction failures as success and lack abort
  handling. An early drill launch loses the requested mode. P3: a rejected
  preferences file read skips the input reset, and an imported feedback
  notice is detached before it updates.
- **found (awaiting decision)** — **The after-win freeze budget sits inside
  its own noise:** `afterWinFreezeMs` (Firefox, budget 57) is the longest
  gap between runs of a 10 ms timer in the 2 s after the winning click, from
  one game. On unchanged code, about 40 runs on 2026-12-14/15 gave 37–67 ms
  (median about 45, 4 over budget). The recorded Firefox 153 history since
  2026-11-24 stays at 36–55 ms with no trend, so the win path has not
  slowed. Firefox 157 (firefox-1555) is not quieter: ten alternating pairs
  on one commit gave Firefox 153 a median of 44.5 ms (2 over 57, worst 61)
  and Firefox 157 43 ms (1 over, worst 65); its nine recorded runs at
  32–51 ms came from a quieter period. Profiling (wrapped callbacks and top-level app calls in Firefox,
  plus a Chromium trace) puts the peaks in three or four result frames
  150–300 ms after the win. Each holds 20–33 ms of app work: the
  during-game charts drawn from their ResizeObserver, rank profile, record
  snapshot, recent placements, session summary, and game-data fit, each
  3–11 ms and already separated by `yieldAnalysisPresentation`. Each also
  holds 20–36 ms of browser style, layout, paint, or GC, which is where
  the variance lies. Drawing the during-game charts in a task after the
  result's layout frame moved the median from 45 to 40 ms over ten
  alternating pairs, with one run still at 65 (not kept). Options:
  1. (recommended) Set the budget just above the worst of these runs
     (68), keeping the single-game measurement.
  2. Cut the frames' work: defer the chart draw, split the 8–11 ms
     builds, and contain the result's layout. This takes several
     sessions, with no assurance the rendering tail fits under 57.
  3. Take the median over three wins. This adds about 20 s per check,
     and an occasional long freeze would pass.
- **found (awaiting decision)** — **Writes made while a page is discarded
  are aborted:** when a tab is closed, reloaded, or left without the
  back-forward cache, the browser closes its IndexedDB connections by
  force and aborts every unfinished transaction, including any made in
  `pagehide`, `visibilitychange`, or `unload` (headless Chromium and
  Firefox, Playwright reload and navigation, 2026-12-15; a write made
  before the reload was kept, one queued 400 ms behind another tab's write
  was not). In those probes the `pagehide` flushes in `game/controls.js`
  kept nothing: a game won just before the tab closes loses its record
  and trial result when the close lands before the save finishes, which
  is the result deferral (about one frame) plus however long the write
  waits on other transactions (a few milliseconds usually; up to about
  0.5 s while a Training page loads Patterns, entry below), and up to `PLAY_SPAN_HEARTBEAT_MS` (5 s) of
  play time per tab closed mid-game is missing from the daily play-limit
  count (hiding the tab without closing it saves both). Options: (1) a
  synchronous `localStorage` journal written at `pagehide` and moved into
  IndexedDB at the next startup: one entry per tab, holding the pending
  record and trace, play-span progress, and every trial step not yet
  committed (a step's predecessors may be lost with it), each applied
  only if the stored progress is still its `from`; traces are typed
  arrays of up to megabytes against a 5 MB origin quota; (2,
  recommended) accept the window and state it in the docs: it needs a
  close before the last game's save finishes (usually milliseconds after
  the last click; up to about half a second while Training loads), or
  loses at most 5 s of play time. Codex audits 511 and 513: keeping the
  known loss is Ernest's call.
- **found** — **The Training page's Patterns load still delays game saves
  by up to about 0.5 s:** while its eight child workers read the full
  history (about 27 s after the page opens), a game tab's trace-store
  write every 50 ms waits a median 30 ms, 99th percentile about 400 ms,
  worst 0.44–0.55 s (headless Firefox, full history, 3 runs, 2026-12-15);
  the page's other three readers alone give 1 ms, 70 ms, and 0.18 s. The
  three options measured the same way (3 interleaved runs each, same
  Patterns table): 2-trace batches halve the median (17 ms) and cut the
  99th percentile to about 265 ms for 1.5 s more load, worst 0.45–0.56 s;
  4 children give an 11 ms median, worst 0.41–0.81 s, for 10 s more load;
  the parent reading every trace once and passing it on gives a 6 ms
  median but a worst of 1.3–2.0 s and a 60 s load. None lowers the worst
  wait. A save waits for the read transactions begun before it: under
  eight readers a 5-trace read takes a median 61 ms and up to 0.67 s, and
  every long save overlapped six to eight of them.
  **Why a read takes that long (2026-12-15, two logged loads, 2,498 trace
  reads each):** it waits in line. The slow reads (up to 1.3 s) got their
  first result only near their end. In that window the database served
  200–300 other requests (40–60 MB) from the page's other 11 readers.
  Duration correlates 0.93–0.95 with those others' bytes and 0.29–0.33
  with the read's own bytes. Reading `request.result` took 0–6 ms, and the
  gap from last result to completion was small, so neither payload size
  nor a busy worker explains it. The database served about 74 MB/s and
  stayed busy for almost the whole load, and it does not serve reads in
  order: one waited while about 50 later reads finished.
  **Measured fix candidate:** at most 2 Patterns reads in flight across
  the children (each asks the parent for a slot; 2 interleaved loads each)
  gave saves a median of 13–15 ms (against 35–37), a 99th percentile of
  197–211 ms (443–580), and a worst of 330–429 ms (709–751), for about
  0.5 s more load (30.9–32.5 s against 30.4–31.9 s). The rest of the wait
  comes from the switch-cost worker's 1,067 single-trace reads, which the
  cap did not cover. Every reader goes through `readRequests` in
  `saved-games-read.js` and game tabs do not, so a slot limit there (two
  Web Locks slots shared by every reader in the origin) would cover them
  all and leave saves uncapped. Build it once the in-progress edits to
  `saved-games-read.js` and `pattern-worker.js` (audit 521) are
  committed; measure the same way.
- **found (awaiting decision)** — **Settings overwritten after Firefox Back or
  two open tabs:** Firefox bfcache restores stale RAM settings, and a later
  write overwrites changes made on `settings.html` or another tab. Options:
  (1, recommended) checked IndexedDB writes comparing stored version before
  writing, reloading stale tabs; (2) reload on persisted `pageshow` (abandons
  unfinished boards and does not fix two tabs).
- **creator** — **Long-history trend cost:** keep exact full-lifetime Theil–Sen
  coverage while bounding cost via worker-owned delta history, revision-keyed
  exact caches, incremental bucket aggregates, and lazy view computation.
- **creator** — **Remaining latency optimizations:** skip offscreen section
  layout, cut `syncGameSidebar` layout cost on board switch, incremental
  worklist proofs updating only around newly opened cells, reply worker
  judgment before model measurements, store compact per-action board diffs in
  traces, seed realistic multi-thousand-game history in the latency check, and
  attribute the occasional board-switch spike.
- **found** — **Backfill pass over all saved traces:** one worker pass to
  recompute move habits, planned-pairs fastclick gap, cadence spread,
  given-opening 3BV, and rescore historical guesses to exact `guess-ledger-v3`
  (plus saving exact raw-risk verdict fields so readers stop comparing
  decimals within `1e-12`). Decide auto-start vs button-start and whether to
  drop unscorable untraced `guessPerfect`.
- **found** — **Purge overlapping games from held-out training sets:**
  splits are by end time, so a training game that finished while a held-out
  game was open (a board left open in another tab) would inform the fit used
  on it. `evaluate.check_no_overlap` (the mentation test split and the
  calibration inner split) and
  `solve_time.check_chronological` (solve-time and drift held-out splits
  with their inner folds; time-left on the games its fit uses) raise when
  that happens; none does on the 2026-12-12 data. The cross-fitted
  descriptive residuals in `drift.py` and `internal_state.py` train on
  later blocks by design and make no forecasting claim. The app's replay
  readout already leaves overlapping games out (`NextMove.fitSplit`, and its
  cutoff at the replayed game's start). When one
  fires, drop from that training set the games ending after the held-out
  set's earliest start, and test it with an overlapping pair at a split
  boundary.
- **creator** — **Hosting & discoverability:** Voice-Wei origin migration
  (preserving saved data & Articles auth), Nectaris Remake independent hosting
  prep, and `robots.txt` / `sitemap.xml` / `llms.txt` / OG meta tags for
  `https://minesweeper-friendly.fuseki.net/`.

---

## Lifelong self-measurement and longitudinal research

- **found** — **Confirm same-size session pace for Intermediate time left:**
  `reference/session-pace-2026-12-13.md` found the shrunk mean pace of the
  session's earlier Intermediate wins lowers held-out time-left MAE
  (`-200 ms [-385, -99]` of 2,773) among 84 contrasts. The test is frozen
  in `reference/live-session-pace-2026-12-14.md`: traced Intermediate wins
  ending at or after 2026-12-14 08:00 UTC, run once there are 165 over 12
  play days, with `analysis/state_drift/session_pace_confirm.py`.

- **creator (low priority)** — **Health-state tags:** Ernest allows comparing
  games by his self-reported health-related player-state tags, with results
  reported only in chat and nothing written to this public repo (no tag
  names, no aggregates). Low value for now: he does not keep these tags up
  consistently.
- **creator** — **Nothing lost:** archive folder import (rebuild DB on a new
  machine), record restarted/abandoned attempts with partial traces and end
  reason, full-rate Pointer Events capture (coalesced samples, paint times,
  pointer exit/re-entry, per-action board diffs), declared hardware/DPI/mm
  setup registry stamped onto records, timestamped state changes & in-session
  sleepiness rating.
- **creator** — **More frozen `<= 90 s` self-checks:** calibrated aimed
  pointing (mm amplitudes/widths), stratified deduction test from fixed
  generator, processing-speed task if needed.
- **creator** — **Gameplay as calibrated passive measure:** provability replay
  (`deducible-since` per cell), hand-slip vs decision-error split, per-movement
  tables, fix wander window mismatch and truncated recovery runs, group local
  time using recorded time zone, CHI 2012 deliberate-movement filter, tremor /
  overshoot / Fitts throughput, Hevelius CoV & per-stage display config.
- **creator** — **Long-horizon in-app analysis views** (building on offline
  `analysis/history/`): session & trailing-chunk summaries, session-aligned
  small multiples, behavioral tendency signature, error grammar, guess-policy
  progression, competing win-rate vs wins/hour objectives, held-out state
  classification, "me over time" dashboard, self-check history charts, and
  optional physiological channels (heart rate via local base system).
- **creator** — **Secret replay experiment**
  ([reference/replay-experiment.md](reference/replay-experiment.md)): covert
  lagged re-serves of transformed earlier boards inside ordinary Standard play.

---

## Pending Step-2 cleanups (delete once active browsers have loaded Step 1)

- **Single settings entry:** once every active browser has loaded the
  per-field and per-member settings save (2026-12-14) and opened the game
  or Settings page once, delete `moveLegacySettings` and its `loadSettings`
  call, the base `got.settings` in `readAllUserdata` (the field and member
  entries alone build the settings object), the single-entry read in
  `problems-page.js`, `'states'` from `USERDATA_KINDS`, the `carryStates`
  step in `loadSettings`, and their cases in `tests/stored-writes-test.js`
  and `tests/preferences-browser-check.js`.
- **Fastclick gap (old definition):** delete legacy `fastclickGapMs` deletion
  block in `normalizeGameRecord` and its test.
- **Record field rename (`clicks`/`wastedClicks`/`movesRanOut`):** delete
  DB v7 rename step, `RENAMED_RECORD_FIELDS` entries, import renaming, and old
  tests (eligible since `2026-11-05` after exporting fresh backups).
- **Guardian Angel record rename (`justice*` -> `guardianAngel*`):** delete
  DB v8 rename shim and old-name migration tests (setting shim already removed;
  historical `guardianAngelVersion` stamps in `game/history.js` and
  `justiceSaves` stay accepted unless rewritten in a one-time upgrade).
- **Legacy panels strip:** delete retired `panels.gameDetails`, `replay`, and
  `reviewOptions` strips in `panelsFromStored` (`settings-core.js`).
- **Board strings (array -> string evaluations):** delete
  `stringFormatEvaluation` and array branches once active browsers load Step 1
  (decide whether `stringFormatTraceEvents` stays for pre-v2 traces or traces
  are rewritten once).

---

## Decided against (do not revisit without an explicit request)

- **Separate Guardian-Angel-on vs. Guardian-Angel-off rankings:** mixed lists
  are canonical.
- **Storing song/media titles on `musicPlaying`:** boolean only (song titles
  are personal data that should not live permanently in exports).
