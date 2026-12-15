# Confirmation spec: a shrunken first-game index for the rest of the session (frozen 2026-12-15)

[index-targets-2026-12-14.md](index-targets-2026-12-14.md) found a lead.
With a session's first game, a ridge index of its five core replay
signals lowered the held-out error for the rest of the session's move
surprise, detour share, and no-op share by 13% to 24% at ridge penalties
30 and 100, with pointwise intervals below 0. The ridge path was seen
before any penalty was named, and every game had been used by earlier
studies, so the result is a hypothesis. This file fixes the confirming
test on sessions played after it. It was committed before any confirming
game existed (8277fd0). It was amended once, still before the cutoff,
after pre-run Codex audit 600:
- an incomplete extract is refused before anything is counted;
- eligibility reads the record's click counts directly;
- the power simulation applies the whole endpoint rule.

Nothing below may change once a confirming session has been scored.

## Sessions

- **Eligible game:** a traced Standard game (Beginner, Intermediate, or
  Expert, won or lost) with a recorded UTC offset that carries all five
  core signals (move tempo, tempo spread, move surprise, detour share,
  no-op share). That means at least 10 moves each:
  - with a move-surprise value: the move played was one of two or more
    proven candidates;
  - with a move-tempo value: a press gap from 35 ms to 15 s;
  - with a pointer annotation, for the detour.
  It also needs at least one click, for the no-op share; this reads the
  record's click counts, not its signals.
  Eligibility is counted from the replayed moves before any model is
  fitted. The script raises if the signals computed later disagree with
  the count.
- **Session:** a run of play with at most 15 minutes idle between games
  or boards put into play (`drift.session_table`). It is built from
  history records that ended before T and play spans whose recorded end is
  before T; unfinished spans are left out.
- **Confirming session:** a session that started at or after
  **2026-12-18 08:00 UTC** (00:00 PST) and holds at least 4 eligible games.
  - Its **first game** is its first eligible game by finish time.
  - Its **rest** is its other eligible games, at least 3 of them.
- **Finish day of a confirming session:** the day, turning at 04:00, that
  contains the finish of its fourth eligible game (when it first
  qualifies), always at the fixed offset UTC-8 (PST).
- **Endpoint:** the first finish day D by whose end there are at least
  **100** confirming sessions over at least **30** finish days.
  - D must be a day that ended before the extract was taken.
  - Each day's count uses only the inputs that ended before that day's
    end.
  - T is 04:00 UTC-8 on the calendar day after D (12:00 UTC), so no later
    game can move it.
  - The confirming sessions are those counted by the end of D. Later
    games are never used.
- **Inputs end before T:** records, play spans, and replayed moves all
  come from games and spans that ended before T. A game or board that
  finishes after T cannot change any input.
- **Closed extract:** the checks are `two_stage_confirm.py`'s, unchanged:
  - the extract was taken after T in one read transaction and skipped
    nothing as pending;
  - it was taken by the frozen extractor;
  - the steps and feature files were built from it by the frozen code and
    hold exactly its traced Standard games.
  In addition, the history and play-span bytes read here must be the files
  the extract wrote. All of this is checked before eligibility is counted,
  except that the extract was taken after T, which needs T. An extract
  that was not read in one transaction, or that skipped records still
  pending, is refused first, so it never reports a count.
