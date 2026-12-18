'use strict';

// The settings page uses the registry's validators without placing boards.
// Only CommonJS consumers need to load the solver here; the game page loads it.
if (typeof module !== 'undefined' && module.exports && typeof Solver === 'undefined') {
  globalThis.Solver = require('./solver.js');
}

// Board generators: the algorithms that turn (width, height, mines,
// safeIndex, rng, params) into a mine map. The generator plus its exact
// parameter values are part of the top score key — boards made by
// different generators (or the same generator tuned differently) never
// share a ranking list. Every generator draws all of its randomness from
// the passed rng, so a stored seed plus the generator id, parameter
// values, and version string replays the placement exactly.
//
// safeIndex is the first-clicked cell (never mined) — or null in the
// Board lab, where boards are generated without a first click.

function generatorSmoothstep(t) {
  return t * t * (3 - 2 * t);
}

// One octave of value noise: a lattice of rng values in [-1, 1] at the
// given per-axis wavelengths (in cells), sampled with bilinear
// smoothstep interpolation. Unequal wavelengths stretch the features
// (anisotropy: streaks and bands).
function valueNoiseOctave(width, height, rng, wavelengthX, wavelengthY) {
  const latticeWidth = Math.floor(width / wavelengthX) + 2;
  const latticeHeight = Math.floor(height / wavelengthY) + 2;
  const lattice = new Float64Array(latticeWidth * latticeHeight);
  for (let i = 0; i < lattice.length; i++) lattice[i] = rng() * 2 - 1;
  const out = new Float64Array(width * height);
  for (let y = 0; y < height; y++) {
    const gy = y / wavelengthY;
    const y0 = Math.floor(gy);
    const ty = generatorSmoothstep(gy - y0);
    for (let x = 0; x < width; x++) {
      const gx = x / wavelengthX;
      const x0 = Math.floor(gx);
      const tx = generatorSmoothstep(gx - x0);
      const a = lattice[y0 * latticeWidth + x0];
      const b = lattice[y0 * latticeWidth + x0 + 1];
      const c = lattice[(y0 + 1) * latticeWidth + x0];
      const d = lattice[(y0 + 1) * latticeWidth + x0 + 1];
      out[y * width + x] = a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty;
    }
  }
  return out;
}

// Standardize a field to mean 0, sd 1 in place, so exponential contrast
// means the same thing whatever produced the field. An exactly constant
// field (possible only when one lattice sample covers everything)
// becomes all zeros: equal weights, which is what featureless means.
function standardizeField(field) {
  let mean = 0;
  for (let i = 0; i < field.length; i++) mean += field[i];
  mean /= field.length;
  let variance = 0;
  for (let i = 0; i < field.length; i++) {
    variance += (field[i] - mean) * (field[i] - mean);
  }
  const sd = Math.sqrt(variance / field.length);
  for (let i = 0; i < field.length; i++) {
    field[i] = sd === 0 ? 0 : (field[i] - mean) / sd;
  }
  return field;
}

// Fractal (octave-summed) value noise whose power spectrum approximates
// 1/f^alpha: octave o sits at wavelength scale/2^o with amplitude
// persistence^o, and persistence = 2^(-alpha/2) gives spectral slope
// alpha. stretch is log2 of the x:y wavelength ratio (0 = isotropic,
// positive = horizontal streaks, negative = vertical). Standardized.
function fractalField(width, height, rng, alpha, scale, stretch) {
  const field = new Float64Array(width * height);
  const persistence = Math.pow(2, -alpha / 2);
  let amplitude = 1;
  let wavelengthX = scale * Math.pow(2, stretch / 2);
  let wavelengthY = scale * Math.pow(2, -stretch / 2);
  while (Math.max(wavelengthX, wavelengthY) >= 1) {
    const octave = valueNoiseOctave(width, height, rng, wavelengthX, wavelengthY);
    for (let i = 0; i < field.length; i++) field[i] += amplitude * octave[i];
    amplitude *= persistence;
    wavelengthX /= 2;
    wavelengthY /= 2;
  }
  return standardizeField(field);
}

// Exact weighted sampling without replacement over an explicit cell list
// (Efraimidis-Spirakis: the `count` cells with the largest ln(u)/w win).
// Marks the winners in mineAt.
function weightedSampleInto(mineAt, cellList, count, rng, weightOf) {
  if (count > cellList.length) {
    throw new Error('more mines than placeable cells');
  }
  const keys = new Float64Array(cellList.length);
  const order = [];
  for (let k = 0; k < cellList.length; k++) {
    keys[k] = Math.log(rng()) / weightOf(cellList[k]);
    order.push(k);
  }
  order.sort((a, b) => keys[b] - keys[a]);
  for (let k = 0; k < count; k++) mineAt[cellList[order[k]]] = true;
}

// Best-candidate placement (Mitchell): each mine auditions `spread`
// uniform candidates among the free cells and takes the one with the
// highest score. nearest[] holds each cell's squared distance to its
// closest placed mine (Infinity before the first), relaxed after every
// placement; scoreOf reads it. Mutates mineAt, nearest, and free.
function bestCandidatePlace(mineAt, nearest, free, count, spread, rng, width, scoreOf) {
  if (count > free.length) {
    throw new Error('more mines than placeable cells');
  }
  const n = mineAt.length;
  for (let m = 0; m < count; m++) {
    let bestSlot = -1;
    let bestScore = -1;
    const auditions = Math.min(spread, free.length);
    for (let c = 0; c < auditions; c++) {
      const slot = Math.floor(rng() * free.length);
      const score = scoreOf(free[slot]);
      if (score > bestScore) {
        bestScore = score;
        bestSlot = slot;
      }
    }
    const chosen = free[bestSlot];
    free[bestSlot] = free[free.length - 1];
    free.pop();
    mineAt[chosen] = true;
    const cx = chosen % width;
    const cy = (chosen - cx) / width;
    for (let i = 0; i < n; i++) {
      const dx = i % width - cx;
      const dy = (i - i % width) / width - cy;
      const d = dx * dx + dy * dy;
      if (d < nearest[i]) nearest[i] = d;
    }
  }
}

function freeCellList(n, safeIndex) {
  const free = [];
  for (let i = 0; i < n; i++) {
    if (i !== safeIndex) free.push(i);
  }
  return free;
}

// Colored-noise placement: cell weights exp(contrast * field), drawn as
// an exact weighted sample without replacement.
function coloredNoisePlacement(width, height, mineCount, safeIndex, rng, params) {
  const n = width * height;
  const field = fractalField(width, height, rng, params.alpha, params.scale, params.stretch);
  const mineAt = new Array(n).fill(false);
  weightedSampleInto(mineAt, freeCellList(n, safeIndex), mineCount, rng,
    (cell) => Math.exp(params.contrast * field[cell]));
  return mineAt;
}

