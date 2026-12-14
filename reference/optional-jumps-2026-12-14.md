# When the player leaves local work: the state of the nearby work predicts optional jumps (exploratory, 2026-12-14)

An optional jump is a move 3 or more cells from the previous move made
while at least one proven move was still within 2 cells. The next-move
model (the conditional logit in `next-move.js`) predicts only 4.4% of them,
and they hold 80.0% of its jump misses
([jump-area-2026-12-14.md](jump-area-2026-12-14.md)). The model scores
each candidate on its own, so facts about the whole position, such as
whether the nearby work has run dry, cancel out of its choice unless they
are tied to whether a candidate is a jump. This test adds 22 such facts,
known the moment the previous move finished, and asks whether they predict
*when* the player jumps. Script: `analysis/mentation_eval/optional_jumps.py`
(method in
[analysis/mentation_eval/NOTES.md](../analysis/mentation_eval/NOTES.md));
snapshot `analysis/mentation_eval/optional-jumps-2026-12-14.json`
(aggregates only; the split boundaries are left out). The design was
committed (`d7aa1f3`) and corrected after a pre-run Codex audit (441,
`5542a1d`) before the script was run once.

**Exploratory, not confirmatory.** Earlier next-move studies already
scored these held-out games, and their results motivated this design, so
the intervals below do not account for how the comparison was chosen. A
gain here is a candidate for a confirming test on later games.

## Design

- **Rows:** every traced Standard move per board size; the latest 20% of
  games held out (`evaluate.split_games`): 1,359 held-out games. A move is
  scorable when its square is among the model's candidates (the proven
  moves).
- **Positions where an optional jump is possible:** at least one candidate
  within 2 cells of the previous move and at least one 3 or more cells
  away. They hold 61,633 of the 67,666 held-out scorable moves (900
  games), and 6,423 of those moves (10.42%) were optional jumps.
- **Previous-move facts (11):** the previous move's kind; whether it was a
  jump itself; how many squares it opened and whether it opened an empty
  one; the time before it; and how far the game has progressed.
- **Local and far work (11):** how many candidates lie within 2 cells and
  how many farther out; whether the nearest is 2 cells away; whether the
  nearby work holds a chord, a just-proven move, no counting move (only
  harder patterns), only flags, or only flags that complete no number; and
  whether the far work holds a just-proven move, a chord, or a counting
  move.
- **Models:** the base next-move logit; base plus either group, each fact
  multiplied by "this candidate is a jump" (so it shifts the jump
  candidates against the nearby ones); base plus both (`+jump gate`); and
  a separate logistic model of the 22 facts alone, without the
  candidates' own features.
- **The jump probability** of a next-move model is the total probability
  it gives the jump candidates.
- **Primary comparison, fixed in advance:** the change in held-out
  log-loss of that jump probability (`+jump gate` minus base, nats per
  move) over the positions where an optional jump is possible, pooled over
  sizes, with a 95% interval from 2,000 paired resamples of held-out
  games; an interval below 0 is an exploratory gain.

## Result of the fixed comparison

**An exploratory gain.** Log-loss of the jump probability falls from
`0.2852` to `0.2730` nats per move: `-0.0122 [-0.0135, -0.0109]`. Each size
gains on its own: `-0.0128 [-0.0196, -0.0067]` (Beginner), `-0.0133
[-0.0156, -0.0110]` (Intermediate), `-0.0117 [-0.0133, -0.0101]` (Expert).

How well the jump probability separates jumps from stays, pooled:

| Model | Log-loss change | ROC-AUC | PR-AUC |
| --- | --- | --- | --- |
| Base | — | 0.776 | 0.330 |
| + previous move | -0.0026 [-0.0033, -0.0018] | 0.781 | 0.341 |
| + local/far work | -0.0113 [-0.0125, -0.0101] | 0.803 | 0.370 |
| + both | -0.0122 [-0.0135, -0.0109] | 0.803 | 0.376 |
| Facts alone | +0.0132 [+0.0105, +0.0160] | 0.737 | 0.274 |

