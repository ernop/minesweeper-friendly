# Mentation evaluation harness

Held-out evaluation of next-move prediction (cell + action) and press-to-press
timing over the player's real traced Standard games, with interpretable reason
features per move. Results and findings:
[reference/mentation-eval-2026-12-10.md](../../reference/mentation-eval-2026-12-10.md)
(first baseline: [reference/mentation-eval-2026-12-09.md](../../reference/mentation-eval-2026-12-09.md)).

## Pipeline

1. **Extract** (`extract_idb.py`, Python venv): reads the game's IndexedDB
   SQLite file read-only in place (`file:...?mode=ro`) from a Firefox profile
   and writes `data/history.json` (the "export history" shape),
   `data/traces.jsonl.gz` (one "export traces" object per line), and
   `data/play-spans.json` (every board put into play, for session edges in
   `analysis/state_drift`). It decodes
   Firefox's snappy structured clones with `dfindexeddb`, subclassed to keep
   typed-array element types and signed int32s (the library returns raw
   bytes and unsigned values). Records and traces still `evaluationPending`
   are skipped, as the exports skip them. A trace stored under a key other
   than its own `endedAt` stops the extract, so a reader that picks traces
   by key (`two_stage_count.py`) picks what the inventory lists.
   `data/extract.json`, written last, records when the one read
   transaction ran, what was skipped as pending, the trace inventory, and
   the SHA-256 of the bytes written to each file, hashed as they were
   written (never read back), and the SHA-256 of the extractor code
   (`code`): run as a script, `extract_idb.py` reads its own bytes once and
   runs from a private copy of them.
   - Why not the game's own exports: this PC has no archive folder and no
     traces export on disk. Why not a browser: Playwright's Firefox (157) is
     older than the live profile's Firefox (162) and refuses its storage.
   - On linux-pc the hosted origin's database is
     `~/.mozilla/firefox/lfnt5ahn.default-release/storage/default/https+++minesweeper-friendly.fuseki.net/idb/1772811732myilndensewierefp-er.sqlite`.
2. **Build rows** (`build-steps.js`, Node, all cores): replays every
   `9x9/10`, `16x16/40`, `30x16/99` `@standard` trace through
   `NextMove.gameRows` (the repo-root `next-move.js`, which the app's replay
   readout also uses; `TrainingCore.replay` and
   `GuardianAngel.proveLevels`) and writes `data/steps.jsonl.gz`: one row
   per effective move after the first reveal. The row holds:
   - the candidate set before the move: every proven-safe covered cell
     (reveal), proven mine not yet flagged (flag), and chord-ready number
     (chord), each `[index, kind, age, level, extra]`. `age` is
     deducible-since in effective moves (chord: chord-ready since), `level` is
     the proof level, and `extra` is the cells a chord opens, the numbers a
     flag makes chord-ready, or whether a ready chord could open a reveal
     candidate. Three more numbers follow: cursor dwell (ms) over the
     candidate's 3x3 block in the last 1 s, 1–4 s, and 4–15 s before the
     previous move took effect (`PREFIX_DWELL_WINDOWS_MS`), a gaze proxy
     known at prediction time. `candTech` gives each candidate's mind-map
     technique class (the class of the move that would play it), so a
     position shows every pattern on offer; the builder throws if the
     played candidate's class differs from the move's `techId`.
   - the actual move (`index`, `kind`, `target` = its position in the
     candidates, or `-1` for guesses, unflags, and wrong flags), `actionXY`
     (where its deciding button event happened, cell units: the release of
     an open or chord, the right press of a flag), `pressXY` (where the
     left press of an open or chord happened, cell units; `null` for a flag
     or when no press matched), `prevOpenedZeros` (empty squares the
     previous move opened, a reveal's or a chord's flood; for move 1 the
     first reveal), and press-to-press
     `gapMs` (`ldown`/`rdown` to `ldown`/`rdown`; the
     mind-map 2 s press-matching window).
   - reason annotations: `noopsBefore`, mind-map technique `techId`/`tier`,
     and `pointer` (pre-down hover, departure, detour, slow-on-clue, speed
     budget, path ratio from `mindMapDissectInterval`). Pointer annotations
     use cursor samples after the previous move, so they explain a move and
     never feed a prefix-only prediction.
   - `cursorLead`: per lead L in `CURSOR_LEADS_MS` (100, 200, 400 ms), the
     cursor in cell units at `press - L` and 50 ms earlier (`[x, y, x', y']`),
     or `null` when `press - L` is not after the previous move took effect or
     the press time is unknown. A missing pointer sample or layout throws:
     every stored trace has both.
   - `mind-map.js` exports only its page API, so the builder loads its
     source with `vm.runInThisContext` to reach the pure classifier and
     interval dissection without editing a shipped file.
   - `data/steps-games.json`: the SHA-256 of the steps bytes as written,
     of the traces bytes as read, and of each code file that built the rows
     (the command reads each once, hashes it, and runs from a private copy
     of those bytes, so a file edited during the run neither changes the
     rows nor is recorded as their code),
     and, for every Standard trace read, its key, `endedAt`, replay status,
     and row count, so a reader can tell a game that was not replayed from
     one with no move after the first reveal, and these rows from rows of
     another extract or other code (`two_stage_confirm.py` refuses rows
     that do not match it).
   Then `build-features.js` writes every candidate's 103 next-move features
   as `NextMove.positions` builds them (`data/next-move-features/`: sparse
   rows per board size, each position's game and move, each candidate's
   square and kind; `features.json`, removed first and written last, holds
   the sha256 of the steps bytes it read, of the feature code it ran from a
   private copy (`next-move.js`, `build-features.js`, `build-steps.js`),
   and of every array file). `evaluate.logit_features` reads that matrix
   and raises unless it was built from the same steps bytes `load` parsed,
   by the feature code as `load` read it (`Rows.feature_sources`), every
   array's bytes match their sha256,
   and its positions and candidates are exactly the rows', so the app's readout and every Python next-move
   model share one feature definition. `test_features.py` holds the
   loader's known answers on synthetic games.
