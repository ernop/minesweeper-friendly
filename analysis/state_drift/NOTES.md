# Internal-state drift

How the player's speed, chunk size, detours, move predictability, and error
modes shift with the play day, the time of day, the point in a session, and
the previous game's result. Results and findings:
[reference/state-drift-2026-12-10.md](../../reference/state-drift-2026-12-10.md);
the session-versus-day follow-up from `internal_state.py`:
[reference/internal-state-2026-12-13.md](../../reference/internal-state-2026-12-13.md)
(snapshot `internal-state-2026-12-13.json`).

Every fact treated as known before a game (previous result, games into the
session, earlier-today means, today's form, recent form) counts only games
finished before that game started: one Expert win stayed open in another
tab while 10 other games finished. The dated snapshots
`results-2026-12-10.json` and `results-2026-12-12.json` predate that fix.
Rerunning `drift.py` on the 2026-12-12 data moves one game from "previous
lost" to "first of session", changes the stall-share carryover (the
correction in `reference/state-drift-2026-12-10.md`), moves held-out R² on
log time by at most 0.004, and moves the pattern-found "after a win"
interval in `reference/pattern-knowledge-2026-12-12.md` from
`[-2.4, +2.6]` to `[-2.4, +2.5]`.

## Pipeline

It reads the git-ignored data folder of
[analysis/mentation_eval](../mentation_eval/NOTES.md) (`history.json`,
`play-spans.json`, `steps.jsonl.gz`) and of [analysis/solve_time](../solve_time/NOTES.md)
(`solve-boards.jsonl`), and uses the mentation_eval venv.

1. **Style per win** (`build-style.js`, Node): runs the shipped
   `MindMap.analyzeGame` on every traced Standard win with the pointer scan
   on. The Training page turns the scan on for Expert only, for speed; the
   definitions do not depend on board size. It writes `style-wins.jsonl`:
   effective moves, chunks and the moves in them, and moves with a detour.
2. **Drift** (`drift.py`): one row per Standard game whose record carries
   its local UTC offset (2026-09-26 on).
   - **State facts:**
     - *Play day:* local date of the start, with the day running from 04:00
       to 04:00. No game starts between 04:00 and 06:00.
     - *Time-of-day band:* by local start hour.
     - *Session:* a run of play with no more than 15 idle minutes between
       intervals. The intervals are finished games of any mode plus every
       board put into play, including abandoned ones (`play-spans.json`,
       recorded since 2026-10-12). Each game gets its minutes into the
       session, the session's total length, and whether the previous
       finished game in the session was won, lost, or there was none.
   - **Outcomes:**
     - *Wins with a trace:*
       - flow-time residual: log(solve time minus press gaps over 3 s)
         minus the solve-time board model's prediction.
       - share of the time in those stalls.
       - mean chunk length.
       - detour rate.
     - *Games with a trace:*
       - next-move top-1 rate of the mentation logit.
       - think-time residual: mean log press gap minus the timing model's
         prediction for each move.
       - Both need at least 10 scored moves.
       - pattern found: the share of the game's decided stuck episodes
         (`analysis/mentation_eval/patterns.py`) in which the player found
         a pattern; games with at least one.
     - *All games:*
       - loss.
       - misclicks per 100 board-changing clicks.
       - no-op share of clicks.
   - **Model residuals are cross-fitted:** five time-ordered blocks, each
     scored by a model fit on the other four.
   - **Analyses:**
     - `effects`: per outcome, one least-squares fit on board size, a linear
       trend, time-of-day band, minutes into the session, session length,
       and the previous result. Each factor's reference level is its most
       common level. 95% intervals come from resampling whole play days
       (2,000 draws).
     - `carryover`: correlation of each game's size-centred outcome with the
       mean of the same day's earlier games (at least 3), against the
       previous play day's mean.
     - `patternDays`: whether stuck-episode find rates differ between play
       days more than chance. Each day's episodes are pooled (a per-game
       share rests on about 5 episodes, too noisy for `carryover` to show
       a small day state), the episode-weighted spread of day rates around
       each size's rate is compared with 2,000 shuffles of games between
       days of the same size. The excess (observed minus mean shuffled
       spread) is given as its square root, a summary rather than an
       estimate of a day state's size. The test finds day association; it
       does not separate an internal state from day-to-day differences in
       the boards, and a test that finds nothing does not show absence.
     - `heldOutState`: rolling-origin solve-time prediction (as in
       solve_time), the board model against two additions known when a
       game starts:
       - `board+state`: time-of-day band, minutes and games into the
         session, and the previous result. Session length and the trend are
         left out: one is known only afterwards, the other is not a state.
       - `board+today`: the same day's earlier wins' mean log flow time per
         3BV against the 20 wins before that day, with a has-earlier-wins
         column.

       Differences have paired bootstrap intervals.
     - `withinGame`: per move, the next-move top-1 hit, the think-time
       residual, and whether a no-op click came just before it. Each game is
       compared with itself: each third of the game (by safe squares open)
       against its middle third, and the 5 moves before its final move
       against its earlier moves. Wins and losses are kept apart; intervals
       resample games.
   - **Player state tags:** the same fits with one column per tag used on at
     least 100 games are written only to `drift-state-tags.json` in the data
     folder. The tags are personal context, so whether any of that is
     published is the creator's decision.

