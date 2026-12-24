# A two-stage next-move model: fitting stays and jumps apart helps; the nested gate does not (exploratory, 2026-12-14)

The jump-landing study ([jump-landing-2026-12-14.md](jump-landing-2026-12-14.md))
found that a model fit only on jumps ranks the landing square first more
often than the full next-move model, but it scored that model only given
that a jump happened. This test builds complete two-stage next-move models
(first whether the player jumps, then where, with each stage fit on its
own moves) and scores them on every move. Script:
`analysis/mentation_eval/two_stage_jumps.py` (method in
[analysis/mentation_eval/NOTES.md](../analysis/mentation_eval/NOTES.md));
snapshot `analysis/mentation_eval/two-stage-jumps-2026-12-14.json`
(aggregates only; the split boundaries are left out). The design was
committed (`f9748b3`) after a pre-run Codex audit (454) and run once.

**Exploratory, not confirmatory.** Earlier next-move studies already
scored these held-out games, and their results motivated this design, so
the intervals below do not account for how the comparison was chosen. A
gain here is a candidate for a confirming test on later games.

## Design

- **Rows:** every traced Standard move per board size; the latest 20% of
  games held out (`evaluate.split_games`). A move is scorable when its
  square is among the model's candidates (the proven moves). A *jump*
  candidate is 3 or more squares (Chebyshev) from the previous move; the
  others are *local*.
- **Second stage, fit apart:** a model of which local move, fit only on
  training stays with at least 2 local candidates (the 103 base facts),
  and a model of which jump candidate, fit only on training jumps with at
  least 2 jump candidates (the 103 base facts, with or without the 31
  landing facts).
- **First stage, whether to jump,** on positions with both kinds of
  candidate: a logistic model of two summaries of the second-stage scores
  (the log-sum of the local scores and of the jump scores), computed for
  training games by models fit on the other training games (5 blocks of
  consecutive games), with or without the 22 jump-gate facts of
  [optional-jumps-2026-12-14.md](optional-jumps-2026-12-14.md).
- **Models compared:**
  - `+gate + landing`: the best single model so far (base, jump gate, and
    landing facts in one model).
  - `hybrid`: that model's jump probability with the two second-stage
    models (landing facts on jumps).
  - `two-stage, scores only`: first stage from the two summaries alone.
  - `two-stage, base`: first stage with the 22 facts; second stage
    without the landing facts.
  - `two-stage + landing`: first stage with the 22 facts; second stage
    with the landing facts on jumps.
- **Primary comparison, fixed in advance:** the change in held-out
  log-loss of the move played (`two-stage + landing` minus
  `+gate + landing`, nats per move) over all scorable moves, pooled over
  sizes, with a 95% interval from 2,000 paired resamples of held-out
  games; an interval below 0 is an exploratory gain. That log-loss splits
  exactly into five parts: positions with only local candidates, positions
  with only jump candidates, and, where both kinds are on offer, whether
  to jump, which local move, and which jump candidate.

## Result of the fixed comparison

**Confirmed (2026-12-24)** on games played after this study: on 31,822
moves of 466 games, the hybrid minus `+gate + landing` was `-0.0134
[-0.0153, -0.0114]` and the hybrid minus `base` `-0.0456 [-0.0494,
-0.0419]` nats per move (97.5% intervals); see
[two-stage-confirm-result-2026-12-24.md](two-stage-confirm-result-2026-12-24.md).

**An exploratory gain.** Over 67,666 held-out moves (1,034 games),
log-loss falls from `1.2193` to `1.2054` nats per move:
`-0.0139 [-0.0154, -0.0126]`. By size: `-0.0107 [-0.0178, -0.0033]`
(Beginner), `-0.0162 [-0.0187, -0.0136]` (Intermediate),
`-0.0130 [-0.0149, -0.0112]` (Expert). Top-1 rises from 56.55% to
57.00%: `+0.45 [+0.30, +0.60]` points.

| Part of the log-loss | Change |
| --- | --- |
| Only local candidates | +0.0001 [-0.0000, +0.0002] |
| Only jump candidates | -0.0034 [-0.0040, -0.0029] |
| Both: whether to jump | +0.0000 [-0.0008, +0.0008] |
| Both: which local move | -0.0070 [-0.0091, -0.0053] |
| Both: which jump candidate | -0.0036 [-0.0053, -0.0018] |

