# Which patterns the player knows (2026-12-12)

Question (Ernest's top research item, [BACKLOG.md](../BACKLOG.md)): which
Minesweeper patterns does the player know, and how well? Data: the
player's 6,788 traced Standard games (1,134 Beginner, 2,132 Intermediate,
3,522 Expert; 2026-09-26 to 2026-12-12; 358,053 moves), extracted read-only
from the Firefox IndexedDB. Code: `analysis/mentation_eval/patterns.py`
(method in its docstring); aggregates: `analysis/mentation_eval/patterns-2026-12-12.json`.
Pattern names are the mind-map classes the Training page uses
(`mind-map.js`); "overlap chain" is that classifier's name for overlap
proofs matching no named shape.

## Method in brief

- **Stuck position:** no square counting proves safe and no ready chord,
  but a harder pattern (overlap, multi-clue, or the mine count) proves at
  least one safe square. The player must find that pattern or guess.
  Positions where harder patterns prove only mines (684 runs) are no test,
  since a player who sees the mine must still guess, and are left out.
- **Episode:** from a stuck position until the player plays a square the
  pattern proves (**found**) or opens a square no clue proves
  (**guessed**). Flags that change nothing about the position (a known mine,
  an unproven flag, a removed flag) do not end it. Time is press to press,
  from the move that left the board stuck.
- **Alone:** only one pattern family on offer, so a find or a miss belongs
  to that pattern. Intervals are 95% game-bootstrap intervals.

## 1. Finding a pattern when it is the only way forward

| Pattern alone | Episodes (games) | Found | Median time to find | Guesses: games lost |
| --- | --- | --- | --- | --- |
| any stuck position | 18,803 (3,768) | 93.0% [92.6, 93.5] | 0.36 s [0.35, 0.37] | 1,311: 430 |
| 1-1 | 8,032 (2,535) | 92.3% [91.7, 92.9] | 0.26 s [0.26, 0.27] | 617: 160 |
| 1-2 | 296 (197) | 89.5% [85.2, 93.4] | 0.67 s [0.58, 0.77] | 31: 9 |
| 1-2-1 on an edge | 215 (193) | 90.7% [86.9, 94.4] | 0.37 s [0.34, 0.38] | 20: 4 |
| overlap chain | 243 (214) | 92.6% [88.4, 95.8] | 1.00 s [0.93, 1.04] | 18: 7 |
| multi-clue shape | 861 (601) | 81.9% [78.4, 85.1] | 0.56 s [0.55, 0.57] | 156: 59 |
| mine count | 175 (146) | 76.0% [70.1, 81.8] | 1.21 s [1.07, 1.35] | 42: 17 |

The 1-3-1 corner was alone only 14 times (all found); the 1-2-2-1 edge
never was. For comparison, the median press-to-press time of an ordinary
counting reveal is 0.37–0.39 s and of a multi-square chord 0.21–0.22 s.

When several patterns are on offer, the shares played or guessed:

| Pattern offered | Episodes | Played it | Played another | Guessed |
| --- | --- | --- | --- | --- |
| 1-1 | 14,960 | 84.9% | 9.5% | 5.6% |
| 1-2 | 4,658 | 36.4% | 57.4% | 6.2% |
| 1-2-1 on an edge | 1,463 | 63.4% | 31.0% | 5.6% |
| multi-clue shape | 1,975 | 45.9% | 44.0% | 10.1% |
| mine count | 457 | 31.5% | 55.6% | 12.9% |

Reading: the overlap shapes (1-1, 1-2, 1-2-1, chains) are known. They are
found about 90% of the time when nothing easier is on the board, and the
1-1 faster than an ordinary counting move. The two weak areas are
multi-clue shapes (82%, guessed in 10% of the positions offering one) and
the mine-count endgame (76%, 1.2 s, guessed in 13%).

## 2. What the guesses were

All 1,311 guesses in stuck positions, by where they went:

| Where | Guesses | Games lost |
| --- | --- | --- |
| within 2 squares of the pattern | 776 | 282 |
| at the edge facing a proven safe neighbor | 265 | 83 |
| elsewhere on the board | 270 | 65 |

- **Aim slips are few.** The release that opened the square lay within a
  quarter square of the border facing a proven safe neighbor 265 times; an
  evenly spread press would land there 205 times. At most about 60 guesses
  (5%) are the hand missing the square the eyes chose.
- **The player's own unproven flags explain almost none:** 21 guesses
  came within 10 moves of an unproven flag 2 squares or nearer.
