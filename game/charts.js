'use strict';

// Chart building blocks: the SVG namespace, displayed numbers, sparkline
// sizes, axis ticks, Theil–Sen trend lines, the shared (?) help tip, scatter
// plots, and the average-time charts.

//-------CHART BASICS (SVG namespace, displayed numbers, sparkline sizes)-------

// A displayed number: NaN means a formula was computed but degenerated
// (e.g. sample entropy with no matching windows) — for display both are
// one thing: not measurable here.
function displayableNumber(v) {
  return v === undefined || Number.isNaN(v) ? undefined : v;
}

// Compact numeric form for sparkline axis labels; the units live in the
// value column of the same row.
function sparkAxisNumber(v) {
  if (Math.abs(v) >= 10000) return (v / 1000).toPrecision(3) + 'k';
  if (Math.abs(v) >= 100) return String(Math.round(v));
  if (v === 0) return '0';
  return v.toPrecision(2);
}

const SVG_NS = 'http://www.w3.org/2000/svg';

// A count with its noun: "1 square", "3 squares".
function countPhrase(count, one, many) {
  return count + ' ' + (count === 1 ? one : many);
}

// A text's width in px at a CSS font, for laying out SVG text before it is
// drawn.
let chartMeasureContext = null;
function chartTextWidth(text, font) {
  if (chartMeasureContext === null) chartMeasureContext = document.createElement('canvas').getContext('2d');
  chartMeasureContext.font = font;
  return chartMeasureContext.measureText(text).width;
}

// Chart geometries: small for the after-trial review's rows, large for
// the motion stats rows.
const SPARK_SMALL = { width: 150, height: 46, left: 34, bottom: 11, dotR: 1.7, labelClass: 'spark-label' };
const SPARK_LARGE = { width: 230, height: 130, left: 40, bottom: 14, dotR: 2.5, labelClass: 'spark-label spark-label-big' };

//-------CHART AXES (tick placement)-------

// Tick positions for a scatter axis: a 1/2/5*10^k step sized to give at
// most `count` ticks across the range.
function niceTicks(min, max, count) {
  const span = max - min;
  if (span <= 0) return [min];
  const mag = Math.pow(10, Math.floor(Math.log10(span / count)));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => span / s <= count);
  const ticks = [];
  for (let v = Math.ceil(min / step) * step; v <= max + step / 1e6; v += step) ticks.push(v);
  return ticks;
}

// Labels for axis ticks: the fewest decimals that write every tick as
// itself (to within a millionth of the step, which absorbs the sums'
// rounding), so ticks 0.002 apart never share a label; a lone tick, as on
// an axis of one value, is written exactly.
function chartTickFormat(ticks) {
  if (ticks.length === 1) return (v) => String(v);
  const step = ticks[1] - ticks[0];
  let dec = 0;
  while (dec < 20 && !ticks.every((v) => Math.abs(Number(v.toFixed(dec)) - v) <= step * 1e-6)) dec++;
  return (v) => v.toFixed(dec);
}

// Minor tick positions between the labeled majors, so the inner divisions
// of a step are visible. Each major step splits into round parts — 4 for
// a 2·10^k or 4·10^k step, else 5 — and minors also extend past the
// outermost majors to the padded range edges. Major positions themselves
// are excluded.
function minorTicks(ticks, min, max) {
  if (ticks.length < 2) return [];
  const step = ticks[1] - ticks[0];
  const mant = Math.round(step / Math.pow(10, Math.floor(Math.log10(step) + 1e-9)));
  const perMajor = (mant === 2 || mant === 4) ? 4 : 5;
  const sub = step / perMajor;
  const first = Math.ceil((min - ticks[0]) / sub - 1e-9);
  const last = Math.floor((max - ticks[0]) / sub + 1e-9);
  const minors = [];
  for (let i = first; i <= last; i++) {
    if (((i % perMajor) + perMajor) % perMajor === 0) continue;
    minors.push(ticks[0] + i * sub);
  }
  return minors;
}

// Ticks for a date x-axis (epoch ms): a calendar step from minutes up to
// days, aligned to local wall-clock multiples, labeled HH:mm below a day
// and M/D from a day up. At most 5 ticks: HH:mm labels are the widest kind
// at the title-sized tick font, so more would collide.
function timeTicks(min, max) {
  const MIN = 60e3, HOUR = 3600e3, DAY = 864e5;
  const steps = [MIN, 5 * MIN, 15 * MIN, 30 * MIN, HOUR, 3 * HOUR, 6 * HOUR,
    12 * HOUR, DAY, 2 * DAY, 7 * DAY, 14 * DAY, 30 * DAY, 90 * DAY, 180 * DAY, 365 * DAY];
  const span = Math.max(max - min, 1);
  const step = steps.find((s) => span / s <= 5) || 365 * DAY;
  const offMs = new Date(min).getTimezoneOffset() * 60e3;
  const ticks = [];
  for (let t = Math.ceil((min - offMs) / step) * step + offMs; t <= max; t += step) ticks.push(t);
  const pad2 = (n) => String(n).padStart(2, '0');
  const fmt = (t) => {
    const d = new Date(t);
    return step < DAY
      ? pad2(d.getHours()) + ':' + pad2(d.getMinutes())
      : (d.getMonth() + 1) + '/' + d.getDate();
  };
  return { ticks, fmt };
}

