# Hybrid Two-Stage Next-Move Model: Confirmation Result (2026-12-24)

The 2026-12-14 study ([two-stage-jumps-2026-12-14.md](two-stage-jumps-2026-12-14.md))
found that a hybrid next-move model predicts the player's next move
better than the best single model. The hybrid takes the single model's
probability that the player jumps away from the previous move, then picks
the move with one model fitted only on stays and one fitted only on jumps.
That finding was exploratory. Its confirming test, fixed in
[live-two-stage-2026-12-14.md](live-two-stage-2026-12-14.md) before any
confirming game existed, ran on 2026-12-24.

**Result: both contrasts confirmed.** On 31,822 moves of 466 games played
after the freeze, the hybrid's log-loss is lower than that of the best
single model (`+gate + landing`) and that of the app's next-move model
(`base`). Both 97.5% intervals lie entirely below 0.

Snapshot: `analysis/mentation_eval/two-stage-confirm-2026-12-24.json` (the
script's output without the finish times of its games).

## The run

- **Code:** `analysis/mentation_eval/two_stage_confirm.py` and its
  builders, run from a detached worktree of the freeze commit (`5dfa025`);
  the 21 pinned files matched.
- **Extract:** taken at 2026-12-24 12:01 UTC, after the endpoint closed:
  15,849 records and 8,143 traces, none skipped as pending. The pinned
  extractor is the same file, byte for byte, in both freeze commits. So
  the time-left confirmation's extract, taken at that time, served this
  test too.
- **Steps and features:** `build-steps.js` replayed all 7,655 traced
  Standard games. `build-features.js` then built the feature arrays, and
  the script checked the hashes of both files.
- **Three scoring attempts.** The scoring step ran out of memory twice
  before it wrote or printed anything:
  - at 15:48 UTC, when the PC as a whole ran out of memory (15.1 GB peak);
  - at 19:07 UTC, when it reached a 24 GB cap set for the run.
  - The third attempt, at 19:08 to 19:14 UTC, finished, with a 27 GB peak.
  - The spec allows a rerun after an interrupted run. Each attempt
    checked the same files, which had not changed between attempts.
- **Earlier use of these games:** until the endpoint closed, these games
  had been read only for their counts and finish days. After it closed,
  the time-left confirmation read their boards and solve progress from the
  same extract; it computes no next-move score.

## Games

- **Confirming games:** the 621 traced Standard games that ended from
  2026-12-16 08:00 UTC to the end of the endpoint finish day, 2026-12-23
  (UTC-8, turning at 04:00), over 7 finish days. All were replayed into
  move rows. 466 have at least one scorable move (a move whose square is
  among the candidates), for 31,822 scored moves.
- **Training games:** the 7,034 traced Standard games that ended before
  the earliest confirming start.

## Tested contrasts

Log-loss of the move played, in nats per move, pooled over the three
board sizes. Each interval is a two-sided 97.5% interval from 2,000 paired
resamples of the scored games:

| Contrast | Change [97.5%] | Top-1 change |
| --- | ---: | ---: |
| Hybrid minus `+gate + landing` | -0.0134 [-0.0153, -0.0114] | +0.32 points |
| Hybrid minus `base` | -0.0456 [-0.0494, -0.0419] | +0.80 points |

- The study found `-0.0139 [-0.0151, -0.0127]` (95%) against `+gate +
  landing` on 1,034 held-out games. Against `base`, its point estimates
  differed by `-0.0404`.
- The top-1 changes are reported, not tested.

## Reported, not tested

Pooled over sizes:

| Model | Log-loss | Top-1 |
| --- | ---: | ---: |
| `base` | 1.2005 | 57.62% |
| `+gate + landing` | 1.1682 | 58.11% |
| Hybrid | 1.1549 | 58.43% |

By size, log-loss of `base` / `+gate + landing` / hybrid:

- **Beginner:** 63 scored games, 1,119 moves: 1.2456 / 1.2195 / 1.2168;
  top-1 53.89% / 54.78% / 54.96%. Training: 1,150 games, 17,515 moves.
- **Intermediate:** 87 games, 5,552 moves: 1.2467 / 1.2104 / 1.1971;
  top-1 55.39% / 56.20% / 56.50%. Training: 2,192 games, 105,401 moves.
- **Expert:** 316 games, 25,151 moves: 1.1883 / 1.1567 / 1.1428; top-1
  58.28% / 58.68% / 59.01%. Training: 3,692 games, 226,931 moves.

## Limits

- Expert games carry 79% of the scored moves, so the pooled result is
  mostly an Expert result. No size was tested on its own.
- The interval resamples games. It does not show the gain holds from one
  day to the next; the games come from 7 finish days of one player.
- The models were fitted once and never refitted.

## What follows

- The hybrid is the first next-move design with a confirmed gain over the
  app's model. It would add the jump-gate and landing features
  (`optional_jumps.py`, `jump_landing.py`) to `next-move.js` and fit
  three models per size in place of one.
- `next-move.js` and `mind-map.js` were frozen for this test. The fixes
  waiting on it are listed in [BACKLOG.md](../BACKLOG.md). The stall-fit
  confirmation, still waiting for games, runs from its own worktree, so
  changes to these files on `master` do not affect it.
