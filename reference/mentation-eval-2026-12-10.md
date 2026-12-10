# Next-Move Prediction: Jumps, Recent Work, and Cursor Intent (2026-12-10)

Second held-out measurement with the harness in
[analysis/mentation_eval/](../analysis/mentation_eval/NOTES.md), on the same
data and split as the baseline
[mentation-eval-2026-12-09.md](mentation-eval-2026-12-09.md) (6,770 traced
Standard games, 357,370 moves, latest 20% of games held out per board size).
Snapshot: `analysis/mentation_eval/results-2026-12-10.json`.

It adds two things:
- Prefix features for where the player goes when they jump.
- A separate live-intent model that also sees the cursor shortly before the
  press.

## Why jumps miss: the diagnosis

Measured on the training games only (Expert; Intermediate is similar),
before adding features:

- **Two thirds of jumps are optional.** 16,088 training jumps (3+ cells from
  the previous move) land on a proven move:
  - 33% are forced: nothing is proven within 2 cells. The player then takes
    the nearest remaining option 80% of the time.
  - 67% skip proven moves close at hand: a median of 4 options within 2
    cells.
- **Optional jumps mostly reverse the last hop.** The median cosine between
  the hop into the previous move and the jump is `-0.65`. 54% point back
  (cosine below `-0.5`); 16% continue the same way.
- **Optional jumps return to recent work.** 73% land within 2 cells of one
  of the eight moves before the previous one.

The pattern: the player steps out to one move, then comes back to the area
they were working instead of finishing the cells next to that move.

## What the model now uses

Four feature groups were added to the conditional logit:
- **Return to recent work:** distance from the candidate to move k-2, and to
  moves k-3 through k-9, banded and split by action.
- **Distance relative to the nearest option:** how many cells farther than
  the closest proven move the candidate is, plus "the nearest option when
  nothing is within 2 cells".
- **Direction of travel:** does the candidate continue or reverse the hop
  into the previous move, near and 3+ cells away.
- **Work density:** other proven moves touching the candidate, and two cells
  from it.

The `prefix` timing model also gained how far the nearest option is and how
many options lie within 2 cells. The `given_move` timing model gained how
many cells closer the skipped options were, and whether the move returns
next to move k-2.

## Next move (held-out, prefix only)

| Board | 12-09 top-1 | 12-10 top-1 | 12-10 top-3 |
| --- | ---: | ---: | ---: |
| Expert | 50.4% | **53.0%** | 83.2% (82.2%) |
| Intermediate | 49.0% | **52.1%** | 83.1% (82.3%) |
| Beginner | 48.5% | **49.9%** | 80.1% (79.5%) |

Top-3 on the baseline is in parentheses. Action-type accuracy on Expert went
from 73.3% to 74.0%, and on Intermediate from 75.2% to 75.8%.

Expert by regime, logit top-1 (top-3 now):

| Regime | 12-09 | 12-10 | Top-3 |
| --- | ---: | ---: | ---: |
| Fresh | 64.4% | **70.1%** | 96.0% |
| Queued | 59.0% | 61.3% | 95.2% |
| Deferred | 54.9% | 57.1% | 92.1% |
| Post-no-op | 45.3% | 45.5% | 78.2% |
| Jump | 19.8% | 21.3% | 54.7% |
| Detour | 17.5% | 17.2% | 40.1% |

By action on Expert (12-09 top-1 in parentheses):
- Chords: 66.5% (62.8%).
- Flags: 55.0% (53.5%).
- Reveals: 27.3% (24.4%).

Most of the gain is inside local chunks (fresh +5.7 points). Jump top-1 rose
only 1.5 points, but jump top-3 rose from 50.2% to 54.7%: the new features
put the right area among the top choices more often, yet they rarely pick
the exact cell. **Board state plus move history does not settle where the
player jumps.**

### Why: what each feature group carries

Refit without one group at a time; held-out top-1 drop in points:

| Group removed | Expert | Intermediate |
| --- | ---: | ---: |
| Deducible-since age | 1.64 | 1.82 |
| Action transition | 1.40 | 1.89 |
| Proof level and payoff | 0.73 | 0.78 |
| Distance from previous move | 0.71 | 0.86 |
| Return to recent work | 0.51 | 0.76 |
| Work density | 0.42 | 0.55 |
| Direction and edge | 0.22 | 0.39 |
| Direction of travel | 0.08 | 0.11 |
| Relative distance | 0.01 | 0.14 |

