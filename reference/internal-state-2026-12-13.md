# Internal state: signals track the session, not the day (2026-12-13)

What the traces alone (no player state tags) show about the player's state:
how long it lasts, how early it can be read, and whether single events
shift it. Script: `analysis/state_drift/internal_state.py` (method in
[analysis/state_drift/NOTES.md](../analysis/state_drift/NOTES.md)); snapshot
`analysis/state_drift/internal-state-2026-12-13.json` (aggregates only).
Data: 7,559 Standard games over 64 play days (2026-09-26 to 2026-12-11) in
271 sessions (a session ends after 15 minutes idle); 4,208 traced games
carry the per-move signals.

The study is exploratory: it has no primary contrast and no multiplicity
control, so each 95% interval holds for its own contrast only. Intervals
resample whole play days.

## Summary

- **Signals correlate within sessions, hardly across them.** A game's
  pace, steadiness, and move predictability track the earlier games of
  the same session (r about 0.3 to 0.4) and hardly at all those of earlier
  sessions the same day (r about 0) or the preceding play day (under 0.1).
  The day-level carryover in
  [state-drift-2026-12-10.md](state-drift-2026-12-10.md) may be mostly
  this within-session association. It partly crosses board sizes (move
  tempo `0.19` against the session's other-size games), a robustness
  check that does not exclude model error shared across sizes. Whether it
  is the player's state that
  resets at a break is not established (Limits).
- **The association fades slowly inside a session:** move tempo
  correlates `0.33` with the previous game and still `0.20` with games 11
  to 20 back.
- **It shows early:** the first game of a session tracks the rest of the
  session's move tempo at `0.54 [0.39, 0.65]`; a game's first 10 scored
  moves track the rest of that game at `0.32 [0.25, 0.39]`.
- **Inside a game, waves are small:** the move-to-move tempo covariance
  above a within-game shuffle is `0.077` of the variance at the next move;
  no excess is detected at 20 moves.
- **One main axis:** across days, slower play comes with more variable
  timing, more detours, and fewer wasted clicks (first component `67%` of
  day-level variance). Losing is nearly uncorrelated with move tempo,
  tempo spread, surprise, top-1, and detour share.
- **Single events:** the changes after a stall, a guess that does not end
  the game, a detour, or a wasted click could all come from the board
  changing, so they cannot be attributed to the player's state.

## 1. Session, not day

A game's size-centred signal against the mean of earlier games in three
windows (each needs at least 3 earlier games in that window):

| Signal | Same session | Earlier sessions, same day | Preceding play day |
| --- | --- | --- | --- |
| move tempo | 0.38 [0.29, 0.47] | 0.04 [-0.02, 0.12] | 0.09 [0.01, 0.16] |
| tempo spread | 0.43 [0.34, 0.51] | 0.03 [-0.07, 0.15] | 0.08 [-0.04, 0.18] |
| move surprise | 0.37 [0.16, 0.48] | -0.01 [-0.08, 0.06] | 0.08 [-0.02, 0.15] |
| next-move top-1 | 0.30 [0.12, 0.41] | -0.03 [-0.09, 0.03] | 0.02 [-0.04, 0.08] |
| detour share | 0.21 [0.12, 0.30] | -0.02 [-0.09, 0.05] | -0.02 [-0.06, 0.05] |
| flow speed (wins) | 0.22 [0.18, 0.27] | -0.01 [-0.10, 0.11] | -0.04 [-0.10, 0.06] |
| chunk length (wins) | 0.17 [0.12, 0.21] | -0.04 [-0.11, 0.07] | -0.02 [-0.10, 0.07] |
| no-op share | 0.06 [0.02, 0.08] | 0.01 [-0.03, 0.07] | 0.05 [0.01, 0.08] |
| loss | 0.03 [-0.01, 0.06] | -0.02 [-0.04, 0.01] | -0.02 [-0.06, 0.03] |

- **Signals:** move tempo is the game's mean log press gap left after the
  timing model explains it from the move itself (previous gap left out);
  tempo spread is that residual's interquartile range in the game; move
  surprise and next-move top-1 come from the next-move model; flow speed
  is a win's log solve time, stalls removed, left after the board model.
  These models are fitted on other play days. Detour share (moves with a
  pointer detour), chunk length, and no-op share are raw counts. Each
  signal is centred per board size.
- **On the same games:** where a game has all three windows, the session
  window beats the earlier sessions that day by `0.34 [0.20, 0.48]` for
  move tempo, `0.37 [0.11, 0.51]` for surprise, and `0.30 [0.05, 0.47]`
  for top-1.
- **Window sizes differ:** the matching is on the target games only; the
  session window and the earlier-sessions window can hold different
  numbers of games, board sizes, and time spans.

### Across board sizes

The per-move models are fitted per board size, so no single model's
error links two sizes directly; errors the size models share (from
features they all lack, or similar positions clustered in a session) can.
Same-session earlier games split by board size, on target games with at
least 3 of each (2,307 games on 31 play days for move tempo, tempo spread,
and detour share; 2,138 for surprise, 2,173 for top-1; 824 wins on 24 days
for chunk length):

| Signal | Same size | Other size | Difference |
| --- | --- | --- | --- |
| move tempo | 0.33 [0.26, 0.37] | 0.17 [0.11, 0.22] | 0.16 [0.08, 0.23] |
| tempo spread | 0.45 [0.22, 0.54] | 0.16 [0.02, 0.32] | 0.29 [0.14, 0.38] |
| move surprise | 0.33 [0.06, 0.51] | 0.13 [-0.02, 0.23] | 0.20 [0.01, 0.30] |
| next-move top-1 | 0.23 [-0.01, 0.42] | 0.16 [0.00, 0.28] | 0.07 [-0.05, 0.15] |
| detour share | 0.19 [0.03, 0.29] | 0.06 [-0.02, 0.16] | 0.13 [-0.05, 0.25] |
| chunk length (wins) | 0.14 [0.07, 0.22] | 0.12 [0.00, 0.26] | 0.02 [-0.06, 0.11] |

- **Distance:** other-size games sit further back on average (55 against
  40 finished games of any mode). At equal distance, move tempo against
  one earlier game:

  | Games back | 1 | 2 | 3 | 4-5 | 6-10 | 11-20 |
  | --- | --- | --- | --- | --- | --- | --- |
  | Same size | 0.33 | 0.32 | 0.33 | 0.29 | 0.30 | 0.25 |
  | Other size | 0.31 | 0.37 | 0.19 | 0.14 | 0.19 | 0.12 |

  Other-size pairs one or two games back are few (210 and 309), with
  intervals `[0.19, 0.48]` and `[0.19, 0.55]`.
- **Reading:** a game's move tempo tracks the session's earlier games on
  another board size (`0.19 [0.14, 0.25]` over all 2,583 such targets),
  well above earlier sessions the same day (`0.04`). The association
  survives a change of fitted model, but this does not exclude model error
  the sizes share. Beyond the first two games back, the same-size
  association is about twice as strong; that size-specific part could be
  model error specific to one size, form specific to a board size, or
  both.

## 2. How fast it fades within a session

Move tempo against one earlier game of the same session, by distance:

| Games back | 1 | 2 | 3 | 4-5 | 6-10 | 11-20 |
| --- | --- | --- | --- | --- | --- | --- |
| r | 0.33 | 0.33 | 0.30 | 0.26 | 0.27 | 0.20 |

The 11-20 interval is `[0.12, 0.31]`. Surprise and top-1 fade the same way
(top-1 `0.23` to `0.13`).

## 3. How early it can be read

- **First games of a session against the rest of the session** (move
  tempo; the rest has at least 3 games):

  | First games | 1 | 2 | 3 | 5 |
  | --- | --- | --- | --- | --- |
  | Sessions | 134 | 118 | 105 | 86 |
  | r | 0.54 [0.39, 0.65] | 0.43 [0.22, 0.61] | 0.57 [0.34, 0.73] | 0.70 [0.44, 0.86] |

  "Games" here are games carrying both move tempo and surprise. Surprise
  is weaker (`0.39 [0.02, 0.61]` from the first game). The first game of
  a play day tracks the rest of that day only `0.19 [-0.08, 0.44]`
  (54 days, the rest at least 5 games), as expected if state resets at
  breaks.
- **Early moves of a game against the rest of it:** each signal's first
  10 scored moves (moves with a value; losses drop their final 5 moves),
  one scored move skipped, against at least 10 remaining: move tempo
  `0.32 [0.25, 0.39]` (3,241 games), surprise `0.23 [0.10, 0.35]`, top-1
  `0.17 [0.05, 0.28]`, detours `0.10 [0.03, 0.16]`.

## 4. Waves inside a game

Move-to-move covariance of move tempo, as a share of its variance,
inside games of at least 25 moves after losses drop their final 5 (2,985
games), each game demeaned, above the exact expectation for the same
moves shuffled. It is a normalized covariance, not a bounded correlation:

| Moves apart | 1 | 2 | 3 | 5 | 10 | 20 |
| --- | --- | --- | --- | --- | --- | --- |
| Excess | 0.077 | 0.040 | 0.029 | 0.024 | 0.013 | 0.002 |

The lag-1 interval is `[0.064, 0.090]` and the lag-20 one `[-0.001,
0.006]`. Surprise shows `0.109` at lag 1 and no excess detected at 10 moves. Neighboring
moves share the board region, so part of this is board structure, not
state.

## 5. One main axis

- **Per day** (58 days with at least 5 games carrying all five core
  signals): the first principal component holds `67%` of the variance,
  loading move tempo `0.41`, tempo spread `0.51`, surprise `0.35`, detour
  share `0.49`, and no-op share `-0.45`. Day means of move tempo correlate
  `0.60 [0.24, 0.78]` with tempo spread, `0.59 [0.18, 0.77]` with detour
  share, and `-0.55 [-0.73, -0.23]` with no-op share.
- **Per game** the first component holds `48%`.
- **Mechanical overlap:** a detour adds time to the gap it sits in, and
  tempo spread and tempo come from the same residuals, so part of these
  correlations is shared measurement.
- **Losing** is nearly uncorrelated within a game with move tempo, tempo
  spread, surprise, top-1, and detour share (r from `-0.05` to `0.04`;
  flow speed and chunk length exist only for wins); no loss carryover is
  detected (table above).

## 6. Single events

The change from the move before an event to the move after it, against
the same change at the game's other moves (mirrored windows; losses drop
their final 5 moves):