// Blue-noise placement: best-candidate scored purely by distance to the
// nearest placed mine. spread 1 is exactly uniform; larger values
// spread the mines more evenly.
function blueNoisePlacement(width, height, mineCount, safeIndex, rng, params) {
  const n = width * height;
  const mineAt = new Array(n).fill(false);
  const nearest = new Float64Array(n).fill(Infinity);
  bestCandidatePlace(mineAt, nearest, freeCellList(n, safeIndex), mineCount,
    params.spread, rng, width, (cell) => nearest[cell]);
  return mineAt;
}

// Green-noise placement: a single mid-frequency octave (band-pass — the
// halftoning literature's green noise), so mine clumps have one
// characteristic size with even spacing between clumps.
function greenNoisePlacement(width, height, mineCount, safeIndex, rng, params) {
  const n = width * height;
  const field = standardizeField(
    valueNoiseOctave(width, height, rng, params.scale, params.scale));
  const mineAt = new Array(n).fill(false);
  weightedSampleInto(mineAt, freeCellList(n, safeIndex), mineCount, rng,
    (cell) => Math.exp(params.contrast * field[cell]));
  return mineAt;
}

// Stippled placement: a smooth density field (red-noise slope, large
// features) rendered with stippling's local evenness — best-candidate
// scored by nearest-distance x density, so dense regions accept tighter
// spacing and sparse regions demand wider spacing.
function stippledPlacement(width, height, mineCount, safeIndex, rng, params) {
  const n = width * height;
  const field = fractalField(width, height, rng, 2, params.scale, 0);
  const density = new Float64Array(n);
  for (let i = 0; i < n; i++) density[i] = Math.exp(params.contrast * field[i]);
  const mineAt = new Array(n).fill(false);
  const nearest = new Float64Array(n).fill(Infinity);
  bestCandidatePlace(mineAt, nearest, freeCellList(n, safeIndex), mineCount,
    params.spread, rng, width, (cell) => nearest[cell] * density[cell]);
  return mineAt;
}

//-------LETTERFORMS (a 5x7 uppercase pixel font, mines follow the strokes)-------

const LETTERFORM_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const LETTERFORMS = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11100', '10010', '10001', '10001', '10001', '10010', '11100'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01111'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  J: ['00111', '00010', '00010', '00010', '00010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '01010', '00100', '00100', '00100', '01010', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
};

// Letterforms placement: rng picks `letters` random uppercase letters
// (deterministic from the seed, like the rest of the layout), rasterizes
// each into an equal horizontal slot of the board, and weights stroke
// cells exp(contrast) against 1 elsewhere — the solved board spells the
// letters in mines.
function letterformsPlacement(width, height, mineCount, safeIndex, rng, params) {
  const n = width * height;
  const letterCount = params.letters;
  const chosen = [];
  for (let k = 0; k < letterCount; k++) {
    chosen.push(LETTERFORM_ALPHABET[Math.floor(rng() * LETTERFORM_ALPHABET.length)]);
  }
  const slotWidth = width / letterCount;
  const margin = 0.08;
  const inStroke = (x, y) => {
    const slot = Math.min(letterCount - 1, Math.floor(x / slotWidth));
    const u = (x + 0.5 - slot * slotWidth) / slotWidth;
    const v = (y + 0.5) / height;
    if (u < margin || u >= 1 - margin || v < margin || v >= 1 - margin) return false;
    const col = Math.floor((u - margin) / (1 - 2 * margin) * 5);
    const row = Math.floor((v - margin) / (1 - 2 * margin) * 7);
    return LETTERFORMS[chosen[slot]][row][col] === '1';
  };
  const strokeWeight = Math.exp(params.contrast);
  const mineAt = new Array(n).fill(false);
  weightedSampleInto(mineAt, freeCellList(n, safeIndex), mineCount, rng,
    (cell) => inStroke(cell % width, (cell - cell % width) / width) ? strokeWeight : 1);
  return mineAt;
}

//-------WEIRD NORMAL SEEDS (exact uniform draws conditioned on rare traits)-------

// Exact log(n!) lookup, grown lazily as board sizes ask for it.
const LOG_FACT = [0, 0];

function ensureLogFact(n) {
  while (LOG_FACT.length <= n) {
    LOG_FACT.push(LOG_FACT[LOG_FACT.length - 1] + Math.log(LOG_FACT.length));
  }
}

function logChoose(n, k) {
  if (n < 0 || k < 0 || k > n) return -Infinity;
  ensureLogFact(n);
  return LOG_FACT[n] - LOG_FACT[k] - LOG_FACT[n - k];
}

function logSumExp(values) {
  let max = -Infinity;
  for (let i = 0; i < values.length; i++) {
    if (values[i] > max) max = values[i];
  }
  if (max === -Infinity) return -Infinity;
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    if (values[i] !== -Infinity) sum += Math.exp(values[i] - max);
  }
  return max + Math.log(sum);
}

function pickWeightedIndex(logWeights, rng) {
  let max = -Infinity;
  for (let i = 0; i < logWeights.length; i++) {
    if (logWeights[i] > max) max = logWeights[i];
  }
  if (max === -Infinity) throw new Error('no weighted group has positive weight');
  let total = 0;
  const scaled = new Float64Array(logWeights.length);
  for (let i = 0; i < logWeights.length; i++) {
    if (logWeights[i] !== -Infinity) {
      const w = Math.exp(logWeights[i] - max);
      scaled[i] = w;
      total += w;
    }
  }
  const target = rng() * total;
  let acc = 0;
  let lastValid = -1;
  for (let i = 0; i < scaled.length; i++) {
    if (scaled[i] === 0) continue;
    lastValid = i;
    acc += scaled[i];
    if (acc >= target) return i;
  }
  return lastValid;
}

function shufflePickInto(mineAt, pool, count, rng) {
  if (count < 0 || count > pool.length) {
    throw new Error('more mines than placeable cells');
  }
  if (count === 0) return;
  const arr = pool.slice();
  for (let i = 0; i < count; i++) {
    const j = i + Math.floor(rng() * (arr.length - i));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
    mineAt[arr[i]] = true;
  }
}

const DIRS8 = [
  [-1, -1], [0, -1], [1, -1],
  [-1, 0],           [1, 0],
  [-1, 1],  [0, 1],  [1, 1],
];

// Counts safe interior cells whose 8-neighbor mine count equals `target`
// (for target 7 or 8, boundary cells can have at most 5 neighbors).
function countInteriorAdjacentValue(width, height, mineAt, target) {
  let matches = 0;
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const idx = row + x;
      if (mineAt[idx]) continue;
      let adj = 0;
      for (let d = 0; d < 8; d++) {
        if (mineAt[idx + DIRS8[d][1] * width + DIRS8[d][0]]) adj++;
      }
      if (adj === target) matches++;
    }
  }
  return matches;
}

// Fill remaining `extra` mines uniformly outside `reserved` (safeIndex + witness cells).
function completeWitnessPlacement(width, height, mineCount, reservedMines, reservedSafes, rng) {
  const n = width * height;
  const mineAt = new Array(n).fill(false);
  const blocked = new Uint8Array(n);
  for (const idx of reservedMines) {
    mineAt[idx] = true;
    blocked[idx] = 1;
  }
  for (const idx of reservedSafes) blocked[idx] = 1;
  const free = [];
  for (let i = 0; i < n; i++) {
    if (!blocked[i]) free.push(i);
  }
  shufflePickInto(mineAt, free, mineCount - reservedMines.length, rng);
  return mineAt;
}

