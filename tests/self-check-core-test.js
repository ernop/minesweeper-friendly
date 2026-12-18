'use strict';

// Self-check protocol definitions, scoring, validation, and backup format.
// The freeze checks fail on any edit to a released protocol: a change must
// ship under a new protocol id instead (docs/product/self-check.md).

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const repo = path.join(__dirname, '..');
vm.runInThisContext(fs.readFileSync(path.join(repo, 'observation-context.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(repo, 'self-check-core.js'), 'utf8'));

let checks = 0;
function check(name, fn) {
  try {
    fn();
  } catch (error) {
    error.message = name + ': ' + error.message;
    throw error;
  }
  checks++;
}

check('the alertness test is frozen', () => {
  assert.deepEqual({ ...ALERTNESS_PROTOCOL }, {
    id: 'alertness-10-v1',
    stimulusCount: 10,
    isiMinMs: 1000,
    isiMaxMs: 4000,
    feedbackMs: 1000,
    timeoutMs: 30000,
    falseStartBelowMs: 100,
    lapseFromMs: 355,
  });
  assert.equal(Object.isFrozen(ALERTNESS_PROTOCOL), true);
});

check('released sleepiness scale is frozen', () => {
  assert.equal(SLEEPINESS_SCALE.id, 'kss-9-v1');
  assert.equal(SLEEPINESS_SCALE.question, 'How sleepy do you feel right now?');
  assert.deepEqual([...SLEEPINESS_SCALE.labels], [
    'extremely alert',
    'very alert',
    'alert',
    'rather alert',
    'neither alert nor sleepy',
    'some signs of sleepiness',
    'sleepy, but no effort to keep awake',
    'sleepy, some effort to keep awake',
    'very sleepy, great effort to keep awake, fighting sleep',
  ]);
  assert.equal(Object.isFrozen(SLEEPINESS_SCALE.labels), true);
});

check('intervals span 1-4 s', () => {
  assert.equal(drawVigilanceIsiMs(0), 1000);
  assert.equal(drawVigilanceIsiMs(0.5), 2500);
  assert.equal(drawVigilanceIsiMs(1 - 2 ** -32) < 4000, true);
});

check('scores follow the frozen thresholds', () => {
  const score = scoreVigilance({
    trials: [
      { isiMs: 1500, onsetT: 1000, responseT: 1250 },
      { isiMs: 1500, onsetT: 5000, responseT: 5400 },
      { isiMs: 1500, onsetT: 9000, responseT: 9050 },
      { isiMs: 1500, onsetT: 12000, timedOut: true },
      { isiMs: 1500, onsetT: 50000, responseT: 50300 },
    ],
    earlyPresses: [{ t: 700, receiptT: 701 }, { t: 800, receiptT: 802 }],
  });
  assert.equal(score.stimulusCount, 5);
  assert.equal(score.reactionCount, 3);
  assert.equal(score.anticipationCount, 1);
  assert.equal(score.earlyPressCount, 2);
  assert.equal(score.falseStartCount, 3);
  assert.equal(score.timeoutCount, 1);
  assert.equal(score.lapseCount, 2);
  assert.equal(score.medianReactionMs, 300);
  assert.equal(Math.abs(score.meanResponseSpeedPerSec - (4 + 1000 / 300 + 2.5) / 3) < 1e-12, true);
  assert.equal(score.slowestTenthSpeedPerSec, 2.5);
  assert.equal(score.fastestTenthReactionMs, 250);
});

check('threshold boundaries', () => {
  const at = (reactionMs) => scoreVigilance({
    trials: [{ isiMs: 1000, onsetT: 0, responseT: reactionMs }], earlyPresses: [],
  });
  assert.equal(at(100).falseStartCount, 0);
  assert.equal(at(99.9).falseStartCount, 1);
  assert.equal(at(355).lapseCount, 1);
  assert.equal(at(354.9).lapseCount, 0);
});

check('no reactions leaves speeds unmeasured', () => {
  const score = scoreVigilance({ trials: [{ isiMs: 1000, onsetT: 0, timedOut: true }], earlyPresses: [] });
  assert.equal(score.medianReactionMs, undefined);
  assert.equal(score.meanResponseSpeedPerSec, undefined);
  assert.equal(score.lapseCount, 1);
});

// A complete test: one answered stimulus, one timeout, then eight more answers.
const TEN_TRIALS = [
  { isiMs: 2000, onsetT: 7003, nextFrameT: 7020, responseT: 7290, receiptT: 7292, pointerType: 'mouse' },
  { isiMs: 3999.5, onsetT: 11300, nextFrameT: 11317, timedOut: true },
  ...Array.from({ length: 8 }, (_, i) => ({ isiMs: 2500, onsetT: 43900 + i * 3000, nextFrameT: 43917 + i * 3000,
    responseT: 44180 + i * 3000, receiptT: 44182 + i * 3000, pointerType: 'mouse' })),
];

function validCheck(overrides = {}) {
  return {
    startedAt: 1790000000000,
    endedAt: 1790000200000,
    timeZone: 'America/Los_Angeles',
    utcOffsetMin: -420,
    occasion: 'routine',
    sleepiness: { scale: 'kss-9-v1', rating: 4 },
    environment: { devicePixelRatio: 1, screenWidth: 2560, screenHeight: 1440,
      viewportWidth: 2400, viewportHeight: 1300, userAgent: 'test agent' },
    vigilance: {
      protocol: 'alertness-10-v1',
      status: 'complete',
      timeOriginMs: 1790000000500.25,
      startT: 5000,
      endT: 66200,
      trials: TEN_TRIALS,
      earlyPresses: [{ t: 9000, receiptT: 9001 }],
      frameCount: 3700,
      frameIntervalMedianMs: 16.67,
    },
    ...overrides,
  };
}

function withVigilance(changes) {
  const base = validCheck();
  return { ...base, vigilance: { ...base.vigilance, ...changes } };
}

// A complete test whose first stimulus is replaced, so only that one differs.
function withFirstTrial(trial) {
  return withVigilance({ trials: [trial, ...TEN_TRIALS.slice(1)] });
}

check('a complete check validates', () => {
  assert.equal(validSelfCheck(validCheck()), true);
  assert.equal(validSelfCheck(validCheck({ sleepHoursPast24h: 7.5, note: 'after a long run' })), true);
  assert.equal(validSelfCheck(validCheck({ occasion: 'extra' })), true);
  // A wall-clock adjustment during the check is a truthful record, not damage.
  assert.equal(validSelfCheck(validCheck({ endedAt: 1789999999999 })), true);
  assert.equal(validSelfCheck(validCheck({ timeZone: 'UTC', utcOffsetMin: 0 })), true);
});

check('malformed checks are rejected', () => {
  const rejected = [
    validCheck({ timeZone: '' }),
    validCheck({ utcOffsetMin: 30.5 }),
    validCheck({ occasion: 'daily' }),
    validCheck({ sleepiness: { scale: 'kss-9-v1', rating: 0 } }),
    validCheck({ sleepiness: { scale: 'kss-9-v1', rating: 10 } }),
    validCheck({ sleepiness: { scale: 'kss-9-v1', rating: 2.5 } }),
    validCheck({ sleepiness: { scale: 'kss-9-v2', rating: 4 } }),
    validCheck({ sleepHoursPast24h: 25 }),
    validCheck({ note: '' }),
    validCheck({ environment: undefined }),
    validCheck({ timeZone: 'Mars/Olympus_Mons' }),
    // Past a four-digit year the archive cannot file it, and every sync would stop on it.
    validCheck({ startedAt: 1e20 }),
    validCheck({ endedAt: 1e20 }),
    withVigilance({ protocol: 'alertness-10-v2' }),
    withVigilance({ status: 'complete', interruption: { type: 'blur', t: 9 } }),
    withVigilance({ status: 'interrupted' }),
    withVigilance({ status: 'interrupted', interruption: { type: 'nap', t: 9 } }),
    withFirstTrial({ isiMs: 4000, onsetT: 1, responseT: 300, receiptT: 301, pointerType: 'mouse' }),
    withFirstTrial({ isiMs: 2000, onsetT: 1, responseT: 300, receiptT: 301, pointerType: 'mouse', timedOut: true }),
    withFirstTrial({ isiMs: 2000, onsetT: 1 }),
    withFirstTrial({ isiMs: 2000, onsetT: 10, nextFrameT: 10 }),
    withVigilance({ frameCount: -1 }),
    withVigilance({ endT: 4000 }),
  ];
  rejected.forEach((candidate, i) => assert.equal(validSelfCheck(candidate), false, 'case ' + i));
});

// A run's times come from one page's monotonic clock in the order the page
// made them: each stimulus after the start and after the event that ended
// the stimulus before it, and nothing after the run ended (a complete run
// ends once the last stimulus's feedback has shown). Wall-clock times stay
// free to jump (above).
check('a run whose times leave its own order is rejected', () => {
  const trials = (change) => TEN_TRIALS.map((trial, i) => (i in change ? { ...trial, ...change[i] } : trial));
  const stopped = (changes) => withVigilance({ status: 'interrupted', interruption: { type: 'escape', t: 12000 },
    endT: 12500, trials: [TEN_TRIALS[0], { isiMs: 3999.5, onsetT: 11300 }], ...changes });
  assert.equal(validSelfCheck(stopped({})), true, 'the stopped run itself is valid');
  assert.equal(validSelfCheck(withVigilance({ status: 'interrupted', interruption: { type: 'blur', t: 5000 }, endT: 5000,
    trials: [], earlyPresses: [] })), true, 'a stop in the start\'s own millisecond');
  // A press can carry a time just before the frame that drew its stimulus
  // (an anticipation); the run's feedback then runs from the press.
  const last = TEN_TRIALS.length - 1;
  const early = { ...TEN_TRIALS[last], responseT: TEN_TRIALS[last].onsetT - 1, receiptT: TEN_TRIALS[last].onsetT + 1 };
  assert.equal(validSelfCheck(withVigilance({ trials: [...TEN_TRIALS.slice(0, last), early], endT: early.responseT + 1000 })),
    true, 'an anticipated last stimulus ends a run a feedback after its press');
  const rejected = [
    ['a stimulus before the start', withFirstTrial({ ...TEN_TRIALS[0], onsetT: 4000, nextFrameT: 4017, responseT: 4290, receiptT: 4292 })],
    ['stimuli out of order', withVigilance({ trials: trials({ 3: { onsetT: 45000, nextFrameT: 45017, responseT: 45280, receiptT: 45282 },
      4: { onsetT: 44000, nextFrameT: 44017, responseT: 44280, receiptT: 44282 } }) })],
    ['a stimulus before the response to the one before it', withVigilance({ trials: trials({ 0: { responseT: 11400, receiptT: 11402 } }) })],
    ['a stimulus before the one before it timed out', withVigilance({ trials: trials({ 2: { onsetT: 41000, nextFrameT: 41017, responseT: 41280, receiptT: 41282 } }) })],
    ['the last stimulus after the end', withVigilance({ trials: trials({ [last]: { onsetT: 70000, nextFrameT: 70017, responseT: 70280, receiptT: 70282 } }) })],
    ['an end before the last feedback has shown', withVigilance({ endT: 65500 })],
    ['a next frame after the end', withVigilance({ trials: trials({ [last]: { nextFrameT: 66300 } }) })],
    ['an early press before the start', withVigilance({ earlyPresses: [{ t: 4000, receiptT: 4001 }] })],
    ['an early press after the end', withVigilance({ earlyPresses: [{ t: 67000, receiptT: 67001 }] })],
    ['a stop after the end', stopped({ interruption: { type: 'escape', t: 12600 } })],
    ['a stop before the start', stopped({ interruption: { type: 'escape', t: 4000 } })],
    ['a stopped run\'s stimulus after its end', stopped({ endT: 11200, interruption: { type: 'escape', t: 11100 } })],
  ];
  for (const [name, candidate] of rejected) assert.equal(validSelfCheck(candidate), false, name);
});

check('a complete test holds exactly its 10 stimuli', () => {
  const answered = (i) => ({ isiMs: 2000, onsetT: 7000 + i * 3000, responseT: 7280 + i * 3000,
    receiptT: 7282 + i * 3000, pointerType: 'mouse' });
  const test = (count, status = 'complete') => withVigilance({
    status, endT: 40000,
    ...(status === 'interrupted' ? { interruption: { type: 'escape', t: 30000 } } : {}),
    trials: Array.from({ length: count }, (_, i) => answered(i)),
  });
  assert.equal(validSelfCheck(test(10)), true);
  assert.equal(validSelfCheck(test(9)), false);
  assert.equal(validSelfCheck(test(11)), false);
  assert.equal(validSelfCheck(test(4, 'interrupted')), true);
  assert.equal(validSelfCheck(test(11, 'interrupted')), false);
  assert.equal(scoreVigilance(test(10).vigilance).reactionCount, 10);
});

check('only a stop may leave the last stimulus unanswered', () => {
  const stopped = (trials) => withVigilance({
    status: 'interrupted', interruption: { type: 'escape', t: 12000 }, trials,
  });
  const answered = { isiMs: 2000, onsetT: 7003, responseT: 7290, receiptT: 7292, pointerType: 'mouse' };
  const showing = { isiMs: 2000, onsetT: 11000 };
  assert.equal(validSelfCheck(stopped([answered, showing])), true);
  assert.equal(validSelfCheck(stopped([showing, answered])), false);
  assert.equal(validSelfCheck(stopped([])), true);
});

check('backup file round trip keeps valid checks and counts the rest', () => {
  const file = selfCheckFile([validCheck(), { broken: true }], 1790000300000);
  const read = readSelfCheckFile(JSON.parse(JSON.stringify(file)));
  assert.equal(read.selfChecks.length, 1);
  assert.equal(read.rejectedCount, 1);
  assert.deepEqual(read.selfChecks[0], validCheck());
  assert.throws(() => readSelfCheckFile({ format: 'other', formatVersion: 1, selfChecks: [] }), /not a self-check backup/);
  assert.throws(() => readSelfCheckFile({ ...file, formatVersion: 2 }), /unsupported self-check backup version/);
  assert.throws(() => readSelfCheckFile({ ...file, selfChecks: null }), /no selfChecks list/);
});

check('baseline uses the last ten earlier complete routine checks', () => {
  const at = (startedAt, reactionMs, occasion = 'routine', status = 'complete') => {
    const base = validCheck({ startedAt, endedAt: startedAt + 1, occasion });
    return { ...base, vigilance: { ...base.vigilance, status,
      ...(status === 'interrupted' ? { interruption: { type: 'blur', t: 1 } } : {}),
      trials: [{ isiMs: 2000, onsetT: 0, responseT: reactionMs, receiptT: reactionMs + 1, pointerType: 'mouse' }],
      earlyPresses: [] } };
  };
  const history = [];
  for (let i = 0; i < 12; i++) history.push(at(1000 + i, 200 + i * 10));
  history.push(at(2000, 900, 'extra'));
  history.push(at(2001, 950, 'routine', 'interrupted'));
  history.push(at(3000, 990));
  const baseline = routineBaseline(history, 2500);
  assert.equal(baseline.checkCount, 10);
  // Reactions 220..310 ms: the two oldest (200, 210) fall outside the ten.
  assert.equal(baseline.medianReactionMs, 265);
  assert.equal(baseline.lapseCount, 0);
  assert.equal(routineBaseline(history, 1000).checkCount, 0);
  assert.equal(routineBaseline(history, 1000).medianReactionMs, undefined);
});

console.log('self-check-core: all ' + checks + ' checks passed');