3. **Evaluate** (`evaluate.py`, Python venv): per board size, the latest 20%
   of games by `endedAt` are held out; everything earlier trains.
   `check_no_overlap` raises if a fitted game ended after a held-out game
   started (game starts come from `history.json`); it guards `split_games`
   and the inner split in `calibration.py`. `next_move_check.py` mirrors
   next-move.js instead, which leaves out of the outside model's games any
   that started before the last logit game ended.
   Next-move
   models rank the candidate set:
   - `nearest`: closest candidate to the previous move, ties to the
     youngest age, then chord > flag > reveal.
   - `logit`: conditional logit (softmax within the row's candidates,
     L-BFGS, L2 `1e-3`) on feature groups: distance from the previous move,
     distance relative to the nearest option, deducible-since age x action,
     action transition, return to recent work (distance to move k-2 and to
     moves k-3..k-9, x action), direction of travel (continuing or reversing
     the last hop), work density (other options touching the candidate and
     two cells away), recent cursor dwell (the gaze proxy above), proof
     level and payoff (chord size, flag completes a number, reveal reachable
     by a ready chord), direction and edge. Its weights are the reasons;
     `logitAblation` refits without each group and reports the top-1 drop
     overall, on jumps, and on detours. `logitReasons` splits each held-out
     pick's score lead into group summands: for right picks, the lead over
     the runner-up (the group adding most is the deciding reason); for wrong
     picks, the lead over the actual move (what misled the model).
   - `cursorLead`: the `logit` features plus the cursor at `press - L`
     (over the candidate, within one cell, log distance, heading toward or
     away at 2+ cells/s). Fit and scored only on rows that have a cursor at
     that lead, against `logit` on the same rows. It is conditioned on the
     press coming L ms later, so it measures how early the cursor gives the
     target away; it is not a forecast of when the press comes.

   Timing models (ridge on log gap; gaps outside the mind-map 35 ms–15 s
   window excluded):
   - `median`: the training median.
   - `prefix`: only what is known before the move, including how far the
     nearest option is and how many options lie within two cells.
   - `given_move`: plus the actual move's transition, distance, age, tier,
     how many cells closer the options it skipped were, and whether it
     returns next to move k-2.

   Breakdowns by actual action, technique tier, and mind-map regime (fresh,
   queued, deferred, jump, detour, post-no-op, unproven).

## Run

