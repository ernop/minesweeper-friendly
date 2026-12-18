# Play modes

Product spec section; index: [PRODUCT.md](../../PRODUCT.md). Implementation notes: [docs/implementation/play-modes.md](../implementation/play-modes.md).

## Choosing a mode and score isolation

Play mode is a second uniqueifier beside board dimensions and generator: every mode stores history and rankings under its own key (`WxH/M@<playMode>`), so wins in different modes never mix.

- **Orthogonal size tabs (`Beginner`, `Intermediate`, `Expert`, `Custom`):** select board dimensions independently of the active play mode ([Board and layout](board-and-layout.md#navigation-and-progressive-disclosure)).
- **Flat play-mode menu:** `Normal` (`standard`, default) and every alternate mode live directly in one flat dropdown beside the size tabs and `Generator` menu — never split across redundant mode + variant menus. Changing size, mode, or generator keeps the other two intact. `#mode-options` appears only when `Custom` dimensions, non-default generator play controls, or a mode progress readout needs space above the board.

## Active play modes

### Normal (`standard`)
First-click-safe random play. Guardian Angel applies (frozen from the setting at first click or given opening).

### 3BV countdown (`pregen-10-3bv-desc`)
Generates ten independently seeded first-click-safe candidates through the chosen generator with the upper-right cell safe, ranks them by descending 3BV (generation order breaks ties), and deals all ten in order (starting a fresh batch after ten).

- The upper-right square opens automatically without counting as a player click; the timer starts after generation. `#mode-options` shows batch progress and board 3BV. Guardian Angel and guess measurement follow Standard rules.
- **Persistent challenge display below the board:** a `challenge progress` table (`run`, `3BV`, `time` — completed facts only, no second live timer, latest completed run highlighted in `--this-game` light blue) precedes two persistent 3BV → solve-time scatters (`this challenge` since batch creation and `whole day` since local midnight), using standard relationship-chart grammar with fixed waiting frames until two wins exist.

### Angelic (`angelic`)
The full angelic dual of Kaboom ([Design axis](design-axis.md)): any reveal or chord square not proven to be a mine is made safe; you die only by contradicting visible facts (clicking a proven mine). Guardian Angel and the guess ledger do not apply here because unproven clicks cannot kill.

- **A fair redraw:** a mined square that is not proven a mine is cleared by drawing the hidden mines afresh from every layout the visible numbers and mine count allow with that square clear, each equally likely, so no part of the board is favored by the save. A square already clear opens as it is.
- **Chords open in order:** each chord square is cleared with the ones before it kept clear; the chord dies on the first square that the visible board, with those squares clear, proves a mine.

### Mine-marking (`mine-marking`)
An auto-opening variant centered on marking mines: any revealed number that already has that many flags around it opens its remaining unflagged neighbors immediately, cascading across newly revealed numbers.

- Players can flag mines (right click) or click squares directly (left click), and unflagging an overflagged number down to its count opens its remaining neighbors immediately.
- Flag-triggered auto-opens act as chords (without adding extra player click counts) and open a mine immediately if any surrounding flag is wrong; plain left clicks keep standard Guardian Angel and guess-ledger behavior.

### Co-op (`coop`)
Simultaneous cooperative play on one shared board, locally over LAN or publicly on `https://minesweeper-friendly.fuseki.net/`.

- **Open games and sharing status (`Open to join` / `I observe` / `Private`):** Whenever the origin provides co-op endpoints, open games appear in the `Open games` table below the top stage (showing board size, player name(s), status, and `Observe` / `Join` actions). Any player can set their display name and switch sharing status (persisted in `settings.coopStatus`):
  - `Open to join` (default): lists your live solo board and created rooms in `Open games` so others can observe or join.
  - `I observe`: keeps your own solo board off `Open games` while you watch other open games.
  - `Private`: keeps your solo games and created rooms off `Open games` and closed to new joins and observations (including `?coop=CODE` and `?observe=CODE` links) until changed back. Turning `Allow others to join` off mid-room keeps existing teammates and observers in until kicked or they leave, while letting the host remove guests or observers individually.
- **Passively observing and inviting players:** Clicking `Observe` (or opening `?observe=CODE`) enters a read-only view of an open game with live teammate/host cursors. Watching a solo player streams a compact visible-only board view while keeping the host at local solo latency and solo score isolation (and sends zero board-update messages when no observers are present). Watching observers appear in `Watching your game:` beneath the solo controls; either the solo host or any active player in a co-op room (including non-hosts, and even after new joins are locked) can click `Invite` on an observer, presenting an inline banner with `Accept` and `Decline`. Accepting a solo host's invite (or clicking `Join`) promotes that solo board seamlessly into a shared room and brings any remaining solo observers along; declining keeps the observer watching read-only without disturbing a solo player.
- **Continue after a teammate hits a mine:** Hitting a mine (by click or chord) in a room where at least one other player is not currently locked out leaves that mine visibly exploded and locked on the board, decrements the remaining mine counter, satisfies adjacent chords alongside flags, and locks out only the player who hit it for `10 s` before they automatically resume play on the same board. A locked-out player cannot end the board either: neither a new board nor a change of board settings (the host's included) is accepted until the lockout ends, while a teammate may still start a new board. Hitting a mine when no other active non-locked-out teammate remains (either playing alone in a room or all teammates simultaneously locked out) ends the board in a team loss. Winning after one or more mine hits preserves the exploded mine square(s) and reports the team's mine hits in the post-game summary.
- **Room lobby and links:** Players can also switch to `Co-op` mode to create a 4-character room, join from the lobby, or open a direct `?coop=CODE` / `?observe=CODE` link. Opening a local LAN server IP automatically enters `Co-op` (joining straight into an open room when one exists, or showing the lobby when none or multiple are open), while `https://minesweeper-friendly.fuseki.net/` and loopback (`127.0.0.1`) stay in solo play with `Open games` shown below the board. Board dimensions, generator (and parameters), and Guardian Angel apply to the shared board; personal visual settings (`Zoom`, number/flag/mine style, board position) stay per player.
- **Simultaneous concurrency:** Any active teammate can reveal, flag, or chord at the same time. Lagging opening clicks from a simultaneous start become harmless no-ops rather than hitting mines, a click that reaches the server after a new board was dealt never touches the new board, flags use explicit set/clear intent so concurrent marks never double-toggle away, an action made on a board older than a flag change it depends on does nothing (a chord around a number whose flags a teammate changed since, or a flag removal on a square a teammate re-flagged since, so nobody opens a mine or loses a flag on flags they never saw), and any player can chord off teammates' flags or exploded mines (attributing both the chord actor and wrong-flag owners on mine hits or losses). Mid-game restarts (`Space` or dove click) require a second confirmation press within `2.5 s` and are blocked while locked out.
- **Live presence, per-player stats, and isolation:** Teammate cursors render in normalized board coordinates regardless of each player's Zoom and recent teammate actions highlight briefly on the board. While playing in a room, the sidebar shows live per-player clears, shares, clicks, flags, chords, and hits for the current game; when a game finishes, exact per-player `3BV` (each zero opening and isolated number credited to the player who opened its first cell), `3BV/s`, and efficiency join the game breakdown alongside cumulative per-player `Session total` stats across the room (preserving players who later left), and clicking any row in `Room session` opens that game's per-player breakdown. Co-op games do not mix into solo IndexedDB history, traces, or daily play limits.
- **Rejoin by name:** a player who joins a room (or accepts an invite) under the name of a player who left it resumes that player: the same row in `Session total`, the same color when no one has taken it, and the counts from the game still in play, so a dropped connection does not split one person into two rows; a lockout from a mine hit on that board continues until it expires, so leaving and rejoining does not end it. Anyone can resume a departed name; a name held by a player still in the room is never merged. A room's session seats at most `64` different players; past that, a new name is refused with that reason, and only a player who left can come back under their name.
- **Lost connections:** A dropped or refused connection is always on screen with `Reconnect`: in the lobby as a lasting notice (a create, join, or watch that could not be sent is dropped rather than sent later), on a board's status line as `Disconnected`. After a drop the board stays in view but takes no moves until the server seats the player again (`Rejoining ABCD…`); if it refuses (the room ended or stopped taking players), the player returns to the lobby or their solo game with the reason. Leaving Co-op, or leaving a room, before the server has answered a create, join, or watch cancels it, so a late answer never pulls the player back in.
- **Version boundary:** The co-op server updates separately from the page. When the two differ, the page sends the server nothing, and the co-op lobby, an open room's status line, and the main page's `Open games` say which side is behind and offer `Reload page` (the lobby also `Back to Normal`) instead of a broken game.
- **Static fallback boundary:** When opened via `file://` or static hosting without `/api/coop/info`, solo modes make zero co-op network calls and keep `#coop-live-rooms` hidden; choosing `Co-op` surfaces an inline local-server instruction (`node coop-server.js`) and a `Back to Normal` action.

### Endgame drill (`endgame-drill`)
Fast, repeatable pure-deduction training on realistic late-game remnants (`endgame.js`).

- Generates a full board through the chosen generator, then reveals every safe cell except a border-flush remnant pocket enforcing opening closure (no revealed zero keeps a covered neighbor) with `4–45` covered safe cells, `>= 1` mine, `>= 1` covered numbered safe cell, and exact solver proof that the entire remnant finishes by pure deduction (exhausting the sampling budget fails loudly).
- Timer starts on first input; each seed replays the full board and window search.
- Records store **remaining 3BV** as `bv3` (keeping `3BV/s`, `efficiency`, and same-3BV tables honest within the mode), omit full-board `zini`/`hzini`/`STNB`, keep the guess ledger active (every guess is unforced), and show `"N safe cells left · remaining 3BV M"` in `#mode-options`.

### Coaching practice modes (`coach-*`)
Four one-level-deep practice entries stored under separate `@coach-*` keys (never mixing with Standard rankings), carrying a `coach` counter block per record with Guardian Angel and guess measurement enabled:

- **Coach: No-waste (`coach-no-waste`):** cues no-op clicks (with reason), 1-cell-only/unused flags, and 1-cell chords (calling out opening-rim 1-cell chords); tracks 1.5-click short-range flag→chord pairs; offers an optional per-board **Flag cap** (`unlimited`, `50`, `35`, `20`, `0 (no flags)`) in `#coach-bar`.
- **Coach: Early bail (`coach-early-bail`):** runs off-frame local counting/overlap analysis; when local easy work runs out while easy moves exist elsewhere, arms a configurable **Bail cue** timer (`300`, `450` default, `600`, `800 ms`) and highlights the nearest easy cluster if lingering, tracking fast bails vs. nudges, local blind spots (`550 ms`), and queued lookahead moves (`<= 220 ms`).
- **Coach: Scan shield (`coach-scan-shield`):** intercepts unproven left-click reveals while a proven-safe square exists elsewhere (and clicks on proven mines), flashing missed safe squares instead of ending the run while letting genuine forced guesses proceed; warns on provably wrong or overflagging flags before chording; notes numbered starts (`Space` to restart).
- **Coach: Full mix (`coach-full`):** runs No-waste, Early bail, and Scan shield together.
- **Shared coach features:** captures slow overlap-tier hesitations (`>= 450 ms`) by pattern family (`1-2 interior`, `1-2 on wall`, `1-1 interior`, `1-1 on wall`, `overlap chain`), prompts for a fresh state tag check-in if none occurred within `30 min`, and displays a post-game **Coach recap** with one-click replay jumps. Planned revisions (removing target-cell hints in Early bail, Scan shield `+20 s` discipline penalty, exhaustive `4/5/6/7` priority) are tracked in [BACKLOG.md](../../BACKLOG.md#training-coaching-and-mind-map).

### Trial (`trial`), Short trial (`short-trial`), and Test trial (`test-trial`)
Repeated hidden-board identity experiments (`25×4 = 100`, `4×4 = 16`, and `1×4 = 4` games), each stored under its own mode key and excluded from Standard charts/streaks.

- Starts from a centered lobby (`Start trial`). Layouts are pre-fixed, so an ungiven first click on a mine can kill (`trialGiveOpening`, default off, restores a predetermined opening and subtracts `givenOpeningBv3` from 3BV performance metrics; [Per-game stats](per-game-stats.md)).
- Shuffled presentations separate repeat meetings of the same board identity across four distinct dihedral orientations (`identity`, `180°`, and flips on rectangles; a subset of all eight on squares). Progress displays `n / total` with `end trial`; restarting mid-game skips the current slot; leaving mode/size discards an active session. Guardian Angel follows the user setting.
- **One trial across open tabs:** all tabs share one stored trial. A tab whose copy is behind (another tab played on, ended the trial, or started a new one) does not save its step; it takes the stored trial (a board of that trial already in play is dealt again from where the trial stands) and shows a notice beside the trial progress (`This trial moved on in another tab, so this tab now shows where it stands.`, dismissed with `OK`).
- **After-trial review:** hides the board, leads with later-vs-first summary comparison, meeting-index bars (mean win time, `3BV/s`, win rate; light gold = first meeting, dark brown = last), and `Start another trial` (briefly inert against trailing clicks). Per-identity cards auto-open on losses, large first-to-last swings, or single-board trials, displaying attempt charts and inverse-isometry overlaid traces (open squares, remaining safe squares, flags, unmarked mines, cursor path, speed with bucket slider, and aligned cursor coordinates).

### Board lab (`board-lab`)
Non-play generator explorer: deals fully revealed boards immediately (safe cells open, every mine flagged for visibility, LCDs at `0`), ignores cell input, records nothing, hides `see scores`, and shows generator parameter sliders, `make new board`, and `play boards like this` (to start playing boards with the chosen size and generator in the prior playable mode) beneath `#mode-options`; parameter changes persist for play modes and titlebar/`Space` deals fresh boards.

## Removed no-guess modes (legacy history compatibility)

`Uniform NG`, `Single-path NG`, and `Proof-or-die` were removed on `2026-10-21` because their generate-and-reject generator failed reliably at Expert and skewed Single-path boards toward trivial openings.

- **Preserved history:** saved records retain their mode keys, labels, history lists, exports/imports, and Proof-or-die verdicts (`REMOVED_PLAY_MODES`). No new game can start in these modes; stored settings naming one default to `Normal`, and preference imports naming one fail validation.
- **Standing rule for any future NG generator:** ship one constructive technology that works reliably across every board size — never a primary method backed by a fallback generator.

## Visible-information solver

`GuardianAngel.proveFacts` is the canonical exact proof engine shared by Angelic, Endgame drill, misclick classification, guess scoring, live perf charts, and action evaluation. It reads only revealed numbers, covered-cell indices, board dimensions, and total mine count (flags are player annotations, never proof; hidden mines are never consulted).

- **Stages (`GuardianAngel.proveLevels`):** closes single-number counting (level 1) and pairwise overlap differences (level 2), then partitions the remaining frontier into connected components, merges squares beside identical open numbers, and counts layouts via frontier dynamic programming without enumerating individual layouts — first per component (`all numbers`, level 3) and then joined through the board mine total (`mine total`, level 4; [Design axis](design-axis.md#deduction-levels)).
- **Unlimited exact proofs (`2026-11-02` onward):** full proofs and one-move odds scoring run with no work limit, scaling with frontier width rather than total layout count (`complete: true` on every full proof; only counting/overlap prepasses report incomplete). Identical visible positions reuse the last exact proof. Pre-`2026-11-02` saved records that hit the former `2,000,000`-node work limit stay explicitly marked incomplete rather than generating unproven criticisms.
