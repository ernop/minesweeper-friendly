# Which patterns the player knows (2026-12-12)

Question (Ernest's top research item, [BACKLOG.md](../BACKLOG.md)): which
Minesweeper patterns does the player know, and how well? Data: the
player's 6,788 traced Standard games (1,134 Beginner, 2,132 Intermediate,
3,522 Expert; 2026-09-26 to 2026-12-12; 358,053 moves; 4,931 losses),
extracted read-only from the Firefox IndexedDB. Code:
`analysis/mentation_eval/patterns.py` (method in its docstring); aggregates:
`analysis/mentation_eval/patterns-2026-12-12.json`. Pattern names are the
mind-map classes the Training page uses (`mind-map.js`); "overlap chain" is
that classifier's name for overlap proofs matching no named shape. Codex
audits found method and wording errors (six, then five, then two, then
four in the press analysis of section 2); this version fixes them.

## Method in brief

- **Stuck position:** no square counting proves safe and no ready chord,
  but a harder pattern (overlap, multi-clue, or the mine count) proves at
  least one safe square. The player must find that pattern or risk a
  square. Positions where harder patterns prove only mines (684 runs) are
  left out: a player who sees the mine must still guess.
- **Episode:** from a stuck position until the player plays a square a
  pattern proves, by opening, flagging, or a chord whose squares are all
  proven safe (**found**); opens a square no clue proves or chords on a
  flag no clue proves (**guessed**); or opens a square the clues prove is a
  mine (**opened a mine**). Flags and flag removals in between do not end
  it. Time is press to press, from the move that left the board stuck. 50
  episodes ended otherwise and are left out.
- **Alone:** only one pattern family was on offer at any point of the
  episode, so a find or a miss belongs to that pattern. Intervals are 95%
  game-bootstrap intervals.
- **Press and release:** an open happens where the left button comes up.
  Each guessed open's press is placed on a square too; a release on
  another square than the press means the pointer moved while the button
  was down.

## 1. Finding a pattern when it is the only way forward

| Pattern alone | Episodes (games) | Found | Median time to find | Not found: games lost |
| --- | --- | --- | --- | --- |
| any stuck position | 18,937 (3,775) | 92.9% [92.4, 93.3] | 0.37 s [0.36, 0.37] | 1,350: 451 |
| 1-1 | 8,026 (2,534) | 92.2% [91.5, 92.8] | 0.26 s [0.26, 0.27] | 625: 162 |
| 1-2 | 271 (177) | 88.6% [83.9, 92.8] | 0.62 s [0.56, 0.71] | 31: 9 |
| 1-2-1 on an edge | 212 (192) | 90.6% [86.7, 94.3] | 0.37 s [0.34, 0.39] | 20: 4 |
| overlap chain | 73 (51) | 82.2% [71.1, 91.8] | 0.82 s [0.65, 1.16] | 13: 5 |
| multi-clue shape | 866 (602) | 81.5% [77.9, 84.5] | 0.56 s [0.55, 0.57] | 160: 61 |
| mine count | 175 (146) | 75.4% [69.6, 81.3] | 1.23 s [1.07, 1.34] | 43: 17 |

The 1-3-1 corner was alone only 12 times (all found); the 1-2-2-1 edge
never was. For comparison, the median press-to-press time of an ordinary
counting reveal is 0.37–0.39 s and of a multi-square chord 0.21–0.22 s
across the three sizes (`referenceMedianGapMs` in the aggregates).

Whenever a pattern was on offer, alone or with others:

| Pattern offered | Episodes | Played it | Played another | Found none |
| --- | --- | --- | --- | --- |
| 1-1 | 15,295 | 84.4% | 9.9% | 5.7% |
| 1-2 | 4,828 | 37.0% | 56.7% | 6.3% |
| 1-2-1 on an edge | 1,566 | 63.5% | 31.1% | 5.4% |
| multi-clue shape | 1,990 | 45.8% | 43.7% | 10.5% |
| mine count | 462 | 31.2% | 55.8% | 13.0% |

Reading: the named overlap shapes (1-1, 1-2, 1-2-1) are found about 90% of
the time when nothing easier is on the board, the 1-1 faster than an
ordinary counting move. Multi-clue shapes (82%, none found in 11% of the
positions offering one) and the mine-count endgame (75%, 1.2 s, 13%) have
the lowest find rates. Unnamed overlap chains are rarely the only pattern
on offer (73 episodes), so their 82% is imprecise.

## 2. What happened instead

The 1,350 stuck episodes without a find:

