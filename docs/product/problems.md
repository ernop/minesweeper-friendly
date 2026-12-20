# Minesweeper problems

Product spec section; index: [PRODUCT.md](../../PRODUCT.md). Implementation notes: [docs/implementation/problems.md](../implementation/problems.md). Training context: [training.md](training.md#companion-drills-and-planned-extensions).

## Goal and hosting

Provide fast, repeatable timed drills (`problems.html`, opened from `problems` in the game footer; ships as a subpage of `https://minesweeper-friendly.fuseki.net/problems.html` with `pages-redirect.js`) that measure pattern recognition, 1.5-click execution, and pure pointing speed against stronger players across skill bands. Keeps fixed classic board icons (`100%` classic numbers, flags, and mines) so cross-session comparisons stay invariant.

## Play view

- **The board keeps its place through a run:** the count and instruction lines above it hold, from the run's first round, the space of every line the run can show (each round's resting, running and result text), so a line that wraps at a narrow width never moves the board under the cursor, and a round's end does not scroll the page to its Next button (Enter works from it out of view). A skill-drill result whose count or path ratio outgrows that space lengthens the head once, after its round, and the rest of the run keeps the taller head.

## Pattern problems (`problems-v2`)

Each problem is a real Expert replay moment immediately before a revealed number makes `1–4` covered squares provably safe.

