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
  error was higher (`reference/replay-index-2026-12-13.md`). A fixed-weight
  (first principal component) index adds no established accuracy over
  each measure's own first-game value across the rest of the session's
  five core signals and loss share (exploratory,
  `reference/index-targets-2026-12-14.md`). Waiting for data: the
  confirming test of a shrunken five-signal index from the first game for
  the rest of the session's move surprise, detour share, and no-op share
  (exploratory: 13% to 24% lower held-out error at ridge penalties 30 and
  100), frozen in `reference/live-index-2026-12-15.md`: ridge penalty
  100, the mean change over the three targets with a 95% play-day
  interval below 0, run once there are 100 sessions started at or after
  2026-12-18 08:00 UTC over 30 finish days, with
  `analysis/state_drift/index_confirm.py`.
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
  Stalls with a counting move on offer are almost never motionless (3 of
  785); candidate age adds a small held-out gain in predicting which moves
  stall, and a counting move after a stall goes to left-behind work far
  more often (81.1% vs 34.3%), exploratory associations
  (`reference/stall-motion-2026-12-15.md`). On moves with no press for
  2 s, the next-move model as of the previous move predicts worse than a
  uniform guess; a model refit on stalled moves raises held-out top-1
  from 14.7% to 31.7% (not established on 13 held-out play days; it
  beats a refit on an equal number of moves without a stall, not
  matched on days or candidates), and the cursor during the stall
  raises it to 48.3% (established), with the gain on moves pressed
  within 1.5 s of the prediction
  (`reference/stall-next-move-2026-12-15.md`, exploratory). Waiting for
  data: the confirming test of the stall-fit readout (M2 against M0 and
  against M1 at 2 s), frozen in `reference/live-stall-next-move-2026-12-15.md`:
  800 traced Intermediate and Expert Standard games ended at or after
  2026-12-17 08:00 UTC over 20 finish days, run once with
  `analysis/mentation_eval/stall_confirm.py` (count with
  `stall_confirm_count.py`).
- **mapped** — **Hand slips in the replay's mentation panel**
  (`reference/hand-slips-2026-12-14.md`):
  - The "Likely MISCLICK (spatial aim slip)" label fires on 140 of 975
    opened proven mines, a class with no detected slip signature (raw slip
    share `-0.02 [-0.12, 0.08]`; they drag off a safe neighbor at the
    correct-click rate). The raw landing model puts the label right on
    about 0.27 `[0.06, 0.43]` of them, but no calibration checks that model
    on clicks that end the game. Validate with labels of what the player
    meant, such as the panel's own Accurate / Partly right / Wrong ratings
    (`mentationFeedback`), before any change to the label there.
  - Elsewhere it is right 0.49 to 0.79 of the time on guesses beside a
    safe square (calibrated and raw disagree there), 0.81 to 0.84 on flags
    on a proven-safe square, and 0.95 to 0.97 on flags beside a proven
    mine. A reveal pressed on the safe neighbor and released on the guess
    is a further cue (11.8% of those guesses against 2.9% of correct
    reveals beside candidates) that the panel does not use. Open: whether
    the label's wording should carry its confidence by class (Ernest's
    call on copy).
  - Correct clicks beside a candidate land toward it far more often when it
    is played next. As a next-move feature, the previous click's landing
    toward each adjacent candidate raises held-out top-1 by `+0.27 [+0.11,
    +0.44]` points where it applies, exploratory
    (`reference/landing-cue-2026-12-14.md`). Open: a confirmation on games
    played after its freeze (power target and stopping rule fixed in
    advance; about 48,000 scored moves beside a candidate gave an interval
    of about 0.17 points either side), and adding it to `next-move.js` once the two-stage
    confirmation is read and that file is no longer frozen.
  - `next-move.js` (frozen for the two-stage confirmation):
    `nextMoveDwellByCell` maps each cursor-sample interval through the
    layout at its start, so a scroll or resize between samples credits the
    next-move model's dwell features to the wrong squares. Once the
    confirmation is read, split at layout changes as
    `analysis/mentation_eval/build-stall-cursor.js` (`dwellSplit`) does.
  - `mind-map.js` (frozen for the two-stage confirmation) still places the
    grid an exact eighth of a cell inside the bevel, as do `build-steps.js`
    and the studies built on it; browsers round that bevel down to whole
    device pixels (up to 0.035 of a square off in recorded games). Once the
    confirmation is read, move `mind-map.js` to `BoardGrid.cellGrid`
    (`board-grid.js`), the one mapping every other reader uses, and rerun
    the hand-slip and landing-cue studies on the drawn grid.
  - `mind-map.js` (frozen for the two-stage confirmation):
    `mindMapDissectInterval` maps every cursor sample between two presses
    through the layout in effect at the later press, so a scroll or zoom
    inside the interval maps the earlier samples to the wrong squares
    (moving the board down one cell puts them a row too high), skewing
    clue-reading time, hover, and detour attribution (audit 894). Once the
    confirmation is read, map each sample through the layout in effect at
    its own time, as `switch-cost.js` does for each transition, with a
    test whose trace changes layout mid-interval.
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
    for traces lacking per-move positions). The same gap stops a trial
    overlay's progress curves at a first Guardian Angel save for attempts
    saved before then (the review says so under its legend).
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