| What the player did | Episodes | Median time | Games lost |
| --- | --- | --- | --- |
| opened a square within 2 squares of the pattern | 701 | 0.35 s | 206 |
| opened a square at the edge facing a proven safe neighbor | 245 | 0.35 s | 63 |
| opened a square elsewhere | 268 | 0.96 s | 61 |
| chorded on a flag no clue proves | 34 | 0.96 s | 19 |
| opened a square the clues prove is a mine | 102 | | 102 |

These describe where the button went down and came up and how long the
move took, not what the player intended:

- **Edge releases far exceed the player's normal spread.** 245 guesses
  were released within a quarter square of the border facing a proven
  safe neighbor; the player's own releases on proven-safe opens would put
  71 there (the 1-1: 174 against 47).
- **Some began on the proven-safe square.** 42 of the 245 (17% [12, 22])
  were pressed on the proven-safe square and released on the guess: the
  pointer left that square while the button was down, an unintended slip
  or a change of mind, which the trace cannot tell apart. Guesses near the
  pattern did this 4 times in 701, guesses elsewhere never. These 46 drags
  ended 7 games. For background (not a matched comparison), 3.9% of all
  the player's proven-safe opens were released on another square than
  pressed (2,353 of 60,548).
- **Of the other 203 edge guesses, 199 were pressed on the guessed square
  itself** and 4 on another square. Whether the pointer stopped short of
  the square the player chose, or the player chose that square, the trace
  cannot tell.
- **The pointer moves further before a guess's press.** The straight-line
  distance from where the pointer was 100 ms before the press to the press
  (net displacement, not speed at the press; presses with none left out)
  is larger for a guess than for a pattern find with the same
  press-to-press time and distance from the previous move: 1.13 times
  [1.02, 1.24] for edge guesses pressed on their square, 1.18 [1.13, 1.24]
  near the pattern, 1.21 [1.12, 1.34] elsewhere, 1.27 [1.13, 1.44] for the
  drags off a proven-safe square (14,688 finds). Every kind of guess shows
  it, so this measure shows no edge-specific signal; it cannot rule one
  out in speed at the press itself.
- **Guesses near the pattern are as fast as finds.** The 701 near the
  pattern and the 245 at its edge take a median 0.35 s, the time of a find
  (0.37 s); the 268 elsewhere take 0.96 s. One reading: the near guesses
  are misreads made at full speed in the right area, and the far ones a
  search that gave up. The data cannot show what the player saw.
- **The player's own unproven flags are near few square-opening guesses:**
  22 of 1,214 came within 10 moves of an unproven flag 2 squares or
  nearer. Each of the 34 guessed chords rests on one.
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
| multi-clue, flag | 118 | 2.45 [2.17, 2.84] | 2.62 [1.85, 3.60] |
| overlap chain, open | 599 | 1.46 [1.34, 1.59] | 1.69 [1.55, 1.83] |
| 1-3-1 corner, flag | 399 | 1.45 [1.38, 1.52] | 1.42 [1.27, 1.56] |
| 1-2 interior, flag | 3,553 | 1.42 [1.39, 1.44] | 1.31 [1.28, 1.35] |
| 1-2-2-1 edge, flag | 344 | 1.38 [1.31, 1.44] | 1.28 [1.18, 1.38] |
| mine count, open | 80 | 1.38 [1.19, 1.65] | 1.39 [1.15, 1.70] |
| 1-2-1 edge, flag | 1,719 | 1.31 [1.29, 1.34] | 1.30 [1.26, 1.34] |
| 1-2 wall, flag | 1,409 | 1.22 [1.19, 1.25] | 1.26 [1.21, 1.30] |
| multi-clue, open | 806 | 1.15 [1.10, 1.20] | 1.07 [1.00, 1.14] |
| 1-2-1 edge, open | 447 | 1.09 [1.05, 1.15] | 1.17 [1.10, 1.27] |
| 1-2 interior, open | 526 | 1.07 [1.00, 1.14] | 1.15 [1.06, 1.25] |
| 1-3-1 corner, open | 208 | 0.91 [0.85, 0.98] | 1.28 [1.10, 1.48] |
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
error of log time -0.0031 [-0.0038, -0.0024] and -0.0027 [-0.0034,
-0.0021], about 0.3%). Beginner gains nothing (+0.0010 [-0.0004,
+0.0024]). The gain is real but small.

## 4. Learning over the 11 weeks

Find rate when alone, first third of all traced games (2026-09-26 to
10-12, 2,262 games) against the last (11-04 to 12-12, 2,263 games): any
stuck position -0.5 points [-1.6, +0.5]; 1-1 -1.0 [-2.6, +0.7]; 1-2 -12.1
[-24.4, -1.4]; multi-clue +6.9 [-0.5, +14.0]; mine count -8.8 [-23.9,
+5.0]; 1-2-1 edge -5.3 [-15.5, +5.5]. No overall change was detected. The
1-2 decline (101 and 84 episodes) is exploratory: five patterns were
tested, and it needs more games before it is taken as a trend.

