# Confirmation spec: the stall-fit next-move readout (frozen 2026-12-15)

[stall-next-move-2026-12-15.md](stall-next-move-2026-12-15.md) found that
2 s into an interval with no press, a model fit on stalled moves with the
cursor during the stall (M2) predicts the move played much better than
the next-move model as of the previous move (M0). It also found that the
cursor adds to a refit without it (M1). Those held-out games had already
been scored by earlier next-move studies, so the results are hypotheses.
This file fixes the confirming test on games played after it. It was
committed before any confirming game existed (b19b18e) and amended twice,
still before the cutoff: for pre-freeze audit 619 (99a4684: the
inconclusive rule, power simulated on the endpoint rule, the eligibility
wording) and for re-audit 620 (69e9541: a size with no stalled move).
Re-audit 621 found nothing at P2 or above. Nothing below may change once
a confirming game has been scored.

## Games

- **Candidate games:** traced Intermediate and Expert Standard games, won
  or lost, that ended at or after **2026-12-17 08:00 UTC** (00:00 PST).
  "Traced" means the extract's own trace inventory (`extract.json`) lists
  the game's trace.
- **Finish day of a game:** the day, turning at 04:00, that contains its
  finish, always at the fixed offset UTC-8 (PST), whatever offset the game
  recorded.
- **Endpoint:** the first finish day D by whose end there are at least
  **800** candidate games over at least **20** finish days. T is 04:00
  UTC-8 on the calendar day after D (12:00 UTC), so no later game can move
  it.
- **Confirming games:** the candidate games that ended before T and that
  `build-steps.js` replayed into at least one move row. Candidates it could
  not replay are reported by replay status, and replayed candidates with
  no move row are counted; neither is scored. Later games are never used.
- **Training games:** traced Standard games that ended before the earliest
  start of any confirming game, so no training game overlaps a confirming
  one.
- **Closed extract and matching rows:** the same checks as
  [live-two-stage-2026-12-14.md](live-two-stage-2026-12-14.md), through
  that script's own functions (`two_stage_confirm.py`, pinned below):
  - the extract was taken after T in one read transaction by the frozen
    extractor and skipped nothing still awaiting evaluation;
  - the steps rows, their history start times, and the feature arrays are
    bound by SHA-256 to that extract's bytes and to the frozen code.
- **Cursor during the stall:** the script builds it itself during the run.
  It checks the extract's `traces.jsonl.gz` bytes against the extract's
  SHA-256, writes those bytes to a private folder, and runs the frozen
  `build-stall-cursor.js` from its private copy of the pinned code on
  them. Its rows must match the steps rows game by game, row count and
  candidate order (`stall_next_move.load_cursor`).

## Stalled moves

A move row is a stalled move when all of these hold:

- no button was pressed (left or right) for more than 2 s after the
  previous move took effect;
- the page was unfocused for under 1 s of those 2 s, and the cursor was
  off the board for under 1 s of them, each measured on its own (so the
  two together can reach just under 2 s);
- the move played is one of at least two candidates.

All of this is known 2 s after the previous move, except that the played
move is a candidate, which is known only afterwards; every next-move
evaluation scores only such moves. Games recorded without a page state
cannot show whether the page was focused; their moves are left out and
counted. This is `stall_next_move.eligible` at 2,000 ms.

## Models

Per board size (Intermediate and Expert), fitted once on the training
games and never refitted:

- **Base score:** the 103 candidate features of `next-move.js`, the app's
  next-move readout's model, fit on every scorable move of the training
  games (`evaluate.fit_logit`).
- **M0:** the base score with one refit weight, fit on the training games'
  stalled moves.
- **M1:** M0 plus 12 candidate facts known at the previous move: its
  deducible-since age band, its distance band from the previous move,
  whether it is a counting move, and whether it is a flag or a chord.
- **M2:** M1 plus 7 cursor facts known 2 s after the previous move: the
  cursor time over the candidate's 3x3 block before the last second and
  in the last second, and the cursor's distance band from it at 2 s.

