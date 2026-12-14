'use strict';

// Two-click 9x9 games on one board (tests/pattern-finds-test.js and
// tests/training-browser-check.js): after the first click opens the
// bottom-left corner, only a 1-1 against the wall proves a square safe
// (squares 38 and 57).
const W = 9;
const MINES = new Set([18, 25, 30, 35, 37, 40, 61, 66, 70, 78]);
const FIRST = 8 * W;
const px = (c) => (c + 0.125) * 20;

// clicks: [square, press time ms]; each is a left press and release 60 ms later.
function patternFindsGame(endedAt, clicks, outcome, hit) {
  const events = [{ t: 0, kind: 'layout', left: 0, top: 0, width: 185, height: 185, boardWidth: 9, boardHeight: 9 }];
  const sampleT = [];
  const sampleX = [];
  const sampleY = [];
  clicks.forEach(([index, t]) => {
    const x = px(index % W + 0.5);
    const y = px(Math.floor(index / W) + 0.5);
    sampleT.push(t - 5);
    sampleX.push(x);
    sampleY.push(y);
    events.push({ t, kind: 'ldown', index, x, y }, { t: t + 60, kind: 'lup', index, x, y });
  });
  return { mode: '9x9/10@standard', outcome, endedAt, sampleT, sampleX, sampleY, events,
    finalBoard: { cells: Array.from({ length: W * W }, (_, i) => ({ mine: MINES.has(i) })), hitIndices: [hit] } };
}

// Found: the 1-1's safe square 450 ms after the first press, then a guess on a mine.
const foundGame = (endedAt) => patternFindsGame(endedAt, [[FIRST, 1000], [57, 1450], [66, 2400]], 'loss', 66);
// Missed: a guess on a mine while the 1-1 is the only way forward.
const missedGame = (endedAt) => patternFindsGame(endedAt, [[FIRST, 1000], [66, 1800]], 'loss', 66);

module.exports = { foundGame, missedGame, MINES, FIRST };
