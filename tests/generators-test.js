'use strict';
// Known-answer and statistical tests for the board-generator registry
// (generators.js): exact mine counts, safe-cell exclusion, determinism
// from a seed, the top-score-key suffix, parameter filling/validation,
// and the statistical signatures of the colored generators (pink noise
// clusters more than uniform, blue noise spreads more evenly).

const BoardGenerators = require('../generators.js');
const GameRandom = require('../rng.js');
const Solver = require('../solver.js');

let checks = 0;
function check(name, condition) {
  checks++;
  if (!condition) throw new Error(name);
}

function seedNumbered(k) {
  return (k * 2654435761 >>> 0).toString(16).padStart(8, '0').repeat(4);
}

function generatorWithDefaults(id) {
  return { id, params: BoardGenerators.paramsFrom(id, undefined) };
}

function placedMines(mineAt) {
  return mineAt.reduce((count, mined) => count + (mined ? 1 : 0), 0);
}

//-------placement invariants, every generator-------

const CASES = [
  { width: 9, height: 9, mines: 10, safeIndex: 40 },
  { width: 30, height: 16, mines: 99, safeIndex: 0 },
  { width: 8, height: 1, mines: 1, safeIndex: 3 },
  { width: 10, height: 10, mines: 80, safeIndex: 55 },
  { width: 16, height: 16, mines: 40, safeIndex: null }, // Board lab: no first click
];

for (const spec of BoardGenerators.SPECS) {
  const generator = generatorWithDefaults(spec.id);
  for (const c of CASES) {
    const reason = BoardGenerators.infeasibleReason(generator, c.width, c.height, c.mines);
    if (reason !== null) {
      let threw = false;
      try {
        BoardGenerators.place(generator, c.width, c.height, c.mines, c.safeIndex,
          GameRandom.fromSeed(seedNumbered(7)));
      } catch (err) {
        threw = true;
      }
      check(spec.id + ' throws when infeasible on ' + c.width + 'x' + c.height + '/' + c.mines, threw);
      continue;
    }
    const rng = GameRandom.fromSeed(seedNumbered(7));
    const mineAt = BoardGenerators.place(
      generator, c.width, c.height, c.mines, c.safeIndex, rng);
    check(spec.id + ' map length', mineAt.length === c.width * c.height);
    check(spec.id + ' exact mine count', placedMines(mineAt) === c.mines);
    if (c.safeIndex !== null) {
      check(spec.id + ' safe cell clear', mineAt[c.safeIndex] === false);
    }
    const again = BoardGenerators.place(
      generatorWithDefaults(spec.id), c.width, c.height, c.mines, c.safeIndex,
      GameRandom.fromSeed(seedNumbered(7)));
    check(spec.id + ' deterministic from seed',
      mineAt.every((mined, i) => mined === again[i]));
  }
  check(spec.id + ' has a version string',
    typeof spec.version === 'string' && spec.version.length > 0);
}

check('default generator is the historical placement version',
  BoardGenerators.byId(BoardGenerators.DEFAULT_ID).version
    === 'uniform-first-safe-fisher-yates-v1');

//-------statistical signatures on 16x16/40 over many seeds-------

function adjacentMinePairs(mineAt, width, height) {
  // Mine pairs that are 8-neighbors: the clustering measure.
  let pairs = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!mineAt[y * width + x]) continue;
      for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx >= 0 && nx < width && ny >= 0 && ny < height
            && mineAt[ny * width + nx]) pairs++;
      }
    }
  }
  return pairs;
}

function meanNearestMineDistance(mineAt, width, height) {
  const mines = [];
  for (let i = 0; i < mineAt.length; i++) {
    if (mineAt[i]) mines.push([i % width, Math.floor(i / width)]);
  }
  let total = 0;
  for (const [x, y] of mines) {
    let best = Infinity;
    for (const [ox, oy] of mines) {
      if (ox === x && oy === y) continue;
      const d = (ox - x) * (ox - x) + (oy - y) * (oy - y);
      if (d < best) best = d;
    }
    total += Math.sqrt(best);
  }
  return total / mines.length;
}

function averageOver(generator, measure) {
  const runs = 40;
  let total = 0;
  for (let k = 0; k < runs; k++) {
    const rng = GameRandom.fromSeed(seedNumbered(1000 + k));
    const mineAt = BoardGenerators.place(generator, 16, 16, 40, 0, rng);
    total += measure(mineAt, 16, 16);
  }
  return total / runs;
}

