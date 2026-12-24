# Confirmation spec: covered-board features for time left (frozen 2026-12-24)

[live-time-left-2026-12-10.md](live-time-left-2026-12-10.md) found, as an
exploratory result, that adding five features of the still-covered board
(`remaining`) to time left's `pace+form+board` lowered held-out MAE:

| Board | Change [95% interval] | Base MAE |
| --- | ---: | ---: |
| Beginner | −0.04 s [−0.08, +0.01] | 0.84 s |
| Intermediate | −0.24 s [−0.40, −0.09] | 3.04 s |
| Expert | −0.56 s [−1.11, −0.04] | 10.5 s |

That report fixed which games confirm it: Standard wins that ended at or
after 2026-12-11 08:00 UTC (00:00 PST), once at least 60 are Expert wins
(`confirmation_count.CUTOFF_MS` and `EXPERT_WINS_NEEDED`). It did not fix
how they are scored. This file fixes that, on 2026-12-24, after 63 such
Expert wins existed. Writing it read, of games after the cutoff, only
their counts and finish times (`confirmation_count.py`, and the count by
finish time below).

What was seen before:

- **Expert:** no win after the cutoff has been scored on this contrast.
  The last run of `time_left.py` recorded here (2026-12-13, for an
  amendment) used an extract from 2026-12-12 that held no Expert win after
  the cutoff, and the session-pace study of 2026-12-13 scored
  `pace+form+board+remaining` alone.
- **Beginner and Intermediate:** that 2026-12-12 extract held 5 Beginner
  and 2 Intermediate wins after the cutoff, among the latest it held out,
  so that run may have printed the contrast with them. They stay in the
  confirming set the report fixed, so Intermediate's confirming wins are
  not all unseen.

Nothing below may change once a confirming game has been scored.

## Games

- **Candidate wins, per board size:** traced Standard wins that ended at or
  after the cutoff. "Traced" means the extract's own trace inventory
  (`extract.json`) lists the win's trace.
- **Finish day of a win:** the day, turning at 04:00, that contains its
  finish, always at the fixed offset UTC-8 (PST), whatever offset the win
  recorded.
- **Endpoint:** the first finish day D by whose end there are at least 60
  candidate Expert wins. T is 04:00 UTC-8 on the calendar day after D
  (12:00 UTC), so no later win can move it. Each size's confirming wins are
  its candidate wins that ended before T; later wins are never used.
- **Inputs end before T:** recent form is built only from records of games
  that ended before T. A game that finishes after T cannot change any
  input.
- **Closed extract:** the extract was taken after T by the pinned
  `extract_idb.py`, read every store in one read transaction, and skipped
  no record or trace still awaiting evaluation (`extract.json` certifies a
  completed extract). Its files must still have the SHA-256 it recorded as
  it wrote them.
- **Derived files:** the script itself builds `solve-boards.jsonl` and
  `solve-progress.jsonl` from that extract with the pinned builders, and
  each must hold every traced Standard win of the trace inventory exactly
  once.
- **Training wins, per size:** every traced Standard win of that size that
  ended before the earliest start of any of its confirming wins, so no
  training game overlaps a confirming one.

## Models

The code is pinned by the SHA-256 of each file in the "Frozen code" list
at the end: `analysis/solve_time/time_left_confirm.py`, the modules it
imports for the test, the extractor, the two builders of the derived
files, and every module the builders load. The script raises if any of
them differs, at its start or its end.

