# Covered-Board Time Left: Confirmation Result (2026-12-24)

The 2026-12-10 study ([live-time-left-2026-12-10.md](live-time-left-2026-12-10.md))
found that five features of the still-covered part of the board lowered
the error of the predicted time left on Intermediate and Expert wins. That
finding was exploratory. Its confirming test, fixed in
[live-time-left-confirm-2026-12-24.md](live-time-left-confirm-2026-12-24.md)
before this run, ran once on 2026-12-24. No Expert confirming win had been
scored before; 5 Beginner and 2 Intermediate ones may have been, in a
2026-12-13 rerun of the study (see the spec).

**Result: not confirmed on either tested size.** The error fell on both,
on Expert by as much as in the study and on Intermediate by about half as
much, but neither interval lies entirely below 0. This does not show the
features do not help; these games are too few to establish that they do.

Snapshot: `analysis/solve_time/time-left-confirm-2026-12-24.json` (the
script's output without the finish times of its games).

## The run

- **Code:** `analysis/solve_time/time_left_confirm.py`, run from a detached
  worktree of the freeze commit (`bb7cfa2`); all 23 pinned files matched at
  its start and end.
- **Extract:** taken at 2026-12-24 12:01 UTC, after the endpoint closed;
  15,849 records and 8,143 traces, none skipped as pending.
- **Endpoint:** the first finish day (UTC-8, turning at 04:00) with 60
  Expert wins after the cutoff was 2026-12-23, so the confirming wins are
  the Standard wins that ended from 2026-12-11 08:00 UTC to 2026-12-24
  12:00 UTC.
- **Training:** wins that ended before the earliest confirming start: the
  study's own 719 / 825 / 306 Beginner / Intermediate / Expert wins.

## Tested sizes

Mean absolute error of the time left over all checkpoints, with the
change and its paired 95% interval from resampling the confirming wins:

| Board | Base | + covered | Change [95%] |
| --- | ---: | ---: | ---: |
| Intermediate | 2.60 s | 2.47 s | -0.13 [-0.33, +0.07] |
| Expert | 6.88 s | 6.32 s | -0.56 [-1.24, +0.04] |

- **Intermediate:** 74 confirming wins over 6 finish days (1,405
  checkpoints). The change is 5.0% of the base error; the study's was
  -0.24 s [-0.40, -0.09] on 165 held-out wins.
- **Expert:** 63 confirming wins over 8 finish days (1,197 checkpoints).
  The change is 8.2% of the base error; the study's was -0.56 s [-1.11,
  -0.04] on 61 held-out wins.

## Reported, not tested

- **Beginner:** 1.02 s -> 1.06 s, change +0.03 s [-0.05, +0.11], on 57
  wins over 7 finish days.
- **Intervals from resampling finish days** instead of wins: Beginner
  [-0.01, +0.10], Intermediate [-0.21, +0.16], Expert [-1.32, +0.19] s.
- **Change at each checkpoint** (s, [95% from resampling wins]):

| Done | Beginner | Intermediate | Expert |
| ---: | ---: | ---: | ---: |
| 10% | +0.12 [-0.05, +0.27] | +0.24 [-0.27, +0.75] | -1.69 [-3.16, -0.37] |
| 25% | +0.15 [-0.02, +0.31] | -0.17 [-0.60, +0.23] | -0.54 [-2.04, +0.82] |
| 50% | -0.00 [-0.15, +0.15] | -0.21 [-0.60, +0.19] | -0.55 [-1.62, +0.48] |
| 75% | -0.11 [-0.18, -0.04] | -0.35 [-0.54, -0.15] | -0.21 [-0.87, +0.44] |
| 90% | +0.00 [-0.03, +0.03] | -0.09 [-0.21, +0.03] | -0.13 [-0.50, +0.23] |

- At 90% done, Beginner has 52 checkpoints; every other cell has one per
  confirming win.
- Ridge strengths (base, + covered): Beginner 10, 100; Intermediate 100,
  100; Expert 100, 10.
- The base error on these Expert wins (6.88 s) is lower than on the
  study's held-out Expert wins (10.53 s).

## What follows

- A time-left projection in the app, if one is ever shown, would gain
  nothing confirmed from running a logic solve of the covered board at
  each update.
- A second test would need new wins, after 2026-12-24 12:00 UTC, and more
  of them. As a planning estimate: about 170 Expert wins would give an 80%
  chance that the interval excludes 0 if the true change is -0.56 s, and
  about 360 Intermediate wins if it is -0.13 s. That test is in
  [BACKLOG.md](../BACKLOG.md), not frozen.
  - The standard error is taken as the interval's width over 3.92: 0.328 s
    on Expert (63 wins), 0.102 s on Intermediate (74 wins).
  - Wins needed = n × ((1.96 + 0.84) × SE / |change|)², which gives 168 and
    358.
  - This is a normal approximation that assumes independent wins and the
    same spread as in this run.
