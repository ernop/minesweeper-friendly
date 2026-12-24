# Board solve-time prediction

Held-out prediction of a won Standard game's solve time from its finished
board and first click, with error bars. Results and findings:
[reference/solve-time-prediction-2026-12-10.md](../../reference/solve-time-prediction-2026-12-10.md).

Recent form counts only wins finished before the game started: one Expert
win stayed open while 10 other Expert games finished in another tab. The
dated snapshots `results-2026-12-10.json` and `time-left-2026-12-10.json`
predate that fix; on the 2026-12-12 data it changes only Expert results,
time-left mean errors by at most 15 ms and interval ends by at most 47 ms.

## Pipeline

It reuses the extraction and Python venv of
[analysis/mentation_eval](../mentation_eval/NOTES.md): `extract_idb.py`
writes `history.json` and `traces.jsonl.gz` into a git-ignored data folder,
and both scripts here read and write that folder.

1. **Board features** (`build-boards.js`, Node): for every traced
   `9x9/10`, `16x16/40`, `30x16/99` `@standard` win, the finished layout comes
   from the trace's `finalBoard` (as the game's board-metrics backfill reads
   it) and the first click from `TrainingCore.replay`. The solve time comes
   from the matching history record; its 3BV must equal the board's 3BV, or
   the build throws. It writes `solve-boards.jsonl`, one line per win:
   - shipped and research board measures: 3BV, openings, isolated safe
     cells, 3BV spread, minimum spanning tree length of the work
     (`reference/board-metric-calculators.js`), ZiNi and HZiNi (`zini.js`),
     zero-opening coverage, 0–1 share, largest opening, remaining work
     clusters (`reference/board-structure-metrics.js`), the count of safe
     cells per clue number, and the first click's flood size.
   - one- and two-clue deduction from all zeros (`deductionClosure`):
     unsolved safe cells and rounds.
   - `solve`: a canonical logic-only solve from the first click. Each round
     opens every cell `GuardianAngel.proveLevels` proves safe and counts it
     at the proof level that first proved it (mines too). When nothing is
     provable, it opens the lowest-index safe cell touching the open area
     and counts a forced guess.
   - `longPressGapsMs`: every press-to-press gap of 1 s or more (`ldown` or
     `rdown` to the next), for the flow-time target.

   Older untraced wins are left out: about 100 per size (19 on Expert)
   could be rebuilt from seed and first click, and keeping a second board
   source for them is not worth it.
2. **Evaluate** (`solve_time.py`): two targets on a log scale.
   - `solveTime`: the record's solve time.
   - `flowTime`: solve time minus every press gap over 3 s (stalls).

   Models are ridge regressions on standardized features. The ridge strength
   comes from forward-chaining cross-validation inside the training wins:
   `median`, `bv3`, `workload` (3BV, ZiNi, HZiNi), `board` (all board
   groups), and `bv3+form` and `board+form`. Form is the player's median log
   time per 3BV over the last 20 wins on that size finished before the game
   started, from the full history.

   Two held-out schemes:
   - `holdout`: the latest 20% of wins.
   - `rollingOrigin`: wins in five time-ordered blocks; blocks 3–5 are each
     predicted by a model fit on all earlier blocks, and the predictions are
     pooled. Its intervals are tighter, and the group ablation runs on it.
   - `check_chronological` raises if a split, or a forward-chaining fold
     inside its training wins, trains on a game that ended after one of its
     held-out games started (a board left open in another tab); time-left
     (on the games with checkpoint rows, the ones its fit uses) and the
     drift study's held-out models use it too.

   Error bars:
   - 95% bootstrap intervals (2,000 resamples, fixed seed) for MAE, median
     absolute error, and R² on log and on ms.
   - An 80% prediction interval per game from out-of-fold training
     residuals, with its held-out coverage.

## Stalls (exploratory, 2026-12-15)

