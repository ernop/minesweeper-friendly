# Reference material

Research notes and external references. Index: [AGENTS.md](../AGENTS.md).

- `reference/pattern-knowledge-2026-12-12.md` — which patterns the player
  knows: with nothing easier on the board, the named overlap shapes (1-1,
  1-2, 1-2-1) are found about `90%` of the time, multi-clue shapes `82%`,
  the mine count `75%`; the `1,350` misses cost `451` games (`9.1%` of
  losses, the 1-1 alone `162`); releases at the edge facing the proven
  square run `3.4x` the player's normal spread, `46` guesses were drags
  off the proven square (pressed on it, released on the guess: a slip or
  a change of mind; `7` lost games), and guesses near the pattern are as
  fast as finds (possible misreads, untested); no day-level association
  of finding patterns was detected, unlike pace, nor a warm-up, fatigue,
  or tilt effect; per-pattern time factors against same-action counting
  moves; no overall learning detected over 11 weeks; naming the pattern
  trims held-out timing error slightly. A 2026-12-13 follow-up
  (`analysis/mentation_eval/pattern_misses.py`) splits off play before
  the first opening (`502` misses, `139` lost games), of which one click,
  `(2,0)` at move 4 while the 1-1 had proven `(2,1)` safe, holds `242`
  misses and `49` lost games (`231` and `46` via one exact top-left
  sequence); on an open board the 1-1 is found `95.1%` of the time. For
  edge guesses pressed on the guess, the pointer's sampled approach
  crosses the proven-safe square (`73.8%`) far more often than for finds
  selected by the same release band (`21.3%`), which fits an aim carried
  past it, not stopping short; intent is untested. Scripts:
  `analysis/mentation_eval/patterns.py`, `pattern_misses.py`.
- `reference/corner-clue-2026-12-16.md` — which clue changes move 5 in the
  corner sequence (`A1`, `A2`, `A3`, `B3` with `A1 = A2 = 1`), as committed
  in advance: after `A3 = 1` no move-5 difference is detected between
  `B3 = 1` and `B3 = 2` (`C1` opened about 86% in both, `-0.3 [-10.2, 9.3]`
  points), while after `A3 = 2` the `2/2` proof is associated with `48.1
  [25.5, 70.0]` points fewer `C1` openings in favor of proven-safe squares
  (with a pre-`B3` pace imbalance noted as a limitation); no press-gap
  difference is detected. In `1/1` the `C1` click hit a mine in
  42 of 206 games. Harness: `analysis/mentation_eval/build-corner-clue.js`,
  `corner_clue.py`.
- `reference/outcome-teach-2026-12-16.md` — what the last outcome taught
  at the `1-1-1` corner, as committed in advance: at the next same position
  in the sitting, returning and opening `C1` again differs by `+6.7
  [-5.0, +19.8]` points after a `C1` mine against a safe `C1` (97.5%; `C1`
  again in 36 of 40 and 110 of 125 returns), so no decrease in returning
  and opening `C1` is detected; associations among finished games, since a restarted survivor
  leaves no record. Script: `analysis/mentation_eval/outcome_teach.py`.
- `reference/replay-compare-2026-12-12/` — the live game and the replay
  captured at the same moments of one game: the replay's counters show the
  finished game, default analysis marks cover the board (a guess rings every
  covered square), there is no pointer or pressed square, the slider steps by
  action instead of time, and the rating panel sits far down the right column.
  Basis for the game-identical replay proposal; its "After" section records
  the built replay matching the live board at 74 moments in Firefox and
  Chromium.
- `reference/model-calibration-2026-12-10.md` — are the next-move
  probabilities and think-time ranges honest enough to show? Next-move ECE
  `0.033–0.042` as fitted (overconfident above `70%`), half of it from the
  `4–5%` of moves outside the candidate moves; temperature scaling makes
  it worse, a leaving-the-candidates model cuts ECE to `0.018–0.025`;
  80% think-time ranges cover `79–83%` overall but only `34–58%` of detour
  moves. Script: `analysis/mentation_eval/calibration.py`.
