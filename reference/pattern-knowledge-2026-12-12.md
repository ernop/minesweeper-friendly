# Which patterns the player knows (2026-12-12)

Question (Ernest's top research item, [BACKLOG.md](../BACKLOG.md)): which
Minesweeper patterns does the player know, and how well? Data: the
player's 6,788 traced Standard games (1,134 Beginner, 2,132 Intermediate,
3,522 Expert; 2026-09-26 to 2026-12-12; 358,053 moves; 4,931 losses),
extracted read-only from the Firefox IndexedDB. Code:
`analysis/mentation_eval/patterns.py` (method in its docstring); aggregates:
`analysis/mentation_eval/patterns-2026-12-12.json`. Pattern names are the
mind-map classes the Training page uses (`mind-map.js`); "overlap chain" is
that classifier's name for overlap proofs matching no named shape. A Codex
audit of the first version found six method and wording errors; this
version fixes them.

## Method in brief

- **Stuck position:** no square counting proves safe and no ready chord,
  but a harder pattern (overlap, multi-clue, or the mine count) proves at
  least one safe square. The player must find that pattern or risk a
  square. Positions where harder patterns prove only mines (684 runs) are
  left out: a player who sees the mine must still guess.
- **Episode:** from a stuck position until the player plays a square a
  pattern proves (**found**), opens a square no clue proves or chords on a
  flag no clue proves (**guessed**), or opens a square the clues prove is a
  mine (**opened a mine**). Flags and flag removals in between do not end
  it. Time is press to press, from the move that left the board stuck. 50
  episodes ended otherwise and are left out.
- **Alone:** only one pattern family was on offer at any point of the
  episode, so a find or a miss belongs to that pattern. Intervals are 95%
  game-bootstrap intervals.

## 1. Finding a pattern when it is the only way forward

| Pattern alone | Episodes (games) | Found | Median time to find | Not found: games lost |
| --- | --- | --- | --- | --- |
| any stuck position | 18,937 (3,775) | 92.7% [92.2, 93.1] | 0.36 s [0.36, 0.37] | 1,390: 451 |
| 1-1 | 8,026 (2,534) | 92.2% [91.6, 92.8] | 0.26 s [0.26, 0.27] | 625: 162 |
| 1-2 | 271 (177) | 88.6% [84.1, 92.7] | 0.62 s [0.56, 0.72] | 31: 9 |
| 1-2-1 on an edge | 212 (192) | 90.6% [86.6, 94.3] | 0.37 s [0.34, 0.38] | 20: 4 |
| overlap chain | 73 (51) | 82.2% [71.4, 91.6] | 0.82 s [0.65, 1.16] | 13: 5 |
| multi-clue shape | 866 (602) | 81.5% [78.3, 84.5] | 0.56 s [0.55, 0.56] | 160: 61 |
| mine count | 175 (146) | 75.4% [70.0, 81.2] | 1.23 s [1.07, 1.36] | 43: 17 |

The 1-3-1 corner was alone only 12 times (all found); the 1-2-2-1 edge
never was. For comparison, the median press-to-press time of an ordinary
counting reveal is 0.37–0.39 s and of a multi-square chord 0.21–0.22 s.

When several patterns are on offer, the shares played or not found:

| Pattern offered | Episodes | Played it | Played another | Found none |
| --- | --- | --- | --- | --- |
| 1-1 | 15,295 | 84.4% | 9.7% | 5.9% |
| 1-2 | 4,828 | 37.0% | 56.4% | 6.7% |
| 1-2-1 on an edge | 1,566 | 63.5% | 30.8% | 5.7% |
| multi-clue shape | 1,990 | 45.8% | 43.7% | 10.6% |
| mine count | 462 | 31.2% | 55.6% | 13.2% |

Reading: the named overlap shapes (1-1, 1-2, 1-2-1) are found about 90% of
the time when nothing easier is on the board, the 1-1 faster than an
ordinary counting move. Multi-clue shapes (82%, not found in 11% of the
positions offering one) and the mine-count endgame (75%, 1.2 s, 13%) are
the weak areas. Unnamed overlap chains are rarely the only pattern on
offer (73 episodes), so their 82% is imprecise.

## 2. What happened instead

The 1,390 stuck episodes without a find:

| What the player did | Episodes | Games lost |
| --- | --- | --- |
| opened a square within 2 squares of the pattern | 701 | 206 |
| opened a square at the edge facing a proven safe neighbor | 245 | 63 |
| opened a square elsewhere | 268 | 61 |
| chorded on a flag no clue proves | 74 | 19 |
| opened a square the clues prove is a mine | 102 | 102 |

- **Edge releases far exceed the player's normal spread.** 245 guesses
  were released within a quarter square of the border facing a proven
  safe neighbor. The player's own releases on proven-safe opens would put
  71 there. The excess of about 170 points to aim slips, the hand missing
  the square the eyes chose, as a sizable share of the misses (the 1-1:
  174 edge releases against 47 expected). This is a geometric
  observation: the region's size is a choice and some slips land deeper in
  the square, so it is no exact count of slips.
- **Most other guesses land close to the pattern.** 701 of the remaining
  969 square-opening guesses were within 2 squares of a pattern-proven
  square. With a median of 0.42 s (a find takes 0.36 s), they look like
  quick misreads of the pattern's area rather than searches that gave up;
  the data cannot show what the player was thinking.