const uniformPairs = averageOver(generatorWithDefaults('uniform'), adjacentMinePairs);
const pinkPairs = averageOver(generatorWithDefaults('pink-noise'), adjacentMinePairs);
check('pink noise clusters mines (adjacent pairs well above uniform: '
  + pinkPairs.toFixed(1) + ' vs ' + uniformPairs.toFixed(1) + ')',
pinkPairs > uniformPairs * 1.3);

const uniformSpacing = averageOver(generatorWithDefaults('uniform'), meanNearestMineDistance);
const blueSpacing = averageOver(generatorWithDefaults('blue-noise'), meanNearestMineDistance);
check('blue noise spreads mines (nearest-mine distance well above uniform: '
  + blueSpacing.toFixed(2) + ' vs ' + uniformSpacing.toFixed(2) + ')',
blueSpacing > uniformSpacing * 1.2);

// spread 1 auditions a single candidate: exactly uniform sampling.
const blueSpreadOne = { id: 'blue-noise', params: { spread: 1 } };
const spreadOneSpacing = averageOver(blueSpreadOne, meanNearestMineDistance);
check('blue noise at spread 1 behaves like uniform ('
  + spreadOneSpacing.toFixed(2) + ' vs ' + uniformSpacing.toFixed(2) + ')',
Math.abs(spreadOneSpacing - uniformSpacing) < uniformSpacing * 0.15);

// contrast 0 weights every cell equally: pink noise degenerates to uniform.
// Its field is the default one (stretch included), the same that clusters
// mines at the default contrast above.
const pinkFlat = { id: 'pink-noise', params: { ...BoardGenerators.paramsFrom('pink-noise', undefined), contrast: 0 } };
check('pink noise at contrast 0 places on a full parameter set', Object.keys(pinkFlat.params).sort().join()
  === 'alpha,contrast,scale,stretch');
// A missing parameter is refused, never placed on a NaN field (uniform in disguise).
let missingRefused = null;
try {
  BoardGenerators.place({ id: 'pink-noise', params: { alpha: 1, scale: 8, contrast: 0 } }, 16, 16, 40, 0,
    GameRandom.fromSeed(seedNumbered(1)));
} catch (error) {
  missingRefused = error.message;
}
check('placement refuses a generator missing a parameter: ' + missingRefused,
  missingRefused !== null && /stretch/.test(missingRefused));
const flatPairs = averageOver(pinkFlat, adjacentMinePairs);
check('pink noise at contrast 0 behaves like uniform ('
  + flatPairs.toFixed(1) + ' vs ' + uniformPairs.toFixed(1) + ')',
Math.abs(flatPairs - uniformPairs) < uniformPairs * 0.25);

// Green noise clumps too (one characteristic size).
const greenPairs = averageOver(generatorWithDefaults('green-noise'), adjacentMinePairs);
check('green noise clusters mines into clumps ('
  + greenPairs.toFixed(1) + ' vs ' + uniformPairs.toFixed(1) + ')',
greenPairs > uniformPairs * 1.3);

// Letterform strokes concentrate the mines far above uniform adjacency.
const letterPairs = averageOver(generatorWithDefaults('letterforms'), adjacentMinePairs);
check('letterform strokes concentrate mines ('
  + letterPairs.toFixed(1) + ' vs ' + uniformPairs.toFixed(1) + ')',
letterPairs > uniformPairs * 1.5);

// Stippling at density range 0 degenerates to pure blue noise.
const stippleFlat = { id: 'stippled', params: { scale: 16, contrast: 0, spread: 12 } };
const stippleFlatSpacing = averageOver(stippleFlat, meanNearestMineDistance);
check('stippled at density range 0 spaces like blue noise ('
  + stippleFlatSpacing.toFixed(2) + ' vs uniform ' + uniformSpacing.toFixed(2) + ')',
stippleFlatSpacing > uniformSpacing * 1.2);

// Anisotropy: positive stretch makes horizontal streaks (mine pairs
// along x outnumber pairs along y); negative stretch flips it.
function axisPairs(dx, dy) {
  return (mineAt, width, height) => {
    let pairs = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (!mineAt[y * width + x]) continue;
        const nx = x + dx;
        const ny = y + dy;
        if (nx < width && ny < height && mineAt[ny * width + nx]) pairs++;
      }
    }
    return pairs;
  };
}