- **found** — **An archive folder deleted and made again with every name
  it had is trusted until the game next opens or Archive now:** directory
  handles name paths, so when a month folder is deleted outside the browser
  and another tab makes it again, leaving one of the files this tab's
  worker had read non-empty empty (its write cut off), the next automatic
  sync sees no change and reports up-to-date. A folder made again missing
  any file this worker had read non-empty is caught (every size there is
  read again), and the game data stays in the browser, so the next page's
  listing or Archive now writes the file, as the archive README promises
  for any file a closed tab left empty. Seen by Codex audits 982 and 986
  for a month holding one file. Open (needs the creator's decision, since
  (a) changes the archive format): (a) a marker file in each archive
  directory whose name carries a random id, made before any item under the
  sync lock and read by the name listing each sync already does, a changed
  or missing marker dropping that directory's sizes (exact for remade
  folders; a format version bump, a README change, and one more file in
  every directory); (b) read every file's size each sync (exact, drops the
  listing cache; one read per archived file per sync, years of files after
  every game); (c) post each write to other tabs' workers over a
  BroadcastChannel (no format change; not ordered against the sync lock,
  and lost when the writer is killed, so not exact). Recommended: leave it,
  since the README's promise already holds; (a) if a long-open tab must
  catch it.
- **found** — **Two games ending in the same millisecond share one saved
  trace:** records are keyed `[history key, endedAt]`, but the trace store
  is keyed by `endedAt` alone (`keyPath: 'endedAt'`, `storage.js`), so a
  game of another mode ending in the same millisecond (two tabs) replaces
  the first game's trace. The archive names traces by `endedAt` alone too
  (`archiveTracePath`), a record pending judgment holds back the trace of
  the other mode's game with it (`archive-worker.js`), and
  `completePendingGames` (`game/main.js`) judges a pending record against
  whatever trace has its `endedAt` without checking that trace's `mode`
  (Codex audit 970). Two games of the same mode ending in one millisecond
  collide on the record key too, so the second replaces both the first's
  record and its trace. Each stored trace already holds its `mode`. Open
  (needs the creator's decision, since it upgrades the database holding
  every saved record and trace): (a) key traces `[mode, endedAt]` like
  records, which ends cross-mode collisions only; or (b) give each game a
  random id at its end, as play spans got in DB v9, keying its record and
  trace, which ends both. Either needs a new database version that
  rewrites existing traces under their new keys, archive file names that
  carry the new identity for new files (existing files keep their names),
  and startup failing loudly on a trace that is not its record's; neither
  recovers a trace already replaced. Recommended: (b). Until then the loss
  needs two tabs finishing in one millisecond.
