'use strict';

// Two-click 9x9 games on one board (tests/pattern-finds-test.js and
// tests/training-browser-check.js): after the first click opens the
// bottom-left corner, only a 1-1 against the wall proves a square safe
// (squares 38 and 57).
const W = 9;
const MINES = new Set([18, 25, 30, 35, 37, 40, 61, 66, 70, 78]);
const FIRST = 8 * W;
const px = (c) => (c + 0.125) * 20;

// clicks: [square, press time ms, button]; each is a press of the left button
// (or 'right', a flag) and its release 60 ms later.
function patternFindsGame(endedAt, clicks, outcome, hit) {
  const events = [{ t: 0, kind: 'layout', left: 0, top: 0, width: 185, height: 185, boardWidth: 9, boardHeight: 9 }];
  const sampleT = [];
  const sampleX = [];
  const sampleY = [];
  clicks.forEach(([index, t, button = 'left']) => {
    const x = px(index % W + 0.5);
    const y = px(Math.floor(index / W) + 0.5);
    sampleT.push(t - 5);
    sampleX.push(x);
    sampleY.push(y);
    const b = button === 'right' ? 'r' : 'l';
    events.push({ t, kind: b + 'down', index, x, y }, { t: t + 60, kind: b + 'up', index, x, y });
  });
  return { mode: '9x9/10@standard', outcome, endedAt, sampleT, sampleX, sampleY, events,
    finalBoard: { cells: Array.from({ length: W * W }, (_, i) => ({ mine: MINES.has(i) })), hitIndices: [hit] } };
}

// Found: the 1-1's safe square 450 ms after the first press, then a guess on a mine.
const foundGame = (endedAt) => patternFindsGame(endedAt, [[FIRST, 1000], [57, 1450], [66, 2400]], 'loss', 66);
// Missed: a guess on a mine while the 1-1 is the only way forward.
const missedGame = (endedAt) => patternFindsGame(endedAt, [[FIRST, 1000], [66, 1800]], 'loss', 66);
// A wrong flag, placed before the first click, on 57, a square the 1-1 proves
// safe: the 1 beside it now looks satisfied, so a chord is on offer.
const wrongFlagGame = (endedAt) => patternFindsGame(endedAt, [[57, 600, 'right'], [FIRST, 1000], [66, 1800]], 'loss', 66);

// A 9x9 drill position moved into the bottom-left corner of an Expert board,
// with the rest of the Expert mines from column 12 on, beyond the reach of
// every opened square's number.
function widePosition(position) {
  const EXPERT_WIDTH = 30;
  const to = (c) => (Math.floor(c / W) + 7) * EXPERT_WIDTH + (c % W);
  const moved = (list) => list.map(to).sort((a, b) => a - b);
  const mines = moved(position.mines);
  for (let c = 0; mines.length < 99; c++) if (c % EXPERT_WIDTH >= 12) mines.push(c);
  return { ...position, width: EXPERT_WIDTH, height: 16, mines: mines.sort((a, b) => a - b), opened: moved(position.opened),
    flags: moved(position.flags), safe: moved(position.safe), patternMines: moved(position.patternMines),
    start: to(position.start), missed: { ...position.missed, square: to(position.missed.square) } };
}

module.exports = { foundGame, missedGame, wrongFlagGame, widePosition, MINES, FIRST };
