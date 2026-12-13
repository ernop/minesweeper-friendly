# Internal-State Drift in Play (2026-12-10)

How the player's speed, chunk size, detours, move predictability, and error
modes shift with the play day, the time of day, the point in a session, the
previous game's result, and the point inside a game. Harness, definitions,
and commands: [analysis/state_drift/NOTES.md](../analysis/state_drift/NOTES.md).
Snapshot: `analysis/state_drift/results-2026-12-10.json`.

## Data

- **Games:** every Standard Beginner, Intermediate, and Expert game from
  2026-09-26 to 2026-12-10 whose record stores its local UTC offset: 7,545
  games over 63 play days and 267 sessions.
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
  - *All 7,545 games:* loss, misclicks per 100 board-changing clicks, and
    no-op share of clicks.
- **No game is scored by a model that saw it.** Each model residual comes
  from a model fit on the other four of five time-ordered blocks.
- **Day and session definitions:**
  - *Play day:* runs from 04:00 to 04:00 local time. No game starts between
    04:00 and 06:00.
  - *Session:* a run of play with at most 15 idle minutes between play
    intervals. The intervals are finished games of any mode plus every
    board put into play, abandoned ones included. Abandoned boards are
    recorded from 2026-10-12. Counting them merges 9 sessions that finished
    games alone would split.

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

Correction (2026-12-13): an Expert win left open in another tab while 10
other games finished counted those games as "earlier today", and its
stall share is mostly that idle time. Counting only games finished before
each game started, the 2026-12-12 data give stall share `0.12` earlier
today, `0.00` previous day, and a gap of `0.12 [0.02, 0.25]`, above zero.
No other row's correlations change at two decimals.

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

Of 117 effects, 12 have 95% intervals that exclude zero. About 6 would by
chance, so single effects are leads rather than findings. The ones that
agree across two measures are the most credible.

- **Warm-up (most credible):**
  - The first 5 minutes of a session are slower:
    - flow speed 3.2% slower [0.7, 5.6];
    - think time 2.6% slower [1.6, 3.6].
  - The first game of a session has 2.4% more think time [0.9, 4.0].
  - Errors are unchanged.
- **Short sessions (under 30 min in total)** have 3.2 pct points more
  losses [0.1, 6.7]. Their slower flow (+3.2% [-0.1, 6.7]) does not
  exclude zero. A session's length is known only once it ends, so the
  player may simply stop early after losing.
- **No fatigue in speed or losses.** None of the measures slows after
  60–120 minutes or 120+ minutes of play. Misclicks drop 60–120 minutes in
  (-0.5 per 100 clicks [-0.9, -0.1], against a mean of 2.6). Chunks may
  shorten after 2 hours (-0.31 moves [-0.48, 0.02], 68 wins).
- **Afternoons and evenings are less predictable.** From 14:00 to 22:00 the
  next-move model's top-1 rate is about 3 pct points lower than in the
  morning (-3.0 [-4.7, -1.0] and -3.4 [-6.2, -0.5], against a mean of 57%).
  Speed does not change with the hour. Two error effects are single leads:
  - misclicks are 0.5 per 100 clicks higher at 10–14 [0.1, 0.9];
  - no-op share is 0.9 pct points lower at 18–22 [0.1, 1.8].
- **No tilt.** After a loss, the next game has 0.6 pct points more detours
  than after a win [0.1, 1.0]. Its speed, losses, and misclicks are
  unchanged.
- **Slow trends:**
  - no-op share rises 0.5 pct points per 30 days [0.1, 0.9];
  - misclicks rise 0.17 per 100 clicks per 30 days [0.02, 0.39];
  - flow speed shows no trend.

## Inside a game

These are per-move measures, with each game compared with itself:
- the next-move model's top-1 hit;
- think time against the timing model's prediction for that move;
- whether a no-op click came just before the move. 13% of moves have one.

95% intervals resample games.