These are `stall_next_move.py`'s models (`design`, `fit`, `score`); the
tests check that the script's fitting and scoring give the same log-loss
as that study's on the same designs. A move's features use only its own
game up to the prediction time.

## Test

- **Score:** the log-loss of the move played (nats per move) over every
  stalled move of the confirming games, both sizes pooled.
- **Two contrasts:**
  - M2 minus M0: does the stall-fit readout with the cursor beat the
    next-move model on stalled moves?
  - M2 minus M1: does the cursor during the stall add to the refit?
- Each gets a two-sided 97.5% interval (Bonferroni over the two) from
  2,000 resamples of finish days, with random seed 20261220, drawn for
  M2 minus M0 first. Finish days are the resampling unit because the
  exploratory study's gains varied from day to day; the change is the
  ratio of the summed per-move change to the number of moves
  (`stalls.ratio_ci`).
- **Confirmed** if a contrast's interval lies entirely below 0; each
  contrast is decided on its own. Otherwise that gain is not confirmed.
- **Inconclusive** if the stalled moves of the confirming games fall on
  fewer than 10 finish days: no interval is drawn and neither contrast is
  decided, because a few days cannot show how much the gain varies from
  day to day. The 20 finish days of the endpoint count every candidate
  game, and a day can have no stalled move. Ten is the exploratory
  study's rule for drawing an interval at all.
- A size with no confirming stalled move adds none to the pooled score;
  with none in either size both contrasts are inconclusive. A size with
  no training stalled move stops the run with an error, since its models
  cannot be fit.
- **Also reported, descriptive only:**
  - M1 minus M0 with a 95% interval (none below 10 scored finish days);
  - each model's log-loss and top-1 rate, M0's log-loss before its refit,
    and the uniform-choice log-loss;
  - log-loss and top-1 by time from 2 s to the press (under 0.5 s, 0.5 to
    1.5 s, 1.5 s or more);
  - per size: training games and stalled moves, confirming and scored
    games, scored moves, finish days, log-loss, top-1, and M2's weights;
  - the moves left out, by reason.
- Only these two contrasts are tested; no other model, size, prediction
  time, or scope is.

## Power

`analysis/mentation_eval/stall_confirm_power.py` simulated 400
confirmations per entry from the exploratory study's held-out games:
1,132 Intermediate and Expert games over 16 finish days, 13 of them with
stalled moves at 2 s (259 moves, one day holding 157). Each simulated
confirmation draws finish days, with all their games and stalled moves
(days without a stalled move included), until the endpoint rule holds,
then scores them as the script does, inconclusive rule included.
Snapshot: `analysis/mentation_eval/stall-confirm-power-2026-12-15.json`.

Runs confirmed out of 400, at 800 games over 20 finish days:

| Contrast | Exploratory effect | Half of it |
| --- | --- | --- |
| M2 minus M1 | 400 | 400 |
| M2 minus M0 | 399 | 80 |

- "Half of it" shifts every move's change so the mean is half the
  exploratory one.
- No run was inconclusive. The median run reached the endpoint with 16
  or 17 finish days with stalled moves and 281.5 to 302 stalled moves.
- M2 minus M0 carries the day-to-day spread of the stall refit (M1 minus
  M0), so it needs close to the exploratory effect to be confirmed. At
  half of it, 1,200 games over 40 days would raise its count only to 167.
- M1 minus M0 alone would have been confirmed in 108 runs at 800 games
  over 20 days and 271 at 1,200 games over 40, which is why it is
  descriptive here.
- In the ten weeks before the 2026-12-11 extract, 74 to 1,270
  Intermediate and Expert games a week were played, on 3 to 8 finish days
  a week. At their average pace the 20 finish days take about three to
  four weeks, and the 800 games come sooner.

## Running it once

- Until the endpoint is complete, the only facts read from games after the
  cutoff are the number of candidate games and their finish days
  (`analysis/mentation_eval/stall_confirm_count.py` counts the traces
  store as the extract's inventory does and prints nothing else about
  them; it only says when to extract). The script checks the endpoint and
  the closed extract before it reads any feature.
