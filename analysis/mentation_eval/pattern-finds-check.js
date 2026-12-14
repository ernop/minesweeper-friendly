'use strict';
// Checks that the app's pattern-finds.js (the Training page's Patterns
// section) measures what patterns.py measured: it runs PatternFinds on the
// study's traced games and requires the study's episode counts, finds, lost
// games, and median find times, pooled and per pattern alone. Read-only;
// prints only aggregate counts.
//
// Usage: node pattern-finds-check.js DATA_DIR SNAPSHOT_JSON
//   DATA_DIR holds traces.jsonl.gz and history.json (extract_idb.py) for the
//   games SNAPSHOT_JSON (patterns.py output) was computed on.

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const zlib = require('zlib');

const REPO = path.join(__dirname, '..', '..');
const { deps } = require(path.join(__dirname, 'build-steps.js')).loadModules();
globalThis.NextMove = require(path.join(REPO, 'next-move.js'));
globalThis.GameRandom = require(path.join(REPO, 'rng.js'));
const PatternFinds = require(path.join(REPO, 'pattern-finds.js'));

function counts(episodes) {
  const decided = episodes.filter((e) => e.result !== 'left');
  const times = decided.filter((e) => e.result === 'found' && e.timeMs !== null).map((e) => e.timeMs);
  return {
    episodes: episodes.length,
    decided: decided.length,
    found: decided.filter((e) => e.result === 'found').length,
    lost: decided.filter((e) => e.lost).length,
    findTimeN: times.length,
    findTimeMedian: times.length === 0 ? null : PatternFinds.median(times),
  };
}

function expected(summary) {
  if (summary.decided === 0) return { episodes: summary.episodes, decided: 0, found: 0, lost: 0, findTimeN: 0, findTimeMedian: null };
  return {
    episodes: summary.episodes,
    decided: summary.decided,
    found: summary.found,
    lost: summary.lostOnGuess + summary.lostOnOpenedMine,
    // patterns.py reports a find time only from 5 timed finds.
    findTimeN: summary.findTimeMs === undefined ? null : summary.findTimeMs.n,
    findTimeMedian: summary.findTimeMs === undefined ? null : summary.findTimeMs.median,
  };
}

async function main() {
  const [dataDir, snapshotPath] = process.argv.slice(2);
  if (snapshotPath === undefined) throw new Error('usage: node pattern-finds-check.js DATA_DIR SNAPSHOT_JSON');
  const snapshot = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));
  const history = JSON.parse(fs.readFileSync(path.join(dataDir, 'history.json'), 'utf8'));
  const lostGames = new Set();
  for (const key of Object.keys(PatternFinds.KEYS)) {
    for (const r of history[key]) if (r.outcome === 'loss') lostGames.add(r.endedAt);
  }
  const episodes = [];
  const status = {};
  const lines = readline.createInterface({ input: fs.createReadStream(path.join(dataDir, 'traces.jsonl.gz')).pipe(zlib.createGunzip()) });
  for await (const line of lines) {
    const mode = /"mode":"([^"]*)"/.exec(line)[1];
    if (!Object.hasOwn(PatternFinds.KEYS, mode)) continue;
    const trace = JSON.parse(line);
    const game = PatternFinds.gameEpisodes(trace, PatternFinds.KEYS[mode], deps, lostGames.has(trace.endedAt));
    status[game.status] = (status[game.status] || 0) + 1;
    episodes.push(...game.episodes);
  }
  console.log(JSON.stringify({ status }));
  const checks = [['any stuck position', episodes, snapshot.pooled.allStuck],
    ...PatternFinds.FAMILIES.map((f) => [f.id, episodes.filter((e) => e.families.length === 1 && e.families[0] === f.id),
      snapshot.pooled.alone[f.id]])];
  let mismatches = 0;
  for (const [name, chosen, summary] of checks) {
    const got = counts(chosen);
    const want = expected(summary);
    if (want.findTimeN === null) {
      got.findTimeN = null;
      got.findTimeMedian = null;
    }
    const same = Object.keys(want).every((k) => got[k] === want[k]);
    if (!same) mismatches++;
    console.log((same ? 'same ' : 'DIFF ') + name.padEnd(20) + JSON.stringify(got) + (same ? '' : ' want ' + JSON.stringify(want)));
  }
  if (mismatches > 0) throw new Error(`${mismatches} of ${checks.length} pattern rows differ from ${snapshotPath}`);
  console.log(`all ${checks.length} pattern rows match ${path.basename(snapshotPath)}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
