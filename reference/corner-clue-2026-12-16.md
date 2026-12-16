# Which clue changes the next click: observed B3 shift after A3 = 2, no detected shift after A3 = 1 (2026-12-16)

The [corner sequence](pattern-knowledge-2026-12-12.md) opens `A1`, `A2`,
`A3`, `B3` in order (columns A, B, C = x 0, 1, 2 from the left; rows 1 to
4 = y 0 to 3 from the top). With `A1 = 1` and `A2 = 1`, the digits on `A3`
and `B3` decide whether `C2`, `C3` and `C4` are proven safe before move 5:

- **Proof:** `1/1` and `2/2` (`A3/B3`) prove all three safe.
- **Control:** `1/2` and `2/3` change only `B3` by one, so one of the three
  holds a mine and none is proven.

This study (BACKLOG "Which clue changes the next click?") compares move 5
between each proof position and its control with the same `A3`. Scripts:
`analysis/mentation_eval/build-corner-clue.js` (extraction) and
`analysis/mentation_eval/corner_clue.py` (contrasts), method in
[analysis/mentation_eval/NOTES.md](../analysis/mentation_eval/NOTES.md);
snapshot `analysis/mentation_eval/corner-clue-2026-12-16.json` (aggregates
only). The design and its six primary tests were committed (`752769c`,
then `c31bf9d`, `e90bec8` and `4da2e70` after three Codex audits) before
any move-5 outcome was examined.

## Data and design

- **Games:** the 2026-12-11 export (traces SHA-256 `e39fa5a5...`); all
  6,788 traced Standard games replay through every builder check. Matched:
  `1/1` 240, `1/2` 141, `2/2` 65, `2/3` 54 games. Guardian Angel was on in
  every game; it never changes a shown number, so the replay shows what
  the player saw.
- **Outcomes on move 5:** opening `C1`; opening one of `C2`, `C3`, `C4`;
  the press gap from `B3`'s press to move 5's press.
- **Contrasts:** proof minus control, weighted across board sizes,
  bootstrapped by research sitting (a run of play with no idle break over
  15 minutes). The six primary tests form one family: each gets a 99.17%
  interval, so the six together target 95% coverage.

## Result of the fixed tests

| Contrast (proof - control) | A3 = 1 | A3 = 2 |
| --- | --- | --- |
| Opens C1, points | -0.3 [-10.2, 9.3] | -48.1 [-70.0, -25.5] |
| Opens C2-C4, points | +0.6 [-8.2, 8.8] | +40.8 [17.6, 61.0] |
| Press gap, ratio | 1.01 [0.91, 1.10] | 0.98 [0.86, 1.10] |

(99.17% intervals; 112 sittings at `A3 = 1`, 66 at `A3 = 2`.)

| Position | Opens C1 | Opens C2-C4 | Median gap |
| --- | --- | --- | --- |
| 1/1 (proof) | 206 of 240 | 30 | 293 ms |
| 1/2 (control) | 123 of 141 | 15 | 292 ms |
| 2/2 (proof) | 25 of 65 | 35 | 361 ms |
| 2/3 (control) | 46 of 54 | 8 | 402.5 ms |

- **After `A3 = 1`, no move-5 difference is detected between `B3 = 1` and `B3 = 2`.** The player
  opens `C1` about 86% of the time in both positions, with no detected speed
  difference; the 99.17% interval still allows roughly a 10-point shift either way.
- **After `A3 = 2`, `B3` is associated with a large move-5 shift.** In `2/2` the player opens `C1` 48.1 points
  less often and a proven-safe `C2` to `C4` 40.8 points more often than in
  `2/3`. No press-gap difference is detected.

Because `1/1` vs `1/2` compares `B3 = 1` against `2` while `2/2` vs `2/3`
compares `B3 = 2` against `3`, these contrasts do not exclude digit-specific
reactions in general. The design also cannot separate seeing the proof from
reacting to the `2/2` pair itself or to the changed risk (in the controls one
of `C2` to `C4` holds a mine); treat those mechanisms as hypotheses for
validation.

## Robustness

- **Within size and sitting** (only games whose sitting holds both
  positions; 95% intervals): at `A3 = 1`, `C1` `+6.1 [-2.8, 15.3]`, `C2-C4`
  `-3.6 [-11.8, 4.3]`, gap `1.01 [0.92, 1.08]` over 49 sittings. At
  `A3 = 2`, only 10 sittings hold both; the estimates (`-64.7` and
  `+55.1` points) point the same way, and their intervals are withheld:
  the rules need each outcome in at least 5 sittings of each position, and
  `2/2` games opening `C1` come from 2 of them, `2/2` games not opening
  `C2` to `C4` from 4.
- **Leaving out games with a no-op click** before move 5: unchanged (`A3 = 1`: `-0.7`,
  `+1.0`; `A3 = 2`: `-47.7`, `+40.2` points).
- **Balance check:** the gap from `A3`'s press to `B3`'s press comes before
  `B3`'s digit is shown, so it should not differ. At `A3 = 1` it does not
  (`0.97 [0.93, 1.01]`). At `A3 = 2` that gap was longer in `2/2` games,
  ratio `1.10 [1.02, 1.17]` (nominal 95%; within sitting
  `1.08 [0.96, 1.23]`).
  Identical visible boards do not establish that the pre-`B3` pace imbalance
  is unrelated to subsequent choices; this remains an unresolved limitation
  of the observational contrast, so the `2/2` vs `2/3` shift is an observed
  association rather than an isolated causal proof.

## Secondary and descriptive

- **`1/1` against `2/2`** (the same proof, but `A3` differs before `B3`
  opens): `1/1` opens `C1` `+49.2 [33.9, 63.2]` points more often and moves
  faster (gap ratio `0.83 [0.77, 0.89]`); it was also faster before `B3`
  (`0.92 [0.87, 0.98]`).
- **The cost of the sweep in `1/1`:** of 206 `C1` openings with three
  proven-safe squares on offer, 42 hit a mine and ended the game; all 30
  proven-safe openings were safe. After a surviving `C1`, move 6 opened
  `C2` to `C4` in 162 of 164 games. In `1/2`, 24 of 123 `C1` openings hit a
  mine; in `2/2`, 4 of 25; in `2/3`, 9 of 46.

## What it means

- **Hypothesis for next-move prediction (to validate):** in these traces, at
  the `1-1-1` corner move 5 overwhelmingly follows the `C1` sweep with no
  detected shift when `B3 = 1` proves `C2`–`C4` safe, whereas at `2/2` a
  proven-safe square is more common. Whether conditioning next-move features on
  `A3`/`B3` improves held-out prediction needs separate validation.
- **Still open:** whether the `A3 = 2` contrast follows the digits or the
  route, tested on new reflected practice positions (BACKLOG).