```
cd analysis/mentation_eval
python3 -m venv .venv
.venv/bin/pip install --no-deps -r requirements.txt
.venv/bin/python extract_idb.py <IDB_SQLITE> data
node build-steps.js data            # ~25 s on 32 cores for 6,770 games
node build-features.js data         # ~50 s; next-move.js features for every Python next-move model
.venv/bin/python test_features.py   # ~1 s; the feature loader's known answers on synthetic games
.venv/bin/python evaluate.py data data/results.json   # ~9 min on a busy 32-core PC, ~12 GB peak (mostly the ablation refits)
.venv/bin/python state_terms.py data data/state-terms.json   # ~6 min, ~19 GB peak; needs analysis/state_drift
.venv/bin/python patterns.py data data/patterns.json         # ~1 min; which patterns the player finds, misses, and how fast
.venv/bin/python pattern_misses.py data pattern-misses-2026-12-13.json  # ~20 s; pre-opening routine vs open-board edge overshoots
.venv/bin/python test_pattern_misses.py   # <1 s; geometry and bootstrap helper unit checks
.venv/bin/python hand_slips.py data hand-slips-2026-12-14.json   # ~35 s, ~4 GB peak; hand slips vs decisions among error clicks
.venv/bin/python test_hand_slips.py   # ~12 s; geometry, row helpers, estimator recovery on synthetic landings
.venv/bin/python test_state_terms.py   # ~1 s; session-so-far counts only games finished before the start
.venv/bin/python prev_guess.py data data/prev-guess.json   # previous-move-was-a-guess term, held out
.venv/bin/python test_prev_guess.py   # <1 s
.venv/bin/python landing_cue.py data landing-cue-2026-12-14.json   # ~3 min, ~12 GB peak; previous click's landing toward each candidate as a next-move cue, held out
# Drawn-grid rerun (reference/drawn-grid-rerun-2026-12-24.md): the same two scripts on DIR = data/window-2026-12-24 (rows by the current code; ~80 s and ~5 min, 14 GB peak), and from a worktree of 102f9cd (git worktree add --detach WT 102f9cd) on a directory of links to the same extract with rows built there (node WT/analysis/mentation_eval/build-steps.js DIR2; node WT/analysis/mentation_eval/build-features.js DIR2), the scripts run from WT/analysis/mentation_eval with this .venv's Python (the old loader checks the old feature code's hashes).
.venv/bin/python test_landing_cue.py   # <1 s
.venv/bin/python jump_area.py data data/jump-area.json   # frontier-cluster + board-scan jump-area features, held out
.venv/bin/python test_jump_area.py   # <1 s
.venv/bin/python optional_jumps.py data data/optional-jumps.json   # at-(k-1) optional-jump gate and binary jump model, held out
.venv/bin/python test_optional_jumps.py   # <1 s
.venv/bin/python jump_landing.py data data/jump-landing.json   # at-(k-1) jump-landing features + jump-only conditional logits, held out
.venv/bin/python test_jump_landing.py   # <1 s
.venv/bin/python two_stage_jumps.py data data/two-stage-jumps.json   # complete two-stage (nested) next-move model vs single-stage, held out
.venv/bin/python test_two_stage_jumps.py   # <1 s
.venv/bin/python two_stage_count.py <IDB_SQLITE>   # ~1 s; readiness counts for the frozen two-stage confirmation
.venv/bin/python W/analysis/mentation_eval/two_stage_confirm.py data data/two-stage-confirm.json   # once, at the endpoint (~6.5 min, 27 GB peak in the 2026-12-24 run); W: worktree of the freeze commit (spec); checks the pinned bytes and runs from a private copy of them
.venv/bin/python test_two_stage_confirm.py   # ~1 s
.venv/bin/python two_stage_window.py DIR data/two-stage-confirm.json DIR/two-stage-window.json   # ~8 min, 27 GB peak; the confirmation's games, models fitted on all training games vs the readout's window; DIR: rows built by the checkout (build-steps.js, build-features.js)
.venv/bin/python test_two_stage_window.py   # <1 s
.venv/bin/python two_stage_outside.py DIR data/two-stage-confirm.json DIR/two-stage-outside.json   # ~3.5 min, 19 GB peak; both readouts with their outside share, fitted as the app fits them, scored on the confirmation's moves that had candidates (the rest counted)
.venv/bin/python test_two_stage_outside.py   # <1 s
.venv/bin/python two_stage_expert_windows.py DIR data/two-stage-confirm.json DIR/two-stage-expert-windows.json   # ~1.6 h at 4 BLAS threads, 11 GB peak, resumable (DIR/two-stage-expert-windows.blocks/, per split; kept blocks must match the data, feature code and this harness's modules); Expert scored in blocks of 16 games with sliding windows of 1, 2 and 4 times the readout's cap, two logit splits, today's model and the hybrid. On a busy PC run it with OPENBLAS_NUM_THREADS=4 (unthrottled it takes about 16 cores)
.venv/bin/python test_two_stage_expert_windows.py   # <1 s
node bench-hybrid.js DIR data/two-stage-confirm.json KEY DIR/bench uniform 1   # 0.5-1.5 min per size; 5 rounds of replay, today's readout fit and the hybrid's (next-move-hybrid.js), timed complete; the typed arrays their matrices hold; both scored as two_stage_outside.py scores them. `mixed` (into another OUT_DIR) passes matrices of several object shapes to the fit, to measure what one shape saves; the last argument multiplies the app's window (2 and 4 for two_stage_expert_windows.py's windows, each into its own OUT_DIR)
.venv/bin/python next_move_hybrid_check.py DIR DIR/bench DIR/next-move-hybrid-check.json   # ~3 min, 7 GB peak; next-move-hybrid.js's gate and landing columns against the harness's (non-finite values fail), after bench-hybrid.js on all three sizes
node test-next-move-hybrid.js   # <1 s
node build-stall-cursor.js data     # stall-cursor.jsonl.gz; needs ../solve_time/build-stalls.js
.venv/bin/python stall_next_move.py data data/stall-next-move.json   # next-move prediction 2 s and 3 s into a stall, held out
.venv/bin/python test_stall_next_move.py   # <1 s
node test-build-stall-cursor.js
.venv/bin/python stall_confirm_count.py <IDB_SQLITE>   # readiness counts for the frozen stall-fit confirmation
.venv/bin/python stall_confirm_power.py data data/stall-confirm-power.json   # endpoint power, planning only (~2 min, ~10 GB)
.venv/bin/python W/analysis/mentation_eval/stall_confirm.py data data/stall-confirm.json   # once, at the endpoint (~2 min, ~11 GB peak in the dry run); W: worktree of the freeze commit (spec)
.venv/bin/python test_stall_confirm.py   # ~2 s
.venv/bin/python loss_cue.py data data/loss-cue.json         # ~30 s
.venv/bin/python calibration.py data data/calibration.json   # ~1 min
.venv/bin/python explain.py data data/calibration.json 30x16/99@standard -1   # per-move readout, latest held-out game
.venv/bin/python training_size.py data data/training-size.json   # ~2 min; held-out accuracy vs recent positions fit
node next-move-check.js data && .venv/bin/python next_move_check.py data   # ~1 min; app readout fits (next-move.js) vs scipy
```

`calibration.py` checks whether the next-move probabilities and per-move
think-time ranges can be shown as they are. It fits the models on the first
80% of the non-held-out games, fits calibration fixes on the rest, and
scores the held-out games. The fixes are a temperature and a model of
leaving the candidate moves (proven reveals and flags, plus chords on
numbers whose placed flags match). `wrong-flag-chords.js` measures how
often such a chord rests on a wrong flag (`node wrong-flag-chords.js data`,
~1 min). Results:
[reference/model-calibration-2026-12-10.md](../../reference/model-calibration-2026-12-10.md);
snapshot `calibration-2026-12-10.json`.

