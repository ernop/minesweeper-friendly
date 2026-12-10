# Next-Move Prediction: Jumps, Recent Work, Cursor Intent, and Reasons (2026-12-10)

Second held-out measurement with the harness in
[analysis/mentation_eval/](../analysis/mentation_eval/NOTES.md), on the same
data and split as the baseline
[mentation-eval-2026-12-09.md](mentation-eval-2026-12-09.md) (6,770 traced
Standard games, 357,370 moves, latest 20% of games held out per board size).
Snapshot: `analysis/mentation_eval/results-2026-12-10.json`.

It adds four things:
- Prefix features for where the player goes when they jump.
- A gaze proxy known before the move: where the cursor lingered.
- A separate live-intent model that also sees the cursor shortly before the
  press.
- The reason behind each pick: which feature group decides it, in aggregate
  (`logitReasons`) and move by move (`explain.py`).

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

Five feature groups were added to the conditional logit:
- **Return to recent work:** distance from the candidate to move k-2, and to
  moves k-3 through k-9, banded and split by action.
- **Distance relative to the nearest option:** how many cells farther than
  the closest proven move the candidate is, plus "the nearest option when
  nothing is within 2 cells".
- **Direction of travel:** does the candidate continue or reverse the hop
  into the previous move, near and 3+ cells away.
- **Work density:** other proven moves touching the candidate, and two cells
  from it.
- **Recent cursor dwell (gaze proxy):** seconds the cursor spent over the
  candidate's 3x3 block in the last 1 s, 1–4 s, and 4–15 s before the
  previous move took effect.

The `prefix` timing model also gained how far the nearest option is and how
many options lie within 2 cells. The `given_move` timing model gained how
many cells closer the skipped options were, and whether the move returns
next to move k-2.

## Next move (held-out, prefix only)

| Board | 12-09 top-1 | 12-10 top-1 | 12-10 top-3 |
| --- | ---: | ---: | ---: |
| Expert | 50.4% | **53.3%** | 83.2% (82.2%) |
| Intermediate | 49.0% | **52.2%** | 83.2% (82.3%) |
| Beginner | 48.5% | **49.9%** | 80.0% (79.5%) |

Top-3 on the baseline is in parentheses. Action-type accuracy on Expert went
from 73.3% to 74.0%, and on Intermediate from 75.2% to 75.9%.

Expert by regime, logit top-1 (top-3 now):

| Regime | 12-09 | 12-10 | Top-3 |
| --- | ---: | ---: | ---: |
| Fresh | 64.4% | **70.5%** | 96.2% |
| Queued | 59.0% | 61.6% | 95.0% |
| Deferred | 54.9% | 57.5% | 92.0% |
| Post-no-op | 45.3% | 45.7% | 78.2% |
| Jump | 19.8% | 21.5% | 54.9% |
| Detour | 17.5% | 17.5% | 40.1% |

By action on Expert (12-09 top-1 in parentheses):
- Chords: 66.8% (62.8%).
- Flags: 55.4% (53.5%).
- Reveals: 27.4% (24.4%).

Most of the gain is inside local chunks (fresh +6.1 points). Jump top-1 rose
only 1.7 points, but jump top-3 rose from 50.2% to 54.9%: the new features
put the right area among the top choices more often, yet they rarely pick
the exact cell. **Board state plus move history does not settle where the
player jumps.**

### The gaze proxy does not find the jump area either

Cursor dwell before the previous move adds 0.31 points of top-1 on Expert,
0.16 on Intermediate, and nothing on Beginner. Expert jumps are unchanged
(21.3% without it, 21.5% with it). The Expert weights per log(1 + seconds):
- Last 1 s: `+0.93`. This is mostly the hand resting near the previous move.
- 1–4 s before: `-0.17`.
- 4–15 s before: `-0.19`, and `-0.15` more when 3+ cells away.

Areas the cursor lingered over a few seconds earlier are slightly *less*
likely next. Earlier cursor reading does not mark where the player will
jump.

Dwell since the previous move (up to the cursor lead) was also tried in the
live-intent model. It changed top-1 by under 0.1 points at every lead,
because the cursor's position and heading already carry it, so it was
removed.

### Why: what each feature group carries

Refit without one group at a time; held-out top-1 drop in points:

| Group removed | Expert | Intermediate |
| --- | ---: | ---: |
| Deducible-since age | 1.50 | 1.61 |
| Action transition | 1.32 | 1.73 |
| Distance from previous move | 0.62 | 0.63 |
| Proof level and payoff | 0.61 | 0.59 |
| Return to recent work | 0.38 | 0.20 |
| Work density | 0.38 | 0.31 |
| Recent cursor dwell | 0.31 | 0.16 |
| Direction and edge | 0.09 | -0.07 |
| Direction of travel | 0.09 | -0.03 |
| Relative distance | 0.03 | 0.09 |

