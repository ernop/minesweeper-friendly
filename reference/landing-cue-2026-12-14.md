# Landing cue: where the previous click landed raises held-out next-move top-1 by 0.27 points where a candidate is beside it (exploratory, 2026-12-14)

The hand-slip study ([hand-slips-2026-12-14.md](hand-slips-2026-12-14.md))
found that a correct click beside a candidate lands toward it far more
often when that candidate is played next. The next-move model knows the
previous move's square and kind, not where in that square the click
landed. This test gives it that landing point and asks whether it then
predicts held-out moves better. Script:
`analysis/mentation_eval/landing_cue.py` (design fixed in its docstring
before any result was read, a33bd8f); snapshot
`analysis/mentation_eval/landing-cue-2026-12-14.json` (aggregates only).
Data: the traced Standard games of the 2026-12-11 extraction, all three
board sizes.

**Exploratory.** The hand-slip study that suggested the cue read every
game of this extraction, the held-out ones included, so this is not a
confirmation (Codex audit 560; the docstring was amended while the run was
in progress, before any result was read). A confirmation needs games played
after the design and code were frozen.

## Design

- **Feature.** For each candidate beside the previous move's square
  (Chebyshev distance 1): how far the previous click landed toward it,
  measured from the center of that move's own square (offset `.` step, in
  squares; a diagonal neighbor takes both axes). Zero for other candidates
  and for a game's first move. One column per previous move kind (reveal,
  flag, chord, unflag): a reveal lands at its release, a flag at its press.
- **Models.** `base` (the app's next-move features, `evaluate.logit_features`)
  and `+landing` (base plus the four columns), each fit per board size on
  the training games (the earlier 80%; no training game ends after a
  held-out game starts).
- **Primary test.** The change in held-out top-1 at moves where some
  candidate is beside the previous move's square, pooled over the three
  sizes; the model learns the cue if the 95% interval from a paired
  bootstrap over held-out games (1,000 resamples) lies entirely above 0.

## Results

| Moves (held out) | Top-1 base | With landing | Change (points) |
| --- | --- | --- | --- |
| Beside a candidate, pooled (48,416) | 55.20% | 55.47% | +0.27 [+0.11, +0.44] |
| All moves, pooled (67,666) | 56.19% | 56.38% | +0.18 [+0.06, +0.30] |

By board size, at moves beside a candidate:

| Size (held-out games) | Moves | Change (points) |
| --- | --- | --- |
| Beginner (187) | 2,482 | +0.40 [-0.16, +1.04] |
| Intermediate (327) | 15,519 | +0.51 [+0.20, +0.83] |
| Expert (472) | 30,415 | +0.14 [-0.05, +0.34] |

By the previous move's kind (pooled, beside a candidate): after a reveal
`+0.46 [+0.08, +0.86]` (9,919 moves), after a flag `+0.28 [-0.00, +0.55]`
(24,510), after a chord `+0.11 [+0.00, +0.22]` (12,997), after an unflag
`+0.10 [-0.51, +0.71]` (990).

Fitted weights (log-odds per square of offset toward the candidate):

| Size | After a reveal | After a flag | After a chord |
| --- | --- | --- | --- |
| Beginner | 0.40 | 0.40 | -0.23 |
| Intermediate | 0.53 | 0.70 | 0.06 |
| Expert | 0.44 | 0.64 | 0.06 |

(After an unflag: 0.15 to 0.18.)

1. **The cue holds in this data and is small.** Where it can apply, the
   model picks the actual move 0.27 points more often. By the weights, a
   reveal or flag that landed 0.2 of a square toward a neighbor multiplies
   that neighbor's weight against the other candidates by 1.08 to 1.15
   (`exp(0.2 x 0.40)` to `exp(0.2 x 0.70)`).
2. **It comes from reveals and flags, as the hand-slip placebo showed;**
   a chord's landing carries almost nothing.
3. **The gain is established on Intermediate only** (about 60% of the
   pooled extra correct picks); on Beginner and Expert the intervals
   include 0.

## Limits and next steps

- Exploratory, as above. The same held-out games informed the idea.
- `next-move.js` is frozen for the two-stage confirmation
  ([live-two-stage-2026-12-14.md](live-two-stage-2026-12-14.md)), so the
  app's next-move model cannot take the feature before that confirmation is
  read. A confirmation of this cue on games played after its freeze would
  need about as many held-out moves as here (about 48,000 beside a
  candidate) to see a gain this size.

Follow-ups are in [BACKLOG.md](../BACKLOG.md) ("Hand slips in the replay's
mentation panel").