- The script reads each pinned file once, checks those bytes against the
  list below, and runs from a private copy of them; run as a script it
  imports none of the scoring code from the checkout, and every pinned
  module it loads must come from that copy.
- The pinned files will change on `master` before the run, so the scripts
  run from a detached worktree `W` of the commit that froze this file
  (`git worktree add --detach W <commit>`), with the main checkout's venv
  and a gitignored data folder, from `analysis/mentation_eval` of the main
  checkout:
  - `.venv/bin/python W/analysis/mentation_eval/extract_idb.py <IDB_SQLITE> data`
  - `node W/analysis/mentation_eval/build-steps.js data`
  - `node W/analysis/mentation_eval/build-features.js data`
  - `.venv/bin/python W/analysis/mentation_eval/stall_confirm.py data data/stall-confirm.json`
- The script writes one output file in the gitignored data folder and
  never overwrites it; it is published atomically, as the two-stage
  confirmation's is. The file holds the result, the repository revision,
  and the finish times of the training and confirming games. The
  committed snapshot is that file without the finish times; only
  aggregates are committed.

## Checked before freezing

- On the exploratory study's data and designs at 2 s, the script's
  fitting and scoring (`score_size`) give exactly that study's pooled
  log-loss: `2.935280972725146` (M0), `2.238869926746779` (M1), and
  `1.8158230522119745` (M2) over 259 moves.
- The whole script ran once through its own launcher: a committed copy of
  the pinned files with only the cutoff moved back to 2026-11-28 08:00 UTC
  and the endpoint to 400 games over 8 finish days, and a spec pinning
  that copy. It ran on a fresh closed extract (2026-12-15; 7,509 traces,
  none pending; 7,030 Standard games, all replayed), so only games played
  before this freeze and already used by earlier studies were scored.
  That run is a test of the code, not a result:
  - every check passed, and it left no private copy behind;
  - endpoint 2026-12-07; 694 candidate games, all replayed with move rows;
  - 240 stalled moves over 8 finish days (25 Intermediate, 215 Expert);
  - the 11 games without a page state were all training games;
  - about 2 minutes and 10.6 GB at peak.
- After pre-freeze audit 619 (the inconclusive rule, power simulated on
  the endpoint rule, eligibility wording), the amended script ran through
  the same launcher on the same extract:
  - with the endpoint at 400 games over 8 finish days, the 240 stalled
    moves fell on 8 finish days, so both contrasts were inconclusive with
    no interval, as the rule requires;
  - with the endpoint at 400 games over 12 finish days (through
    2026-12-11), 738 confirming games gave 246 stalled moves on 11 finish
    days, and both contrasts were decided with intervals;
  - every check passed and no private copy was left behind.
- After re-audit 620 (a size with no stalled move), the script ran again
  through the launcher at 400 games over 12 finish days with the same
  result.

Tracked in [BACKLOG.md](../BACKLOG.md) and `STATUS.md`.

## Frozen code