- **Bank (`saolei-3498-20260927`):** `4` classes × `40` problems, calibrated against `3,498` corpus games. Every problem's answer set is verified by the full solver and rejects positions where the new number enables a harder deduction outside its class.
- **Situation classes:** `one number at a time` (repeated single-number counting) and pairwise difference families with `>= 10` fresh corpus moves at every ladder skill level (`1-1 rule`, `1-1 rule at the edge`, `1-2 rule`).
- **Frozen protocol (`problems-v2`; any procedural change requires a new protocol id, enforced by `tests/problems-core-test.js`):**
  1. Board shows covered squares, a start-square ring (dot at the original player's cursor), and an orange **focus box** around the start square and all answer squares (+1 square border, clipped to board). Earlier `problems-v1` attempts (lacking the focus box) remain in history but stay excluded from `problems-v2` ladders.
  2. Hovering the start square reveals the pre-click board; leaving re-covers it and resets the timer, including when a scroll moves the square away from a still cursor or the pointer leaves the window.
  3. After a fixed `1 s` preview (matching in-game local familiarity without unlimited pre-study), the start square opens automatically; time zero is the paint frame drawing the new number.
  4. The player opens every safe answer square using standard reveal, flag-on-press, and single/both-button chord controls (`1.5`-click supported).
  5. Ends on all safe answer squares open (`solved`), mine hit (`mine`), `20 s` (`timeout`), `Esc` (`abandoned`), or tab hide/blur (`interrupted`).
- **Derived measures (computed on display, never stored):**
  - **First answer:** first click aiming at an answer square (reveal, chord into one, or flag an answer mine; incidental flood openings do not count).
  - **Thinking:** time zero until cursor moves `>= 0.25` square, plus dwell on the first answered square before clicking (matching corpus replay split).
  - **Moving:** travel time between those two parts; **Total:** time until last safe answer square opens; **Extra clicks:** non-answer board-changing clicks.
- **Sets and vertical ladders:** a set runs `20` problems (`5` one-number + `15` pattern, least-attempted first, randomized) at saved square size (`16–96 px`, matching the game page's full square-size range, automatically adopting the player's regular game `settings.cellSize` whenever it changes, and adjustable live during play via `#problems-play-cell-size` in the play header). Each rule displays a vertical fastest-on-top green-to-red **ladder** placing corpus skill levels (`3.5+ 3BV/s`, etc.; levels with `< 10` moves listed below as `"Too few games yet"`) alongside `"You"` in `--this-game` light blue (and `"Original player"` in italic on per-problem results when they answered on their next click). Home shows one ladder per rule side by side plus the latest `30` attempts.

## Last-flag drill (`last-flag-v1`)

Practices replacing the common wasted `chord-short-of-flags → flag → chord` sequence with a single `1.5`-click motion.

- **Positions:** `60` fast-game corpus moments where a player flagged a mine and immediately chorded the completed number (`1` flag short, missing mine provable, `>= 2` safe squares to open so chording beats direct clicking).
- **Run:** `10` least-practiced positions per drill. Resting cursor on the start ring shows the board on the next frame (time zero) with a focus box around the number; opening its safe squares via any method finishes (`10 s` timeout; mine ends the position).
- **Result:** reports completion time, clicks, whether a both-button chord (`1.5` click, `gesture: true`) was used, and the original player's time.

## Missed-pattern drill (`missed-pattern-v1`, `#problems-missed`)

Practises finding the pattern in the player's own positions where it was the only way forward and they guessed instead. It follows from the Training page's **Patterns you find** section ([training.md](training.md)), which links here.

- **Positions:** from the player's latest `1,000` traced Standard games (all three sizes, read from the game's database, never written), every position where no number could be counted out, no chord was ready, a 1-1 or a 1-2 was the only pattern proving a square safe, and the player then opened a square nothing proved, or a mine (the Training page's definition of a miss). The board is shown as it stood at the move after which the pattern was the only way forward: the opened squares and the player's own flags.
- **Run:** `10` positions per drill, the least practised first (random among ties), each at its own board size and the saved square size. The start ring sits on the square of the player's previous move in that game, where their cursor was; resting on it shows the board in the next frame (time zero). Nothing marks where the pattern is: finding it on the whole board is the drill.
- **Deciding click:** the first click that opens anything decides. **Solved** when every square it opens directly is one the numbers prove safe: the pattern's squares, or a square under one of the player's own wrong flags once the flag is off (an open, or a chord after the player's own flags); **opened a square nothing proved** for any other safe square; **opened a mine**. Flags decide nothing, and a press made before the board appeared counts for nothing. Also ends at `20 s` (`timeout`; a click, `Esc`, or blur handled after the deadline still ends it as a timeout at the deadline, and `Esc` still ends the set), `Esc` (`abandoned`), or tab hide/blur (`interrupted`).
- **Result:** the pattern, the time from time zero to the deciding press, the answer key (the squares the numbers prove safe and the mines the pattern proves, dashed; the player's move in the game, solid red), and what happened in the game (date, the time from the move that left the board as shown to the move outlined, whether the square was a mine and lost the game).
- **Home card:** how many positions the latest games hold (with a 1-1, with a 1-2) and since when, a progress line while the games are read, and over finished attempts: positions tried, found share, and the median time to find with its number of finds. With no game saved on the site it says where positions come from.

## Cluttered sub-board & mentation skill drills (`#mentation-drills`)

Six 8-round iterated, monitored, scored drills built on real `30x16` board clutter from the pro-game bank (`SKILL_DRILL_SPECS` in `problems-core.js`), each linked directly from its corresponding bottleneck on `training.html` (`problems.html?drill=<id>#mentation-drills`) and persisting progress in `minesweeper-problems` IndexedDB `preferences['skillDrills']`:

1. **`cluttered-counting` (Cluttered no-flag counting chunks):** open all proven-safe single-number counting squares in a cluttered frontier by direct left-click reveals without placing flags (`0` flags, `0` no-ops; target entry `<= 420 ms`, follow-up `<= 250 ms`).
2. **`bail-shape` (Cluttered `1-2` / `1-2-1` shapes with bail-first traps):** on `~30%` of rounds, `2` simple counting-safe squares sit open in a second frontier marked by a dashed teal box (`#problems-bail-box`) — press `Space` or click an easy square within `450 ms` to bail first; when no easy box exists, solve and open the orange overlap shape.
3. **`ready-high` (Ready `4`, `5`, `6`, and `7` pop-out scan):** spot an exhaustively complete high number whose remaining covered neighbors are all mines, flag its missing mine, and chord open the adjacent safe squares (`<= 550 ms` first action).
4. **`endgame-finish` (Endgame direct finishing, no pointless flags):** endgame board with `2–4` remaining provably safe squares — left-click every remaining safe square directly to win without placing a single flag (`<= 260 ms` per safe square).
5. **`eyes-ahead` (Two-area eyes-ahead lookahead transition):** fix gaze on the orange target box (Area B) while resting on the blue start ring (Area A); when Area A opens, depart toward Area B within `<= 60 ms` with path ratio `<= 1.25x` and clear Area B.
6. **`anti-drift` (Eyes-first anti-drift reading):** read cluttered clue numbers with the eyes before moving the mouse, keeping cursor path ratio `<= 1.25x` straight-line distance, slow clue drift `<= 60 ms`, and pre-press hover `<= 85 ms`.

## Pointing test (`pointing-v1`)

Measures hand speed and click accuracy without deduction.

- **Frozen route (`tests/problems-core-test.js`):** from `(15, 8)`, `24` fixed moves of `2–13` squares (`9` of `2–4`, `9` of `4–8`, `6` of `8+`) in all directions, invariant across years.
- **Run:** click start square to begin; each target lights blue on the animation frame after the previous press (mouse down on target counts; presses elsewhere count as misses; `Esc` stops; hide/blur interrupts). The result or the return home follows the run's save, so `Esc` or `Enter` pressed while it saves goes home once it commits and never replaces a screen opened later.
- **Measures & display:** per-target movement time, reaction/travel/hover split, center offset, misses; run-level medians by distance band, Fitts regression against $\log_2(\text{distance} + 1)$, throughput (bits/s), total misses, and press spread. Displays time/target, throughput, misses, and distance-band ladders against corpus travel medians. Once complete runs exist at `>= 2` square sizes, adds a per-size comparison table on the home card.

## Storage, backup, and archive

- **Separate database (`minesweeper-problems`):** stores `attempts`, `drillAttempts` (last-flag and missed-pattern attempts, told apart by protocol), and `pointingRuns` (each keyed by `startedAt`), independent of the game page's database version. Loading validates every record and fails visibly if malformed. A load whose saved data has not opened after 10 s (another tab of this site can hold it up without the browser saying so) says to close the site's other tabs and reload; the notice goes once the data opens. The missed-pattern card says the same when your games have not opened after 10 s. A square size applies once saved: one the page cannot save (its database closed, or the save failed) leaves the size in use and the size controls on it, with the reason and a reload button. A startup read that fails at any point, even after its data arrived, stops the page with its reason. Attempts keep matching their problem id across bank rebuilds; a missed-pattern attempt carries its whole position, so it stays readable after the game leaves the latest `1,000` or the game history changes. Its answer key is proved again from the position on every load and import, so no stored or imported record can count a square its numbers do not prove as a find.
- **Backup & archive:** exports/imports `{ format: "minesweeper-problems-attempts", formatVersion: 3, exportedAt, attempts, pointingRuns, drillAttempts }` merged by `startedAt`. Every stored item automatically syncs to the user's [archive folder](storage-and-history.md#archive-folder) on the next sync from the game, settings, or self-check page.
- **Unbuilt upgrades:** tracked in [BACKLOG.md](../../BACKLOG.md#training-coaching-and-mind-map) (off-answer exact judgment, adaptive scheduling, mine-answer/edge classes, more own-game drills, and direct archive sync from `problems.html`).
