'use strict';

const VISIBLE_PROOF_VERSION = 'all-consistent-layouts-v1';

//-------GUARDIAN ANGEL: SEALED-POCKET MERCY (pure logic, no DOM, no hidden-state judgment)-------
//
// A Guardian Angel event is a bare click into a certified sealed pocket: a
// minimal group of still-unknown cells whose valid mine layouts all have the
// same mine total, give every cell in the group the same mine odds, and look
// identical from everywhere outside the group. No outside play can make the
// first entry knowable, so that entry is guaranteed safe.
//
// Qualification uses only the player's information:
//   { width, height, mines, revealed: bool[], adjacent: int[] }
// Flags are annotations, not evidence. The current hidden layout is not an
// input to certifyEntry. Chords never call this module.
//
// Certification runs in two stages, without layout enumeration:
//   1. Independent placement groups: pinned k-of-n twin groups, invariant
//      balanced alternating chains, sea-completed uneven chains, the pinned
//      untouched sea as one k-of-n blind group (even across disconnected
//      walled-off sea islands), and DP-counted equal-odds pinned or
//      mine-total-coupled regions.
//   2. Directed observation dependencies: an edge X -> Y means an openable
//      square in Y can distinguish X's layouts. Minimal sink strongly
//      connected components (no outgoing dependency and no external observer)
//      whose members share exact equal mine odds are certified — singly or as
//      a compound product of independent factors.

function guardianAngelNeighbors(index, width, height) {
  const x = index % width;
  const y = (index - x) / width;
  const result = [];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dy === 0) continue;
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      result.push(ny * width + nx);
    }
  }
  return result;
}

function rawClues(view) {
  const size = view.width * view.height;
  const clues = [];
  for (let i = 0; i < size; i++) {
    if (!view.revealed[i]) continue;
    const covered = guardianAngelNeighbors(i, view.width, view.height)
      .filter((n) => !view.revealed[n]);
    if (covered.length > 0) clues.push({ covered, count: view.adjacent[i] });
  }
  if (view.knownMines) {
    for (let i = 0; i < size; i++) {
      if (view.knownMines[i] && !view.revealed[i]) clues.push({ covered: [i], count: 1 });
    }
  }
  return clues;
}

// The latest exact proof. Repeated proofs of the same visible position
// (e.g. an Angelic chord over multiple cells) reuse it; a proof of another
// position replaces it.
let lastExactProof = null;

function exactProofKey(view, clues) {
  const visible = [];
  for (let i = 0; i < view.revealed.length; i++) {
    if (view.revealed[i]) visible.push(i + ':' + view.adjacent[i]);
  }
  const equations = clues.map((clue) =>
    clue.count + ':' + clue.covered.join(',')).join(';');
  return view.width + 'x' + view.height + '/' + view.mines
    + '|' + visible.join(',') + '|' + equations;
}

//-------LAYOUT COUNTS (whole numbers, no work limit)-------
//
// How many mine layouts the numbers allow, counted rather than listed (the
// method of JSMinesweeper's probability engine; reference/jsminesweeper.md).
// Squares touching exactly the same numbers form one box: s squares holding
// m mines have choose(s, m) layouts, whichever squares hold them. A group's
// boxes are swept breadth-first from a box far from the first, so the boxes
// of each number sit close together in the sweep. After each box the state
// is what each number with boxes on both sides of the sweep still needs, and
// partial layouts in the same state merge into one count. A backward sweep
// counts each state's completions; the two together count the layouts
// mining each box. Counts are BigInts: whole-board counts pass 2^53 at once.
// The work grows with how many numbers the sweep holds open at once, which
// play keeps small. There is no limit and no substitute value; deciding
// whether a position has any layout is NP-complete (Kaye 2000), so a
// contrived position can still take long.
//
// Counts are polynomials stored as counts[j][k]: the layouts holding k
// mines, j of them on tracked squares (one row, j = 0, when none is).

const SMALL_CHOOSE = [];
for (let n = 0; n <= 8; n++) {
  const row = [1n];
  for (let k = 1; k <= n; k++) row.push(row[k - 1] * BigInt(n - k + 1) / BigInt(k));
  SMALL_CHOOSE.push(row);
}

// choose(n, k) for the n a box or one square's neighbors can have (up to 8).
function smallChoose(n, k) {
  return k < 0 || k > n ? 0n : SMALL_CHOOSE[n][k];
}

// choose(n, k) for every k from `from` to `to`, out[k - from]; 0 outside
// 0..n. Each step of the product formula is itself a binomial, so every
// division is exact.
function chooseRange(n, from, to) {
  const out = new Array(Math.max(0, to - from + 1)).fill(0n);
  const start = Math.max(0, from);
  const end = Math.min(n, to);
  if (start > end) return out;
  const side = Math.min(start, n - start);
  let value = 1n;
  for (let i = 1; i <= side; i++) value = value * BigInt(n - side + i) / BigInt(i);
  for (let k = start; k <= end; k++) {
    out[k - from] = value;
    value = value * BigInt(n - k) / BigInt(k + 1);
  }
  return out;
}

function choose(n, k) {
  if (k < 0 || k > n) return 0n;
  return n <= 8 ? SMALL_CHOOSE[n][k] : chooseRange(n, k, k)[0];
}

// target[j + dj][k + dk] += source[j][k] * factor.
function addCounts(target, source, dj, dk, factor) {
  for (let j = 0; j < source.length; j++) {
    const from = source[j];
    if (from.length === 0) continue;
    while (target.length <= j + dj) target.push([]);
    const to = target[j + dj];
    while (to.length < from.length + dk) to.push(0n);
    for (let k = 0; k < from.length; k++) {
      if (from[k] !== 0n) to[k + dk] += factor === 1n ? from[k] : from[k] * factor;
    }
  }
}

// target += a * b as polynomials: the layouts of two parts together. Mine
// counts above maxMines are dropped, since no board position holds them.
function addProduct(target, a, b, maxMines) {
  for (let ja = 0; ja < a.length; ja++) {
    const rowA = a[ja];
    for (let jb = 0; jb < b.length; jb++) {
      const rowB = b[jb];
      if (rowA.length === 0 || rowB.length === 0) continue;
      const length = Math.min(maxMines + 1, rowA.length + rowB.length - 1);
      if (length <= 0) continue;
      while (target.length <= ja + jb) target.push([]);
      const to = target[ja + jb];
      while (to.length < length) to.push(0n);
      for (let ka = 0; ka < rowA.length && ka < length; ka++) {
        const x = rowA[ka];
        if (x === 0n) continue;
        const last = Math.min(rowB.length, length - ka);
        for (let kb = 0; kb < last; kb++) {
          if (rowB[kb] !== 0n) to[ka + kb] += x * rowB[kb];
        }
      }
    }
  }
}

function multiplyCounts(a, b, maxMines = Infinity) {
  const out = [];
  addProduct(out, a, b, maxMines);
  return out;
}

// The count of tracked mines j and mines k, 0 where none was stored.
function countAt(counts, j, k) {
  if (j < 0 || j >= counts.length || k < 0) return 0n;
  const row = counts[j];
  return k < row.length ? row[k] : 0n;
}

// Breadth-first from a box farthest from each piece's first box, so the
// boxes of each number sit close together in the order.
function sweepOrder(boxes, boxesOfClue) {
  const order = [];
  const placed = new Uint8Array(boxes.length);
  const stamp = new Int32Array(boxes.length).fill(-1);
  const walk = (start, seen, mark, out) => {
    const queue = [start];
    mark(start);
    for (let at = 0; at < queue.length; at++) {
      for (const c of boxes[queue[at]].clueIds) {
        for (const other of boxesOfClue.get(c)) {
          if (seen(other)) continue;
          mark(other);
          queue.push(other);
        }
      }
    }
    if (out !== null) for (const b of queue) out.push(b);
    return queue[queue.length - 1];
  };
  for (let b = 0; b < boxes.length; b++) {
    if (placed[b] === 1) continue;
    const far = walk(b, (x) => stamp[x] === b, (x) => { stamp[x] = b; }, null);
    walk(far, (x) => placed[x] === 1, (x) => { placed[x] = 1; }, order);
  }
  return order;
}

// The state after a step puts `mines` mines in its box, or null when a
// number it touches would need fewer than none or more than its squares
// left can hold. A step's `carry[s]` is the new state's slot s: an index
// into the box's own numbers when >= 0, else slot -carry - 1 of the old.
function advanceState(step, state, mines) {
  const own = step.own;
  const left = new Array(own.length);
  for (let o = 0; o < own.length; o++) {
    const need = (own[o].slot >= 0 ? state[own[o].slot] : own[o].need) - mines;
    if (need < 0 || need > own[o].capacity) return null;
    left[o] = need;
  }
  const next = new Array(step.carry.length);
  for (let s = 0; s < next.length; s++) {
    const from = step.carry[s];
    next[s] = from >= 0 ? left[from] : state[-from - 1];
  }
  return next;
}