//-------TREND LINE (Theil–Sen, chosen 2026-08-22 from a fit sampling)-------

function trendLinesFor(pairs, todayPairs) {
  return analysisTask('charts', 'trends', { pairs, todayPairs });
}

// Unique ids for the per-chart SVG clip paths of the trend lines.
let trendClipSeq = 0;

// A small "(?)" that rides right after a chart's name. Hovering it (or
// focusing/clicking, for keyboards and touch) shows a plain-language
// explanation of what the chart's metric means. `help` is a string, an
// array of paragraph strings, or a function that fills the tip element
// itself (used where an explanation carries a visual board example).
// One shared body-level tip serves every button (the session game
// tooltip's pattern): the buttons live inside the scrollable metrics
// panel and narrow chart headings, where an inline absolute tip would be
// clipped, and a single element can never accumulate across re-renders.
let chartHelpTipEl = null;
let chartHelpOwner = null;

function getChartHelpTip() {
  if (chartHelpTipEl === null) {
    chartHelpTipEl = document.createElement('div');
    chartHelpTipEl.className = 'chart-help-tip';
    chartHelpTipEl.setAttribute('popover', 'manual');
    chartHelpTipEl.setAttribute('role', 'tooltip');
    chartHelpTipEl.hidden = true;
    document.body.appendChild(chartHelpTipEl);
  }
  return chartHelpTipEl;
}

function hideChartHelpTip() {
  if (chartHelpTipEl === null) return;
  if (chartHelpTipEl.matches(':popover-open')) chartHelpTipEl.hidePopover();
  chartHelpTipEl.hidden = true;
  chartHelpOwner = null;
}

// Shows `help` in the shared tip beside `owner`. `place(tip, ownerRect)` may
// return the tip's viewport {left, top} instead.
function showChartHelp(owner, help, place) {
  const tip = getChartHelpTip();
  chartHelpOwner = owner;
  tip.replaceChildren();
  if (typeof help === 'function') {
    help(tip);
  } else {
    for (const text of Array.isArray(help) ? help : [help]) {
      const p = document.createElement('p');
      p.textContent = text;
      tip.appendChild(p);
    }
  }
  tip.hidden = false;
  // The compact game sidebar lives in the top layer. Help must share
  // that layer to remain visible above its chart and configuration.
  if (!tip.matches(':popover-open')) tip.showPopover();
  // Fixed positioning clamped to the viewport: below the owner where room
  // allows, above it where room allows there, and otherwise beside it. The
  // tip never covers its owner: a covered owner loses the pointer to the tip,
  // so its click misses and its tip closes and opens again.
  const rect = owner.getBoundingClientRect();
  if (place) {
    const placed = place(tip, rect);
    tip.style.left = placed.left + 'px';
    tip.style.top = placed.top + 'px';
    return;
  }
  const width = tip.offsetWidth;
  const height = tip.offsetHeight;
  const below = rect.bottom + 5;
  const above = rect.top - height - 5;
  let left = Math.max(4, Math.min(rect.left - 10, window.innerWidth - width - 6));
  let top = below;
  if (below + height + 6 > window.innerHeight) {
    if (above >= 4) top = above;
    else {
      top = Math.max(4, Math.min(rect.top + rect.height / 2 - height / 2, window.innerHeight - height - 4));
      left = rect.right + 8 + width + 6 <= window.innerWidth ? rect.right + 8 : Math.max(4, rect.left - 8 - width);
    }
  }
  tip.style.left = left + 'px';
  tip.style.top = top + 'px';
}

function chartHelpButton(help, label, place) {
  const wrap = document.createElement('span');
  wrap.className = label ? 'chart-help-wrap chart-help-label-wrap' : 'chart-help-wrap';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = label ? 'chart-help chart-help-label' : 'chart-help';
  btn.textContent = label || '?';
  btn.setAttribute('aria-label', label ? 'About ' + label : 'what does this chart mean?');
  const show = () => showChartHelp(btn, help, place);
  const hide = () => {
    if (chartHelpOwner !== btn) return;
    hideChartHelpTip();
  };
  const open = () => chartHelpOwner === btn && !getChartHelpTip().hidden;
  // A tap's emulated hover and focus show the help before its click
  // arrives, so a pointer's click toggles from the state its press found,
  // and a key's click (detail 0) from the state now.
  let openAtPress = false;
  wrap.addEventListener('mouseenter', show);
  wrap.addEventListener('mouseleave', () => { if (document.activeElement !== btn) hide(); });
  btn.addEventListener('focus', show);
  btn.addEventListener('blur', hide);
  btn.addEventListener('pointerdown', () => { openAtPress = open(); });
  btn.addEventListener('click', (event) => {
    event.preventDefault();
    if (event.detail === 0 ? open() : openAtPress) hide(); else show();
  });
  wrap.append(btn);
  return wrap;
}

