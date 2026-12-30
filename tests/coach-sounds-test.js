'use strict';
// Unit tests for coach-sounds.js: synthesized cue waveforms, peak scaling,
// zero-click tails, squared volume gain, mode filtering, per-action priority
// coalescing, category cooldowns, and 150 ms single-voice guard.
//
// Usage: node tests/coach-sounds-test.js

const assert = require('node:assert/strict');
const CoachSounds = require('../coach-sounds.js');

let checks = 0;
function check(name, condition) {
  checks++;
  if (!condition) throw new Error('FAIL: ' + name);
}

// 1. Six cues with distinct ids and expected peaks/durations.
check('six coach cues defined', CoachSounds.CUES.length === 6);
const expectedIds = ['refused', 'mistake', 'bail-elsewhere', 'easy-here', 'wasted', 'good'];
assert.deepEqual(CoachSounds.CUES.map((c) => c.id), expectedIds);
assert.throws(() => CoachSounds.cueById('unknown'), /unknown coach sound cue/);

// 2. Synthesized waveforms match duration, target peak, finite samples, and exact zero tail.
for (const cue of CoachSounds.CUES) {
  const rate = 48000;
  const samples = CoachSounds.synthesizeCue(cue.id, rate);
  const expectedLen = Math.round((cue.durationMs / 1000) * rate);
  check(cue.id + ' sample length matches duration', samples.length === expectedLen);
  let peak = 0;
  let allFinite = true;
  for (let i = 0; i < samples.length; i++) {
    if (!Number.isFinite(samples[i])) { allFinite = false; break; }
    const a = Math.abs(samples[i]);
    if (a > peak) peak = a;
  }
  check(cue.id + ' samples are all finite', allFinite);
  check(cue.id + ' peak normalized to spec (' + peak.toFixed(4) + ' vs ' + cue.peak + ')',
    Math.abs(peak - cue.peak) < 0.002);
  check(cue.id + ' ends on exact zero to avoid clicks', samples[samples.length - 1] === 0);
  check(cue.id + ' starts near zero (smooth attack)', Math.abs(samples[0]) < 0.01);
}

// 3. Squared volume gain curve.
check('volumeGain(50) === 0.25', Math.abs(CoachSounds.volumeGain(50) - 0.25) < 1e-9);
check('volumeGain(100) === 1', Math.abs(CoachSounds.volumeGain(100) - 1) < 1e-9);
check('volumeGain(10) === 0.01', Math.abs(CoachSounds.volumeGain(10) - 0.01) < 1e-9);
check('volumeGain(0) === 0', CoachSounds.volumeGain(0) === 0);

// 4. Mode filtering.
check('off mode blocks every cue', CoachSounds.CUES.every((c) => !CoachSounds.cueAllowedForMode(c.id, 'off')));
check('corrections mode allows all except good',
  CoachSounds.cueAllowedForMode('refused', 'corrections')
    && CoachSounds.cueAllowedForMode('mistake', 'corrections')
    && CoachSounds.cueAllowedForMode('bail-elsewhere', 'corrections')
    && CoachSounds.cueAllowedForMode('easy-here', 'corrections')
    && CoachSounds.cueAllowedForMode('wasted', 'corrections')
    && !CoachSounds.cueAllowedForMode('good', 'corrections'));
check('all mode allows every cue including good',
  CoachSounds.CUES.every((c) => CoachSounds.cueAllowedForMode(c.id, 'all')));

// 5. Anti-spam scheduler: per-action priority coalescing, category gaps, 150 ms voice guard.
{
  const played = [];
  let flushFn = null;
  let now = 1000;
  const sched = CoachSounds.createScheduler({
    nowMs: () => now,
    emit: (cueId, volume) => { played.push({ cueId, volume, at: now }); return true; },
    scheduleFlush: (fn) => { flushFn = fn; },
  });

  // Multiple cues in one action turn coalesce to highest priority (mistake > wasted > good).
  sched.queue('good', 'all', 50, now);
  sched.queue('wasted', 'all', 50, now);
  sched.queue('mistake', 'all', 50, now);
  flushFn();
  assert.deepEqual(played.map((p) => p.cueId), ['mistake']);

  // Equal/lower priority within 150 ms voice guard is dropped.
  now += 100;
  sched.queue('mistake', 'all', 50, now);
  flushFn();
  assert.equal(played.length, 1, 'mistake within 150 ms of mistake is dropped');

  // Higher priority (refused > mistake) preempts even inside 150 ms.
  now += 20;
  sched.queue('refused', 'all', 50, now);
  flushFn();
  assert.deepEqual(played.map((p) => p.cueId), ['mistake', 'refused']);

  // Category cooldowns: wasted has 1200 ms gap.
  now += 200;
  sched.queue('wasted', 'all', 50, now);
  flushFn();
  assert.equal(played.at(-1).cueId, 'wasted');
  now += 800;
  sched.queue('wasted', 'all', 50, now);
  flushFn();
  assert.equal(played.length, 3, 'wasted within 1200 ms is suppressed');
  now += 450;
  sched.queue('wasted', 'all', 50, now);
  flushFn();
  assert.equal(played.length, 4, 'wasted after 1250 ms plays');

  // Nudges share 3000 ms gap across bail-elsewhere and easy-here.
  now += 200;
  sched.queue('bail-elsewhere', 'corrections', 60, now);
  flushFn();
  assert.equal(played.at(-1).cueId, 'bail-elsewhere');
  now += 2000;
  sched.queue('easy-here', 'corrections', 60, now);
  flushFn();
  assert.equal(played.length, 5, 'nudge within 3000 ms is suppressed');
  now += 1100;
  sched.queue('easy-here', 'corrections', 60, now);
  flushFn();
  assert.equal(played.at(-1).cueId, 'easy-here');

  // Good move has 1500 ms gap and is suppressed in corrections mode.
  now += 200;
  sched.queue('good', 'corrections', 50, now);
  check('good cue in corrections mode never queues a flush', played.length === 6);
  sched.queue('good', 'all', 50, now);
  flushFn();
  assert.equal(played.at(-1).cueId, 'good');
  now += 1000;
  sched.queue('good', 'all', 50, now);
  flushFn();
  assert.equal(played.length, 7, 'good within 1500 ms is suppressed');
  now += 600;
  sched.queue('good', 'all', 50, now);
  flushFn();
  assert.equal(played.length, 8, 'good after 1600 ms plays');

  // Reset clears cooldowns for a new game.
  sched.reset();
  sched.queue('wasted', 'all', 50, now);
  flushFn();
  assert.equal(played.length, 9, 'reset clears category cooldowns');
}

console.log(`coach-sounds: all ${checks} checks passed`);