The groups overlap, so each drop is smaller than its share. Together the
four new groups add 2.6 points on Expert, 3.1 on Intermediate, and 1.4 on
Beginner (the 12-09 model is exactly the new one without them). On Expert
and Intermediate, removing any one group changes jump top-1 by at most 1.1
points.

Largest new Expert weights (positive makes a candidate more likely, against
the other candidates in the same position):
- 5+ cells farther than the nearest option `-0.81`; 3–4 farther `-0.50`.
- Other options touching the candidate `-0.67` per log count: inside a
  cluster of proven moves the player takes the cells at its edge first.
- Reveal 5+ cells from move k-2 `-0.64`; chord next to move k-2 `+0.40`; chord
  on a cell of moves k-3..k-9 `+0.39`. The player chords where they just
  worked.
- Nearest option when nothing is within 2 cells `+0.43`.

## Live intent: the cursor before the press

At `L` ms before the press, the model adds where the cursor is and where it
is heading. Rows count only when that moment falls after the previous move
took effect. Each lead is fit separately, so the model knows the press comes
`L` ms later. It measures how early the cursor gives the target away, not
when the press will come.

Expert (Intermediate is within 2 points at every lead; Beginner is 4–7
points lower):

| Lead | Moves | Prefix top-1 | With cursor top-1 |
| --- | ---: | ---: | ---: |
| 100 ms | 99% | 52.9% | **80.6%** |
| 200 ms | 69% | 47.2% | **58.9%** |
| 400 ms | 29% | 38.0% | **46.5%** |

The same comparison on jumps and detours:
- 100 ms: jumps 21.3% to **78.7%**; detours 17.2% to **72.1%**; top-3 83.1%
  to 93.1% overall.
- 200 ms: jumps 21.7% to 52.2%; detours 17.2% to 42.5%.
- 400 ms: jumps 20.6% to 32.4%; detours 17.1% to 23.9%.
- The prefix top-1 falls with lead because only slower moves have a cursor
  sample that far before the press, and slow moves are harder choices.

Cursor weights on Expert:
- At 100 ms: log distance from the cursor `-4.35`, heading toward the
  candidate `+1.38`, heading away `-1.45`, within one cell `+1.36`.
- At 200 and 400 ms, a cursor already sitting on a candidate counts against
  it (`-1.39`, `-1.06`). That early, the target is near the cursor but rarely
  under it.

So the cell the player jumps to is chosen by where the eyes went, and the
hand shows it about 100–200 ms before the press. A live readout should
combine the prefix model (which area) with the cursor (which cell).

## Press-to-press time (held-out)

| Board | Model | MAE | MedAE | med \|log2\| |
| --- | --- | ---: | ---: | ---: |
| Expert | prefix 12-09 | 174 ms | 88 ms | 0.42 |
| Expert | prefix 12-10 | **160 ms** | **75 ms** | **0.37** |
| Expert | given_move | 143 ms | 63 ms | 0.31 |
| Intermediate | prefix 12-09 | 132 ms | 80 ms | 0.39 |
| Intermediate | prefix 12-10 | **121 ms** | **67 ms** | **0.34** |
| Intermediate | given_move | 109 ms | 59 ms | 0.29 |
| Beginner | prefix 12-09 | 125 ms | 79 ms | 0.38 |
| Beginner | prefix 12-10 | **115 ms** | **68 ms** | **0.33** |
| Beginner | given_move | 102 ms | 59 ms | 0.29 |

Before the move is known, how far the nearest option is predicts the wait.
On Expert, in log-ms:
- Nearest option 2 cells away: `+0.30`, about 1.35x.
- 3–4 cells away: `+0.50`, about 1.65x.
- 5+ cells away: `+0.94`, about 2.6x.

The new `given_move` features changed it by about 1 ms; the move's own
distance already carried that information.

Detours stay underpredicted: Expert actual median 1,242 ms, predicted 652 ms
given the move. Their extra time is the detour itself.

## Next steps (Autonomous Queue)

1. Per-move "why" readout: each candidate's feature-group contributions,
   for the replay and training views (queue item 4).
2. Prefix-time gaze proxy for area choice: where the cursor has dwelt since
   the previous move (hover sites, as `mindMapClassifyHoverSite` labels them),
   not only its position at one instant.
3. Per-day and per-session residuals of both models as the input to the
   playstyle-variation item.
