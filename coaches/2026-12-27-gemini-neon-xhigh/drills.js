// Interactive 4-drill suite for Program #1 (Gemini Neon XHigh).
// Preserves all 4 drills (Pipeline/Batching, 72 CSP-verified flashcards,
// 30 solvable Expert endgames, 40 Expert openings + no-guess 18x12 Sweep-to-Zero),
// persists every completed run to minesweeper-coaching IndexedDB via host.recordEvent,
// and cleans up all timers and listeners when unmounted.

import { PLAYER_DRILL_DATA } from './player-drill-data.js?v=20261228-coaches';
import { DRILL_TARGETS } from './evaluation.js?v=20261228-coaches';

function median(arr) {
  if (!arr.length) return NaN;
  const s = arr.slice().sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function fmtMs(v) {
  return Number.isFinite(v) ? `${Math.round(v)} ms` : '\u2014';
}

function neighbors(idx, w, h) {
  const r = Math.floor(idx / w);
  const c = idx % w;
  const out = [];
  for (let dr = -1; dr <= 1; dr++) {
    const nr = r + dr;
    if (nr < 0 || nr >= h) continue;
    for (let dc = -1; dc <= 1; dc++) {
      const nc = c + dc;
      if (nc >= 0 && nc < w && (dr || dc)) out.push(nr * w + nc);
    }
  }
  return out;
}

function computeAdj(mines, w, h) {
  const n = w * h;
  const adj = new Int8Array(n);
  for (let i = 0; i < n; i++) {
    if (mines[i]) {
      adj[i] = -1;
      continue;
    }
    let cnt = 0;
    for (const nb of neighbors(i, w, h)) if (mines[nb]) cnt++;
    adj[i] = cnt;
  }
  return adj;
}

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Guaranteed L1 + pairwise L2 no-guess solvability check for Sweep-to-Zero boards.
export function isSolvableL1L2(mines, adj, w, h, startIdx) {
  const N = w * h;
  const rev = new Array(N).fill(false);
  const flg = new Array(N).fill(false);
  const revFlood = (idx) => {
    const q = [idx];
    while (q.length) {
      const cur = q.pop();
      if (rev[cur] || flg[cur]) continue;
      rev[cur] = true;
      if (adj[cur] === 0) {
        for (const nb of neighbors(cur, w, h)) {
          if (!rev[nb] && !flg[nb] && !mines[nb]) q.push(nb);
        }
      }
    }
  };
  revFlood(startIdx);
  const totalMines = mines.filter(Boolean).length;
  for (let iter = 0; iter < 120; iter++) {
    let safeLeft = 0;
    for (let i = 0; i < N; i++) if (!mines[i] && !rev[i]) safeLeft++;
    if (safeLeft === 0) return true;
    let prog = false;
    const cons = [];
    for (let i = 0; i < N; i++) {
      if (!rev[i] || adj[i] <= 0) continue;
      const nbs = neighbors(i, w, h);
      const u = nbs.filter((x) => !rev[x] && !flg[x]);
      if (!u.length) continue;
      const f = nbs.filter((x) => flg[x]).length;
      const rem = adj[i] - f;
      if (rem === 0) {
        u.forEach(revFlood);
        prog = true;
      } else if (rem === u.length) {
        u.forEach((x) => { flg[x] = true; });
        prog = true;
      } else if (rem > 0 && rem < u.length) {
        cons.push({ rem, u });
      }
    }
    if (prog) continue;
    const fTot = flg.filter(Boolean).length;
    const uAll = [];
    for (let i = 0; i < N; i++) if (!rev[i] && !flg[i]) uAll.push(i);
    if (totalMines - fTot === 0) { uAll.forEach(revFlood); continue; }
    if (totalMines - fTot === uAll.length) { uAll.forEach((x) => { flg[x] = true; }); continue; }
    for (let a = 0; a < cons.length && !prog; a++) {
      const A = cons[a];
      for (let b = a + 1; b < cons.length; b++) {
        const B = cons[b];
        const setB = new Set(B.u);
        const setA = new Set(A.u);
        let overlap = false;
        for (const x of A.u) if (setB.has(x)) { overlap = true; break; }
        if (!overlap) continue;
        const dAB = A.u.filter((x) => !setB.has(x));
        const dBA = B.u.filter((x) => !setA.has(x));
        if (A.rem - B.rem === dAB.length && (dAB.length || dBA.length)) {
          dAB.forEach((x) => { flg[x] = true; });
          dBA.forEach(revFlood);
          prog = true;
          break;
        }
        if (B.rem - A.rem === dBA.length && (dAB.length || dBA.length)) {
          dBA.forEach((x) => { flg[x] = true; });
          dAB.forEach(revFlood);
          prog = true;
          break;
        }
      }
    }
    if (!prog) return false;
  }
  return false;
}

export function mountDrills(root, host, getActiveTab, getTilePx) {
  const q = (sel) => root.querySelector(sel);
  const DATA = PLAYER_DRILL_DATA;
  const boardUI = host.boardUI;
  const boardPrefs = host.boardPrefs;
  const drillInputs = { d1: null, d2: null, d3: null, d4Open: null, d4Sweep: null };
  const releaseInput = (key) => {
    if (drillInputs[key]) {
      drillInputs[key].destroy();
      drillInputs[key] = null;
    }
  };
  const getControls = () => ({
    leftClickFlags: boardPrefs.leftClickFlags,
    actOnPress: boardPrefs.actOnPress,
    ctrlChord: boardPrefs.ctrlChord,
    recoverEarlyMineMarkings: boardPrefs.recoverEarlyMineMarkings,
    recoverEarlyChords: boardPrefs.recoverEarlyChords,
    hoverStyle: boardPrefs.hoverStyle,
  });

  function saveEvent(eventInput) {
    host.recordEvent(eventInput).catch((err) => {
      setTimeout(() => { throw err; }, 0);
    });
  }

  // =========================================================================
  // DRILL 1: FLAG-CHORD PIPELINE & MULTI-MINE BATCHING
  // =========================================================================
  const D1 = {
    total: 25, idx: 0, mode: 'pipeline1',
    w: 7, h: 5, center: 2 * 7 + 3,
    mines: [], adj: [], rev: [], flg: [], k: 1,
    gaps: [], premature: 0, wrongChords: 0,
    startedAtEpoch: 0, lastFlagAt: 0, done: false, active: false, autoTimer: null,
  };

  function d1MakeRep(mode) {
    const W = 7;
    const H = 5;
    const N = W * H;
    const C = 2 * W + 3;
    const nbrsC = neighbors(C, W, H);
    let k = 1;
    if (mode === 'batch234') k = [2, 2, 3, 3, 4][Math.floor(Math.random() * 5)];
    else if (mode === 'mixed') k = [1, 1, 2, 2, 3, 4][Math.floor(Math.random() * 6)];

    for (let attempt = 0; attempt < 200; attempt++) {
      const chosen = shuffle(nbrsC).slice(0, k);
      const mineSet = new Set(chosen);
      const mines = Array.from({ length: N }, (_, i) => mineSet.has(i));
      const adj = computeAdj(mines, W, H);
      const rev = new Array(N).fill(true);
      for (const nb of nbrsC) rev[nb] = false;
      rev[C] = true;

      const safeRing = shuffle(nbrsC.filter((nb) => !mineSet.has(nb)));
      const maxReveal = Math.max(0, safeRing.length - (k >= 4 ? 2 : 3));
      const toReveal = attempt < 150 ? Math.floor(Math.random() * (maxReveal + 1)) : 0;
      for (let r = 0; r < toReveal; r++) rev[safeRing[r]] = true;

      const knownMines = new Set();
      for (let i = 0; i < N; i++) {
        if (!rev[i] || i === C || adj[i] <= 0) continue;
        const covNb = neighbors(i, W, H).filter((nb) => !rev[nb]);
        if (covNb.length === adj[i]) covNb.forEach((m) => knownMines.add(m));
      }
      const safeCovLeft = nbrsC.filter((nb) => !mineSet.has(nb) && !rev[nb]).length;
      if (knownMines.size === k && safeCovLeft >= (k >= 4 ? 2 : 3)) {
        return { mines, adj, rev, flg: new Array(N).fill(false), k };
      }
    }
    throw new Error('drill 1 generator could not build an L1-forced layout for k=' + k);
  }

  function d1StartSprint() {
    clearTimeout(D1.autoTimer);
    D1.mode = q('#gnx-d1-mode').value;
    D1.total = D1.mode === 'calibration' ? 10 : 25;
    D1.idx = 0;
    D1.gaps = [];
    D1.premature = 0;
    D1.wrongChords = 0;
    D1.startedAtEpoch = 0;
    D1.active = true;
    d1NextRep();
  }

  function d1NextRep() {
    clearTimeout(D1.autoTimer);
    if (D1.idx >= D1.total) {
      D1.active = false;
      const endedAt = Date.now();
      const med = median(D1.gaps);
      const fastPct = D1.gaps.length ? Math.round((100 * D1.gaps.filter((x) => x < 160).length) / D1.gaps.length) : 0;
      const ok = Number.isFinite(med)
        && med < DRILL_TARGETS.d1MaxMedGapMs
        && D1.premature <= DRILL_TARGETS.d1MaxPremature
        && D1.wrongChords <= DRILL_TARGETS.d1MaxWrong;
      const fb = q('#gnx-d1-feedback');
      fb.className = 'gnx-feedback ' + (ok ? 'good' : 'warn');
      fb.innerHTML = `<strong>Sprint complete.</strong> Median flag-to-chord: <strong>${fmtMs(med)}</strong> (baseline 212 ms, target &lt;${DRILL_TARGETS.d1MaxMedGapMs} ms) &middot; &lt;160 ms rate: <strong>${fastPct}%</strong> &middot; Premature chords: <strong>${D1.premature}</strong> &middot; Wrong-flag chords: <strong>${D1.wrongChords}</strong>.`;
      saveEvent({
        activityId: 'drill-1-pipeline',
        kind: 'run',
        startedAt: D1.startedAtEpoch || endedAt,
        endedAt,
        status: ok ? 'target-met' : 'in-progress',
        metrics: {
          medianGapMs: Number.isFinite(med) ? Math.round(med * 10) / 10 : null,
          pctUnder160: fastPct,
          prematureChords: D1.premature,
          wrongFlagChords: D1.wrongChords,
          reps: D1.total,
        },
        tags: ['drill-1', 'mode:' + D1.mode, 'tile:' + getTilePx() + 'px'],
        detail: { mode: D1.mode, tilePx: getTilePx(), gapCount: D1.gaps.length },
      });
      d1RenderStats();
      return;
    }
    const rep = d1MakeRep(D1.mode);
    D1.mines = rep.mines;
    D1.adj = rep.adj;
    D1.rev = rep.rev;
    D1.flg = rep.flg;
    D1.k = rep.k;
    D1.lastFlagAt = 0;
    D1.done = false;
    q('#gnx-d1-cur-target').textContent = `Center: ${D1.k} mine${D1.k > 1 ? 's' : ''}`;
    d1RenderBoard();
    d1RenderStats();
  }

  function d1RenderStats() {
    q('#gnx-d1-prog').textContent = `${D1.idx} / ${D1.total}`;
    const last = D1.gaps.length ? D1.gaps[D1.gaps.length - 1] : NaN;
    const med = median(D1.gaps);
    const elLast = q('#gnx-d1-last-gap');
    elLast.textContent = fmtMs(last);
    elLast.className = 'gnx-stat-val ' + (Number.isFinite(last) ? (last < 155 ? 'gnx-good' : (last < 195 ? '' : 'gnx-warn')) : '');
    const elMed = q('#gnx-d1-med-gap');
    elMed.textContent = fmtMs(med);
    elMed.className = 'gnx-stat-val ' + (Number.isFinite(med) ? (med < 160 ? 'gnx-good' : (med < 195 ? '' : 'gnx-warn')) : '');
    const elPrem = q('#gnx-d1-premature');
    elPrem.textContent = String(D1.premature);
    elPrem.className = 'gnx-stat-val ' + (D1.premature === 0 ? 'gnx-good' : 'gnx-bad');
    const elWrong = q('#gnx-d1-wrong');
    elWrong.textContent = String(D1.wrongChords);
    elWrong.className = 'gnx-stat-val ' + (D1.wrongChords === 0 ? 'gnx-good' : 'gnx-bad');
    const fp = D1.gaps.length ? Math.round((100 * D1.gaps.filter((x) => x < 160).length) / D1.gaps.length) : NaN;
    q('#gnx-d1-fast-pct').textContent = Number.isFinite(fp) ? `${fp}%` : '\u2014';
    d1RenderSpark();
  }

  function d1RenderSpark() {
    const wrap = q('#gnx-d1-spark');
    if (!D1.gaps.length) { wrap.innerHTML = ''; return; }
    const W = 680;
    const H = 76;
    const pad = 28;
    const maxV = Math.max(260, ...D1.gaps);
    const yOf = (v) => H - 14 - ((v / maxV) * (H - 22));
    const y212 = yOf(212);
    const y155 = yOf(155);
    const step = (W - pad - 12) / Math.max(1, D1.total - 1);
    const pts = D1.gaps.map((v, i) => `${(pad + i * step).toFixed(1)},${yOf(v).toFixed(1)}`).join(' ');
    const dots = D1.gaps.map((v, i) => {
      const col = v < 155 ? '#15803d' : (v < 195 ? '#1d4ed8' : '#b45309');
      return `<circle cx="${(pad + i * step).toFixed(1)}" cy="${yOf(v).toFixed(1)}" r="3.5" fill="${col}"/>`;
    }).join('');
    wrap.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" style="background:#fff;border:1px solid #d5dce6;border-radius:6px;">
      <line x1="${pad}" y1="${y212.toFixed(1)}" x2="${W - 8}" y2="${y212.toFixed(1)}" stroke="#dc2626" stroke-dasharray="4 3" stroke-width="1"/>
      <text x="4" y="${(y212 + 3).toFixed(1)}" font-size="9" fill="#b91c1c">212</text>
      <line x1="${pad}" y1="${y155.toFixed(1)}" x2="${W - 8}" y2="${y155.toFixed(1)}" stroke="#16a34a" stroke-dasharray="3 3" stroke-width="1"/>
      <text x="4" y="${(y155 + 3).toFixed(1)}" font-size="9" fill="#15803d">155</text>
      <polyline points="${pts}" fill="none" stroke="#64748b" stroke-width="1.5"/>
      ${dots}
    </svg>`;
  }

  function d1RenderBoard(flashIdx = -1, showMines = false) {
    releaseInput('d1');
    const stage = q('#gnx-d1-stage');
    const grid = document.createElement('div');
    grid.className = 'board-grid gnx-grid';
    grid.style.setProperty('--board-width', String(D1.w));
    boardUI.applyLook(grid, boardPrefs);
    const cellEls = [];
    for (let i = 0; i < D1.w * D1.h; i++) {
      const el = document.createElement('div');
      el.dataset.index = String(i);
      const extras = [];
      if (D1.mode === 'calibration' && !D1.rev[i] && D1.mines[i]) extras.push('cue-mine');
      if (D1.rev[i] && i === D1.center) extras.push('chordable', 'hl-anchor');
      if (i === flashIdx) extras.push('hl-noop');
      let square;
      if (showMines && D1.mines[i] && !D1.flg[i]) {
        square = { kind: 'mine' };
      } else if (showMines && !D1.mines[i] && D1.flg[i]) {
        square = { kind: 'wrong-flag' };
      } else if (D1.rev[i]) {
        square = { kind: 'open', adjacent: D1.adj[i] };
      } else if (D1.flg[i]) {
        square = { kind: 'flag' };
      } else {
        square = { kind: 'covered' };
      }
      boardUI.paintCell(el, square, boardPrefs, { extraClass: extras.join(' ') });
      grid.appendChild(el);
      cellEls.push(el);
    }
    stage.innerHTML = '';
    stage.appendChild(grid);

    const handleChord = (i) => {
      if (i !== D1.center) return;
      if (D1.startedAtEpoch === 0) D1.startedAtEpoch = Date.now();
      const now = performance.now();
      const nbrs = neighbors(D1.center, D1.w, D1.h);
      const fCnt = nbrs.filter((nb) => D1.flg[nb]).length;
      if (fCnt < D1.k) {
        D1.premature++;
        const fb = q('#gnx-d1-feedback');
        fb.className = 'gnx-feedback bad';
        fb.innerHTML = `<strong>Premature chord (chord-short-of-flags):</strong> center is <strong>${D1.k}</strong> with <strong>${fCnt}</strong> flag(s) placed.`;
        d1RenderBoard(D1.center);
        d1RenderStats();
        return;
      }
      if (fCnt > D1.k) return;
      const wrong = nbrs.some((nb) => D1.flg[nb] && !D1.mines[nb]);
      if (wrong) {
        D1.wrongChords++;
        D1.done = true;
        const fb = q('#gnx-d1-feedback');
        fb.className = 'gnx-feedback bad';
        fb.innerHTML = '<strong>Wrong-flag chord:</strong> true mines revealed; next rep in 1.1 s.';
        d1RenderBoard(D1.center, true);
        d1RenderStats();
        D1.idx++;
        D1.autoTimer = setTimeout(d1NextRep, 1100);
        return;
      }
      const gap = D1.lastFlagAt ? (now - D1.lastFlagAt) : NaN;
      if (Number.isFinite(gap) && gap > 10 && gap < 3000) D1.gaps.push(gap);
      for (const nb of nbrs) if (!D1.flg[nb]) D1.rev[nb] = true;
      D1.done = true;
      D1.idx++;
      const fb = q('#gnx-d1-feedback');
      if (gap < 155) {
        fb.className = 'gnx-feedback good';
        fb.innerHTML = `<strong>Open-loop chord: ${Math.round(gap)} ms</strong> (&minus;${Math.round(212 - gap)} ms vs 212 ms baseline).`;
      } else if (gap < 195) {
        fb.className = 'gnx-feedback';
        fb.innerHTML = `<strong>${Math.round(gap)} ms</strong> (faster than 212 ms baseline; target &lt;155 ms).`;
      } else {
        fb.className = 'gnx-feedback warn';
        fb.innerHTML = `<strong>${Math.round(gap)} ms</strong> (closed-loop wait; target &lt;155 ms).`;
      }
      d1RenderBoard();
      d1RenderStats();
      D1.autoTimer = setTimeout(d1NextRep, 340);
    };

    drillInputs.d1 = boardUI.bindInput(grid, cellEls, {
      getControls,
      isActive: () => D1.active && !D1.done,
      getCell: (i) => ({ revealed: D1.rev[i], flagged: D1.flg[i], exploded: false, adjacent: D1.adj[i] }),
      neighbors: (i) => neighbors(i, D1.w, D1.h),
      onFlag: (i) => {
        if (D1.rev[i]) return;
        if (D1.startedAtEpoch === 0) D1.startedAtEpoch = Date.now();
        D1.flg[i] = !D1.flg[i];
        if (D1.flg[i]) D1.lastFlagAt = performance.now();
        d1RenderBoard();
      },
      onChord: handleChord,
    });
  }

  q('#gnx-d1-start').addEventListener('click', d1StartSprint);
  q('#gnx-d1-mode').addEventListener('change', d1StartSprint);

  // =========================================================================
  // DRILL 2: 72 CSP-VERIFIED REAL MISSED 1-1 / 1-2 FLASHCARDS
  // =========================================================================
  const D2 = {
    deck: [], idx: 0, startAt: 0, deckStartedAtEpoch: 0, answered: false,
    hits: 0, tries: 0, rts: [], redRts: [], rawRts: [],
    tempFlags: new Set(), autoTimer: null,
  };

  function d2InitFilters() {
    const fcs = DATA.flashcards;
    const nAll = fcs.length;
    const nRed = fcs.filter((c) => c.reduced).length;
    const n11 = fcs.filter((c) => c.kind === '1-1').length;
    const n12 = fcs.filter((c) => c.kind === '1-2').length;
    const n22 = fcs.filter((c) => c.kind === '2-2').length;
    const sel = q('#gnx-d2-filter');
    sel.innerHTML = `
      <option value="all">All patterns (${nAll})</option>
      <option value="reduced">Flag-reduced only (${nRed})</option>
      <option value="1-1">1-1 subsets (${n11})</option>
      <option value="1-2">1-2 differences (${n12})</option>
      <option value="2-2">2-2 subsets (${n22})</option>
    `;
    sel.addEventListener('change', d2StartDeck);
  }

  function d2StartDeck() {
    clearTimeout(D2.autoTimer);
    const flt = q('#gnx-d2-filter').value;
    const lim = parseInt(q('#gnx-d2-count').value, 10);
    let pool = DATA.flashcards.slice();
    if (flt === 'reduced') pool = pool.filter((c) => c.reduced);
    else if (flt !== 'all') pool = pool.filter((c) => c.kind === flt);
    D2.deck = shuffle(pool).slice(0, lim);
    D2.idx = 0;
    D2.hits = 0;
    D2.tries = 0;
    D2.rts = [];
    D2.redRts = [];
    D2.rawRts = [];
    D2.deckStartedAtEpoch = 0;
    d2LoadCard();
  }

  function d2LoadCard() {
    clearTimeout(D2.autoTimer);
    if (D2.idx >= D2.deck.length) {
      const endedAt = Date.now();
      const acc = D2.tries ? Math.round((100 * D2.hits) / D2.tries) : 0;
      const med = median(D2.rts);
      const redMed = median(D2.redRts);
      const rawMed = median(D2.rawRts);
      const ok = acc >= DRILL_TARGETS.d2MinAccPct && Number.isFinite(med) && med < DRILL_TARGETS.d2MaxMedRtMs;
      const fb = q('#gnx-d2-feedback');
      fb.className = 'gnx-feedback ' + (ok ? 'good' : 'warn');
      fb.innerHTML = `<strong>Deck complete.</strong> Accuracy: <strong>${acc}%</strong> (${D2.hits}/${D2.tries}, target &ge;${DRILL_TARGETS.d2MinAccPct}%) &middot; Median RT: <strong>${fmtMs(med)}</strong> (target &lt;${DRILL_TARGETS.d2MaxMedRtMs} ms; Flag-reduced: ${fmtMs(redMed)} &middot; Raw: ${fmtMs(rawMed)}).`;
      const filterName = q('#gnx-d2-filter').value;
      saveEvent({
        activityId: 'drill-2-flashcards',
        kind: 'run',
        startedAt: D2.deckStartedAtEpoch || endedAt,
        endedAt,
        status: ok ? 'target-met' : 'in-progress',
        metrics: {
          accuracyPct: acc,
          hits: D2.hits,
          cards: D2.tries,
          medianRtMs: Number.isFinite(med) ? Math.round(med) : null,
          reducedRtMs: Number.isFinite(redMed) ? Math.round(redMed) : null,
          rawRtMs: Number.isFinite(rawMed) ? Math.round(rawMed) : null,
        },
        tags: ['drill-2', 'filter:' + filterName, 'tile:' + getTilePx() + 'px'],
        detail: { filter: filterName, deckSize: D2.deck.length, tilePx: getTilePx() },
      });
      d2RenderStats();
      return;
    }
    D2.answered = false;
    D2.tempFlags = new Set();
    D2.startAt = getActiveTab() === 'drill2' ? performance.now() : 0;
    const card = D2.deck[D2.idx];
    q('#gnx-d2-meta').textContent = `${card.date} \u00b7 ${card.reduced ? 'Flag-reduced' : 'Raw'} ${card.kind} (${card.outcome})`;
    const fb = q('#gnx-d2-feedback');
    fb.className = 'gnx-feedback';
    fb.textContent = 'Left-click any provably safe covered cell (right-click optionally marks mines).';
    d2RenderCard();
    d2RenderStats();
  }

  function d2RenderStats() {
    q('#gnx-d2-prog').textContent = `${Math.min(D2.idx + (D2.answered ? 1 : 0), D2.deck.length)} / ${D2.deck.length}`;
    const acc = D2.tries ? Math.round((100 * D2.hits) / D2.tries) : NaN;
    const accEl = q('#gnx-d2-acc');
    accEl.textContent = Number.isFinite(acc) ? `${acc}%` : '\u2014';
    accEl.className = 'gnx-stat-val ' + (Number.isFinite(acc) ? (acc >= 90 ? 'gnx-good' : (acc >= 75 ? '' : 'gnx-bad')) : '');
    q('#gnx-d2-med-rt').textContent = fmtMs(median(D2.rts));
    q('#gnx-d2-red-rt').textContent = fmtMs(median(D2.redRts));
    q('#gnx-d2-raw-rt').textContent = fmtMs(median(D2.rawRts));
  }

  function d2RenderCard(clickedIdx = -1) {
    releaseInput('d2');
    const card = D2.deck[D2.idx];
    if (!card) return;
    const stage = q('#gnx-d2-stage');
    const grid = document.createElement('div');
    grid.className = 'board-grid gnx-grid crop-edges'
      + (card.edges.top ? ' edge-top' : '')
      + (card.edges.bottom ? ' edge-bottom' : '')
      + (card.edges.left ? ' edge-left' : '')
      + (card.edges.right ? ' edge-right' : '');
    grid.style.setProperty('--board-width', String(card.w));
    boardUI.applyLook(grid, boardPrefs);

    const safeSet = new Set(card.safes);
    const anchorSet = new Set(card.anchors);
    const cellEls = [];
    for (let i = 0; i < card.cells.length; i++) {
      const ch = card.cells[i];
      const el = document.createElement('div');
      el.dataset.index = String(i);
      const extras = [];
      if (D2.answered) {
        if (safeSet.has(i)) extras.push('hl-safe');
        if (anchorSet.has(i)) extras.push('hl-anchor');
        if (i === card.playerClick) extras.push('hl-hist');
      }
      if (ch === 'X') {
        el.className = 'cell masked' + (extras.length ? ' ' + extras.join(' ') : '');
        el.textContent = '\u00b7';
      } else if (D2.answered && i === clickedIdx && !safeSet.has(i)) {
        boardUI.paintCell(el, { kind: 'mine-hit' }, boardPrefs, { extraClass: extras.join(' ') });
      } else if (ch === '.') {
        boardUI.paintCell(el, { kind: D2.tempFlags.has(i) ? 'flag' : 'covered' }, boardPrefs, { extraClass: extras.join(' ') });
      } else if (ch === 'F') {
        boardUI.paintCell(el, { kind: 'flag' }, boardPrefs, { extraClass: extras.join(' ') });
      } else {
        boardUI.paintCell(el, { kind: 'open', adjacent: Number(ch) }, boardPrefs, { extraClass: extras.join(' ') });
      }
      grid.appendChild(el);
      cellEls.push(el);
    }
    stage.innerHTML = '';
    stage.appendChild(grid);

    drillInputs.d2 = boardUI.bindInput(grid, cellEls, {
      getControls,
      isActive: () => !D2.answered,
      getCell: (i) => {
        const ch = card.cells[i];
        return {
          revealed: ch !== '.' && ch !== 'F' && ch !== 'X',
          flagged: ch === 'F' || D2.tempFlags.has(i),
          exploded: ch === 'X',
          adjacent: ch >= '0' && ch <= '8' ? Number(ch) : 0,
        };
      },
      neighbors: (i) => neighbors(i, card.w, card.h),
      onFlag: (i) => {
        if (card.cells[i] !== '.') return;
        if (D2.tempFlags.has(i)) D2.tempFlags.delete(i);
        else D2.tempFlags.add(i);
        d2RenderCard();
      },
      onOpen: (i) => {
        if (card.cells[i] !== '.') return;
        if (D2.deckStartedAtEpoch === 0) D2.deckStartedAtEpoch = Date.now();
        const rt = D2.startAt > 0 ? (performance.now() - D2.startAt) : 0;
        D2.answered = true;
        D2.tries++;
        const ok = safeSet.has(i);
        if (ok) {
          D2.hits++;
          D2.rts.push(rt);
          (card.reduced ? D2.redRts : D2.rawRts).push(rt);
        }
        const fb = q('#gnx-d2-feedback');
        fb.className = 'gnx-feedback ' + (ok ? 'good' : 'bad');
        fb.innerHTML = `<strong>${ok ? `Correct in ${Math.round(rt)} ms.` : `Miss (${Math.round(rt)} ms).`}</strong> ${card.explanation} <span class="gnx-sub">[Amber ring = ${card.date} ${card.mistake}]</span>`;
        d2RenderCard(i);
        d2RenderStats();
        if (ok) {
          D2.autoTimer = setTimeout(() => { D2.idx++; d2LoadCard(); }, 1050);
        }
      },
    });
  }

  q('#gnx-d2-start').addEventListener('click', d2StartDeck);
  q('#gnx-d2-next').addEventListener('click', () => { if (D2.idx < D2.deck.length) { D2.idx++; d2LoadCard(); } });

  // =========================================================================
  // DRILL 3: 30 REAL SOLVABLE EXPERT ENDGAMES
  // =========================================================================
  const D3 = {
    egIdx: 0, W: 30, H: 16,
    mines: [], adj: [], rev: [], flg: [], initFlg: [],
    started: false, ended: false, startAt: 0, startedAtEpoch: 0, timerInt: null,
    bcc: 0, noOps: 0, noOpReasons: {}, flagsAdded: 0, flagsRemoved: 0, chords: 0,
    flagUsedInChord: new Set(), deadFlagsPlaced: 0, oneForOneChords: 0,
    flagTimestamps: new Map(), lastFlagAt: 0, fcGaps: [],
    mousePathPx: 0, lastMouse: null, cellsDom: [],
  };

  function d3InitSelector() {
    const sel = q('#gnx-d3-select');
    sel.innerHTML = DATA.endgames.map((eg, i) =>
      `<option value="${i}">#${eg.id} (${eg.date}, ${eg.progressPct}% done &middot; ${eg.safeRem} safe &middot; Par ${eg.parClicks} clk)</option>`
    ).join('');
    sel.addEventListener('change', () => d3Load(parseInt(sel.value, 10)));
    q('#gnx-d3-stage').onmousemove = (e) => {
      if (!D3.started || D3.ended) return;
      if (D3.lastMouse) D3.mousePathPx += Math.hypot(e.clientX - D3.lastMouse.x, e.clientY - D3.lastMouse.y);
      D3.lastMouse = { x: e.clientX, y: e.clientY };
    };
  }

  function d3StartClock() {
    if (D3.started) return;
    D3.started = true;
    D3.startAt = performance.now();
    D3.startedAtEpoch = Date.now();
    D3.timerInt = setInterval(d3UpdateHud, 80);
  }

  function d3RecordNoOp(reason) {
    D3.noOps++;
    D3.noOpReasons[reason] = (D3.noOpReasons[reason] || 0) + 1;
  }

  function d3HandleFlag(i) {
    if (D3.ended) return;
    d3StartClock();
    const now = performance.now();
    if (D3.rev[i]) { d3RecordNoOp('flagged-revealed'); d3UpdateHud(); return; }
    if (!D3.flg[i]) {
      D3.flg[i] = true;
      D3.bcc++;
      D3.flagsAdded++;
      D3.lastFlagAt = now;
      D3.flagTimestamps.set(i, now);
      const nbrs = neighbors(i, D3.W, D3.H);
      let hasRevNbr = false;
      let maxOtherUnrev = 0;
      for (const nb of nbrs) {
        if (D3.rev[nb] && D3.adj[nb] > 0) {
          hasRevNbr = true;
          const otherU = neighbors(nb, D3.W, D3.H).filter((x) => x !== i && !D3.rev[x] && !D3.flg[x]).length;
          if (otherU > maxOtherUnrev) maxOtherUnrev = otherU;
        }
      }
      if (hasRevNbr && maxOtherUnrev === 0) D3.deadFlagsPlaced++;
    } else {
      D3.flg[i] = false;
      D3.bcc++;
      D3.flagsRemoved++;
    }
    d3SyncBoard();
    d3UpdateHud();
  }

  function d3HandleOpen(i) {
    if (D3.ended) return;
    d3StartClock();
    if (D3.flg[i]) { d3RecordNoOp('left-clicked-flag'); d3UpdateHud(); return; }
    if (!D3.rev[i]) {
      D3.bcc++;
      d3Reveal(i);
      if (!D3.ended) { d3SyncBoard(); d3UpdateHud(); }
    }
  }

  function d3HandleChord(i) {
    if (D3.ended) return;
    d3StartClock();
    const now = performance.now();
    if (!D3.rev[i] || D3.adj[i] <= 0) { d3RecordNoOp('chord-nothing'); d3UpdateHud(); return; }
    const nbrs = neighbors(i, D3.W, D3.H);
    const flgNb = nbrs.filter((nb) => D3.flg[nb]);
    const covNb = nbrs.filter((nb) => !D3.rev[nb] && !D3.flg[nb]);
    if (covNb.length === 0) { d3RecordNoOp('chord-nothing'); d3UpdateHud(); return; }
    if (flgNb.length < D3.adj[i]) { d3RecordNoOp('chord-short-of-flags'); d3UpdateHud(); return; }
    if (flgNb.length > D3.adj[i]) { d3RecordNoOp('chord-too-many'); d3UpdateHud(); return; }
    D3.bcc++;
    D3.chords++;
    const newFlagsUsedHere = flgNb.filter((f) => !D3.initFlg[f] && !D3.flagUsedInChord.has(f));
    for (const f of flgNb) D3.flagUsedInChord.add(f);
    if (newFlagsUsedHere.length >= 1 && covNb.length === 1) D3.oneForOneChords++;
    if (D3.lastFlagAt && now - D3.lastFlagAt < 1200 && flgNb.some((f) => D3.flagTimestamps.get(f) === D3.lastFlagAt)) {
      D3.fcGaps.push(now - D3.lastFlagAt);
    }
    for (const nb of covNb) {
      if (D3.ended) break;
      d3Reveal(nb);
    }
    if (!D3.ended) { d3SyncBoard(); d3UpdateHud(); }
  }

  function d3BuildDom() {
    releaseInput('d3');
    const stage = q('#gnx-d3-stage');
    const grid = document.createElement('div');
    grid.className = 'board-grid gnx-grid';
    grid.style.setProperty('--board-width', String(D3.W));
    boardUI.applyLook(grid, boardPrefs);
    D3.cellsDom = [];
    for (let i = 0; i < D3.W * D3.H; i++) {
      const el = document.createElement('div');
      el.className = 'cell hidden';
      el.dataset.index = String(i);
      grid.appendChild(el);
      D3.cellsDom.push(el);
    }
    stage.innerHTML = '';
    stage.appendChild(grid);
    drillInputs.d3 = boardUI.bindInput(grid, D3.cellsDom, {
      getControls,
      isActive: () => !D3.ended,
      getCell: (i) => ({ revealed: D3.rev[i], flagged: D3.flg[i], exploded: false, adjacent: D3.adj[i] }),
      neighbors: (i) => neighbors(i, D3.W, D3.H),
      onFlag: d3HandleFlag,
      onOpen: d3HandleOpen,
      onChord: d3HandleChord,
    });
  }

  function d3SyncBoard(boomIdx = -1, unusedSet = new Set()) {
    if (D3.cellsDom.length !== D3.W * D3.H) d3BuildDom();
    for (let i = 0; i < D3.W * D3.H; i++) {
      const el = D3.cellsDom[i];
      const extras = [];
      if (D3.rev[i] && D3.adj[i] > 0) extras.push('chordable');
      if (unusedSet.has(i)) extras.push('hl-unused');
      let square;
      if (i === boomIdx) square = { kind: 'mine-hit' };
      else if (D3.ended && boomIdx >= 0 && D3.mines[i] && !D3.flg[i]) square = { kind: 'mine' };
      else if (D3.ended && boomIdx >= 0 && !D3.mines[i] && D3.flg[i]) square = { kind: 'wrong-flag' };
      else if (D3.rev[i]) square = { kind: 'open', adjacent: D3.adj[i] };
      else if (D3.flg[i]) square = { kind: 'flag' };
      else square = { kind: 'covered' };
      boardUI.paintCell(el, square, boardPrefs, { extraClass: extras.join(' ') });
    }
    if (drillInputs.d3) drillInputs.d3.refreshHover();
  }

  function d3Load(index) {
    clearInterval(D3.timerInt);
    D3.egIdx = ((index % DATA.endgames.length) + DATA.endgames.length) % DATA.endgames.length;
    q('#gnx-d3-select').value = String(D3.egIdx);
    const eg = DATA.endgames[D3.egIdx];
    const N = D3.W * D3.H;
    D3.mines = Array.from(eg.mines, (ch) => ch === '1');
    D3.adj = computeAdj(D3.mines, D3.W, D3.H);
    D3.rev = new Array(N).fill(false);
    D3.flg = new Array(N).fill(false);
    D3.initFlg = new Array(N).fill(false);
    for (let i = 0; i < N; i++) {
      const ch = eg.initCells[i];
      if (ch === 'F') { D3.flg[i] = true; D3.initFlg[i] = true; }
      else if (ch >= '0' && ch <= '8') D3.rev[i] = true;
    }
    D3.started = false;
    D3.ended = false;
    D3.startAt = 0;
    D3.startedAtEpoch = 0;
    D3.bcc = 0;
    D3.noOps = 0;
    D3.noOpReasons = {};
    D3.flagsAdded = 0;
    D3.flagsRemoved = 0;
    D3.chords = 0;
    D3.flagUsedInChord = new Set();
    D3.deadFlagsPlaced = 0;
    D3.oneForOneChords = 0;
    D3.flagTimestamps = new Map();
    D3.lastFlagAt = 0;
    D3.fcGaps = [];
    D3.mousePathPx = 0;
    D3.lastMouse = null;

    q('#gnx-d3-par-sub').textContent = `Par: ${eg.parClicks} clk (3BV=${eg.remBv3})`;
    const fb = q('#gnx-d3-feedback');
    fb.className = 'gnx-feedback';
    fb.textContent = `Endgame #${eg.id} (${eg.date}, originally ${eg.origOutcome} in ${eg.origTimeS}s): ${eg.safeRem} remaining safe cells, 100% solvable without guessing.`;
    d3SyncBoard();
    d3UpdateHud();
  }

  function d3Reveal(idx) {
    if (D3.rev[idx] || D3.flg[idx]) return false;
    if (D3.mines[idx]) {
      d3Finish(false, idx);
      return true;
    }
    const qCells = [idx];
    while (qCells.length) {
      const cur = qCells.pop();
      if (D3.rev[cur] || D3.flg[cur]) continue;
      D3.rev[cur] = true;
      if (D3.adj[cur] === 0) {
        for (const nb of neighbors(cur, D3.W, D3.H)) {
          if (!D3.rev[nb] && !D3.flg[nb] && !D3.mines[nb]) qCells.push(nb);
        }
      }
    }
    let rem = 0;
    for (let i = 0; i < D3.W * D3.H; i++) if (!D3.mines[i] && !D3.rev[i]) rem++;
    if (rem === 0) d3Finish(true, -1);
    return true;
  }

  function d3Finish(won, boomIdx) {
    D3.ended = true;
    clearInterval(D3.timerInt);
    const endedAt = Date.now();
    const eg = DATA.endgames[D3.egIdx];
    const dtMs = D3.started ? Math.max(50, performance.now() - D3.startAt) : 50;
    const dtS = dtMs / 1000;
    const totClk = D3.bcc + D3.noOps;
    const bv3s = eg.remBv3 / dtS;
    const ioe = totClk > 0 ? eg.remBv3 / totClk : 0;
    const unusedNewFlags = [];
    for (let i = 0; i < D3.W * D3.H; i++) {
      if (D3.flg[i] && !D3.initFlg[i] && D3.mines[i] && !D3.flagUsedInChord.has(i)) {
        unusedNewFlags.push(i);
      }
    }
    const medFc = median(D3.fcGaps);
    const pxClk = totClk > 0 ? Math.round(D3.mousePathPx / totClk) : 0;
    const clean = won
      && unusedNewFlags.length <= DRILL_TARGETS.d3MaxUnusedFlags
      && D3.noOps <= DRILL_TARGETS.d3MaxNoOps
      && totClk <= Math.round(eg.parClicks * DRILL_TARGETS.d3MaxParRatio);
    const fb = q('#gnx-d3-feedback');
    if (won) {
      fb.className = 'gnx-feedback ' + (clean ? 'good' : 'warn');
      const noopDetail = Object.entries(D3.noOpReasons).map(([k, v]) => `${k}:${v}`).join(', ') || 'none';
      fb.innerHTML = `<strong>Cleared in ${dtS.toFixed(2)} s (${bv3s.toFixed(2)} 3BV/s).</strong> Clicks: <strong>${totClk}</strong> vs Par <strong>${eg.parClicks}</strong> (IOE ${ioe.toFixed(2)}) &middot; Unused new flags: <strong>${unusedNewFlags.length}</strong> (amber) &middot; Dead flags: <strong>${D3.deadFlagsPlaced}</strong> &middot; 1-for-1 flag+chords: <strong>${D3.oneForOneChords}</strong> &middot; No-ops: <strong>${D3.noOps}</strong> (${noopDetail}) &middot; Flag-chord gap: <strong>${fmtMs(medFc)}</strong> &middot; ${pxClk} px/clk.`;
    } else {
      fb.className = 'gnx-feedback bad';
      fb.innerHTML = `<strong>Mine hit at ${dtS.toFixed(2)} s.</strong> Endgame #${eg.id} is 100% solvable; Space replays it.`;
    }
    saveEvent({
      activityId: 'drill-3-endgame',
      kind: 'run',
      startedAt: D3.startedAtEpoch || endedAt,
      endedAt,
      status: won ? (clean ? 'target-met' : 'in-progress') : 'needs-work',
      metrics: {
        won: won ? 1 : 0,
        timeMs: Math.round(dtMs),
        bv3PerSec: Math.round(bv3s * 100) / 100,
        clicks: totClk,
        parClicks: eg.parClicks,
        ioe: Math.round(ioe * 1000) / 1000,
        unusedFlags: unusedNewFlags.length,
        deadFlags: D3.deadFlagsPlaced,
        oneForOneChords: D3.oneForOneChords,
        noOps: D3.noOps,
        flagChordGapMs: Number.isFinite(medFc) ? Math.round(medFc) : null,
        pxPerClick: pxClk,
      },
      tags: ['drill-3', won ? 'outcome:win' : 'outcome:loss', 'endgame:' + eg.id, 'tile:' + getTilePx() + 'px'],
      detail: { endgameId: eg.id, date: eg.date, noOpReasons: D3.noOpReasons, tilePx: getTilePx() },
    });
    d3SyncBoard(boomIdx, new Set(unusedNewFlags));
    d3UpdateHud(unusedNewFlags.length);
  }

  function d3UpdateHud(unusedCount = null) {
    const eg = DATA.endgames[D3.egIdx];
    let safeRem = 0;
    for (let i = 0; i < D3.W * D3.H; i++) if (!D3.mines[i] && !D3.rev[i]) safeRem++;
    const dtS = D3.started ? (performance.now() - D3.startAt) / 1000 : 0;
    const tot = D3.bcc + D3.noOps;
    q('#gnx-d3-safe-left').textContent = String(safeRem);
    q('#gnx-d3-time').textContent = `${dtS.toFixed(2)}s`;
    q('#gnx-d3-bv3s').textContent = dtS > 0.2 ? `3BV/s: ${(eg.remBv3 / dtS).toFixed(2)}` : '3BV/s: \u2014';
    q('#gnx-d3-clicks').textContent = `${tot} / ${eg.parClicks}`;
    q('#gnx-d3-ioe').textContent = tot > 0 ? `IOE: ${(eg.remBv3 / tot).toFixed(2)}` : 'IOE: \u2014';
    let unu = unusedCount;
    if (unu === null) {
      unu = 0;
      for (let i = 0; i < D3.W * D3.H; i++) {
        if (D3.flg[i] && !D3.initFlg[i] && !D3.flagUsedInChord.has(i)) unu++;
      }
    }
    q('#gnx-d3-unused').textContent = `${unu} / ${D3.deadFlagsPlaced}`;
    q('#gnx-d3-one-for-one').textContent = String(D3.oneForOneChords);
    q('#gnx-d3-noops').textContent = String(D3.noOps);
    q('#gnx-d3-fc-gap').textContent = `Flag-chord: ${fmtMs(median(D3.fcGaps))}`;
  }

  q('#gnx-d3-replay').addEventListener('click', () => d3Load(D3.egIdx));
  q('#gnx-d3-next').addEventListener('click', () => d3Load(D3.egIdx + 1));

  // =========================================================================
  // DRILL 4: OPENING CORNER-JUMP & SWEEP-TO-ZERO DISCIPLINE
  // =========================================================================
  const D4 = {
    sub: 'opening',
    openDeck: [], openIdx: 0, openComplied: 0, openTraps: 0, openNonCorner: 0, openDied: 0, openJumpRts: [],
    openSprintStartedAt: 0, openFirstAt: 0, openClicks: 0, openRev: [], openMines: [], openAdj: [], openDone: false, openTimer: null,
    swW: 18, swH: 12, swMines: [], swAdj: [], swRev: [], swFlg: [],
    swStarted: false, swEnded: false, swStartAt: 0, swStartedAtEpoch: 0, swClicks: 0, swAreaJumps: 0, swLastCell: -1,
    swPathPx: 0, swTrail: [], swLastMouse: null, swCellsDom: [], swGridEl: null,
  };

  function d4Start() {
    clearTimeout(D4.openTimer);
    D4.sub = q('#gnx-d4-submode').value;
    if (D4.sub === 'opening') {
      q('#gnx-d4-rules').innerHTML = '<strong>Opening rule:</strong> Start at top-left <code>(0,0)</code>. When it is non-zero, move directly to another corner <code>(0,29)</code>, <code>(15,0)</code>, or <code>(15,29)</code> (20.4% mine risk + 50% zero-opening odds) instead of adjacent <code>(1,0)</code> (43.5% historic risk).';
      D4.openDeck = shuffle(DATA.openings).slice(0, 20);
      D4.openIdx = 0;
      D4.openComplied = 0;
      D4.openTraps = 0;
      D4.openNonCorner = 0;
      D4.openDied = 0;
      D4.openJumpRts = [];
      D4.openSprintStartedAt = 0;
      d4LoadOpening();
    } else {
      q('#gnx-d4-rules').innerHTML = '<strong>Sweep rule:</strong> Clear each active local frontier completely before moving elsewhere. At forks, take the nearest unfinished area. The recorded cursor trail overlays the board on completion.';
      d4LoadSweep();
    }
  }

  function d4LoadOpening() {
    clearTimeout(D4.openTimer);
    if (D4.openIdx >= D4.openDeck.length) {
      const endedAt = Date.now();
      const nz = D4.openComplied + D4.openTraps + D4.openNonCorner;
      const comp = nz ? Math.round((100 * D4.openComplied) / nz) : 100;
      const medRt = median(D4.openJumpRts);
      const ok = comp >= DRILL_TARGETS.d4aMinCompliancePct && D4.openTraps === 0 && D4.openNonCorner === 0;
      const fb = q('#gnx-d4-feedback');
      fb.className = 'gnx-feedback ' + (ok ? 'good' : 'warn');
      fb.innerHTML = `<strong>Opening sprint complete (20 real boards).</strong> Corner-jump compliance: <strong>${comp}%</strong> (Adjacent traps: <strong>${D4.openTraps}</strong>, Non-corner clicks: <strong>${D4.openNonCorner}</strong>) &middot; Median jump RT: <strong>${fmtMs(medRt)}</strong> &middot; Opening deaths: ${D4.openDied}/20.`;
      saveEvent({
        activityId: 'drill-4a-opening',
        kind: 'run',
        startedAt: D4.openSprintStartedAt || endedAt,
        endedAt,
        status: ok ? 'target-met' : 'in-progress',
        metrics: {
          compliancePct: comp,
          trapClicks: D4.openTraps,
          nonCornerClicks: D4.openNonCorner,
          jumpRtMs: Number.isFinite(medRt) ? Math.round(medRt) : null,
          openingDeaths: D4.openDied,
          boards: D4.openDeck.length,
        },
        tags: ['drill-4a', 'tile:' + getTilePx() + 'px'],
        detail: { boards: D4.openDeck.length, tilePx: getTilePx() },
      });
      d4UpdateOpeningStats();
      return;
    }
    const b = D4.openDeck[D4.openIdx];
    D4.openMines = Array.from(b.mines, (ch) => ch === '1');
    D4.openAdj = computeAdj(D4.openMines, 30, 16);
    D4.openRev = new Array(480).fill(false);
    D4.openClicks = 0;
    D4.openDone = false;
    D4.openFirstAt = 0;
    const fb = q('#gnx-d4-feedback');
    fb.className = 'gnx-feedback';
    fb.textContent = `Board ${D4.openIdx + 1} / 20: open top-left (0,0) first.`;
    d4RenderOpening();
    d4UpdateOpeningStats();
  }

  function d4UpdateOpeningStats() {
    const nz = D4.openComplied + D4.openTraps + D4.openNonCorner;
    const comp = nz ? Math.round((100 * D4.openComplied) / nz) : 100;
    q('#gnx-d4-stat1').textContent = `${D4.openIdx} / ${D4.openDeck.length}`;
    q('#gnx-d4-sub1').textContent = 'Real Expert boards';
    q('#gnx-d4-stat2').textContent = `${comp}%`;
    q('#gnx-d4-sub2').textContent = 'Corner-jump compliance';
    q('#gnx-d4-stat3').textContent = fmtMs(median(D4.openJumpRts));
    q('#gnx-d4-sub3').textContent = 'Non-zero to corner RT';
    q('#gnx-d4-stat4').textContent = `${D4.openTraps} / ${D4.openNonCorner}`;
    q('#gnx-d4-sub4').textContent = 'Adjacent traps / non-corner';
  }

  function d4RevealOpen(idx) {
    const qCells = [idx];
    while (qCells.length) {
      const cur = qCells.pop();
      if (D4.openRev[cur]) continue;
      D4.openRev[cur] = true;
      if (D4.openAdj[cur] === 0) {
        for (const nb of neighbors(cur, 30, 16)) {
          if (!D4.openRev[nb] && !D4.openMines[nb]) qCells.push(nb);
        }
      }
    }
  }

  function d4RenderOpening(boomIdx = -1) {
    releaseInput('d4Open');
    releaseInput('d4Sweep');
    const stage = q('#gnx-d4-stage');
    stage.onmousemove = null;
    const grid = document.createElement('div');
    grid.className = 'board-grid gnx-grid';
    grid.style.setProperty('--board-width', '30');
    boardUI.applyLook(grid, boardPrefs);
    const corners = new Set([0, 29, 450, 479]);
    const traps = new Set([1, 30, 31]);
    const cellEls = [];

    for (let i = 0; i < 480; i++) {
      const el = document.createElement('div');
      el.dataset.index = String(i);
      const extras = [];
      if (!D4.openDone && D4.openClicks === 0 && i === 0) extras.push('hl-anchor');
      if (!D4.openDone && D4.openClicks > 0 && corners.has(i) && !D4.openRev[i]) extras.push('hl-safe');
      let square;
      if (i === boomIdx) square = { kind: 'mine-hit' };
      else if (D4.openRev[i]) square = { kind: 'open', adjacent: D4.openAdj[i] };
      else square = { kind: 'covered' };
      boardUI.paintCell(el, square, boardPrefs, { extraClass: extras.join(' ') });
      grid.appendChild(el);
      cellEls.push(el);
    }
    stage.innerHTML = '';
    stage.appendChild(grid);

    drillInputs.d4Open = boardUI.bindInput(grid, cellEls, {
      getControls,
      isActive: () => !D4.openDone,
      getCell: (i) => ({ revealed: D4.openRev[i], flagged: false, exploded: false, adjacent: D4.openAdj[i] }),
      neighbors: (i) => neighbors(i, 30, 16),
      onOpen: (i) => {
        if (D4.openDone || D4.openRev[i]) return;
        const now = performance.now();
        if (D4.openClicks === 0) {
          if (i !== 0) return;
          if (D4.openSprintStartedAt === 0) D4.openSprintStartedAt = Date.now();
          D4.openClicks = 1;
          D4.openFirstAt = now;
          d4RevealOpen(0);
          if (D4.openAdj[0] === 0) {
            D4.openDone = true;
            D4.openIdx++;
            const fb = q('#gnx-d4-feedback');
            fb.className = 'gnx-feedback good';
            fb.textContent = 'Zero opening at (0,0). Loading next board\u2026';
            d4RenderOpening();
            d4UpdateOpeningStats();
            D4.openTimer = setTimeout(d4LoadOpening, 420);
          } else {
            const fb = q('#gnx-d4-feedback');
            fb.className = 'gnx-feedback warn';
            fb.innerHTML = `(0,0) opened a <strong>${D4.openAdj[0]}</strong>; move to another highlighted corner.`;
            d4RenderOpening();
          }
          return;
        }
        if (D4.openClicks === 1 && traps.has(i)) {
          D4.openTraps++;
          const fb = q('#gnx-d4-feedback');
          fb.className = 'gnx-feedback bad';
          fb.innerHTML = '<strong>Adjacent trap:</strong> neighbor of non-zero (0,0) has 43.5% historic risk vs 20.4% at another corner.';
          d4UpdateOpeningStats();
          return;
        }
        if (!corners.has(i)) {
          D4.openNonCorner++;
          const fb = q('#gnx-d4-feedback');
          fb.className = 'gnx-feedback warn';
          fb.textContent = 'Non-corner square: only highlighted corners count as a corner-jump opening.';
          d4UpdateOpeningStats();
          return;
        }
        if (D4.openClicks === 1) {
          D4.openComplied++;
          D4.openJumpRts.push(now - D4.openFirstAt);
        }
        D4.openClicks++;
        if (D4.openMines[i]) {
          D4.openDied++;
          D4.openDone = true;
          D4.openIdx++;
          const fb = q('#gnx-d4-feedback');
          fb.className = 'gnx-feedback';
          fb.textContent = 'Low-risk corner jump hit a 20.4% mine. Loading next board\u2026';
          d4RenderOpening(i);
          d4UpdateOpeningStats();
          D4.openTimer = setTimeout(d4LoadOpening, 550);
          return;
        }
        d4RevealOpen(i);
        if (D4.openAdj[i] === 0 || [...corners].every((c) => D4.openRev[c])) {
          D4.openDone = true;
          D4.openIdx++;
          const fb = q('#gnx-d4-feedback');
          fb.className = 'gnx-feedback good';
          fb.textContent = D4.openAdj[i] === 0 ? 'Clean corner jump hit a zero opening. Loading next board\u2026' : 'All 4 corners opened cleanly. Loading next board\u2026';
          d4RenderOpening();
          d4UpdateOpeningStats();
          D4.openTimer = setTimeout(d4LoadOpening, 450);
        } else {
          const fb = q('#gnx-d4-feedback');
          fb.className = 'gnx-feedback warn';
          fb.textContent = `Non-zero (${D4.openAdj[i]}) at that corner; another corner remains highlighted.`;
          d4RenderOpening();
        }
      },
    });
  }

  function d4LoadSweep() {
    const W = D4.swW;
    const H = D4.swH;
    const N = W * H;
    const M = 30;
    const forbidden = new Set([0, ...neighbors(0, W, H)]);
    const pool = [];
    for (let i = 0; i < N; i++) if (!forbidden.has(i)) pool.push(i);
    let chosenMines = null;
    let chosenAdj = null;
    for (let tries = 0; tries < 80; tries++) {
      const mineSet = new Set(shuffle(pool).slice(0, M));
      const ms = Array.from({ length: N }, (_, i) => mineSet.has(i));
      const ad = computeAdj(ms, W, H);
      if (isSolvableL1L2(ms, ad, W, H, 0)) {
        chosenMines = ms;
        chosenAdj = ad;
        break;
      }
    }
    if (!chosenMines) {
      throw new Error('sweep board generator did not find a no-guess 18x12 board within 80 draws');
    }
    D4.swMines = chosenMines;
    D4.swAdj = chosenAdj;
    D4.swRev = new Array(N).fill(false);
    D4.swFlg = new Array(N).fill(false);
    D4.swStarted = false;
    D4.swEnded = false;
    D4.swClicks = 0;
    D4.swAreaJumps = 0;
    D4.swLastCell = -1;
    D4.swPathPx = 0;
    D4.swTrail = [];
    D4.swLastMouse = null;
    D4.swCellsDom = [];
    d4SweepReveal(0);
    const fb = q('#gnx-d4-feedback');
    fb.className = 'gnx-feedback';
    fb.textContent = 'No-guess 18\u00d712 / 30-mine board: clear the local frontier before jumping across the board.';
    d4BuildSweepDom();
    d4SyncSweep();
    d4UpdateSweepStats();
  }

  function d4SweepReveal(idx) {
    if (D4.swRev[idx] || D4.swFlg[idx]) return;
    if (D4.swMines[idx]) {
      D4.swEnded = true;
      const endedAt = Date.now();
      const dtMs = D4.swStarted ? Math.max(50, performance.now() - D4.swStartAt) : 50;
      const pxClk = D4.swClicks ? Math.round(D4.swPathPx / D4.swClicks) : 0;
      const fb = q('#gnx-d4-feedback');
      fb.className = 'gnx-feedback bad';
      fb.textContent = 'Mine hit on a no-guess board. Space starts a new board.';
      saveEvent({
        activityId: 'drill-4b-sweep',
        kind: 'run',
        startedAt: D4.swStartedAtEpoch || endedAt,
        endedAt,
        status: 'needs-work',
        metrics: {
          won: 0,
          timeMs: Math.round(dtMs),
          pathPx: Math.round(D4.swPathPx),
          pxPerClick: pxClk,
          clicks: D4.swClicks,
          abandonedJumps: D4.swAreaJumps,
        },
        tags: ['drill-4b', 'outcome:loss', 'tile:' + getTilePx() + 'px'],
        detail: { width: D4.swW, height: D4.swH, mines: 30, tilePx: getTilePx() },
      });
      d4SyncSweep(idx, false);
      return;
    }
    const qCells = [idx];
    while (qCells.length) {
      const cur = qCells.pop();
      if (D4.swRev[cur] || D4.swFlg[cur]) continue;
      D4.swRev[cur] = true;
      if (D4.swAdj[cur] === 0) {
        for (const nb of neighbors(cur, D4.swW, D4.swH)) {
          if (!D4.swRev[nb] && !D4.swFlg[nb] && !D4.swMines[nb]) qCells.push(nb);
        }
      }
    }
    let rem = 0;
    for (let i = 0; i < D4.swW * D4.swH; i++) if (!D4.swMines[i] && !D4.swRev[i]) rem++;
    if (rem === 0) {
      D4.swEnded = true;
      const endedAt = Date.now();
      const dtMs = Math.max(50, performance.now() - D4.swStartAt);
      const dt = dtMs / 1000;
      const pxClk = D4.swClicks ? Math.round(D4.swPathPx / D4.swClicks) : 0;
      const ok = D4.swAreaJumps <= DRILL_TARGETS.d4bMaxJumps && pxClk < DRILL_TARGETS.d4bMaxPxPerClick;
      const fb = q('#gnx-d4-feedback');
      fb.className = 'gnx-feedback ' + (ok ? 'good' : 'warn');
      fb.innerHTML = `<strong>Swept in ${dt.toFixed(2)} s.</strong> Path: <strong>${Math.round(D4.swPathPx)} px</strong> (${pxClk} px/clk, target &lt;${DRILL_TARGETS.d4bMaxPxPerClick}) &middot; Abandoned-area jumps (&gt;5 cells): <strong>${D4.swAreaJumps}</strong>.`;
      saveEvent({
        activityId: 'drill-4b-sweep',
        kind: 'run',
        startedAt: D4.swStartedAtEpoch || endedAt,
        endedAt,
        status: ok ? 'target-met' : 'in-progress',
        metrics: {
          won: 1,
          timeMs: Math.round(dtMs),
          pathPx: Math.round(D4.swPathPx),
          pxPerClick: pxClk,
          clicks: D4.swClicks,
          abandonedJumps: D4.swAreaJumps,
        },
        tags: ['drill-4b', 'outcome:win', 'tile:' + getTilePx() + 'px'],
        detail: { width: D4.swW, height: D4.swH, mines: 30, tilePx: getTilePx() },
      });
      d4SyncSweep(-1, true);
    }
  }

  function d4CheckAreaJump(cellIdx) {
    if (D4.swLastCell >= 0) {
      const r1 = Math.floor(D4.swLastCell / D4.swW);
      const c1 = D4.swLastCell % D4.swW;
      const r2 = Math.floor(cellIdx / D4.swW);
      const c2 = cellIdx % D4.swW;
      if (Math.hypot(r1 - r2, c1 - c2) > 5.0) {
        let localWorkLeft = false;
        for (let i = 0; i < D4.swW * D4.swH; i++) {
          if (!D4.swRev[i] || D4.swAdj[i] <= 0) continue;
          const ri = Math.floor(i / D4.swW);
          const ci = i % D4.swW;
          if (Math.hypot(ri - r1, ci - c1) > 3.2) continue;
          const nbs = neighbors(i, D4.swW, D4.swH);
          const u = nbs.filter((x) => !D4.swRev[x] && !D4.swFlg[x]);
          const f = nbs.filter((x) => D4.swFlg[x]).length;
          if (u.length > 0 && (f === D4.swAdj[i] || f + u.length === D4.swAdj[i])) {
            localWorkLeft = true;
            break;
          }
        }
        if (localWorkLeft) D4.swAreaJumps++;
      }
    }
    D4.swLastCell = cellIdx;
  }

  function d4UpdateSweepStats() {
    let rem = 0;
    for (let i = 0; i < D4.swW * D4.swH; i++) if (!D4.swMines[i] && !D4.swRev[i]) rem++;
    const pxClk = D4.swClicks ? Math.round(D4.swPathPx / D4.swClicks) : 0;
    q('#gnx-d4-stat1').textContent = `${rem} left`;
    q('#gnx-d4-sub1').textContent = '18\u00d712 / 30 mines (no-guess)';
    q('#gnx-d4-stat2').textContent = `${Math.round(D4.swPathPx)} px`;
    q('#gnx-d4-sub2').textContent = 'Total cursor travel';
    q('#gnx-d4-stat3').textContent = `${pxClk} px`;
    q('#gnx-d4-sub3').textContent = 'px/click (target <80)';
    q('#gnx-d4-stat4').textContent = String(D4.swAreaJumps);
    q('#gnx-d4-sub4').textContent = 'Abandoned-area jumps';
  }

  function d4EnsureSweepStarted() {
    if (!D4.swStarted) {
      D4.swStarted = true;
      D4.swStartAt = performance.now();
      D4.swStartedAtEpoch = Date.now();
    }
  }

  function d4BuildSweepDom() {
    releaseInput('d4Open');
    releaseInput('d4Sweep');
    const stage = q('#gnx-d4-stage');
    const grid = document.createElement('div');
    grid.className = 'board-grid gnx-grid';
    grid.style.setProperty('--board-width', String(D4.swW));
    boardUI.applyLook(grid, boardPrefs);
    D4.swGridEl = grid;
    D4.swCellsDom = [];
    for (let i = 0; i < D4.swW * D4.swH; i++) {
      const el = document.createElement('div');
      el.className = 'cell hidden';
      el.dataset.index = String(i);
      grid.appendChild(el);
      D4.swCellsDom.push(el);
    }
    stage.innerHTML = '';
    stage.appendChild(grid);
    drillInputs.d4Sweep = boardUI.bindInput(grid, D4.swCellsDom, {
      getControls,
      isActive: () => !D4.swEnded,
      getCell: (i) => ({ revealed: D4.swRev[i], flagged: D4.swFlg[i], exploded: false, adjacent: D4.swAdj[i] }),
      neighbors: (i) => neighbors(i, D4.swW, D4.swH),
      onFlag: (i) => {
        if (D4.swEnded || D4.swRev[i]) return;
        d4EnsureSweepStarted();
        d4CheckAreaJump(i);
        D4.swFlg[i] = !D4.swFlg[i];
        D4.swClicks++;
        d4SyncSweep();
        d4UpdateSweepStats();
      },
      onOpen: (i) => {
        if (D4.swEnded || D4.swFlg[i] || D4.swRev[i]) return;
        d4EnsureSweepStarted();
        d4CheckAreaJump(i);
        D4.swClicks++;
        d4SweepReveal(i);
        if (!D4.swEnded) { d4SyncSweep(); d4UpdateSweepStats(); }
      },
      onChord: (i) => {
        if (D4.swEnded || !D4.swRev[i] || D4.swAdj[i] <= 0) return;
        d4EnsureSweepStarted();
        const nbs = neighbors(i, D4.swW, D4.swH);
        const flg = nbs.filter((x) => D4.swFlg[x]).length;
        const cov = nbs.filter((x) => !D4.swRev[x] && !D4.swFlg[x]);
        if (flg === D4.swAdj[i] && cov.length > 0) {
          d4CheckAreaJump(i);
          D4.swClicks++;
          for (const x of cov) if (!D4.swEnded) d4SweepReveal(x);
          if (!D4.swEnded) { d4SyncSweep(); d4UpdateSweepStats(); }
        }
      },
    });
    stage.onmousemove = (e) => {
      if (D4.sub !== 'sweep' || !D4.swStarted || D4.swEnded || !D4.swGridEl) return;
      const rect = D4.swGridEl.getBoundingClientRect();
      const pt = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      if (D4.swLastMouse) D4.swPathPx += Math.hypot(pt.x - D4.swLastMouse.x, pt.y - D4.swLastMouse.y);
      D4.swLastMouse = pt;
      D4.swTrail.push(pt);
    };
  }

  function d4SyncSweep(boomIdx = -1, showTrail = false) {
    if (!D4.swCellsDom || D4.swCellsDom.length !== D4.swW * D4.swH) d4BuildSweepDom();
    for (let i = 0; i < D4.swW * D4.swH; i++) {
      const el = D4.swCellsDom[i];
      const extras = D4.swRev[i] && D4.swAdj[i] > 0 ? 'chordable' : '';
      let square;
      if (i === boomIdx) square = { kind: 'mine-hit' };
      else if (D4.swEnded && boomIdx >= 0 && D4.swMines[i] && !D4.swFlg[i]) square = { kind: 'mine' };
      else if (D4.swEnded && boomIdx >= 0 && !D4.swMines[i] && D4.swFlg[i]) square = { kind: 'wrong-flag' };
      else if (D4.swRev[i]) square = { kind: 'open', adjacent: D4.swAdj[i] };
      else if (D4.swFlg[i]) square = { kind: 'flag' };
      else square = { kind: 'covered' };
      boardUI.paintCell(el, square, boardPrefs, { extraClass: extras });
    }
    if (drillInputs.d4Sweep) drillInputs.d4Sweep.refreshHover();
    if (showTrail && D4.swTrail.length > 1 && D4.swGridEl) {
      const stage = q('#gnx-d4-stage');
      const rect = D4.swGridEl.getBoundingClientRect();
      const cv = document.createElement('canvas');
      cv.className = 'gnx-trail-canvas';
      cv.width = Math.max(1, Math.round(rect.width));
      cv.height = Math.max(1, Math.round(rect.height));
      const ctx = cv.getContext('2d');
      ctx.strokeStyle = 'rgba(29, 78, 216, 0.55)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(D4.swTrail[0].x, D4.swTrail[0].y);
      for (let k = 1; k < D4.swTrail.length; k++) ctx.lineTo(D4.swTrail[k].x, D4.swTrail[k].y);
      ctx.stroke();
      stage.appendChild(cv);
    }
  }

  q('#gnx-d4-start').addEventListener('click', d4Start);
  q('#gnx-d4-submode').addEventListener('change', d4Start);

  // Spacebar shortcut scoped to active drill tabs; removed on cleanup.
  function onKeyDown(e) {
    if (e.code !== 'Space') return;
    if (e.target && (e.target.tagName === 'SELECT' || e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'BUTTON')) return;
    const tab = getActiveTab();
    if (tab === 'drill1') { e.preventDefault(); d1StartSprint(); }
    else if (tab === 'drill2') { e.preventDefault(); if (D2.idx < D2.deck.length) { D2.idx++; d2LoadCard(); } }
    else if (tab === 'drill3') { e.preventDefault(); d3Load(D3.egIdx); }
    else if (tab === 'drill4') { e.preventDefault(); d4Start(); }
  }
  window.addEventListener('keydown', onKeyDown);

  d2InitFilters();
  d3InitSelector();
  d1StartSprint();
  d2StartDeck();
  d3Load(0);
  d4Start();

  return {
    onTabShown(tabId) {
      if (tabId === 'drill2' && !D2.answered && D2.idx < D2.deck.length && D2.startAt === 0) {
        D2.startAt = performance.now();
      }
    },
    cleanup() {
      clearTimeout(D1.autoTimer);
      clearTimeout(D2.autoTimer);
      clearInterval(D3.timerInt);
      clearTimeout(D4.openTimer);
      for (const key of Object.keys(drillInputs)) releaseInput(key);
      window.removeEventListener('keydown', onKeyDown);
    },
  };
}