- After a guess that does not end the game, the next move is `21%
  [19, 23]` slower, top-1 falls `13` points, and surprise rises. The guess
  usually opens new board, so the next move may start from a changed
  position.
- After a stall over 3 s, the next move is `14% [8, 21]` slower, but only
  `5% [-4, 15]` in won games.
- Detours and wasted clicks show smaller changes of the same kind.

The comparison does not match board transitions or measure their share,
and positions before and after these events can differ in ways the
mirrored windows cannot remove (the script's notes list them). Board
change could explain each contrast, so none can be read as a change in
the player.

Follow-up: [matched-events-2026-12-13.md](matched-events-2026-12-13.md)
found over half the survived guesses are unproven flags, which open
nothing, and that matching on squares opened barely changes the contrast
after reveal guesses. The series ends in
[guess-levels-2026-12-13.md](guess-levels-2026-12-13.md): with the board
change matched, no before-to-after slowdown around a reveal guess is
established, and the top-1 fall comes from the move before the guess, not
a less predictable move after it. For section 3,
[replay-index-2026-12-13.md](replay-index-2026-12-13.md) finds that an
index of the five core signals from a session's first game gains no
established held-out accuracy over its move tempo alone; with three first
games (a secondary comparison) its held-out error was higher.

## Limits

- **What differs across a break:** sessions are split by 15 minutes idle.
  Besides the player's state, a break can change the setting (device,
  posture, music) and the board-size mix; the data cannot tell these
  apart.
