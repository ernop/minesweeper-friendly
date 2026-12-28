'use strict';

// Shared constants and validation for the AI Coaching Programs database
// (`minesweeper-coaching`), kept separate from the game database so study and
// drill writes never contend with live game saves (docs/implementation/coaches.md).
// Shared by coaches-page.js, coaches-worker.js, archive-worker.js, and tests.

const COACHING_DB_NAME = 'minesweeper-coaching';
const COACHING_DB_VERSION = 1;
const COACHING_EVENT_STORE = 'events';
const COACHING_PREF_STORE = 'preferences';
const COACHING_EVENT_SCHEMA_VERSION = 1;

const COACHING_INDEX_STARTED = 'byStartedAt';
const COACHING_INDEX_PROGRAM_TIME = 'byProgramTime';
const COACHING_INDEX_PROGRAM_ACTIVITY_TIME = 'byProgramActivityTime';

const COACHING_EVENT_KINDS = Object.freeze([
  'run',
  'rep',
  'checkIn',
  'experimentChange',
  'study',
]);

const COACHING_EVENT_ID_RE = /^[0-9a-f]{32}$/;

// Random 128-bit hex key using getRandomValues, which works on LAN HTTP origins
// where crypto.randomUUID is unavailable.
function newCoachingEventId() {
  const words = new Uint32Array(4);
  crypto.getRandomValues(words);
  return Array.from(words, (word) => word.toString(16).padStart(8, '0')).join('');
}

// Validates and normalizes an immutable coaching event record before IndexedDB write.
// Throws loudly on contract violations rather than inventing silent defaults.
function buildCoachingEvent(input) {
  if (!input || typeof input !== 'object') {
    throw new Error('coaching event must be an object');
  }
  const programId = String(input.programId || '').trim();
  if (!/^[a-z0-9][a-z0-9._-]{1,80}$/.test(programId)) {
    throw new Error('coaching event: invalid programId ' + JSON.stringify(input.programId));
  }
  const programVersion = String(input.programVersion || '').trim();
  if (!programVersion) {
    throw new Error('coaching event: programVersion is required');
  }
  const activityId = String(input.activityId || '').trim();
  if (!/^[a-z0-9][a-z0-9._:-]{0,80}$/.test(activityId)) {
    throw new Error('coaching event: invalid activityId ' + JSON.stringify(input.activityId));
  }
  const kind = String(input.kind || '');
  if (!COACHING_EVENT_KINDS.includes(kind)) {
    throw new Error('coaching event: invalid kind ' + JSON.stringify(kind));
  }
  const startedAt = Number(input.startedAt);
  const endedAt = Number(input.endedAt !== undefined ? input.endedAt : startedAt);
  if (!Number.isFinite(startedAt) || startedAt <= 0) {
    throw new Error('coaching event: startedAt must be positive epoch ms');
  }
  if (!Number.isFinite(endedAt) || endedAt < startedAt) {
    throw new Error('coaching event: endedAt must be >= startedAt');
  }
  const id = input.id !== undefined ? String(input.id) : newCoachingEventId();
  if (!COACHING_EVENT_ID_RE.test(id)) {
    throw new Error('coaching event: id must be 32 lowercase hex chars');
  }
  const runId = input.runId !== undefined && input.runId !== null ? String(input.runId) : id;
  const status = input.status !== undefined && input.status !== null ? String(input.status) : 'completed';

  const metrics = {};
  if (input.metrics !== undefined && input.metrics !== null) {
    if (typeof input.metrics !== 'object' || Array.isArray(input.metrics)) {
      throw new Error('coaching event: metrics must be a plain object');
    }
    for (const [k, v] of Object.entries(input.metrics)) {
      if (v === null || v === undefined) continue;
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        throw new Error('coaching event: metric ' + k + ' must be a finite number');
      }
      metrics[k] = v;
    }
  }

  const tags = [];
  if (input.tags !== undefined && input.tags !== null) {
    if (!Array.isArray(input.tags)) {
      throw new Error('coaching event: tags must be an array');
    }
    for (const tag of input.tags) {
      if (typeof tag === 'string' && tag.trim() !== '') tags.push(tag.trim());
    }
  }

  const detail = (input.detail && typeof input.detail === 'object' && !Array.isArray(input.detail))
    ? JSON.parse(JSON.stringify(input.detail))
    : {};

  return {
    id,
    schemaVersion: COACHING_EVENT_SCHEMA_VERSION,
    programId,
    programVersion,
    activityId,
    runId,
    kind,
    startedAt: Math.round(startedAt),
    endedAt: Math.round(endedAt),
    status,
    metrics,
    tags,
    detail,
  };
}
