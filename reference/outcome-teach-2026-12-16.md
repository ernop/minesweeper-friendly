# What did the last outcome teach? No decrease detected in returning to open C1 after a C1 mine (2026-12-16)

At the `1-1-1` corner (`A1 = A2 = 1`, then `A3` and `B3`; see
[corner-clue-2026-12-16.md](corner-clue-2026-12-16.md)), the player usually
opens `C1` on move 5, an open-field guess. This study (BACKLOG "What did
the last outcome teach?", observational half) compares what happens the
next time the same position comes up in the same sitting, after `C1` hit a
mine versus after it was safe. Script:
`analysis/mentation_eval/outcome_teach.py`, method in
[analysis/mentation_eval/NOTES.md](../analysis/mentation_eval/NOTES.md);
snapshot `analysis/mentation_eval/outcome-teach-2026-12-16.json`
(aggregates only). The design was committed (`8ef3fd4`, then `c058234` and
`301143c` after Codex audits 757, 761 and 762; audit 763 cleared it) before
any next-opportunity outcome was examined.

## Data and design

- **Games:** the 2026-12-11 export, the same corner-clue rows as the
  corner-clue study (traces SHA-256 `e39fa5a5...`, rows SHA-256
  `45f8ca7e...`). Index games: the 400 games in `1/1`, `1/2`, `2/2` or
  `2/3` whose move 5 opened `C1`: 79 hit a mine (44 sittings), 321 did not
  (105 sittings). None fell in the export's final sitting.
- **Next opportunity:** the earliest later traced game in the same research
  sitting (no idle break over 15 minutes) with the same size, route and
  `A3/B3` pair, starting after the index game ended. From the index game's
  end to the next opportunity's first reveal: a median 7.3 minutes after a
  mine and 7.8 after a survival, with a median 8 and 12 games of that size
  in between.
- **Outcomes:** every index game has one of three: no return in the
  sitting, a return whose move 5 opens `C1` again, or a return whose move 5
  is something else. The two return outcomes are the primary tests (mine
  minus survived, weighted across size and pair, bootstrapped by sitting,
  97.5% intervals so the two together target 95%).
- **What it can show:** at the click, whether `C1` holds a mine is set by
  the hidden layout, but only finished games are recorded (a survivor that
  is restarted or closed leaves no record), so these are associations
  among finished games, not causal effects. Pooled across strata, the
  signs cannot separate a change in what the player clicks from return
  rates that change differently by position.

## Result of the fixed tests

| Arm | No return | C1 again | Other |
| --- | --- | --- | --- |
| Mine (79) | 39 | 36 | 4 |
| Survived (321) | 196 | 110 | 15 |

- **Returned and opened `C1` again:** `+6.7` points after a mine,
  `[-5.0, +19.8]` (97.5%, 107 sittings). No decrease is detected; the
  interval's lower end is a 5.0-point drop.
- **Returned and did something else:** `+0.4` points; interval withheld,
  because only 4 sittings in the mine arm hold such a return (the rules
  need 5).
- **No return** (nominal 95%): `-7.1 [-16.8, +2.6]` points.
- **Among returns** (descriptive; a mine can change which moments return):
  `C1` again in 36 of 40 after a mine and 110 of 125 after a survival; the
  move-5 press gap ratio is `0.955 [0.893, 1.008]` (nominal 95%).

## Robustness and checks (nominal 95%)

- **Returned and opened `C1` again** in other views: excluding sittings
  that hold an untraced game of the index size (5 mine and 51 survived
  index games removed) `+6.4 [-4.5, +18.3]`; without index games holding a
  no-op click before move 5 `+6.1 [-4.3, +17.2]`; first index game per
  sitting `+18.6 [-7.9, +44.5]` (18 against 78 games); within size, pair
  and sitting `+11.3 [-7.2, +30.3]` (29 sittings); `1/1` alone
  `+11.8 [-5.0, +28.5]`. At `A3 = 2` (13 mine games) the intervals are
  withheld.
- **Balance before the click:** the press gaps before `B3` and before move
  5 show no detected difference (ratios `1.00 [0.95, 1.07]` and `1.00 [0.95, 1.05]`);
  mine index games came `3.6 [-3.2, 11.4]` minutes and `9.9 [-3.7, 24.1]`
  games later in their sittings.
- **Play went on:** a later game followed in the same sitting after 79 of
  79 mines and 312 of 321 survivals.
- **Untraced games:** 2 mine and 30 survived index games have an untraced
  game of their size before their next observed opportunity, which could
  have been the true next opportunity.
- **Missing survivors:** since endings were recorded (2026-10-20), 71
  corner-size Standard boards were restarted with five or more safe
  squares open, restarted without a count, or have no ending; each could
  hide a surviving `C1` click, against 321 recorded survivors; their
  positions are unknown. 1,080 boards from before 2026-10-20 have no
  ending recorded.
- One nominal view out of many, with no other corner game between index and
  next, gives a press gap ratio of `0.92 [0.84, 0.99]`; it is not a
  finding.

## What it means

- **No decrease detected in returning and opening `C1` at the next
  observed traced opportunity after a `C1` mine.** That opportunity's
  first reveal came a median 7.3 to 7.8 minutes after the index game ended,
  with 8 to 12 same-size games between; among returns, `C1` again after a
  mine in 36 of 40 and after a safe `C1` in 110 of 125. This pooled joint
  outcome does not isolate a change of choice, and a short-lived reaction
  that fades before the next opportunity would not show here.
- **Hypothesis for next-move prediction (to validate):** a next-move model
  may not need the previous same-corner outcome as a feature for `C1` at
  this corner; checking that needs held-out prediction.
- **Still open:** whether *seeing* the outcome changes a later choice,
  tested by randomly showing or withholding it before a practice choice
  (BACKLOG).
