# AI Coaching Programs

A companion page (`coaches.html`) where model-authored Minesweeper coaching programs live side by side, each with its own study plan, targeted sub-skill drills, experiment logs, and live correlation readout against saved Expert (`30x16/99@standard`) games.

## Goals

- **Compare coaching programs over time:** New models' coaching programs plug into the same host page without modifying live gameplay code or displacing earlier programs.
- **Support diverse training targets:** A program's immediate drill target does not have to be full Expert time directly; it can focus on an isolated sub-skill (such as flag-chord gap, 3BV/s on smaller boards, pattern recognition, endgame efficiency, opening discipline, or cursor travel) whose progress is tracked alongside downstream Expert transfer.
- **Persistent study history:** Every completed drill run, checklist check-in, and setting experiment saves locally in `minesweeper-coaching` IndexedDB and mirrors into the chosen archive folder as immutable gzipped JSON files.
- **Honest correlation readout:** Live before-vs-after and 12-hour study-to-play comparisons run off the main thread in a read-only worker, report exact sample counts, AFK exclusions (`>180 s`), Mann-Whitney p-values, and Cliff's delta, and distinguish exclusive exposure from periods where multiple coaching programs overlapped within 24 hours.