`patterns.py` asks which patterns the player knows. It finds *stuck*
positions (no counting reveal or ready chord, but a harder pattern proves a
safe square) and scores, per pattern, how often the player plays a square
the pattern proves before guessing, how fast, and what happened instead
(a release at the edge facing a proven square, compared with the player's
own release spread on correct opens; a guess near the pattern or
elsewhere; a chord on an unproven flag; an opened proven mine; all from
`actionXY` and the candidates). A chord during an episode counts as found
when every square it opens is proven safe (its candidate `extra`, the
squares it opens, equals its proven-safe neighbors), else as a guess.
Each guessed open is also sorted by where its press began (`pressXY`): on
the guessed square, or on a proven-safe square and released on the guess
(a drag: a slip or a change of mind), with the player's overall rate of
releasing proven-safe opens on another square as background; and the
pointer's net displacement in the 100 ms before each kind of guess's
press, against a pattern find with the same gap and distance. It also fits `evaluate.py`'s timing model
with the move's technique class and action in place of its tier (factor
against the counting move of the same action; held-out gain) and compares
the first and last third of all traced games. Results:
[reference/pattern-knowledge-2026-12-12.md](../../reference/pattern-knowledge-2026-12-12.md);
snapshot `patterns-2026-12-12.json`.

`hand_slips.py` asks how many error clicks (an opened proven mine, a reveal
of an unproven square beside a proven-safe square or ready chord, a flag on
a proven-safe square, a flag on an unproven square beside an unflagged
proven mine) are hand slips from an adjacent candidate of the same button
rather than decisions, from where in the square each landed (`actionXY`,
measured from the move's own square as the replay label measures it,
reduced to 25 cells: the side of the center and the replay label's edge
band on each axis). A landing more than half a square from every candidate
is a decision; the chance r a decision of that geometry lands there comes
from correct clicks of the same button and approach (the previous move's
side and distance), and each far landing stands for 1/r decisions, so the
*raw* share is a share of clicks whatever each geometry's slip rate.
Clicks with no adjacent candidate count as decisions; candidates on
opposite sides (r below `R_MIN`) leave the click unidentified. Correct
clicks beside candidates (the placebo) lean toward the square played next,
so the *calibrated* share scales r by the placebo of the same cell
(button, candidate directions, kind of next move); clicks that ended the
game, or whose cell holds fewer than `MIN_PLACEBO` placebo clicks, get no
calibrated share, and the raw share of the same clicks is reported beside
it. `approach_check` measures how far taking the lean per approach moves
each group's calibrated share, on the clicks whose cell split by approach
holds enough placebo clicks. Beside the shares: reveals pressed on an
adjacent candidate and released on the error square (`pressXY`) against
the placebo's rate, the next move's square, speed and gap thirds, board
sizes, the first and last third of games and the change between them
(each subgroup against the placebo of the same subgroup), and the
precision and recall of the replay's aim-slip label (`game/replay-model.js`
Hypothesis A with its `isErrorLike` condition; `REPLAY_EDGE` here) per
class, estimated per click the same way (flagged, not cut, where they
fall outside [0, 1]).
Groups below `MIN_IDENTIFIED` identified clicks get no share. Games are
resampled 1,000 times, a drawn game's error, placebo, and correct clicks
together (`Draws`, `Reference`). `test_hand_slips.py` checks the cell
geometry, the approach key, the next-move and pressed-on helpers on
hand-built rows, the refusals (a thin approach group, a thin placebo cell,
a small group), and that both shares, the label's precision and recall,
and the change between two groups of games recover known values from
synthetic landings: geometries of different slip rates and leans mixed
unlike the placebo, clicks with no candidate, unidentified clicks, clicks
that ended the game, and a label shut for some clicks. It also checks that
a far-chance-weighted rate and a lean pooled over directions would miss,
that the approach check shows a lean varying by approach (and taking it
per approach recovers zero), and that estimates outside [0, 1] are
flagged with their interval kept as estimated. Results:
[reference/hand-slips-2026-12-14.md](../../reference/hand-slips-2026-12-14.md);
snapshot `hand-slips-2026-12-14.json`.

