# Expert next-move readout windows, sliding: no larger window predicts better (2026-12-24)

Exploratory. The replay's next-move readout fits on the newest whole games
up to 20,000 positions, with the logit on their older 80% by game count.
With that window fixed before the confirmation's games, Expert fitted
0.069 nats per move worse than on all its history
([two-stage-window-2026-12-24.md](two-stage-window-2026-12-24.md)). This
note measures whether a larger window would help when it slides as the
app's does.

Harness `analysis/mentation_eval/two_stage_expert_windows.py`; snapshot
`analysis/mentation_eval/two-stage-expert-windows-2026-12-24.json`. Rows:
built with the code of 6e0eb8a from the 2026-12-24 extract.

- **Scored games:** the confirmation's 435 Expert games in start order, in
  28 blocks of 16 (the last holds 3). Each block is scored with models
  fitted on the games that ended before its first game started, earlier
  confirming games included. 316 of the games have moves with a candidate
  that was played, 25,151 moves in all; these are the same games and moves
  the fixed-window study scored.
- **Windows:** 20,000 positions (the app's), 40,000 and 80,000. A
  one-block trial at 160,000 was stopped by a 12 GB memory cap; larger
  windows are not measured.
- **Two logit splits** for the larger windows:
  - *app*: the logit on the window's older 80% of games, as the app splits
    any window. Because the newest fifth goes to the outside model, a larger
    window moves the logit's games back in time: for the first block the
    20,000 window's logit covers Dec 4 to 14, the 40,000 window's Nov 30 to
    Dec 14, and the 80,000 window's Nov 23 to Dec 4.
  - *fixed outside*: the logit takes every game of the larger window older
    than the newest fifth, by game count, of the app's own window (the
    boundary of the app's logit split), so a larger window only adds older
    games. The app's outside model uses those of the newest fifth that
    started at or after the logit's last game ended.
- **Both models:** today's model (base) and the hybrid two-stage model,
  scored as the confirmation scores them (log loss of the move played among
  the candidates).

## Result

| Window | Base | Hybrid | Hybrid vs 20,000 |
| --- | ---: | ---: | ---: |
| 20,000 | 1.1846 | 1.1422 | |
| 40,000, app split | 1.2091 | 1.1658 | +0.0236 |
| 80,000, app split | 1.1946 | 1.1502 | +0.0080 |
| 40,000, fixed outside | 1.2048 | 1.1614 | +0.0192 |
| 80,000, fixed outside | 1.1903 | 1.1458 | +0.0036 |

- **No larger window predicts better.** With the hybrid, 95% intervals
  (paired resamples of games): 40,000 `+0.0236 [+0.0192, +0.0280]`, 80,000
  `+0.0080 [+0.0038, +0.0121]`; with the fixed outside, 40,000 `+0.0192
  [+0.0149, +0.0235]` and 80,000 `+0.0036 [-0.0004, +0.0075]`. Today's model
  shows the same order. Top-1: 59.00% at 20,000 against 58.42 to 59.12% for
  the larger windows.
- **The sliding 20,000 window matches all history.** On these moves the
  hybrid fitted once on all training games scored 1.1428 and the fixed
  20,000 window 1.2118; the sliding 20,000 window scores 1.1422. The fixed
  window's deficit came from its age, not its size.
- **The hybrid's gain holds at every window:** `-0.042` to `-0.045` against
  today's model.
- **Larger windows win only while the small one's logit is stale**
  (per-block numbers: snapshot key `perBlock`).
  Through the fifth block (4,036 moves) the 20,000 window's logit holds no
  confirming game (any in the window sit in its newest fifth, which goes to
  the outside model), and every larger window does better (hybrid 1.1734 at 20,000,
  1.1303 at 80,000 with the fixed outside). From the sixth block on (21,115
  moves), as confirming games enter its logit, the 20,000 window does
  better than each larger one in 21 or 22 of the 23 blocks (1.1362 against
  1.1487 at best). The 40,000 window does worse than the 80,000 one in both
  splits, so the effect is not monotonic in size; which older days resemble
  recent play is not measured here.

## What a larger window costs in the worker

Harness `analysis/mentation_eval/bench-hybrid.js` with the app split, run
once per window size, in one session; snapshot
`analysis/mentation_eval/two-stage-expert-windows-bench-2026-12-24.json`.
Node, medians of 5 rounds, in seconds. The PC was busier than for
[two-stage-readout-bench-2026-12-24.md](two-stage-readout-bench-2026-12-24.md)
(load average 17, 23 and 31 at the start of the three runs, against 5 to
11 there): at 20,000 the replay took 7.3 s against 3.4 s there and the
hybrid's fit 8.2 s against 6.5 s, and the larger windows ran under more
load.

| Window | Replay | Today's fit | Hybrid fit |
| --- | ---: | ---: | ---: |
| 20,000 | 7.3 | 2.7 | 8.2 |
| 40,000 | 17.3 | 6.0 | 15.7 |
| 80,000 | 26.3 | 9.2 | 27.9 |

- **Time grows roughly in proportion to the window:** replay plus the
  hybrid's fit takes 15.5 / 33.0 / 54.2 s (median of each round's sum).
- **Memory grows about in proportion:** the typed arrays the fitted matrices hold
  come to 63 / 119 / 222 MiB with today's model and 236 / 444 / 831 MiB
  with the hybrid.

## Limits

- The window slides every 16 games, not with each game as the app's does,
  so a game sees a window up to 15 games older than the app's.
- One player, one extract, one week of confirming games; the early-block
  result shows that the best window depends on how recent the data is.
- The outside model is not refitted per window (the logit only), and the
  fixed-outside split is not timed; its logit fits on 11% and 19% more
  moves than the app split's at 40,000 and 80,000.
- Worker times are Node on a busy PC, not Firefox.