- **Most guesses are misreads in the right area, at full speed.** 79% land
  within 2 squares of the pattern, and the median guess takes 0.40 s, close
  to a find's 0.36 s. They are not slow searches that gave up. Over a
  third of them (282 of 776) hit a mine.
- **Cost:** 430 games, 8.7% of the 4,931 traced losses, ended on a guess
  made while a pattern proved a safe square. The 1-1 alone accounts for 160
  of them: the most common pattern, guessed past in 7.7% of the positions
  where it was the only way forward.

## 3. Time cost per pattern in every move

The press-to-press timing model of `evaluate.py` (previous action and
gap, distance, deducible-since age, options nearby, and so on), with the
move's pattern in place of its proof tier, fitted on all games. The factor
multiplies the time of an ordinary counting reveal in the same situation:

| Pattern (move) | Expert moves | Expert factor | Intermediate factor |
| --- | --- | --- | --- |
| overlap chain, open | 599 | 1.46 [1.37, 1.57] | 1.69 [1.57, 1.85] |
| mine count | 81 | 1.41 [1.17, 1.69] | 1.39 [1.17, 1.61] |
| 1-2 interior, flag | 3,553 | 1.36 [1.31, 1.41] | 1.37 [1.30, 1.45] |
| 1-2-2-1 edge, flag | 344 | 1.32 [1.26, 1.41] | 1.34 [1.22, 1.46] |
| 1-2-1 edge, flag | 1,719 | 1.26 [1.21, 1.32] | 1.36 [1.29, 1.45] |
| multi-clue shape | 924 | 1.26 [1.19, 1.32] | 1.14 [1.06, 1.23] |
| 1-3-1 corner | 607 | 1.20 [1.15, 1.27] | 1.40 [1.30, 1.54] |
| 1-2 wall, flag | 1,409 | 1.17 [1.11, 1.22] | 1.31 [1.23, 1.40] |
| 1-2-1 edge, open | 447 | 1.09 [1.03, 1.14] | 1.17 [1.09, 1.26] |
| 1-2 interior, open | 526 | 1.07 [1.00, 1.14] | 1.15 [1.06, 1.25] |
| 1-1 wall, open | 6,954 | 0.84 [0.83, 0.86] | 0.91 [0.90, 0.93] |
| 1-1 interior, open | 11,408 | 0.81 [0.79, 0.83] | 0.87 [0.85, 0.88] |

- Flagging a pattern's mine costs more than opening its safe square
  (1-2 interior: 1.36 against 1.07 on Expert).
- 1-1 opens are faster than ordinary counting opens once distance and the
  rest are held equal, consistent with the 1-1 being recognized as one
  shape rather than worked out.

**Held out (latest 20% of games per size):** naming the pattern instead of
the proof tier lowers the median timing error from 58.5 to 57.3 ms on
Intermediate and from 63.2 to 62.7 ms on Expert (mean absolute error of
log time -0.0030 [-0.0037, -0.0023] and -0.0025 [-0.0031, -0.0018], about
0.3%). Beginner gains nothing (+0.0006 [-0.0008, +0.0020]). The gain is
real but small.

## 4. Learning over the 11 weeks

Find rate when alone, first third of games (2026-09-26 to 10-12) against
the last (11-04 to 12-12): any stuck position -0.6 points [-1.7, +0.5];
1-1 -1.0 [-2.5, +0.5]; multi-clue +6.8 [-0.2, +14.3]; mine count -10.1
[-23.8, +5.6]; the rest have wider intervals. No pattern's find rate
changed measurably. Multi-clue shapes come closest to an improvement.

## Limits

- One player, one classifier. Pattern names come from `mind-map.js`
  heuristics; "overlap chain" is a catch-all.
- "Stuck" is board-wide: a pattern found while counting moves waited
  elsewhere is not in section 1 (it is in the time factors).
- "Found" means a square the pattern proves was played; the data cannot
  show the player saw that pattern rather than reaching the square
  another way.
- A guess near the pattern may be a deliberate guess by a player who judged
  the pattern unhelpful; its 0.40 s median makes a search unlikely.
- Positions with a ready chord resting on a wrong flag count as not stuck
  (1.4–1.6% of positions offer such a chord).

## What it suggests

- **Practice target:** fast misreads of known shapes, not unknown shapes.
  The 1-1 (and 1-2) positions where the player guessed next to the pattern
  are real-game problems for `problems.html`, as are multi-clue and
  mine-count positions.
- **Mentation model:** the pattern class (not only the proof tier) belongs
  in the press-to-press timing model; small held-out gain on Intermediate
  and Expert.