## 5. Is finding patterns tied to the day?

The [state-drift study](state-drift-2026-12-10.md) found that pace and
style follow a day-level state (a slow day stays slow) while losses and
misclicks do not. Rerun on the 2026-12-12 data with one more per-game
outcome, the share of the game's stuck positions where the player found a
pattern (3,764 games with one, 64 play days;
`analysis/state_drift/drift.py`, snapshot
`analysis/state_drift/results-2026-12-12.json`):

- **No carry-over within a day detected.** A game's find share correlates with the
  same day's earlier games at r = -0.02 [-0.05, +0.01] and with
  the previous day at +0.02 [-0.03, +0.07] (3,514 games). In the same run,
  think time shows 0.27 [+0.20, +0.35] and next-move
  predictability 0.21 [+0.08, +0.35].
- **Days do not differ detectably.** Pooling each day's stuck positions
  (18,884 in all), the spread of day find rates around each size's rate
  is within what shuffling games between days of the same size gives
  (p = 0.18). The square root of the excess over the shuffled spread is
  0.9 points, a summary of the excess, not an estimate of how much a day
  state moves the find rate. (Games average a 92% find share.)
- **No warm-up, fatigue, tilt, or time-of-day effect detected.** Against the 5–30
  minute stretch of a session: first 5 minutes -0.3 points [-2.2, +1.6],
  60–120 minutes +1.9 points [-0.9, +4.4], past 120 minutes
  -1.6 points [-7.8, +5.4]. After a win against after a loss:
  +0.5 points [-2.4, +2.6]. No time-of-day band differs. Sessions
  under 30 minutes run +2.4 points [+0.5, +4.2] against 30–120
  minute sessions; it is one of 13 effects tested, so it is exploratory.

Reading: no day-level association of finding patterns was detected, as
for losses and misclicks and unlike pace and style. That is not proof of
absence: a small day state could hide in these tests, whose sensitivity
was not computed, and they cannot separate an internal state from
day-to-day differences in the boards. Past 120 minutes the interval is
wide (185 games), so long-session fatigue is not ruled out.

## Limits

- One player, one classifier. Pattern names come from `mind-map.js`
  heuristics; "overlap chain" is a catch-all.
- "Stuck" is board-wide: a pattern found while counting moves waited
  elsewhere is not in section 1 (it is in the time factors).
- "Found" means a square the pattern proves was played; the data cannot
  show the player saw that pattern rather than reaching the square
  another way.
- A position with a ready chord resting on a wrong flag is not stuck, so
  no episode starts there (such a chord is on offer at 1.4–1.6% of
  positions, per `wrong-flag-chords.js` in
  [model-calibration-2026-12-10.md](model-calibration-2026-12-10.md)); chords that become ready during an episode are scored by
  whether every square they open is proven safe.

## 6. Pre-opening routine and edge-guess overshoot (2026-12-13)

Two questions left open in section 2 — whether the `199` edge guesses
pressed on the guessed square stopped short of the proven-safe square,
and why `1-1` accounted for `625` misses and `162` losses — are tested in
`analysis/mentation_eval/pattern_misses.py` (snapshot
`analysis/mentation_eval/pattern-misses-2026-12-13.json`, same `18,937`
decided episodes, `1,350` misses, `451` losses; `test_pattern_misses.py`
checks the geometry helper).

### Pre-opening corner routine accounts for 39% of all misses

A single reveal opens more than one square if and only if it opens a zero
flood. Splitting episodes by whether any reveal before the deciding move
had opened a zero flood separates pre-opening corner play from open-board
play:

| Phase | Decided (games) | Found (all stuck) | 1-1 alone found | Misses (1-1 alone) | Lost games (1-1 alone) |
| --- | --- | --- | --- | --- | --- |
| before first zero opening | 4,803 (1,309) | 89.1% [88.2, 90.0] | 88.2% [87.3, 89.2] | 523 (399) | 145 (102) |
| after first zero opening | 14,134 (2,895) | 94.1% [93.6, 94.6] | 95.1% [94.4, 95.8] | 827 (226) | 306 (60) |

- **One top-left opening move drives 18% of all misses.** At move `k = 4`,
  clicking `(2, 0)` accounts for `242` misses (`231` via the exact opening
  sequence `(0,0) -> (0,1) -> (0,2) -> (1,2) -> (2,0)`), all before a zero
  opening and all `1-1` alone, costing `49` lost games (median gap
  `293 ms`). After `(0,0)=1, (0,1)=1` opens `(0,2)=1, (1,2)=1`, that `1-1`
  proves `(2,1)` (and `(2,2)`, `(2,3)`) safe, not `(2,0)`. On the `193`
  games where `(2,0)` survived, `93.3% [89.6, 96.7]` (`180/193`) clicked
  `(2,1)` on the very next move (median `212 ms` later) and `98.4%
  [96.5, 100.0]` (`190/193`) played a proven-safe square next — matching a
  fixed corner sweep that clicks `(2,0)` ahead of `(2,1)` rather than a
  failure to see the `1-1`.