- **The player's own unproven flags explain few square-opening guesses:**
  22 of 1,214 came within 10 moves of an unproven flag 2 squares or
  nearer. The 74 chords rest on such flags by construction.
- **Cost:** 451 games, 9.1% of the 4,931 traced losses, ended on a move
  made while a pattern proved a safe square. The 1-1 alone accounts for
  162: the most common pattern, not found in 7.8% of the positions where
  it was the only way forward.

## 3. Time cost per pattern in every move

The press-to-press timing model of `evaluate.py` (previous action and
gap, distance, deducible-since age, options nearby, action transitions,
and so on), with the move's pattern class and action in place of its proof
tier, fitted on all games. The factor multiplies the time of the counting
move of the same action in the same situation (an ordinary counting open,
or a flag of an exhausted 1-3):

| Pattern move | Expert moves | Expert factor | Intermediate factor |
| --- | --- | --- | --- |
| multi-clue, flag | 118 | 2.45 [2.14, 2.77] | 2.62 [1.87, 3.51] |
| overlap chain, open | 599 | 1.46 [1.35, 1.59] | 1.69 [1.54, 1.84] |
| 1-3-1 corner, flag | 399 | 1.45 [1.38, 1.53] | 1.42 [1.30, 1.55] |
| 1-2 interior, flag | 3,553 | 1.42 [1.39, 1.43] | 1.31 [1.27, 1.35] |
| 1-2-2-1 edge, flag | 344 | 1.38 [1.33, 1.44] | 1.28 [1.18, 1.39] |
| mine count, open | 80 | 1.38 [1.17, 1.63] | 1.39 [1.19, 1.63] |
| 1-2-1 edge, flag | 1,719 | 1.31 [1.28, 1.34] | 1.30 [1.26, 1.35] |
| 1-2 wall, flag | 1,409 | 1.22 [1.19, 1.25] | 1.26 [1.20, 1.31] |
| multi-clue, open | 806 | 1.15 [1.09, 1.20] | 1.07 [1.00, 1.15] |
| 1-2-1 edge, open | 447 | 1.09 [1.03, 1.14] | 1.17 [1.08, 1.28] |
| 1-2 interior, open | 526 | 1.07 [1.00, 1.14] | 1.15 [1.04, 1.29] |
| 1-3-1 corner, open | 208 | 0.91 [0.85, 0.98] | 1.28 [1.13, 1.44] |
| 1-1 wall, open | 6,954 | 0.84 [0.83, 0.86] | 0.92 [0.90, 0.94] |
| 1-1 interior, open | 11,408 | 0.81 [0.79, 0.83] | 0.87 [0.85, 0.89] |

- Measured against a counting move of the same action, a pattern's flag
  costs more than its open (1-2 interior on Expert: 1.42 against 1.07).
- 1-1 opens are faster than ordinary counting opens once distance and the
  rest are held equal, consistent with the 1-1 being recognized as one
  shape rather than worked out.

**Held out (latest 20% of games per size):** naming the pattern class
instead of the proof tier lowers the median timing error from 58.5 to
57.3 ms on Intermediate and from 63.2 to 62.7 ms on Expert (mean absolute
error of log time -0.0031 [-0.0037, -0.0024] and -0.0027 [-0.0033,
-0.0021], about 0.3%). Beginner gains nothing (+0.0010 [-0.0004,
+0.0024]). The gain is real but small.

## 4. Learning over the 11 weeks

Find rate when alone, first third of all traced games (2026-09-26 to
10-12, 2,262 games) against the last (11-04 to 12-12, 2,263 games): any
stuck position -0.4 points [-1.5, +0.7]; 1-1 -1.0 [-2.4, +0.5]; 1-2 -12.1
[-22.9, -0.0]; multi-clue +6.9 [-0.5, +14.2]; mine count -8.8 [-22.7,
+5.0]; 1-2-1 edge -5.3 [-15.5, +5.2]. Overall find rates did not change.
The 1-2 drop just reaches its interval's edge, but with five patterns
tested one such edge is expected by chance; it needs more games before it
means anything.

## Limits

- One player, one classifier. Pattern names come from `mind-map.js`
  heuristics; "overlap chain" is a catch-all.
- "Stuck" is board-wide: a pattern found while counting moves waited
  elsewhere is not in section 1 (it is in the time factors).
- "Found" means a square the pattern proves was played; the data cannot
  show the player saw that pattern rather than reaching the square
  another way.
- The guess categories describe where the release lay and how long it
  took, not what the player intended.
- A position with a ready chord resting on a wrong flag is not stuck, so
  no episode starts there (such a chord is on offer at 1.4–1.6% of
  positions); chords that become ready during an episode are counted.

## What it suggests

- **Practice targets:** aiming at the chosen square under speed, and
  reading known shapes at speed, ahead of learning new shapes; then the
  multi-clue and mine-count positions. The positions where the player
  missed a 1-1 or 1-2 are real-game problems for `problems.html`.
- **Mentation model:** the pattern class (not only the proof tier) belongs
  in the press-to-press timing model; small held-out gain on Intermediate
  and Expert.