- `reference/state-drift-2026-12-10.md` — internal-state drift over `7,545`
  Standard games (63 play days, 267 sessions with abandoned boards counted):
  pace, think time, chunk length, detours, and next-move predictability carry
  over within a play day (`r 0.10–0.27` with the day's earlier games, about
  `0` with the previous day), errors do not; a first-5-minutes warm-up costs
  about `3%`; no fatigue or tilt in speed or losses; inside a game, think
  time rises in the last third and the 5 moves before a loss run `5.4%`
  slower than the timing model expects (none before a win), yet adds nothing
  beyond the board position as a live loss cue; clock and
  session facts worsen held-out solve-time prediction, today's form adds at
  most `+0.026` R². Harness: `analysis/state_drift/`.
  A 2026-12-12 rerun adds pattern finding as an outcome (no day association detected;
  `reference/pattern-knowledge-2026-12-12.md` section 5).
- `reference/internal-state-2026-12-13.md` — exploratory follow-up over
  `7,559` games: signals track the session, not the day (move tempo `r 0.38`
  with the same session's earlier games, `0.04` with earlier sessions that
  day, `0.09` with the preceding play day; `0.19` with the session's games
  on another board size, which does not exclude model error shared across
  sizes), though a state reset at breaks is not established; the
  association fades slowly within a session and
  shows from a session's first game (`0.54`); in-game waves are small
  (`0.077` excess at the next move, none detected at 20 moves); slower days bring
  more variable timing and detours and fewer wasted clicks; board change
  could explain every after-event contrast. Harness:
  `analysis/state_drift/internal_state.py`.
- `reference/session-pace-2026-12-13.md` — a session pace term (wins' ms per
  3BV against recent form) for solve time, time left, and press gaps,
  compared as committed in advance: pooling board sizes lowers held-out
  error nowhere with an interval below 0 and does worse than the same
  size's session in 4 of 12 comparisons; the same-size session term helps Intermediate (time left
  `-200 ms [-385, -99]` of 2,773), a hypothesis to confirm (84 contrasts,
  13 intervals excluding 0). Harness: `analysis/state_drift/session_pace.py`.
- `reference/matched-events-2026-12-13.md` — the change from the move before
  a survived guess to the move after it, against counting reveals that
  opened as many squares, as committed in advance: tempo still slows
  `8.3% [4.8, 11.7]` and top-1 falls `19.2` points more;
  matching on squares opened barely changes it (almost every guess and
  counting reveal opens one square). Over half the survived guesses are
  unproven flags, whose next move is about 30% slower; within this
  comparison, dropping them (not the matching) lowers the estimate from
  `20.9%`. Fewer proven moves after a guess is not yet excluded. Harness: `analysis/state_drift/matched_events.py`.
- `reference/proven-moves-2026-12-13.md` — the same guesses against counting
  reveals that also leave as many proven moves next, as committed in
  advance: the position after a reveal guess offers far fewer (median 8
  against 30), and with that matched no slowdown is established
  (`-2.1% [-7.3, 6.2]`) while top-1 still falls `21.8 [15.7, 27.6]` points
  more, which the model's ranking of newly proven moves may explain.
  Harness: `analysis/state_drift/proven_moves.py`.
- `reference/new-candidates-2026-12-13.md` — the same top-1 fall, also
  matched on how many of the next position's candidates the guess just
  proved (47% of them after a reveal guess against 7% after a counting
  reveal), as committed in advance: it holds at `15.6 [12.1, 21.2]`
  points; on the same guesses the control without that match gives `18.1`,
  so the match changes it little; candidate distances, older ages, and
  kinds still differ. Harness: `analysis/state_drift/new_candidates.py`.
- `reference/prev-guess-2026-12-13.md` — the next-move model told whether
  the previous move was a reveal guess, as committed in advance: held-out
  top-1 after guesses `+0.74 [0.00, 1.47]` points and overall
  `+0.01 [-0.01, 0.03]`: no gain established. Descriptively (unmatched),
  the model predicts the move right before a guess in 87% of cases, right
  after it in 71%, and overall in 56%. Harness:
  `analysis/mentation_eval/prev_guess.py`.
- `reference/landing-cue-2026-12-14.md` — the previous click's landing
  point toward each adjacent candidate added to the next-move model, design
  fixed in advance but on games the motivating study had read
  (exploratory): held-out top-1 `+0.27 [+0.11, +0.44]` points where a
  candidate is beside the previous square, `+0.18 [+0.06, +0.30]` over all
  moves; only Intermediate's interval excludes 0; from reveals and flags. Harness:
  `analysis/mentation_eval/landing_cue.py`.