const stretched = { id: 'pink-noise', params: { alpha: 1, scale: 8, contrast: 2, stretch: 3 } };
const squeezed = { id: 'pink-noise', params: { alpha: 1, scale: 8, contrast: 2, stretch: -3 } };
const stretchedH = averageOver(stretched, axisPairs(1, 0));
const stretchedV = averageOver(stretched, axisPairs(0, 1));
const squeezedH = averageOver(squeezed, axisPairs(1, 0));
const squeezedV = averageOver(squeezed, axisPairs(0, 1));
check('positive stretch makes horizontal streaks ('
  + stretchedH.toFixed(1) + ' horizontal vs ' + stretchedV.toFixed(1) + ' vertical pairs)',
stretchedH > stretchedV * 1.3);
check('negative stretch makes vertical veins ('
  + squeezedV.toFixed(1) + ' vertical vs ' + squeezedH.toFixed(1) + ' horizontal pairs)',
squeezedV > squeezedH * 1.3);

//-------top score key suffix-------

check('default generator adds no key suffix',
  BoardGenerators.keySuffix(BoardGenerators.uniformGenerator()) === '');
check('pink noise key suffix is canonical (schema order)',
  BoardGenerators.keySuffix(generatorWithDefaults('pink-noise'))
    === '+pink-noise(alpha=1,scale=8,contrast=2,stretch=0)');
check('blue noise key suffix',
  BoardGenerators.keySuffix(generatorWithDefaults('blue-noise'))
    === '+blue-noise(spread=8)');
check('tuned parameters change the key',
  BoardGenerators.keySuffix({ id: 'blue-noise', params: { spread: 16 } })
    === '+blue-noise(spread=16)');

//-------display labels-------

check('default display label', BoardGenerators.displayLabel(
  BoardGenerators.uniformGenerator()) === 'Default');
check('parameterized display label', BoardGenerators.displayLabel(
  generatorWithDefaults('blue-noise')) === 'Blue noise (spread strength 8)');

//-------parameter filling and validation-------

const filled = BoardGenerators.paramsFrom('pink-noise', { alpha: 2.5 });
check('override kept', filled.alpha === 2.5);
check('absent params take defaults',
  filled.scale === 8 && filled.contrast === 2 && filled.stretch === 0);

check('empty params block valid', BoardGenerators.validParamsBlock({}));
check('good params block valid',
  BoardGenerators.validParamsBlock({ 'pink-noise': { alpha: 1.5 }, 'blue-noise': {} }));
check('unknown generator invalid',
  !BoardGenerators.validParamsBlock({ 'plaid-noise': {} }));
check('unknown param key invalid',
  !BoardGenerators.validParamsBlock({ 'pink-noise': { hue: 3 } }));
check('out-of-range param invalid',
  !BoardGenerators.validParamsBlock({ 'pink-noise': { alpha: 99 } }));
check('non-numeric param invalid',
  !BoardGenerators.validParamsBlock({ 'pink-noise': { alpha: '1' } }));
check('fractional letter count invalid',
  !BoardGenerators.validParamsBlock({ letterforms: { letters: 1.5 } }));
check('whole letter count valid',
  BoardGenerators.validParamsBlock({ letterforms: { letters: 2, contrast: 5 } }));
// A record keeps the generator its board was placed with, and a fractional
// letter count placed boards before whole counts were required.
check('stored generator: a recorded fractional letter count is kept',
  BoardGenerators.validStoredGenerator({ id: 'letterforms', params: { letters: 1.5, contrast: 5 } }));
check('stored generator: out of range is still invalid',
  !BoardGenerators.validStoredGenerator({ id: 'letterforms', params: { letters: 7, contrast: 5 } }));
{
  // One bad value in a settings block costs only itself.
  const parts = BoardGenerators.paramsBlockParts({
    letterforms: { letters: 2.5, contrast: 3 }, 'pink-noise': { alpha: 1.5 }, 'plaid-noise': { hue: 1 },
    'blue-noise': { hue: 3 },
  });
  check('params block parts: valid siblings kept, unknown left out',
    JSON.stringify(parts.valid) === JSON.stringify({ letterforms: { contrast: 3 }, 'pink-noise': { alpha: 1.5 }, 'blue-noise': {} }));
  check('params block parts: the bad value named',
    JSON.stringify(parts.invalid) === JSON.stringify([{ id: 'letterforms', key: 'letters', value: 2.5 }]));
  check('params block parts: its valid part is a valid block', BoardGenerators.validParamsBlock(parts.valid));
  check('params block parts: not a map', JSON.stringify(BoardGenerators.paramsBlockParts('x')) === '{"valid":{},"invalid":[]}');
}

