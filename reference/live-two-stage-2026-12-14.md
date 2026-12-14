# Confirmation spec: the hybrid two-stage next-move model (frozen 2026-12-14)

[two-stage-jumps-2026-12-14.md](two-stage-jumps-2026-12-14.md) found that
a hybrid next-move model (the single `+gate + landing` model's probability
that the player jumps, with stays and jumps each predicted by a model fit
only on its own kind of move) lowered held-out log-loss by
`-0.0139 [-0.0151, -0.0127]` nats per move against `+gate + landing`. Those
held-out games had already been scored by earlier next-move studies, so
the result is a hypothesis. This file fixes the confirming test on games
played after it. It was committed before any confirming game existed
(ecd727d) and amended four times, still before the cutoff: for pre-run
audit 496 (d57b704: the files are bound to their extract and code, the
readiness count reads the trace inventory, and the resampled games are
named), for re-audit 497 (66cf5ef: every hash is of the bytes the run
used, the feature arrays carry their own hashes, and the extract refuses
a trace stored under another key), for re-audit 502 (305d5b6: the
extract hashes the bytes as it writes them, the rows bind the feature
code to the frozen hashes, and the script runs from a copy of the bytes
it checked), and for re-audit 505 (the extract records the hash of the
extractor code that ran, which must be the frozen one).
Nothing below may change once a confirming game has been scored.

## Games

- **Candidate games:** traced Standard games on Beginner, Intermediate,
  and Expert, won or lost, that ended at or after **2026-12-16 08:00 UTC**
  (00:00 PST). "Traced" means the extract's own trace inventory
  (`extract.json`) lists the game's trace.
- **Finish day of a game:** the day, turning at 04:00, that contains its
  finish, always at the fixed offset UTC-8 (PST), whatever offset the game
  recorded.
- **Endpoint:** the first finish day D by whose end there are at least
  **200** candidate games over at least **7** finish days. T is 04:00
  UTC-8 on the calendar day after D (12:00 UTC), so no later game can move
  it.
- **Confirming games:** the candidate games that ended before T and that
  `build-steps.js` replayed into at least one move row. Candidates it could
  not replay are reported by replay status, and replayed candidates with no
  move after the first reveal are counted; neither is scored. Later games
  are never used.
- **Scored games:** the confirming games with at least one scorable move
  (a move whose square is among the candidates). A confirming game whose
  every move is a guess, unflag, or wrong flag adds no move; the output
  reports both counts.
- **Training games:** traced Standard games that ended before the earliest
  start of any confirming game (all sizes alike), so no training game
  overlaps a confirming one.
- **Closed extract and matching rows:** the extract was taken after T,
  read every store in one read transaction, skipped nothing still
  awaiting evaluation, and found every trace under its own finish time.
  `extract.json` holds the SHA-256 of each file the extract wrote, hashed
  as the bytes were written, and of the extractor code, which runs from a
  private copy of the bytes it hashed; that hash must be the frozen one.
  Every hash checked is of the bytes the run used. The `history.json` bytes
  whose durations give each game's start (and so the training boundary)
  must be the extract's. `build-steps.js` reads each file of its code
  once, hashes it, and runs from a private copy of those bytes; it writes
  `steps-games.json` beside `steps.jsonl.gz`: the SHA-256 of the steps
  bytes it wrote, of the traces bytes it read, and of the code it ran, and
  every Standard trace's key, finish time, replay status, and row count.
  The traces hash must be the extract's, the code hashes must be the
  frozen ones below, it must list exactly the extract's traced Standard
  games, and the rows must be parsed from those steps bytes and hold
  exactly its replayed games' rows. `build-features.js` runs the same way
  from a copy of `next-move.js`, `build-features.js`, and `build-steps.js`,
  removes `features.json` first, and writes it last with the SHA-256 of
  every array file. The rows record the hashes of the feature code as
  `evaluate.load` read it, which must be the frozen ones; the features must
  come from those steps bytes and that code, and every array read must
  match its hash (`evaluate.logit_features`). So files from another
  extract, from an interrupted build, or built by other code (even code
  changed and rebuilt mid-run) are refused.

## Models

