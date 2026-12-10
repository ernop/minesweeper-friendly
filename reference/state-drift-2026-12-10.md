# Internal-State Drift in Play (2026-12-10)

How the player's speed, chunk size, detours, move predictability, and error
modes shift with the play day, the time of day, the point in a session, and
the previous game's result. Harness, definitions, and commands:
[analysis/state_drift/NOTES.md](../analysis/state_drift/NOTES.md).
Snapshot: `analysis/state_drift/results-2026-12-10.json`.

## Data

- **Games:** every Standard Beginner, Intermediate, and Expert game from
  2026-09-26 to 2026-12-09 whose record stores its local UTC offset: 7,541
  games over 62 play days and 275 sessions.
- **Outcomes per game:**
  - *1,841 traced wins:*
    - *flow speed:* the solve-time board model's residual on flow time,
      which is solve time minus press gaps over 3 s.
    - stall share, mean chunk length, and detour rate. Chunks and detours
      use the Training mind-map's definitions.
  - *About 4,100 traced games* with at least 10 scored moves:
    - next-move top-1 rate.
    - *think time:* each press gap against the timing model's prediction
      for that move.
  - *All 7,541 games:* loss, misclicks per 100 board-changing clicks, and
    no-op share of clicks.
- **No game is scored by a model that saw it.** Each model residual comes
  from a model fit on the other four of five time-ordered blocks.
- **Day and session definitions:**
  - *Play day:* runs from 04:00 to 04:00 local time. No game starts between
    04:00 and 06:00.
  - *Session:* finished games of any mode with at most 15 idle minutes
    between them. Abandoned boards are not in the extract, so play on
    abandoned boards alone can split a session.

## The day matters, the clock does not

Each game's outcome was compared with two things, both known before the
game:
- the mean of the same day's earlier games (at least 3);
- the previous play day's mean.

Correlations below are on size-centred outcomes, with 95% intervals from
resampling play days.

| Outcome | Earlier today | Previous day | Gap |
| --- | ---: | ---: | ---: |
| Think time | 0.27 | 0.08 | **0.19** |
| Next-move top-1 | 0.21 | 0.01 | **0.20** |
| Flow speed | 0.17 | -0.02 | **0.19** |
| Detour rate | 0.13 | -0.02 | **0.15** |
| Chunk length | 0.10 | -0.02 | **0.12** |
| Stall share | 0.15 | 0.08 | 0.07 |
| No-op share | 0.05 | 0.05 | 0.00 |
| Loss | 0.02 | -0.02 | 0.04 |
| Misclicks | -0.01 | -0.01 | 0.00 |

Bold gaps have 95% intervals above zero.

- **Pace and style follow a day-level state.** On a slow day, the later
  games are slow too:
  - more think time per move, given the move;
  - slower flow on the same boards;
  - shorter chunks and more detours;
  - moves the next-move model predicts less often.

  The previous day says nothing about any of these, so this is not a
  slow trend. It is a state that changes from one day to the next.
- **Errors do not carry over.** Losses and misclicks on the day's earlier
  games say nothing about the next game. They behave like independent
  per-game events.
- **No-op share is a trait, not a state.** It correlates equally with today
  and yesterday, and it rises slowly over the period (below).

## Clock, session, and previous-game effects

One least-squares fit per outcome controls for board size and a linear
trend. Each factor is compared with its most common level:
- time of day: 04–10;
- minutes into the session: 5–30;
- session length: 30–120 min;
- previous game: a loss.

Of 117 effects, 15 have 95% intervals that exclude zero. About 6 would by
chance, so single effects are leads rather than findings. The ones that
agree across two measures are the most credible.

- **Warm-up (most credible):**
  - The first 5 minutes of a session are slower:
    - flow speed 3.2% slower [0.8, 5.5];
    - think time 2.5% slower [1.5, 3.5].
  - The first game of a session has 2.3% more think time [0.8, 3.8].
  - Errors are unchanged.
