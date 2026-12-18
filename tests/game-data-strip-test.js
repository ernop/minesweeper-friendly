'use strict';
// The game data strip's dots (game/game-data-chart.js gameDataStrip): every
// game is one dot, and no dot covers another where they are drawn, values
// past either end of the axis included, since those are drawn at that end.
// Runs the page's own function on a stand-in SVG document.
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { source } = require('./game-source.js');

function functionSource(name) {
  const start = source.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`game source has no function ${name}`);
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`function ${name} does not close`);
}
const constants = source.slice(source.indexOf('const GAME_DATA_STRIP = '), source.indexOf('function gameDataStrip('));

function element(name) {
  return { name, attributes: {}, children: [], textContent: '',
    setAttribute(key, value) { this.attributes[key] = value; }, appendChild(child) { this.children.push(child); } };
}
const context = vm.createContext({
  SVG_NS: 'http://www.w3.org/2000/svg',
  STANDING_MARK_STOPS: [],
  standingColor: () => 'standing',
  chartTextWidth: (text) => 5 * text.length,
  document: { createElementNS: (ns, name) => element(name) },
});
vm.runInContext(constants + functionSource('gameDataStrip') + '\nthis.gameDataStrip = gameDataStrip;', context);

function dots(row, width, height) {
  const circles = context.gameDataStrip(row, width, height, 1).children.filter((node) => node.name === 'circle');
  return circles.map((circle) => ({ x: circle.attributes.cx, y: circle.attributes.cy,
    size: 2 * (circle.attributes.r + 0.3), mine: circle.attributes.class.includes('game-data-strip-this') }));
}
function assertApart(drawn, label) {
  for (let i = 0; i < drawn.length; i++) {
    const a = drawn[i];
    assert.ok(a.x - a.size / 2 >= 0 && a.x + a.size / 2 <= 314, label + ': dot ' + i + ' inside the strip');
    for (let j = i + 1; j < drawn.length; j++) {
      const b = drawn[j];
      assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= a.size - 1e-9,
        label + ': dots ' + i + ' and ' + j + ' overlap at (' + a.x + ',' + a.y + ') and (' + b.x + ',' + b.y + ')');
    }
  }
}

// Ten games, two far past the axis end: both drawn at that end, one on the
// other, and this game's dot (100) uncovered.
const values = [1, 2, 3, 4, 5, 6, 7, 8, 100, 200];
for (const higher of [false, true]) {
  const row = { value: 100, higher, distribution: { values, lo: 0.5, hi: 8.5, labels: [] } };
  const drawn = dots(row, 314, 72);
  assert.equal(drawn.length, 10, 'one dot per game');
  assert.equal(drawn.filter((dot) => dot.mine).length, 1);
  assertApart(drawn, 'outliers, ' + (higher ? 'higher' : 'lower') + ' is better');
}

// Values inside the axis, some sharing a value, are stacked as before.
{
  const row = { value: 3, higher: false, distribution: { values: [1, 1, 1, 2, 3, 3, 8], lo: 0.5, hi: 8.5, labels: [] } };
  const drawn = dots(row, 314, 72);
  assert.equal(drawn.length, 7);
  assertApart(drawn, 'inside the axis');
  assert.deepEqual([...new Set(drawn.filter((dot) => Math.abs(dot.x - drawn[0].x) < 1e-9).map((dot) => dot.y))].length, 3,
    'three games at one value stand in three levels');
}

console.log('game-data-strip: one dot per game, none covering another, values past the axis ends included');
