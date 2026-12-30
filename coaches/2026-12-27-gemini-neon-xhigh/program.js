// Program #1 entry module: Gemini Neon (XHigh) (2026-12-27).
// Exports mount(container, host) -> cleanup().

import { PROGRAM_SPEC, SESSION_BLOCKS, DAILY_ROUTINE_DAYS } from './evaluation.js?v=20261228-coaches';
import { mountDrills } from './drills.js?v=20261230-recover-early-chords';

const CHART_BASE = 'coaches/2026-12-27-gemini-neon-xhigh/charts/';
const CHART_TAG = '?v=20261228-coaches';

function fmtNum(v, decimals = 2, suffix = '') {
  if (v === null || v === undefined || !Number.isFinite(v)) return '\u2014';
  return v.toFixed(decimals) + (suffix ? ' ' + suffix : '');
}

function fmtP(p) {
  if (p === null || p === undefined || !Number.isFinite(p)) return '\u2014';
  if (p < 0.0001) return '<0.0001';
  return p.toFixed(4);
}

function fmtDelta(d, decimals = 2) {
  if (d === null || d === undefined || !Number.isFinite(d)) return '\u2014';
  const sign = d > 0 ? '+' : '';
  return sign + d.toFixed(decimals);
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildMarkup() {
  const sessionItemsHtml = SESSION_BLOCKS.map((b) => `
    <li>
      <div class="gnx-check-left">
        <span class="gnx-check-time">${escapeHtml(b.time)}</span>
        <div>
          <strong>${escapeHtml(b.title)}</strong>
          <div class="gnx-sub">${escapeHtml(b.detail)}</div>
        </div>
      </div>
      <div class="gnx-actions">
        <span class="coaches-pill" data-check-status="${escapeHtml(b.id)}">Not logged</span>
        <button type="button" class="gnx-btn" data-log-block="${escapeHtml(b.id)}">Log done</button>
      </div>
    </li>
  `).join('');

  const routineItemsHtml = DAILY_ROUTINE_DAYS.map((d) => `
    <li>
      <div class="gnx-check-left">
        <div><strong>${escapeHtml(d.label)}</strong></div>
      </div>
      <div class="gnx-actions">
        <span class="coaches-pill" data-routine-status="${escapeHtml(d.id)}">Not logged</span>
        <button type="button" class="gnx-btn" data-log-routine="${escapeHtml(d.id)}">Log day</button>
      </div>
    </li>
  `).join('');

  return `
<div class="gnx-root">
  <div class="gnx-topbar">
    <div class="gnx-tabs-row">
      <nav class="gnx-tabs" aria-label="Coaching sections">
        <button type="button" class="active" data-tab="plan">Plan &amp; Diagnosis</button>
        <button type="button" data-tab="drill1">1. Pipeline &amp; Batching</button>
        <button type="button" data-tab="drill2">2. Missed 1-1 / 1-2 (72)</button>
        <button type="button" data-tab="drill3">3. Solvable Endgames (30)</button>
        <button type="button" data-tab="drill4">4. Opening &amp; Sweep</button>
        <button type="button" data-tab="progress">Live DB &amp; Correlations</button>
      </nav>
      <div class="gnx-tile-ctl">
        <label for="gnx-tile-select">Square size</label>
        <select id="gnx-tile-select" class="gnx-select">
          <option value="24">24px (Compact)</option>
          <option value="28" selected>28px (Medium-Compact)</option>
          <option value="30">30px (Standard)</option>
          <option value="36">36px (Large)</option>
        </select>
      </div>
    </div>
  </div>

  <!-- ================= PLAN & DIAGNOSIS ================= -->
  <section class="gnx-panel active" data-panel="plan">
    <div class="gnx-card">
      <h2>Diagnosis &amp; 4 Carry-Over Rules</h2>
      <p class="gnx-sub">
        Frozen baseline (2026-12-27): 6,806 Expert (30&times;16/99) games, 627 wins (9.2% WR), 98.01 s median (96.32 s recent 1,000), 1.75 3BV/s, 212 ms flag-chord gap, 38.7 no-ops/win, 28.1 s final 20% endgame. Board traits explain R&sup2; = 0.128 of win-time variance vs R&sup2; = 0.834 with execution metrics.
      </p>
      <ol class="gnx-rules-list">
        <li><strong>Batch-Then-Pipeline (RMB&times;k &rarr; LMB):</strong> Plan the chord square before flagging. Batch all k flags on a 2/3/4 before pressing LMB once, and roll the final RMB into LMB in one open-loop motion (&lt;160 ms instead of waiting ~212 ms for visual confirmation).</li>
        <li><strong>Three Hybrid Flagging Rules (especially 80&ndash;100% progress):</strong> Skip dead-mine flags (no adjacent number has another unrevealed safe neighbor left), skip 1-for-1 flag+chords (left-click the safe square directly), and stop flagging in the final ~15 safe cells unless one flag chords 2+ safe cells.</li>
        <li><strong>Drain Local Areas &amp; Subtract Flags First:</strong> Clear an active frontier before switching areas; take the nearest branch at forks. Before guessing, check for an abandoned ready chord elsewhere and mentally subtract placed flags from 2s and 3s so disguised 1-1 / 1-2 reductions stand out.</li>
        <li><strong>Corner-Jump Opening:</strong> Start at (0,0). When (0,0) is non-zero (52.1% of starts), move directly to another corner (20.4% risk + 50% zero-opening odds) instead of adjacent (1,0) (43.5% historic risk, 92.4% of move-2 deaths).</li>
      </ol>
      <div class="gnx-note-box">
        <strong>Ruled out by the historical data:</strong> switching to pure no-flag (0.54&ndash;1.17 3BV/s on Expert), swapping Logitech G305 for m3 gen II (p = 0.586 controlled to Sep 2026), Beginner/Intermediate warm-ups before Expert (cold Expert beats warmed-up Expert, p = 0.030), mid-game penalty alerts (spiked moveGap to 1,093 ms), and more passive mine-marking volume (p = 0.334).
      </div>
    </div>

    <div class="gnx-card">
      <div class="gnx-row">
        <div>
          <h2>1-Hour Coaching Session &amp; Experiment Log</h2>
          <div class="gnx-sub">Each check-in writes an immutable event to <code>minesweeper-coaching</code> IndexedDB for correlation against subsequent Expert games.</div>
        </div>
        <a class="gnx-btn gnx-btn-primary" href="index.html">Open Expert Game</a>
      </div>
      <ul class="gnx-checklist">${sessionItemsHtml}</ul>

      <h3>Zoom Rollback Setting Log</h3>
      <div class="gnx-row" style="margin-top:6px;">
        <div class="gnx-actions">
          <label class="gnx-sub" for="gnx-zoom-note">Current Expert board zoom / px-per-click target:</label>
          <select id="gnx-zoom-preset" class="gnx-select">
            <option value="dec-default">Dec baseline (~98 px/click, large zoom)</option>
            <option value="rollback-15pct">Stepped down ~15% (~82 px/click)</option>
            <option value="rollback-20pct">Stepped down ~20% (~76 px/click, Sep-era)</option>
            <option value="custom">Custom zoom note</option>
          </select>
          <input id="gnx-zoom-note" type="text" class="gnx-select" placeholder="Optional note (zoom %, cell px)" style="min-width:210px;">
          <button type="button" id="gnx-zoom-save" class="gnx-btn">Log setting change</button>
        </div>
        <span id="gnx-zoom-current" class="gnx-sub"></span>
      </div>

      <h3>Optional 5-Day Consolidation (6 min/day before cold Expert)</h3>
      <ul class="gnx-checklist">${routineItemsHtml}</ul>
    </div>

    <div class="gnx-card">
      <h2>Diagnostic Charts (2026-12-27 Snapshot)</h2>
      <div class="gnx-charts-grid">
        <figure class="gnx-chart-fig">
          <img src="${CHART_BASE}01_phase_and_click_anatomy.svg${CHART_TAG}" alt="Phase-by-phase endgame time breakdown and Expert click budget">
          <figcaption>Endgame (80&ndash;100% progress) consumes 28.1 s (29.2% of total win time) alongside 276 total clicks vs 127 HZiNi.</figcaption>
        </figure>
        <figure class="gnx-chart-fig">
          <img src="${CHART_BASE}02_noop_reflex_and_path_drivers.svg${CHART_TAG}" alt="Chord-short-of-flags number distribution and matched-board path drivers">
          <figcaption>89.5% of chord-short-of-flags no-ops hit 2&ndash;5s; on matched December boards, fast vs slow wins share identical cursor velocity (285 vs 282 px/s) and separate by path length and area switches.</figcaption>
        </figure>
        <figure class="gnx-chart-fig">
          <img src="${CHART_BASE}03_failure_modes_and_zoom.svg${CHART_TAG}" alt="Late-game preventable death breakdown and 4-month plateau vs zoom drift">
          <figcaption>83.8% of late losses (40 s+) are avoidable errors; August&ndash;December zoom drift raised px/click from 68 to 98 with no speed gain.</figcaption>
        </figure>
      </div>
    </div>
  </section>

  <!-- ================= DRILL 1 ================= -->
  <section class="gnx-panel" data-panel="drill1">
    <div class="gnx-card">
      <div class="gnx-row">
        <div>
          <h2>Drill 1 &mdash; Open-Loop Flag-Chord Pipeline &amp; Multi-Mine Batching</h2>
          <div class="gnx-sub">Targets: flag-chord gap below 155 ms (baseline 212 ms) and zero premature chords on 2s/3s/4s (baseline 23.9/win).</div>
        </div>
        <div class="gnx-actions">
          <select id="gnx-d1-mode" class="gnx-select">
            <option value="calibration">Calibration: Guided 1-mine feel (10 reps, mine dotted)</option>
            <option value="pipeline1" selected>Mode A: 1-mine open-loop pipeline (25 reps)</option>
            <option value="batch234">Mode B: Multi-mine batching 2/3/4 (25 reps)</option>
            <option value="mixed">Mode C: Mixed 1&ndash;4 pipeline + batching (25 reps)</option>
          </select>
          <button type="button" id="gnx-d1-start" class="gnx-btn gnx-btn-primary">New sprint</button>
        </div>
      </div>
      <div class="gnx-rules-strip">
        <strong>Motor cue:</strong> Middle finger (RMB) + index finger (LMB). Decide the chord square before flagging; on 2s/3s/4s place all k flags before pressing LMB once. Space starts a fresh sprint.
      </div>
      <div class="gnx-stats-grid">
        <div class="gnx-stat-box"><div class="gnx-stat-label">Progress</div><div class="gnx-stat-val" id="gnx-d1-prog">0 / 25</div><div class="gnx-stat-sub" id="gnx-d1-cur-target">Center: &mdash;</div></div>
        <div class="gnx-stat-box"><div class="gnx-stat-label">Last Flag&rarr;Chord</div><div class="gnx-stat-val" id="gnx-d1-last-gap">&mdash;</div><div class="gnx-stat-sub">Baseline: 212 ms</div></div>
        <div class="gnx-stat-box"><div class="gnx-stat-label">Median Flag&rarr;Chord</div><div class="gnx-stat-val" id="gnx-d1-med-gap">&mdash;</div><div class="gnx-stat-sub">Target: &lt;155 ms</div></div>
        <div class="gnx-stat-box"><div class="gnx-stat-label">Premature Chords</div><div class="gnx-stat-val" id="gnx-d1-premature">0</div><div class="gnx-stat-sub">Target: 0</div></div>
        <div class="gnx-stat-box"><div class="gnx-stat-label">Wrong-Flag Chords</div><div class="gnx-stat-val" id="gnx-d1-wrong">0</div><div class="gnx-stat-sub">Target: 0</div></div>
        <div class="gnx-stat-box"><div class="gnx-stat-label">&lt;160 ms Hit Rate</div><div class="gnx-stat-val" id="gnx-d1-fast-pct">&mdash;</div><div class="gnx-stat-sub">Open-loop fluency</div></div>
      </div>
      <div class="gnx-board-wrap">
        <div class="gnx-board-stage" id="gnx-d1-stage"></div>
        <div class="gnx-feedback" id="gnx-d1-feedback">Place the forced mine flag(s) around the center number, then left-click the center number to chord.</div>
        <div class="gnx-spark-wrap" id="gnx-d1-spark"></div>
      </div>
    </div>
  </section>

  <!-- ================= DRILL 2 ================= -->
  <section class="gnx-panel" data-panel="drill2">
    <div class="gnx-card">
      <div class="gnx-row">
        <div>
          <h2>Drill 2 &mdash; Real Missed 1-1 / 1-2 / 2-2 Flashcards (72)</h2>
          <div class="gnx-sub">72 CSP-verified positions from distinct Oct&ndash;Dec Expert games where a 2-number reduction sat 1&ndash;3 cells away.</div>
        </div>
        <div class="gnx-actions">
          <select id="gnx-d2-filter" class="gnx-select"></select>
          <select id="gnx-d2-count" class="gnx-select">
            <option value="20" selected>20-card sprint</option>
            <option value="10">10-card quick check</option>
            <option value="999">Full filtered deck</option>
          </select>
          <button type="button" id="gnx-d2-start" class="gnx-btn gnx-btn-primary">Start deck</button>
          <button type="button" id="gnx-d2-next" class="gnx-btn">Next (Space)</button>
        </div>
      </div>
      <div class="gnx-rules-strip">
        <strong>Task:</strong> Left-click any provably safe covered square (solid dark border = real board edge; dashed border / dimmed dot = crop boundary). Subtract placed flags first. Blue = anchors, green = safe, amber = historical move.
      </div>
      <div class="gnx-stats-grid">
        <div class="gnx-stat-box"><div class="gnx-stat-label">Card</div><div class="gnx-stat-val" id="gnx-d2-prog">0 / 20</div><div class="gnx-stat-sub" id="gnx-d2-meta">&mdash;</div></div>
        <div class="gnx-stat-box"><div class="gnx-stat-label">First-Click Accuracy</div><div class="gnx-stat-val" id="gnx-d2-acc">&mdash;</div><div class="gnx-stat-sub">Target: &ge;85%</div></div>
        <div class="gnx-stat-box"><div class="gnx-stat-label">Median Reaction</div><div class="gnx-stat-val" id="gnx-d2-med-rt">&mdash;</div><div class="gnx-stat-sub">Target: &lt;1,200 ms</div></div>
        <div class="gnx-stat-box"><div class="gnx-stat-label">Flag-Reduced RT</div><div class="gnx-stat-val" id="gnx-d2-red-rt">&mdash;</div><div class="gnx-stat-sub">Disguised pairs</div></div>
        <div class="gnx-stat-box"><div class="gnx-stat-label">Raw Pattern RT</div><div class="gnx-stat-val" id="gnx-d2-raw-rt">&mdash;</div><div class="gnx-stat-sub">Unflagged pairs</div></div>
      </div>
      <div class="gnx-board-wrap">
        <div class="gnx-board-stage" id="gnx-d2-stage"></div>
        <div class="gnx-feedback" id="gnx-d2-feedback">Left-click any provably safe covered cell.</div>
      </div>
    </div>
  </section>

  <!-- ================= DRILL 3 ================= -->
  <section class="gnx-panel" data-panel="drill3">
    <div class="gnx-card">
      <div class="gnx-row">
        <div>
          <h2>Drill 3 &mdash; Real Expert Endgame Hybrid Sprints (30 Solvable Boards)</h2>
          <div class="gnx-sub">Real Expert boards at 72&ndash;91% progress, 100% logically solvable with zero mid-game alerts. Post-board audit highlights unused flags in amber.</div>
        </div>
        <div class="gnx-actions">
          <select id="gnx-d3-select" class="gnx-select"></select>
          <button type="button" id="gnx-d3-replay" class="gnx-btn">Replay (Space)</button>
          <button type="button" id="gnx-d3-next" class="gnx-btn gnx-btn-primary">Next endgame</button>
        </div>
      </div>
      <div class="gnx-rules-strip">
        <strong>3 Hybrid Rules:</strong> (1) Skip dead mines with 0 unrevealed safe neighbors left. (2) Skip 1-for-1 flag+chords (left-click directly). (3) In the final ~15 safe cells, flag only when one flag chords 2+ safe cells.
      </div>
      <div class="gnx-stats-grid">
        <div class="gnx-stat-box"><div class="gnx-stat-label">Safe Left</div><div class="gnx-stat-val" id="gnx-d3-safe-left">&mdash;</div><div class="gnx-stat-sub" id="gnx-d3-par-sub">Par: &mdash;</div></div>
        <div class="gnx-stat-box"><div class="gnx-stat-label">Time / 3BV/s</div><div class="gnx-stat-val" id="gnx-d3-time">0.00s</div><div class="gnx-stat-sub" id="gnx-d3-bv3s">3BV/s: &mdash;</div></div>
        <div class="gnx-stat-box"><div class="gnx-stat-label">Clicks (vs Par)</div><div class="gnx-stat-val" id="gnx-d3-clicks">0</div><div class="gnx-stat-sub" id="gnx-d3-ioe">IOE: &mdash;</div></div>
        <div class="gnx-stat-box"><div class="gnx-stat-label">Unused / Dead Flags</div><div class="gnx-stat-val" id="gnx-d3-unused">0 / 0</div><div class="gnx-stat-sub">Target: &le;1 / 0</div></div>
        <div class="gnx-stat-box"><div class="gnx-stat-label">1-for-1 Flag+Chords</div><div class="gnx-stat-val" id="gnx-d3-one-for-one">0</div><div class="gnx-stat-sub">2 clicks where 1 works</div></div>
        <div class="gnx-stat-box"><div class="gnx-stat-label">No-Op Clicks</div><div class="gnx-stat-val" id="gnx-d3-noops">0</div><div class="gnx-stat-sub" id="gnx-d3-fc-gap">Flag-chord: &mdash;</div></div>
      </div>
      <div class="gnx-board-wrap">
        <div class="gnx-feedback" id="gnx-d3-feedback">Clear the remaining safe cells cleanly; full efficiency breakdown appears on win.</div>
        <div class="gnx-board-stage" id="gnx-d3-stage"></div>
      </div>
    </div>
  </section>

  <!-- ================= DRILL 4 ================= -->
  <section class="gnx-panel" data-panel="drill4">
    <div class="gnx-card">
      <div class="gnx-row">
        <div>
          <h2>Drill 4 &mdash; Opening Corner-Jump &amp; Sweep-to-Zero Discipline</h2>
          <div class="gnx-sub">Part A trains jumping to another corner when (0,0) is non-zero. Part B trains clearing local areas on no-guess 18&times;12 boards with cursor-trail overlay.</div>
        </div>
        <div class="gnx-actions">
          <select id="gnx-d4-submode" class="gnx-select">
            <option value="opening">Part A: Opening Corner-Jump (20 real boards)</option>
            <option value="sweep">Part B: Sweep-to-Zero (18&times;12 no-guess + mouse trail)</option>
          </select>
          <button type="button" id="gnx-d4-start" class="gnx-btn gnx-btn-primary">New sprint / board</button>
        </div>
      </div>
      <div class="gnx-rules-strip" id="gnx-d4-rules"></div>
      <div class="gnx-stats-grid">
        <div class="gnx-stat-box"><div class="gnx-stat-label">Progress</div><div class="gnx-stat-val" id="gnx-d4-stat1">&mdash;</div><div class="gnx-stat-sub" id="gnx-d4-sub1">&mdash;</div></div>
        <div class="gnx-stat-box"><div class="gnx-stat-label">Compliance / Path</div><div class="gnx-stat-val" id="gnx-d4-stat2">&mdash;</div><div class="gnx-stat-sub" id="gnx-d4-sub2">&mdash;</div></div>
        <div class="gnx-stat-box"><div class="gnx-stat-label">Jump RT / px/clk</div><div class="gnx-stat-val" id="gnx-d4-stat3">&mdash;</div><div class="gnx-stat-sub" id="gnx-d4-sub3">&mdash;</div></div>
        <div class="gnx-stat-box"><div class="gnx-stat-label">Traps / Area Jumps</div><div class="gnx-stat-val" id="gnx-d4-stat4">&mdash;</div><div class="gnx-stat-sub" id="gnx-d4-sub4">&mdash;</div></div>
      </div>
      <div class="gnx-board-wrap">
        <div class="gnx-feedback" id="gnx-d4-feedback"></div>
        <div class="gnx-board-stage" id="gnx-d4-stage"></div>
      </div>
    </div>
  </section>

  <!-- ================= LIVE DB PROGRESS & CORRELATIONS ================= -->
  <section class="gnx-panel" data-panel="progress">
    <div class="gnx-card">
      <div class="gnx-row">
        <div>
          <h2>Live DB Progress &amp; Expert Correlations</h2>
          <div class="gnx-sub">Computed off the main thread in <code>coaches-worker.js</code> from <code>minesweeper-coaching</code> events and saved <code>30x16/99@standard</code> games (AFK wins &gt;180 s excluded from speed medians).</div>
        </div>
        <div class="gnx-actions">
          <button type="button" id="gnx-refresh-eval" class="gnx-btn gnx-btn-primary">Refresh from DB</button>
        </div>
      </div>
      <p id="gnx-eval-status" class="gnx-sub" style="margin-top:8px;">Loading live DB report&hellip;</p>
      <div id="gnx-eval-exposure" class="gnx-stats-grid"></div>
      <div id="gnx-eval-overlap" class="gnx-note-box" hidden></div>
    </div>

    <div class="gnx-card">
      <h2>Sub-Skill Drill Trajectory (from Coaching DB)</h2>
      <p class="gnx-sub">Independent of Expert win count: tracks how each drill&rsquo;s primary sub-skill moves from your first 3 logged runs to your latest 3 logged runs.</p>
      <div class="coaches-table-scroll">
        <table class="coaches-table">
          <thead>
            <tr>
              <th style="width:32%;">Activity</th>
              <th class="num" style="width:10%;">Runs</th>
              <th class="num" style="width:14%;">Target met</th>
              <th class="num" style="width:15%;">First 3 med</th>
              <th class="num" style="width:15%;">Latest 3 med</th>
              <th class="num" style="width:14%;">Target</th>
            </tr>
          </thead>
          <tbody id="gnx-subskill-tbody"></tbody>
        </table>
      </div>
    </div>

    <div class="gnx-card">
      <h2>10 Pre-Registered Expert Gates (Before vs After First Study Event)</h2>
      <p class="gnx-sub">Observational before-vs-after comparison on <code>30x16/99@standard</code>. Two-sided Mann-Whitney U p-values with tie correction appear once both slices have &ge;5 observations.</p>
      <div class="coaches-table-scroll">
        <table class="coaches-table">
          <thead>
            <tr>
              <th style="width:13%;">Tier</th>
              <th style="width:22%;">Metric</th>
              <th class="num" style="width:10%;">Live Pre</th>
              <th class="num" style="width:10%;">Ref (v1)</th>
              <th class="num" style="width:10%;">Target</th>
              <th class="num" style="width:10%;">Post</th>
              <th class="num" style="width:7%;">N</th>
              <th class="num" style="width:9%;">p / d</th>
              <th class="num" style="width:9%;">Status</th>
            </tr>
          </thead>
          <tbody id="gnx-gates-tbody"></tbody>
        </table>
      </div>
    </div>

    <div class="gnx-card">
      <h2>12-Hour Study-to-Play Transfer &amp; Metric Correlations</h2>
      <p id="gnx-transfer-summary" class="gnx-sub"></p>
      <div class="coaches-table-scroll">
        <table class="coaches-table">
          <thead>
            <tr>
              <th style="width:28%;">Expert Metric</th>
              <th class="num" style="width:14%;">Pre (N)</th>
              <th class="num" style="width:14%;">Post (N)</th>
              <th class="num" style="width:14%;">Delta</th>
              <th class="num" style="width:15%;">Mann-Whitney p</th>
              <th class="num" style="width:15%;">Cliff&rsquo;s d</th>
            </tr>
          </thead>
          <tbody id="gnx-corr-tbody"></tbody>
        </table>
      </div>
    </div>

    <div class="gnx-card">
      <h2>Saved Coaching Events (IndexedDB)</h2>
      <div class="coaches-table-scroll">
        <table class="coaches-table">
          <thead>
            <tr>
              <th style="width:18%;">Timestamp</th>
              <th style="width:22%;">Activity</th>
              <th style="width:12%;">Kind</th>
              <th>Metrics / Detail</th>
              <th class="num" style="width:13%;">Status</th>
            </tr>
          </thead>
          <tbody id="gnx-events-tbody"></tbody>
        </table>
      </div>
    </div>
  </section>
</div>
`;
}

export async function mount(container, host) {
  container.innerHTML = buildMarkup();
  const root = container.querySelector('.gnx-root');
  const q = (sel) => root.querySelector(sel);

  let activeTab = 'plan';
  let tilePx = await host.getPreference('tilePx', 28);
  root.style.setProperty('--gnx-tile', tilePx + 'px');
  const tileSelect = q('#gnx-tile-select');
  tileSelect.value = String(tilePx);

  tileSelect.addEventListener('change', () => {
    tilePx = parseInt(tileSelect.value, 10);
    root.style.setProperty('--gnx-tile', tilePx + 'px');
    host.setPreference('tilePx', tilePx).catch((err) => { setTimeout(() => { throw err; }, 0); });
  });

  // Mount interactive 4-drill suite
  const drillsHandle = mountDrills(root, host, () => activeTab, () => tilePx);

  function selectTab(tabId) {
    activeTab = tabId;
    root.querySelectorAll('.gnx-tabs button').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tabId);
    });
    root.querySelectorAll('.gnx-panel').forEach((panel) => {
      panel.classList.toggle('active', panel.dataset.panel === tabId);
    });
    drillsHandle.onTabShown(tabId);
    if (tabId === 'progress') refreshEvaluation();
  }

  root.querySelectorAll('.gnx-tabs button').forEach((btn) => {
    btn.addEventListener('click', () => selectTab(btn.dataset.tab));
  });

  // Wire checklist & zoom setting experiment loggers
  root.querySelectorAll('[data-log-block]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const blockId = btn.dataset.logBlock;
      const now = Date.now();
      await host.recordEvent({
        activityId: 'session-block',
        kind: 'checkIn',
        startedAt: now,
        endedAt: now,
        status: 'completed',
        metrics: { completed: 1 },
        tags: ['hour-session', 'block:' + blockId],
        detail: { blockId },
      });
      await refreshChecklists();
    });
  });

  root.querySelectorAll('[data-log-routine]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const dayId = btn.dataset.logRoutine;
      const now = Date.now();
      await host.recordEvent({
        activityId: 'daily-routine',
        kind: 'checkIn',
        startedAt: now,
        endedAt: now,
        status: 'completed',
        metrics: { completed: 1 },
        tags: ['daily-routine', 'day:' + dayId],
        detail: { dayId },
      });
      await refreshChecklists();
    });
  });

  q('#gnx-zoom-save').addEventListener('click', async () => {
    const preset = q('#gnx-zoom-preset').value;
    const note = q('#gnx-zoom-note').value.trim();
    const now = Date.now();
    await host.recordEvent({
      activityId: 'zoom-setting',
      kind: 'experimentChange',
      startedAt: now,
      endedAt: now,
      status: 'noted',
      metrics: { studioTilePx: tilePx },
      tags: ['zoom', 'preset:' + preset],
      detail: { preset, note, studioTilePx: tilePx },
    });
    q('#gnx-zoom-note').value = '';
    await refreshChecklists();
  });

  async function refreshChecklists() {
    const events = await host.listEvents();
    const doneBlocks = new Map();
    const doneDays = new Map();
    let latestZoom = null;
    for (const ev of events) {
      if (ev.activityId === 'session-block' && ev.detail && ev.detail.blockId) {
        doneBlocks.set(ev.detail.blockId, ev.startedAt);
      } else if (ev.activityId === 'daily-routine' && ev.detail && ev.detail.dayId) {
        doneDays.set(ev.detail.dayId, ev.startedAt);
      } else if (ev.activityId === 'zoom-setting') {
        if (!latestZoom || ev.startedAt > latestZoom.startedAt) latestZoom = ev;
      }
    }
    root.querySelectorAll('[data-check-status]').forEach((el) => {
      const ts = doneBlocks.get(el.dataset.checkStatus);
      if (ts) {
        el.className = 'coaches-pill pass';
        el.textContent = 'Logged ' + new Date(ts).toISOString().slice(0, 10);
      } else {
        el.className = 'coaches-pill';
        el.textContent = 'Not logged';
      }
    });
    root.querySelectorAll('[data-routine-status]').forEach((el) => {
      const ts = doneDays.get(el.dataset.routineStatus);
      if (ts) {
        el.className = 'coaches-pill pass';
        el.textContent = 'Logged ' + new Date(ts).toISOString().slice(0, 10);
      } else {
        el.className = 'coaches-pill';
        el.textContent = 'Not logged';
      }
    });
    const zoomEl = q('#gnx-zoom-current');
    if (latestZoom && latestZoom.detail) {
      zoomEl.textContent = 'Latest logged zoom state: ' + latestZoom.detail.preset
        + (latestZoom.detail.note ? ' (' + latestZoom.detail.note + ')' : '')
        + ' on ' + new Date(latestZoom.startedAt).toISOString().slice(0, 10);
    } else {
      zoomEl.textContent = 'No zoom change logged yet.';
    }
  }

  let evalSeq = 0;
  async function refreshEvaluation() {
    const seq = ++evalSeq;
    const statusEl = q('#gnx-eval-status');
    statusEl.textContent = 'Computing live DB evaluation in coaches-worker.js\u2026';
    try {
      const [report, events] = await Promise.all([
        host.evaluateProgram(PROGRAM_SPEC, { baselineWindow: 1000 }),
        host.listEvents(),
      ]);
      if (seq !== evalSeq) return;
      renderEvaluation(report, events);
    } catch (error) {
      if (seq !== evalSeq) return;
      statusEl.textContent = 'Evaluation failed: ' + (error && error.message ? error.message : String(error));
    }
  }

  function renderEvaluation(report, events) {
    const statusEl = q('#gnx-eval-status');
    const studyDate = report.studyStartAt ? new Date(report.studyStartAt).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : 'no coaching events yet';
    statusEl.textContent = `DB holds ${report.totalExpertGamesInDb.toLocaleString()} Expert games and ${report.activitySummary.totalEvents} saved events for this program (first event: ${studyDate}; baseline slice = last ${report.exposure.preGames} pre-study Expert games; AFK wins >180 s excluded: ${report.baseline.afkExcluded} pre, ${report.post.afkExcluded} post).`;

    const passedGates = report.gates.filter((g) => g.status === 'pass').length;
    q('#gnx-eval-exposure').innerHTML = `
      <div class="gnx-stat-box"><div class="gnx-stat-label">Coaching Events</div><div class="gnx-stat-val">${report.activitySummary.totalEvents}</div><div class="gnx-stat-sub">${report.activitySummary.totalActiveMin.toFixed(1)} active min logged</div></div>
      <div class="gnx-stat-box"><div class="gnx-stat-label">Post Expert Games</div><div class="gnx-stat-val">${report.exposure.postGames}</div><div class="gnx-stat-sub">${report.post.nWinsClean} clean wins (${report.post.afkExcluded} AFK excl.)</div></div>
      <div class="gnx-stat-box"><div class="gnx-stat-label">Exclusive / Mixed</div><div class="gnx-stat-val">${report.exposure.postExclusiveGames} / ${report.exposure.postMixedGames}</div><div class="gnx-stat-sub">24h program overlap split</div></div>
      <div class="gnx-stat-box"><div class="gnx-stat-label">Post Med Win / 3BV/s</div><div class="gnx-stat-val">${fmtNum(report.post.medians.timeS, 2, 's')}</div><div class="gnx-stat-sub">3BV/s: ${fmtNum(report.post.medians.bv3s, 2)}</div></div>
      <div class="gnx-stat-box"><div class="gnx-stat-label">Gates Passing</div><div class="gnx-stat-val">${passedGates} / ${report.gates.length}</div><div class="gnx-stat-sub">Target: &ge;4 mech + primary</div></div>
    `;

    const overlapEl = q('#gnx-eval-overlap');
    if (report.exposure.overlappingPrograms.length > 0) {
      overlapEl.hidden = false;
      overlapEl.textContent = 'Mixed exposure detected: ' + report.exposure.postMixedGames
        + ' post-study Expert games occurred within 24 hours of activity in other coaching programs ('
        + report.exposure.overlappingPrograms.join(', ') + '). Exclusive-exposure median win time: '
        + fmtNum(report.postExclusive.medians.timeS, 2, 's') + ' (n=' + report.postExclusive.nWinsClean + ').';
    } else {
      overlapEl.hidden = true;
    }

    // Sub-skill activity table
    q('#gnx-subskill-tbody').innerHTML = report.activitySummary.activities.map((a) => `
      <tr>
        <td><strong>${escapeHtml(a.label)}</strong></td>
        <td class="num">${a.count}</td>
        <td class="num">${a.targetMetCount}</td>
        <td class="num">${fmtNum(a.firstMedian, 1, a.unit)}</td>
        <td class="num">${fmtNum(a.latestMedian, 1, a.unit)}</td>
        <td class="num">${a.target !== null ? escapeHtml((a.lowerIsBetter ? '<= ' : '>= ') + a.target + (a.unit ? ' ' + a.unit : '')) : '\u2014'}</td>
      </tr>
    `).join('');

    // 10 gates table (Live Pre stays explicit '\u2014' when DB has no pre-study games; never silently falls back to Ref)
    q('#gnx-gates-tbody').innerHTML = report.gates.map((g) => {
      const dec = g.unit === 'ms' || g.unit === '%' ? 1 : 2;
      const pillCls = g.status === 'pass' ? 'pass' : (g.status === 'open' ? 'open' : (g.status === 'low-n' ? 'low-n' : ''));
      const pillText = g.status === 'pass' ? 'PASS' : (g.status === 'open' ? 'Open' : (g.status === 'low-n' ? `Low N (<${g.minN})` : 'Pending'));
      return `
        <tr>
          <td>${escapeHtml(g.tier)}</td>
          <td>${escapeHtml(g.label)}</td>
          <td class="num">${fmtNum(g.liveBaseline, dec, g.unit)}</td>
          <td class="num">${fmtNum(g.referenceBaseline, dec, g.unit)}</td>
          <td class="num">${escapeHtml(g.op + ' ' + g.target + (g.unit ? ' ' + g.unit : ''))}</td>
          <td class="num"><strong>${fmtNum(g.postValue, dec, g.unit)}</strong></td>
          <td class="num">${g.postN}</td>
          <td class="num">${fmtP(g.pValue)} / ${fmtDelta(g.cliffsDelta, 2)}</td>
          <td class="num"><span class="coaches-pill ${pillCls}">${pillText}</span></td>
        </tr>
      `;
    }).join('');

    // 12-hour study transfer summary
    const afterS = report.transferWindow12h.afterStudy;
    const noRecent = report.transferWindow12h.withoutRecentStudy;
    q('#gnx-transfer-summary').textContent =
      `Observational 12-hour study-to-play association (post-start Expert games): within 12h of a coaching event = ${afterS.nGames} games, ${afterS.nWinsClean} clean wins, median ${fmtNum(afterS.medians.timeS, 2, 's')} (${fmtNum(afterS.medians.bv3s, 2)} 3BV/s); >12h after = ${noRecent.nGames} games, ${noRecent.nWinsClean} clean wins, median ${fmtNum(noRecent.medians.timeS, 2, 's')} (${fmtNum(noRecent.medians.bv3s, 2)} 3BV/s).`;

    // 10-metric correlation table
    q('#gnx-corr-tbody').innerHTML = report.comparisons.map((c) => {
      const dec = c.unit === 'ms' || c.unit === 'px' ? 1 : 2;
      const deltaCls = c.improved === true ? 'gnx-good' : (c.improved === false ? 'gnx-warn' : '');
      return `
        <tr>
          <td>${escapeHtml(c.label)}</td>
          <td class="num">${fmtNum(c.baselineValue, dec)} (${c.baselineN})</td>
          <td class="num">${fmtNum(c.postValue, dec)} (${c.postN})</td>
          <td class="num ${deltaCls}">${fmtDelta(c.delta, dec)}</td>
          <td class="num">${fmtP(c.pValue)}</td>
          <td class="num">${fmtDelta(c.cliffsDelta, 2)}</td>
        </tr>
      `;
    }).join('');

    // Saved events log (newest first, up to 100 displayed)
    const sortedEvents = events.slice().sort((a, b) => b.startedAt - a.startedAt).slice(0, 100);
    if (!sortedEvents.length) {
      q('#gnx-events-tbody').innerHTML = '<tr><td colspan="5" class="gnx-sub">No coaching events saved for this program yet.</td></tr>';
    } else {
      q('#gnx-events-tbody').innerHTML = sortedEvents.map((ev) => {
        const ts = new Date(ev.startedAt).toISOString().slice(0, 19).replace('T', ' ');
        const metricStr = Object.entries(ev.metrics || {})
          .map(([k, v]) => `${k}=${v}`)
          .join(', ') || JSON.stringify(ev.detail || {});
        const pillCls = ev.status === 'target-met' || ev.status === 'completed' ? 'pass' : (ev.status === 'needs-work' ? 'fail' : 'low-n');
        return `
          <tr>
            <td>${escapeHtml(ts)}</td>
            <td><strong>${escapeHtml(ev.activityId)}</strong></td>
            <td>${escapeHtml(ev.kind)}</td>
            <td>${escapeHtml(metricStr)}</td>
            <td class="num"><span class="coaches-pill ${pillCls}">${escapeHtml(ev.status)}</span></td>
          </tr>
        `;
      }).join('');
    }
  }

  q('#gnx-refresh-eval').addEventListener('click', refreshEvaluation);
  const unsubEvents = host.onEventRecorded(() => {
    refreshChecklists().catch((err) => { setTimeout(() => { throw err; }, 0); });
    if (activeTab === 'progress') refreshEvaluation();
  });

  await refreshChecklists();

  return function cleanupProgram() {
    unsubEvents();
    drillsHandle.cleanup();
  };
}
