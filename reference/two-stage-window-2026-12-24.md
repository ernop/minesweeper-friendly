# The hybrid next-move model at the readout's window (2026-12-24)

Exploratory. The confirmed hybrid two-stage model
([two-stage-confirm-result-2026-12-24.md](two-stage-confirm-result-2026-12-24.md))
was fitted once on every training game: 17,515 / 105,401 / 226,931 moves
(Beginner / Intermediate / Expert). The app's next-move readout fits on far
less: the newest whole games up to 20,000 positions, with the conditional
logit on the older 80% of those games (`next-move.js`). Its jump-only model
would then see about 2,000 jumps per size. Does the hybrid's gain hold at
that window?

## Method

- **Games scored:** the confirmation's own 466 scored games (31,822 moves),
  read from its private manifest.
- **Rows:** rebuilt with the code of 6e0eb8a (`build-steps.js`,
  `build-features.js`) from the extract the confirmation used. They differ
  from the confirmation's rows by the dwell fix (102f9cd) and the mind-map
  grid fix (6e0eb8a).
- **Two fits per size, each of all three models** (`base`,
  `+gate + landing`, hybrid), scored with the confirmation's own code
  (`two_stage_confirm.score_size`):
  - **All training games**, as the confirmation fitted.
  - **Readout window:** from the training games only, the newest whole games
    up to `NEXT_MOVE_POSITION_CAP` positions, then the older
    `NEXT_MOVE_LOGIT_SHARE` of them by count (both read from `next-move.js`).
- **Intervals:** 95%, from 2,000 paired resamples of the scored games (seed
  20261224). Nothing here is a test.
- Harness: `analysis/mentation_eval/two_stage_window.py`; snapshot
  `analysis/mentation_eval/two-stage-window-2026-12-24.json`. About 8
  minutes, 27 GB peak.

## The rebuilt rows reproduce the confirmation

Fitted on all training games, every model's log loss equals the
confirmation's to four decimals (`base` 1.2005, `+gate + landing` 1.1683,
hybrid 1.1549), and both contrasts match (`-0.0134`, `-0.0456`). Top-1
moves by at most 0.02 points. The two fixes since the confirmation do not
move these numbers.

## Result

Change in log loss of the move played, nats per move, pooled over the three
sizes. Lower is better.

| Fit | Hybrid vs base | Hybrid vs gate | Top-1 vs base |
| --- | ---: | ---: | ---: |
| All training | −0.0456 | −0.0134 | +0.81 |
| Readout window | −0.0426 | −0.0113 | +0.92 |

95% intervals at the readout window: against `base` `[−0.0462, −0.0392]`;
against `+gate + landing` `[−0.0131, −0.0095]`. "Gate" is `+gate + landing`;
top-1 is in percentage points.

Per size, at the readout window:

| Board | Fit moves | Fit jumps | Hybrid vs base |
| --- | ---: | ---: | ---: |
| Beginner | 14,070 | 2,373 | −0.0296 |
| Intermediate | 15,001 | 2,128 | −0.0479 |
| Expert | 14,562 | 2,149 | −0.0421 |

- **The hybrid keeps 93% of its gain over `base` at the readout's window**,
  and its top-1 gain is no smaller. About 2,100–2,400 jumps per size are
  enough for the jump-only model.
- **The gain against `+gate + landing` shrinks from −0.0134 to −0.0113** but
  its interval stays well below zero. On Beginner alone (1,119 scored moves)
  that interval spans zero in both fits, as in the confirmation.

## The window costs Expert more than when it was chosen

Every model fits worse on Expert at the window than on all training games,
by the same margin:

| Board | All training | Window | Change |
| --- | ---: | ---: | ---: |
| Beginner | 1.2169 | 1.2051 | −0.0118 |
| Intermediate | 1.1971 | 1.1819 | −0.0152 |
| Expert | 1.1428 | 1.2118 | +0.0690 |

Hybrid log loss per move. Top-1 falls 1.7 points on Expert (59.00% to
57.26%) and rises on the other two sizes.

The 20,000-position window was chosen from
[model-calibration-2026-12-10.md](model-calibration-2026-12-10.md), where
Expert lost 0.032 nats per move against all of its 185,000 positions and
Intermediate did better at the window. Here the Expert loss is about
twice that, with 227,000 training moves. This is a fact about the window
size, not about the hybrid: `base` loses 0.066 on Expert the same way.

## Limits

- The window is fixed before the first confirming game. The app's slides
  with each replayed game, so for later confirming games this window is
  older than the app's would be. That works against the window, and may
  account for part of the Expert loss.
- Only moves on a candidate are scored, as in the confirmation. The
  readout's chance of another move (its outside model, fitted on the newer
  20% of the window) is not part of this comparison.
- One player, one extract.