The code is pinned by the SHA-256 of each file in the "Frozen code" list
at the end: `analysis/mentation_eval/two_stage_confirm.py`, the Python it
imports, and the extract, steps, and features code with the app files
`build-steps.js` loads (the next-move features live in `next-move.js`).
The script raises if any of them differs, so it runs from a worktree of
the commit that froze this file.

Per board size, each model is a conditional logit fitted once on the
training games' scorable moves (moves whose square is among the
candidates) and never refitted:

- **`base`:** the 103 candidate features of `next-move.js`, the app's
  next-move readout's model (`evaluate.logit_features`).
- **`+gate + landing`:** `base` with the 22 jump-gate features
  (`optional_jumps.py`) and the 31 landing features (`jump_landing.py`)
  in one model.
- **`hybrid`:** on positions offering both local candidates (fewer than 3
  squares from the previous move) and jump candidates, `+gate + landing`'s
  probability that the move is a jump; which local move from a model fit
  only on training stays with at least 2 local candidates (`base`'s
  features); which jump candidate from a model fit only on training jumps
  with at least 2 jump candidates (`base` and the landing features).
  Positions offering only one kind use that kind's model alone. This is
  `two_stage_jumps.py`'s `hybridFullGate`; `test_two_stage_confirm.py`
  checks per-move equality on synthetic games.

A move's features use only its own game up to the move before, so fixing
the models before scoring keeps every confirming move out of every fit.

## Test

- **Score:** the log-loss of the move played (nats per move) over every
  scorable move of the confirming games, pooled over the three sizes.
- **Two contrasts:** `hybrid` minus `+gate + landing` (does fitting stays
  and jumps apart help beyond the best single model) and `hybrid` minus
  `base` (does the hybrid beat the app's next-move model). Each gets a
  two-sided 97.5% interval (Bonferroni over the two) from 2,000 paired
  resamples of the scored games, keyed by size and finish time, with
  random seed 20261228; both contrasts use the same resamples. Games are
  the resampling unit, as in the exploratory study: the models are fixed
  before scoring and no feature crosses games.
- **Confirmed** if a contrast's interval lies entirely below 0; each
  contrast is decided on its own. Otherwise that gain is not confirmed.
- **Also reported, descriptive only:** each model's pooled log-loss and
  top-1 rate, the top-1 change of each contrast, and per size the training
  games and moves and the scored games, moves, log-loss, and top-1.
- Only these two contrasts are tested; no other model, size, or scope is.
- **Power:** in the dry run below 213 of 290 candidate games were scored,
  so 200 candidate games give about 145 scored ones. The
  hybrid's exploratory interval (half-width 0.0012 nats over 1,034 scored
  held-out games) implies a per-game spread near 0.020; taking 0.023 to
  allow for a different mix of board sizes, 145 games give a standard
  error near 0.0019. A 97.5% interval then excludes 0 with 90% power when
  the true change is at least 0.0067 nats per move in size, 48% of the
  exploratory change. At the recent pace of about 13 traced Standard games
  per day played, the endpoint is two to three weeks away.

## Running it once

- Until the endpoint is complete, the only facts read from games after the
  cutoff are the number of traced Standard games and their finish days
  (`analysis/mentation_eval/two_stage_count.py` counts the traces store as
  the extract's inventory does and prints nothing else about them; it only
  says when to extract). The script checks the endpoint and
  the closed extract before it reads any feature.
- The script reads each pinned file once, checks those bytes against the
  list below, and runs from a private copy of them; run as a script it
  imports none of the scoring code from the checkout, and every pinned
  module it loads must come from that copy.
- The pinned app files will change on `master` before the run, so the
  scripts run from a detached worktree `W` of the commit that froze this
  file (`git worktree add --detach W <commit>`), with the main checkout's
  venv and its gitignored `data/` folder, from
  `analysis/mentation_eval` of the main checkout:
  `.venv/bin/python W/analysis/mentation_eval/extract_idb.py <IDB_SQLITE> data`,
  `node W/analysis/mentation_eval/build-steps.js data`,
  `node W/analysis/mentation_eval/build-features.js data`, then
  `.venv/bin/python W/analysis/mentation_eval/two_stage_confirm.py data data/two-stage-confirm.json`.