// The swept group: its boxes in sweep order, and for each step the states
// before it, each with its partial layouts (`counts`), where each mine
// count for the step's box leads (`next`, null where impossible), and its
// completions (null when none). needs[c]: the mines number c still needs
// among its covered squares; clueIdsOf.get(square): the numbers touching a
// square, ascending; tracked: a Set of squares, or null.
function sweepGroup(squares, clueIdsOf, needs, tracked) {
  const boxes = [];
  const boxByKey = new Map();
  for (const square of squares) {
    const clueIds = clueIdsOf.get(square);
    const isTracked = tracked !== null && tracked.has(square);
    const key = isTracked ? clueIds.join() + '+' : clueIds.join();
    let box = boxByKey.get(key);
    if (box === undefined) {
      box = { squares: [], clueIds, tracked: isTracked };
      boxByKey.set(key, box);
      boxes.push(box);
    }
    box.squares.push(square);
  }
  const boxesOfClue = new Map();
  boxes.forEach((box, b) => {
    for (const c of box.clueIds) {
      const list = boxesOfClue.get(c);
      if (list === undefined) boxesOfClue.set(c, [b]);
      else list.push(b);
    }
  });
  const order = sweepOrder(boxes, boxesOfClue);
  const position = new Int32Array(boxes.length);
  order.forEach((b, i) => { position[b] = i; });
  const lastStep = new Map();
  const unswept = new Map();
  for (const [c, list] of boxesOfClue) {
    let last = -1;
    let squaresLeft = 0;
    for (const b of list) {
      if (position[b] > last) last = position[b];
      squaresLeft += boxes[b].squares.length;
    }
    lastStep.set(c, last);
    unswept.set(c, squaresLeft);
  }

  const steps = [];
  let open = [];
  for (let i = 0; i < order.length; i++) {
    const box = boxes[order[i]];
    const size = box.squares.length;
    const slotOf = new Map(open.map((c, slot) => [c, slot]));
    const own = box.clueIds.map((c) => {
      unswept.set(c, unswept.get(c) - size);
      return { slot: slotOf.has(c) ? slotOf.get(c) : -1, need: needs[c], capacity: unswept.get(c) };
    });
    const next = open.filter((c) => lastStep.get(c) > i);
    for (const c of box.clueIds) if (!slotOf.has(c) && lastStep.get(c) > i) next.push(c);
    const ownOf = new Map(box.clueIds.map((c, o) => [c, o]));
    const carry = new Int32Array(next.length);
    next.forEach((c, s) => { carry[s] = ownOf.has(c) ? ownOf.get(c) : -slotOf.get(c) - 1; });
    steps.push({ size, tracked: box.tracked, own, carry });
    open = next;
  }

  const layers = [new Map([['', { state: [], counts: [[1n]], next: null, completions: null }]])];
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const following = new Map();
    for (const entry of layers[i].values()) {
      entry.next = new Array(step.size + 1).fill(null);
      for (let m = 0; m <= step.size; m++) {
        const state = advanceState(step, entry.state, m);
        if (state === null) continue;
        const key = state.join();
        let target = following.get(key);
        if (target === undefined) {
          target = { state, counts: [], next: null, completions: null };
          following.set(key, target);
        }
        entry.next[m] = target;
        addCounts(target.counts, entry.counts, step.tracked ? m : 0, m, smallChoose(step.size, m));
      }
    }
    layers.push(following);
  }
  // Every number is closed after the last box, so the last layer holds at
  // most the empty state.
  for (const entry of layers[steps.length].values()) entry.completions = [[1n]];
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    for (const entry of layers[i].values()) {
      let completions = null;
      for (let m = 0; m <= step.size; m++) {
        const target = entry.next[m];
        if (target === null || target.completions === null) continue;
        if (completions === null) completions = [];
        addCounts(completions, target.completions, step.tracked ? m : 0, m, smallChoose(step.size, m));
      }
      entry.completions = completions;
    }
  }
  if (layers[0].get('').completions === null) throw new Error('visible clues have no valid layout');
  return { boxes, order, steps, layers };
}

// Every layout of a group, counted: the boxes, layouts[j][k], and per box
// mineLayouts[b][j][k], the layouts mining one given square of box b.
function countGroup(squares, clueIdsOf, needs, tracked) {
  const { boxes, order, steps, layers } = sweepGroup(squares, clueIdsOf, needs, tracked);
  const mineLayouts = new Array(boxes.length);
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const mined = [];
    for (const entry of layers[i].values()) {
      if (entry.completions === null) continue;
      let after = null;
      for (let m = 1; m <= step.size; m++) {
        const target = entry.next[m];
        if (target === null || target.completions === null) continue;
        if (after === null) after = [];
        addCounts(after, target.completions, step.tracked ? m : 0, m, smallChoose(step.size - 1, m - 1));
      }
      if (after !== null) addProduct(mined, entry.counts, after, Infinity);
    }
    mineLayouts[order[i]] = mined;
  }
  return { boxes, layouts: layers[0].get('').completions, mineLayouts };
}

// Every layout of a group, listed: calls visit(mined) once per layout with
// a Uint8Array over `squares`, 1 where the layout puts a mine; the array is
// reused between calls. The sweep's states lead only to completions, so the
// walk never backtracks out of a dead end.
function listGroupLayouts(squares, clueIdsOf, needs, visit) {
  const { boxes, order, steps, layers } = sweepGroup(squares, clueIdsOf, needs, null);
  const indexOf = new Map(squares.map((square, i) => [square, i]));
  const boxSquares = order.map((b) => boxes[b].squares.map((square) => indexOf.get(square)));
  const mined = new Uint8Array(squares.length);
  const place = (i, entry) => {
    if (i === steps.length) {
      visit(mined);
      return;
    }
    const at = boxSquares[i];
    for (let m = 0; m <= at.length; m++) {
      const target = entry.next[m];
      if (target === null || target.completions === null) continue;
      // Every choice of m of the box's squares.
      const chosen = Array.from({ length: m }, (_, c) => c);
      for (;;) {
        for (let c = 0; c < m; c++) mined[at[chosen[c]]] = 1;
        place(i + 1, target);
        for (let c = 0; c < m; c++) mined[at[chosen[c]]] = 0;
        let c = m - 1;
        while (c >= 0 && chosen[c] === at.length - m + c) c--;
        if (c < 0) break;
        chosen[c]++;
        for (let d = c + 1; d < m; d++) chosen[d] = chosen[d - 1] + 1;
      }
    }
  };
  place(0, layers[0].get(''));
}

// The residual numbers once `status`'s facts are applied: needs[c] and the
// numbers touching each unresolved cell, ascending.
function residualNumbers(clues, status) {
  const needs = [];
  const covered = [];
  const clueIdsOf = new Map();
  for (const clue of clues) {
    const unknown = [];
    let need = clue.count;
    for (const cell of clue.covered) {
      const fact = status.get(cell);
      if (fact === 1) need--;
      else if (fact !== 2) unknown.push(cell);
    }
    if (need < 0 || need > unknown.length) {
      throw new Error('visible clues are inconsistent');
    }
    if (unknown.length === 0) continue;
    const clueIndex = needs.length;
    needs.push(need);
    covered.push(unknown);
    for (const cell of unknown) {
      if (!clueIdsOf.has(cell)) clueIdsOf.set(cell, []);
      clueIdsOf.get(cell).push(clueIndex);
    }
  }
  return { needs, covered, clueIdsOf };
}

// Connected components of unresolved cells linked by residual numbers,
// each holding its cells and sorted residual clue indices, plus cell -> component.
function linkedComponents(covered, clueIdsOf) {
  const components = [];
  const componentOfCell = new Map();
  for (const start of clueIdsOf.keys()) {
    if (componentOfCell.has(start)) continue;
    const componentIndex = components.length;
    const cells = [];
    const clueSet = new Set();
    const stack = [start];
    componentOfCell.set(start, componentIndex);
    while (stack.length > 0) {
      const cell = stack.pop();
      cells.push(cell);
      for (const clueIndex of clueIdsOf.get(cell)) {
        if (clueSet.has(clueIndex)) continue;
        clueSet.add(clueIndex);
        for (const other of covered[clueIndex]) {
          if (componentOfCell.has(other)) continue;
          componentOfCell.set(other, componentIndex);
          stack.push(other);
        }
      }
    }
    components.push({ cells, clues: [...clueSet].sort((a, b) => a - b) });
  }
  return { components, componentOfCell };
}

// Counts one residual component's layouts by mine count, reading from and
// populating `groupCounts` (when given) keyed by its exact residual numbers.
// Shared with odds.js so unchanged components counted during proof are not
// recounted when scoring guesses.
function countComponent(cells, clueIds, covered, clueIdsOf, needs, groupCounts) {
  let key = null;
  if (groupCounts !== undefined) {
    key = cells.join() + '|' + clueIds.map((c) => needs[c] + ':' + covered[c].join()).join(';');
    const known = groupCounts.get(key);
    if (known !== undefined) return known;
  }
  const { boxes, layouts, mineLayouts } = countGroup(cells, clueIdsOf, needs, null);
  const length = cells.length + 1;
  const dense = (counts) => {
    const row = counts.length > 0 ? counts[0].slice(0, length) : [];
    while (row.length < length) row.push(0n);
    return row;
  };
  const byMines = dense(layouts);
  const mineCounts = [];
  byMines.forEach((count, k) => { if (count > 0n) mineCounts.push(k); });
  const group = { cells, boxes: boxes.map((box) => ({ squares: box.squares })), layouts: byMines,
    mineLayouts: mineLayouts.map(dense), mineCounts };
  if (key !== null) groupCounts.set(key, group);
  return group;
}

// Every layout of the unresolved frontier the visible numbers allow,
// counted per group of cells the numbers link. Each counted group holds
// its boxes' squares, layouts[k] (its layouts with k mines),
// mineLayouts[b][k], and the mine counts some layout of it holds;
// `frontier` holds every cell some number touches. `groupCounts`, when
// given, is a Map kept for one game's positions, from a group's exact
// numbers to its count: a click changes only the groups beside it, and the
// others are read back rather than counted again.
function countNumberLayouts(clues, status, groupCounts) {
  const { needs, covered, clueIdsOf } = residualNumbers(clues, status);
  const { components } = linkedComponents(covered, clueIdsOf);
  const counted = components.map(({ cells, clues: clueIds }) =>
    countComponent(cells, clueIds, covered, clueIdsOf, needs, groupCounts));
  return { counted, frontier: new Set(clueIdsOf.keys()) };
}

function addMineCounts(reachable, counts, limit) {
  const next = new Uint8Array(limit + 1);
  for (let s = 0; s <= limit; s++) {
    if (reachable[s] === 0) continue;
    for (const count of counts) {
      if (s + count <= limit) next[s + count] = 1;
    }
  }
  return next;
}

