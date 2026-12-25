# The hybrid next-move model in the replay readout: outside share, JS port, fit cost (2026-12-24)

Exploratory, before any app change. The replay's section 4 ("What your habits
predicted") fits today's next-move model in a worker on the newest 20,000
moves before the replayed game. The hybrid two-stage model is confirmed to
predict the move played better
([two-stage-confirm-result-2026-12-24.md](two-stage-confirm-result-2026-12-24.md)),
and keeps 93% of its gain at that window
([two-stage-window-2026-12-24.md](two-stage-window-2026-12-24.md)). This
note answers what a switch would cost and whether the readout's other parts
still hold:

1. Does the readout's chance of another move (its outside share) stay
   calibrated when it is refitted on the hybrid's probabilities?
2. Can the hybrid be built in JS on `next-move.js`'s features, matching the
   Python harness?
3. How long does its fit take in JS, and how much memory does it use?

Both readouts are fitted as the app fits them: on the newest whole games that
ended before the confirmation's first confirming game started, up to 20,000
positions; the logit on the older 80% of those games, the outside share on
the newer games that started at or after the last of those ended
(`nextMoveFitSplit`). They are scored on the confirmation's games of each
size. Rows: built with the code of 6e0eb8a from the 2026-12-24 extract.

## 1. The outside share stays calibrated

Harness `analysis/mentation_eval/two_stage_outside.py`; snapshot
`analysis/mentation_eval/two-stage-outside-2026-12-24.json`. Log loss counts
every move made where the board offered at least one candidate: `log q` for a
move off the candidates, `log(1 - q) + log p` for a candidate. That is 33,202
of the confirming games' 33,995 positions (483 games); at the other 793
(45 / 99 / 649 on Beginner / Intermediate / Expert) no square was proven safe
or a mine and no number was ready to chord, and the readout says "no
candidate move" without chances.

| Readout | Log loss | Other moves predicted | Observed |
| --- | ---: | ---: | ---: |
| Today's model | 1.3674 | 3.71% | 4.16% |
| Hybrid | 1.3267 | 3.71% | 4.16% |

- **The hybrid lowers that log loss by `-0.0407 [-0.0440, -0.0374]` nats
  per move** (95% interval, paired resamples of games). Per size:
  Beginner `-0.0280 [-0.0418, -0.0152]`, Intermediate `-0.0458 [-0.0539,
  -0.0380]`, Expert `-0.0401 [-0.0439, -0.0362]`.
- **The outside share is as calibrated as today's.** Refitted on the
  hybrid's top probability it predicts the same share on every size
  (Beginner 4.39% against 4.36%, Intermediate 4.14% both, Expert 3.58%
  both), with the same AUC (0.616 against 0.620). Today's model already
  predicts too few other moves on Expert (3.58% against 4.13% observed); the
  hybrid neither causes nor fixes that.
- **The top candidate's chance is no worse calibrated:** expected
  calibration error 0.0198 against 0.0207; the top candidate was the move
  played 54.84% of the time against 53.96%.

## 2. The JS port matches the harness

Prototype `analysis/mentation_eval/next-move-hybrid.js`, not loaded by the
app. It builds the 22 jump-gate and 31 landing columns from the rows
`next-move.js` fits on, and fits the three models with `next-move.js`'s own
logit fit.

- **Features:** `next_move_hybrid_check.py` compares every one of those 53
  columns, on every candidate of the three windows (1.13 million candidates),
  with the Python features the confirmation used, and fails on any value
  that is not finite (snapshot
  `analysis/mentation_eval/next-move-hybrid-check-2026-12-24.json`).
  Beginner and Intermediate are numerically identical (the check compares
  values, so it cannot tell -0 from 0). On Expert 3 values differ, by at
  most 1.8e-15.
- **End to end:** fitted in JS, both readouts' log loss on the confirming
  games equals the Python harness's to within 1.2e-5 nats per move on every
  size, on the same positions (`bench-hybrid.js` against
  `two_stage_outside.py`, both snapshots).