**By how far into the game the move is** (share of safe squares open),
against the same game's middle third:

| Measure | Wins, first | Wins, last | Losses, last |
| --- | ---: | ---: | ---: |
| Next-move top-1 | +1.3 pts | +2.0 pts | +1.7 pts |
| Think time | -0.3% | +3.0% | +4.1% |
| No-op before | -2.4 pts | +1.7 pts | +1.6 pts |

Every one of these has a 95% interval that excludes zero except think time
in the first third of wins.

- **The middle of a game is the least predictable part.** It is the hardest
  part for the next-move model, with 1–2 pct points fewer top-1 hits than
  either end.
- **Think time rises in the last third**, beyond what the moves
  themselves need: 3% on wins, 4% on losses.
- **No-op clicks rise through a game:** from 2.4 points below the middle in
  the first third to 1.6–1.7 points above it in the last.

**The 5 moves before a game's final move**, against that game's earlier
moves:

| Measure | Before a win | Before a loss |
| --- | ---: | ---: |
| Next-move top-1 | +6.5 pts [5.3, 7.6] | +3.0 pts [1.8, 4.1] |
| Think time | 0.0% [-1.0, 1.0] | +5.4% [4.4, 6.4] |
| No-op before | +2.2 pts [1.5, 3.0] | +2.9 pts [2.2, 3.7] |

- **Play slows before a loss, not before a win.** The moves leading into a
  loss take 5.4% longer than the timing model expects for those moves. The
  moves leading into a win take exactly as long as expected. This is a
  model-adjusted counterpart to the Training page's pre-death flow
  breakdown, over all sizes.
- **Endgames are predictable.** The last moves before a win are the easiest
  to predict (+6.5 points).

## Does the slowdown predict a loss?

`analysis/mentation_eval/loss_cue.py` tests the slowdown before a loss as a
live-coach cue. At every move except a game's last, a logistic model
predicts whether the game is lost within the next 5 moves, using only what
is known once the move is made. It is fit on the earlier 80% of games and
scored on the latest 20% (555 / 357 / 200 held-out Expert / Intermediate /
Beginner games).

The two models:
- **Board:** game progress, safe squares left, and how many proven moves
  the next position offers.
- **Board plus state:**
  - think time against the timing model over the last 5 moves;
  - the same over the game's earlier moves;
  - the share of the last 5 moves that came after a no-op click.

Held-out AUC (0.5 is chance) for a loss within 5 moves:

| Board | Target | Board | Plus state |
| --- | --- | ---: | ---: |
| Expert | any loss | 0.741 | 0.744 |
| Expert | avoidable loss | 0.606 | 0.621 |
| Intermediate | any loss | 0.659 | 0.658 |
| Intermediate | avoidable loss | 0.603 | 0.594 |

An avoidable loss is one whose fatal position still had a proven move: an
unforced guess, or a chord on a wrong flag. About half of all losses are
avoidable.

- **The board predicts losses, and the player's state adds nothing.** The
  number of proven moves in the next position carries the board model.
  With player state added, the change in AUC is +0.003 on Expert
  [-0.002, +0.008] and -0.001 on Intermediate.
- **For avoidable Expert losses, state adds 0.015 AUC** [0.0004, 0.029].
  It does not improve the riskiest 5% of moves: 9–10% of them are followed
  by an avoidable loss within 5 moves either way, against a 3% base rate.
- **Beginner** has too few losses in the held-out games to tell (AUC
  intervals about ±0.08).
- **Not a usable cue.** The slowdown before a loss is real on average, but
  most of it comes from the positions that lead to losses, which the board
  already shows. A coach warning based on it would mostly fire on moves
  that are not followed by a loss.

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
| Beginner | flow | -0.045 | -0.003 |
| Intermediate | flow | -0.051 | +0.026 |
| Intermediate | solve | -0.054 | +0.025 |
| Expert | flow | -0.003 | +0.005 |