What press-to-press gaps over 3 s (stalls) come from, and whether the
position on the board or the board itself predicts them. The full design,
fixed before the run, is the docstring of `stalls.py`.

1. **Moves and gaps** (`build-stalls.js`, Node, all cores): replays every
   traced Intermediate and Expert Standard game, won or lost, through
   `NextMove.gameRows` with its own hooks (no pinned file is edited) and
   writes `stall-moves.jsonl.gz`: per move, its interval, the move, the
   proven candidates on offer with their proof levels, the squares the
   previous move opened, and the interval's unfocused and off-board time;
   per press-to-press gap of at least 1 s, the move whose interval holds
   the largest part of it (a button held for seconds belongs to the move it
   decided), its part before the clock started (when the first reveal took
   effect), and its unfocused and off-board time. Off-board time follows
   every layout change, not only cursor samples. Child processes, not worker threads, because
   `build-steps.js`, whose module loader it reuses, runs as a worker when
   required from one.
2. **Analysis** (`stalls.py`):
   - each stall's category (interrupted, off board, no proven move,
     whole-board proof only, overlap proof only, area switch, local with a
     counting move on offer) and each category's stall rate;
   - primary P1: whether the position predicts which moves hold a stall
     (held-out log-loss, rolling origin);
   - primary P2: whether the board predicts an Expert win's stall time
     (held-out squared error of log(1 + stall seconds));
   - secondary: other cuts and sizes, and a two-part solve-time
     prediction.
   A game's stall time counts only time after the clock started; every
   win's whole-gap stall time must equal `solve_time.py`'s, which counts
   whole gaps.
   Results: [reference/stalls-2026-12-15.md](../../reference/stalls-2026-12-15.md);
   snapshot `stalls-2026-12-15.json` (aggregates only).

## Stall motion and candidate age (exploratory, 2026-12-15)

What the cursor does during stalls with a counting move on offer, and
whether candidate age (deducible-since: moves since a square was first
proven) explains stalls and the move played after them. The full design,
fixed before the run, is the docstring of `stall_motion.py`.

1. **Ages and paths** (`build-stall-paths.js`): runs `build-stalls.js`'s
   `buildGame` on the same games (so rows and gaps match `stall-moves`
   line for line) and writes `stall-paths.jsonl.gz`: per move row, each
   candidate's age; per gap over 2 s, the cursor path in board-cell units,
   with a point at every sample and every layout change, the latter
   flagged so board movement (scroll, resize) is not read as hand
   movement. `build-stalls.js`
   shares its forked-child runner (`run`, `childLoop`) and now returns
   each candidate's age from `buildGame`. Its own output is unchanged:
   the rebuilt `stall-moves.jsonl.gz` matched the earlier one line for
   line.
2. **Analysis** (`stall_motion.py`), on the stall study's easy stalls
   (area switch and local, counting move on offer):
   - motion over the stall less its last second: motionless (path under
     1 cell), sweep (more than 3 cells from the straight line between the
     cursor's own positions at the window's start and end), or localized.
     The square played does not enter, so equal paths get equal types;
     straight travel adds nothing. Stalls whose window holds board movement
     are counted and left out;
   - primary P1: sweep share before area switches minus before local
     moves (search for where to go next predicts more). Back-and-forth
     that stays within the start-to-end segment adds nothing, which can
     hide search before area switches, so a negative result reads as not
     established;
     sensitivity runs vary the approach cut (0.5 s, 2 s) and use the
     distance from the start instead;
   - primary P2: whether age features lower the held-out log-loss of
     stall occurrence beyond the position model, on positions with a
     counting move on offer;
   - primary P3: whether moves after a stall are more often played on a
     left-behind candidate (age 4 or more) than moves with no stall,
     counting only moves whose every stall is easy;
   - secondary: sizes, cuts, sweep thresholds, motion shares, stall rate
     by youngest counting age, and the next-move model without its age
     features.
   The easy stalls at 3 s must number the stall study's.