3. **Internal-state structure** (`internal_state.py`, exploratory): what a
   game-identical replay shows about state, from trace behavior only (no
   player state tags). Per-move signals are cross-fitted over five
   contiguous blocks of whole play days; every interval resamples play days.
   It has no primary contrast and no multiplicity control, so each 95%
   interval holds for its own contrast only.
   - **Timescales:** a game's size-centred outcome against the previous game
     of its session (lag 1), the session's games two or more back, earlier
     sessions that play day, and the preceding play day (the play day just
     before, with any game; a game whose preceding play day holds fewer than
     3 games with the outcome gets no value and is counted, never matched to
     an older day). Also lag decay within sessions (lags 1 to 20). The
     session window and the lag decay are split by whether the earlier
     game is on the target's board size, with a paired comparison on
     targets having at least 3 of each and their mean games back; the
     per-move models are fitted per size, so a cross-size association is
     a robustness check that does not exclude model error the sizes share
     (features they all lack, similar positions). Session indices count
     finished games of any mode in the order they finished.
   - **Structure:** same-game and day-mean correlations, PCA of the core
     replay signals, and cross-measure carryover (earlier today's X against
     this game's Y, beside the preceding play day's X).
   - **Readability:** within-game autocorrelation at lags 1 to 20, each game
     demeaned, reported above the exact expectation of the same statistic
     with the game's moves shuffled (so between-game differences and the
     demeaning bias drop out; a within-game trend still counts as waves);
     prefix-to-remainder split reliability inside a game; and the first K
     games' move tempo and surprise against the rest of the session or play
     day (games with both signals). A game counts at a lag only with a
     lagged pair and some spread; the excess is a normalized covariance,
     not a bounded correlation.
   - **After events:** stalls over 3 s, survived guesses, pointer detours
     (from the pointer annotation, unknown where there is none), and no-op
     clicks. The change from move `t-o` to `t+o` (offsets 1, 2, 3-5) at
     event moves minus the same change at the game's other moves. Mirrored
     windows give zero in expectation when play is stationary and
     time-reversible, even when an event is selected on the measured value
     (`test_internal_state.py` checks an AR(1) series with no effect, and
     that reversing a game negates the contrast). Play that differs forward
     and backward can still show as an effect: move tempo is fitted on the
     previous move's kind, opened squares, and fresh options, which differ
     before and after events; so can changing trends or values missing on
     one side. Think time is left out, being fitted on the previous gap,
     which a stall lengthens. Losses drop their final 5 moves.