- **Clock and session facts make predictions worse.** The fit picks up noise
  from their many levels; on Beginner and Intermediate the intervals are
  below zero.
- **Today's form helps a little at most.** On Intermediate it lowers flow
  MAE by 57 ms [-136, +22]; the R² gain's interval also includes zero
  (-0.002 to 0.054). On Beginner and Expert it gives nothing.
- **The day-level state is real but small.** A correlation of about 0.17
  with the remaining error explains about 3% of it. Two or three earlier
  wins estimate the day's level too loosely to gain more.

## Do state terms improve per-move prediction?

`analysis/mentation_eval/state_terms.py` adds the drift study's state terms
to the next-move and timing models and scores them on the latest 20% of
traced games with a stored UTC offset. The held-out set is 3,396 / 21,361 /
42,798 moves (Beginner / Intermediate / Expert). Intervals are paired
bootstrap over games.

- **Next-move model:** a per-move fact cancels out among one move's
  candidates. So the terms are interactions of the distance and
  deducible-since features with game progress (first and last third) and
  with a 14:00–22:00 start.

  | Board | Top-1 base | Top-1 with both | Change |
  | --- | ---: | ---: | ---: |
  | Beginner | 54.7% | 55.2% | +0.6 [0.03, 1.1] |
  | Intermediate | 55.5% | 55.9% | +0.4 [0.2, 0.6] |
  | Expert | 56.7% | 57.0% | +0.3 [0.1, 0.5] |

  Progress carries the Intermediate gain; the afternoon term carries the
  Expert gain.
- **Timing model (log press gap given the move):** held-out R² on log gap.

  | Board | Base | With all terms | Largest piece |
  | --- | ---: | ---: | --- |
  | Beginner | 0.609 | 0.623 | game so far |
  | Intermediate | 0.591 | 0.599 | game or session so far |
  | Expert | 0.572 | 0.586 | game so far |

  - *Game so far:* the base model's mean residual over the game's earlier
    moves. It is the within-game state, and the largest single piece on
    Beginner and Expert (+0.012).
  - *Clock and session facts and progress:* add almost nothing.
  - *Mean absolute error:* changes by 1.5 ms or less, on gaps of
    100–140 ms.
- **Not merged into `evaluate.py`.** The gains are real but small: under
  0.6 pct points of top-1 and 0.014 of timing R². They would cost about 80
  more next-move columns (a slower fit), and the time-of-day term would drop
  the untimed older games from training. The one cheap, time-zone-free
  piece, game-so-far pace for the timing model, belongs in the timing model
  if the replay readout ships it.

## What this means

- **Day-level shift:** the player's internal state shows up as a shift in
  pace and style from day to day, not as time-of-day or fatigue patterns.
  - Within a day it is consistent enough to see in think time and move
    predictability.
  - It is too small to make a better solve-time prediction.
- **Errors are not state-driven** at the game level: losses and misclicks
  do not cluster within days and do not rise late in sessions. Within a
  game, no-op clicks rise toward the end.
- **Warm-up:** about 3% slower in the first 5 minutes. It is the one
  session effect worth showing a player.
- **Slowdown before a loss:** about 5% slower over the moves before a loss,
  beyond what those moves need. As a live-coach cue it adds nothing beyond
  the board position (above).
- **Next-move model:** the model works better in the morning and in the
  opening and endgame of a game. Terms for those raise held-out top-1 by
  only 0.3–0.6 points (above), so most of that variation is not a pattern
  these terms capture.

## Not covered

- **Player state tags:** the fits with one column per tag (at least 100
  games) are written only to the git-ignored data folder, because the tags
  are personal context. Most tagged games predate 2026-09-26 and have no
  stored UTC offset. Whether to analyze or publish them is the creator's
  decision.
- **Waiting time on the current move:** the cue test uses completed moves
  only, not how long the player has already hesitated before the next one.