- `reference/jump-area-2026-12-14.md` — connected work areas, how long ago
  each was worked, and board position added to the next-move model, as
  committed in advance (exploratory: the held-out games were already
  used): held-out top-1 `+0.16 [+0.05, +0.26]` points, mostly from board
  position; no gain on forced jumps. Optional jumps (made while local work
  was available) are predicted 4.4% of the time, 5.0% with the features,
  against 54.0% for forced jumps. Harness:
  `analysis/mentation_eval/jump_area.py`.
- `reference/optional-jumps-2026-12-14.md` — whether the player makes an
  optional jump, from 22 facts about the previous move and the nearby and
  far work, tied to jump candidates in the next-move model, as committed in
  advance (exploratory: the held-out games were already used): log-loss
  of the jump probability `-0.0122 [-0.0135, -0.0109]` nats per move,
  ROC-AUC 0.776 to 0.803, on every size; optional-jump top-1 4.36% to
  6.29% with no loss on moves that stayed local. The state of the nearby
  work carries almost all of it. Harness:
  `analysis/mentation_eval/optional_jumps.py`.
- `reference/jump-landing-2026-12-14.md` — where a jump lands: 31 facts
  that differ between the jump candidates of one position, as committed in
  advance (exploratory: the held-out games were already used): held-out
  log-loss `-0.0101 [-0.0111, -0.0090]` nats per move above the jump
  gate, two thirds of it in where the jump lands. Given the jump, the
  landing square is ranked first about half the time; a model fit on jumps
  alone adds 2 to 3 points, the landing facts about one more; forced jumps
  gain about 2 points of top-1. Of the optional jumps the model misses,
  the landing was right in 2,801 and wrong in 3,218. Harness:
  `analysis/mentation_eval/jump_landing.py`.
- `reference/two-stage-jumps-2026-12-14.md` — a complete two-stage
  next-move model, as committed in advance (exploratory: the held-out
  games were already used): fitting stays and jumps apart lowers held-out
  log-loss over all scorable moves by `-0.0139 [-0.0154, -0.0126]` nats
  per move (top-1 `+0.45` points) over the best single model, half of it
  in which local move the player makes when a jump was also possible; the
  nested first stage shows no detectable gain on whether the player
  jumps. Harness: `analysis/mentation_eval/two_stage_jumps.py`.
- `reference/hand-slips-2026-12-14.md` — hand slips vs decisions among
  6,147 error clicks, from where in the square each landed (exploratory):
  0.32 (raw) of the identified ones are slips from an adjacent candidate,
  0.38 (calibrated) of those that can be calibrated; opened proven mines
  show no slip signature; flags beside a proven mine are mostly slips
  (0.77), flags on a proven-safe square beside a mine 0.47, rising from
  0.32 to 0.59 with pointer speed; guesses beside a safe square 0.14 to
  0.29 depending on the model, and 11.8% of them were pressed on the safe square and
  released on the guess (2.9% of correct reveals). Correct clicks lean
  toward the square played next. The replay's misclick label is right
  about 0.27 of the time on opened mines (raw model only), 0.49 to 0.79 on
  guesses, 0.81 to 0.84 and 0.95 to 0.97 on the two flag classes. Harness:
  `analysis/mentation_eval/hand_slips.py`.
- `reference/guess-levels-2026-12-13.md` — the matched top-1 contrast around
  a reveal guess split into the move before and the move after, as
  committed in advance: the move before is predicted `22.9 [19.0, 30.2]`
  points more often than before a matched counting reveal, the move after
  `7.3 [3.7, 13.4]` more often too, so the guess studies' top-1 fall comes
  from the move before the guess. Harness:
  `analysis/state_drift/guess_levels.py`.
- `reference/replay-index-2026-12-13.md` — an index of five replay signals
  from a session's first games against the first games' move tempo alone,
  predicting the rest of the session's move tempo on held-out play days
  with nested cross-fitting, as committed in advance: with one first game
  the index changes the held-out squared error by `-8.8% [-25.1, +12.9]`
  (no gain established); in the secondary three-game comparison its error
  was higher (`+9.6% [+2.1, +20.1]`). Harness: `analysis/state_drift/replay_index.py`.