// A cell is a fact when every layout of its group holding one of `counts`
// mines gives it the same value.
function markComponent(component, counts, mark) {
  component.boxes.forEach((box, b) => {
    const mined = component.mineLayouts[b];
    let canBeMine = false;
    let canBeSafe = false;
    for (const count of counts) {
      if (mined[count] > 0n) canBeMine = true;
      if (mined[count] < component.layouts[count]) canBeSafe = true;
    }
    const fact = !canBeMine ? 2 : !canBeSafe ? 1 : 0;
    if (fact !== 0) for (const cell of box.squares) mark(cell, fact);
  });
}

// What every layout the numbers allow agrees on, whatever its mine count.
// The sea, which no number touches, is never marked.
function markNumberFacts(counted, mark) {
  for (const component of counted) markComponent(component, component.mineCounts, mark);
}

// The board's mine total joins the counted groups and the sea: each group's
// mine counts that some whole-board layout allows, and the sea's fact when
// every such layout fills it or leaves it empty (null otherwise). It reads
// `status` as the count saw it, before any of its facts are marked.
function mineTotalVerdict(view, status, counted, frontier) {
  let knownMines = 0;
  const unresolved = [];
  for (let cell = 0; cell < view.width * view.height; cell++) {
    if (view.revealed[cell]) continue;
    const fact = status.get(cell);
    if (fact === 1) knownMines++;
    else if (fact !== 2) unresolved.push(cell);
  }
  const sea = unresolved.filter((cell) => !frontier.has(cell));
  const target = view.mines - knownMines;
  if (target < 0 || target > unresolved.length) {
    throw new Error('global mine count contradicts visible clues');
  }

  const count = counted.length;
  const base = new Uint8Array(target + 1);
  base[0] = 1;
  const prefix = new Array(count + 1);
  prefix[0] = base;
  for (let i = 0; i < count; i++) {
    prefix[i + 1] = addMineCounts(prefix[i], counted[i].mineCounts, target);
  }
  const suffix = new Array(count + 1);
  suffix[count] = base;
  for (let i = count - 1; i >= 0; i--) {
    suffix[i] = addMineCounts(suffix[i + 1], counted[i].mineCounts, target);
  }

  const allSums = prefix[count];
  let anySeaPossible = false;
  let allSeaZero = true;
  let allSeaFull = true;
  for (let sum = Math.max(0, target - sea.length); sum <= target; sum++) {
    if (allSums[sum] === 0) continue;
    const seaMines = target - sum;
    anySeaPossible = true;
    if (seaMines !== 0) allSeaZero = false;
    if (seaMines !== sea.length) allSeaFull = false;
  }
  if (!anySeaPossible) {
    throw new Error('visible clues and global mine count have no valid layout');
  }

  const sufPref = new Int32Array(target + 2);
  const feasibleCounts = counted.map((component, i) => {
    const pre = prefix[i];
    const suf = suffix[i + 1];
    sufPref[0] = 0;
    for (let s = 0; s <= target; s++) sufPref[s + 1] = sufPref[s] + suf[s];
    const counts = [];
    for (const localCount of component.mineCounts) {
      const high = target - localCount;
      if (high < 0) continue;
      const low = high - sea.length;
      for (let a = 0; a <= high; a++) {
        if (pre[a] === 0) continue;
        const from = Math.max(0, low - a);
        const to = Math.min(target, high - a);
        if (from <= to && sufPref[to + 1] > sufPref[from]) {
          counts.push(localCount);
          break;
        }
      }
    }
    if (counts.length === 0) {
      throw new Error('component has no globally valid layout');
    }
    return counts;
  });

  const seaFact = allSeaZero ? 2 : allSeaFull ? 1 : null;
  return { feasibleCounts, sea, seaFact };
}

function markMineTotalFacts(counted, verdict, mark) {
  counted.forEach((component, i) => markComponent(component, verdict.feasibleCounts[i], mark));
  if (verdict.seaFact !== null) for (const cell of verdict.sea) mark(cell, verdict.seaFact);
}

// Exhaustive visible-information proof. Frontier groups are counted
// independently, then joined through the board's total mine count and the
// unconstrained sea. A cell is marked only when every globally consistent
// layout gives it the same value. Without the mine total (`useGlobal`
// false) a cell is marked when every layout the numbers allow, whatever its
// mine count, gives it the same value.
function proveExactFacts(view, clues, status, mark, useGlobal) {
  const { counted, frontier } = countNumberLayouts(clues, status);
  if (useGlobal) {
    markMineTotalFacts(counted, mineTotalVerdict(view, status, counted, frontier), mark);
  } else {
    markNumberFacts(counted, mark);
  }
}

// The local rules to a fixpoint: counting single clues (`useCount`),
// comparing overlapping pairs (`useSubset`), and the mine total's
// all-or-none rule (`useGlobal`).
function applyRules(view, clues, status, mark, useCount, useSubset, useGlobal) {
  const size = view.width * view.height;
  let changed = true;
  while (changed) {
    changed = false;
    const before = status.size;
    const residuals = [];

    for (const clue of clues) {
      const unknown = [];
      let need = clue.count;
      for (const cell of clue.covered) {
        const fact = status.get(cell);
        if (fact === 1) need--;
        else if (fact !== 2) unknown.push(cell);
      }
      if (need < 0 || need > unknown.length) {
        throw new Error('visible clues are inconsistent');
      }
      if (unknown.length === 0) continue;
      residuals.push({ unknown, need });
    }

    if (useCount) {
      for (const residual of residuals) {
        if (residual.need === 0) {
          for (const cell of residual.unknown) mark(cell, 2);
        } else if (residual.need === residual.unknown.length) {
          for (const cell of residual.unknown) mark(cell, 1);
        }
      }
    }

    if (useSubset && status.size === before) {
      // After a count pass that marked nothing, every residual needs
      // strictly between none and all of its cells, so a pair sharing no
      // cell can neither mark nor contradict. Only overlapping pairs are
      // compared then, in the same order as the all-pairs loop.
      const residualSets = residuals.map((residual) => new Set(residual.unknown));
      const residualsOfCell = new Map();
      if (useCount) {
        residuals.forEach((residual, index) => {
          for (const cell of residual.unknown) {
            if (!residualsOfCell.has(cell)) residualsOfCell.set(cell, []);
            residualsOfCell.get(cell).push(index);
          }
        });
      }
      for (let i = 0; i < residuals.length; i++) {
        let partners;
        if (useCount) {
          const overlapping = new Set();
          for (const cell of residuals[i].unknown) {
            for (const other of residualsOfCell.get(cell)) if (other > i) overlapping.add(other);
          }
          partners = [...overlapping].sort((a, b) => a - b);
        } else {
          partners = [];
          for (let j = i + 1; j < residuals.length; j++) partners.push(j);
        }
        for (const j of partners) {
          const left = residuals[i];
          const right = residuals[j];
          const leftOnly = left.unknown.filter((cell) => !residualSets[j].has(cell));
          const rightOnly = right.unknown.filter((cell) => !residualSets[i].has(cell));
          const difference = left.need - right.need;
          if (difference < -rightOnly.length || difference > leftOnly.length) {
            throw new Error('visible clues are inconsistent');
          }
          if (difference === leftOnly.length) {
            for (const cell of leftOnly) mark(cell, 1);
            for (const cell of rightOnly) mark(cell, 2);
          } else if (difference === -rightOnly.length) {
            for (const cell of leftOnly) mark(cell, 2);
            for (const cell of rightOnly) mark(cell, 1);
          }
        }
      }
    }

    if (useGlobal) {
      let knownMines = 0;
      const globallyUnknown = [];
      for (let i = 0; i < size; i++) {
        if (view.revealed[i]) continue;
        const fact = status.get(i);
        if (fact === 1) knownMines++;
        else if (fact !== 2) globallyUnknown.push(i);
      }
      const minesLeft = view.mines - knownMines;
      if (minesLeft < 0 || minesLeft > globallyUnknown.length) {
        throw new Error('global mine count contradicts visible clues');
      }
      if (minesLeft === 0) {
        for (const cell of globallyUnknown) mark(cell, 2);
      } else if (minesLeft === globallyUnknown.length) {
        for (const cell of globallyUnknown) mark(cell, 1);
      }
    }

    changed = status.size !== before;
  }
}

// Sound local deduction to a fixpoint:
// - a clue needing zero/all of its unresolved cells proves them safe/mined;
// - subtracting any two overlapping residual clues can expose extreme
//   one-sided differences (strict subsets are one instance);
// - the default exact pass counts every globally consistent frontier
//   layout and applies the total mine count across components and sea;
//   without `global` it counts every layout the numbers allow.
// The exact pass always completes (`complete`); a rules-only proof is
// marked incomplete. Every returned fact is sound.
//
// Status values remain 1=mine and 2=safe for the public test interface.
function proveFacts(view, clues, opts) {
  opts = opts || {};
  const useCount = opts.count !== false;
  const useSubset = opts.subset !== false;
  const useGlobal = opts.global !== false;
  const useExact = opts.exact !== false && useCount && useSubset;
  // Only the full proof is the one a click asks for several times.
  const cacheKey = useExact && useGlobal ? exactProofKey(view, clues) : null;
  if (cacheKey !== null && lastExactProof !== null && lastExactProof.key === cacheKey) {
    return lastExactProof.facts;
  }
  const status = new Map();
  const mark = (cell, value) => {
    const previous = status.get(cell);
    if (previous !== undefined && previous !== value) {
      throw new Error('visible clues prove cell ' + cell + ' both safe and mined');
    }
    if (previous === undefined) status.set(cell, value);
  };

  applyRules(view, clues, status, mark, useCount, useSubset, useGlobal);
  if (useExact) {
    proveExactFacts(view, clues, status, mark, useGlobal);
    status.complete = true;
    status.method = useGlobal ? 'all-consistent-layouts' : 'all-number-layouts';
    if (cacheKey !== null) lastExactProof = { key: cacheKey, facts: status };
  } else {
    status.complete = false;
    status.method = 'rules-only';
  }
  return status;
}