3. **Follow-up** (`stall_motion_posthoc.py`, written after the single run,
   descriptive): P3 within each category and with a young candidate on
   offer, how often the move after a stall is a counting move, and path
   quartiles. It refuses to run unless its rows reproduce P3.
   Results: [reference/stall-motion-2026-12-15.md](../../reference/stall-motion-2026-12-15.md);
   snapshots `stall-motion-2026-12-15.json` and
   `stall-motion-posthoc-2026-12-15.json` (aggregates only).

## Run

```
cd analysis/mentation_eval              # its venv and data folder
node ../solve_time/build-boards.js data # ~16 s
.venv/bin/python ../solve_time/solve_time.py data data/solve-results.json   # ~5 s
node ../solve_time/build-progress.js data                                   # ~30 s
.venv/bin/python ../solve_time/time_left.py data data/time-left.json        # ~2 s
node ../solve_time/build-stalls.js data                                     # stall-moves.jsonl.gz
.venv/bin/python ../solve_time/stalls.py data data/stalls.json
.venv/bin/python ../solve_time/test_stalls.py
node ../solve_time/test-build-stalls.js
node ../solve_time/build-stall-paths.js data                                # stall-paths.jsonl.gz
.venv/bin/python ../solve_time/stall_motion.py data data/stall-motion.json   # ~2 min, ~12 GB
.venv/bin/python ../solve_time/stall_motion_posthoc.py data data/stall-motion.json data/stall-motion-posthoc.json
.venv/bin/python ../solve_time/test_stall_motion.py
.venv/bin/python ../solve_time/test_stall_motion_posthoc.py
node ../solve_time/test-build-stall-paths.js
```

`build-progress.js` replays each traced win and records, after every input
that opened cells, the time since the first reveal and the remaining 3BV
(`EndgameDrill.remaining3BV`, the Endgame drill's definition). It picks the
checkpoints (the first moment 5%, 10%, ..., 95% of the 3BV is completed) and
describes the covered part there: a logic solve from that position
(`build-boards.js` `logicSolveFrom`: forced guesses, cells proven above the
counting level, rounds), the spread of covered safe cells, and their
clusters. `time_left.py` predicts the time left at the checkpoints,
comparing pace-only extrapolation with ridge fits on the pace so far,
recent form, board features, and the covered-board features. It reports paired bootstrap
intervals and per-checkpoint 80% ranges. Results:
[reference/live-time-left-2026-12-10.md](../../reference/live-time-left-2026-12-10.md);
snapshot `time-left-2026-12-10.json`.

That report's model awaits confirmation on traced Standard wins that ended at or
after 2026-12-11 08:00 UTC, once 60 are Expert wins. `confirmation_count.py`
tells how many there are, reading the records store and only post-cutoff traces
of the game's IndexedDB read-only in place (about a second, writes nothing):

```
.venv/bin/python ../solve_time/confirmation_count.py <IDB_SQLITE>   # path: ../mentation_eval/NOTES.md step 1
.venv/bin/python ../solve_time/test_confirmation_count.py
```

The confirming test is frozen in
[reference/live-time-left-confirm-2026-12-24.md](../../reference/live-time-left-confirm-2026-12-24.md)
(`time_left_confirm.py`, pinned by SHA-256 there; it runs once, on a closed
extract taken after its endpoint):

```
.venv/bin/python ../solve_time/time_left_confirm.py data data/time-left-confirm.json
.venv/bin/python ../solve_time/test_time_left_confirm.py
```

It ran once on 2026-12-24 and did not confirm the gain on either size:
[reference/time-left-confirm-result-2026-12-24.md](../../reference/time-left-confirm-result-2026-12-24.md),
snapshot `time-left-confirm-2026-12-24.json` beside this file.

`results-YYYY-MM-DD.json` beside this file is a committed snapshot of the
output (metrics, coefficients, and stall shares only).
`tests/solve-time-boards-test.js` holds the board and progress builders' known answers.
