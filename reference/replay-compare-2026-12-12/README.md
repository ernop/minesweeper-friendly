# Live game vs. replay, at the same moments (2026-12-12)

Why: Ernest wants a replay that looks and behaves like the real game, scrubbed
by the slider with the recorded mouse movements, and dislikes how the current
replay and its analysis symbols diverge from the game
([BACKLOG.md](../../BACKLOG.md), top research priority). This note lists every
difference found at matching moments, as the basis for a proposal.

Method: one seeded Beginner game played in Firefox on the test origin with
real mouse input (moves of 12 steps to each square's center, then a press and
release; the scripted player from `tests/next-move-readout-browser-check.js`).
The live game frame was captured just before moves 2, 6, and 10 (and with the
button held), then the replay slider was dragged to steps 1, 5, and 9, which
show the board just before those same moves. The game was 40 actions, won in
15 s. Each live capture lacks only the operating-system pointer, which
screenshots never include.

| Moment | Live game | Replay |
| --- | --- | --- |
| Before move 2 | `live-before-move-2.png` | `replay-step-1.png` |
| Before move 6 (a flag) | `live-before-move-6.png` | `replay-step-5.png` |
| Before move 10 | `live-before-move-10.png` | `replay-step-9.png` |
| Button held, move 10 | `live-pressed-move-10.png` | (none) |
| Finished | `live-finished.png` | `replay-finished-with-transport.png` |

Full page at replay step 5: `replay-step-5-full-page.png`.

## Differences

1. **Counters show the end, not the moment.** At every step the replay's mine
   counter and timer read the finished game (`000`, `015`); the live game read
   `010`/`000`, `009`/`001`, and `007`/`003` at the same moments.
2. **Analysis marks cover the board by default.** With the default overlays
   (`available moves`, `forced mines`) and the always-on action marks, one
   frame can carry: dashed green rings (proven safe), dashed blue rings
   (chordable numbers), dashed red rings with a dimmed mine and a small flag
   badge (proven mines), purple rings on the choice set, a blue box on the
   witness clues, a dashed blue attention halo, a gold ring and wash on the
   acted square, a gold crosshair with a white pill naming the action in code
   words (`flag-place`, `reveal`), and leader-line callouts. None of these
   exist in the game.
3. **A guess floods the board.** Before move 2 every covered square carries a
   purple choice ring, and the uncertain-choice callout runs off the board's
   right edge.
4. **No pointer.** The live game has the player's moving pointer; the replay
   shows none, only a crosshair at the next action's click point. Mouse
   movement is available only as separate `Path` drawings (lines over the
   board), never as a pointer moving over time.
5. **Steps, not time.** The slider runs over actions (`0 … 40`); dragging or
   playing jumps from one action's board to the next. Everything between
   clicks (travel, hovering, hesitation, a press held down) is not shown as it
   happened.
6. **No pressed square.** While a button is held the live game sinks the
   square under the pointer (the frames differ only there); the replay never
   shows it.
7. **Surroundings.** Under the board the replay adds a slider, five buttons, a
   status line, two rows of overlay and path toggles, and a Mentation row; the
   Mentation panel (with the rating buttons) opens far down the right column,
   below the live perf charts, so it is easy never to find. The status line
   wraps and is clipped at step 5 (`next: flag-` / `place · 2 measured
   choices`).

The finished board matches the live finished board.

## What a trace already holds

Each saved trace has cursor samples (time, x, y), every button press and
release with the square it hit, layout changes, and every decision with its
time, which is what a time-scrubbed replay with a moving pointer, pressed
squares, and moment-correct counters needs.

## After the change (same day)

Ernest approved the game-identical replay with analysis behind one switch.
`tests/replay-moment-browser-check.js` now plays a seeded Beginner game the
same way (37 moves: opens, flags, chords), records the live board before
and during every press, and checks the replay at each of those 74 trace
moments: every square identical (pressed squares included), the same mine
counter and face, the game clock within 2 ms of the live one (Firefox reads
`performance.now()` in whole milliseconds), and the pointer on the square
the mouse was over. It passes in Firefox and Chromium. The pictures are from
that check's screenshot option:

| Moment | Live game | Replay |
| --- | --- | --- |
| Before move 6 | `after-live-move-6-hover.png` | `after-replay-move-6-hover.png` |
| Chord held, move 12 | `after-live-move-12-held.png` | `after-replay-move-12-held.png` |

Full page with analysis off and on: `after-replay-page.png`,
`after-replay-page-analysis.png`. Differences 1–6 above are gone by default;
7 changed: the Mentation panel heads the details column beside the board
when analysis is on, and the status is one line.