- **Base:** time left's `pace+form+board` (`time_left.GROUPS`), on the log
  of the time left at the `time_left.key_checkpoints` checkpoints (each
  5% share of the board's 3BV, as in the study).
- **With remaining:** `pace+form+board+remaining`, the study's model.
- Each is fitted once per size on the training wins with
  `time_left.fit_grouped` (its ridge strength chosen by forward-chaining
  cross-validation over training wins), with recent form counting only
  wins finished before each game started. Both predict every checkpoint of
  every confirming win with that fit; neither is refitted on confirming
  wins. A confirming win counts for later confirming wins' form, as it
  would live.

## Test

- **Score, per size:** the MAE of the time left over all checkpoints of the
  confirming wins. The change is with-remaining minus base, in ms, with a
  paired 95% interval from 2,000 resamples of the confirming wins (random
  seed 20261224), as the study's intervals resampled held-out wins.
- **Tested on Intermediate and Expert,** the sizes whose study interval lay
  below 0. Each is **confirmed** if its interval lies entirely below 0;
  otherwise the gain is not confirmed on that size. These are two separate
  tests, each read alone: the two intervals together do not cover both
  sizes at 95%, and a win-resampled interval does not show the gain holds
  from day to day.
- **Reported, not tested:** Beginner's change; each size's change at the
  10, 25, 50, 75, and 90% checkpoints; an interval from resampling the
  confirming wins' finish days; both MAEs, the change as a share of the
  base MAE, the ridge strengths, and the numbers of training wins,
  confirming wins, checkpoints, and finish days.
- Only this contrast is tested; no other model, feature, or split is.

## Running it once

- Until the endpoint is complete, the only facts read from games after the
  cutoff are their counts and finish times. The script checks the
  endpoint, the closed extract, and its files before it builds or
  computes anything else.
- The pinned app files may change on `master` before the run, so the
  script runs from a detached worktree `W` of the commit that froze this
  file (`git worktree add --detach W <commit>`), with the main checkout's
  venv and its gitignored `data/` folder, from `analysis/mentation_eval`
  of the main checkout, after T:
  `.venv/bin/python W/analysis/mentation_eval/extract_idb.py <IDB_SQLITE> data`, then
  `.venv/bin/python W/analysis/solve_time/time_left_confirm.py data data/time-left-confirm.json`,
  which builds the derived files itself.
- The script writes one output file in the gitignored `data/` directory and
  never overwrites it. The file holds the result, the repository revision,
  and the finish times of each size's training and confirming wins. It is
  published atomically (written to a temporary file created for that run,
  then linked to its final name, which fails if that exists), so an
  interrupted run leaves no output and can be rerun, and two runs cannot
  mix their output. The committed snapshot is that file without the finish
  times; only aggregates are committed.

## Checked before freezing

- On wins that ended before the cutoff only, with the study's split (the
  latest 20% of each size held out), the script's fitting and scoring
  (`confirm`) give the study's numbers: MAE `0.84 -> 0.80 / 3.04 -> 2.80 /
  10.53 -> 9.97 s` and changes `-0.04 [-0.09, +0.01] / -0.24 [-0.38, -0.10]
  / -0.56 [-1.10, -0.04] s` for Beginner / Intermediate / Expert (the
  study: `-0.04 [-0.08, +0.01] / -0.24 [-0.40, -0.09] / -0.56 [-1.11,
  -0.04]`; the resampling draws differ). That run scored only games the
  study had already reported.
- The whole script ran once on a fresh closed extract (2026-12-24 at about
  09:47 UTC; 8,143 traces, none pending; both builders replayed 2,044
  traced Standard wins and each derived file held every one once) with
  the cutoff moved back to 2026-11-15 08:00 UTC, so its endpoint was
  2026-11-30 and it scored only wins that earlier studies had used. That
  run is a test of the code, not a result. It took about a minute and
  1.1 GB.

Tracked in `STATUS.md`.

## Frozen code

- `analysis/solve_time/time_left_confirm.py` `38e53ad4b53dd25b49ca36aed1fbc9cfac557fb10c8df40367b4f5f35ea3bf72`
- `analysis/solve_time/time_left.py` `51f55686128e9fe57f9bf3a98ac34e404f81b539d83ce14287f75f82dd38f417`
- `analysis/solve_time/solve_time.py` `7ccd9033360fd6472136a3221ed0f031ce05cbc4438ebc59642885a0dc2ec492`
- `analysis/solve_time/confirmation_count.py` `282244e5cc792b8e62c0c91b9df960def418cd57301e98bc99ea0e5cee8df74c`
- `analysis/state_drift/session_pace_confirm.py` `29bb803c5b06718d28af17c89f9a75746760bf93eff011ec370d43ffacf15271`
- `analysis/state_drift/session_pace.py` `bb74bae5eab4aa559e21d06a12cd12f28a6366487abddf1efed9048a2f51abf8`
- `analysis/state_drift/drift.py` `74ec8933fa30a9e0d02e45319ab2211648e78eeb112a7bbdef6bffb450f73509`
- `analysis/mentation_eval/extract_idb.py` `d5505e72951c6c6019497dfe86444b97a80003348f62c24e17ed9e1e154eb8fa`
- `analysis/solve_time/build-progress.js` `441947127f6d3b6c7139678d59b63a834bef5755a60ee2788d72d8e4f8aa8e49`
- `analysis/solve_time/build-boards.js` `3628054a3b94080ecf0fd4825634bc17484c8b9356400f5f0dec55092ff474ca`
- `analysis/mentation_eval/build-steps.js` `713ae9acddc9a5a410b904f6623be3215cfa0a6d7cff3b49d8ef5104c91aa634`
- `endgame.js` `1757617ac932acf3bc9f912437aae507a0f383491bc0c5e6e37c41ba3dc36396`
- `next-move.js` `179f1f3b61a7345639c15291d68a5e6a6f48404dc6b653b206fb1c2362997c5a`
- `guardian-angel.js` `11d1a745258412cac2186b855de4623724865c3f02f779a7530a2957f86de58f`
- `training-core.js` `82f58b53bfd5cc4a7287862ed7a0c01d6c3b615e37dda0f74c4f8365de496ae1`
- `coach.js` `9025fa6c8d22aec2967972e265f622aece5ac38d6b89ec9171251cec46ec4779`
- `mind-map.js` `a3fe3d57dfa9945a8f4b0c2dd40d7df19f8c6742c59a9791a77a76cd3647f269`
- `solver.js` `76a61aaf50ca9cab1b8eaba69eb8757745dd61cf3c6945408ef63eda21f4ab08`
- `rng.js` `a982e17264532a4492eaea5e3d4632b5ccbbf652e59b7e97a07574dd2bef9b2c`
- `board-shape.js` `eeb935ba31ba320bfc4b8e4ded97bae202feaae526a2a213441ca3f80b80a331`
- `zini.js` `d588f58809fb3e6e32ae2a723da27a65eec65145f0808997e9c726cfc38d6d3a`
- `reference/board-metric-calculators.js` `f84d2279dd27f64acdde7c7dc63917cd7a037679a1b64fb3a672aaf2792d49c1`
- `reference/board-structure-metrics.js` `5ab83fc2425da9ad6613231cb1463073f1ac4d526c09d3f6be85aa20b62e007f`