- `reference/index-targets-2026-12-14.md` — exploratory follow-up on the
  same sessions: a fixed-weight (first principal component) index and a
  ridge path from a session's first games, against each measure's own
  first-game value, for the rest of the session's five core signals and
  loss share. The primary test (one first game, mean over the six
  targets) is `-6.5% [-12.3, +3.8]`: no gain established. Leads, not
  findings: a moderately shrunken five-signal index (ridge penalties 30
  and 100) lowers move surprise, detour share, and no-op share error by
  13% to 24% with pointwise intervals below 0; for the rest of a
  session's loss share no predictive gain is established. Harness:
  `analysis/state_drift/index_targets.py`.
- `reference/live-index-2026-12-15.md` — the frozen confirming test of
  the shrunken first-game index: on sessions starting at or after
  2026-12-18 08:00 UTC (run once there are 100 over 30 finish days), does
  ridge at penalty 100 on the first game's five core signals predict the
  rest of the session's move surprise, detour share, and no-op share
  better than each one's own first-game value, with the mean change over
  the three having a 95% play-day interval entirely below 0? Power from
  the exploratory sessions: 89% at the exploratory gain, 21% at half of
  it. Harness: `analysis/state_drift/index_confirm.py`; sample size:
  `index_power.py`.
- `reference/live-two-stage-2026-12-14.md` — the frozen confirming test
  of the hybrid two-stage next-move model: on traced Standard games ending
  at or after 2026-12-16 08:00 UTC (run once there are 200 over 7 finish
  days), does the hybrid lower the log-loss of the move played against
  `+gate + landing` and against `base`, each with a 97.5% paired
  game-bootstrap interval entirely below 0?
  Harness: `analysis/mentation_eval/two_stage_confirm.py`.
- `reference/two-stage-confirm-result-2026-12-24.md` — that test's run:
  both contrasts confirmed on 31,822 moves of 466 games: `-0.0134
  [-0.0153, -0.0114]` nats per move against `+gate + landing` and
  `-0.0456 [-0.0494, -0.0419]` against `base`.
- `reference/two-stage-window-2026-12-24.md` — exploratory: fitted only
  on the app readout's window (the newest 20,000 positions), the hybrid
  keeps 93% of its gain over `base` (`-0.0426 [-0.0462, -0.0392]`) on the
  same confirming games. At that window Expert fits 0.069 nats per move
  worse than on all its history, a reason to measure larger, sliding
  Expert windows.
- `reference/two-stage-readout-bench-2026-12-24.md` — exploratory, before
  moving the replay's next-move readout to the hybrid: refitted on the
  hybrid's probabilities, the chance of another move stays as calibrated
  as today's, and the readout's log loss on moves with candidates falls by
  `-0.0407 [-0.0440, -0.0374]`. A JS port
  (`analysis/mentation_eval/next-move-hybrid.js`) matches the Python
  features value for value; its fit takes 2.4 / 5.9 / 6.5 s in Node against
  today's 0.9 / 2.0 / 2.3 s. Matrices of several object shapes slow
  every later fit, so a port should give them one.
- `reference/drawn-grid-rerun-2026-12-24.md` — the hand-slip and
  landing-cue studies rerun on rows that map cursor samples through the
  drawn grid (6e0eb8a), against the code before it on the same extract: no
  finding changes (slip shares move by at most 0.021, the landing cue's
  top-1 gain by 0.03 points). On the larger extract the misclick label's
  precision on opened proven mines is `0.21 [-0.01, 0.38]` on the 101 of
  its 158 firings that can be judged, its interval now reaching zero.
- `reference/two-stage-expert-windows-2026-12-24.md` — exploratory: with
  the readout's window sliding as the app's does, Expert at 20,000
  positions predicts as well as on all its history (hybrid 1.1422 against
  1.1428), and windows of 40,000 and 80,000 do worse with either logit
  split (`+0.0036` to `+0.0236` nats per move) while their replay and fit
  take about 2 and 3.5 times as long. Larger windows win only while the
  20,000 window's logit holds no recent game.
- `reference/live-session-pace-2026-12-14.md` — the frozen confirming test
  for the session-pace study's one candidate: on traced Intermediate wins
  ending at or after 2026-12-14 08:00 UTC (run once there are 165 over 12
  play days), does
  adding the same-size session pace to time left's
  `pace+form+board+remaining` lower the MAE, with a play-day interval
  entirely below 0?