check('stored generator: complete non-default is valid',
  BoardGenerators.validStoredGenerator(generatorWithDefaults('pink-noise')));
check('stored generator: default never stored',
  !BoardGenerators.validStoredGenerator(BoardGenerators.uniformGenerator()));
check('stored generator: incomplete params invalid',
  !BoardGenerators.validStoredGenerator({ id: 'pink-noise', params: { alpha: 1 } }));
check('stored generator: unknown id invalid',
  !BoardGenerators.validStoredGenerator({ id: 'plaid-noise', params: {} }));

check('unknown generator id throws', (() => {
  try {
    BoardGenerators.byId('plaid-noise');
    return false;
  } catch (err) {
    return err.message.includes('unknown board generator');
  }
})());

//-------weird normal-seed generators: exact traits, symmetry, uniformity, speed-------

function adjacentCountCells(mineAt, width, height, target) {
  let count = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = y * width + x;
      if (mineAt[idx]) continue;
      let adj = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if ((dx !== 0 || dy !== 0) && mineAt[(y + dy) * width + (x + dx)]) adj++;
        }
      }
      if (adj === target) count++;
    }
  }
  return count;
}

function halfRegionCounts(mineAt, width, height) {
  const hw = Math.floor(width / 2);
  const hh = Math.floor(height / 2);
  let left = 0, right = 0, top = 0, bottom = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!mineAt[y * width + x]) continue;
      if (x < hw) left++;
      if (x >= width - hw) right++;
      if (y < hh) top++;
      if (y >= height - hh) bottom++;
    }
  }
  return [left, right, top, bottom];
}

function cornerRegionCounts(mineAt, width, height) {
  const hw = Math.floor(width / 2);
  const hh = Math.floor(height / 2);
  let tl = 0, tr = 0, bl = 0, br = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!mineAt[y * width + x]) continue;
      if (x < hw && y < hh) tl++;
      if (x >= width - hw && y < hh) tr++;
      if (x < hw && y >= height - hh) bl++;
      if (x >= width - hw && y >= height - hh) br++;
    }
  }
  return [tl, tr, bl, br];
}

function centerEllipseMineCount(mineAt, width, height) {
  const cx = (width - 1) / 2;
  const cy = (height - 1) / 2;
  const r2 = 2 / Math.PI;
  let count = 0;
  for (let y = 0; y < height; y++) {
    const v = height === 1 ? 0 : (y - cy) / (height / 2);
    for (let x = 0; x < width; x++) {
      if (!mineAt[y * width + x]) continue;
      const u = width === 1 ? 0 : (x - cx) / (width / 2);
      if (u * u + v * v <= r2) count++;
    }
  }
  return count;
}

function imbalanceThreshold(n, m, nR, tail, imbalance) {
  const p = nR / n;
  const mean = m * p;
  const sd = n > 1 ? Math.sqrt(m * p * (1 - p) * (n - m) / (n - 1)) : 0;
  return tail === 'high'
    ? Math.min(m, nR, Math.ceil(mean + imbalance * sd))
    : Math.max(Math.max(0, m - (n - nR)), Math.floor(mean - imbalance * sd));
}

const WEIRD_SIZES = [
  { width: 9, height: 9, mines: 10, safeIndex: 40 },
  { width: 16, height: 16, mines: 40, safeIndex: 120 },
  { width: 30, height: 16, mines: 99, safeIndex: 0 },
  { width: 10, height: 10, mines: 80, safeIndex: 55 },
  { width: 16, height: 16, mines: 40, safeIndex: null },
];

for (const c of WEIRD_SIZES) {
  for (let k = 0; k < 5; k++) {
    const seed = seedNumbered(2000 + k);
    const eight = BoardGenerators.place(generatorWithDefaults('weird-8'),
      c.width, c.height, c.mines, c.safeIndex, GameRandom.fromSeed(seed));
    check('weird-8 places >= 1 eight on ' + c.width + 'x' + c.height,
      adjacentCountCells(eight, c.width, c.height, 8) >= 1);

    const seven = BoardGenerators.place(generatorWithDefaults('weird-7'),
      c.width, c.height, c.mines, c.safeIndex, GameRandom.fromSeed(seed));
    check('weird-7 places >= 1 seven on ' + c.width + 'x' + c.height,
      adjacentCountCells(seven, c.width, c.height, 7) >= 1);

    const multi7 = BoardGenerators.place(generatorWithDefaults('weird-multi-7'),
      c.width, c.height, c.mines, c.safeIndex, GameRandom.fromSeed(seed));
    check('weird-multi-7 places >= 2 sevens on ' + c.width + 'x' + c.height,
      adjacentCountCells(multi7, c.width, c.height, 7) >= 2);
  }
}