const PLAIN_REJECTION_CAP = 128;

// Exact uniform placement conditioned on having at least one 8.
function weirdEightInfeasible(width, height, mineCount) {
  if (width < 3 || height < 3) return 'Needs at least a 3\u00d73 board for an 8.';
  if (mineCount < 8) return 'Needs at least 8 mines for an 8.';
  if (mineCount > width * height - 1) return 'Needs at least 1 safe square for an 8.';
  return null;
}

function weirdEightPlacement(width, height, mineCount, safeIndex, rng) {
  const n = width * height;
  const sx = safeIndex === null ? -1 : safeIndex % width;
  const sy = safeIndex === null ? -1 : (safeIndex - sx) / width;
  const entries = [];
  const logWs = [];
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const c = y * width + x;
      if (safeIndex !== null && safeIndex !== c
          && Math.abs(sx - x) <= 1 && Math.abs(sy - y) <= 1) {
        continue;
      }
      const fixedSafes = (safeIndex === null || safeIndex === c) ? 1 : 2;
      const logW = logChoose(n - 8 - fixedSafes, mineCount - 8);
      if (logW === -Infinity) continue;
      entries.push({ x, y, c });
      logWs.push(logW);
    }
  }
  if (entries.length === 0) {
    throw new Error('this board size and mine count cannot hold an 8');
  }
  const placeable = safeIndex === null ? n : n - 1;
  const expected = Math.exp(logSumExp(logWs) - logChoose(placeable, mineCount));
  if (expected >= 0.5) {
    for (let t = 0; t < PLAIN_REJECTION_CAP; t++) {
      const candidate = Solver.randomPlacement(width, height, mineCount, safeIndex, rng);
      if (countInteriorAdjacentValue(width, height, candidate, 8) >= 1) return candidate;
    }
  }
  for (;;) {
    const entry = entries[pickWeightedIndex(logWs, rng)];
    const reservedMines = DIRS8.map(([dx, dy]) => (entry.y + dy) * width + (entry.x + dx));
    const reservedSafes = safeIndex === null || safeIndex === entry.c ? [entry.c] : [entry.c, safeIndex];
    const mineAt = completeWitnessPlacement(width, height, mineCount, reservedMines, reservedSafes, rng);
    const k = countInteriorAdjacentValue(width, height, mineAt, 8);
    if (k === 1 || rng() * k < 1) return mineAt;
  }
}

// Exact uniform placement conditioned on having at least one 7.
function weirdSevenInfeasible(width, height, mineCount) {
  if (width < 3 || height < 3) return 'Needs at least a 3\u00d73 board for a 7.';
  if (mineCount < 7) return 'Needs at least 7 mines for a 7.';
  if (mineCount > width * height - 2) return 'Needs at least 2 safe squares for a 7.';
  return null;
}

function weirdSevenPlacement(width, height, mineCount, safeIndex, rng) {
  const n = width * height;
  const iw = width - 2;
  const ih = height - 2;
  const sx = safeIndex === null ? -1 : safeIndex % width;
  const sy = safeIndex === null ? -1 : (safeIndex - sx) / width;

  // Hit witnesses have safeIndex already among {c, s}; plain witnesses keep safeIndex outside N(c).
  const hitList = [];
  const hitSet = new Set();
  if (safeIndex !== null) {
    for (let dy = -1; dy <= 1; dy++) {
      const y = sy + dy;
      if (y < 1 || y > height - 2) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const x = sx + dx;
        if (x < 1 || x > width - 2) continue;
        const c = y * width + x;
        hitSet.add(c);
        if (c === safeIndex) {
          for (let d = 0; d < 8; d++) hitList.push([x, y, d]);
        } else {
          const dir = DIRS8.findIndex(([ox, oy]) => x + ox === sx && y + oy === sy);
          hitList.push([x, y, dir]);
        }
      }
    }
  }
  const hitCount = safeIndex === null ? iw * ih * 8 : hitList.length;
  const plainCount = safeIndex === null ? 0 : (iw * ih - hitSet.size) * 8;
  const groups = [];
  if (hitCount > 0) {
    const unitLog = logChoose(n - 9, mineCount - 7);
    if (unitLog !== -Infinity) groups.push({ kind: 'hit', logW: Math.log(hitCount) + unitLog });
  }
  if (plainCount > 0) {
    const unitLog = logChoose(n - 10, mineCount - 7);
    if (unitLog !== -Infinity) groups.push({ kind: 'plain', logW: Math.log(plainCount) + unitLog });
  }
  if (groups.length === 0) {
    throw new Error('this board size and mine count cannot hold a 7');
  }

  const placeable = safeIndex === null ? n : n - 1;
  const groupLogWs = groups.map((g) => g.logW);
  const expected = Math.exp(logSumExp(groupLogWs) - logChoose(placeable, mineCount));
  if (expected >= 0.5) {
    for (let t = 0; t < PLAIN_REJECTION_CAP; t++) {
      const candidate = Solver.randomPlacement(width, height, mineCount, safeIndex, rng);
      if (countInteriorAdjacentValue(width, height, candidate, 7) >= 1) return candidate;
    }
  }

  const plainCells = (plainCount > 0 && iw * ih <= 64)
    ? (() => {
      const list = [];
      for (let y = 1; y < height - 1; y++) {
        for (let x = 1; x < width - 1; x++) {
          if (!hitSet.has(y * width + x)) list.push([x, y]);
        }
      }
      return list;
    })()
    : null;

  for (;;) {
    const group = groups[pickWeightedIndex(groupLogWs, rng)];
    let cx, cy, dir;
    if (group.kind === 'hit') {
      if (safeIndex === null) {
        cx = 1 + Math.floor(rng() * iw);
        cy = 1 + Math.floor(rng() * ih);
        dir = Math.floor(rng() * 8);
      } else {
        [cx, cy, dir] = hitList[Math.floor(rng() * hitList.length)];
      }
    } else {
      if (plainCells !== null) {
        [cx, cy] = plainCells[Math.floor(rng() * plainCells.length)];
      } else {
        for (;;) {
          cx = 1 + Math.floor(rng() * iw);
          cy = 1 + Math.floor(rng() * ih);
          if (!hitSet.has(cy * width + cx)) break;
        }
      }
      dir = Math.floor(rng() * 8);
    }
    const reservedMines = [];
    for (let d = 0; d < 8; d++) {
      if (d !== dir) reservedMines.push((cy + DIRS8[d][1]) * width + (cx + DIRS8[d][0]));
    }
    const sCell = (cy + DIRS8[dir][1]) * width + (cx + DIRS8[dir][0]);
    const cCell = cy * width + cx;
    const reservedSafes = safeIndex === null ? [cCell, sCell] : [cCell, sCell, safeIndex];
    const mineAt = completeWitnessPlacement(width, height, mineCount, reservedMines, reservedSafes, rng);
    const k = countInteriorAdjacentValue(width, height, mineAt, 7);
    if (k === 1 || rng() * k < 1) return mineAt;
  }
}

