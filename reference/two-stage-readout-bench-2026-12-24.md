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
the newer games that started after the last of those ended
(`nextMoveFitSplit`). They are scored on the confirmation's games of each
size. Rows: built with the code of 6e0eb8a from the 2026-12-24 extract.

## 1. The outside share stays calibrated

Harness `analysis/mentation_eval/two_stage_outside.py`; snapshot
`analysis/mentation_eval/two-stage-outside-2026-12-24.json`. Log loss counts
every move: `log q` for a move off the candidates, `log(1 - q) + log p` for a
candidate. 33,202 positions of 483 games.

| Readout | Log loss | Other moves predicted | Observed |
| --- | ---: | ---: | ---: |
| Today's model | 1.3674 | 3.71% | 4.16% |
| Hybrid | 1.3267 | 3.71% | 4.16% |

- **The hybrid lowers the log loss of every move by `-0.0407 [-0.0440,
  -0.0374]` nats** (95% interval, paired resamples of games). Per size:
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
  with the Python features the confirmation used. Beginner and Intermediate
  match bit for bit. On Expert 3 values differ, by at most 1.8e-15.
- **End to end:** fitted in JS, both readouts' log loss on the confirming
  games equals the Python harness's to within 1.2e-5 nats per move on every
  size (`bench-hybrid.js` against `two_stage_outside.py`).
- **Unit test:** `test-next-move-hybrid.js` checks hand-worked values on a
  three-move game and fails on each of eight altered feature definitions.

## 3. The fit takes 3 to 4 times as long and holds 4 times the arrays

Harness `analysis/mentation_eval/bench-hybrid.js`; snapshot
`analysis/mentation_eval/two-stage-readout-bench-2026-12-24.json`. Node 22 on
this PC while other projects kept it busy (load average 8 to 12 on 32
cores). Each fit was timed 5 times, alternating; the table gives medians, in
seconds. "Fit" here is everything after the shared step that builds today's
features (0.3 / 0.5 / 0.6 s): for today's model the logit and outside fits,
for the hybrid the new columns, the three fits, and the outside fit.

| Board | Today | Hybrid | Extra wait |
| --- | ---: | ---: | ---: |
| Beginner | 0.7 | 2.3 | +1.6 |
| Intermediate | 1.5 | 5.7 | +4.2 |
| Expert | 1.7 | 6.6 | +4.9 |

- **The full model's fit is most of it** (1.3 / 4.2 / 4.6 s): 156 features
  on every candidate. The stay-only and jump-only fits take 0.15 to 0.4 s
  each.
- **The readout's whole wait also includes replaying the games**, which the
  hybrid does not change (measured earlier in Node on the newest 20,000
  positions: 1.7 / 4.2 / 4.8 s). Today's whole wait is then about 3 / 6 / 7 s
  and the hybrid's about 4 / 10 / 12 s.
- **Memory:** typed arrays during the fit go from about 64 MB to 236 MB on
  Intermediate and from 67 MB to 262 MB on Expert. The full matrix holds 2.5
  times today's nonzero values (15.5 million against 6.2 million on Expert),
  and repeats today's columns.
- **One object shape for every matrix.** When matrices of several object
  shapes reached the same fit code, every later fit ran about 1.6 times
  slower (Intermediate's full fit 7.8 s instead of 4.0 s; today's fit 2.4 s
  instead of 1.5 s). The worker fits many replays in one session, so a port
  must pass every matrix in one shape (`fitView` in the prototype). Today's
  app fits one shape only and is not affected.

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
  confirming games.
- The window does not slide with each scored game as the app's does
  (two_stage_window.py's limits).
- One player, one extract.