// Shared right-click menu for hiding rows, columns, tables, and sections in
// place (Option S1, creator 2026-11-24). Shift+right-click bypasses it so
// the browser's own context menu stays reachable. Mounted inside the owning
// <dialog> when one is open so modal inertness never blocks clicks or focus.
let uiContextMenuEl = null;
let uiContextMenuCleanup = null;

function closeContextMenu() {
  if (uiContextMenuCleanup !== null) {
    uiContextMenuCleanup();
    uiContextMenuCleanup = null;
  }
  if (uiContextMenuEl !== null) {
    uiContextMenuEl.remove();
    uiContextMenuEl = null;
  }
}

function openContextMenu(event, items) {
  if (event.shiftKey || !items.length) return;
  event.preventDefault();
  event.stopPropagation();
  hideChartHelpTip();
  if (typeof hideDuringGameHover === 'function') hideDuringGameHover();
  closeContextMenu();
  const menu = document.createElement('div');
  menu.className = 'ui-context-menu';
  menu.setAttribute('role', 'menu');
  const buttons = items.map((item) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ui-context-menu-item';
    btn.setAttribute('role', 'menuitem');
    btn.textContent = item.label;
    btn.addEventListener('click', (clickEvent) => {
      clickEvent.stopPropagation();
      closeContextMenu();
      item.action();
    });
    menu.appendChild(btn);
    return btn;
  });
  const host = event.target instanceof Element ? (event.target.closest('dialog') || document.body) : document.body;
  host.appendChild(menu);
  uiContextMenuEl = menu;
  const width = menu.offsetWidth;
  const height = menu.offsetHeight;
  menu.style.left = Math.max(4, Math.min(event.clientX, window.innerWidth - width - 6)) + 'px';
  menu.style.top = Math.max(4, Math.min(event.clientY, window.innerHeight - height - 6)) + 'px';
  const onPointerDown = (e) => {
    if (!menu.contains(e.target)) closeContextMenu();
  };
  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      closeContextMenu();
      return;
    }
    const at = buttons.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      buttons[(at + 1 + buttons.length) % buttons.length].focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      buttons[(at - 1 + buttons.length) % buttons.length].focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      buttons[0].focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      buttons[buttons.length - 1].focus();
    }
  };
  const openedScrollX = window.scrollX;
  const openedScrollY = window.scrollY;
  const onDismiss = () => closeContextMenu();
  const onScroll = (e) => {
    if (e.target === document || e.target === window) {
      if (Math.abs(window.scrollX - openedScrollX) <= 1 && Math.abs(window.scrollY - openedScrollY) <= 1) return;
    }
    closeContextMenu();
  };
  window.addEventListener('pointerdown', onPointerDown, true);
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('scroll', onScroll, true);
  window.addEventListener('resize', onDismiss);
  window.addEventListener('blur', onDismiss);
  uiContextMenuCleanup = () => {
    window.removeEventListener('pointerdown', onPointerDown, true);
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('resize', onDismiss);
    window.removeEventListener('blur', onDismiss);
  };
  buttons[0].focus({ preventScroll: true });
}

// Small inline-SVG scatter plot: every win is a dot colored by its age unit
// (the same palette as rank-list ages, so time trends are scannable) and
// faded within that color by how deep into the unit it sits (a 6-day-old
// dot is paler than a 1-day-old one); this game is the black-ringed dot
// labeled with its today-rank. Shows relationships (e.g. does moving the
// mouse faster actually win games faster?) rather than rankings. There is
// no chart title: the terse axis labels, rendered at title size along
// with the tick values, name the chart. opts.timeAxis renders x as a local
// date/time axis; opts.idealLine draws the y = x diagonal (used where y has
// a hard floor at x, e.g. clicks can never beat 3BV). opts.trendLines
// (trendLinesFor output) draws each y = a + b·x entry clipped to the plot
// rect (a today-only fit can exit the all-data frame).
// ageInfoOf maps a win to its {unit, frac} age (see ageInfo).
// opts.trimY drops y-outliers above the Tukey fence (Q3 + 1.5·IQR — the
// box-plot whisker rule: scale-free, and quartiles barely move when an
// outlier appears) so one freak slow win can't stretch the whole axis.
// The me-dot is never dropped, and a corner note counts what's hidden.
// The dots take the age-unit palette, the same hexes as the age units in
// rank lists (style.css, .age-u-*); dots without an age are black.
const SCATTER_AGE_DOT_FILLS = Object.freeze({ s: '#39ff14', m: '#008000', h: '#0000ff', d: '#ff0000',
  w: '#000080', mo: '#800000', y: '#008080' });