// Precompute the 12 canonical relative offsets and 312 compatible overlapping
// pairs of two 7s whose 3x3 boxes intersect.
const OVERLAP_OFFSETS = [];
for (let dy = 0; dy <= 2; dy++) {
  for (let dx = -2; dx <= 2; dx++) {
    if (dy === 0 && dx <= 0) continue;
    OVERLAP_OFFSETS.push([dx, dy]);
  }
}

const OVERLAP_SEVEN_TEMPLATES = (() => {
  const templates = [];
  for (const [dx, dy] of OVERLAP_OFFSETS) {
    for (let d1 = 0; d1 < 8; d1++) {
      const s1x = DIRS8[d1][0];
      const s1y = DIRS8[d1][1];
      for (let d2 = 0; d2 < 8; d2++) {
        const s2x = dx + DIRS8[d2][0];
        const s2y = dy + DIRS8[d2][1];
        const safesMap = new Map();
        for (const [rx, ry] of [[0, 0], [s1x, s1y], [dx, dy], [s2x, s2y]]) {
          safesMap.set(rx + ',' + ry, [rx, ry]);
        }
        const minesMap = new Map();
        let clash = false;
        for (let d = 0; d < 8; d++) {
          if (d === d1) continue;
          const rx = DIRS8[d][0];
          const ry = DIRS8[d][1];
          const k = rx + ',' + ry;
          if (safesMap.has(k)) { clash = true; break; }
          minesMap.set(k, [rx, ry]);
        }
        if (clash) continue;
        for (let d = 0; d < 8; d++) {
          if (d === d2) continue;
          const rx = dx + DIRS8[d][0];
          const ry = dy + DIRS8[d][1];
          const k = rx + ',' + ry;
          if (safesMap.has(k)) { clash = true; break; }
          minesMap.set(k, [rx, ry]);
        }
        if (clash) continue;
        templates.push({
          dx,
          dy,
          d1,
          d2,
          minesRel: [...minesMap.values()],
          safesRel: [...safesMap.values()],
          mReq: minesMap.size,
          sReq: safesMap.size,
        });
      }
    }
  }
  return templates;
})();

function weirdMultiSevenInfeasible(width, height, mineCount) {
  if (width < 3 || height < 3 || (width < 4 && height < 4)) {
    return 'Needs at least a 4\u00d73 or 3\u00d74 board for two 7s.';
  }
  if (mineCount < 10) return 'Needs at least 10 mines for two 7s.';
  if (mineCount > width * height - 2) return 'Needs at least 2 safe squares for two 7s.';
  return null;
}

function interiorNeighborsIn5x5(x, y, width, height) {
  const x0 = Math.max(1, x - 2);
  const x1 = Math.min(width - 2, x + 2);
  const y0 = Math.max(1, y - 2);
  const y1 = Math.min(height - 2, y + 2);
  return (x1 - x0 + 1) * (y1 - y0 + 1) - 1;
}

