# Stall motion and candidate age (2026-12-15)

[stalls-2026-12-15.md](stalls-2026-12-15.md) found that most stalls
(press-to-press gaps over 3 s) come while a counting move is on offer, and
left open what the player does during them. This study asks two things of
those stalls:
- whether the cursor shows a motionless lapse, a localized impasse, or a
  sweep across the board;
- whether candidate age (deducible-since: the number of moves since a
  square was first proven, 0 when the previous move proved it) explains
  when stalls happen and which move follows them.

- **Scripts:**
  - `analysis/solve_time/build-stall-paths.js` adds candidate ages and
    cursor paths to the stall study's moves.
  - `analysis/solve_time/stall_motion.py` holds the fixed design (its
    docstring) and the tests.
  - `analysis/solve_time/stall_motion_posthoc.py` holds the follow-up
    breakdowns.
  - Method: [analysis/solve_time/NOTES.md](../analysis/solve_time/NOTES.md),
    "Stall motion and candidate age".
- **Snapshots** (aggregates only): `analysis/solve_time/stall-motion-2026-12-15.json`
  and `analysis/solve_time/stall-motion-posthoc-2026-12-15.json`.
- **Order of work:**
  - The design and three primary tests were committed (`fa29a71`) before
    anything was run on the study games.
  - Three pre-run audits followed. 606 found three problems, fixed in
    `af9f5c8`; 607 found one, fixed in `4bde65a`; 608 found a wording
    error, fixed in `8068b1f`.
  - The tests ran once, on `8068b1f`.
  - The follow-up breakdowns were written after that run, to read its
    results. They are descriptive.
- **Exploratory:** every game is in the 2026-12-11 extract, already used by
  the stall study and earlier studies. Games reserved for the frozen live
  confirmations are not in it.

## Data and measures

- **Games:** the stall study's games: 2,130 Intermediate and 3,513 Expert
  traced Standard games, won or lost. The same 11 early games without a
  UTC offset are left out.
- **Easy stall:** a stall in one of the stall study's two
  counting-on-offer categories. The page was focused, the cursor was on
  the board, and a counting move was on offer. The move played was 3 or
  more squares from the previous one (area switch) or within 2 (local).
  - At 3 s there are 196 Intermediate easy stalls (123 area switches, 73
    local) and 591 Expert (412 and 179). These are the stall study's
    counts, checked by the script.
- **Search window:** the stall less its last second, which leaves out most
  of the aimed movement to the square pressed.
- **Cursor measures over the window**, in board cells:
  - path: the distance the cursor travelled;
  - excursion: the farthest the cursor went from the straight segment
    between its own positions at the window's start and end.
- **Motion type:** motionless (path under 1 cell), sweep (excursion over 3
  cells), or localized.
  - Straight travel adds no excursion, and the square played does not
    enter the measure.
  - Back-and-forth that stays within the segment adds nothing, so a long
    net trip can hide search.
  - Two Expert stalls whose window held a scroll or resize are left out
    of the motion measures.
- **Left behind:** a counting candidate of age 4 or more.

## Results of the fixed tests

Each interval is 98.3% (Bonferroni over three) from 2,000 play-day
resamples. Both sizes are pooled.

**P1: stalls before area switches are more often sweeps. Not
established.**
- Sweep share before area switches minus before local moves:
  `+8.8 points [-2.8, +21.7]`.
- Sweeps were 50.8% of 535 area-switch stalls and 42.0% of 250 local
  ones.

**P2: candidate age predicts which moves hold a stall, beyond the
position. Established.**
- Held-out log-loss changes by `-0.0013 [-0.0030, -0.0002]` nats per move.
  The moves are those with a counting move on offer.