`landing_cue.py` is a held-out experiment, its design fixed in its docstring
before any result was read. It asks whether the previous click's landing
point (`actionXY`, measured from the center of that move's own square),
as it lies toward each candidate beside that square, lets the next-move
model predict held-out moves better. It is exploratory: the hand-slip study
that suggested it had read the held-out games. Results:
[reference/landing-cue-2026-12-14.md](../../reference/landing-cue-2026-12-14.md);
snapshot `landing-cue-2026-12-14.json`. `test_landing_cue.py` checks the
columns on hand-built rows (including a landing past its square's edge)
and the row-order checks.

`loss_cue.py` is another held-out experiment. It asks whether the player's
recent think-time residual and no-op clicks predict a loss within the next
5 moves beyond the board position, for any loss and for avoidable losses.
Results are in the same report; the snapshot is `loss-cue-2026-12-10.json`.

`state_terms.py` is a held-out experiment, not part of the fitted model. It
tests state terms from the drift study:
- for the next-move logit: interactions of the distance and
  deducible-since features with game progress and with a 14:00–22:00 start;
- for the timing model: progress, clock and session facts, and the base
  model's mean residual so far in the game and in the session.

It uses only games with a stored UTC offset, and reports paired-bootstrap
intervals per change. The results and the decision not to merge them are in
[reference/state-drift-2026-12-10.md](../../reference/state-drift-2026-12-10.md);
the snapshot is `state-terms-2026-12-10.json`.

`prev_guess.py` is a held-out experiment in the same form. It tests whether
the next-move logit predicts the move after a survived reveal guess better
when it knows the previous move was one (it otherwise sees only the
previous move's kind), entering that fact as interactions with the
distance and deducible-since features. Motivation:
[reference/new-candidates-2026-12-13.md](../../reference/new-candidates-2026-12-13.md).
The primary test, fixed before the run: the change in held-out top-1 at
moves right after a reveal guess, pooled over sizes, with a paired
bootstrap over held-out games; it counts as learned if the interval lies
above 0. The change over all held-out moves is secondary. Added after the
primary result was read (`exploratoryLevels`, descriptive): held-out top-1
and mean candidates right before and right after a reveal guess.
`test_prev_guess.py` checks the fact, the move before a guess, and the
pooling. Results:
[reference/prev-guess-2026-12-13.md](../../reference/prev-guess-2026-12-13.md);
snapshot `prev-guess-2026-12-13.json`.

`jump_area.py` is a held-out experiment testing whether frontier-cluster
structure, whole-game cluster recency, and absolute board scan-order priors
improve next-move prediction, especially on jumps (where
[reference/mentation-eval-2026-12-10.md](../../reference/mentation-eval-2026-12-10.md)
found 21.5% top-1 on Expert and distance misleading 81.5% of wrong jump picks).
Candidates at each position are grouped into connected components under
Chebyshev distance <= 2 (`JUMP_DIST - 1`), and whole-game cluster recency
tracks the latest earlier move (`0..k-2`) within 2 cells of each cluster cell
(strictly causal, reset per game). Models compared per board size on
`evaluate.split_games`: `base`, `+frontier clusters` (15 columns),
`+board scan order` (8 columns), and `+jump area` (both, 23 columns).
Primary comparison, fixed before the run: pooled held-out top-1 change over
all scorable moves (`+jump area` minus `base`), 95% paired game-bootstrap
interval entirely above 0. It is exploratory (pre-run Codex audit 434): the
held-out games were already scored by earlier next-move studies, whose
results motivated the design, so a gain needs a confirming test on later
games. Secondary: prefix-defined `forcedJumps` (min candidate
distance >= 3), `forcedMultiCluster` (forced jumps with >= 2 candidate
clusters), and `nonForcedLocal` (regression check), plus outcome-conditioned
`allJumps` (`actual_dist >= 3`) and `jumpRegime` (`regime == "jump"`), exact
top-1, cluster top-1 (ties across clusters count as misses), top-3, and NLL.
An empty secondary scope is reported as not estimable. The output records
the steps hash, code revision, and split game counts (boundaries under
`manifest`, left out of the committed snapshot), refuses uncommitted code in
this folder, and is never overwritten.
`test_jump_area.py` checks clustering, causal recency, order invariance,
loud failure on gaps, tie handling, bootstrap clustering, and empty scopes.
Results: [reference/jump-area-2026-12-14.md](../../reference/jump-area-2026-12-14.md);
snapshot `jump-area-2026-12-14.json` (the output without `manifest`).

`optional_jumps.py` is an exploratory held-out experiment motivated by
[reference/jump-area-2026-12-14.md](../../reference/jump-area-2026-12-14.md)
(where optional jumps held 80.0% of the base model's jump misses and reached
4.4% top-1). It defines 22 strictly causal, at-(k-1) row context features
known the moment move k-1 finishes — 11 previous-move and board-stage columns
(`prev_kind`, whether move k-1 was a jump, `prev_opened`, `prev_opened_zeros`,
clipped `log(prev_gap_seconds)` + missing-gap flag, game progress) and 11
local-depletion and far-pull columns (local/far candidate counts, nearest
local at distance 2, local chord / fresh / no-counting / flags-only /
non-completing-flags-only, far fresh / chord / counting). Inter-move events
(`noopsBefore`, `detour_ms`) are excluded so every feature is known at the end
of move k-1. On `evaluate.split_games` (scorable moves `target >= 0`,
partitioned by prefix into `bothLocalAndFar`, `localOnly`, and `forcedJumps`),
it fits `base`, `+prev context`, `+local/far context`, and `+jump gate`
(joint conditional logits interacting `cand_dist >= JUMP_DIST` with the
context columns), plus standalone `contextBinary` (L2 logistic on training
`bothLocalAndFar` rows using the 22 context columns alone). Primary comparison
(fixed before the run, exploratory because held-out games were already scored
by earlier next-move studies): pooled held-out binary optional-jump log-loss
change (`+jump gate` minus `base`, nats/move) over `bothLocalAndFar` scorable
moves, with a 95% paired game-bootstrap interval (below 0 = exploratory gain).
Secondary: binary Brier, tie-aware ROC-AUC and PR-AUC, predicted vs actual
jump rates (descriptive point estimates, no intervals), choice top-1/top-3/NLL across all 6 scopes, and descriptive
counts of held-out optional jumps whose target cluster touches `prev_index`
vs is disconnected. Output records the SHA-256 of `steps.jsonl.gz`,
`history.json`, and the feature sources, the code revision (refusing
uncommitted changes in `CODE_DEPENDENCIES`: this folder, the `drift.py` it
imports, and the next-move feature code), split counts, and `manifest`
(stripped for any committed snapshot); it is published through a per-run
temporary file and an exclusive link, so it is never overwritten (pre-run
Codex audit 441).
`test_optional_jumps.py` checks feature values, candidate-order invariance,
loud validation failures, log-space binary scoring stability, exact tie-aware
weighted ROC/PR AUC, empty-scope handling, the clean-code check on a
modified dependency, and exclusive publishing.
Results: [reference/optional-jumps-2026-12-14.md](../../reference/optional-jumps-2026-12-14.md);
snapshot `optional-jumps-2026-12-14.json` (the output without `manifest`).

`jump_landing.py` is an exploratory held-out experiment motivated by
[reference/optional-jumps-2026-12-14.md](../../reference/optional-jumps-2026-12-14.md)
(where `+jump gate` improved optional-jump timing/probability but shifted every
jump candidate equally, leaving 93.7% of optional jump targets unranked first,
with 70.0% landing inside the previous move's connected frontier cluster). It
defines 31 strictly causal, at-(k-1) jump-landing features that are nonzero
only on jump candidates (`dist >= JUMP_DIST`) and vary across jump candidates
within a position — 12 `jump payoff & rank` columns (nearest jump candidate in
Chebyshev distance, log excess Chebyshev and Euclidean distance over the
nearest jump, freshest jump candidate, fresh `age == 0`, fresh after a zero
opening, `log(1+age)`, non-counting level, chord payoff `log(1+cells)`,
number-completing flag, chord-reachable reveal, touching candidate count), 9
`frontier & memory` columns (jump-interacted connected cluster under Chebyshev
`<= 2`: same cluster as previous, cluster cell count, small pocket `<= 2`,
cluster chord/fresh, plus per-cell whole-game visit memory over moves `0..k-2`:
never visited within Chebyshev `<= 2`, `log(1+moves since visited)`, visited
`10+` moves ago beyond `base`'s `k-2..k-9` window, and most recently visited
jump candidate), and 10 `trajectory & scan` columns (4-move sweep displacement
alignment from `max(0, k-1-4)` to `k-1` — cosine, continues `>= 0.5`, reverses
`<= -0.5` — plus jump-specific board `x`, `y`, `x*y`, distance from center,
board edge, and signed horizontal/vertical jump direction). On
`evaluate.split_games`, it fits six joint conditional logits (`base`,
`+jump gate`, `+gate + payoff/rank`, `+gate + frontier/memory`,
`+gate + trajectory/scan`, and `+gate + landing`) over all scorable moves plus
two dedicated jump-only conditional logits (`jumpOnlyBase`, `jumpOnlyLanding`)
over the jump pool `J` on training jumps with `|J| >= 2`. Primary comparison
(fixed before the run, exploratory because held-out games were already scored
by earlier next-move studies): pooled held-out candidate NLL change
(`+gate + landing` minus `+jump gate`, nats/move) over prefix-defined
`bothLocalAndFar` scorable moves, with a 95% paired game-bootstrap interval
(below 0 = exploratory gain) and exact additive NLL decomposition into binary
jump-gate NLL, local-choice NLL contribution, and conditional jump-landing NLL
contribution. Secondary: joint choice metrics against `+jump gate` and `base`,
plus conditional within-jump landing metrics (`top1`, `clusterTop1`, `top3`,
`nll`) on prefix-defined `forcedMultiJump` and descriptive `optionalMultiJump`
(and its same-cluster / disconnected-cluster split). Provenance checks
`CODE_DEPENDENCIES` (including `analysis/solve_time/solve_time.py` transitively
imported by `drift.py`), records input/feature hashes and `revision`, isolates
finish-time boundaries under `manifest`, and publishes via
`optional_jumps.publish` (never overwriting).
`test_jump_landing.py` checks all 31 feature definitions, causal memory and
sweep resets, candidate-order invariance, loud validation failures, exact NLL
decomposition, within-jump tie handling and NaN isolation, jump-only fitting,
empty-scope behavior, and transitive clean-code checks.
Results: [reference/jump-landing-2026-12-14.md](../../reference/jump-landing-2026-12-14.md);
snapshot `jump-landing-2026-12-14.json` (the output without `manifest`).

`two_stage_jumps.py` is an exploratory held-out experiment motivated by
[reference/jump-landing-2026-12-14.md](../../reference/jump-landing-2026-12-14.md)
(where conditional logits fit only on jumps beat `+gate + landing` by 1.7 to
1.9 points of within-jump top-1, leaving open whether a complete two-stage
next-move model beats `+gate + landing` over all scorable moves before fixing
a confirming test on games finished after 2026-12-14). On
`evaluate.split_games`, it fits three single-stage baselines (`base`,
`+jump gate`, `+gate + landing`), Stage 2a within-local conditional logit
(`localOnlyBase`, fit on training local moves with `|L| >= 2` using `base`'s
103 features), Stage 2b within-jump conditional logits (`jumpOnlyBase` and
`jumpOnlyLanding`, fit on training jumps with `|J| >= 2`), and Stage 1 binary
jump gates on `bothLocalAndFar` using strictly out-of-fold nested-logit
inclusive values `I_L = logsumexp(u_L)` and `I_J = logsumexp(u_J)` (`OOF_FOLDS
= 5` contiguous game blocks inside training, purging any training game whose
`[start, end]` strictly overlaps a validation block's `[min_start, max_end]`),
producing four complete next-move distributions (`hybridFullGate`,
`twoStagePureNested`, `twoStageBase`, `twoStageLanding`) combined cleanly
across `localOnly`, `forcedJumps`, and `bothLocalAndFar`. Primary comparison
(fixed before the run, exploratory because held-out games were already scored
by earlier next-move studies): pooled held-out candidate NLL change
(`twoStageLanding` minus `+gate + landing`, nats/move) over all scorable moves
(`allMoves`), with a 95% paired game-bootstrap interval (below 0 = exploratory
gain) and exact 5-part additive NLL decomposition (`localOnly`, `forcedJumps`,
and `bothLocalAndFar` binary gate, within-local, and within-jump). Secondary:
choice, binary jump-gate (including tie-aware ROC/PR AUC), conditional
within-local, and conditional within-jump comparisons against `+gate + landing`
and `base`, plus the direct `twoStageLanding` vs `hybridFullGate` gate
comparison. Provenance checks `CODE_DEPENDENCIES`, records input/feature hashes
and `revision`, isolates finish-time boundaries under `manifest`, and publishes
via `optional_jumps.publish` (never overwriting).
`test_two_stage_jumps.py` checks local-only fitting and order invariance, OOF
partition and temporal-overlap purging, inclusive-value NaN isolation, Stage 1
gate stability, exact two-stage normalization and factorization, 5-part NLL
decomposition and tie handling, synthetic end-to-end identities, and transitive
clean-code checks.
Results: [reference/two-stage-jumps-2026-12-14.md](../../reference/two-stage-jumps-2026-12-14.md);
snapshot `two-stage-jumps-2026-12-14.json` (the output without `manifest`).

`two_stage_confirm.py` is the confirming test of the hybrid model
(`hybridFullGate`) against `+gate + landing` and `base`, frozen in
[reference/live-two-stage-2026-12-14.md](../../reference/live-two-stage-2026-12-14.md)
before any confirming game was played. It ran on 2026-12-24 and confirmed
both contrasts:
[reference/two-stage-confirm-result-2026-12-24.md](../../reference/two-stage-confirm-result-2026-12-24.md),
snapshot `two-stage-confirm-2026-12-24.json`. It sets the endpoint from the
extract's trace inventory (200 traced Standard games ended at or after
2026-12-16 08:00 UTC over 7 finish days at UTC-8), refuses an extract that
is not closed, history and traces bytes the run used that are not the
extract's (`extract.json`'s SHA-256s; `load` records the hash of the
history bytes it parsed), and rows not built from those traces by the
frozen code or not matching `steps-games.json`, fits the three
models per size once on games that ended before the earliest confirming
start, and tests two contrasts with 97.5% paired game-bootstrap intervals.
It raises unless every file in the spec's "Frozen code" list matches its
SHA-256, and publishes its one output with `optional_jumps.publish`.
`two_stage_count.py` prints only the number of candidate games and their
finish days, counting the IndexedDB's traces store read-only in place as
the extract's inventory does. `test_two_stage_confirm.py` checks the
endpoint, closed-extract, inventory, file-binding, and row checks on
hand-built inputs,
the training/confirming split, the paired bootstrap, the frozen-code check,
and that `score_size` gives `two_stage_jumps.py`'s per-move log-loss and
top-1 for `base`, `+gate + landing`, and `hybridFullGate` exactly on its
synthetic games.

`stall_next_move.py` is a held-out experiment, its design fixed in its
docstring before any run on the moves it scores. It asks whether a live
predictor that has seen no press for 2 s (3 s secondary) after the
previous move predicts the move better than the next-move model as of the
previous move: first from the stall itself (candidate age, distance, and
kind reweighted on stalled moves), then from the cursor during the stall
(dwell around each candidate and the cursor's distance from it). Each
size's models are fit on its own stalled training moves, which ended
before its held-out games began (checked); a control refits the stall
reweighting on an equal sample of moves without a stall, and no interval
is computed over fewer than 10 held-out play days.
`build-stall-cursor.js` writes what is known at each prediction time,
from `build-stalls.js`'s rows (the same `NextMove.gameRows` rows and
candidate order as `steps.jsonl.gz`, checked game by game on load). It
follows [reference/stall-motion-2026-12-15.md](../../reference/stall-motion-2026-12-15.md)
and is exploratory: its held-out games are `evaluate.py`'s. Results:
[reference/stall-next-move-2026-12-15.md](../../reference/stall-next-move-2026-12-15.md);
snapshot `stall-next-move-2026-12-15.json` (aggregates and weights).

`stall_confirm.py` is the confirming test of the stall-fit readout (M2
against M0 and against M1 at 2 s), frozen in
[reference/live-stall-next-move-2026-12-15.md](../../reference/live-stall-next-move-2026-12-15.md)
before any confirming game was played: 800 traced Intermediate and Expert
Standard games ended at or after 2026-12-17 08:00 UTC over 20 finish days
at UTC-8. It reuses `two_stage_confirm.py`'s endpoint, closed-extract,
binding, row, and split checks, builds the stall-cursor data itself by
running the snapshot's `build-stall-cursor.js` on a private copy of the
extract's hash-checked traces bytes, fits `stall_next_move.py`'s models per
size once on the training games, and tests two contrasts with 97.5%
finish-day intervals (inconclusive, with no interval, when the stalled
moves fall on fewer than 10 finish days). Like the two-stage script it runs from a private copy
of its pinned bytes. `stall_confirm_count.py` prints only the readiness
counts (through `two_stage_count.count`). `stall_confirm_power.py` estimated
the endpoint's power before the freeze from the exploratory held-out moves;
snapshot `stall-confirm-power-2026-12-15.json`. `test_stall_confirm.py`
checks candidates, the counts, eligibility and the training/confirming
split, that fitting and scoring match `stall_next_move.evaluate_cut` on the
same designs, the builder's binding to the checked traces bytes, the
frozen-code check, and the snapshot run.

`build-corner-clue.js` and `corner_clue.py` hold the exploratory design
for BACKLOG "Which clue changes the next click?", committed before any run
on real player traces (tested only on synthetic boards and sittings in
`test-build-corner-clue.js` and `test_corner_clue.py`). `build-corner-clue.js`
replays Standard traces through `TrainingCore.replay` and verifies the
exact move-5 solver proof through `GuardianAngel.proveLevels` without
editing any shipped or pinned file, extracting games whose first four
effective moves reveal `A1=(0,0) -> A2=(0,1) -> A3=(0,2) -> B3=(1,2)`
single cells with `A1=1, A2=1` and zero flags (status `other-digits` counts
games reaching the prefix with other `A1`/`A2` digits). It parses every trace
line rather than text-matching `"mode"`, and stops on a broken invariant
instead of dropping the game: its noop rules disagreeing with
`TrainingCore.replay` on any input, an input recorded before its press, a
move 5 other than a reveal or flag, a game-ending move 5 that is not the last
input, or a mine on a proven-safe square. A flag's press time is its own
`right-button-down`, never its `rdown` time: before 2026-09-26 `rdown` was the
context-menu event, which Windows fires on release, and the 11 traces from
before `right-button-down` was recorded get no flag press time (in all later
traces `rdown` follows its press by 0 to 4 ms). Guardian Angel was on in every
stored Standard game (4,981 traces name it `justiceEnabled`, 1,807
`guardianAngelEnabled`); it moves hidden mines only on a click into a guess
nothing else could settle and keeps every shown number, so the replay shows
what the player saw and the study does not filter on it. `corner_clue.py`
joins each game to its research sitting (`drift.session_table`, `> 15 min`
idle break) and fixes six primary proof-vs-control contrasts, the whole
Bonferroni family (within-size CMH-weighted, sitting-cluster bootstrap):
`1/1 vs 1/2` and `2/2 vs 2/3` on move-5 `C1` reveal rate, `{C2, C3, C4}`
(proven-safe in `1/1` and `2/2`) reveal rate, and `log(pressGapMs)` over
`[35, 15000] ms`. Each gets a 99.17% interval (alpha 0.05 / 6), so the six
target 95% simultaneous coverage, alongside a nominal 95% interval. The
matched within-`(size, sitting)` versions are a robustness check outside the
family with nominal 95% CIs, as are the secondary `1/1 vs 2/2` and
`(size, A3)`-stratified pooled contrasts, `revealToPressMs`, pre-`B3`
`preGapMs` randomization balance checks, and no-noop sensitivity checks.
Rules fixed before any run withhold an interval when an arm spans fewer than
10 sittings, when an arm holds one value throughout, when a 0/1 outcome's
value appears in fewer than 5 sittings of an arm (the usual five successes
and five failures, counted in independent sittings; 1 reveal in 40 games
from one sitting fails), or when the 95% bootstrap interval is at most 1e-9
wide (such as `[1, 1]`, or `[0.5, 0.5]` from ten identical sittings in which
both arms vary). The proof-vs-control contrasts hold size, `A3` and
the board before move 4 fixed, so they measure the response to two clue
configurations; they cannot separate seeing the proof from reacting to the
`B3` digit or to the changed risk (in the controls one of `C2..C4` holds a
mine), and `1/1 vs 2/2` already differs before `B3` opens. The first run (2026-12-16,
the 2026-12-11 export; snapshot `corner-clue-2026-12-16.json`) is written up
in [reference/corner-clue-2026-12-16.md](../../reference/corner-clue-2026-12-16.md).

`outcome_teach.py` holds the observational half of BACKLOG "What did the
last outcome teach?", committed before any run on real traces (tested only
on synthetic data in `test_outcome_teach.py`). Its index games are the
corner-clue games whose move 5 opened `C1` in a target pair. At the click,
whether `C1` held a mine is set by the hidden layout, but only finished
games are recorded: a mine always finishes the game, while a survivor that
is restarted or closed leaves no record. The contrasts are therefore
associations among finished games, not causal effects. The output bounds
the missing survivors by counting corner-size Standard boards restarted with
five or more safe squares open (or no count recorded) and boards with no
ending (closed in play or still in play at export; their last saved count
can predate move 5, so all count). The next opportunity is the earliest later traced game in the
same research sitting reaching the same position (size, route and pair)
that started at or after the index game ended; games started while it ran
(second tabs) are skipped and counted. The export's final sitting may have
continued after the export, so its index games are excluded. Untraced games
cannot show their route, so the outcome is the next *observed* opportunity;
index games with an untraced game of their size before it are counted per
arm, and excluding sittings that hold such games (which selects on whether
play continued) is only a robustness view. The loader checks the trace
file's and the corner-clue file's SHA-256 and counts against the builder's
metadata, and that every corner-clue row is a traced game. The next
opportunity has three outcomes for every index game: no return, a return
opening `C1` again, a return opening something else. The two return
outcomes are the primary tests (mine minus survived, within `(size, pair)`,
sitting bootstrap, 97.5% intervals targeting 95% together, with the
corner-clue support and zero-width rules); being defined for every index
game, they do not select on returning, but pooled across strata their signs
cannot separate a change of choice from return rates that change differently
by stratum. Repeating `C1` and the press gap among returns are descriptive;
the robustness view excluding untraced sittings reports no estimate, rather
than stopping the run, when it excludes every index game. Lee bounds are not used because a mine can
move a return either way. Returns in later sittings are not analyzed (the
links between sittings chain most of them together, so sitting clustering
cannot keep dependent observations apart), nor are next games with a
different pair (a different position). First run (2026-12-11 export, after
Codex audit 763 cleared `301143c`) written up in
`reference/outcome-teach-2026-12-16.md`.

`explain.py` prints, for every move of one held-out game, the model's top
candidates with probabilities and the three feature groups that make each
stand out from the other candidates in that position (cells as `c<column>
r<row>`, 1-based; `*` marks the actual move), then the chance of leaving the
candidate moves. It reads the model from `calibration.py`'s `readoutModel`
(logit weights and the leaving-the-candidates model), so its
probabilities are the ones whose held-out reliability that study measured,
and it refuses a file fit on a different feature set. On the file's
`checkGame` it recomputes every position's outside share and top
probability and fails on any mismatch with the file.

`--no-deps` is required: `dfindexeddb` pins `python-snappy==0.6.1`, which
does not build on Python 3.14; `python-snappy` 0.7 (pure Python over
`cramjam`) has the same API. `data/` and `.venv/` are git-ignored (personal
data); each dated `results-YYYY-MM-DD.json` beside this file is a committed
snapshot of `evaluate.py` output (aggregates and weights only) for comparing
later models against. `tests/mentation-eval-test.js` holds known answers for the row
builder.