- `reference/live-time-left-confirm-2026-12-24.md` — the frozen confirming
  test for time left's covered-board features: on traced Standard wins
  ending at or after 2026-12-11 08:00 UTC (through the first finish day with
  60 Expert wins), does `pace+form+board+remaining` lower the MAE against
  `pace+form+board` on Intermediate and on Expert, each with a paired
  95% win-bootstrap interval entirely below 0?
  Harness: `analysis/solve_time/time_left_confirm.py`.
- `reference/time-left-confirm-result-2026-12-24.md` — that test's one
  run: not confirmed on either size. The MAE change was `-0.13 s [-0.33,
  +0.07]` on 74 Intermediate wins and `-0.56 s [-1.24, +0.04]` on 63
  Expert wins. By a normal approximation from this run's spread, a second
  test would need about 170 new Expert wins for 80% power if the true
  change is -0.56 s.
- `reference/live-time-left-2026-12-10.md` — predicting the time left
  partway through a win, at checkpoints of completed 3BV, on held-out wins:
  pace-only extrapolation is worst (MAE `1.62 / 4.77 / 14.0` s); a fitted
  pace cuts it `39% / 35% / 21%`; board features help early on Beginner and
  Intermediate; recent form adds nothing; an exploratory follow-up with
  features of the covered part (logic solve from the position, spread,
  clusters) brings the total cut to `51% / 41% / 29%`; at 90% done the error
  stays `21–30%` of the time left. Per-checkpoint 80% ranges cover
  `75–91%`. Harness: `analysis/solve_time/`.
- `reference/solve-time-prediction-2026-12-10.md` — held-out prediction of
  won-game solve time from the board (`719 / 825 / 306` traced Beginner /
  Intermediate / Expert wins, rolling-origin and latest-20% schemes, 95%
  bootstrap intervals, 80% prediction intervals): board R² on log time
  `0.59 / 0.23 / 0.02`, flow time (stalls over 3 s removed) `0.64 / 0.35 /
  0.19`; stalls carry `75%` of Expert log-time variance; the logic-solve
  pattern mix is the only group that matters beyond 3BV/ZiNi; recent form
  adds nothing. Harness: `analysis/solve_time/`.
- `reference/stalls-2026-12-15.md` — exploratory follow-up: every stall
  (press gap over 3 s) on 2,130 Intermediate and 3,513 Expert games joined
  to the position on the board during it. The position predicts which
  moves hold a stall (held-out log-loss `-0.0026 [-0.0035, -0.0014]` nats
  per move, fixed test), but a board model did not establish a better
  prediction of an Expert win's stall time (`-5.3% [-11.7, +1.1]`).
  Positions with no proven move or only whole-board proofs stall 25 and
  42 times as often as local ones on Expert, but the two
  counting-on-offer categories hold most stalls (89% Intermediate, 71%
  Expert), mostly area switches; interruptions are 2.5% of Expert stalls
  and 31% of their time. Harness:
  `analysis/solve_time/build-stalls.js`, `stalls.py`.
- `reference/stall-motion-2026-12-15.md` — exploratory follow-up on the
  stall study's stalls with a counting move on offer: the cursor during
  them and candidate age (moves since a square was first proven). Almost
  none is motionless (3 of 785); sweeps were not established as more common
  before area switches (`+8.8 points [-2.8, +21.7]`). Candidate age adds a
  small held-out gain in predicting which moves stall
  (`-0.0013 [-0.0030, -0.0002]` nats per move); stalls are 13 to 33 times
  as likely once the freshest counting move is 4+ moves old. When the move
  after a stall is a counting move (about half the time), it goes to
  left-behind work far more often (81.1% vs 34.3%,
  `+46.8 points [+43.0, +52.8]`); in descriptive follow-up breakdowns the
  gap stays within each category and with a young candidate on offer.
  These are associations; travel to farther, older squares and the
  category mix may explain part of them.
  Harness: `analysis/solve_time/build-stall-paths.js`, `stall_motion.py`,
  `stall_motion_posthoc.py`.
- `reference/stall-next-move-2026-12-15.md` — exploratory: predicting the
  move 2 s into an interval with no press, on 259 held-out stalled moves
  over 13 play days. Unchanged, the next-move model scores worse on them
  than a uniform guess (3.584 against 3.483 nats per move). Refitting on
  stalled moves lowers log-loss by `-0.696 [-0.971, +0.124]` (top-1 14.7%
  to 31.7%; not established). The cursor during the stall adds an
  established `-0.423 [-0.693, -0.328]` (top-1 to 48.3%), with the gain on
  moves pressed within 1.5 s of the prediction. Harness:
  `analysis/mentation_eval/build-stall-cursor.js`, `stall_next_move.py`.