const SCATTER_NEUTRAL_DOT_FILL = '#000000';

// A chart's dots at the current pixel ratio, sharp at any browser zoom:
// renderPixelRatio paints them again when the ratio changes.
function paintScatterDots(canvas) {
  const { width, height, dots } = canvas.scatterDots;
  const ratio = window.devicePixelRatio;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const context = canvas.getContext('2d');
  context.scale(ratio, ratio);
  for (const dot of dots) {
    context.globalAlpha = dot.alpha;
    context.fillStyle = dot.fill;
    context.beginPath();
    context.arc(dot.x, dot.y, dot.r, 0, 2 * Math.PI);
    context.fill();
  }
}

function repaintScatterDots() {
  for (const canvas of document.querySelectorAll('canvas.scatter-dots')) paintScatterDots(canvas);
}

function buildScatter(wins, me, fx, fy, xLabel, yLabel, meLabel, ageInfoOf, opts = {}) {
  const W = 270, H = 210, L = 54, R = 10, T = 10, B = 36;
  const list = document.createElement('div');
  list.className = 'rank-list scatter';
  list.setAttribute('aria-busy', 'true');
  if (opts.title) {
    const heading = document.createElement('h4');
    heading.textContent = opts.title;
    if (opts.headControl) heading.appendChild(opts.headControl);
    if (opts.help) heading.appendChild(chartHelpButton(opts.help));
    list.appendChild(heading);
  }
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
  svg.setAttribute('class', 'scatter-svg');
  list.appendChild(svg);
  const points = wins.map((s) => ({ x: fx(s), y: fy(s), current: s === me,
    age: opts.neutralDots ? null : ageInfoOf(s) }));
  const model = analysisTask('charts', 'scatter', { points, trimY: opts.trimY });
  list.analysisReady = Promise.all([model, opts.trendLines || Promise.resolve([])])
    .then(([data, lines]) => draw(data, lines));
  list.analysisReady.catch(analysisFailure);
  function draw({ shown, hiddenCount, hiddenMax, xMin, xMax, yMin, yMax }, lines) {
    const pad = (min, max) => {
      const p = (max - min) * 0.04;
      return [min - p, max + p];
    };
    const [x0, x1] = opts.xDomain || pad(xMin, xMax);
    const [y0, y1] = opts.yDomain || pad(yMin, yMax);
    const px = (v) => x1 === x0 ? (L + W - R) / 2 : L + (v - x0) / (x1 - x0) * (W - L - R);
    const py = (v) => y1 === y0 ? (T + H - B) / 2 : H - B - (v - y0) / (y1 - y0) * (H - T - B);
    const svgNS = 'http://www.w3.org/2000/svg';
    const el = (tag, attrs, text) => {
      const node = document.createElementNS(svgNS, tag);
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
      if (text !== undefined) node.textContent = text;
      svg.appendChild(node);
      return node;
    };
    el('rect', { x: L, y: T, width: W - L - R, height: H - T - B, class: 'scatter-plot' });
    const tickFmt = chartTickFormat;
    // x caps at 6 ticks (the labels are title-sized, so a 7-tick x-axis can
    // collide with itself); y stacks vertically and takes the full 7.
    let xTicks, fmtX;
    if (opts.xTicks) {
      xTicks = opts.xTicks;
      fmtX = opts.formatX || tickFmt(xTicks);
    } else if (opts.timeAxis) {
      ({ ticks: xTicks, fmt: fmtX } = timeTicks(x0, x1));
    } else {
      xTicks = niceTicks(x0, x1, 6);
      fmtX = tickFmt(xTicks);
    }
    for (const v of xTicks) {
      el('line', { x1: px(v), y1: T, x2: px(v), y2: H - B, class: 'scatter-grid' });
      el('text', { x: px(v), y: H - B + 14, class: 'scatter-tick tick-x' }, fmtX(v) + (opts.xTickUnit || ''));
    }
    const yTicks = niceTicks(y0, y1, 7), fmtY = tickFmt(yTicks);
    for (const v of yTicks) {
      el('line', { x1: L, y1: py(v), x2: W - R, y2: py(v), class: 'scatter-grid' });
      el('text', { x: L - 4, y: py(v) + 4, class: 'scatter-tick tick-y' },
        fmtY(v) + (opts.yTickUnit || ''));
    }
    // Minor tickmarks on the axis edges between the labeled divisions.
    // Skipped on the date axis, whose calendar steps (15 min, 3 h, 7 d...)
    // don't subdivide into round parts.
    if (!opts.timeAxis) {
      for (const v of minorTicks(xTicks, x0, x1)) {
        el('line', { x1: px(v), y1: H - B, x2: px(v), y2: H - B + 4, class: 'scatter-minor' });
      }
    }
    for (const v of minorTicks(yTicks, y0, y1)) {
      el('line', { x1: L - 4, y1: py(v), x2: L, y2: py(v), class: 'scatter-minor' });
    }
    if (opts.idealLine) {
      const t0 = Math.max(x0, y0);
      const t1 = Math.min(x1, y1);
      if (t0 < t1) {
        el('line', {
          x1: px(t0).toFixed(1), y1: py(t0).toFixed(1),
          x2: px(t1).toFixed(1), y2: py(t1).toFixed(1),
          class: 'scatter-ideal',
        });
      }
    }
    const drawTrends = (lines) => {
      if (!lines.length) return;
      const clipId = 'trend-clip-' + trendClipSeq++;
      const make = (tag) => document.createElementNS(svgNS, tag);
      const defs = make('defs');
      const clip = make('clipPath');
      clip.setAttribute('id', clipId);
      const crect = make('rect');
      for (const [k, v] of Object.entries(
        { x: L, y: T, width: W - L - R, height: H - T - B })) crect.setAttribute(k, v);
      clip.appendChild(crect);
      defs.appendChild(clip);
      svg.appendChild(defs);
      const group = make('g');
      group.setAttribute('clip-path', 'url(#' + clipId + ')');
      svg.appendChild(group);
      for (const t of lines) {
        const lo = Math.max(x0, t.xMin);
        const hi = Math.min(x1, t.xMax);
        if (lo >= hi) continue;
        const node = make('line');
        node.setAttribute('x1', px(lo).toFixed(1));
        node.setAttribute('y1', py(t.a + t.b * lo).toFixed(1));
        node.setAttribute('x2', px(hi).toFixed(1));
        node.setAttribute('y2', py(t.a + t.b * hi).toFixed(1));
        node.setAttribute('class', 'scatter-trend ' + t.cls);
        group.appendChild(node);
      }
    };
    drawTrends(lines);
    // The other games' dots are painted on one canvas: a chart holds up to
    // thousands of them, and as SVG elements every page layout passed through
    // each one (about 40 ms per layout in Firefox at 13,000 dots). Inside the
    // SVG, the canvas is painted with it, on the same pixels as the axes.
    // The deeper into its age unit a win sits, the more washed-out its dot:
    // full color on entering the unit, fading to 30% at the far edge.
    const dotCanvas = document.createElement('canvas');
    dotCanvas.className = 'scatter-dots';
    dotCanvas.scatterDots = { width: W, height: H, dots: shown.filter((s) => !s.current).map((s) => (opts.neutralDots
      ? { x: px(s.x), y: py(s.y), r: 2.8, fill: SCATTER_NEUTRAL_DOT_FILL, alpha: 0.8 }
      : { x: px(s.x), y: py(s.y), r: 2.2, fill: SCATTER_AGE_DOT_FILLS[s.age.unit], alpha: 1 - 0.7 * s.age.frac })) };
    paintScatterDots(dotCanvas);
    el('foreignObject', { x: 0, y: 0, width: W, height: H }).appendChild(dotCanvas);
    const selectedPoint = shown.find((p) => p.current);
    if (selectedPoint) {
      el('circle', { cx: px(selectedPoint.x).toFixed(1), cy: py(selectedPoint.y).toFixed(1), r: '3.5',
        class: 'scatter-me' });
      // Today-rank tag beside the me-dot; flips to the left near the right edge.
      if (meLabel) {
        const meX = px(selectedPoint.x);
        const flipLeft = meX > W - R - 50;
        el('text', {
          x: (flipLeft ? meX - 6 : meX + 6).toFixed(1),
          y: Math.max(T + 9, py(selectedPoint.y) - 5).toFixed(1),
          class: 'scatter-me-label' + (flipLeft ? ' flip-left' : ''),
        }, meLabel);
      }
    }
    el('text', { x: L + (W - L - R) / 2, y: H - 4, class: 'scatter-axis-label' }, '\u2192 ' + xLabel);
    // A titled chart names its quantity in the header, and its y ticks
    // carry the unit — the rotated y caption would repeat both, so it only
    // renders on untitled charts (2026-08-30).
    if (!opts.title) {
      el('text', {
        transform: 'translate(12 ' + (T + (H - T - B) / 2) + ') rotate(-90)',
        class: 'scatter-axis-label',
      }, '\u2192 ' + yLabel);
    }
    if (hiddenCount > 0) {
      const maxText = opts.yTickUnit === 'ms' ? Math.round(hiddenMax) + 'ms' : hiddenMax.toFixed(1);
      el('text', { x: W - R - 3, y: T + 11, class: 'scatter-outlier-note' },
        '\u2191 ' + hiddenCount + ' outlier' + (hiddenCount === 1 ? '' : 's')
        + ', max ' + maxText);
    }

    list.removeAttribute('aria-busy');
  }
  return list;
}