(ROC-AUC: the chance a random jump gets a higher jump probability than a
random stay; PR-AUC against a 10.42% base rate.) With both groups the
ROC-AUC rises by `+0.0271 [+0.0238, +0.0305]` and the PR-AUC by `+0.0455
[+0.0408, +0.0503]`. The state of the nearby and far work carries almost
all of the gain; the previous move adds little. The 22 facts alone do
worse than the base model: which candidates are present, as the base model
sees them, already says much about whether the player will jump.

The mean predicted jump rate is `10.30%` for the base model and `10.00%`
with both groups, against `10.42%` observed (descriptive, no interval).

## The next move itself

| Held-out moves | Moves | Base top-1 | Change |
| --- | --- | --- | --- |
| All scorable | 67,666 | 56.19% | +0.21 [+0.09, +0.32] |
| Optional jumps | 6,423 | 4.36% | +1.93 [+1.53, +2.30] |
| Stayed local | 55,210 | 61.40% | +0.02 [-0.10, +0.15] |
| Forced jumps | 3,346 | 54.00% | -0.03 [-0.48, +0.43] |

(`+jump gate` against base, points; optional jumps and stays are selected
by the move played, so they describe rather than test.) Optional jumps
predicted rise from 280 to 404, with no loss on the moves that stayed
local. By size, optional-jump top-1 rises by `+7.81 [+5.31, +10.78]`
(Beginner), `+1.71 [+1.02, +2.39]` (Intermediate), and `+1.56
[+1.07, +2.04]` (Expert). The model still does not rank first the
square of 93.7% of optional jumps. The follow-up
[jump-landing-2026-12-14.md](jump-landing-2026-12-14.md) splits those
misses: in 2,801 of 6,019 the square was the model's first choice among
the jump candidates and a nearby move scored at least as high; in 3,218
another jump candidate scored at least as high.

## Where optional jumps land (descriptive)

Of the 6,423 held-out optional jumps, 4,496 (70.0%) land in a connected
area of proven moves (cells within 2 of each other, as in
[jump-area-2026-12-14.md](jump-area-2026-12-14.md)) that also touches the
previous move, and 1,927 land in a separate area. Most optional jumps skip
along the same stretch of work rather than leaving it.

## Learned weights (descriptive)

Each weight shifts the jump candidates against the nearby ones, holding the
base features and the other facts fixed; positive means a jump is more
likely. The same sign on all three sizes:

| Fact (all sizes) | Weights |
| --- | --- |
| Nearby work: just-proven move | -0.51, -0.64, -0.82 |
| Nearby work: a chord | -0.42, -0.44, -0.52 |
| Nearby work: no counting move | +0.70, +0.54, +0.60 |
| Nearby work: only flags completing nothing | +1.12, +0.95, +0.34 |
| Previous move was a chord | -0.36, -0.39, -0.37 |

(Beginner, Intermediate, Expert.) In the fitted model the player tends to
stay when the nearby work holds a counting move, a just-proven move, or a
chord, and to leave when it holds only harder patterns or only flags that
complete no number. These describe the fit, not causes.

## What this does and does not show

- Facts about the previous move and the nearby and far work, known when
  the previous move finished, together improve the held-out prediction of
  whether the player makes an optional jump: log-loss
  `-0.0122 [-0.0135, -0.0109]` nats per move, ROC-AUC 0.776 to 0.803, on
  every board size; the nearby and far work alone gives
  `-0.0113 [-0.0125, -0.0101]`. This is exploratory: the held-out games
  were already used.
- Next-move top-1 on optional jumps rises from 4.36% to 6.29%, with no
  loss on moves that stayed local. Once the jump is known, its square is
  ranked first among the jump candidates about half the time
  ([jump-landing-2026-12-14.md](jump-landing-2026-12-14.md)).
- The weights fit the reading that the player leaves when the nearby work
  is hard or unrewarding; this test does not establish why.

## Follow-up

Open in [BACKLOG.md](../BACKLOG.md): a confirming test of the jump gate on
games finished after this run, with the design fixed first. Where an
optional jump lands: [jump-landing-2026-12-14.md](jump-landing-2026-12-14.md).