// The deduction levels (docs/product/design-axis.md, "Deduction levels"),
// easiest first: what a proof may use. Each level adds one kind of reasoning
// to the level before it, so it proves every fact the levels below it prove:
// counting single numbers, one at a time; comparing two numbers that share
// covered squares; every layout all the numbers allow together; and only
// those layouts that hold the board's mine total, which is every fact the
// visible board proves. A fact's level is the first level that proves it.
const DEDUCTION_LEVELS = Object.freeze([
  Object.freeze({ id: 'counting', proof: Object.freeze({ subset: false, global: false, exact: false }) }),
  Object.freeze({ id: 'overlap', proof: Object.freeze({ global: false, exact: false }) }),
  Object.freeze({ id: 'allNumbers', proof: Object.freeze({ global: false }) }),
  Object.freeze({ id: 'mineTotal', proof: Object.freeze({}) }),
]);

// Every deduction level in one pass, each stage continuing from the facts of
// the stages before it, so each fact is marked once, by the first level that
// proves it; all numbers and the mine total share one count. Returns the
// facts as proveFacts' full proof gives them and `levelOf`, each fact's
// level id.
//
// `earlier`, when given, is this function's result for an earlier position
// of the same game, every square open there open here. Its facts of the
// first three levels still hold here at that level or an easier one: an
// opened square was safe, so the numbers that proved them prove them
// still, and more numbers only remove layouts. Each of those stages starts
// from the earlier facts of its level, after the easier stages have had
// their turn, so every fact keeps the first level that proves it here. The
// mine total's facts are counted again: marked before the count, they
// would let it prove from the mine total what it labels all numbers.
// `groupCounts`: countNumberLayouts' counts kept for the same game.
function proveLevels(view, clues, earlier, groupCounts) {
  const facts = new Map();
  const levelOf = new Map();
  let level = 'counting';
  const mark = (cell, value) => {
    const previous = facts.get(cell);
    if (previous !== undefined && previous !== value) {
      throw new Error('visible clues prove cell ' + cell + ' both safe and mined');
    }
    if (previous === undefined) {
      facts.set(cell, value);
      levelOf.set(cell, level);
    }
  };
  const resume = () => {
    if (earlier === undefined) return;
    for (const [cell, id] of earlier.levelOf) {
      if (id === level && !view.revealed[cell]) mark(cell, earlier.facts.get(cell));
    }
  };
  resume();
  applyRules(view, clues, facts, mark, true, false, false);
  level = 'overlap';
  resume();
  applyRules(view, clues, facts, mark, true, true, false);
  level = 'allNumbers';
  resume();
  const { counted, frontier } = countNumberLayouts(clues, facts, groupCounts);
  const verdict = mineTotalVerdict(view, facts, counted, frontier);
  markNumberFacts(counted, mark);
  level = 'mineTotal';
  markMineTotalFacts(counted, verdict, mark);
  facts.complete = true;
  facts.method = 'all-consistent-layouts';
  return { facts, levelOf };
}

// provenFacts: the position's proof under the default options when the
// caller already holds it (proveLevels and proveFacts prove the same
// facts), else proved here.
function buildStructure(view, proofOptions, provenFacts) {
  const size = view.width * view.height;
  if (view.revealed.length !== size || view.adjacent.length !== size) {
    throw new Error('board view has the wrong size');
  }

  const raw = rawClues(view);
  const facts = provenFacts === undefined ? proveFacts(view, raw, proofOptions) : provenFacts;
  const frontierSet = new Set();
  for (const clue of raw) {
    for (const cell of clue.covered) frontierSet.add(cell);
  }
  const { needs, covered, clueIdsOf: cluesOfCell } = residualNumbers(raw, facts);
  const clues = needs.map((count, i) => ({ covered: covered[i], count }));
  const { components, componentOfCell } = linkedComponents(covered, cluesOfCell);

  const seaCells = [];
  for (let i = 0; i < size; i++) {
    if (!view.revealed[i] && !frontierSet.has(i) && !facts.has(i)) seaCells.push(i);
  }
  const seaSet = new Set(seaCells);
  const seaComponents = [];
  const seaComponentOfCell = new Map();
  // Each sea square's component index plus one, 0 while unassigned. The
  // neighbors are walked in place, in guardianAngelNeighbors' order (each
  // component's cell order depends on it), without a list per square: this
  // fill runs on every structure, early in a game over most of the board.
  const seaIndexOf = new Int32Array(size);
  const isSea = new Uint8Array(size);
  for (const cell of seaCells) isSea[cell] = 1;
  const { width, height } = view;
  for (const start of seaCells) {
    if (seaIndexOf[start] !== 0) continue;
    const seaIndex = seaComponents.length;
    const cells = [];
    const stack = [start];
    seaIndexOf[start] = seaIndex + 1;
    seaComponentOfCell.set(start, seaIndex);
    while (stack.length > 0) {
      const cell = stack.pop();
      cells.push(cell);
      const x = cell % width;
      const y = (cell - x) / width;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if ((dx === 0 && dy === 0) || nx < 0 || nx >= width) continue;
          const other = ny * width + nx;
          if (isSea[other] === 0 || seaIndexOf[other] !== 0) continue;
          seaIndexOf[other] = seaIndex + 1;
          seaComponentOfCell.set(other, seaIndex);
          stack.push(other);
        }
      }
    }
    seaComponents.push(cells);
  }

  let provenMineCount = 0;
  for (const value of facts.values()) if (value === 1) provenMineCount++;

  return {
    view,
    facts,
    clues,
    cluesOfCell,
    components,
    componentOfCell,
    frontierSet,
    seaCells,
    seaSet,
    seaComponents,
    seaComponentOfCell,
    provenMineCount,
  };
}

// The candidate groups inside one residual component, each judged on its
// own. A component joins every covered cell that shares a clue with
// another, so two 50/50s seen by one common number are one component with
// four layouts, yet each 50/50 alone is a family below (2026-10-21; until
// then only whole components were judged, and such a pair was refused).
//
// Twin groups hold the cells touched by exactly the same residual clues.
// Each of those clues covers the whole group, so any rearrangement of mines
// inside it changes no clue's count. A group's mine count is pinned when a
// clue covers exactly the group, or when subtracting the pinned groups a
// clue covers leaves only this group.
//
// Pair chains hold the cells linked by x+y=1 clues: every consistent layout
// is one of the chain's two alternating colorings.
function componentGroups(structure, component) {
  const twinsByKey = new Map();
  const twinOfCell = new Map();
  for (const cell of component.cells) {
    const key = structure.cluesOfCell.get(cell).join(',');
    if (!twinsByKey.has(key)) twinsByKey.set(key, { cells: [], mineCount: null });
    const twins = twinsByKey.get(key);
    twins.cells.push(cell);
    twinOfCell.set(cell, twins);
  }
  const clueGroups = component.clues.map((clueIndex) => {
    const clue = structure.clues[clueIndex];
    return { count: clue.count, groups: [...new Set(clue.covered.map((cell) => twinOfCell.get(cell)))] };
  });
  let pinned = true;
  while (pinned) {
    pinned = false;
    for (const clue of clueGroups) {
      const open = clue.groups.filter((twins) => twins.mineCount === null);
      if (open.length !== 1) continue;
      let count = clue.count;
      for (const twins of clue.groups) if (twins.mineCount !== null) count -= twins.mineCount;
      if (count < 0 || count > open[0].cells.length) throw new Error('visible clues are inconsistent');
      open[0].mineCount = count;
      pinned = true;
    }
  }

  const partners = new Map(component.cells.map((cell) => [cell, []]));
  for (const clueIndex of component.clues) {
    const clue = structure.clues[clueIndex];
    if (clue.covered.length !== 2 || clue.count !== 1) continue;
    const [a, b] = clue.covered;
    partners.get(a).push(b);
    partners.get(b).push(a);
  }
  const chainOfCell = new Map();
  for (const start of component.cells) {
    if (chainOfCell.has(start)) continue;
    const chain = { cells: [], partitionA: [], partitionB: [] };
    const side = new Map([[start, 0]]);
    const stack = [start];
    while (stack.length > 0) {
      const cell = stack.pop();
      chain.cells.push(cell);
      (side.get(cell) === 0 ? chain.partitionA : chain.partitionB).push(cell);
      chainOfCell.set(cell, chain);
      for (const other of partners.get(cell)) {
        if (!side.has(other)) {
          side.set(other, 1 - side.get(cell));
          stack.push(other);
        } else if (side.get(other) === side.get(cell)) {
          throw new Error('x+y=1 clues form an odd cycle');
        }
      }
    }
  }
  return { twinOfCell, chainOfCell };
}

function balancedChain(chain) {
  return chain.cells.length >= 2 && chain.partitionA.length === chain.partitionB.length;
}

// True when every residual clue touching the chain sees as many cells of
// one side as of the other, so switching sides changes no count.
function chainCluesAreInvariant(structure, chain) {
  const aSet = new Set(chain.partitionA);
  const bSet = new Set(chain.partitionB);
  const touching = new Set();
  for (const cell of chain.cells) {
    for (const clueIndex of structure.cluesOfCell.get(cell)) touching.add(clueIndex);
  }
  for (const clueIndex of touching) {
    let seenA = 0;
    let seenB = 0;
    for (const cell of structure.clues[clueIndex].covered) {
      if (aSet.has(cell)) seenA++;
      else if (bSet.has(cell)) seenB++;
    }
    if (seenA !== seenB) return false;
  }
  return true;
}

