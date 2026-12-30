'use strict';
// Browser input, saved IndexedDB records, worker parity, and the public export
// must agree about source times and the new non-action observations.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require(process.argv[2]);
const { TEST_ORIGIN: ORIGIN, assertServesCheckout, confineToTestOrigin, gotoStored } = require('./test-origin.js');
(async () => {
  await assertServesCheckout();
  const browser = await chromium.launch({ executablePath: process.argv[3], headless: true,
    args: ['--no-sandbox'] });
  const refused = [];
  await confineToTestOrigin(browser, refused);
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await gotoStored(page, ORIGIN);
    await page.waitForFunction(() => preferenceUIReady);
    await page.evaluate(() => { settings.guardianAngel = false; });
    const first = page.locator('#board .cell').first();
    await first.click({ button: 'right' });
    let events = await page.evaluate(() => trace.events);
    assert.equal(events.filter(e => e.kind === 'right-button-down').length, 1);
    assert.equal(events.filter(e => e.kind === 'right-button-up').length, 1);
    assert.equal(events.filter(e => e.kind === 'rdown').length, 1);
    for (const [kind, type] of [['right-button-down', 'mousedown'], ['right-button-up', 'mouseup'],
      ['rdown', 'mousedown']]) {
      const event = events.find(e => e.kind === kind);
      assert.equal(event.sourceType, type);
      assert.equal(event.isTrusted, true);
      assert.equal(event.index, 0);
      assert(Number.isFinite(event.sourceT));
    }
    assert.equal(events.find(e => e.kind === 'right-button-down').buttons, 2);
    assert.equal(events.find(e => e.kind === 'right-button-up').buttons, 0);
    await first.click({ button: 'right' });

    // The source timestamp must survive queued delivery, including untrusted
    // generated events; the recorder must not replace it with performance.now.
    const delayed = await page.evaluate(async () => {
      const event = new MouseEvent('mousemove', { clientX: 17, clientY: 29 });
      const sourceT = event.timeStamp - trace.t0;
      await new Promise(resolve => setTimeout(resolve, 20));
      document.dispatchEvent(event);
      return { expected: sourceT, actual: trace.sourceT.at(-1),
        received: trace.t.at(-1), trusted: trace.sampleTrusted.at(-1) };
    });
    assert.equal(delayed.actual, delayed.expected);
    assert(delayed.received > delayed.actual);
    assert.equal(delayed.trusted, false);

    // Synthetic lifecycle events verify listener wiring; their untrusted mark
    // keeps this test distinct from a browser-observed focus/visibility change.
    await page.evaluate(() => {
      window.dispatchEvent(new FocusEvent('blur'));
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      window.dispatchEvent(new FocusEvent('focus'));
    });
    events = await page.evaluate(() => trace.events);
    const pageEvents = events.filter(e => e.kind === 'page-state' && !e.isTrusted);
    assert.deepEqual(pageEvents.map(e => e.sourceType),
      ['blur', 'visibilitychange', 'pagehide', 'pageshow', 'focus']);
    assert.equal(pageEvents.find(e => e.sourceType === 'pagehide').persisted, true);
    assert(pageEvents.every(e => typeof e.hasFocus === 'boolean'
      && ['visible', 'hidden'].includes(e.visibilityState)));

    await first.click();
    // A move, a left click, and another move received at one instant (the
    // page clock held still): the press and release count exactly the
    // observations before them, and the later move replaces the sample the
    // click followed, so receipt times alone cannot place the click.
    const tie = await page.evaluate(() => {
      const index = cells.findIndex((cell) => !cell.mine && !cell.revealed && !cell.flagged);
      const element = document.querySelectorAll('#board .cell')[index];
      const rect = element.getBoundingClientRect();
      const x = Math.round(rect.left + rect.width / 2);
      const y = Math.round(rect.top + rect.height / 2);
      const mouse = (type, clientX, buttons) => element.dispatchEvent(new MouseEvent(type,
        { bubbles: true, cancelable: true, clientX, clientY: y, button: 0, buttons }));
      const realNow = performance.now;
      const frozen = realNow.call(performance);
      performance.now = () => frozen;
      mouse('mousemove', x, 0);
      const before = trace.t.length + trace.mergedSample.length;
      const mergedBefore = trace.mergedSample.length;
      mouse('mousedown', x, 1);
      mouse('mouseup', x, 0);
      mouse('mousemove', x + 7, 0);
      performance.now = realNow;
      const ldown = trace.events.findLast((e) => e.kind === 'ldown');
      const lup = trace.events.findLast((e) => e.kind === 'lup');
      return { before, counts: [ldown.cursorObservationsBefore, lup.cursorObservationsBefore],
        tied: lup.t === trace.t.at(-1), replaced: trace.mergedSample.length - mergedBefore,
        after: trace.t.length + trace.mergedSample.length };
    });
    assert.deepEqual(tie.counts, [tie.before, tie.before], 'press and release count the observations before them');
    assert.equal(tie.tied, true);
    assert.equal(tie.replaced, 1, 'the later move at the same instant replaced the sample');
    assert.equal(tie.after, tie.before + 1);
    const mine = await page.evaluate(() => cells.findIndex(cell => cell.mine));
    await page.locator('#board .cell').nth(mine).click();
    await page.waitForFunction(() => history[modeKey()]?.length === 1);
    const captured = await page.evaluate(async () => {
      const record = history[modeKey()][0];
      const request = db.transaction(TRACE_STORE).objectStore(TRACE_STORE).get(record.endedAt);
      const saved = await new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const payload = { t: saved.sampleT, x: saved.sampleX, y: saved.sampleY,
        merged: storedMergedObservations(saved), events: saved.events, wallMs: saved.endedAt - saved.startedAt };
      const enriched = await analysisTask('capture-check', 'trace', payload);
      const original = await analysisTask('capture-check', 'trace', { ...payload,
        events: saved.events.filter(e => !['page-state', 'right-button-down', 'right-button-up'].includes(e.kind)) });
      return { version: saved.captureVersion, clock: saved.clock,
        initialPageState: saved.initialPageState,
        inputControls: saved.inputControls,
        arrayTypes: [saved.sampleSourceT, saved.sampleTrusted, saved.mergedSample, saved.mergedX,
          saved.mergedY, saved.mergedSourceT, saved.mergedTrusted].map(a => a.constructor.name),
        sampleLengths: [saved.sampleT, saved.sampleX, saved.sampleY, saved.sampleSourceT,
          saved.sampleTrusted].map(a => a.length),
        mergedLengths: [saved.mergedSample, saved.mergedX, saved.mergedY, saved.mergedSourceT,
          saved.mergedTrusted].map(a => a.length),
        mergedOwners: Array.from(saved.mergedSample),
        events: saved.events, enriched, original };
    });
    assert.equal(captured.version, 9);
    assert.deepEqual(captured.inputControls, {
      leftClickFlags: false,
      actOnPress: false,
      ctrlChord: false,
      recoverEarlyMineMarkings: true,
      recoverEarlyChords: true,
      hoverStyle: 'off',
    });
    const observations = captured.sampleLengths[0] + captured.mergedLengths[0];
    assert(captured.events.every((e) => Number.isInteger(e.cursorObservationsBefore)
      && e.cursorObservationsBefore <= observations), 'every event places itself in the cursor observation stream');
    const walked = captured.events.filter((e) => ['layout', 'ldown', 'lup', 'rdown'].includes(e.kind));
    assert(walked.some((e) => e.kind === 'layout') && walked.some((e) => e.kind === 'lup')
      && walked.every((e, i) => i === 0 || e.cursorObservationsBefore >= walked[i - 1].cursorObservationsBefore),
      'layout and button events are counted in the order they were logged');
    assert(captured.events.filter((e) => e.kind === 'decision').every((decision) => captured.events.some((input) =>
      ['lup', 'rdown'].includes(input.kind) && input.t === decision.t
      && input.cursorObservationsBefore === decision.cursorObservationsBefore)), 'a decision takes the place of its input');
    const layouts = captured.events.filter((event) => event.kind === 'layout');
    const drawnCellSize = await page.evaluate(() => settings.cellSize);
    assert(layouts.length > 0 && layouts.every((event) => event.cellSize === drawnCellSize),
      'every layout event records the cell size the board is drawn at');
    assert(Number.isFinite(captured.clock.timeOriginMs));
    assert(Number.isFinite(captured.clock.traceStartMs));
    assert.equal(typeof captured.initialPageState.hasFocus, 'boolean');
    assert.deepEqual(captured.arrayTypes,
      ['Float64Array', 'Uint8Array', 'Uint32Array', 'Float32Array', 'Float32Array', 'Float64Array', 'Uint8Array']);
    assert(captured.sampleLengths[0] > 0);
    assert(captured.sampleLengths.every(n => n === captured.sampleLengths[0]));
    assert(captured.mergedLengths.every(n => n === captured.mergedLengths[0]));
    assert(captured.mergedOwners.every((owner, i) => owner < captured.sampleLengths[0]
      && (i === 0 || owner >= captured.mergedOwners[i - 1])), 'each replaced observation names its sample, in order');
    assert.deepEqual(captured.enriched, captured.original,
      'new physical observations cannot double count game actions in existing metrics');
    assert(captured.events.every((e, i) => i === 0 || e.t >= captured.events[i - 1].t));

    await page.locator('#export-traces-btn').click();
    await page.waitForFunction(() => !document.getElementById('export-traces-file').hidden);
    const exported = await page.evaluate(async () => {
      const response = await fetch(document.getElementById('export-traces-file').href);
      return response.json();
    });
    const saved = exported[0];
    for (const key of ['sampleT', 'sampleX', 'sampleY', 'sampleSourceT', 'sampleTrusted',
      'mergedSample', 'mergedX', 'mergedY', 'mergedSourceT', 'mergedTrusted']) {
      assert(Array.isArray(saved[key]), key + ' exports as an array');
    }
    assert.deepEqual(saved.events, captured.events);
    assert.deepEqual(saved.mergedSample, captured.mergedOwners);
    assert(saved.sampleTrusted.every(n => n === 0 || n === 1));
    assert(saved.mergedTrusted.every(n => n === 0 || n === 1));
    if (process.argv[4]) fs.writeFileSync(process.argv[4], JSON.stringify(exported));
    const before = await page.evaluate(() => trace.events.length);
    await page.evaluate(() => window.dispatchEvent(new FocusEvent('blur')));
    await first.click({ button: 'right' });
    assert.equal(await page.evaluate(() => trace.events.length), before, 'post-game input is excluded');
    assert.deepEqual(errors, []);
    assert.deepEqual(refused, [], 'no request left the test origin');
    console.log('trace capture: physical right transitions, source clocks, interruption journal, storage/export, and unchanged worker metrics passed');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