- **On an open board, `1-1` is 95.1% found.** Nearly two-thirds of all
  `1-1` misses (`399/625`) and `1-1` losses (`102/162`) occur before the
  first zero opening. After a zero opening, `1-1` rises to `95.1%
  [94.4, 95.8]` (`60` losses), `1-2` is `90.0% [85.1, 94.3]` (`229`
  episodes, `8` losses), `1-2-1` edge is `86.0% [79.5, 91.6]` (`121`
  episodes, `1` loss; `96.7%` before zero opening), `multi-clue` is `81.9%
  [77.9, 85.2]` (`779` episodes, `53` losses), and `mine count` is `75.1%
  [69.1, 80.8]` (`173` episodes, `17` losses).

### Edge guesses overshoot past the proven-safe square rather than stopping short

Comparing edge guesses (`pressedSafe` drags and `pressedThere` releases
within `0.25` cells of a proven-safe neighbor `S`) against a geometrically
matched control — non-edge `near` guesses that are also Chebyshev-adjacent
(`d = 1`) to a pattern-proven safe square — using the straight chord from
`cursor(press - 100 ms)` to `pressXY` and the very next move on survived
guesses:

| After first zero opening | Guesses (lost) | Chord crosses `S` | Overshoot dir (`cos < -0.3`) | Undershoot dir (`cos > +0.3`) | Next move plays safe (exact `S`) |
| --- | --- | --- | --- | --- | --- |
| edge, pressed on safe (drag) | 35 (7) | 100.0% | 88.6% [76.3, 97.4] | 5.7% [0.0, 14.8] | 78.6% (57.1%, n=28) |
| edge, pressed on guess | 101 (29) | 73.3% [64.6, 82.3] | 73.0% [64.2, 81.4] | 14.0% [7.6, 21.0] | 76.4% (58.3%, n=72) |
| near, adjacent (`d=1`, control) | 217 (65) | 18.5% [13.7, 23.9] | 54.2% [47.9, 60.5] | 20.3% [15.4, 25.9] | 29.6% (19.1%, n=152) |

- **Overshoot, not stopping short.** On open-board `edge` guesses pressed
  on the guessed square (`n = 101`), `73.3% [64.6, 82.3]` have their
  100 ms pre-press chord intersecting the proven-safe neighbor `S` (four
  times the `18.5% [13.7, 23.9]` rate of adjacent non-edge guesses), and
  `73.0%` approach away from `S` into the guess versus `14.0% [7.6, 21.0]`
  approaching toward `S`. When the guess survives (`n = 72`), `76.4%
  [66.2, 86.1]` immediately play a proven-safe square next (`58.3%
  [46.9, 70.2]` on that exact neighbor `S`, median `358 ms` later) versus
  `29.6% [22.7, 36.7]` (`19.1%` on `S`) for adjacent non-edge guesses.
  Pre-opening `edge` guesses (`n = 98` `pressedThere`, `26` losses) show
  the same overshoot geometry even more strongly (`92.9%` cross `S`,
  `94.8%` overshoot vs `2.1%` undershoot, `84.7%` play safe next).
- **Limit:** `crossesSafe` tests the straight chord between two samples
  100 ms apart rather than the full curved path, and kinematics plus
  next-move return are behavioral evidence rather than direct observation
  of intent.

## Hypotheses to test next

- **Drop `(2,0)` before `(2,1)` in the top-left opening:** breaking that
  one habit (`(0,0)->(0,1)->(0,2)->(1,2)->(2,0)`) removes `242` misses and
  `49` lost games without changing mid-game speed.
- **Cut open-board overshoot past proven-safe squares:** the `101`
  open-board `edge` guesses pressed on the guessed square (`29` losses)
  and `35` open-board drags (`7` losses) mostly carry past the safe square
  rather than stopping short; braking earlier into fast local reveals is
  the direct motor target.
- **Focus pattern drills on open-board misses:** once pre-opening corner
  misses are set aside, open-board `multi-clue` (`53` losses, `81.9%`
  found) and `mine count` (`17` losses, `75.1%` found) sit beside open-board
  `1-1` (`60` losses, `95.1%` found) as the main remaining sources of
  pattern-miss losses.
- **Mentation model:** the pattern class (not only the proof tier) belongs
  in the press-to-press timing model; small held-out gain on Intermediate
  and Expert.
