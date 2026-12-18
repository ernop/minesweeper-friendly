'use strict';

if (typeof GuardianAngel === 'undefined') {
  globalThis.GuardianAngel = require('./guardian-angel.js');
}

// Board helpers and visible-fact questions on top of GuardianAngel.proveFacts:
// first-click-safe placement, angelic saves, misclick classification, and
// the cell classes the endgame drill and the game-end evaluation ask for.

function solverNeighbors(index, width, height) {
  return GuardianAngel.neighbors(index, width, height);
}

function adjacentMap(width, height, mineAt) {
  const n = width * height;
  const adjacent = new Array(n);
  for (let i = 0; i < n; i++) {
    if (mineAt[i]) {
      adjacent[i] = 0;
      continue;
    }
    let count = 0;
    for (const nb of solverNeighbors(i, width, height)) {
      if (mineAt[nb]) count++;
    }
    adjacent[i] = count;
  }
  return adjacent;
}

function floodOpening(width, height, adjacent, mineAt, start) {
  const n = width * height;
  const revealed = new Array(n).fill(false);
  if (mineAt[start]) throw new Error('opening cell is a mine');
  const stack = [start];
  while (stack.length > 0) {
    const i = stack.pop();
    if (revealed[i] || mineAt[i]) continue;
    revealed[i] = true;
    if (adjacent[i] === 0) {
      for (const nb of solverNeighbors(i, width, height)) {
        if (!revealed[nb] && !mineAt[nb]) stack.push(nb);
      }
    }
  }
  return revealed;
}

function mineCountOf(mineAt) {
  let n = 0;
  for (let i = 0; i < mineAt.length; i++) if (mineAt[i]) n++;
  return n;
}

function randomPlacement(width, height, mineCount, safeIndex, rng) {
  const n = width * height;
  const pool = [];
  for (let i = 0; i < n; i++) {
    if (i !== safeIndex) pool.push(i);
  }
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = pool[i];
    pool[i] = pool[j];
    pool[j] = tmp;
  }
  const mineAt = new Array(n).fill(false);
  for (let k = 0; k < mineCount; k++) mineAt[pool[k]] = true;
  return mineAt;
}

function factsFor(view) {
  return GuardianAngel.proveFacts(view, GuardianAngel.rawClues(view));
}

function isProvenSafe(view, cell) {
  return factsFor(view).get(cell) === 2;
}

function isCertainMine(view, cell) {
  return factsFor(view).get(cell) === 1;
}

function classifyCells(view, cells) {
  const facts = factsFor(view);
  return {
    complete: facts.complete === true,
    kinds: cells.map((cell) => {
      const fact = facts.get(cell);
      return fact === 1 ? 'mine' : fact === 2 ? 'safe' : 'unknown';
    }),
  };
}

function layoutAgrees(view, mines) {
  if (mineCountOf(mines) !== view.mines) return false;
  const size = view.width * view.height;
  for (let i = 0; i < size; i++) {
    if (!view.revealed[i]) continue;
    if (mines[i]) return false;
    let count = 0;
    for (const nb of solverNeighbors(i, view.width, view.height)) {
      if (mines[nb]) count++;
    }
    if (count !== view.adjacent[i]) return false;
  }
  return true;
}

// A mine map agreeing with every revealed number and the mine total, with
// every square of `opened` clear: `mines` itself when it already is (a
// clear square needs no proof), else a uniform draw from every such layout;
// null when the visible board proves a mine among them.
function forceSafe(view, mines, opened, rng) {
  if (!opened.some((cell) => mines[cell])) return mines.slice();
  return GuardianAngel.drawLayout(view, new Set(opened), rng);
}

const Solver = {
  neighbors: solverNeighbors,
  adjacentMap: adjacentMap,
  floodOpening: floodOpening,
  randomPlacement: randomPlacement,
  isProvenSafe: isProvenSafe,
  isCertainMine: isCertainMine,
  classifyCells: classifyCells,
  forceSafe: forceSafe,
  layoutAgrees: layoutAgrees,
};

if (typeof module !== 'undefined' && module.exports) module.exports = Solver;