4. **Session pace for prediction** (`session_pace.py`): whether the
   session's pace, other board sizes included, predicts better than the
   play day's or the same size's alone.
   - **Pace of a Standard win:** log(ms per 3BV) minus its size's recent
     form at its start (`solve_time.recent_form`), so sizes compare and no
     fitted model is involved; wins with fewer than 20 earlier wins of
     their size have none.
   - **Terms:** a game's shrunk mean pace, sum / (n + 5), over the wins
     finished by its start in four pools: its session (no idle break over
     15 minutes, any mode) or its play day, each over the same size or all
     three sizes. Only games with a UTC offset (a play day) are used, in
     training and held out.
   - **Comparison, fixed before any held-out result was read:** each term
     added alone to solve time's `board+form` (holdout and rolling origin),
     time left's `pace+form+board+remaining` (its split), and the timing
     model given the move (`evaluate.split_games`). Held-out MAE change of
     each term against the model without it, and of "session, all sizes"
     against each other pool; 95% intervals resample held-out play days.
     `test_session_pace.py` checks the terms on a hand-built history.
     Results: [reference/session-pace-2026-12-13.md](../../reference/session-pace-2026-12-13.md).
     The Intermediate same-size candidate's confirming test is frozen in
     [reference/live-session-pace-2026-12-14.md](../../reference/live-session-pace-2026-12-14.md)
     and implemented by `session_pace_confirm.py`. It raises until there are
     165 candidate wins over 12 finish days (at UTC-8), and unless the
     extract was taken after the endpoint's end time T, in one read
     transaction, with nothing pending (`extract.json`, which also lists the
     extract's traces), and `solve-progress.jsonl` and `solve-boards.jsonl`
     were rebuilt from that extract; count them with
     `../solve_time/confirmation_count.py` (~1 s). Its one output holds the
     scored wins' finish times under `manifest`; commit only the rest:
     `python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); d.pop("manifest"); print(json.dumps(d, indent=1))' data/session-pace-confirm.json`.
5. **Guesses against matched reveals** (`matched_events.py`): whether the
   slower, less predictable next move after a survived guess (step 3's
   after-event contrast) holds against counting reveals that opened as many
   squares, so that the opened board cannot explain it.
   - **Moves and changes:** step 3's: games with a play day, losses without
     their final 5 moves, each move's mirrored change (after minus before)
     at offsets 1, 2, and 3-5 in the cross-fitted move tempo, next-move
     top-1, and surprise.
   - **Contrast, fixed before it was run:** mean change at survived guesses
     minus at control moves within strata, weighted by each stratum's
     guesses, over strata holding both. Controls: all other moves (by board
     size); counting reveals (by size); counting reveals by size and exact
     squares opened (primary); and also by third of the game. 95% intervals
     resample play days.
   - **Primary test:** offset 1 against the primary control; the slowdown
     holds if the move-tempo interval lies above 0, the top-1 drop if the
     top-1 interval lies below 0.
   - **Added after the primary result was read (exploratory):** over half
     the survived guesses are flags, which open nothing and so have no
     counting reveal to match. `by_guess_kind` compares reveal guesses with
     counting reveals, and flag guesses with all other moves and with
     flags that are not guesses (by board size).
   `test_matched_events.py` checks the opened count, agreement with step 3
   on one game, and the strata on hand-built moves.
   Results: [reference/matched-events-2026-12-13.md](../../reference/matched-events-2026-12-13.md).
6. **Guesses against reveals with as many proven moves next**
   (`proven_moves.py`): whether step 5's change after a reveal guess holds
   when the next position also offers as many proven moves (the next
   move's candidates: chord-ready numbers, squares proven safe or proven
   mines, any deduction level).
   - **Moves, changes, and contrast:** step 5's, with reveal guesses as
     events and counting reveals as controls.
   - **Strata, fixed before it was run:** board size with exact squares
     opened (step 5's primary); with the exact proven moves next; with both
     (primary); and with both and the game third.
   - **Primary test:** offset 1 against the primary control; the slowdown
     holds if the move-tempo interval lies above 0, the top-1 drop if the
     top-1 interval lies below 0.
   `test_proven_moves.py` checks the proven-move count and the strata on
   hand-built moves.
   Results: [reference/proven-moves-2026-12-13.md](../../reference/proven-moves-2026-12-13.md).
7. **Guesses against reveals that leave as many new proven moves**
   (`new_candidates.py`): whether step 6's larger top-1 fall around a
   reveal guess holds when the next position's candidates are also matched
   on how many are new (first proven, or first ready to chord, at that
   position: age 0, the timing model's new-candidate count), since the
   next-move model ranks partly by how long a candidate has been proven.
   - **Moves, changes, and contrast:** step 6's.
   - **Strata, fixed before it was run, all within board size:** squares
     opened with proven moves next (step 6's primary); new proven moves
     next; proven moves next with new; and squares opened, proven moves
     next, and new (primary).
   - **Primary test:** the top-1 change at offset 1 against the primary
     control; the drop holds if its interval lies below 0.
   - **Added after Codex audit 398 (exploratory):** the primary and the
     control without new proven moves matched different guesses, so
     `common_cohort` runs both on the guesses the primary matched.
   `test_new_candidates.py` checks the new-candidate count, the strata, and
   the common cohort.
   Results: [reference/new-candidates-2026-12-13.md](../../reference/new-candidates-2026-12-13.md).
8. **The move before and the move after a guess** (`guess_levels.py`):
   step 7's offset-1 change is the value at the move after minus at the
   move before (`change_table`'s `before1` and `after1`, both finite), so
   on the same matched moves and weights its contrast splits exactly into
   an after contrast minus a before contrast; the script checks the
   identity.
   - **Fixed before it was run:** step 7's events, controls, and primary
     strata; the same play-day draws for the change and both levels.
   - **Primary tests (top-1):** the move before a reveal guess is predicted
     more often than before a matched counting reveal if the before
     interval lies above 0; the move after less often if the after
     interval lies below 0. Move tempo and surprise are secondary.
   `test_guess_levels.py` checks the level columns and the split.
   Results: [reference/guess-levels-2026-12-13.md](../../reference/guess-levels-2026-12-13.md).
9. **A replay index from a session's first games** (`replay_index.py`):
   does an index of the five core replay signals (move tempo, tempo
   spread, surprise, detour share, no-op share) from a session's first
   games predict the rest of the session's move tempo better than the
   first games' move tempo alone?
   - **Nested cross-fitting:** the outer folds are the 5 play-day folds.
     For outer fold k, games on fold k get signals from models fitted on
     the other 4 folds, and games on fold j from models fitted on the 3
     folds outside {j, k}. No signal used for fold k comes from a model
     that saw it. That makes 15 fits per board size; sessions never span a
     play day.
   - Signals are centered per board size by the training games' means.
     Least squares with an intercept fits a tempo-only model and the
     five-signal index on training sessions; both predict the held-out
     sessions.
   - **Fixed before it was run:** the score is the held-out sum of squared
     errors over all outer folds. The change is index minus tempo-only, as
     % of tempo-only, with a play-day bootstrap.
   - **Primary test (the first game, n = 1):** the index predicts better if
     the interval lies below 0. n = 2, 3, 5 and the correlations are
     secondary.
   `test_replay_index.py` checks the fold rule, the training-only
   centering, the fit, and the bootstrap.
   Results: [reference/replay-index-2026-12-13.md](../../reference/replay-index-2026-12-13.md).
10. **A fixed-weight or shrunken index, on more targets**
   (`index_targets.py`, exploratory: every game was already used by steps
   1-9): does an index of a session's first games predict the rest of the
   session better than each measure's own first-game value, for the five
   core signals and loss share?
   - Sessions, games, nested signals, and centering are step 9's. Each
     prefix signal is divided by the training games' standard deviation.
   - **Predictors:** own (least squares on the target's own prefix value);
     own + PC1 (adds the first principal component of the training games'
     scaled signals, loadings fitted without the target, one extra
     weight); ridge on the five scaled signals (plus own loss for loss
     share) at each of 9 fixed penalties, every one scored on the outer
     held-out sessions and reported as a path (no penalty is chosen from
     the data, so no inner validation shares preprocessing or model fits
     with the days it validates on).
   - A session's "first game" is its first game carrying all five
     signals; loss share counts only such games, so a game too short to
     carry them (often an early loss) is in no session.
   - **Fixed before it was run:** held-out squared error over the 5 outer
     folds; change against own as % of own; play-day bootstrap with the
     same resamples for every target.
   - **Primary test (n = 1):** the mean over the six targets of own +
     PC1's change; the fixed-weight index predicts better if the interval
     lies below 0. Per-target changes, the ridge path, other prefixes,
     and the loadings are secondary. Own for move tempo must reproduce step 9's
     tempo-only error.
   `test_index_targets.py` checks the fold rule, training-only centering,
   scaling and loadings, the loss columns, the ridge fit, the pooled
   bootstrap, and the match with step 9.
   Results: [reference/index-targets-2026-12-14.md](../../reference/index-targets-2026-12-14.md).
11. **Confirming the shrunken first-game index** (`index_confirm.py`,
   frozen in [reference/live-index-2026-12-15.md](../../reference/live-index-2026-12-15.md)):
   on sessions that start at or after 2026-12-18 08:00 UTC, does ridge at
   penalty 100 on the first game's five scaled signals predict the rest
   of the session's move surprise, detour share, and no-op share better
   than each one's own first-game value (mean change over the three)?
   - Step 9's nested cross-fitting becomes one split: the training games'
     play days form 4 folds, and the confirming games are a fifth fold
     whose signals come from models fitted on every training game
     (`replay_index.fold_signals`, which step 9's `nested_signals` also
     uses). Step 10's `outer_samples` then builds the sessions with the
     confirming games as its held-out fold.
   - Eligibility (all five signals) is counted from the replayed moves
     before any model, so the endpoint (100 sessions over 30 finish days)
     reads no outcome. The script raises if the computed signals disagree.
   - It reuses `two_stage_confirm.py`'s closed-extract checks and its
     run from a checked byte snapshot.
   - `index_power.py` (exploratory, on step 10's held-out sessions) gives
     the sample size: power for 40 to 250 sessions at penalties 30 and
     100, at the exploratory gain and at half of it with the same noise.
   `test_index_confirm.py` checks the pins and their import closure,
   eligibility, inputs before T, the cutoff and session rules, the
   endpoint, training-game selection, that no model fit behind any signal
   sees a confirming row, the predictors, and the interval.

## Run

```
cd analysis/mentation_eval                    # its venv and data folder
node ../solve_time/build-boards.js data       # if not already built
node ../state_drift/build-style.js data       # ~25 s
.venv/bin/python ../state_drift/drift.py data data/drift-results.json
.venv/bin/python ../state_drift/internal_state.py data data/internal-state.json   # ~8 min
.venv/bin/python ../state_drift/test_internal_state.py   # ~1 min
.venv/bin/python ../state_drift/session_pace.py data data/session-pace.json   # ~25 s, 4.5 GB
.venv/bin/python ../state_drift/test_session_pace.py
.venv/bin/python ../state_drift/session_pace_confirm.py data data/session-pace-confirm.json   # once, at the endpoint
.venv/bin/python ../state_drift/test_session_pace_confirm.py
.venv/bin/python ../state_drift/matched_events.py data data/matched-events.json   # step 3's per-move fits
.venv/bin/python ../state_drift/test_matched_events.py
.venv/bin/python ../state_drift/proven_moves.py data data/proven-moves.json   # ~4 min, 11 GB
.venv/bin/python ../state_drift/test_proven_moves.py
.venv/bin/python ../state_drift/new_candidates.py data data/new-candidates.json   # ~4 min, 11 GB
.venv/bin/python ../state_drift/test_new_candidates.py
.venv/bin/python ../state_drift/guess_levels.py data data/guess-levels.json   # ~4 min, 11 GB
.venv/bin/python ../state_drift/test_guess_levels.py
.venv/bin/python ../state_drift/replay_index.py data data/replay-index.json
.venv/bin/python ../state_drift/test_replay_index.py
.venv/bin/python ../state_drift/index_targets.py data data/index-targets.json
.venv/bin/python ../state_drift/test_index_targets.py
.venv/bin/python ../state_drift/index_power.py data data/index-power.json   # ~9 min, 11 GB
.venv/bin/python ../state_drift/test_index_confirm.py
# index_confirm.py runs once, at the endpoint, from a worktree of its freeze commit:
# see reference/live-index-2026-12-15.md, "Running it once".
```

`results-YYYY-MM-DD.json` beside this file is a committed snapshot of
`drift-results.json` (aggregates only). `tests/mind-map-test.js` holds the
style builder's known answer.