- The script writes one output file in the gitignored `data/` directory
  and never overwrites it. The file holds the result, the repository
  revision, and the finish times of the training and confirming games. It
  is published atomically (written to a temporary file created exclusively
  for that run, then linked to its final name, which fails if that exists),
  so an interrupted run leaves no output and can be rerun, and two runs
  cannot mix their output. The committed snapshot is that file without the
  finish times; only aggregates are committed.

## Checked before freezing

- On the exploratory study's split and data, the script's model fitting
  and scoring (`score_size`) give the same pooled log-loss as
  `two_stage_jumps.py`'s run: `1.219281558691425` for `+gate + landing`
  and `1.205351169636173` for the hybrid, over 1,034 games and 67,666
  moves.
- The whole script ran once on a fresh closed extract (2026-12-14, 7,293
  traces, none pending; 6,814 Standard games, all replayed) with the
  cutoff moved back to 2026-12-01 08:00 UTC and an endpoint of 100 games
  over 3 finish days, so only games played before this freeze and already
  used by earlier studies were scored. That run is a test of the code, not
  a result: endpoint 2026-12-04, 290 candidate games, 213 with a scorable
  move, about 7 minutes and 20 GB at peak.
- After the audit 496 amendment, the amended script ran the same way on
  another fresh extract (14,665 records, 7,293 traces, none pending): the
  extract and steps checks passed with their SHA-256s, and the
  confirming games, scored games, and both contrasts were unchanged
  (hybrid minus `+gate + landing` -0.0129 nats/move [-0.0158, -0.0101];
  hybrid minus base -0.0354 [-0.0403, -0.0305]).
- After the audit 497 amendment, the amended script ran the same way on
  another fresh extract (14,665 records, 7,293 traces, none pending;
  build-steps.js and build-features.js each ran from its byte snapshot and
  left none behind): the extract, steps, and feature-array checks passed,
  and the confirming games (290), scored games (213), and both contrasts
  were unchanged.
- After the audit 502 amendment, the script ran through its own launcher
  (a copy of the pinned files with only the cutoff and endpoint changed, a
  spec pinning that copy, and a commit of it) on another fresh extract
  (14,665 records, 7,293 traces, none pending): every check passed, the
  run used the snapshot of the checked bytes and left no copy behind, and
  the confirming games (290), scored games (213), and both contrasts were
  unchanged.
- After the audit 505 amendment, the same launcher run on another fresh
  extract (14,665 records, 7,293 traces, none pending) recorded the
  extractor's hash as its pin, every check passed, no copy was left
  behind, and the confirming games (290), scored games (213), and both
  contrasts were unchanged.

Tracked in [BACKLOG.md](../BACKLOG.md) and `STATUS.md`.

## Frozen code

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
- `analysis/state_drift/drift.py` `74ec8933fa30a9e0d02e45319ab2211648e78eeb112a7bbdef6bffb450f73509`
- `analysis/solve_time/solve_time.py` `7ccd9033360fd6472136a3221ed0f031ce05cbc4438ebc59642885a0dc2ec492`
- `next-move.js` `179f1f3b61a7345639c15291d68a5e6a6f48404dc6b653b206fb1c2362997c5a`
- `mind-map.js` `1b25a7576361de3afaf2f4054ee7a0a1f009d910f4840c6835571bdfbd99dfe7`
- `training-core.js` `3dbb6463af173e1b2ddbd9bb6af554e70433e65c1e45173e0124042bd86157af`
- `coach.js` `a5f6bec69bc2a2f6df39a4984471f961c1e4ce4c04a4d77c367c8f7f2be780df`
- `guardian-angel.js` `dafd54d4cc05e20dd6cec024c6a4df4b2f6ec91ea839f6d31be42d0cdd830f0e`
- `solver.js` `aacfc92fbe68681aff61de80820e60f7c22a2bff21fc14a9a2dcee6384a22206`
- `rng.js` `a982e17264532a4492eaea5e3d4632b5ccbbf652e59b7e97a07574dd2bef9b2c`