// Exact uniform placement conditioned on having at least two 7s.
function weirdMultiSevenPlacement(width, height, mineCount, safeIndex, rng) {
  const n = width * height;
  const iw = width - 2;
  const ih = height - 2;
  if (iw <= 0 || ih <= 0) {
    throw new Error('this board size and mine count cannot hold two 7s');
  }
  const numI = iw * ih;
  const sx = safeIndex === null ? -1 : safeIndex % width;
  const sy = safeIndex === null ? -1 : (safeIndex - sx) / width;

  const groups = [];
  const groupLogWs = [];

  for (const T of OVERLAP_SEVEN_TEMPLATES) {
    if (T.mReq > mineCount) continue;
    const xLo = 1 + Math.max(0, -T.dx);
    const xHi = width - 2 - Math.max(0, T.dx);
    const yLo = 1 + Math.max(0, -T.dy);
    const yHi = height - 2 - Math.max(0, T.dy);
    if (xLo > xHi || yLo > yHi) continue;
    const boxW = xHi - xLo + 1;
    const boxH = yHi - yLo + 1;
    const totalBox = boxW * boxH;

    if (safeIndex === null) {
      const unitLog = logChoose(n - T.mReq - T.sReq, mineCount - T.mReq);
      if (unitLog !== -Infinity) {
        groups.push({ kind: 'overlap-all', T, xLo, xHi, yLo, yHi });
        groupLogWs.push(Math.log(totalBox) + unitLog);
      }
      continue;
    }

    const blockedSet = new Set();
    for (const [rx, ry] of T.minesRel) {
      const ax = sx - rx;
      const ay = sy - ry;
      if (ax >= xLo && ax <= xHi && ay >= yLo && ay <= yHi) blockedSet.add(ay * width + ax);
    }
    const safeHitList = [];
    const safeHitSet = new Set();
    for (const [rx, ry] of T.safesRel) {
      const ax = sx - rx;
      const ay = sy - ry;
      if (ax >= xLo && ax <= xHi && ay >= yLo && ay <= yHi) {
        const key = ay * width + ax;
        if (!safeHitSet.has(key)) {
          safeHitSet.add(key);
          safeHitList.push([ax, ay]);
        }
      }
    }
    if (safeHitList.length > 0) {
      const unitLog = logChoose(n - T.mReq - T.sReq, mineCount - T.mReq);
      if (unitLog !== -Infinity) {
        groups.push({ kind: 'overlap-hit', T, safeHitList });
        groupLogWs.push(Math.log(safeHitList.length) + unitLog);
      }
    }
    const nPlain = totalBox - blockedSet.size - safeHitList.length;
    if (nPlain > 0) {
      const unitLog = logChoose(n - T.mReq - T.sReq - 1, mineCount - T.mReq);
      if (unitLog !== -Infinity) {
        groups.push({
          kind: 'overlap-plain', T, xLo, xHi, yLo, yHi, totalBox, blockedSet, safeHitSet,
        });
        groupLogWs.push(Math.log(nPlain) + unitLog);
      }
    }
  }

  let B = [];
  let bSet = new Set();
  if (mineCount >= 14) {
    let overlapAll = 0;
    for (const [dx, dy] of OVERLAP_OFFSETS) {
      overlapAll += Math.max(0, iw - Math.abs(dx)) * Math.max(0, ih - dy);
    }
    if (safeIndex !== null) {
      for (let dy = -1; dy <= 1; dy++) {
        const y = sy + dy;
        if (y < 1 || y > height - 2) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const x = sx + dx;
          if (x < 1 || x > width - 2) continue;
          const cell = y * width + x;
          bSet.add(cell);
          const hitWays = cell === safeIndex ? 8 : 1;
          const fixedDir = cell === safeIndex
            ? -1
            : DIRS8.findIndex(([ox, oy]) => x + ox === sx && y + oy === sy);
          B.push({ x, y, cell, hitWays, fixedDir, availA: 0 });
        }
      }
    }
    const numA = numI - B.length;
    let overlapBA = 0;
    let totalHitCount = 0;
    for (const entry of B) {
      const aIn5x5 = interiorNeighborsIn5x5(entry.x, entry.y, width, height) - (B.length - 1);
      entry.availA = numA - aIn5x5;
      overlapBA += aIn5x5;
      totalHitCount += entry.availA * entry.hitWays * 8;
    }
    const overlapBB = B.length * (B.length - 1) / 2;
    const overlapInA = overlapAll - overlapBA - overlapBB;
    const disjointPairsInA = numA * (numA - 1) / 2 - overlapInA;

    if (totalHitCount > 0) {
      const unitLog = logChoose(n - 18, mineCount - 14);
      if (unitLog !== -Infinity) {
        groups.push({ kind: 'disjoint-hit' });
        groupLogWs.push(Math.log(totalHitCount) + unitLog);
      }
    }
    if (disjointPairsInA > 0) {
      const sReq = safeIndex === null ? 4 : 5;
      const unitLog = logChoose(n - 14 - sReq, mineCount - 14);
      if (unitLog !== -Infinity) {
        groups.push({ kind: 'disjoint-plain' });
        groupLogWs.push(Math.log(disjointPairsInA * 64) + unitLog);
      }
    }
  }

  if (groups.length === 0) {
    throw new Error('this board size and mine count cannot hold two 7s');
  }

  const placeable = safeIndex === null ? n : n - 1;
  const expectedPairs = Math.exp(logSumExp(groupLogWs) - logChoose(placeable, mineCount));
  if (expectedPairs >= 0.5) {
    for (let t = 0; t < PLAIN_REJECTION_CAP; t++) {
      const candidate = Solver.randomPlacement(width, height, mineCount, safeIndex, rng);
      if (countInteriorAdjacentValue(width, height, candidate, 7) >= 2) return candidate;
    }
  }

  // Lazy caches for small boards where explicit sampling avoids rejection loops.
  let cachedACells = null;
  const aCells = () => {
    if (cachedACells !== null) return cachedACells;
    cachedACells = [];
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const cell = y * width + x;
        if (!bSet.has(cell)) cachedACells.push([x, y]);
      }
    }
    return cachedACells;
  };
  let cachedDisjointPairs = null;
  const smallDisjointPairs = () => {
    if (cachedDisjointPairs !== null) return cachedDisjointPairs;
    const list = aCells();
    const pairs = [];
    for (let i = 0; i < list.length; i++) {
      const [x1, y1] = list[i];
      for (let j = i + 1; j < list.length; j++) {
        const [x2, y2] = list[j];
        if (Math.max(Math.abs(x1 - x2), Math.abs(y1 - y2)) >= 3) pairs.push([x1, y1, x2, y2]);
      }
    }
    cachedDisjointPairs = pairs;
    return pairs;
  };

  for (;;) {
    const group = groups[pickWeightedIndex(groupLogWs, rng)];
    let reservedMines = [];
    let reservedSafes = safeIndex === null ? [] : [safeIndex];

    if (group.kind.startsWith('overlap-')) {
      const { T } = group;
      let ax, ay;
      if (group.kind === 'overlap-all') {
        ax = group.xLo + Math.floor(rng() * (group.xHi - group.xLo + 1));
        ay = group.yLo + Math.floor(rng() * (group.yHi - group.yLo + 1));
      } else if (group.kind === 'overlap-hit') {
        [ax, ay] = group.safeHitList[Math.floor(rng() * group.safeHitList.length)];
      } else {
        if (group.totalBox <= 64) {
          if (!group.plainList) {
            group.plainList = [];
            for (let y = group.yLo; y <= group.yHi; y++) {
              for (let x = group.xLo; x <= group.xHi; x++) {
                const key = y * width + x;
                if (!group.blockedSet.has(key) && !group.safeHitSet.has(key)) group.plainList.push([x, y]);
              }
            }
          }
          [ax, ay] = group.plainList[Math.floor(rng() * group.plainList.length)];
        } else {
          for (;;) {
            ax = group.xLo + Math.floor(rng() * (group.xHi - group.xLo + 1));
            ay = group.yLo + Math.floor(rng() * (group.yHi - group.yLo + 1));
            const key = ay * width + ax;
            if (!group.blockedSet.has(key) && !group.safeHitSet.has(key)) break;
          }
        }
      }
      reservedMines = T.minesRel.map(([rx, ry]) => (ay + ry) * width + (ax + rx));
      for (const [rx, ry] of T.safesRel) reservedSafes.push((ay + ry) * width + (ax + rx));
    } else if (group.kind === 'disjoint-hit') {
      let total = 0;
      for (const entry of B) total += entry.availA * entry.hitWays;
      let pick = Math.floor(rng() * total);
      let chosenB = B[B.length - 1];
      for (const entry of B) {
        const w = entry.availA * entry.hitWays;
        if (pick < w) { chosenB = entry; break; }
        pick -= w;
      }
      const db = chosenB.fixedDir >= 0 ? chosenB.fixedDir : Math.floor(rng() * 8);
      let ax, ay;
      if (numI <= 80) {
        if (!chosenB.availList) {
          chosenB.availList = aCells().filter(([x, y]) =>
            Math.max(Math.abs(x - chosenB.x), Math.abs(y - chosenB.y)) >= 3);
        }
        [ax, ay] = chosenB.availList[Math.floor(rng() * chosenB.availList.length)];
      } else {
        for (;;) {
          ax = 1 + Math.floor(rng() * iw);
          ay = 1 + Math.floor(rng() * ih);
          if (!bSet.has(ay * width + ax)
              && Math.max(Math.abs(ax - chosenB.x), Math.abs(ay - chosenB.y)) >= 3) break;
        }
      }
      const da = Math.floor(rng() * 8);
      for (let d = 0; d < 8; d++) {
        if (d !== db) reservedMines.push((chosenB.y + DIRS8[d][1]) * width + (chosenB.x + DIRS8[d][0]));
        if (d !== da) reservedMines.push((ay + DIRS8[d][1]) * width + (ax + DIRS8[d][0]));
      }
      reservedSafes.push(
        chosenB.cell,
        (chosenB.y + DIRS8[db][1]) * width + (chosenB.x + DIRS8[db][0]),
        ay * width + ax,
        (ay + DIRS8[da][1]) * width + (ax + DIRS8[da][0]),
      );
    } else {
      let x1, y1, x2, y2;
      if (numI <= 80) {
        const pairs = smallDisjointPairs();
        [x1, y1, x2, y2] = pairs[Math.floor(rng() * pairs.length)];
      } else {
        const list = aCells();
        for (;;) {
          [x1, y1] = list[Math.floor(rng() * list.length)];
          [x2, y2] = list[Math.floor(rng() * list.length)];
          if (Math.max(Math.abs(x1 - x2), Math.abs(y1 - y2)) >= 3) break;
        }
      }
      const d1 = Math.floor(rng() * 8);
      const d2 = Math.floor(rng() * 8);
      for (let d = 0; d < 8; d++) {
        if (d !== d1) reservedMines.push((y1 + DIRS8[d][1]) * width + (x1 + DIRS8[d][0]));
        if (d !== d2) reservedMines.push((y2 + DIRS8[d][1]) * width + (x2 + DIRS8[d][0]));
      }
      reservedSafes.push(
        y1 * width + x1,
        (y1 + DIRS8[d1][1]) * width + (x1 + DIRS8[d1][0]),
        y2 * width + x2,
        (y2 + DIRS8[d2][1]) * width + (x2 + DIRS8[d2][0]),
      );
    }

    const mineAt = completeWitnessPlacement(width, height, mineCount, reservedMines, reservedSafes, rng);
    const k = countInteriorAdjacentValue(width, height, mineAt, 7);
    const pairs = k * (k - 1) / 2;
    if (pairs === 1 || rng() * pairs < 1) return mineAt;
  }
}

