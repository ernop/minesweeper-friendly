# Offline analysis — implementation notes

Spec: [docs/product/measurement.md](../product/measurement.md). Index: [AGENTS.md](../../AGENTS.md).

- **Held-out discipline:** a model run on held-out games that already
  served an earlier report is confirmatory only if its exact specification
  was committed before its first held-out run. The commit can be the code
  itself, a NOTES file, or the report stub; a gitignored file such as
  `STATUS.md` does not count. Otherwise report it as exploratory and
  confirm it on games played later. Feature ablations chosen after seeing
  held-out results need a new split or new games.

- Offline analysis lives under `analysis/` (inputs: the exported trace
  JSON). `analysis/mousetrap/trace_measures.R` computes psychometric
  mouse-tracking measures per inter-click segment (offline-only since
  2026-11-19, when the in-page mousetrap group was retired from Motion
  Stats); it runs on the R env
  at `~/analysis-envs/r-mousetrap` (created 2026-08-20 with micromamba at
  `~/.local/bin/micromamba` — this machine has no system R and no
  passwordless sudo; mousetrap itself compiled from CRAN, its heavy deps
  installed as conda-forge binaries). `analysis/biometrics/` holds the
  mouse-dynamics feature extractor with its own venv.
  `analysis/history/summarize-history.js` (Node, stdlib only; input: a
  history export) regenerates the stratified history summary the
  2026-08-30 findings review quoted — totals and per-key/per-day win rates
  with Wilson intervals, Theil–Sen daily trends, Spearman shape/time
  correlations, gap-based sessions with early/late halves and the
  physical-state aggregates (mouse speed, click rate, fastclick gap; it
  loads `game-data.js` and reads the fastclick gap through its catalog
  entry, so a value of an earlier definition stays out), the
  loss types and likely-misclick reasons in the report's exact wording (it
  loads the GAME-END EVALUATION: VERDICT span and `guardian-angel.js`, like the
  tests, so it can never re-implement `lossTypeOf`), guess-policy per key, a summed-risk luck
  calibration table, and paired state-tag/music contrasts. Output JSON goes
  to `--out` (`analysis/history/out/` is ignored); see
  `analysis/history/NOTES.md`. History exports dropped into the repo root
  are ignored by name pattern (personal data; also served by the local
  origin).
- `analysis/judgment/build-problems.js` (Node; input: a history export)
  picks wins and losses from the player's own games, one or more saved
  moves each, for the judgment quiz `analysis/judgment/judge.html`, a local
  research page opened at `http://127.0.0.1:8018/analysis/judgment/judge.html`
  (creator request 2026-10-14; [BACKLOG.md](../../BACKLOG.md), "Game results
  as one tree per board type"). Like the history summary it loads the
  VERDICT span with `guardian-angel.js`, and adds `odds.js`, `solver.js`, and
  `rng.js` for every covered square's mine chance, the recomputed one-step
  model, and clean wins' final boards. The bank
  (`analysis/judgment/judgment-problems.json`) and the creator's latest
  exported answers (`judgment-answers.json`) are committed beside the page
  (creator, 2026-10-14: the judgments are not private); neither the page nor
  the bank is a runtime file. See `analysis/judgment/NOTES.md`.
- `analysis/switch-cost/reference.py` (numpy, pandas, patsy; see
  `analysis/switch-cost/NOTES.md`) is the independent reference for the
  switch cost line under game data ([Switch cost line](../product/game-data.md#historical-tracking-and-button-switch-cost)):
  the study's model P1 over transitions as `switch-cost.js` emits them.
  `tests/switch-cost-reference.json` is its output on the synthetic fixture.
- `analysis/state_drift/` (Node + the mentation_eval venv; see its NOTES.md)
  measures internal-state drift: `build-style.js` runs `MindMap.analyzeGame`
  with the pointer scan on every traced Standard win (chunks, detours), and
  `drift.py` joins session (finished games plus `play-spans.json` from
  `extract_idb.py`), play-day, and local-hour facts to per-game outcomes
  (cross-fitted board-model, next-move, and timing residuals; errors from the
  record), then fits clock/session effects with day-resampled intervals,
  same-day carryover, within-game drift, and a rolling-origin test of state
  features.
  Results: [reference/state-drift-2026-12-10.md](../../reference/state-drift-2026-12-10.md).
- `analysis/solve_time/` (Node + the mentation_eval venv; see its NOTES.md)
  holds the live time-left study (`build-progress.js`, `time_left.py`) and
  is the held-out board solve-time predictor: `build-boards.js` computes
  board features for every traced Standard win (shipped and research board
  measures, one-/two-clue deduction coverage, a canonical
  `GuardianAngel.proveLevels` solve counting cells per proof level and
  forced guesses, long press gaps), and `solve_time.py` fits ridge models on
  log solve time and log flow time with chronological and rolling-origin
  held-out schemes, bootstrap intervals, and prediction intervals.
  `tests/solve-time-boards-test.js` holds the builder's known answers.
  Results: [reference/solve-time-prediction-2026-12-10.md](../../reference/solve-time-prediction-2026-12-10.md).
- `analysis/mentation_eval/` (Node + Python venv; see its NOTES.md) is the
  held-out next-move and press-to-press timing evaluation harness:
  `extract_idb.py` reads the game's IndexedDB read-only from a Firefox
  profile into export-shaped files, `build-steps.js` replays every traced
  Standard game through `NextMove.gameRows` (repo-root `next-move.js`, shared
  with the app's replay readout) into per-move candidate rows (deducible-since age, proof level, mind-map
  technique and pointer annotations, cursor at fixed leads before the
  press, cursor dwell per candidate), `build-features.js` writes their
  next-move features as `NextMove.positions` builds them (the one feature
  definition: `evaluate.logit_features` reads it and raises when the steps
  bytes or the feature code differ from what built it or its rows do not
  line up; `test_features.py` holds the loader's known answers), and
  `evaluate.py` fits and scores
  next-move, live cursor-intent, and timing models on a chronological
  per-size split, with a per-feature-group ablation and deciding-group
  shares; `calibration.py` measures the reliability of the next-move
  probabilities and think-time ranges and saves the readout model;
  `explain.py` prints that model's per-move readout for one held-out game;
  `wrong-flag-chords.js` measures chord candidates resting on wrong flags;
  `training_size.py` measures held-out accuracy against the number of recent
  positions fit; `next-move-check.js` + `next_move_check.py` check the app's
  fits (`next-move.js`) against scipy's on the same rows and features on
  every real game and raise on any mismatch.
  `tests/mentation-eval-test.js` holds the row builder's known answers and
  `tests/next-move-test.js` those of `next-move.js`. Results: [reference/mentation-eval-2026-12-10.md](../../reference/mentation-eval-2026-12-10.md)
  (baseline: [reference/mentation-eval-2026-12-09.md](../../reference/mentation-eval-2026-12-09.md)).