// Property charts group games by a measurement, then plot that value against
// solve pace (ms / 3BV for your perf, raw win time for board traits), every
// win's value, or win percentage. Two groups match the game-data sides.
// Integer measurements group exactly. Continuous ones use a fixed step so
// one game cannot become its own bucket. `has` keeps legacy records that
// predate a measurement off that chart. `setting` hides a board chart when
// its tablechart switch is off. `winBound` sits a win-only measurement out
// of winrate, which would otherwise read 100%.
function roundTo(value, step) {
  const decimals = (String(step).split('.')[1] || '').length;
  return Number((Math.round(value / step) * step).toFixed(decimals));
}

// measurementId names the game data measurement a chart plots, so the two
// can be linked; charts of chart-only quantities have none. A `percent`
// share plots in percent, `step` in percentage points; a null step keeps
// the exact values of a measurement that is already discrete. A
// measurement game data compares on wins only is win-bound here too.
function steppedMetric(id, step, { percent = false } = {}) {
  const metric = GameData.metrics.find((item) => item.id === id);
  const read = percent ? (record) => 100 * metric.value(record, config)
    : (record) => metric.value(record, config);
  return {
    label: metric.name, measurementId: id,
    value: (record) => {
      const value = read(record);
      if (!Number.isFinite(value)) return undefined;
      return step === null ? value : roundTo(value, step);
    },
    has: (record) => Number.isFinite(read(record)),
    ...(percent ? { xTickUnit: '%' } : {}),
    ...(metric.allOutcomes ? {} : { winBound: true }),
  };
}

