// Static registry of AI Coaching Programs integrated into minesweeper-friendly.
// Adding a future model's program requires only adding a folder under coaches/<id>/,
// listing its files in deploy/runtime-files.json, and appending one entry below.
// Every relative URL carries an explicit ?v= tag checked by tests/agent-docs-test.js.

export const COACH_PROGRAMS = Object.freeze([
  Object.freeze({
    id: '2026-12-27-gemini-neon-xhigh',
    title: 'Gemini Neon (XHigh) — Open-Loop, Hybrid Endgame & Sweep',
    model: 'Gemini Neon (XHigh)',
    date: '2026-12-27',
    version: '1.0.0',
    datasetVersion: 'dataset-v1',
    targetFocus: 'Expert 30x16/99 (flag-chord gap, no-ops, endgame efficiency, 1-1/1-2 recognition, opening corner-jump, cursor path)',
    summary: '4 targeted interactive drills backed by 72 CSP-verified real missed positions, 30 solvable Expert endgames, 40 real openings, 3 diagnostic charts, a 1-hour plan + 5-day 6-min routine, and 10 pre-registered gates.',
    entry: 'coaches/2026-12-27-gemini-neon-xhigh/program.js?v=20261230-recover-early-chords',
    css: 'coaches/2026-12-27-gemini-neon-xhigh/program.css?v=20261228-board-ui',
    assets: Object.freeze([
      'coaches/2026-12-27-gemini-neon-xhigh/program.js',
      'coaches/2026-12-27-gemini-neon-xhigh/drills.js',
      'coaches/2026-12-27-gemini-neon-xhigh/player-drill-data.js',
      'coaches/2026-12-27-gemini-neon-xhigh/evaluation.js',
      'coaches/2026-12-27-gemini-neon-xhigh/program.css',
      'coaches/2026-12-27-gemini-neon-xhigh/charts/01_phase_and_click_anatomy.svg',
      'coaches/2026-12-27-gemini-neon-xhigh/charts/02_noop_reflex_and_path_drivers.svg',
      'coaches/2026-12-27-gemini-neon-xhigh/charts/03_failure_modes_and_zoom.svg',
    ]),
  }),
]);