// Check symmetry across all 4 sides and all 4 corners on 16x16/40.
const seenSides = [false, false, false, false];
const seenCorners = [false, false, false, false];
const seenSparseCorners = [false, false, false, false];
const sideThresh = imbalanceThreshold(256, 40, 128, 'high', 3.5);
const cornerHighThresh = imbalanceThreshold(256, 40, 64, 'high', 3.5);
const cornerLowThresh = imbalanceThreshold(256, 40, 64, 'low', 3.5);

for (let k = 0; k < 80; k++) {
  const seed = seedNumbered(3000 + k);
  const sideMap = BoardGenerators.place(generatorWithDefaults('weird-one-side'),
    16, 16, 40, null, GameRandom.fromSeed(seed));
  const sc = halfRegionCounts(sideMap, 16, 16);
  check('weird-one-side meets threshold', Math.max(...sc) >= sideThresh);
  sc.forEach((v, i) => { if (v >= sideThresh) seenSides[i] = true; });

  const cornerMap = BoardGenerators.place(generatorWithDefaults('weird-one-corner'),
    16, 16, 40, null, GameRandom.fromSeed(seed));
  const cc = cornerRegionCounts(cornerMap, 16, 16);
  check('weird-one-corner meets threshold', Math.max(...cc) >= cornerHighThresh);
  cc.forEach((v, i) => { if (v >= cornerHighThresh) seenCorners[i] = true; });

  const sparseMap = BoardGenerators.place(generatorWithDefaults('weird-sparse-corner'),
    16, 16, 40, null, GameRandom.fromSeed(seed));
  const scc = cornerRegionCounts(sparseMap, 16, 16);
  check('weird-sparse-corner meets threshold', Math.min(...scc) <= cornerLowThresh);
  scc.forEach((v, i) => { if (v <= cornerLowThresh) seenSparseCorners[i] = true; });
}
check('weird-one-side reaches all 4 sides', seenSides.every(Boolean));
check('weird-one-corner reaches all 4 corners', seenCorners.every(Boolean));
check('weird-sparse-corner reaches all 4 corners', seenSparseCorners.every(Boolean));

// Check center-heavy and edge-heavy on Beginner/Intermediate/Expert.
for (const c of WEIRD_SIZES.slice(0, 3)) {
  const n = c.width * c.height;
  let insideCells = 0;
  const cx = (c.width - 1) / 2;
  const cy = (c.height - 1) / 2;
  for (let y = 0; y < c.height; y++) {
    for (let x = 0; x < c.width; x++) {
      const u = (x - cx) / (c.width / 2);
      const v = (y - cy) / (c.height / 2);
      if (u * u + v * v <= 2 / Math.PI) insideCells++;
    }
  }
  const cThresh = imbalanceThreshold(n, c.mines, insideCells, 'high', 3.5);
  const eThresh = imbalanceThreshold(n, c.mines, n - insideCells, 'high', 3.5);
  for (let k = 0; k < 5; k++) {
    const cm = BoardGenerators.place(generatorWithDefaults('weird-center'),
      c.width, c.height, c.mines, c.safeIndex, GameRandom.fromSeed(seedNumbered(4000 + k)));
    check('weird-center meets threshold on ' + c.width + 'x' + c.height,
      centerEllipseMineCount(cm, c.width, c.height) >= cThresh);

    const em = BoardGenerators.place(generatorWithDefaults('weird-edges'),
      c.width, c.height, c.mines, c.safeIndex, GameRandom.fromSeed(seedNumbered(4100 + k)));
    check('weird-edges meets threshold on ' + c.width + 'x' + c.height,
      c.mines - centerEllipseMineCount(em, c.width, c.height) >= eThresh);
  }
}