function gcdInt(a, b) {
  let x = a;
  let y = b;
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

function multiplyCountRows(a, b, maxMines) {
  const length = Math.min(maxMines + 1, a.length + b.length - 1);
  const out = new Array(Math.max(0, length)).fill(0n);
  for (let i = 0; i < a.length && i < length; i++) {
    if (a[i] === 0n) continue;
    for (let j = 0; j < b.length && i + j < length; j++) {
      if (b[j] !== 0n) out[i + j] += a[i] * b[j];
    }
  }
  return out;
}

// Values proportional to choose(n, k) for k in [from, to], scaled by
// prod_{j=from+1..to} j so every step divides evenly without ever forming
// choose(n, from) on a large sea.
function relativeSeaWays(n, from, to) {
  if (from > to || from < 0 || to > n) return [];
  let scale = 1n;
  for (let k = from + 1; k <= to; k++) scale *= BigInt(k);
  const out = new Array(to - from + 1);
  out[0] = scale;
  for (let k = from; k < to; k++) {
    out[k - from + 1] = out[k - from] * BigInt(n - k) / BigInt(k + 1);
  }
  return out;
}

function isContiguousCounts(counts) {
  for (let i = 1; i < counts.length; i++) {
    if (counts[i] !== counts[i - 1] + 1) return false;
  }
  return true;
}

function buildLocalClueIndex(clues) {
  const needs = clues.map((clue) => clue.count);
  const covered = clues.map((clue) => clue.covered);
  const cluesOfCell = new Map();
  clues.forEach((clue, clueIndex) => {
    for (const cell of clue.covered) {
      let list = cluesOfCell.get(cell);
      if (list === undefined) {
        list = [];
        cluesOfCell.set(cell, list);
      }
      list.push(clueIndex);
    }
  });
  return { needs, covered, cluesOfCell };
}

// Peels every pinned twin group and invariant balanced chain out of a
// residual clue component. Each peeled group contributes a constant mine
// count to every shared clue, so subtracting them leaves self-contained
// residual sub-components for the remaining unpinned cells.
function peelComponent(cells, clues, pinnedGroups, remParts) {
  const { needs, cluesOfCell } = buildLocalClueIndex(clues);
  const mini = { clues, cluesOfCell };
  const groups = componentGroups(mini, { cells, clues: clues.map((_, i) => i) });
  const localPinned = [];
  const twinOwner = new Map();
  const chainSideA = new Set();
  const pinnedCells = new Set();
  const seenTwins = new Set();
  for (const cell of cells) {
    const twins = groups.twinOfCell.get(cell);
    if (seenTwins.has(twins)) continue;
    seenTwins.add(twins);
    if (twins.mineCount === null || twins.mineCount <= 0
        || twins.mineCount >= twins.cells.length) continue;
    const group = {
      kind: 'cardinality',
      cells: twins.cells.slice().sort((a, b) => a - b),
      mineCount: twins.mineCount,
    };
    localPinned.push(group);
    for (const member of group.cells) {
      pinnedCells.add(member);
      twinOwner.set(member, group);
    }
  }
  const seenChains = new Set();
  for (const cell of cells) {
    if (pinnedCells.has(cell)) continue;
    const chain = groups.chainOfCell.get(cell);
    if (seenChains.has(chain)) continue;
    seenChains.add(chain);
    if (!balancedChain(chain) || !chainCluesAreInvariant(mini, chain)) continue;
    if (chain.cells.some((member) => pinnedCells.has(member))) continue;
    const partitionA = chain.partitionA.slice().sort((a, b) => a - b);
    const partitionB = chain.partitionB.slice().sort((a, b) => a - b);
    const group = {
      kind: 'complement',
      cells: chain.cells.slice().sort((a, b) => a - b),
      mineCount: partitionA.length,
      partitionA,
      partitionB,
    };
    localPinned.push(group);
    for (const member of group.cells) pinnedCells.add(member);
    for (const member of partitionA) chainSideA.add(member);
  }

  if (localPinned.length === 0) {
    remParts.push({
      cells: cells.slice().sort((a, b) => a - b),
      clues,
      cluesOfCell,
      needs,
    });
    return;
  }

  for (const group of localPinned) pinnedGroups.push(group);
  if (pinnedCells.size === cells.length) return;

  const remClues = [];
  for (const clue of clues) {
    let count = clue.count;
    const countedTwins = new Set();
    const remCovered = [];
    for (const cell of clue.covered) {
      if (!pinnedCells.has(cell)) {
        remCovered.push(cell);
        continue;
      }
      const twin = twinOwner.get(cell);
      if (twin !== undefined) {
        if (!countedTwins.has(twin)) {
          countedTwins.add(twin);
          count -= twin.mineCount;
        }
      } else if (chainSideA.has(cell)) {
        count--;
      }
    }
    if (remCovered.length === 0) {
      if (count !== 0) throw new Error('visible clues are inconsistent');
      continue;
    }
    if (count < 0 || count > remCovered.length) {
      throw new Error('visible clues are inconsistent');
    }
    remClues.push({ covered: remCovered, count });
  }
  const remIndex = buildLocalClueIndex(remClues);
  const { components: subComponents } = linkedComponents(remIndex.covered, remIndex.cluesOfCell);
  for (const sub of subComponents) {
    const subClues = sub.clues.map((clueIndex) => remClues[clueIndex]);
    peelComponent(sub.cells, subClues, pinnedGroups, remParts);
  }
}

// Fast recognition for an uneven alternating chain whose shortfall is made up
// by the whole untouched sea, preserving its compact complement certificate
// without requiring boundary isolation before stage 2.
function trySeaCompletedChain(structure, remParts, remainingMines) {
  const sea = structure.seaCells;
  if (remParts.length !== 1 || sea.length === 0 || sea.length >= structure.cluesOfCell.size) {
    return null;
  }
  const part = remParts[0];
  const groups = componentGroups(part, {
    cells: part.cells,
    clues: part.clues.map((_, i) => i),
  });
  const chain = groups.chainOfCell.get(part.cells[0]);
  if (chain.cells.length !== part.cells.length
      || chain.partitionA.length === chain.partitionB.length) return null;
  const [larger, smaller] = chain.partitionA.length > chain.partitionB.length
    ? [chain.partitionA, chain.partitionB]
    : [chain.partitionB, chain.partitionA];
  if (larger.length - smaller.length !== sea.length) return null;
  if (remainingMines !== larger.length) return null;
  if (!chainCluesAreInvariant(part, chain)) return null;
  return {
    kind: 'complement',
    cells: [...chain.cells, ...sea].sort((a, b) => a - b),
    mineCount: larger.length,
    partitionA: larger.slice().sort((a, b) => a - b),
    partitionB: [...smaller, ...sea].sort((a, b) => a - b),
  };
}

// Exact DP analysis of any remaining unpinned sub-components and the sea
// (zero layout enumeration). Peels any sub-component whose globally feasible
// mine count is unique, treats an uncoupled sea as one k-of-n blind group,
// and emits a coupled equal-odds region when the remaining coupled parts and
// sea give every cell the same exact mine probability.
function analyzeUnpinnedRemainder(structure, remParts, remainingMines, groups) {
  const seaCells = structure.seaCells;
  const seaLen = seaCells.length;
  const counted = remParts.map((part) => {
    const dp = countGroup(part.cells, part.cluesOfCell, part.needs, null);
    const layouts = dp.layouts[0];
    const mineCounts = [];
    for (let k = 0; k < layouts.length; k++) if (layouts[k] > 0n) mineCounts.push(k);
    return { part, boxes: dp.boxes, layouts, mineLayouts: dp.mineLayouts, mineCounts };
  });

  const count = counted.length;
  const base = new Uint8Array(remainingMines + 1);
  base[0] = 1;
  const prefixReach = new Array(count + 1);
  prefixReach[0] = base;
  for (let i = 0; i < count; i++) {
    prefixReach[i + 1] = addMineCounts(prefixReach[i], counted[i].mineCounts, remainingMines);
  }
  const suffixReach = new Array(count + 1);
  suffixReach[count] = base;
  for (let i = count - 1; i >= 0; i--) {
    suffixReach[i] = addMineCounts(suffixReach[i + 1], counted[i].mineCounts, remainingMines);
  }

  const sufPref = new Int32Array(remainingMines + 2);
  const feasibleOf = counted.map((item, i) => {
    const pre = prefixReach[i];
    const suf = suffixReach[i + 1];
    sufPref[0] = 0;
    for (let s = 0; s <= remainingMines; s++) sufPref[s + 1] = sufPref[s] + suf[s];
    const counts = [];
    for (const localCount of item.mineCounts) {
      const high = remainingMines - localCount;
      if (high < 0) continue;
      const low = high - seaLen;
      for (let a = 0; a <= high; a++) {
        if (pre[a] === 0) continue;
        const from = Math.max(0, low - a);
        const to = Math.min(remainingMines, high - a);
        if (from <= to && sufPref[to + 1] > sufPref[from]) {
          counts.push(localCount);
          break;
        }
      }
    }
    return counts;
  });

  const feasibleSea = [];
  if (seaLen > 0) {
    const allSums = prefixReach[count];
    const maxSea = Math.min(seaLen, remainingMines);
    for (let s = 0; s <= maxSea; s++) {
      if (allSums[remainingMines - s] === 1) feasibleSea.push(s);
    }
  }

  const coupled = [];
  let minesLeft = remainingMines;
  for (let i = 0; i < count; i++) {
    const item = counted[i];
    const feasible = feasibleOf[i];
    if (feasible.length === 1) {
      const k = feasible[0];
      minesLeft -= k;
      const n = item.part.cells.length;
      const total = item.layouts[k];
      if (k > 0 && k < n && total > 1n) {
        const bigN = BigInt(n);
        const targetMineWays = total * BigInt(k);
        let equalOdds = true;
        for (let b = 0; b < item.boxes.length; b++) {
          const ways = item.mineLayouts[b][0][k] || 0n;
          if (ways * bigN !== targetMineWays) {
            equalOdds = false;
            break;
          }
        }
        if (equalOdds) {
          groups.push({
            kind: 'region',
            cells: item.part.cells.slice(),
            mineCount: k,
            components: [item],
            seaCells: [],
            contiguous: true,
          });
        }
      }
    } else if (feasible.length >= 2) {
      coupled.push({ item, feasible });
    }
  }

  if (coupled.length === 0) {
    if (seaLen >= 2 && minesLeft > 0 && minesLeft < seaLen) {
      groups.push({
        kind: 'sea',
        cells: seaCells.slice(),
        mineCount: minesLeft,
      });
    }
    return;
  }

  let coupledSea = seaCells;
  if (seaLen > 0 && feasibleSea.length === 1) {
    const s = feasibleSea[0];
    minesLeft -= s;
    coupledSea = [];
    if (seaLen >= 2 && s > 0 && s < seaLen) {
      groups.push({
        kind: 'sea',
        cells: seaCells.slice(),
        mineCount: s,
      });
    }
  }

  const coupledCount = coupled.length;
  const uCells = [];
  for (const { item } of coupled) for (const cell of item.part.cells) uCells.push(cell);
  for (const cell of coupledSea) uCells.push(cell);
  uCells.sort((a, b) => a - b);
  const uCellCount = uCells.length;
  if (!(minesLeft > 0 && minesLeft < uCellCount)) return;

  const prefix = new Array(coupledCount + 1);
  prefix[0] = [1n];
  for (let i = 0; i < coupledCount; i++) {
    prefix[i + 1] = multiplyCountRows(prefix[i], coupled[i].item.layouts, minesLeft);
  }
  const suffix = new Array(coupledCount + 1);
  suffix[coupledCount] = [1n];
  for (let i = coupledCount - 1; i >= 0; i--) {
    suffix[i] = multiplyCountRows(coupled[i].item.layouts, suffix[i + 1], minesLeft);
  }
  const front = prefix[coupledCount];

  let seaMin = 0;
  let seaMax = 0;
  let relSea = null;
  let total = 0n;
  const bigU = BigInt(uCellCount);
  const bigM = BigInt(minesLeft);

  if (coupledSea.length > 0) {
    let minFront = Infinity;
    let maxFront = -1;
    for (let f = 0; f < front.length; f++) {
      if (front[f] === 0n) continue;
      const s = minesLeft - f;
      if (s < 0 || s > coupledSea.length) continue;
      if (f < minFront) minFront = f;
      if (f > maxFront) maxFront = f;
    }
    if (maxFront < 0) return;
    seaMin = minesLeft - maxFront;
    seaMax = minesLeft - minFront;
    relSea = relativeSeaWays(coupledSea.length, seaMin, seaMax);
    let seaMineSum = 0n;
    for (let s = seaMin; s <= seaMax; s++) {
      const f = minesLeft - s;
      const fw = f < front.length ? front[f] : 0n;
      if (fw === 0n) continue;
      const term = fw * relSea[s - seaMin];
      total += term;
      seaMineSum += BigInt(s) * term;
    }
    if (total === 0n) return;
    if (seaMineSum * bigU !== total * bigM * BigInt(coupledSea.length)) return;
  } else {
    total = minesLeft < front.length ? front[minesLeft] : 0n;
    if (total <= 1n) return;
  }

  const targetMineWays = total * bigM;
  for (let i = 0; i < coupledCount; i++) {
    const { item, feasible } = coupled[i];
    const others = multiplyCountRows(prefix[i], suffix[i + 1], minesLeft);
    const rest = new Map();
    for (const k of feasible) {
      let ways = 0n;
      if (coupledSea.length > 0) {
        for (let s = seaMin; s <= seaMax; s++) {
          const o = minesLeft - k - s;
          if (o >= 0 && o < others.length && others[o] !== 0n) {
            ways += others[o] * relSea[s - seaMin];
          }
        }
      } else {
        const o = minesLeft - k;
        if (o >= 0 && o < others.length) ways = others[o];
      }
      rest.set(k, ways);
    }
    for (let b = 0; b < item.boxes.length; b++) {
      const mined = item.mineLayouts[b][0];
      let boxMineWays = 0n;
      for (const k of feasible) {
        const mk = k < mined.length ? mined[k] : 0n;
        if (mk !== 0n) boxMineWays += mk * rest.get(k);
      }
      if (boxMineWays * bigU !== targetMineWays) return;
    }
  }

  const partCount = coupledCount + (coupledSea.length > 0 ? 1 : 0);
  const contiguous = partCount <= 3
    || (coupled.every(({ feasible }) => isContiguousCounts(feasible))
      && (coupledSea.length === 0 || isContiguousCounts(feasibleSea)));
  groups.push({
    kind: 'region',
    cells: uCells,
    mineCount: minesLeft,
    components: coupled.map(({ item }) => item),
    seaCells: coupledSea.slice(),
    contiguous,
  });
}

function buildPlacementGroups(structure) {
  const groups = [];
  const remParts = [];
  for (const component of structure.components) {
    const compClues = component.clues.map((clueIndex) => structure.clues[clueIndex]);
    peelComponent(component.cells, compClues, groups, remParts);
  }
  let pinnedMines = 0;
  for (const group of groups) pinnedMines += group.mineCount;
  const remainingMines = structure.view.mines - structure.provenMineCount - pinnedMines;

  if (remParts.length === 0) {
    if (structure.seaCells.length >= 2 && remainingMines > 0
        && remainingMines < structure.seaCells.length) {
      groups.push({
        kind: 'sea',
        cells: structure.seaCells.slice(),
        mineCount: remainingMines,
      });
    }
    return groups;
  }

  const seaChain = trySeaCompletedChain(structure, remParts, remainingMines);
  if (seaChain !== null) {
    groups.push(seaChain);
    return groups;
  }

  analyzeUnpinnedRemainder(structure, remParts, remainingMines, groups);
  return groups;
}

// Covered non-proven-mine cells outside the sea: unresolved frontier cells
// plus any covered proven-safe cells. Used as a fast scan set when checking
// distinguishing observers of a large sea or sea-containing region.
function nonSeaOpenableCells(structure) {
  const { revealed } = structure.view;
  const list = [];
  const seen = new Set();
  for (const cell of structure.cluesOfCell.keys()) {
    seen.add(cell);
    list.push(cell);
  }
  for (const [cell, fact] of structure.facts) {
    if (fact === 2 && !revealed[cell] && !seen.has(cell)) {
      seen.add(cell);
      list.push(cell);
    }
  }
  return list;
}

function cardinalityObservers(structure, cells, cellSet, fastOutside) {
  const { width, height, revealed } = structure.view;
  const observers = [];
  if (fastOutside !== null && cells.length > fastOutside.length) {
    for (const cell of fastOutside) {
      if (cellSet.has(cell)) continue;
      let count = 0;
      for (const neighbor of guardianAngelNeighbors(cell, width, height)) {
        if (cellSet.has(neighbor)) count++;
      }
      if (count > 0 && count < cells.length) observers.push(cell);
    }
    return observers;
  }
  const touches = new Map();
  for (const cell of cells) {
    for (const neighbor of guardianAngelNeighbors(cell, width, height)) {
      if (revealed[neighbor] || cellSet.has(neighbor) || structure.facts.get(neighbor) === 1) continue;
      touches.set(neighbor, (touches.get(neighbor) || 0) + 1);
    }
  }
  for (const [observer, count] of touches) {
    if (count !== cells.length) observers.push(observer);
  }
  return observers;
}

function complementObservers(structure, shape, cellSet) {
  const { width, height, revealed } = structure.view;
  const diff = new Map();
  const markSide = (sideCells, delta) => {
    for (const cell of sideCells) {
      for (const neighbor of guardianAngelNeighbors(cell, width, height)) {
        if (revealed[neighbor] || cellSet.has(neighbor) || structure.facts.get(neighbor) === 1) continue;
        diff.set(neighbor, (diff.get(neighbor) || 0) + delta);
      }
    }
  };
  markSide(shape.partitionA, 1);
  markSide(shape.partitionB, -1);
  const observers = [];
  for (const [observer, balance] of diff) {
    if (balance !== 0) observers.push(observer);
  }
  return observers;
}

function regionObservers(structure, group, cellSet, fastOutside) {
  const { width, height, revealed } = structure.view;
  const candidates = new Set();
  if (group.seaCells.length > 0 && fastOutside !== null && group.cells.length > fastOutside.length) {
    for (const cell of fastOutside) {
      if (cellSet.has(cell)) continue;
      for (const neighbor of guardianAngelNeighbors(cell, width, height)) {
        if (cellSet.has(neighbor)) {
          candidates.add(cell);
          break;
        }
      }
    }
  } else {
    for (const cell of group.cells) {
      for (const neighbor of guardianAngelNeighbors(cell, width, height)) {
        if (revealed[neighbor] || cellSet.has(neighbor) || structure.facts.get(neighbor) === 1) continue;
        candidates.add(neighbor);
      }
    }
  }
  if (candidates.size === 0) return [];

  const partSets = group.components.map((item) => new Set(item.part.cells));
  const seaSet = group.seaCells.length > 0 ? new Set(group.seaCells) : null;
  const observers = [];

  for (const observer of candidates) {
    const nbs = guardianAngelNeighbors(observer, width, height);
    let acc = [[1n]];
    for (let p = 0; p < group.components.length; p++) {
      const item = group.components[p];
      const partSet = partSets[p];
      const tracked = [];
      for (const nb of nbs) if (partSet.has(nb)) tracked.push(nb);
      let poly;
      if (tracked.length > 0) {
        const sweep = sweepGroup(item.part.cells, item.part.cluesOfCell, item.part.needs, new Set(tracked));
        poly = sweep.layers[0].get('').completions;
      } else {
        poly = [item.layouts];
      }
      acc = multiplyCounts(acc, poly, group.mineCount);
    }

    const achievable = new Set();
    if (seaSet !== null) {
      let trackedSea = 0;
      for (const nb of nbs) if (seaSet.has(nb)) trackedSea++;
      const untrackedSea = group.seaCells.length - trackedSea;
      outer:
      for (let j0 = 0; j0 < acc.length; j0++) {
        const row = acc[j0];
        const limit = Math.min(group.mineCount, row.length - 1);
        for (let k0 = 0; k0 <= limit; k0++) {
          if (row[k0] === 0n) continue;
          const sNeed = group.mineCount - k0;
          const jtMin = Math.max(0, sNeed - untrackedSea);
          const jtMax = Math.min(trackedSea, sNeed);
          for (let jt = jtMin; jt <= jtMax; jt++) {
            achievable.add(j0 + jt);
            if (achievable.size >= 2) break outer;
          }
        }
      }
    } else {
      for (let j0 = 0; j0 < acc.length; j0++) {
        if (countAt(acc, j0, group.mineCount) > 0n) {
          achievable.add(j0);
          if (achievable.size >= 2) break;
        }
      }
    }
    if (achievable.size >= 2) observers.push(observer);
  }
  return observers;
}

function tarjanSccs(nodeCount, edges) {
  let nextIndex = 0;
  const indexOf = new Int32Array(nodeCount).fill(-1);
  const lowlink = new Int32Array(nodeCount);
  const onStack = new Uint8Array(nodeCount);
  const stack = [];
  const sccs = [];

  const visit = (start) => {
    const frames = [{ u: start, iter: edges[start].values() }];
    indexOf[start] = lowlink[start] = nextIndex++;
    stack.push(start);
    onStack[start] = 1;

    while (frames.length > 0) {
      const frame = frames[frames.length - 1];
      const next = frame.iter.next();
      if (!next.done) {
        const v = next.value;
        if (indexOf[v] === -1) {
          indexOf[v] = lowlink[v] = nextIndex++;
          stack.push(v);
          onStack[v] = 1;
          frames.push({ u: v, iter: edges[v].values() });
        } else if (onStack[v] === 1 && indexOf[v] < lowlink[frame.u]) {
          lowlink[frame.u] = indexOf[v];
        }
      } else {
        frames.pop();
        const u = frame.u;
        if (frames.length > 0) {
          const parent = frames[frames.length - 1].u;
          if (lowlink[u] < lowlink[parent]) lowlink[parent] = lowlink[u];
        }
        if (lowlink[u] === indexOf[u]) {
          const scc = [];
          for (;;) {
            const w = stack.pop();
            onStack[w] = 0;
            scc.push(w);
            if (w === u) break;
          }
          sccs.push(scc);
        }
      }
    }
  };

  for (let u = 0; u < nodeCount; u++) if (indexOf[u] === -1) visit(u);
  return sccs;
}

function makeFactorCertificate(group) {
  if (group.kind === 'cardinality') {
    return {
      type: 'cardinality',
      cells: group.cells.slice(),
      mineCount: group.mineCount,
      clearWays: group.cells.length - group.mineCount,
      totalWays: group.cells.length,
    };
  }
  if (group.kind === 'sea') {
    return {
      type: 'sea',
      cells: group.cells.slice(),
      mineCount: group.mineCount,
      clearWays: group.cells.length - group.mineCount,
      totalWays: group.cells.length,
    };
  }
  if (group.kind === 'complement') {
    return {
      type: 'complement',
      cells: group.cells.slice(),
      mineCount: group.mineCount,
      partitionA: group.partitionA.slice(),
      partitionB: group.partitionB.slice(),
      clearWays: 1,
      totalWays: 2,
    };
  }
  const n = group.cells.length;
  const g = gcdInt(group.mineCount, n);
  return {
    type: 'region',
    cells: group.cells.slice(),
    mineCount: group.mineCount,
    clearWays: (n - group.mineCount) / g,
    totalWays: n / g,
    components: group.components.map((item) => ({
      cells: item.part.cells.slice(),
      clues: item.part.clues.map((clue) => ({ covered: clue.covered.slice(), count: clue.count })),
    })),
    seaCells: group.seaCells.slice(),
  };
}

function validateEntryIndex(view, clicked) {
  const size = view.width * view.height;
  if (!Number.isInteger(clicked) || clicked < 0 || clicked >= size) {
    throw new Error('clicked cell is outside the board');
  }
}

// Returns compact proofs for qualifying entries while constructing the
// visible constraint structure only once. Every cell in one certified
// pocket shares its certificate.
// heldStructure: buildStructure's for this view when the caller already
// holds it, else built here.
function certifyEntries(view, entries, heldStructure) {
  for (const entry of entries) validateEntryIndex(view, entry);
  const structure = heldStructure === undefined ? buildStructure(view) : heldStructure;
  const certificates = new Map();
  let hasUnproven = false;
  for (const entry of entries) {
    if (!view.revealed[entry] && !structure.facts.has(entry)) {
      hasUnproven = true;
      break;
    }
  }
  if (!hasUnproven) return certificates;

  const groups = buildPlacementGroups(structure);
  if (groups.length === 0) return certificates;

  const groupOfCell = new Map();
  const cellSets = groups.map((group, index) => {
    const set = new Set(group.cells);
    for (const cell of group.cells) groupOfCell.set(cell, index);
    return set;
  });

  let nonSeaOpenable = null;
  const getNonSeaOpenable = () => {
    if (nonSeaOpenable === null) nonSeaOpenable = nonSeaOpenableCells(structure);
    return nonSeaOpenable;
  };

  const blocked = new Uint8Array(groups.length);
  const edges = groups.map(() => new Set());
  for (let u = 0; u < groups.length; u++) {
    const group = groups[u];
    const cellSet = cellSets[u];
    let observers;
    if (group.kind === 'cardinality') {
      observers = cardinalityObservers(structure, group.cells, cellSet, null);
    } else if (group.kind === 'sea') {
      observers = cardinalityObservers(structure, group.cells, cellSet, getNonSeaOpenable());
    } else if (group.kind === 'complement') {
      observers = complementObservers(structure, group, cellSet);
    } else {
      observers = regionObservers(
        structure, group, cellSet, group.seaCells.length > 0 ? getNonSeaOpenable() : null);
    }
    for (const observer of observers) {
      const v = groupOfCell.get(observer);
      if (v === undefined) {
        blocked[u] = 1;
        break;
      }
      if (v !== u) edges[u].add(v);
    }
    if (group.kind === 'region' && !group.contiguous && edges[u].size > 0) {
      blocked[u] = 1;
    }
  }

  const certByCell = new Map();
  for (const scc of tarjanSccs(groups.length, edges)) {
    const sccSet = new Set(scc);
    let isSink = true;
    for (const u of scc) {
      if (blocked[u] === 1) {
        isSink = false;
        break;
      }
      for (const v of edges[u]) {
        if (!sccSet.has(v)) {
          isSink = false;
          break;
        }
      }
      if (!isSink) break;
    }
    if (!isSink) continue;

    const first = groups[scc[0]];
    let equalOdds = true;
    for (let i = 1; i < scc.length; i++) {
      const other = groups[scc[i]];
      if (other.mineCount * first.cells.length !== first.mineCount * other.cells.length) {
        equalOdds = false;
        break;
      }
    }
    if (!equalOdds) continue;

    let certificate;
    if (scc.length === 1) {
      certificate = makeFactorCertificate(first);
    } else {
      const ordered = scc.slice().sort((a, b) => groups[a].cells[0] - groups[b].cells[0]);
      const factors = ordered.map((idx) => makeFactorCertificate(groups[idx]));
      const cells = [];
      let mineCount = 0;
      for (const factor of factors) {
        mineCount += factor.mineCount;
        for (const cell of factor.cells) cells.push(cell);
      }
      cells.sort((a, b) => a - b);
      const g = gcdInt(mineCount, cells.length);
      certificate = {
        type: 'compound',
        cells,
        mineCount,
        clearWays: (cells.length - mineCount) / g,
        totalWays: cells.length / g,
        factors,
      };
    }
    for (const cell of certificate.cells) certByCell.set(cell, certificate);
  }

  for (const entry of entries) {
    const cert = certByCell.get(entry);
    if (cert !== undefined) certificates.set(entry, cert);
  }
  return certificates;
}

// Returns a compact proof that the covered cell is a qualifying sealed
// entry, or null. This function cannot inspect the hidden mine layout.
function certifyEntry(view, clicked) {
  validateEntryIndex(view, clicked);
  return certifyEntries(view, [clicked]).get(clicked) || null;
}

function layoutMatchesComplement(currentMines, shape) {
  const aSet = new Set(shape.partitionA);
  const bSet = new Set(shape.partitionB);
  let layoutA = true;
  let layoutB = true;
  for (const cell of shape.cells) {
    if (currentMines[cell] !== aSet.has(cell)) layoutA = false;
    if (currentMines[cell] !== bSet.has(cell)) layoutB = false;
  }
  return layoutA || layoutB;
}

function validateFactorWitness(certificate, currentMines, label = certificate.type) {
  if (certificate.type === 'complement') {
    if (!layoutMatchesComplement(currentMines, certificate)) {
      throw new Error('hidden layout does not match ' + label + ' certificate');
    }
    return;
  }
  let currentCount = 0;
  for (const cell of certificate.cells) if (currentMines[cell]) currentCount++;
  if (certificate.type === 'region') {
    if (currentCount !== certificate.mineCount) {
      throw new Error('hidden layout does not match ' + label + ' certificate');
    }
    for (const part of certificate.components) {
      for (const clue of part.clues) {
        let mines = 0;
        for (const cell of clue.covered) if (currentMines[cell]) mines++;
        if (mines !== clue.count) {
          throw new Error('hidden layout does not match ' + label + ' certificate');
        }
      }
    }
    return;
  }
  if (currentCount !== certificate.mineCount) {
    throw new Error('hidden layout does not match ' + (label === 'sea' ? 'cardinality' : label) + ' certificate');
  }
}

function drawRegionLayout(certificate, clearSet, random, result) {
  for (const cell of certificate.cells) result[cell] = false;
  const sweeps = certificate.components.map((part) => {
    const { needs, cluesOfCell } = buildLocalClueIndex(part.clues);
    return sweepGroup(part.cells, cluesOfCell, needs, clearSet.size > 0 ? clearSet : null);
  });
  const rows = sweeps.map((sweep) => {
    const completions = sweep.layers[0].get('').completions;
    return (completions && completions[0]) || [];
  });
  const minesLeft = certificate.mineCount;
  const after = new Array(rows.length + 1);
  after[rows.length] = [[1n]];
  for (let g = rows.length - 1; g >= 0; g--) {
    after[g] = multiplyCounts([rows[g]], after[g + 1], minesLeft);
  }
  const sea = certificate.seaCells.filter((cell) => !clearSet.has(cell));
  const frontRow = (after[0] && after[0][0]) || [];
  let minFront = Infinity;
  let maxFront = -1;
  for (let k = 0; k <= minesLeft && k < frontRow.length; k++) {
    if (frontRow[k] === 0n) continue;
    const s = minesLeft - k;
    if (s < 0 || s > sea.length) continue;
    if (k < minFront) minFront = k;
    if (k > maxFront) maxFront = k;
  }
  if (maxFront < 0) throw new Error('region certificate has no valid clear layout');
  const seaMin = minesLeft - maxFront;
  const seaMax = minesLeft - minFront;
  const relSea = sea.length > 0 ? relativeSeaWays(sea.length, seaMin, seaMax) : null;
  const splits = new Array(minesLeft + 1).fill(0n);
  for (let k = minFront; k <= maxFront; k++) {
    const ways = k < frontRow.length ? frontRow[k] : 0n;
    if (ways === 0n) continue;
    const s = minesLeft - k;
    if (s < 0 || s > sea.length) continue;
    splits[k] = relSea !== null ? ways * relSea[s - seaMin] : ways;
  }
  if (splits.every((ways) => ways === 0n)) {
    throw new Error('region certificate has no valid clear layout');
  }
  let left = pickWeighted(splits, random);
  if (minesLeft - left > 0) {
    for (const cell of drawSubset(sea, minesLeft - left, random)) result[cell] = true;
  }
  sweeps.forEach((sweep, g) => {
    const weights = rows[g].map((ways, k) => ways * countAt(after[g + 1], 0, left - k));
    const k = pickWeighted(weights, random);
    drawGroupLayout(sweep, k, random, result);
    left -= k;
  });
}

function redrawFactorConditioned(factor, clicked, result, random) {
  if (factor.type === 'complement') {
    const clickedInA = factor.partitionA.includes(clicked);
    const clearLayout = clickedInA
      ? new Set(factor.partitionB)
      : new Set(factor.partitionA);
    for (const cell of factor.cells) result[cell] = clearLayout.has(cell);
    return;
  }
  if (factor.type === 'region') {
    drawRegionLayout(factor, new Set([clicked]), random, result);
    return;
  }
  const pool = factor.cells.filter((cell) => cell !== clicked);
  for (const cell of factor.cells) result[cell] = false;
  for (const cell of drawSubset(pool, factor.mineCount, random)) result[cell] = true;
}

function sampleFactorUnconditional(factor, result, random) {
  if (factor.type === 'complement') {
    const chosen = new Set(randomBelow(2n, random) === 0n ? factor.partitionA : factor.partitionB);
    for (const cell of factor.cells) result[cell] = chosen.has(cell);
    return;
  }
  if (factor.type === 'region') {
    drawRegionLayout(factor, new Set(), random, result);
    return;
  }
  for (const cell of factor.cells) result[cell] = false;
  for (const cell of drawSubset(factor.cells, factor.mineCount, random)) result[cell] = true;
}

// Applies a certificate to the hidden witness. A currently safe entry
// leaves the witness untouched; a mined entry receives the exact
// conditional redraw represented by the certificate.
function redrawEntry(certificate, clicked, currentMines, random) {
  if (!certificate.cells.includes(clicked)) {
    throw new Error('certificate does not contain the clicked cell');
  }
  const result = currentMines.slice();

  if (certificate.type === 'compound') {
    for (const factor of certificate.factors) {
      validateFactorWitness(factor, currentMines, 'compound');
    }
    if (!currentMines[clicked]) return result;
    for (const factor of certificate.factors) {
      if (factor.cells.includes(clicked)) {
        redrawFactorConditioned(factor, clicked, result, random);
      } else {
        sampleFactorUnconditional(factor, result, random);
      }
    }
    return result;
  }

  validateFactorWitness(certificate, currentMines);
  if (!currentMines[clicked]) return result;
  redrawFactorConditioned(certificate, clicked, result, random);
  return result;
}

// A uniform BigInt in [0, n), n > 0, from whole 32-bit draws of `random`
// (the game stream returns k / 2^32), rejecting values past n so every
// value is exactly as likely.
function randomBelow(n, random) {
  if (n <= 0n) throw new Error('randomBelow needs a positive bound, not ' + n);
  if (n === 1n) return 0n;
  const bits = n.toString(2).length;
  const mask = (1n << BigInt(bits)) - 1n;
  for (;;) {
    let value = 0n;
    for (let got = 0; got < bits; got += 32) {
      value = (value << 32n) | BigInt(Math.floor(random() * 0x100000000));
    }
    value &= mask;
    if (value < n) return value;
  }
}

// The index i with probability weights[i] / (their sum, > 0).
function pickWeighted(weights, random) {
  let total = 0n;
  for (const weight of weights) total += weight;
  let r = randomBelow(total, random);
  let i = 0;
  while (r >= weights[i]) r -= weights[i++];
  return i;
}

// m of `squares` with every m-subset equally likely.
function drawSubset(squares, m, random) {
  const pool = squares.slice();
  for (let i = 0; i < m; i++) {
    const j = i + Number(randomBelow(BigInt(pool.length - i), random));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, m);
}

// Marks one of a swept group's layouts with `mineCount` mines and none on a
// tracked square, each such layout equally likely: every box's mine count
// is picked by the ways to fill the box times the completions it leads to.
function drawGroupLayout(sweep, mineCount, random, mines) {
  const { boxes, order, steps, layers } = sweep;
  let entry = layers[0].get('');
  let left = mineCount;
  steps.forEach((step, i) => {
    const weights = entry.next.map((target, m) => (
      target === null || target.completions === null || (step.tracked && m > 0)
        ? 0n
        : smallChoose(step.size, m) * countAt(target.completions, 0, left - m)));
    const m = pickWeighted(weights, random);
    for (const square of drawSubset(boxes[order[i]].squares, m, random)) mines[square] = true;
    entry = entry.next[m];
    left -= m;
  });
}

// A mine map drawn uniformly from every layout the visible numbers and the
// mine total allow with no mine on a square of `clear` (a Set of covered
// squares); null when the visible board proves a mine among them. The
// component rows count each group's layouts by mine count with `clear`
// tracked, so the draw first splits the mines left between the groups and
// the sea by how many layouts each split has, then fills each part.
function drawLayout(view, clear, random) {
  const structure = buildStructure(view);
  const mines = new Array(view.width * view.height).fill(false);
  for (const [cell, fact] of structure.facts) if (fact === 1) mines[cell] = true;
  for (const cell of clear) if (mines[cell]) return null;
  const needs = structure.clues.map((clue) => clue.count);
  const minesLeft = view.mines - structure.provenMineCount;
  const sweeps = structure.components.map(({ cells }) => sweepGroup(cells, structure.cluesOfCell, needs, clear));
  const rows = sweeps.map((sweep) => sweep.layers[0].get('').completions[0]);
  // after[g][k]: the layouts of groups g onward holding k mines.
  const after = new Array(rows.length + 1);
  after[rows.length] = [[1n]];
  for (let g = rows.length - 1; g >= 0; g--) after[g] = multiplyCounts([rows[g]], after[g + 1], minesLeft);
  const sea = structure.seaCells.filter((cell) => !clear.has(cell));
  const seaWays = chooseRange(sea.length, 0, minesLeft);
  const splits = Array.from({ length: minesLeft + 1 }, (_, k) => countAt(after[0], 0, k) * seaWays[minesLeft - k]);
  if (splits.every((ways) => ways === 0n)) return null;
  let left = pickWeighted(splits, random);
  for (const cell of drawSubset(sea, minesLeft - left, random)) mines[cell] = true;
  sweeps.forEach((sweep, g) => {
    const weights = rows[g].map((ways, k) => ways * countAt(after[g + 1], 0, left - k));
    const k = pickWeighted(weights, random);
    drawGroupLayout(sweep, k, random, mines);
    left -= k;
  });
  return mines;
}

const GuardianAngel = {
  PROOF_VERSION: VISIBLE_PROOF_VERSION,
  DEDUCTION_LEVELS,
  neighbors: guardianAngelNeighbors,
  rawClues,
  proveFacts,
  proveLevels,
  buildStructure,
  componentGroups,
  certifyEntries,
  certifyEntry,
  redrawEntry,
  drawLayout,
  // Exact layout counting, which odds.js shares.
  choose,
  chooseRange,
  countComponent,
  countGroup,
  listGroupLayouts,
  addCounts,
  multiplyCounts,
  countAt,
};

if (typeof module !== 'undefined' && module.exports) module.exports = GuardianAngel;
