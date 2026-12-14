# Where a jump lands: half are ranked first once the jump is known, and landing features add a little (exploratory, 2026-12-14)

The optional-jump study
([optional-jumps-2026-12-14.md](optional-jumps-2026-12-14.md)) improved
the prediction of *whether* the player jumps away from available nearby
work, but its tie between position facts and jump candidates shifts every
jump candidate by the same amount, so it cannot change *which* jump
candidate the model prefers. This test adds 31 facts that differ between
the jump candidates of one position (a jump candidate is 3 or more cells
from the previous move) and asks whether the next-move model then
predicts better where a jump lands. Script:
`analysis/mentation_eval/jump_landing.py` (method in
[analysis/mentation_eval/NOTES.md](../analysis/mentation_eval/NOTES.md));
snapshot `analysis/mentation_eval/jump-landing-2026-12-14.json`
(aggregates only; the split boundaries are left out). The design was
committed (`cdb50b3`), cleared by a pre-run Codex audit (444), and run
once.

**Exploratory, not confirmatory.** Earlier next-move studies already
scored these held-out games, and their results motivated this design, so
the intervals below do not account for how the comparison was chosen. A
gain here is a candidate for a confirming test on later games.

## Design

- **Rows:** every traced Standard move per board size; the latest 20% of
  games held out (`evaluate.split_games`). A move is scorable when its
  square is among the model's candidates (the proven moves).
- **Landing facts (31), set only on jump candidates:**
  - *Payoff and rank (12):* whether it is the nearest or freshest jump
    candidate, how much farther it is than the nearest one, its age and
    proof level, what a chord there opens, whether a flag there completes
    a number or a reveal there is reachable by a ready chord, and how many
    other candidates touch it.
  - *Area and memory (9):* its connected area of proven moves (as in
    [jump-area-2026-12-14.md](jump-area-2026-12-14.md)) and how long ago
    the player last worked within 2 cells of it.
  - *Direction and position (10):* how well it lines up with the
    direction of the last 4 moves, its place on the board, and which way
    the jump goes.
- **Models:** the next-move model with the optional-jump study's jump gate
  (`+jump gate`); the same plus each landing group, or all three
  (`+gate + landing`); and two models fit only on training jumps with at
  least 2 jump candidates, scoring only the jump candidates: the base
  features alone (*jump-only*) and with the landing facts (*jump-only +
  landing*).
- **Primary comparison, fixed in advance:** the change in held-out
  log-loss of the move played (`+gate + landing` minus `+jump gate`, nats
  per move) over the positions with candidates both within 2 cells and
  farther out, pooled over sizes, with a 95% interval from 2,000 paired
  resamples of held-out games; an interval below 0 is an exploratory gain.
  That log-loss splits exactly into three parts: whether to jump, which
  nearby move (on stays), and which jump candidate (on jumps).

## Result of the fixed comparison

**An exploratory gain, small.** Over 61,633 held-out moves (900 games),
log-loss falls from `1.2490` to `1.2389` nats per move:
`-0.0101 [-0.0111, -0.0090]`. By size: `-0.0092 [-0.0137, -0.0048]`
(Beginner), `-0.0145 [-0.0166, -0.0123]` (Intermediate),
`-0.0079 [-0.0092, -0.0066]` (Expert). No top-1 improvement on these
moves was established: `+0.06 [-0.05, +0.16]` points.

| Part of the log-loss | Change |
| --- | --- |
| Whether to jump | -0.0025 [-0.0031, -0.0018] |
| Which nearby move | -0.0007 [-0.0011, -0.0004] |
| Which jump candidate | -0.0069 [-0.0076, -0.0062] |

Two thirds of the gain is in where the jump lands. By group, payoff and
rank give `-0.0075 [-0.0085, -0.0064]`, area and memory
`-0.0014 [-0.0018, -0.0009]`, and direction and position
`-0.0014 [-0.0018, -0.0011]`.

## Where a jump lands, given the jump

Top-1 among the jump candidates only, on held-out jumps with at least 2
jump candidates:

| Model | Forced jumps | Optional jumps |
| --- | --- | --- |
| Base | 52.18% | 49.59% |
| + jump gate | 52.14% | 49.43% |
| + gate + landing | 54.13% | 50.66% |
| Jump-only | 54.85% | 51.62% |
| Jump-only + landing | 55.84% | 52.59% |