- The comparison adds three age features to the stall study's position
  model:
  - whether a counting candidate was proven by the previous move;
  - log(1 + the youngest counting candidate's age);
  - log(1 + the oldest counting candidate's age).
- Held-out moves: 61,623 Intermediate and 125,000 Expert, in the stall
  study's rolling-origin blocks.
- Per size:
  - Intermediate's log-loss falls from 0.0120 to 0.0107 nats per move
    (10.5%).
  - Expert's falls from 0.0200 to 0.0187 (6.5%).

**P3: after a stall, a counting move played is more often left-behind
work. Established.**
- This counts moves in easy positions whose played move was a counting
  candidate.
- Left-behind share after an easy stall minus with no stall:
  `+46.8 points [+43.0, +52.8]`.
- 81.1% of 387 moves after a stall went to a left-behind candidate,
  against 34.3% of 279,403 moves without one.

## The cursor during easy stalls

- **Almost no stall is motionless.** 3 of 785 had a path under 1 cell,
  all before local moves.
  - The median path over the search window was 21.0 cells before
    Intermediate area switches and 16.7 before local moves.
  - On Expert it was 22.3 and 18.1 cells.
  - 4.1% (Intermediate) and 7.5% (Expert) of area-switch stalls had a
    path under 10 cells.
- **Sweeps and localized stalls are about even.**

| Size | Localized | Sweep | Motionless |
| --- | --- | --- | --- |
| Intermediate | 101 | 93 | 2 |
| Expert | 304 | 284 | 1 |

- The split moves with the threshold, with no natural break. Over all
  easy stalls the sweep share is 73.8% at 2 cells, 48.0% at 3, and 21.1%
  at 5.
- Sweeps last longer: median 5.2 s (Intermediate) and 5.1 s (Expert),
  against 3.7 s for localized stalls on both.
- Either type ends on a counting move about half the time: 50.5% and
  57.0% (Intermediate localized and sweep), 47.4% and 47.5% (Expert).

**P1 under other choices** (sweep share difference in points, 95%):

| Variant | Difference |
| --- | --- |
| Intermediate | `+14.5 [-4.6, +28.7]` |
| Expert | `+6.7 [-2.8, +19.9]` |
| 2 s stalls | `+7.0 [+1.6, +12.2]` |
| 5 s stalls | `+5.2 [-2.3, +15.8]` |
| Sweep over 2 cells | `+11.4 [+4.3, +23.5]` |
| Sweep over 5 cells | `+14.0 [+6.7, +20.4]` |
| Last 0.5 s left out | `+10.7 [+2.5, +20.5]` |
| Last 2 s left out | `+6.0 [-1.2, +13.4]` |
| Distance from start | `+23.5 [+16.9, +32.7]` |

- Every variant leans the same way, and five of the nine intervals lie
  above 0. These are secondary and uncorrected, so they do not establish
  P1.
- The distance-from-start variant counts straight travel toward the next
  square, which is longer before area switches, so it overstates the
  difference.

## Candidate age and stalls

**Stall rate by the youngest counting candidate's age** (any stall over 3
s, moves with a counting move on offer, 95%):

| Age | Intermediate | Expert |
| --- | --- | --- |
| 0 | 0.04% | 0.05% |
| 1 | 0.11% | 0.17% |
| 2-3 | 0.30% | 0.34% |
| 4-9 | 1.05% | 0.79% |
| 10+ | 0.59% | 1.64% |

- When the previous move proved a counting candidate (age 0), stalls
  are rare. When the freshest counting candidate is 4 or more moves old,
  the stall rate is 13 to 33 times as high.
- Expert's 10+ band is `1.64% [1.31, 1.98]` over 15,776 moves; its age-0
  band is `0.05% [0.02, 0.09]` over 126,267.
- **P2 per size:** Intermediate `-0.0013 [-0.0025, -0.0005]`, Expert
  `-0.0013 [-0.0034, +0.0001]`.
- **P2 at other cuts:** 2 s `-0.0024 [-0.0043, -0.0010]`, 5 s
  `-0.0007 [-0.0015, -0.0001]`.

## The move after a stall

**P3 per size and cut** (points, 95%):
- Intermediate `+51.7 [+45.1, +58.8]`;
- Expert `+45.1 [+40.5, +51.5]`;
- 2 s `+45.4 [+42.2, +49.9]`;
- 5 s `+51.3 [+47.1, +58.1]`.

**Left-behind share by what preceded the move:**

| Before the move | Intermediate | Expert |
| --- | --- | --- |
| No stall | 35.1% | 33.9% |
| Localized stall | 80.4% | 73.6% |
| Sweep | 94.3% | 85.2% |

**Follow-up breakdowns** (written after the run; descriptive, 95%, sizes
pooled). The rows are P3's own; the script refuses to run unless they
reproduce its counts and value.

- **Within each category.** Area switches go 3 or more squares away,
  where older work lies, and stalls fall mostly before them. Part of P3
  is that mix, but the difference remains within each category:
  - Area switches: 90.1% after a stall, 64.4% without:
    `+25.7 [+23.0, +28.6]`.
  - Local moves: 56.7% after a stall, 30.0% without:
    `+26.7 [+20.2, +34.7]`.
- **With a young candidate on offer.** After a stall, the freshest
  counting candidate was often old, and then the move played is old by
  necessity.
  - A young counting candidate (age under 4) was on offer before 37.7%
    (Intermediate) and 44.1% (Expert) of the moves after a stall,
    against 88.7% and 88.6% of moves without one.
  - Counting only moves with a young candidate on offer, the left-behind
    share is still higher after a stall. It is 55.5% of 164 moves against
    25.9%: `+29.6 [+22.4, +36.3]`.
  - This cut requires one young candidate but does not match how many
    old and young candidates were on offer, or how far away they were.
    So it does not isolate a preference for older work.
  - The difference is `+21.3 [+10.5, +27.8]` within area switches and
    `+16.4 [+7.8, +28.4]` within local moves.
  - Per size it is `+38.2 [+20.3, +58.1]` on Intermediate and
    `+27.0 [+17.5, +35.0]` on Expert.
- **Whether the move is a counting move at all.** In easy positions, a
  counting move followed 49.4% of the 783 stalled moves, against 88.4%
  of moves without a stall: `-39.0 [-45.4, -33.5]`.
  - Area switches: 53.2% after a stall, 76.9% without.
  - Local moves: 41.4% after a stall, 90.3% without.
  - The other moves after a stall used a harder proof, guessed, or
    played a square that was not proven, while a counting move sat on
    the board.

## Candidate age in the next-move model

- The study refit the next-move model without its deducible-since age
  group: 15 columns, the five age bands for each of reveal, flag, and
  chord.
- Held-out log-loss of the move played rises by
  `+0.0286 [+0.0262, +0.0299]` nats per move (95%).
- The held-out moves are those on evaluate.py's latest-games split
  whose played move was one of at least two candidates.
- Per size:
  - Intermediate rises from 1.2828 to 1.3098 nats over 21,345 moves.
  - Expert rises from 1.2420 to 1.2714 over 42,259.

## What this means

- **"Motionless lapse" does not describe these stalls.** The cursor
  travels a median of 17 to 22 cells during a stall's search window.
  - Sweeps and localized stalls form a continuum, not two kinds. The
    3-cell threshold splits them about evenly.
  - Sweeps were more common before area switches in every variant, but
    the fixed test did not establish it.
- **Stalls are more likely when no counting move is fresh.** A stall is
  rare while the previous move has just proven a counting move. It is 13
  to 33 times as likely once the freshest counting move is 4 or more
  moves old.
  - Candidate age adds an established but small gain to the position
    model's prediction of which moves stall. That is a predictive
    association, not a measured mental process.
  - Age counts moves, not seconds, so a stall does not itself age the
    candidates.
- **When the move after a stall is a counting move, it is more often
  left-behind work.** This holds within each category, and with a young
  candidate on offer.
  - That covers about half of the moves after a stall; the other half
    are not counting moves, though one is on offer.
- **One reading, not tested here:** a stall is a search for the next
  piece of work once the area just worked on has nothing fresh left, and
  the search does not always find the easiest move. Other explanations
  fit the same associations:
  - A stall belongs to the move that follows it. Older candidates
    tend to lie farther away, and the travel to them lengthens that
    move's interval, so travel time alone pushes such moves toward the
    3 s cut.
  - The category mix and the candidates on offer differ between moves
    with and without a stall, and the breakdowns control them only in
    part.
  - The cursor data does not show what the player looked at. The
    left-behind and with-young-candidate breakdowns were chosen after
    the run.
- **For move prediction:** candidate age is already in the next-move
  model, where it carries 0.029 nats per move. Whether a stall just
  happened is not in the model's inputs; the P3 difference suggests it
  could help.
- **Not yet confirmed:** every result here is from games the earlier
  studies also used. Confirming P2 or P3 needs a frozen test on games
  played after the freeze, as for the index confirmation.