- **Play day of a confirming session, for resampling:** the play day
  (turning at 04:00, at the game's recorded offset) of its first game. A
  session that runs past 04:00 stays whole and is not split.
- **Training sessions:**
  - Let S0 be the earliest start of any confirming session.
  - The training games are the traced Standard games with a recorded UTC
    offset whose session started before S0. Sessions never overlap, so
    each of these games ended before S0.
  - The training sessions are their sessions with at least 4 eligible
    games.
  - Training includes games played after the other frozen confirmations'
    cutoffs. Those tests score different contrasts with their own frozen
    code, so fitting this one on their games changes neither result.

## Signals and models

The code is pinned by the SHA-256 of each file in the "Frozen code" list
at the end:
- `analysis/state_drift/index_confirm.py`;
- the Python it imports;
- the extract, steps, and feature code, with the app files `build-steps.js`
  loads.
The script raises if any of them differs.

**Signals.** These mirror the exploratory study's nested cross-fitting:
every signal comes from models that never saw its game.
- The training games' play days form 4 contiguous folds.
- A training game's signals come from next-move and timing models fitted
  on the training games of the other three folds.
- A confirming game's signals come from models fitted on every training
  game (`replay_index.fold_signals`).
- As in the study, the models behind a training game's signals saw three
  quarters of what the models behind a held-out game's signals saw.
- Each signal is centered per board size by the training games' mean and
  divided by the training games' standard deviation, all sizes pooled
  (`index_targets.outer_samples`).

**Targets.** For each confirming session, the mean over its rest of each
centered signal:
- move surprise;
- detour share;
- no-op share.

**Predictors.** Each is fitted once on the training sessions and never
refitted.
- **Own:** least squares with an intercept on the target's own scaled
  first-game value.
- **Index:** ridge regression with an unpenalized intercept on the five
  scaled first-game signals, at penalty **100**.
  - The penalty is fixed in the sum-of-squares objective, not rescaled by
    the number of training sessions.
  - The exploratory outer folds trained on 97 to 122 sessions. This
    confirmation trains on every earlier session, so the same penalty
    shrinks somewhat less.
- **Training mean:** descriptive only.

**Why penalty 100.**
- Both 30 and 100 were seen before this one was named. Both had pointwise
  intervals below 0 on all three targets.
- At 100, the mean over the three targets was `-15.6% [-20.8, -8.5]`,
  against `-21.4% [-30.6, -6.4]` at 30, on the exploratory held-out
  sessions (`analysis/state_drift/index_power.py`).
- Its interval is tighter, and its simulated power (below) is higher at
  every sample size tested.

## Test

- **Score:** each target's sum of squared errors over the confirming
  sessions. A target's change is the index's sum minus own's, as a
  percentage of own's.
- **Primary contrast:** the mean of the three targets' changes, with a
  two-sided 95% interval from 2,000 resamples of the confirming sessions'
  play days (random seed 20261231).
- **Confirmed** if the interval lies entirely below 0. Otherwise the gain
  is not confirmed, and the index is not used for these targets.
- **One contrast.** It is the only test, so it needs no multiplicity
  correction. Averaging percentages gives each target equal weight,
  whatever its noise.
- **Descriptive only:**
  - each target's change, from the same resamples;
  - own against the training mean;
  - the sums of squared errors;
  - the numbers of confirming sessions, play days, finish days, training
    sessions, and games per size.

## Sample size and power

The simulation is `analysis/state_drift/index_power.py`, on the
exploratory study's 134 held-out sessions over 57 play days (snapshot
`analysis/state_drift/index-power-2026-12-15.json`).
- Each simulated confirmation draws whole play days with replacement until
  it holds the target number of sessions over at least 30 days. This is
  the endpoint's rule, with a drawn play day standing for a finish day.
- It then applies this test (1,000 resamples within each of 400
  simulations). With 400 simulations, each power figure has a standard error
  of 1 to 3 points.
- **Power** is the share of simulations whose interval lies below 0.

| Sessions | Exploratory gain | Half the gain |
| --- | --- | --- |
| 60 | 72% | 18% |
| 80 | 79% | 20% |
| 100 | 89% | 21% |
| 120 | 94% | 30% |
| 160 | 98% | 42% |

Reading the table:
- **Half the gain** removes half of each target's mean gain while keeping
  the session-to-session spread. The exploratory gain was picked after
  seeing the ridge path, so it is optimistic.
- **The choice of 100 sessions** gives 89% power at the exploratory gain,
  but only 21% at half of it. A result that is not confirmed would not
  rule out a gain that size.
- **Days:** 100 sessions took 43 play days on average in the
  simulations. The 30-finish-day minimum keeps the play-day resampling
  from resting on a few days, and it binds for the smaller sample sizes.
- **Pace:** over the 8 weeks before the 2026-12-11 extract, there were
  between 5 and 23 qualifying sessions a week, 11 on average. At that
  pace, 100 sessions take about 9 weeks. At the last two weeks' pace (6
  a week), they take about 17 weeks.

## Running it once

**Before the endpoint.** Running the script reports only the number of
confirming sessions and finish days by the end of the last complete day,
then stops.
- Before stopping, it reads only:
  - which moves count toward eligibility;
  - the session table.
- It checks the endpoint and the closed extract before it computes any
  signal.

**Running from the snapshot.**
- The script reads each pinned file once, checks those bytes against the
  list below, and runs from a private copy of them.
- Run as a script, it imports none of the scoring code from the checkout.
  Every pinned module it loads must come from that copy.

**The worktree.**
- The pinned app files will change on `master` before the run. The
  scripts therefore run from a detached worktree `W` of the commit that
  froze this file (`git worktree add --detach W <commit>`).