// Exact chi-squared uniformity check against naive uniform rejection sampling.
function checkUniformMatch(label, width, height, mines, safeIndex, genId, params, filterFn, statFn, sampleCount) {
  const gen = { id: genId, params };
  const rng1 = GameRandom.fromSeed(seedNumbered(5001));
  const rng2 = GameRandom.fromSeed(seedNumbered(5002));
  const hist1 = new Map();
  const hist2 = new Map();
  for (let i = 0; i < sampleCount; i++) {
    const b1 = BoardGenerators.place(gen, width, height, mines, safeIndex, rng1);
    check(label + ' valid output', filterFn(b1));
    const k1 = String(statFn(b1));
    hist1.set(k1, (hist1.get(k1) || 0) + 1);
    let b2;
    do {
      b2 = Solver.randomPlacement(width, height, mines, safeIndex, rng2);
    } while (!filterFn(b2));
    const k2 = String(statFn(b2));
    hist2.set(k2, (hist2.get(k2) || 0) + 1);
  }
  let chi2 = 0;
  let bins = 0;
  for (const key of new Set([...hist1.keys(), ...hist2.keys()])) {
    const c1 = hist1.get(key) || 0;
    const c2 = hist2.get(key) || 0;
    if (c1 + c2 < 10) continue;
    chi2 += (c1 - c2) * (c1 - c2) / (c1 + c2);
    bins++;
  }
  const df = Math.max(1, bins - 1);
  check(label + ' matches exact uniform distribution (chi2=' + chi2.toFixed(2) + ', df=' + df + ')',
    chi2 <= df + 5 * Math.sqrt(2 * df));
}

checkUniformMatch('weird-8 exact uniformity', 5, 4, 9, 0, 'weird-8', {},
  (b) => adjacentCountCells(b, 5, 4, 8) >= 1,
  (b) => adjacentCountCells(b, 5, 4, 8) + ':' + (b[6] ? 'T' : 'F') + ':' + (b[11] ? 'T' : 'F'), 2500);
checkUniformMatch('weird-7 exact uniformity', 5, 4, 8, 6, 'weird-7', {},
  (b) => adjacentCountCells(b, 5, 4, 7) >= 1,
  (b) => adjacentCountCells(b, 5, 4, 7) + ':' + (b[7] ? 'T' : 'F') + ':' + (b[11] ? 'T' : 'F'), 2500);
checkUniformMatch('weird-multi-7 exact uniformity (overlap+disjoint)', 6, 4, 14, 7, 'weird-multi-7', {},
  (b) => adjacentCountCells(b, 6, 4, 7) >= 2,
  (b) => adjacentCountCells(b, 6, 4, 7) + ':' + (b[10] ? 'T' : 'F') + ':' + (b[14] ? 'T' : 'F'), 2500);
checkUniformMatch('weird-one-side exact uniformity', 6, 4, 8, 0, 'weird-one-side', { imbalance: 2 },
  (b) => Math.max(...halfRegionCounts(b, 6, 4)) >= 7,
  (b) => halfRegionCounts(b, 6, 4).map((c, i) => c >= 7 ? i : '').join(','), 2000);
checkUniformMatch('weird-one-corner exact uniformity', 6, 4, 8, 0, 'weird-one-corner', { imbalance: 2 },
  (b) => Math.max(...cornerRegionCounts(b, 6, 4)) >= 5,
  (b) => cornerRegionCounts(b, 6, 4).map((c, i) => c >= 5 ? i : '').join(','), 2000);

// Key suffix and display labels for weird generators.
check('weird-8 key suffix',
  BoardGenerators.keySuffix(generatorWithDefaults('weird-8')) === '+weird-8');
check('weird-one-side key suffix',
  BoardGenerators.keySuffix(generatorWithDefaults('weird-one-side'))
    === '+weird-one-side(imbalance=3.5)');
check('weird-one-side display label',
  BoardGenerators.displayLabel(generatorWithDefaults('weird-one-side'))
    === 'Weird: one side (imbalance 3.5)');
check('weird-8 infeasible message on 8x1',
  typeof BoardGenerators.infeasibleReason(generatorWithDefaults('weird-8'), 8, 1, 1) === 'string');
check('weird-one-corner valid param block',
  BoardGenerators.validParamsBlock({ 'weird-one-corner': { imbalance: 4 } }));
check('weird-one-corner out-of-range imbalance rejected',
  !BoardGenerators.validParamsBlock({ 'weird-one-corner': { imbalance: 9 } }));

console.log('generators-test: ' + checks + ' checks passed');