Half of the gain is in which local move the player makes when a jump was
also on offer; the rest is in where jumps land. Whether the player jumps
shows no detectable improvement over the single model in this run.

## Where the gain comes from

| Model | Log-loss | Against `+gate + landing` |
| --- | --- | --- |
| Base | 1.2458 | |
| + jump gate | 1.2302 | |
| + gate + landing | 1.2193 | |
| Two-stage, scores only | 1.2239 | +0.0047 [+0.0026, +0.0067] |
| Two-stage, base | 1.2084 | -0.0109 [-0.0122, -0.0095] |
| Hybrid | 1.2054 | -0.0139 [-0.0151, -0.0127] |
| Two-stage + landing | 1.2054 | -0.0139 [-0.0154, -0.0126] |

- **Fitting the second stage apart is the gain.** The hybrid, which keeps
  the single model's jump probability and swaps in the two second-stage
  models, matches the two-stage model: their difference is
  `+0.0000 [-0.0008, +0.0008]`.
- **The nested gate shows no detectable gain in this run.** With the 22
  facts, the first stage's log-loss on whether to jump (61,633 positions,
  10.4% jumps) matches the single model's (`0.2705` against `0.2705`:
  `+0.0000 [-0.0008, +0.0009]`); from the two score summaries alone it is
  worse (`0.2909`: `+0.0204 [+0.0186, +0.0222]`), which makes that model
  worse overall.
- **The landing facts add a little on top:** `-0.0031` between two-stage
  base and two-stage + landing (a difference of two point estimates, with
  no paired interval).

## The next move itself

Top-1 against the base next-move model, points:

| Held-out moves | Moves | Base top-1 | + gate + landing | Two-stage + landing |
| --- | --- | --- | --- | --- |
| All scorable | 67,666 | 56.19% | +0.36 [+0.22, +0.50] | +0.80 [+0.62, +0.98] |
| Forced jumps | 3,346 | 54.00% | +1.88 [+0.98, +2.78] | +3.53 [+2.37, +4.59] |
| Optional jumps | 6,423 | 4.36% | +2.93 [+2.45, +3.41] | +2.49 [+1.97, +3.04] |
| Stayed local | 55,210 | 61.40% | -0.03 [-0.18, +0.12] | +0.45 [+0.26, +0.67] |

(Optional jumps and stays are selected by the move played: descriptive.)
Against `+gate + landing`, the two-stage model gains on forced jumps
(`+1.64 [+0.75, +2.57]` points) and stays (`+0.49 [+0.33, +0.66]`), and
loses a little top-1 on optional jumps (`7.29%` to `6.85%`:
`-0.44 [-0.81, -0.05]`) while their log-loss still falls
(`-0.0359 [-0.0545, -0.0169]`).

On positions with only local candidates (2,687 moves), the change in
log-loss from the model fit on stays alone is inconclusive
(`+0.0025 [-0.0011, +0.0057]`). The observed gain on stays is on
positions where a jump was also on offer (those stays are selected by the
move played).

## What this does and does not show

- A two-stage model whose second stage is fit separately on stays and on
  jumps lowers held-out log-loss by `-0.0139 [-0.0154, -0.0126]` nats per
  move and raises top-1 by `+0.45 [+0.30, +0.60]` points over the best
  single model, on every size. Exploratory: the held-out games were
  already used.
- The gain comes from fitting the two kinds of move apart, half of it in
  which local move the player makes when a jump was also possible; the
  nested first stage shows no detectable gain on whether the player jumps
  in this run, and is worse without the 22 jump-gate facts.
- Forced jumps gain `+3.53` points of top-1 over the base model.

## Follow-up

The confirming test of the hybrid design (the single model's jump
probability with stays and jumps fit apart), on games finished after this
run, is frozen in
[live-two-stage-2026-12-14.md](live-two-stage-2026-12-14.md). It ran on
2026-12-24 and confirmed both contrasts
([two-stage-confirm-result-2026-12-24.md](two-stage-confirm-result-2026-12-24.md)).