- **Unit test:** `test-next-move-hybrid.js` checks hand-worked values on a
  three-move game. Checked by hand, not scripted: it fails on each of eight
  altered definitions of the gate and landing columns and their
  combination.

## 3. The fit takes about 3 times as long; its matrices hold about 4 times the arrays

Harness `analysis/mentation_eval/bench-hybrid.js`; snapshot
`analysis/mentation_eval/two-stage-readout-bench-2026-12-24.json`. Node 22 on
this PC while other projects kept it busy (load average 5 to 11 on 32
cores). Each round replays the window's traces as `mind-map-worker.js` does,
then runs today's readout fit and the hybrid's, each complete from today's
features to the outside fit; 5 rounds, in that order. The table gives the
medians of the 5 complete times, in seconds.

| Board | Replay | Today | Hybrid |
| --- | ---: | ---: | ---: |
| Beginner | 1.1 | 0.9 | 2.4 |
| Intermediate | 2.6 | 2.0 | 5.9 |
| Expert | 3.4 | 2.3 | 6.5 |

- **The hybrid adds 1.5 / 3.9 / 4.2 s** (median of each round's
  difference). Replay and fit together take 2.0 / 4.6 / 5.7 s today and
  3.6 / 8.7 / 9.8 s with the hybrid (median of each round's sum). The worker also
  reads the traces from the browser's database first, which takes the same
  time for both and is not measured here.
- **The full model's fit is most of it** (medians 1.3 / 3.8 / 3.9 s): 156
  features on every candidate, 2.5 times today's nonzero values (15.5
  million against 6.2 million on Expert). The stay-only and jump-only fits
  take 0.1 to 0.4 s each; the new columns 0.2 / 0.7 / 1.0 s.
- **Memory:** after a fit, the typed arrays its matrices hold come to 29 /
  57 / 63 MiB today and 110 / 212 / 236 MiB with the hybrid (each buffer
  counted once). That leaves out the fit's own working arrays and is not a
  peak.
- **One object shape for every matrix.** The same benchmark with
  `mixed` passes today's positions and the full matrix to the logit fit as
  they are, objects of other shapes than the stay and jump subsets
  (snapshot key `mixedShapes`). In its first round today's fit takes 8.0 /
  6.9 / 2.4% longer than the uniform median and the full fit -4.1 / +4.1 /
  +4.2% (Beginner / Intermediate / Expert), while the stay and jump
  fits that follow, the first fits after the code has seen a third shape,
  already take about twice as long. From the second round on the full fit
  takes about twice as long (7.5 s instead of 3.8 s on
  Intermediate) and today's fit about 1.5 times (2.4 s instead of 1.6 s).
  The worker fits a readout per replay opened, so a port should pass every
  matrix to the fit in one shape, as the prototype's `fitView` does. Today's
  app passes one shape only, so it runs at the uniform speed.

## What moving the readout would take

- `NextMove.gameRows` would compute two fields only `build-steps.js` adds
  today: the empty squares the previous move opened (`prevOpenedZeros`) and
  the press-to-press gap (`gapMs`).
- The gate and landing columns, the three fits and their combination move
  from the prototype into `next-move.js`, with every matrix in one object
  shape. They are checked against the harness as `next_move_hybrid_check.py`
  does here and `next_move_check.py` does for today's features.
- The readout explains a stay or a jump. Each candidate's reasons would come
  from the model that ranks it (stays against stays, jumps against jumps),
  and the jump model's three new feature groups need player words. That
  design is Ernest's decision.
- The new fit is timed in Firefox, which the latency budgets measure; these
  numbers are Node only.

## Limits

- Node, not Firefox, on a busy PC; one fixed window per size, before the
  confirming games. Reading the traces from the browser's database is not
  timed.
- The window does not slide with each scored game as the app's does
  (two_stage_window.py's limits).
- One player, one extract.