const PERF_CHART_SPECS = [
  steppedMetric('ioe', 0.01),
  steppedMetric('hziniEfficiency', 1, { percent: true }),
  steppedMetric('boardChangingClickShare', 1, { percent: true }),
  steppedMetric('clickRate', 0.1),
  steppedMetric('fastclickGap', 10),
  steppedMetric('flagChordGap', 10),
  steppedMetric('mouseSpeed', 50),
  steppedMetric('cadenceSpread', 0.1),
  { label: 'misclicks', value: (s) => s.misclicks, has: (s) => typeof s.misclicks === 'number' },
  steppedMetric('unusedFlagShare', 5, { percent: true }),
  steppedMetric('unflaggedMineShare', null, { percent: true }),
];

const BOARD_CHART_SPECS = [
  { label: BOARD_TRAIT_NAMES.bv3, measurementId: 'bv3', value: (s) => s.bv3, setting: 'exact3BV' },
  {
    label: BOARD_TRAIT_NAMES.zini, measurementId: 'zini', value: (s) => s.zini, setting: 'exactZiNi',
    has: (s) => typeof s.zini === 'number',
  },
  {
    label: BOARD_TRAIT_NAMES.hzini, measurementId: 'hzini', value: (s) => s.hzini, setting: 'exactHZiNi',
    has: (s) => typeof s.hzini === 'number',
  },
  {
    label: BOARD_TRAIT_NAMES.workSpread, measurementId: 'workSpread', setting: 'workSpreadTable',
    value: (s) => boardSpreadGroup(s),
    has: (s) => boardSpreadGroup(s) !== undefined,
  },
  {
    label: BOARD_TRAIT_NAMES.maxAdjacent, measurementId: 'maxAdjacent', setting: 'exactMaxNumber',
    value: (s) => s.maxAdjacent,
    has: (s) => typeof s.maxAdjacent === 'number',
  },
  {
    label: BOARD_TRAIT_NAMES.islandCount, measurementId: 'islandCount', setting: 'boardShapeTables',
    value: (s) => s.islandCount,
    has: (s) => typeof s.islandCount === 'number',
  },
  {
    label: BOARD_TRAIT_NAMES.largestIsland, measurementId: 'largestIsland', setting: 'largestIsland',
    value: (s) => s.largestIsland,
    has: (s) => typeof s.largestIsland === 'number',
  },
  {
    label: BOARD_TRAIT_NAMES.zeroCount, measurementId: 'zeroCount', setting: 'boardShapeTables',
    value: (s) => s.zeroCount,
    has: (s) => typeof s.zeroCount === 'number',
  },
  {
    label: BOARD_TRAIT_NAMES.zeroOneShare, measurementId: 'zeroOneShare', setting: 'zeroOneShareTable', xTickUnit: '%',
    value: (s) => boardShareGroup(s, 'zeroOpenedZeroOneCells'),
    has: (s) => boardFractionOf(s, 'zeroOpenedZeroOneCells') !== undefined,
  },
  {
    label: BOARD_TRAIT_NAMES.zeroOpeningCoverage, measurementId: 'zeroOpeningCoverage', setting: 'zeroOpeningTable', xTickUnit: '%',
    value: (s) => boardShareGroup(s, 'zeroOpenedCells'),
    has: (s) => boardFractionOf(s, 'zeroOpenedCells') !== undefined,
  },
];