- `reference/live-stall-next-move-2026-12-15.md` — confirmation spec, frozen
  before any confirming game: on stalled moves of Intermediate and Expert
  games ended at or after 2026-12-17 08:00 UTC (800 games over 20 finish
  days), does the stall-fit model with the cursor (M2) beat the next-move
  model (M0) and the refit without the cursor (M1)? Two contrasts at 97.5%
  over finish days; run once with `analysis/mentation_eval/stall_confirm.py`.
- `reference/mentation-eval-2026-12-10.md` — second held-out next-move
  measurement on the same split: jumps (3+ cells) are two-thirds optional and
  mostly return to recent work, so return-to-work, relative-distance,
  direction-of-travel, work-density, and cursor-dwell features lift top-1 to
  `50–53%` (`+1.4–3.2` points; fresh moves `64% → 70.5%` on Expert) but jumps
  only `20% → 21.5%`; earlier cursor dwell does not mark the jump area; the
  cursor `100 ms` before the press lifts top-1 to `74–81%` (jumps `79%`,
  detours `72%` on Expert), `200 ms` before to `54–59%`; per-group ablation
  and deciding-group shares (distance decides half the right picks and
  `81.5%` of wrong jump picks); per-move readout `explain.py`; prefix timing
  `MedAE 88 → 75 ms` on Expert.
- `reference/mentation-eval-2026-12-09.md` — first held-out baseline for
  next-move (cell + action) and press-to-press timing prediction over `6,770`
  traced Standard games (`357,370` moves, latest 20% of games held out per
  size): conditional-logit chooser `~50%` top-1 / `82%` top-3 vs `28–30%` /
  `66%` nearest-proven-move, `92–95%` top-3 inside local chunks but weak on
  jumps and detours; timing `MedAE 60–64 ms` given the move; interpretable
  weights for distance, deducible-since age, and transitions. Harness:
  `analysis/mentation_eval/`.
- `reference/mentation-model-2026-11-26.md` — empirical cognitive-mentation
  study across `140` Ernest Expert wins, `111` late Expert losses, `240`
  Beg/Int/Exp wins, and `175` stratified pro replays (`1.6` to `5.99 3BV/s`):
  press-to-press vs. trigger-to-trigger `±62 ms` bias audit (debunking the
  left-click hover artifact), exact `deducible-since` information-age pattern
  attribution, `2.0×` local cursor-reading loops (`8.2 s/win` over open clues),
  the monotonic `6.8% → 56.3%` eyes-ahead lookahead ladder, cognitive chunking
  and chunk-breaker budget, pre-death flow breakdown, `+340 ms` board-size
  clutter tax, and the 5-rule sub-board pattern trainer blueprint.
- `reference/sub60-iteration-program-2026-11-25.md` — master long-term
  research, development, practice, and experiment program consolidating the
  2026-11-25 performance review, mind-map audit, shipped Phase 0 tools, Tracks
  A–D (mind-map deepening, sub-board PLM/ARTS pattern trainer + 100-game
  Intermediate transfer harness, Shield `+20 s` & slow-pattern Early Bail,
  paired human-performance experiments), and the `/goal` iteration check-in loop.
- `reference/mind-map-and-coach-eval-2026-11-25.md` — follow-up empirical
  audit of `12,752` games (`450` traced wins across Beginner/Intermediate/Expert
  plus `23` initial Coach games): weekly top-3 3BV/s peaks, physical vs. habit
  breakdown of Coach no-ops, cross-size technique/pattern speed map,
  exhaustive `4/5/6/7` skip and hover audit, trace-derived visual-check and
  frustration signals, rigorous No-Mark sharpening check (`N=2` on long Int/Exp
  blocks), and skill-acquisition literature synthesis (Blocked→Interleaved,
  Kellman PLMs, Mettler & Kellman ARTS).