// Symmetric region builders for imbalance weird seeds.
function collectBox(width, height, x0, x1, y0, y1) {
  const cells = [];
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) cells.push(y * width + x);
  }
  return cells;
}

function sideRegions(width, height) {
  const regions = [];
  if (width >= 2) {
    const hw = Math.floor(width / 2);
    regions.push(collectBox(width, height, 0, hw, 0, height));
    regions.push(collectBox(width, height, width - hw, width, 0, height));
  }
  if (height >= 2) {
    const hh = Math.floor(height / 2);
    regions.push(collectBox(width, height, 0, width, 0, hh));
    regions.push(collectBox(width, height, 0, width, height - hh, height));
  }
  return regions;
}

function cornerRegions(width, height) {
  const hw = Math.floor(width / 2);
  const hh = Math.floor(height / 2);
  return [
    collectBox(width, height, 0, hw, 0, hh),
    collectBox(width, height, width - hw, width, 0, hh),
    collectBox(width, height, 0, hw, height - hh, height),
    collectBox(width, height, width - hw, width, height - hh, height),
  ];
}

// Ellipse ((x - cx)/(w/2))^2 + ((y - cy)/(h/2))^2 <= 2/pi encloses half the
// board area in the middle, leaving half in the outer ring and corners.
const CENTER_ELLIPSE_R2 = 2 / Math.PI;

function radialSplitRegion(width, height, inner) {
  const cx = (width - 1) / 2;
  const cy = (height - 1) / 2;
  const cells = [];
  for (let y = 0; y < height; y++) {
    const v = height === 1 ? 0 : (y - cy) / (height / 2);
    for (let x = 0; x < width; x++) {
      const u = width === 1 ? 0 : (x - cx) / (width / 2);
      const isInner = u * u + v * v <= CENTER_ELLIPSE_R2;
      if (isInner === inner) cells.push(y * width + x);
    }
  }
  return [cells];
}

function radialSplitInfeasible(width, height) {
  const inside = radialSplitRegion(width, height, true)[0].length;
  if (inside === 0 || inside === width * height) {
    return 'Needs at least a 3\u00d73 or 5\u00d71 board to split center from edges.';
  }
  return null;
}

// Exact conditional uniform placement over boards where at least one region in
// `regions` has mine count in its extreme high or low tail (imbalance SDs).
function weirdRegionImbalancePlacement(width, height, mineCount, safeIndex, rng, regions, tail, imbalance) {
  const n = width * height;
  const specs = regions.map((region) => {
    const p = region.length / n;
    const mean = mineCount * p;
    const sd = n > 1 ? Math.sqrt(mineCount * p * (1 - p) * (n - mineCount) / (n - 1)) : 0;
    const regionSet = new Uint8Array(n);
    for (const c of region) regionSet[c] = 1;
    const inCells = [];
    const outCells = [];
    for (let i = 0; i < n; i++) {
      if (i === safeIndex) continue;
      if (regionSet[i]) inCells.push(i);
      else outCells.push(i);
    }
    const xMin = Math.max(0, mineCount - outCells.length);
    const xMax = Math.min(mineCount, inCells.length);
    let lo, hi;
    if (tail === 'high') {
      const k = Math.min(mineCount, region.length, Math.ceil(mean + imbalance * sd));
      lo = Math.max(xMin, k);
      hi = xMax;
    } else {
      const minGeom = Math.max(0, mineCount - (n - region.length));
      const k = Math.max(minGeom, Math.floor(mean - imbalance * sd));
      lo = xMin;
      hi = Math.min(xMax, k);
    }
    return { regionSet, inCells, outCells, xMin, xMax, lo, hi };
  });

  let active = specs.filter((s) => s.lo <= s.hi);
  if (active.length === 0) {
    // Only happens when safeIndex leaves a single-region slice 1 short of its symmetric ceiling.
    active = specs.map((s) => {
      const clamped = tail === 'high' ? s.xMax : s.xMin;
      return { ...s, lo: clamped, hi: clamped };
    });
  }

  const regionLogWs = [];
  for (const s of active) {
    const termLogs = [];
    for (let x = s.lo; x <= s.hi; x++) {
      termLogs.push(logChoose(s.inCells.length, x) + logChoose(s.outCells.length, mineCount - x));
    }
    s.termLogs = termLogs;
    regionLogWs.push(logSumExp(termLogs));
  }

  for (;;) {
    const s = active[pickWeightedIndex(regionLogWs, rng)];
    const x = s.lo + pickWeightedIndex(s.termLogs, rng);
    const mineAt = new Array(n).fill(false);
    shufflePickInto(mineAt, s.inCells, x, rng);
    shufflePickInto(mineAt, s.outCells, mineCount - x, rng);
    if (active.length === 1) return mineAt;
    let matches = 0;
    for (let r = 0; r < active.length; r++) {
      const other = active[r];
      let cnt = 0;
      for (let i = 0; i < n; i++) {
        if (other.regionSet[i] && mineAt[i]) cnt++;
      }
      if (cnt >= other.lo && cnt <= other.hi) matches++;
    }
    if (matches === 1 || rng() * matches < 1) return mineAt;
  }
}

const WEIRD_IMBALANCE_PARAM = {
  key: 'imbalance',
  label: 'imbalance',
  min: 2,
  max: 6,
  step: 0.5,
  default: 3.5,
  describe: 'how rare the imbalance is, in standard deviations from a typical normal board: 2 = mild, 3.5 = roughly 1-in-1,500 rare seed, 6 = extreme',
};