The groups overlap, so each drop is smaller than its share. Together the
five new groups add 2.9 points on Expert, 3.2 on Intermediate, and 1.4 on
Beginner (the 12-09 model is exactly the new one without them). On Expert
and Intermediate, removing any one group changes jump top-1 by at most 1.1
points.

Largest new Expert weights (positive makes a candidate more likely, against
the other candidates in the same position):
- 5+ cells farther than the nearest option `-0.82`; 3–4 farther `-0.48`.
- Other options touching the candidate `-0.68` per log count: inside a
  cluster of proven moves the player takes the cells at its edge first.
- Reveal 5+ cells from move k-2 `-0.60`; chord on a cell that one of moves
  k-3..k-9 acted on `+0.35`; continuing the last hop for 3+ cells `-0.34`.
- Nearest option when nothing is within 2 cells `+0.45`.

### Why: which group decides each pick

For every held-out position, the model's score for each candidate splits
into one summand per feature group. The two cases:
- **Right pick:** the deciding group is the one adding the most to the
  pick's lead over the runner-up.
- **Wrong pick:** the misleading group is the one adding the most to the
  pick's lead over the actual move.

Expert, share of picks (Intermediate keeps the same order; its larger differences are in the bullets below):

| Group | Right picks | Right jumps | Wrong jumps |
| --- | ---: | ---: | ---: |
| Distance from previous move | 50.9% | 36.4% | 81.5% |
| Proof level and payoff | 13.3% | 14.1% | 4.6% |
| Deducible-since age | 12.6% | 3.8% | 0.5% |
| Action transition | 6.8% | 16.2% | 6.3% |
| Relative distance | 0.8% | 16.3% | 2.7% |

Every other group decides under 6% of right picks. What this shows:
- **Distance decides half the right picks.**
- **Right jumps are decided by context, not proximity.** A third of right
  jump picks are decided by "the nearest option when nothing is within 2
  cells" (relative distance; Intermediate 26.6%) or by the action that came
  before.
- **Most wrong jumps are proximity's fault.** In 81.5% of wrong jump picks,
  distance pulled the model to a nearby option while the player went
  farther. On Intermediate it is 75.1%, and the previous action misleads
  13.8% (Expert 6.3%).
- **On fresh moves, age is the main other error.** Deducible-since age leads
  27.4% of wrong picks: the model expects the player to pass over the
  just-proven cell for an older one, and the player takes the fresh cell.

### Per-move readout

`explain.py DATA_DIR CALIBRATION KEY GAME_INDEX` prints every move of one
held-out game. For each move it shows:
- the actual move and its regime and press-to-press gap;
- its rank among the proven moves, or that the visible clues did not prove
  it;
- the top three candidates with probabilities, each with the three feature
  groups that make it stand out from the other candidates in that position
  (group score minus the position's mean);
- the chance that the player leaves the proven moves, with every
  candidate's probability scaled by one minus it.

It reads the model from a `calibration.py` results file
([model-calibration-2026-12-10.md](model-calibration-2026-12-10.md)), and
it refuses a file fit on different features.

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
| 100 ms | 99% | 53.2% | **80.7%** |
| 200 ms | 69% | 47.5% | **58.9%** |
| 400 ms | 29% | 38.1% | **46.5%** |

The same comparison on jumps and detours:
- 100 ms: jumps 21.5% to **78.7%**; detours 17.5% to **72.1%**; top-3 83.1%
  to 93.1% overall.
- 200 ms: jumps 21.8% to 52.3%; detours 17.5% to 42.5%.
- 400 ms: jumps 20.7% to 32.8%; detours 17.3% to 23.8%.
- The prefix top-1 falls with lead because only slower moves have a cursor
  sample that far before the press, and slow moves are harder choices.

Cursor weights on Expert:
- At 100 ms: log distance from the cursor `-4.34`, heading toward the
  candidate `+1.38`, heading away `-1.45`, within one cell `+1.36`.
- At 200 and 400 ms, a cursor already sitting on a candidate counts against
  it (`-1.39`, `-1.06`). That early, the target is near the cursor but rarely
  under it.

So the cell the player jumps to is chosen by where the eyes went after the
previous move, and the hand shows it about 100–200 ms before the press. A
live readout should combine the prefix model (which area) with the cursor
(which cell).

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

1. Surface the per-move readout in the replay and training views (queue
   item 4). This needs the feature builder and the fitted weights in a
   worker; `explain.py` is the reference output.
2. Per-day and per-session residuals of both models as the input to the
   playstyle-variation item.
3. Jump area choice stays open. Neither move history nor earlier cursor
   dwell predicts it; only the cursor after the previous move does.