- `reference/deep-performance-review-2026-11-25.md` — full back-review of
  12,718 saved games, 229 traced Expert wins, 111 recent late Expert losses,
  and 329 saolei.wang pro replays (up to 5.99 3BV/s): three-month plateau
  diagnosis, fast vs slow days and games, warm-up and 90-minute fatigue curves,
  style-neutral local-stall vs early-bail test, lookahead deficit, and proposed
  live coaching detectors for practice modes.
- `reference/expert-speed-training-2026-09-26.md` — evidence behind the Expert
  under-60-seconds training plan: the player's measured diagnosis (input
  replay, removable inputs, run conversion, openings), Minesweeper strategy
  and solver sources, and skill-acquisition findings on deliberate practice,
  spacing, and daily dose.
- `reference/mode-switch-2026-09-28.md` — the study behind the switch cost
  line under game data: the pre-registered estimate of the time a button switch costs
  (flag versus click or chord), its distance pattern, held-out
  confirmations, switch frequency against speed, and a between-player check
  on the replay corpus.
- `reference/skill-comparison-2026-09-26.md` — plan v2 study design and pilot:
  the player's replayed wins against 60 published saolei.wang expert replays
  in four time bands, measured identically (economy, reaction, travel, hover,
  pauses), with caveats and next steps.
- `reference/mouse-motion-metrics.md` — 2026-08-20 survey of mouse-motion
  characterization across psychometrics, biometrics, clinical assessment,
  and esports, with a tiered proposal for per-game measurements. All four
  systems are implemented in-page since 2026-08-20 ([Motion
  stats](../docs/product/motion-stats.md)): the biometrics session set, the mousetrap psychometric
  measures, the Hevelius-style clinical features, and the survey's own
  Tier 1/2 waste measures. The offline pipelines under `analysis/` remain
  the reference implementations where they exist.
- `reference/hevelius/` — 2026-08-20 deep dive on Hevelius (Gajos et al.,
  mouse-based motor assessment, 32 trajectory features): papers,
  supplementary methods, and `FEATURES.md`, which enumerates all 32 feature
  definitions with a mapping onto our raw input traces (named assumptions,
  computability classification, normalization and longitudinal notes).
- `reference/esports-mouse-training.md` — 2026-08-20 survey of out-of-game
  aim-training tools (KovaaK's, Aimlabs, Voltaic, Aimer7), documented pro
  usage, uptake and persistence numbers, and the peer-reviewed evidence on
  efficacy; every number labeled documented / company claim / tracker
  estimate / community claim.
- `reference/minesweeper-online-ng-medium-2026-08-19.png` — minesweeper.online
  NG mode (Medium), showing the given starting position (green X) and
  difficulty tabs Easy/Medium/Hard/Evil.
- `reference/board-metric-definitions.md` — 2026-09-21 definitions and
  reference calculations for fixed board measures (3BV, exact minimum chord
  clicks versus ZiNi heuristics, work spread, clue-width closure), with the
  executable `board-metric-calculators.js` and research-only
  `board-metric-searches.js` (C*/RCW); neither is loaded by the game.
- `reference/board-difficulty-review.md` — 2026-09-21 review separating board
  rarity, conditional solve performance, workload, logic, and chance, with
  primary online sources and proposed measurements.
- `reference/board-structure-research.md` — 2026-09-21 review of the 0–1
  share, zero-opening coverage, and declined deduction-coverage descriptors;
  `board-structure-metrics.js` holds its exact research calculators.
- `reference/ranks-won-review.md` — 2026-09-21 ranks-won visibility review
  and the period-summary scope decision that followed it.
- `reference/replay-experiment.md` — design notes (unbuilt) for covert
  replays inside ordinary play and the skill/luck decomposition.
- `reference/stash-review-2026-09-22.md` — archived review of the pre-PR-1
  stash (recovered reporting work, superseded chart changes, and retired
  heartbeat proposal).
- `reference/jsminesweeper.md` — 2026-11-02 review of David N Hill's
  JSMinesweeper solver (exact layout counting, dead squares, 50/50
  detection, its guess heuristic, perfect play below 1,000 layouts) and
  what this game took from it that day: the exact counter behind the
  proof, the odds, and one-move life, and dead squares in perfect play's
  search.
- Pattern catalog: https://minesweeper.online/help/patterns
- Gameplay/3BV/NG help: https://minesweeper.online/help/gameplay
- Kaboom design writeup: https://pwmarcz.pl/blog/kaboom/
- Probabilistic solver: https://github.com/mrgriscom/minesweepr