// Every generator: id (stored in settings, records, and top score keys),
// label (menus), group (menu optgroup, null for top-level), version (the
// record's boardVersion — names the exact placement algorithm a seed replays
// through), describe (menu tooltip), params (schema: key, label,
// min/max/step, default, describe), optional infeasible(), place().
const GENERATOR_SPECS = [
  {
    id: 'uniform',
    label: 'Default',
    group: null,
    version: 'uniform-first-safe-fisher-yates-v1',
    describe: 'every layout equally likely: a Fisher-Yates shuffle over all cells except the first-clicked one',
    params: [],
    place: (width, height, mineCount, safeIndex, rng) =>
      Solver.randomPlacement(width, height, mineCount, safeIndex, rng),
  },
  {
    id: 'pink-noise',
    label: 'Pink noise',
    group: 'Patterns & noise',
    version: 'colored-noise-fbm-exp-weights-v1',
    describe: 'mines drawn from a 1/f^alpha fractal noise field: dense clumps and sparse plains at every size up to the feature size',
    params: [
      {
        key: 'alpha', label: 'spectral exponent', min: 0, max: 3, step: 0.1, default: 1,
        describe: 'the noise color: 0 = white (uniform), 1 = pink, 2 = red/brown; higher puts more power into the largest features',
      },
      {
        key: 'scale', label: 'feature size', min: 2, max: 32, step: 1, default: 8,
        describe: 'wavelength of the largest noise features, in cells',
      },
      {
        key: 'contrast', label: 'contrast', min: 0, max: 6, step: 0.25, default: 2,
        describe: 'how strongly the field biases placement: 0 = uniform regardless of the field, higher = mines hug the field peaks',
      },
      {
        key: 'stretch', label: 'stretch', min: -3, max: 3, step: 0.5, default: 0,
        describe: 'anisotropy, as log2 of the x:y feature ratio: 0 = round features, positive = horizontal streaks, negative = vertical veins (each step of 1 doubles the ratio)',
      },
    ],
    place: coloredNoisePlacement,
  },
  {
    id: 'blue-noise',
    label: 'Blue noise',
    group: 'Patterns & noise',
    version: 'blue-noise-best-candidate-v1',
    describe: 'mines repel each other (best-candidate sampling): evenly spread, few adjacent pairs',
    params: [
      {
        key: 'spread', label: 'spread strength', min: 1, max: 32, step: 1, default: 8,
        describe: 'candidates auditioned per mine (the farthest from every placed mine wins): 1 = uniform, higher = more even spacing',
      },
    ],
    place: blueNoisePlacement,
  },
  {
    id: 'green-noise',
    label: 'Green noise',
    group: 'Patterns & noise',
    version: 'green-noise-bandpass-exp-weights-v1',
    describe: 'mid-frequency (band-pass) noise: mine clumps of one characteristic size, evenly spaced apart',
    params: [
      {
        key: 'scale', label: 'clump spacing', min: 2, max: 32, step: 1, default: 6,
        describe: 'the band\u2019s wavelength in cells: clump centers sit about this far apart, each clump about half this wide',
      },
      {
        key: 'contrast', label: 'contrast', min: 0, max: 6, step: 0.25, default: 3,
        describe: 'how strongly the band biases placement: 0 = uniform, higher = tighter, cleaner clumps',
      },
    ],
    place: greenNoisePlacement,
  },
  {
    id: 'stippled',
    label: 'Stippled',
    group: 'Patterns & noise',
    version: 'stippled-density-best-candidate-v1',
    describe: 'stippling: a smooth large-scale density field rendered with locally even dot spacing (tight where dense, wide where sparse)',
    params: [
      {
        key: 'scale', label: 'density feature size', min: 4, max: 48, step: 1, default: 16,
        describe: 'wavelength of the density field\u2019s largest features, in cells',
      },
      {
        key: 'contrast', label: 'density range', min: 0, max: 4, step: 0.25, default: 1.5,
        describe: 'how much the local mine density varies across the board: 0 = pure blue noise, higher = stronger light/dark regions',
      },
      {
        key: 'spread', label: 'evenness', min: 1, max: 32, step: 1, default: 12,
        describe: 'candidates auditioned per mine: 1 = no local evenness, higher = cleaner stippling',
      },
    ],
    place: stippledPlacement,
  },
  {
    id: 'letterforms',
    label: 'Letterforms',
    group: 'Patterns & noise',
    version: 'letterforms-5x7-exp-weights-v1',
    describe: 'mine density follows random uppercase letters (5x7 pixel font, letters drawn from the seed): the solved board spells them in mines',
    params: [
      {
        key: 'letters', label: 'letters', min: 1, max: 6, step: 1, default: 1, integer: true,
        describe: 'how many random letters share the board, side by side in equal slots',
      },
      {
        key: 'contrast', label: 'stroke contrast', min: 0, max: 8, step: 0.5, default: 5,
        describe: 'weight of stroke cells against background (e^contrast): 0 = uniform, higher = mines almost exclusively in the strokes',
      },
    ],
    place: letterformsPlacement,
  },
  {
    id: 'weird-8',
    label: 'Weird: an 8',
    group: 'Weird normal seeds',
    version: 'weird-seed-has-8-uniform-v1',
    describe: 'exact uniform normal seed conditioned on having at least one 8',
    params: [],
    infeasible: weirdEightInfeasible,
    place: weirdEightPlacement,
  },
  {
    id: 'weird-7',
    label: 'Weird: a 7',
    group: 'Weird normal seeds',
    version: 'weird-seed-has-7-uniform-v1',
    describe: 'exact uniform normal seed conditioned on having at least one 7',
    params: [],
    infeasible: weirdSevenInfeasible,
    place: weirdSevenPlacement,
  },
  {
    id: 'weird-multi-7',
    label: 'Weird: 2+ 7s',
    group: 'Weird normal seeds',
    version: 'weird-seed-multi-7-uniform-v1',
    describe: 'exact uniform normal seed conditioned on having at least two 7s',
    params: [],
    infeasible: weirdMultiSevenInfeasible,
    place: weirdMultiSevenPlacement,
  },
  {
    id: 'weird-one-side',
    label: 'Weird: one side',
    group: 'Weird normal seeds',
    version: 'weird-seed-one-side-uniform-v1',
    describe: 'exact uniform normal seed conditioned on one side (left, right, top, or bottom) holding an unusually large share of mines',
    params: [WEIRD_IMBALANCE_PARAM],
    infeasible: (w, h) => w < 2 && h < 2 ? 'Needs at least 2 columns or 2 rows for side imbalance.' : null,
    place: (w, h, m, safeIndex, rng, params) =>
      weirdRegionImbalancePlacement(w, h, m, safeIndex, rng, sideRegions(w, h), 'high', params.imbalance),
  },
  {
    id: 'weird-one-corner',
    label: 'Weird: one corner',
    group: 'Weird normal seeds',
    version: 'weird-seed-one-corner-uniform-v1',
    describe: 'exact uniform normal seed conditioned on one corner quadrant holding an unusually large share of mines',
    params: [WEIRD_IMBALANCE_PARAM],
    infeasible: (w, h) => w < 2 || h < 2 ? 'Needs at least a 2\u00d72 board for corner imbalance.' : null,
    place: (w, h, m, safeIndex, rng, params) =>
      weirdRegionImbalancePlacement(w, h, m, safeIndex, rng, cornerRegions(w, h), 'high', params.imbalance),
  },
  {
    id: 'weird-sparse-corner',
    label: 'Weird: sparse corner',
    group: 'Weird normal seeds',
    version: 'weird-seed-sparse-corner-uniform-v1',
    describe: 'exact uniform normal seed conditioned on one corner quadrant holding unusually few mines',
    params: [WEIRD_IMBALANCE_PARAM],
    infeasible: (w, h) => w < 2 || h < 2 ? 'Needs at least a 2\u00d72 board for corner imbalance.' : null,
    place: (w, h, m, safeIndex, rng, params) =>
      weirdRegionImbalancePlacement(w, h, m, safeIndex, rng, cornerRegions(w, h), 'low', params.imbalance),
  },
  {
    id: 'weird-center',
    label: 'Weird: center-heavy',
    group: 'Weird normal seeds',
    version: 'weird-seed-center-uniform-v1',
    describe: 'exact uniform normal seed conditioned on the middle half of the board holding an unusually large share of mines',
    params: [WEIRD_IMBALANCE_PARAM],
    infeasible: (w, h) => radialSplitInfeasible(w, h),
    place: (w, h, m, safeIndex, rng, params) =>
      weirdRegionImbalancePlacement(w, h, m, safeIndex, rng, radialSplitRegion(w, h, true), 'high', params.imbalance),
  },
  {
    id: 'weird-edges',
    label: 'Weird: edge-heavy',
    group: 'Weird normal seeds',
    version: 'weird-seed-edges-uniform-v1',
    describe: 'exact uniform normal seed conditioned on the outer half of the board holding an unusually large share of mines',
    params: [WEIRD_IMBALANCE_PARAM],
    infeasible: (w, h) => radialSplitInfeasible(w, h),
    place: (w, h, m, safeIndex, rng, params) =>
      weirdRegionImbalancePlacement(w, h, m, safeIndex, rng, radialSplitRegion(w, h, false), 'high', params.imbalance),
  },
];