- **Short sessions (under 30 min in total):**
  - flow 3.3% slower [0.5, 6.7];
  - detours +0.5 pct points [0.04, 1.1];
  - losses +3.2 pct points [0.01, 6.6].

  A session's length is known only once it ends, so this may mean the
  player stops early after poor play rather than that short sessions
  cause it.
- **No fatigue in speed or losses.** None of the measures slows after
  60–120 minutes or 120+ minutes of play. Misclicks drop 30–120 minutes in
  (-0.5 and -0.6 per 100 clicks, against a mean of 2.6). Chunks may
  shorten after 2 hours (-0.36 moves [-0.49, 0.00], 68 wins).
- **Afternoons and evenings are less predictable.** From 14:00 to 22:00 the
  next-move model's top-1 rate is about 3 pct points lower than in the
  morning (-2.9 [-4.7, -0.6] and -3.0 [-6.6, -0.5], against a mean of
  57%). Speed does not change with the hour. Two error effects are single
  leads: misclicks are 0.5 per 100 clicks higher at 10–14 [0.1, 1.0], and
  no-op share is 1.0 pct point lower at 18–22 [0.2, 1.9].
- **No tilt.** After a loss, the next game has 0.6 pct points more detours
  than after a win [0.1, 1.0]. Its speed, losses, and misclicks are
  unchanged.
- **Slow trends:**
  - no-op share rises 0.5 pct points per 30 days [0.1, 0.8];
  - misclicks rise 0.17 per 100 clicks per 30 days [0.02, 0.36];
  - flow speed shows no trend.

## Does state improve solve-time prediction?

Rolling-origin evaluation, as in
[solve-time-prediction-2026-12-10.md](solve-time-prediction-2026-12-10.md),
adds facts known when a game starts to the board model:
- **Clock and session:** time-of-day band, minutes and games into the
  session, and the previous result.
- **Today's form:** how the same day's earlier wins ran, per 3BV, against
  the 20 wins before that day.

Change in held-out R² on log time (95% paired bootstrap):

| Board | Target | Clock and session | Today's form |
| --- | --- | ---: | ---: |
| Beginner | flow | -0.046 | -0.003 |
| Intermediate | flow | -0.051 | +0.026 |
| Intermediate | solve | -0.056 | +0.025 |
| Expert | flow | -0.013 | +0.005 |

- **Clock and session facts make predictions worse.** The fit picks up noise
  from their many levels; on Beginner and Intermediate the intervals are
  below zero.
- **Today's form helps a little at most.** On Intermediate it lowers flow
  MAE by 57 ms [-133, +21]; the R² gain's interval also includes zero
  (-0.003 to 0.054). On Beginner and Expert it gives nothing.
- **The day-level state is real but small.** A correlation of about 0.17
  with the remaining error explains about 3% of it. Two or three earlier
  wins estimate the day's level too loosely to gain more.

## What this means

- The player's internal state shows up as a **day-level shift in pace and
  style**, not as time-of-day or fatigue patterns. Within a day it is
  consistent enough to see in think time and move predictability, but it
  is too small to make a better solve-time prediction.
- **Errors are not state-driven** at this resolution. Losses and misclicks
  do not cluster within days and do not rise late in sessions.
- **The warm-up cost is about 3% for the first 5 minutes.** It is the one
  session effect worth showing a player.
- **The next-move model works better in the morning.** A per-player
  mentation model may need a time-of-day term, or a day-level offset fit
  from the day's first games.

## Not covered

- **Player state tags:** the fits with one column per tag (at least 100
  games) are written only to the git-ignored data folder, because the tags
  are personal context. Most tagged games predate 2026-09-26 and have no
  stored UTC offset. Whether to analyze or publish them is the creator's
  decision.
- **Exact session edges** need the `playSpans` store, which the extract
  does not read yet.
- **Drift inside a single game** (early against late moves) is not measured
  here.