(3,218 forced jumps, with no candidate within 2 cells, averaging 16.1
jump candidates; 6,364 optional jumps, averaging 20.2. Forced jumps are
selected by the position, optional ones by the move played.) Against
`+ jump gate`:

| Model | Forced jumps | Optional jumps |
| --- | --- | --- |
| + gate + landing | +1.99 [+1.09, +2.86] | +1.23 [+0.57, +1.86] |
| Jump-only | +2.70 [+1.73, +3.67] | +2.18 [+1.23, +3.15] |
| Jump-only + landing | +3.70 [+2.58, +4.88] | +3.16 [+2.10, +4.23] |

Once the jump is known, the model ranks the landing square first about
half the time. A model fit on jumps alone does better than the full model
even without new facts, possibly because the full model's weights are
set mostly by the nine in ten moves that stay local; the landing facts add
about one point more.

Optional jumps into a separate area (1,903, descriptive) are the hardest:
`45.56%` with the jump gate, `51.66%` with jump-only + landing
(`+6.10 [+4.47, +7.89]`); those within the previous move's area (4,461) go
from `51.09%` to `52.99%` (`+1.91 [+0.70, +3.11]`). In the full model the
area-and-memory facts help the first (`+1.84 [+1.01, +2.69]`) and hurt the
second (`-0.90 [-1.43, -0.34]`).

## Why optional jumps are missed

Of the 6,423 held-out optional jumps, the jump-gate model ranks the square
played first in 404. Of the other 6,019, the landing was right but the
move was missed in 2,801: the square was the model's first choice among
the jump candidates, and a nearby move scored at least as high. In 3,218
the landing itself was wrong: another jump candidate scored at least as
high, whatever the nearby moves scored. (Exact: a square ranked first
overall is also first among the jump candidates, and the 59 optional
jumps with a single jump candidate count as first among them; ties count
against the model.) A right landing alone would fix at most the first
group; the second may also need the jump itself predicted. This corrects
the optional-jump report's reading that where the player goes stays
mostly unpredicted.

## The next move itself

| Held-out moves | Moves | Base top-1 | + gate + landing |
| --- | --- | --- | --- |
| All scorable | 67,666 | 56.19% | +0.36 [+0.21, +0.50] |
| Forced jumps | 3,346 | 54.00% | +1.88 [+1.03, +2.79] |
| Optional jumps | 6,423 | 4.36% | +2.93 [+2.46, +3.40] |
| Stayed local | 55,210 | 61.40% | -0.03 [-0.18, +0.12] |

(Against the base next-move model, points; optional jumps and stays are
selected by the move played.) Forced jumps, which neither earlier study
improved, gain about 2 points.

## Learned weights (descriptive)

In the full model, with the same sign on all three sizes (Beginner,
Intermediate, Expert): being farther than the nearest jump candidate
(`-0.87`, `-1.19`, `-1.11` per log of the extra distance); a just-proven
move right after an empty square opened (`+0.24`, `+0.32`, `+0.32`); a
chord there (`+0.35`, `+0.32`, `+0.34` per log of the squares it opens); a flag
there that completes a number (`+0.47`, `+0.40`, `+0.29`). In the fitted
model the nearest jump target that opens or completes something is
preferred. The jump-only model's weights
differ in sign for some facts, so individual weights describe one fit, not
causes.

## What this does and does not show

- Landing facts lower held-out log-loss by `-0.0101 [-0.0111, -0.0090]`
  nats per move above the jump gate, two thirds of it in where the jump
  lands; no top-1 improvement on those moves was established.
  Exploratory: the held-out games were already used.
- Given the jump, the landing square is ranked first about half the time;
  a model fit on jumps alone adds 2 to 3 points, and the landing facts
  about one more.
- Forced jumps gain about 2 points of top-1 with the landing facts.
- Of the optional jumps the model misses, the landing was right in 2,801
  and wrong in 3,218.

## Follow-up

Open in [BACKLOG.md](../BACKLOG.md): a confirming test on games finished
after this run of a two-stage next-move model (whether to jump, then where,
with the landing model fit on jumps alone), with the design fixed first.