// A chart's eligible wins. The finite check is a final guard against
// malformed ratios reaching SVG axis math.
function msPerBv3Of(record) {
  const bv3 = solvedBv3Of(record);
  return bv3 > 0 ? record.timeMs / bv3 : undefined;
}

function averageEligibleWins(spec, wins, yOf = secondsOf) {
  return wins.filter((win) =>
    (!spec.has || spec.has(win)) && Number.isFinite(spec.value(win)) && Number.isFinite(yOf(win)));
}

// Bucket eligible wins by the spec's value and average each bucket's y value
// (ms / 3BV for your perf, win time in seconds for board traits).
function averagePoints(spec, wins, yOf = secondsOf) {
  const groups = new Map();
  for (const win of averageEligibleWins(spec, wins, yOf)) {
    const key = spec.value(win);
    const group = groups.get(key) || {
      x: key, totalY: 0, count: 0, newestEndedAt: -Infinity,
    };
    group.totalY += yOf(win);
    group.count += 1;
    group.newestEndedAt = Math.max(group.newestEndedAt, win.endedAt);
    groups.set(key, group);
  }
  return [...groups.values()].map((group) => ({
    x: group.x,
    averageY: group.totalY / group.count,
    endedAt: group.newestEndedAt,
  }));
}

// Bucket all finished games (wins AND losses) by the spec's value and
// compute each bucket's win percentage: the winrate mode's points.
function winratePoints(spec, records) {
  const groups = new Map();
  for (const r of records) {
    if (!lossesRecordedFor(r)) continue;
    if (spec.has && !spec.has(r)) continue;
    const value = spec.value(r);
    if (!Number.isFinite(value)) continue;
    const group = groups.get(value)
      || { x: value, wins: 0, games: 0, newestEndedAt: -Infinity };
    group.games += 1;
    if (r.outcome === 'win') group.wins += 1;
    group.newestEndedAt = Math.max(group.newestEndedAt, r.endedAt);
    groups.set(value, group);
  }
  return [...groups.values()].map((group) => ({
    x: group.x,
    winratePct: 100 * group.wins / group.games,
    endedAt: group.newestEndedAt,
  }));
}

// The property charts' three vertical readings (requested 2026-08-30):
// bucket-average pace (ms / 3BV on your perf, win time on board traits),
// every win's value, and win percentage per value.
// Each game-data side has its own saved mode, chosen once on that section.
// AVERAGE_CHART_MODES lives with its setting in settings-core.js.

function chartModeSelect(modeField) {
  const perf = modeField === 'perfChartMode';
  const select = document.createElement('select');
  select.className = 'avg-mode-select';
  select.setAttribute('aria-label',
    (perf ? 'your perf' : 'board traits') + ' chart mode');
  select.title = perf
    ? 'average ms per 3BV per value, every individual win\u2019s ms per 3BV, '
      + 'or the share of games won per value'
    : 'average win time per value, every individual win time, '
      + 'or the share of games won per value';
  for (const [id, label] of AVERAGE_CHART_MODES) {
    const option = document.createElement('option');
    option.value = id;
    option.textContent = label;
    select.appendChild(option);
  }
  select.value = settings[modeField];
  select.addEventListener('change', () => {
    settings[modeField] = select.value;
    saveSettings();
    if (renderedResult !== null) {
      renderResult(renderedResult.record, renderedResult.modeRecords, renderedResult.options);
    }
  });
  return select;
}

// Only what the title and axes leave open: the colors' key and a caveat.
function averageChartHelp(mode) {
  if (mode === 'winrate') {
    return 'Values seen in only a game or two swing to 0% or 100% easily; trust '
      + 'the middle of the chart, where each value has many games. Counts games '
      + 'from 2026-08-20 04:34 UTC onward, when losses began recording.';
  }
  return (mode === 'distribution' ? 'Dot color is the win\u2019s age' : 'Dot color is the age of the newest win at that value')
    + ' (see the legend at the bottom of the relationship charts). Dashed lines are outlier-resistant '
    + 'Theil\u2013Sen trend fits: teal over all wins, blue over today\u2019s.';
}