const GENERATORS_BY_ID = new Map(GENERATOR_SPECS.map((g) => [g.id, g]));
const DEFAULT_GENERATOR_ID = 'uniform';

function generatorById(id) {
  const spec = GENERATORS_BY_ID.get(id);
  if (spec === undefined) throw new Error('unknown board generator ' + id);
  return spec;
}

// Schema entries marked `integer` count things (letters index their slots),
// so placement needs a whole number there.
// A generator's parameter values: stored overrides merged over the schema
// defaults (absence means the player never changed that parameter — the
// settingsFrom convention).
function generatorParamsFrom(id, stored) {
  const spec = generatorById(id);
  const params = {};
  for (const p of spec.params) {
    params[p.key] = stored !== undefined && p.key in stored ? stored[p.key] : p.default;
  }
  return params;
}

function validGeneratorParamValue(paramSpec, value) {
  return typeof value === 'number' && Number.isFinite(value)
    && value >= paramSpec.min && value <= paramSpec.max
    && (paramSpec.integer !== true || Number.isInteger(value));
}

// Validity of a whole stored boardGeneratorParams block: a map of known
// generator id -> { known param key -> in-range number }.
function validGeneratorParamsBlock(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.entries(value).every(([id, stored]) => {
      const spec = GENERATORS_BY_ID.get(id);
      return spec !== undefined
        && stored !== null && typeof stored === 'object' && !Array.isArray(stored)
        && Object.entries(stored).every(([key, v]) => {
          const paramSpec = spec.params.find((p) => p.key === key);
          return paramSpec !== undefined && validGeneratorParamValue(paramSpec, v);
        });
    });
}

// The part of a stored boardGeneratorParams block validGeneratorParamsBlock
// accepts, so one bad value costs only itself (`valid`), and each known
// parameter left out for its value (`invalid`: id, key, value). Entries of
// unknown generators and unknown parameters are left out unnamed, as
// settingsFrom leaves out unknown fields (a retired choice stays stored).
function generatorParamsBlockParts(value) {
  const valid = {};
  const invalid = [];
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return { valid, invalid };
  for (const [id, stored] of Object.entries(value)) {
    const spec = GENERATORS_BY_ID.get(id);
    if (spec === undefined || stored === null || typeof stored !== 'object' || Array.isArray(stored)) continue;
    valid[id] = {};
    for (const [key, v] of Object.entries(stored)) {
      const paramSpec = spec.params.find((p) => p.key === key);
      if (paramSpec === undefined) continue;
      if (validGeneratorParamValue(paramSpec, v)) valid[id][key] = v;
      else invalid.push({ id, key, value: v });
    }
  }
  return { valid, invalid };
}

// A record's stored `generator` field: non-default id plus the complete
// parameter set the board was placed with, each a finite number in its
// range. Whole counts are not required here: before generator parameters
// were checked for them, a fractional letter count placed boards on many
// sizes, and such a game's record keeps the generator it was played with.
function validStoredGenerator(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const spec = GENERATORS_BY_ID.get(value.id);
  if (spec === undefined || value.id === DEFAULT_GENERATOR_ID) return false;
  const params = value.params;
  if (params === null || typeof params !== 'object' || Array.isArray(params)) return false;
  return Object.keys(params).length === spec.params.length
    && spec.params.every((p) => typeof params[p.key] === 'number' && Number.isFinite(params[p.key])
      && params[p.key] >= p.min && params[p.key] <= p.max);
}

// The generator portion of a top score key: '' for the default generator
// (so pre-generator keys stay valid unchanged), otherwise
// '+id(key=value,...)' with the parameters in schema order.
function generatorKeySuffix(generator) {
  if (generator.id === DEFAULT_GENERATOR_ID) return '';
  const spec = generatorById(generator.id);
  const parts = spec.params.map((p) => p.key + '=' + generator.params[p.key]);
  return '+' + generator.id + (parts.length > 0 ? '(' + parts.join(',') + ')' : '');
}

function generatorDisplayLabelOf(generator) {
  const spec = generatorById(generator.id);
  if (spec.params.length === 0) return spec.label;
  return spec.label + ' ('
    + spec.params.map((p) => p.label + ' ' + generator.params[p.key]).join(', ')
    + ')';
}

function generatorInfeasibleReason(generator, width, height, mineCount) {
  const spec = generatorById(generator.id);
  if (!spec.infeasible) return null;
  return spec.infeasible(width, height, mineCount, generator.params);
}

function generatorPlace(generator, width, height, mineCount, safeIndex, rng) {
  const spec = generatorById(generator.id);
  // A missing parameter would place on a NaN field, uniform in disguise.
  const missing = spec.params.filter((p) => !Number.isFinite(generator.params[p.key])).map((p) => p.key);
  if (missing.length > 0) throw new Error(spec.label + ': no value for ' + missing.join(', '));
  const reason = spec.infeasible
    ? spec.infeasible(width, height, mineCount, generator.params) : null;
  if (reason !== null) throw new Error(spec.label + ': ' + reason);
  return spec.place(width, height, mineCount, safeIndex, rng, generator.params);
}

const BoardGenerators = {
  SPECS: GENERATOR_SPECS,
  DEFAULT_ID: DEFAULT_GENERATOR_ID,
  byId: generatorById,
  paramsFrom: generatorParamsFrom,
  validParamsBlock: validGeneratorParamsBlock,
  paramsBlockParts: generatorParamsBlockParts,
  validStoredGenerator: validStoredGenerator,
  keySuffix: generatorKeySuffix,
  displayLabel: generatorDisplayLabelOf,
  infeasibleReason: generatorInfeasibleReason,
  place: generatorPlace,
  uniformGenerator: () => ({ id: DEFAULT_GENERATOR_ID, params: {} }),
};

if (typeof module !== 'undefined' && module.exports) module.exports = BoardGenerators;