- They use the main checkout's venv and its gitignored `data/` folder,
  from `analysis/mentation_eval` of the main checkout:
  `.venv/bin/python W/analysis/mentation_eval/extract_idb.py <IDB_SQLITE> data`,
  `node W/analysis/mentation_eval/build-steps.js data`,
  `node W/analysis/mentation_eval/build-features.js data`, then
  `.venv/bin/python W/analysis/state_drift/index_confirm.py data data/index-confirm.json`.

**The output.**
- The script writes one file in the gitignored `data/` directory and
  never overwrites it.
- The file holds the result, the repository revision, and the finish
  times of the training and confirming games.
- It is published atomically. The script writes a temporary file created
  only for that run, then links it to its final name, which fails if that
  name exists. An interrupted run therefore leaves no output and can be
  rerun, and two runs cannot mix their output.
- The committed snapshot is that file without the finish times; only
  aggregates are committed.

## Checked before freezing

- **Reproduction.** On the exploratory sessions, `index_power.py`
  reproduces `index_targets.py`'s per-target changes at penalties 30 and
  100 exactly, and raises otherwise. It goes through
  `replay_index.fold_signals`, so factoring that function out of
  `nested_signals` left the exploratory signals unchanged.
- **Whole-script run.** The script as frozen in 8277fd0 ran on a fresh
  closed extract
  (2026-12-15: 7,509 traces, none pending; 7,030 Standard games
  replayed).
  - The cutoff was moved back to 2026-11-15 08:00 UTC and the endpoint
    lowered to 30 sessions over 10 finish days. Only games played before
    this freeze, all already used by earlier studies, were scored.
  - This is a test of the code, not a result. It reached the endpoint on
    2026-11-29 with 30 confirming sessions over 11 finish days and 95
    training sessions.
  - The counted eligibility matched the computed signals.
  - It took about 2.5 minutes and 10 GB at peak.
- **Incomplete extract.** An extract with records pending, or one not read
  in one transaction, is refused before any other file is read
  (`test_index_confirm.py`).
- **Unreached endpoint.** With an endpoint it could not reach, the same
  run stopped after 23 seconds and wrote no file. It reported only the
  counts: 41 confirming sessions over 20 finish days by the end of
  2026-12-13.
- **Launcher.** Run as a script on that extract, with the real cutoff,
  the launcher checked the pins, ran from its byte snapshot, and stopped
  at the endpoint check: no day after the cutoff had ended.
- **The audit 600 amendment.** Its two script changes are covered by
  `test_index_confirm.py`: the refusal of an incomplete extract, and the
  eligibility rule. The later check that the computed signals agree with
  the counted eligibility still guards the click rule at run time.

Tracked in [BACKLOG.md](../BACKLOG.md) and `STATUS.md`.

## Frozen code

- `analysis/state_drift/index_confirm.py` `69b27984134d1841cd1b28d03059f2788f52ff0114d0bcac79a89cae0b601fca`
- `analysis/state_drift/index_targets.py` `03e46550d44c2fd53dd44c1c97af704ad2cd16055be4d6fe682ca1195af86b9c`
- `analysis/state_drift/replay_index.py` `7696e6b8f3aea636e4bfa8b63aa3197355b66030ca5dce66e8d1694f7ffcff58`
- `analysis/state_drift/internal_state.py` `ef077b462639b8bb8735ea8af331ca554558d9210b41713d4274c23df3d7328a`
- `analysis/state_drift/drift.py` `74ec8933fa30a9e0d02e45319ab2211648e78eeb112a7bbdef6bffb450f73509`
- `analysis/solve_time/solve_time.py` `7ccd9033360fd6472136a3221ed0f031ce05cbc4438ebc59642885a0dc2ec492`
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
- `next-move.js` `179f1f3b61a7345639c15291d68a5e6a6f48404dc6b653b206fb1c2362997c5a`
- `mind-map.js` `a3fe3d57dfa9945a8f4b0c2dd40d7df19f8c6742c59a9791a77a76cd3647f269`
- `training-core.js` `3dbb6463af173e1b2ddbd9bb6af554e70433e65c1e45173e0124042bd86157af`
- `coach.js` `a5f6bec69bc2a2f6df39a4984471f961c1e4ce4c04a4d77c367c8f7f2be780df`
- `guardian-angel.js` `dafd54d4cc05e20dd6cec024c6a4df4b2f6ec91ea839f6d31be42d0cdd830f0e`
- `solver.js` `aacfc92fbe68681aff61de80820e60f7c22a2bff21fc14a9a2dcee6384a22206`
- `rng.js` `a982e17264532a4492eaea5e3d4632b5ccbbf652e59b7e97a07574dd2bef9b2c`