// One property chart in the selected mode. Board-trait charts use raw win
// time in seconds ("time by X", "times by X"); your-perf charts normalize
// solve time by solved 3BV ("ms / 3BV by X", "game ms / 3BV by X") so board
// size does not confound play measurements. Both share "winrate by X".
function averageScatterData(spec, wins, allRecords, record, historyView, mode, referenceMs, yMetric = 'time') {
  const msPerBv3 = yMetric === 'msPerBv3';
  const yOf = msPerBv3 ? msPerBv3Of : secondsOf;
  const todayStart = startOfDay(referenceMs);
  const selected = !historyView && (!spec.has || spec.has(record)) && Number.isFinite(spec.value(record));
  let points, todayPairs, currentIndex, title, yLabel;
  if (mode === 'winrate') {
    if (spec.winBound) return null;
    const groups = winratePoints(spec, allRecords);
    if (groups.length < 2) return null;
    points = groups.map((p) => ({ x: p.x, y: p.winratePct, endedAt: p.endedAt }));
    currentIndex = selected && lossesRecordedFor(record) ? points.findIndex((p) => p.x === spec.value(record)) : -1;
    title = 'winrate by '; yLabel = 'winrate';
  } else {
    const eligible = averageEligibleWins(spec, wins, yOf);
    if (eligible.length < 2) return null;
    if (mode === 'distribution') {
      points = eligible.map((w) => ({ x: spec.value(w), y: yOf(w), endedAt: w.endedAt }));
      todayPairs = points.filter((p) => p.endedAt >= todayStart).map((p) => [p.x, p.y]);
      currentIndex = selected ? eligible.indexOf(record) : -1;
      title = msPerBv3 ? 'game ms / 3BV by ' : 'times by ';
      yLabel = msPerBv3 ? 'ms / 3BV' : 'time';
    } else {
      points = averagePoints(spec, eligible, yOf).map((p) => ({ x: p.x, y: p.averageY, endedAt: p.endedAt }));
      todayPairs = averagePoints(spec, eligible.filter((w) => w.endedAt >= todayStart), yOf)
        .map((p) => [p.x, p.averageY]);
      currentIndex = selected ? points.findIndex((p) => p.x === spec.value(record)) : -1;
      title = msPerBv3 ? 'ms / 3BV by ' : 'time by ';
      yLabel = msPerBv3 ? 'average ms / 3BV' : 'average time';
    }
  }
  return { points, currentIndex, referenceMs, yLabel,
    opts: { title: title + spec.label, yTickUnit: mode === 'winrate' ? '%' : (msPerBv3 ? 'ms' : 's'),
      help: averageChartHelp(mode), xTickUnit: spec.xTickUnit, trimY: mode === 'distribution',
      ...(mode === 'winrate' ? {} : { trendLines: fitTrendLines(points.map((p) => [p.x, p.y]), todayPairs) }) } };
}

// gameDataRows are the band's rows for the same result; a chart of a plotted
// measurement repeats this game's value and standing in its heading.
function buildAverageScatter(spec, model, gameDataRows) {
  if (model === null) return null;
  const { points, currentIndex, referenceMs, yLabel, opts } = model;
  const chart = buildScatter(points, currentIndex < 0 ? null : points[currentIndex], (p) => p.x, (p) => p.y,
    spec.label, yLabel, '', (p) => ageInfo(referenceMs, p.endedAt),
    { ...opts, ...(opts.trendLines ? { trendLines: Promise.resolve(opts.trendLines) } : {}) });
  if (spec.setting) attachResultHideMenu(chart, 'shownThings.' + spec.setting);
  if (spec.measurementId === undefined) return chart;
  chart.dataset.measurement = spec.measurementId;
  const row = gameDataRows.find((r) => r.metricId === spec.measurementId && !r.scoped);
  if (row) chart.querySelector('h4').firstChild.after(gameDataChartChip(row));
  return chart;
}

function scatterPlotData(points, trimY) {
  let shown = points, hiddenCount = 0, hiddenMax = 0;
  if (trimY && points.length >= 8) {
    const sorted = points.map((p) => p.y).sort((a, b) => a - b);
    const q = (p) => {
      const at = (sorted.length - 1) * p, lo = Math.floor(at);
      return sorted[lo] + (at - lo) * (sorted[Math.min(lo + 1, sorted.length - 1)] - sorted[lo]);
    };
    const fence = q(.75) + 1.5 * (q(.75) - q(.25));
    shown = [];
    for (const point of points) {
      if (point.y <= fence || point.current) shown.push(point);
      else { hiddenCount++; hiddenMax = Math.max(hiddenMax, point.y); }
    }
  }
  let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity;
  for (const { x, y } of shown) {
    xMin = Math.min(xMin, x); xMax = Math.max(xMax, x);
    yMin = Math.min(yMin, y); yMax = Math.max(yMax, y);
  }
  return { shown, hiddenCount, hiddenMax, xMin, xMax, yMin, yMax };
}