- **Model error:** the per-move models are fitted per board size on other
  play days. Their errors can depend on positions and actions that
  cluster within a session, which would also correlate games of one
  session. Day-level fitting rules out same-day training leakage, not
  this. The cross-size association (section 1) survives a change of
  fitted model but can still come from errors the size models share.
- **Exploratory:** 10 signals in 3 windows, lag bands, prefixes, and 60
  event contrasts per scope, each with its own 95% interval; a few
  intervals will miss by chance.
- **Model residuals:** move tempo, tempo spread, surprise, top-1, and
  flow speed depend on the timing, next-move, and board models; their
  errors enter those signals. Detour share, chunk length, no-op share, and
  loss come straight from the records.
- **Untagged:** the player's own state tags are not used here.

## Hypotheses to test next

- **Session state for timing:** if state lasts for a session, the
  timing model's per-move "session so far" term
  ([state-drift-2026-12-10.md](state-drift-2026-12-10.md), state terms)
  should gain most when it resets at a 15-minute break and pools board
  sizes; a session-level pace term should likewise help the solve-time
  and time-left models more than a day-level one. The test is held-out
  error, as before.
- **Event effects:** a control matched on one dimension of the board
  change (a guess against a counting reveal that opened as many squares)
  would narrow the board-change explanation; equal counts can still differ
  in clues, available moves, and difficulty, so it would not separate
  board change from state change.