- **found** — **In Firefox, leaving the game page while an analysis
  worker is still loading reports the worker as failed:** the navigation
  aborts the worker's script (`NS_BINDING_ABORTED`), and
  `analysis-client.js`'s `onerror` treats that as a dead lane, so the page
  throws "Analysis failed: rankings worker: NS_BINDING_ABORTED" on its way
  out. Seen in `tests/next-move-readout-browser-check.js` (Firefox 157, a
  reload right after saving a rating: 3 of 12 runs under fourfold load, 1
  of 8 at d61ac87); the check now waits for the page's analysis to finish
  before each navigation, as it already did elsewhere. Open: whether the
  page can tell such an abort from a real load failure (Firefox may stop the
  old page's loads before `pagehide`), and what a page restored from the
  back-forward cache with that lane dead should show.
- **found** — **Training's state comparisons group games by the reader's
  time zone:** `trainingDayStart` (`training-core.js`) takes local days
  from the browser reading the data, so after travel, or read in another
  zone, games move between the days a state was used and the pairing of
  blocks changes. The Coach transfer table had the same defect and now uses
  each record's `utcOffsetMin` (`coachLocalDay`, `coach.js`). Open: the
  same rule here, with games from before 2026-09-26 (no offset recorded)
  on no day; `training-core.js` is among the frozen confirmation specs'
  pinned files, which run from their own worktrees.
- **found** — **`tests/tolerance-checks-test.js` can report
  `dwell-order-test.js` as failing unchanged under its hook:** the dwell
  test asserts wall-clock limits (1 s for 20,000 samples, 1 s for 20,000
  tied events), and the tolerance check runs every test at once under an
  instrumenting hook, so on a loaded machine a walk can pass 1 s. Seen once
  in about ten CI runs on 2026-12-18 (both reruns and every direct run
  passed). Open: bound the walk's work by a count it can assert exactly
  (steps per sample) instead of elapsed time, or give the timed cases room
  that holds under the tolerance check's parallel load.
- **found** — **On a narrow problems page the board moves down when a
  problem starts:** at a 420 px window the running instruction ("Open
  every square the new number proves safe.") wraps to a second line that
  the resting one did not need, so the board shifts 18 px under the
  cursor just as the start square opens. Clicks and recorded positions
  stay right (`gridPosition` reads the board's rectangle at each event);
  the jump itself is the defect. Open: reserve the instruction's height
  for its longest text at that width, or place it where it cannot move
  the board.
- **Simplify (proposal)** — **Retire the benchmark's three refactor
  sections:** trend fit, streaks and trace restoration in
  `tests/performance-benchmark.js` measure one finished refactor and read
  code only `7ca3198` had, so each deliberate change to those definitions
  needs another adjustment there (the equal-streak order, 078a1e2; Fitts on
  the drawn cell grid, a567b18). Costs: their speedups (recorded in
  `docs/implementation/board-and-layout.md`) can no longer be re-measured
  from the current tree. Gains: the benchmark becomes only the reusable
  action-evidence comparison, with nothing to keep in step.
- **found (awaiting decision)** — **A cursor sample in a press's own
  millisecond:** 25.7% of presses in the 7,267 stored games (5,900 games)
  share their millisecond with a cursor sample, and traces before capture
  version 6 (every stored game) cannot tell which was received first.
  Pause before press (`computeTraceMetrics`, and `pause_and_click` in
  `analysis/biometrics/extract_features.py`), the movement segments and
  verification time (`traceSegments`, `heveliusMovement`), the Fitts
  movement start (`computeFittsMetrics`) and the moving-press share
  (`computeClickCadence`) count such a sample as before the press. Taking
  the other side changes pause before press in 5,900 stored games, the
  movement stats in 5,858 (verification time in 5,813, execution time and
  normalized jerk in about 4,200), Fitts throughput in 5,627 and the
  moving-press share in 102. Wander, feints and queued clicks instead use
  the recorded order and are hidden on old games where it matters. Options:
  keep the millisecond rule for these stats in every game (one definition
  across history; recorded order unused by them); recorded order where
  present, hidden on old games where it matters (hides about 80% of their
  history); or recorded order for new games only (a break in the
  definition at the format change). Recommended: keep the millisecond rule,
  then measure on counted games how often the recorded order disagrees
  before revisiting. Events among themselves are ordered by their place in
  the trace in every version (movement windows take the events through
  their own click).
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
  0.5 s while a Training page loads Patterns: worst 0.32–0.53 s since
  its reads take two slots, docs/implementation/training.md), and up to `PLAY_SPAN_HEARTBEAT_MS` (5 s) of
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
- **creator** — **Long-history trend cost:** keep exact full-lifetime Theil–Sen
  coverage while bounding cost via worker-owned delta history, revision-keyed
  exact caches, incremental bucket aggregates, and lazy view computation.
- **creator** — **Remaining latency optimizations:** skip offscreen section
  layout, cut `syncGameSidebar` layout cost on board switch, incremental
  worklist proofs updating only around newly opened cells, reply worker
  judgment before model measurements, store compact per-action board diffs in
  traces, seed realistic multi-thousand-game history in the latency check, and
  attribute the occasional board-switch spike.
- **found** — **Other record fields whose absence names a default
  (audit 910 follow-up):** history import drops an invalid optional field,
  and for a field whose absence means something, dropping relabels the game:
  `playMode` (absent reads as Standard on pre-2026-08-21 keys), `coach`
  (absent = not a Coach game), `flagsBlocked` (absent = flags allowed), and
  `identityIndex` (absent = not a trial board). `generator` is now marked
  `identity` in `GAME_RECORD_SCHEMA` and refuses its record instead. Marking
  the others the same way would refuse records an import keeps today (for
  example a play mode from a newer page), so whether to refuse or keep them
  needs a decision per field before the change.
- **found** — **Pinned readers keep a press its release marker ended
  (audit 824):** `mind-map.js` (its press-time matchers near lines 1210 and
  1598) and `analysis/mentation_eval/build-steps.js` (line 114) pair each
  release with the latest 'ldown' without ending it at
  'left-release-unseen' (capture version 5) or 'left-release-refused'
  (version 8), so a release with no press of its own takes the ended one.
  Both files are pinned by the frozen stall-fit confirmation (32 files,
  run from a worktree of 6d0a79a), so they change on `master` only with
  that confirmation's spec in mind. Every other pairing reader ends the
  press (docs/implementation/storage-and-history.md); `pattern-finds.js`
  therefore differs from build-steps.js on such a sequence, which the page
  never records (both markers clear `leftDown`).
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

### Studying one decision across games

**Mapped proposals from an AI design review.** Keep Standard unchanged.
Offer one optional question in Training, with the two moments available
in Replay. Accept a prediction or a skip before showing the answer or a
model's explanation. Retain the count of every eligible opportunity,
including mistakes that survived. Keep measured actions, player reports
and possible explanations distinct.

- **Which clue changes the next click: digits or route?** In existing
  traces, after the corner sequence the `2/2` proof is associated with a
  large shift off `C1` whereas no shift is detected for the `1/1` proof
  ([corner-clue-2026-12-16.md](reference/corner-clue-2026-12-16.md); pre-`B3`
  pace imbalance noted as a limitation). Test whether that observed contrast
  follows the digits or the route on new, reflected practice positions.
- **What did the last outcome teach?** In play, no decrease is detected
  in returning to the same `1-1-1` corner and opening `C1` again after a
  `C1` mine (`reference/outcome-teach-2026-12-16.md`). Open: test the effect
  of *seeing* the outcome by randomly showing or withholding it before a
  later practice choice, keeping the original click and odds fixed.
- **Two routes to one board.** In practice, show two legal orders of
  independent reveals that converge to the same visible cells, flags,
  final input and cursor location. Randomize which route leads in, then
  give control to the player. Does the first free move favor the area
  visited earlier or later? Counterbalance side and include static starts.
- **How many moves are ready?** In occasional practice handoffs, cover
  the numbers while leaving the grid in place. Let the player queue
  reveals without feedback, stopping at will. Score only distinct squares
  proven safe at the instant of cover. Compare with numbers left visible
  and a pointing-only control. This measures usable plans under masking.
- **Which hint is worth time?** Offer a real trade in unranked play.
  Spend time to learn whether a safe move exists, its region or its exact
  square. Vary the price. Use separate randomized free offers including
  no hint to measure benefit without selecting only the hardest moments.
  Compare what the player buys with what helps.
- **Can the player forecast a sitting?** After the first game, ask once
  whether the next fixed block will beat the player's usual pace and,
  separately, whether they expect to enjoy it. Collect enjoyment before
  showing results. Compare pace forecasts against a first-game-only
  forecast on later whole days. Keep short sittings visible as incomplete.
- **Where do earlier and later play disagree?** Use two equal, disjoint
  periods to predict choices on untouched positions. Show the player a
  case where the predictions differ before revealing either. Check on
  fresh unselected opportunities whether the shift persists, disappears
  or is confined to one opening. Keep ordinary comparison cases so the
  selected disagreements never stand in for all play.

Use the [research sitting](reference/internal-state-2026-12-13.md)
(over 15 idle minutes starts a new one) and name it separately from the
adjustable results window. Keep coached and experimental attempts out of
ordinary-play comparisons. Fix the question, primary measure and end of
collection before using fresh days to confirm a discovery. For training,
judge transfer on new, unprompted positions and report speed alongside
errors, even if performance on the exercise improves.

### Other longitudinal work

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
  (`deducible-since` per cell), per-movement
  tables, group local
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

Ernest's decision 13 (2026-12-16): the fastclick-gap, record-rename,
Guardian Angel rename and panel-strip shims were deleted that day; the three
below are held for one month (to 2027-01-16), and deleting them then needs
a fresh decision.

- **Load-time retired-name check:** `normalizeGameRecord` throws on a stored
  record holding a field name retired on 2026-10-27 or 2026-11-23. Only a
  database created on a player origin by the unpushed build 6e739f4
  (2026-12-16, from `localStorage` history, unconverted) can hold one, and
  the 8018 server logs no successful requests, so whether any browser did
  is unknown. Decide with the three shims below on 2027-01-16: any such
  database has shown its load failure by then on every visit.

- **Single settings entry:** once every active browser has loaded the
  per-field and per-member settings save (2026-12-14) and opened the game
  or Settings page once, delete `moveLegacySettings` and its `loadSettings`
  call, the base `got.settings` in `readAllUserdata` (the field and member
  entries alone build the settings object), the single-entry read in
  `problems-page.js`, `'states'` from `USERDATA_KINDS`, the `carryStates`
  step in `loadSettings`, and their cases in `tests/stored-writes-test.js`
  and `tests/preferences-browser-check.js`.
- **Play span key (DB v9, 2026-12-15):** once no active browser's
  database is below version 9, create `playSpans` keyed by `id` with its
  `startedAt` index in the version-6 step and delete the version-9 move
  (until then a database at version 8 needs the move; older ones are
  refused), and drop the `version-8` span case in
  `tests/self-check-browser-check.js` that only the move needs.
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
