'use strict';

// Synthesized Web Audio cues for Coach practice modes.
// Each cue is pre-rendered once into mono Float32Array samples and played
// through a single AudioBufferSourceNode + GainNode so settings previews match
// live play sample-for-sample and Node unit tests verify the waveforms directly.
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.CoachSounds = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  const VOICE_GUARD_MS = 150;
  const VOICE_FADE_OUT_S = 0.01;
  const CATEGORY_GAP_MS = Object.freeze({
    refused: 0,
    mistake: 0,
    nudge: 3000,
    wasted: 1200,
    good: 1500,
  });

  const CUES = Object.freeze([
    Object.freeze({
      id: 'refused',
      label: 'Click refused',
      describe: 'Scan shield save, opening-trap block, strict flag refusal, or flag cap',
      category: 'refused',
      priority: 5,
      durationMs: 200,
      peak: 0.55,
    }),
    Object.freeze({
      id: 'mistake',
      label: 'Mistake',
      describe: 'Wrong flag, conflicting flags, skipped ready 4/5/6/7, or pointless endgame flag',
      category: 'mistake',
      priority: 4,
      durationMs: 200,
      peak: 0.40,
    }),
    Object.freeze({
      id: 'bail-elsewhere',
      label: 'Easy move elsewhere',
      describe: 'Early-bail stall nudge when an easy move waits in another area',
      category: 'nudge',
      priority: 3,
      durationMs: 200,
      peak: 0.28,
    }),
    Object.freeze({
      id: 'easy-here',
      label: 'Easy move here',
      describe: 'Local blind-spot nudge when an easy move sits beside your last action',
      category: 'nudge',
      priority: 3,
      durationMs: 180,
      peak: 0.25,
    }),
    Object.freeze({
      id: 'wasted',
      label: 'Wasted click',
      describe: 'No-op click, low-value 1-cell flag, or 1-cell chord',
      category: 'wasted',
      priority: 2,
      durationMs: 60,
      peak: 0.25,
    }),
    Object.freeze({
      id: 'good',
      label: 'Good move',
      describe: 'Fast bail out of a hard area or clean 1.5-click flag-and-chord (opt-in)',
      category: 'good',
      priority: 1,
      durationMs: 70,
      peak: 0.12,
    }),
  ]);

  const CUE_BY_ID = new Map(CUES.map((c) => [c.id, c]));

  function cueById(id) {
    const spec = CUE_BY_ID.get(id);
    if (!spec) throw new Error('unknown coach sound cue: ' + id);
    return spec;
  }

  function volumeGain(volumePct) {
    const clamped = Math.max(0, Math.min(100, Number(volumePct) || 0));
    const unit = clamped / 100;
    return unit * unit;
  }

  function cueAllowedForMode(cueId, mode) {
    if (mode === 'off') return false;
    const spec = cueById(cueId);
    if (mode === 'corrections') return spec.category !== 'good';
    if (mode === 'all') return true;
    return false;
  }

  function triangleWave(phase) {
    const p = phase - Math.floor(phase);
    return p < 0.25 ? 4 * p : p < 0.75 ? 2 - 4 * p : 4 * p - 4;
  }

  function sineWave(phase) {
    return Math.sin(2 * Math.PI * phase);
  }

  // One-pole RC low-pass filter so triangle knocks stay warm and non-fatiguing.
  function lowPassInPlace(samples, sampleRate, cutoffHz) {
    const rc = 1 / (2 * Math.PI * cutoffHz);
    const dt = 1 / sampleRate;
    const alpha = dt / (rc + dt);
    let prev = 0;
    for (let i = 0; i < samples.length; i++) {
      prev += alpha * (samples[i] - prev);
      samples[i] = prev;
    }
  }

  function noteEnvelope(tMs, durationMs, attackMs, decayTauMs) {
    if (tMs < 0 || tMs >= durationMs) return 0;
    let env = tMs < attackMs ? tMs / attackMs : Math.exp(-(tMs - attackMs) / decayTauMs);
    const tailMs = 8;
    const remaining = durationMs - tMs;
    if (remaining < tailMs) env *= remaining / tailMs;
    return env;
  }

  function normalizePeak(samples, targetPeak) {
    let maxAbs = 0;
    for (let i = 0; i < samples.length; i++) {
      const a = Math.abs(samples[i]);
      if (a > maxAbs) maxAbs = a;
    }
    if (maxAbs > 0) {
      const scale = targetPeak / maxAbs;
      for (let i = 0; i < samples.length; i++) samples[i] *= scale;
    }
    // Guarantee an exact zero end-sample so consecutive sounds never click.
    if (samples.length > 0) samples[samples.length - 1] = 0;
  }

  function addSegment(samples, sampleRate, startMs, segDurationMs, freqHz, waveFn, attackMs, decayTauMs, weight = 1) {
    const startIdx = Math.max(0, Math.round((startMs / 1000) * sampleRate));
    const endIdx = Math.min(samples.length, Math.round(((startMs + segDurationMs) / 1000) * sampleRate));
    for (let i = startIdx; i < endIdx; i++) {
      const tMs = (i - startIdx) * (1000 / sampleRate);
      const phase = (tMs / 1000) * freqHz;
      samples[i] += weight * waveFn(phase) * noteEnvelope(tMs, segDurationMs, attackMs, decayTauMs);
    }
  }

  function synthesizeCue(cueId, sampleRate = 48000) {
    const spec = cueById(cueId);
    const length = Math.max(1, Math.round((spec.durationMs / 1000) * sampleRate));
    const samples = new Float32Array(length);

    if (cueId === 'refused') {
      // Two equal low triangle knocks at 220 Hz, 110 ms apart, low-passed at 1200 Hz.
      addSegment(samples, sampleRate, 0, 82, 220, triangleWave, 4, 24);
      addSegment(samples, sampleRate, 110, 82, 220, triangleWave, 4, 24);
      lowPassInPlace(samples, sampleRate, 1200);
    } else if (cueId === 'mistake') {
      // Falling triangle tone: 440 Hz then 330 Hz.
      addSegment(samples, sampleRate, 0, 95, 440, triangleWave, 5, 42);
      addSegment(samples, sampleRate, 95, 105, 330, triangleWave, 5, 48);
      lowPassInPlace(samples, sampleRate, 2400);
    } else if (cueId === 'bail-elsewhere') {
      // Gentle rising sine pair: 523.25 Hz (C5) then 783.99 Hz (G5).
      addSegment(samples, sampleRate, 0, 95, 523.25, sineWave, 22, 48);
      addSegment(samples, sampleRate, 95, 105, 783.99, sineWave, 22, 54);
    } else if (cueId === 'easy-here') {
      // Single level soft sine tone: 659.25 Hz (E5).
      addSegment(samples, sampleRate, 0, 180, 659.25, sineWave, 22, 80);
    } else if (cueId === 'wasted') {
      // Short subtle sine tick: 293.66 Hz (D4).
      addSegment(samples, sampleRate, 0, 60, 293.66, sineWave, 4, 18);
    } else if (cueId === 'good') {
      // Soft high sine chime: 1046.5 Hz (C6) + quiet 1567.98 Hz (G6).
      addSegment(samples, sampleRate, 0, 70, 1046.5, sineWave, 4, 24, 1);
      addSegment(samples, sampleRate, 0, 70, 1567.98, sineWave, 4, 20, 0.35);
    }

    // Apply an 8 ms overall tail ramp to zero before peak scaling so filtering
    // tails never end with a DC step.
    const tailSamples = Math.min(length, Math.round(0.008 * sampleRate));
    for (let i = 0; i < tailSamples; i++) {
      const idx = length - tailSamples + i;
      samples[idx] *= (tailSamples - 1 - i) / Math.max(1, tailSamples - 1);
    }

    normalizePeak(samples, spec.peak);
    return samples;
  }

  // Deterministic anti-spam & single-voice scheduler. Testable in Node by
  // passing a custom clock and emit callback.
  function createScheduler({ nowMs = () => performance.now(), emit = () => true, scheduleFlush = (fn) => queueMicrotask(fn) } = {}) {
    let pending = [];
    let flushScheduled = false;
    let lastVoiceAtMs = -Infinity;
    let lastVoicePriority = -1;
    const lastCategoryAtMs = Object.create(null);

    function flush() {
      flushScheduled = false;
      if (pending.length === 0) return null;
      const batch = pending;
      pending = [];
      // Pick highest priority cue in this action turn.
      let chosen = null;
      for (const item of batch) {
        if (!cueAllowedForMode(item.cueId, item.mode)) continue;
        const spec = cueById(item.cueId);
        if (chosen === null || spec.priority > chosen.spec.priority) {
          chosen = { ...item, spec };
        }
      }
      if (chosen === null) return null;

      const t = chosen.atMs;
      const minGap = CATEGORY_GAP_MS[chosen.spec.category] ?? 0;
      const lastCat = lastCategoryAtMs[chosen.spec.category];
      if (minGap > 0 && lastCat !== undefined && (t - lastCat) < minGap) {
        return null;
      }
      if ((t - lastVoiceAtMs) < VOICE_GUARD_MS && chosen.spec.priority <= lastVoicePriority) {
        return null;
      }
      const played = emit(chosen.cueId, chosen.volume, chosen.spec);
      if (played) {
        lastVoiceAtMs = t;
        lastVoicePriority = chosen.spec.priority;
        lastCategoryAtMs[chosen.spec.category] = t;
        return chosen.cueId;
      }
      return null;
    }

    function queue(cueId, mode, volume, atMs = nowMs()) {
      if (!cueAllowedForMode(cueId, mode)) return;
      pending.push({ cueId, mode, volume, atMs });
      if (!flushScheduled) {
        flushScheduled = true;
        scheduleFlush(flush);
      }
    }

    function reset() {
      pending = [];
      lastVoiceAtMs = -Infinity;
      lastVoicePriority = -1;
      for (const key of Object.keys(lastCategoryAtMs)) delete lastCategoryAtMs[key];
    }

    return { queue, flush, reset };
  }

  //-------BROWSER WEB AUDIO PLAYER-------

  let audioCtx = null;
  let cachedRate = 0;
  const bufferCache = new Map();
  let activeVoice = null;

  function AudioContextCtor() {
    if (typeof window === 'undefined') return null;
    return window.AudioContext || window.webkitAudioContext || null;
  }

  function ensureContext() {
    if (audioCtx !== null) return audioCtx;
    const Ctor = AudioContextCtor();
    if (Ctor === null) return null;
    audioCtx = new Ctor();
    return audioCtx;
  }

  function bufferFor(ctx, cueId) {
    if (cachedRate !== ctx.sampleRate) {
      bufferCache.clear();
      cachedRate = ctx.sampleRate;
    }
    if (!bufferCache.has(cueId)) {
      const samples = synthesizeCue(cueId, ctx.sampleRate);
      const buffer = ctx.createBuffer(1, samples.length, ctx.sampleRate);
      buffer.copyToChannel(samples, 0);
      bufferCache.set(cueId, buffer);
    }
    return bufferCache.get(cueId);
  }

  function startVoice(ctx, cueId, volume) {
    const gainValue = volumeGain(volume);
    if (gainValue <= 0) return false;
    const now = ctx.currentTime;
    if (activeVoice !== null && now < activeVoice.endTime) {
      activeVoice.gain.gain.cancelScheduledValues(now);
      activeVoice.gain.gain.setValueAtTime(activeVoice.gain.gain.value, now);
      activeVoice.gain.gain.linearRampToValueAtTime(0, now + VOICE_FADE_OUT_S);
      activeVoice.source.stop(Math.min(activeVoice.endTime, now + VOICE_FADE_OUT_S + 0.002));
      activeVoice = null;
    }
    const buffer = bufferFor(ctx, cueId);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(gainValue, now);
    source.connect(gain);
    gain.connect(ctx.destination);
    const voice = { source, gain, endTime: now + buffer.duration };
    activeVoice = voice;
    source.onended = () => {
      if (activeVoice === voice) activeVoice = null;
    };
    source.start(now);
    return true;
  }

  let onLivePlayed = null;
  const liveScheduler = createScheduler({
    emit(cueId, volume) {
      if (audioCtx === null || audioCtx.state !== 'running') return false;
      const started = startVoice(audioCtx, cueId, volume);
      if (started && typeof onLivePlayed === 'function') onLivePlayed(cueId);
      return started;
    },
  });

  function unlock() {
    const ctx = ensureContext();
    if (ctx === null) return false;
    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      ctx.resume().catch(() => {});
    }
    return true;
  }

  function queueLive(cueId, mode, volume) {
    liveScheduler.queue(cueId, mode, volume);
  }

  function setLivePlayedListener(fn) {
    onLivePlayed = fn;
  }

  function resetLive() {
    liveScheduler.reset();
  }

  // Settings preview buttons & volume slider feedback: bypasses mode/cooldown
  // filters and plays inside the explicit user gesture.
  function preview(cueId, volume) {
    const ctx = ensureContext();
    if (ctx === null) return false;
    if (ctx.state === 'running') return startVoice(ctx, cueId, volume);
    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      ctx.resume().then(() => {
        if (ctx.state === 'running') startVoice(ctx, cueId, volume);
      }, () => {});
      return true;
    }
    return false;
  }

  return Object.freeze({
    CUES,
    VOICE_GUARD_MS,
    CATEGORY_GAP_MS,
    cueById,
    volumeGain,
    cueAllowedForMode,
    synthesizeCue,
    createScheduler,
    unlock,
    queueLive,
    setLivePlayedListener,
    resetLive,
    preview,
  });
});