- `analysis/mentation_eval/stall_confirm.py` `6c9466cf8a15ea15ab8557065cc44ecbf7384ee5dd46d2f92568e02651661c23`
- `analysis/mentation_eval/stall_next_move.py` `f598d9fa758c2d1bd9eec5641526083baa9df3fd25e8804074338a3263f8a1a3`
- `analysis/mentation_eval/two_stage_confirm.py` `312abb76aa39127c0a3e37ee8209cce2fd7cf97b22029417fa2c2b29f5608d92`
- `analysis/mentation_eval/two_stage_jumps.py` `0ac8f1e15e24b26305575dac7062e03b87bdb881af0897dac4875d4cd45ac9e7`
- `analysis/mentation_eval/jump_landing.py` `a0f60bf7bd6f83dec52e89cafe7b8907cf47485fbac73df2e9ebea52d058c4eb`
- `analysis/mentation_eval/optional_jumps.py` `bd705ce0d5ae0ac44b00ca3204bcca42870667f9483360b6ad54ab18d2acdffd`
- `analysis/mentation_eval/jump_area.py` `d0d31a8b559e05494029703653bf6955464ce1c5c07642236ac4db34db989f44`
- `analysis/mentation_eval/loss_cue.py` `2b3ab094b6cc3a9e47c4d4e61aba197fbb58dec8af096de215dcc8fe5797cb7a`
- `analysis/mentation_eval/state_terms.py` `973d2a7d3532ea45f1b0ac4b4e988a0586ccfc620da2619f104a9ec643c90d43`
- `analysis/mentation_eval/patterns.py` `3a11f84bc08a06fa3a28224fa1b5f7fcf34b18de93f03f92b7ed629f83d04305`
- `analysis/mentation_eval/evaluate.py` `62e0d437ea181276bdf4f6f52b6d19a4ab53b9ae74dc4a1fadc382442de5f053`
- `analysis/mentation_eval/extract_idb.py` `d5505e72951c6c6019497dfe86444b97a80003348f62c24e17ed9e1e154eb8fa`
- `analysis/mentation_eval/build-steps.js` `713ae9acddc9a5a410b904f6623be3215cfa0a6d7cff3b49d8ef5104c91aa634`
- `analysis/mentation_eval/build-features.js` `8654368362517d0096a0eb92aa6e126ff114bbaf8a64941e1616bea6f81dc2ad`
- `analysis/mentation_eval/build-stall-cursor.js` `4360cbc51bbc040a620d0fda26562e1d29b975378abd6ac0a4192f77e27268aa`
- `analysis/solve_time/build-stalls.js` `ed72537b386e4d7a4ebebc6295cf21e99527c7943547ca27cde3d723d7ea5a35`
- `analysis/solve_time/build-stall-paths.js` `88f12ab07b3f06152dd99d3c46db8227f6218205091908eb9c118e19a8ff9e95`
- `analysis/solve_time/build-boards.js` `3628054a3b94080ecf0fd4825634bc17484c8b9356400f5f0dec55092ff474ca`
- `analysis/solve_time/stalls.py` `8d730e5a57c30a32c353a780cfd527d5e64729b4873f5ae509a56ddef3e32a82`
- `analysis/solve_time/solve_time.py` `7ccd9033360fd6472136a3221ed0f031ce05cbc4438ebc59642885a0dc2ec492`
- `analysis/state_drift/drift.py` `74ec8933fa30a9e0d02e45319ab2211648e78eeb112a7bbdef6bffb450f73509`
- `reference/board-metric-calculators.js` `f84d2279dd27f64acdde7c7dc63917cd7a037679a1b64fb3a672aaf2792d49c1`
- `reference/board-structure-metrics.js` `5ab83fc2425da9ad6613231cb1463073f1ac4d526c09d3f6be85aa20b62e007f`
- `next-move.js` `179f1f3b61a7345639c15291d68a5e6a6f48404dc6b653b206fb1c2362997c5a`
- `mind-map.js` `a3fe3d57dfa9945a8f4b0c2dd40d7df19f8c6742c59a9791a77a76cd3647f269`
- `training-core.js` `3dbb6463af173e1b2ddbd9bb6af554e70433e65c1e45173e0124042bd86157af`
- `coach.js` `a5f6bec69bc2a2f6df39a4984471f961c1e4ce4c04a4d77c367c8f7f2be780df`
- `guardian-angel.js` `dafd54d4cc05e20dd6cec024c6a4df4b2f6ec91ea839f6d31be42d0cdd830f0e`
- `solver.js` `aacfc92fbe68681aff61de80820e60f7c22a2bff21fc14a9a2dcee6384a22206`
- `rng.js` `a982e17264532a4492eaea5e3d4632b5ccbbf652e59b7e97a07574dd2bef9b2c`
- `zini.js` `d588f58809fb3e6e32ae2a723da27a65eec65145f0808997e9c726cfc38d6d3a`
- `board-shape.js` `eeb935ba31ba320bfc4b8e4ded97bae202feaae526a2a213441ca3f80b80a331`
