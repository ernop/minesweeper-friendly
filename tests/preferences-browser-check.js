'use strict';
// Runs only against the permanent test origin, in an isolated browser profile.
const assert = require('node:assert/strict');
// Supply the installed Playwright module and Chromium executable as CLI arguments.
const { chromium } = require(process.argv[2]);
const { TEST_ORIGIN: ORIGIN, assertServesCheckout, confineToTestOrigin, gotoStored, reloadStored, reloadAfterFailedSave, navigateStored, onTestOrigin, settingsStored } = require('./test-origin.js');
(async () => {
 await assertServesCheckout();
 const browser = await chromium.launch({executablePath:process.argv[3],headless:true,args:['--no-sandbox']});
 const refused = [];
 await confineToTestOrigin(browser, refused);
 try {
  const page = await browser.newPage({viewport:{width:1440,height:1000}});
  const errors = [];
  page.on('pageerror',e=>errors.push(e.message));
  await gotoStored(page, ORIGIN);
  await page.waitForFunction(()=>typeof preferenceUIReady !== 'undefined' && preferenceUIReady,{timeout:10000});

  await page.locator('[data-difficulty="expert"]').click();
  await page.selectOption('#zoom-select','40');
  await reloadStored(page);await page.waitForFunction(()=>preferenceUIReady);
  assert.deepEqual(await page.evaluate(()=>config),{width:30,height:16,mines:99});
  assert.equal(await page.locator('#zoom-select').inputValue(),'40');
  console.log('Expert and zoom restored');
  assert.equal(await page.locator('#mode-options').isVisible(), false, 'a preset size in Normal shows no mode options');
  assert.equal(await page.locator('#play-mode-select').inputValue(), 'standard', 'default mode menu value is Normal (standard)');
  await page.locator('[data-difficulty="custom"]').click();
  assert.equal(await page.locator('#mode-options').isVisible(), true, 'Custom shows the mode options row');
  assert.equal(await page.locator('#custom-form').isVisible(), true, 'Custom shows custom dimensions');
  await page.locator('#custom-width').fill('18');await page.locator('#custom-height').fill('10');await page.locator('#custom-mines').fill('25');
  await page.locator('#custom-form button').click();
  await page.locator('#custom-mines').fill('26');
  await page.locator('#board-position-btn').click();
  await page.locator('#states-edit-btn').click();
  await page.locator('#states-add-input').fill('draft tag');
  await reloadStored(page);await page.waitForFunction(()=>preferenceUIReady);
  assert.deepEqual(await page.evaluate(()=>config),{width:18,height:10,mines:25});
  assert.equal(await page.locator('#custom-mines').inputValue(),'26');
  assert.equal(await page.locator('#board-position-panel').isVisible(),true);
  assert.equal(await page.locator('#states-add-input').inputValue(),'draft tag');
  assert.equal(await page.locator('#states-menu').isVisible(),true);
  console.log('Custom board, draft, panels restored');
  const contextItems = () => page.evaluate(() => [...document.querySelectorAll('#play-context .context-item')]
    .filter((item) => !item.hidden).map((item) => item.textContent));
  assert.equal(await page.locator('#play-context').isVisible(), false, 'nothing on and no music measured: no line');
  await page.locator('.state-option', { hasText: 'sleepy' }).locator('input').check();
  await page.locator('.state-option label', { hasText: 'just woke up' }).click();
  assert.equal(await page.locator('#states-menu').isVisible(), true, 'checkboxes keep the menu open');
  assert.deepEqual(await contextItems(), ['sleepy', 'just woke up']);
  assert.equal(await page.locator('#play-context button').count(), 0, 'the states on are text, not buttons');
  await page.locator('.state-option', { hasText: 'inebriated' }).locator('.state-remove').click();
  assert.equal(await page.locator('#states-menu').isVisible(), true, 'a delete keeps the menu open');
  await page.locator('.state-option', { hasText: 'sleepy' }).locator('input').uncheck();
  assert.deepEqual(await page.evaluate(() => settings.playerStates.map((s) => s.name + ' ' + s.active)),
    ['sleepy false', 'just woke up true']);
  assert.deepEqual(await contextItems(), ['just woke up']);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#states-menu').isVisible(), false);
  assert.equal(await page.locator('#states-edit-btn').getAttribute('aria-expanded'), 'false');
  console.log('States show as text and change only in the menu');
  assert.equal(await page.locator('#play-mode-select').inputValue(), 'standard');
  assert.equal(await page.locator('#board-generator').isVisible(), true, 'Custom Normal offers the generator');
  await page.selectOption('#play-mode-select', 'trial');
  assert.deepEqual(await page.evaluate(() => [settings.difficulty, settings.playMode, config]),
    ['custom', 'trial', { width: 18, height: 10, mines: 25 }], 'switching mode keeps Custom size');
  assert.equal(await page.locator('#board-generator').isVisible(), false, 'trials build their boards with the default generator');
  assert.equal(await page.evaluate(() => gameGenerator.id), 'uniform');
  await page.selectOption('#play-mode-select', 'standard');
  await page.locator('[data-difficulty="beginner"]').click();
  assert.equal(await page.locator('#mode-options').isVisible(), false, 'Beginner Normal Default hides mode options');
  assert.equal(await page.locator('#board-generator').isVisible(), true, 'Generator menu stays available on Beginner');
  await page.selectOption('#board-generator-select', 'pink-noise');
  assert.deepEqual(await page.evaluate(() => [settings.difficulty, settings.playMode, gameGenerator.id, config]),
    ['beginner', 'standard', 'pink-noise', { width: 9, height: 9, mines: 10 }],
    'Beginner Normal plays with the chosen generator');
  assert.equal(await page.locator('#mode-options').isVisible(), true, 'non-default generator shows play controls');
  assert.equal(await page.locator('#generator-play-controls').isVisible(), true);
  assert.equal(await page.locator('#generator-param-summary').isVisible(), true);
  assert.equal(await page.locator('#generator-tune-btn').isVisible(), true);
  await page.locator('#generator-tune-btn').click();
  assert.equal(await page.locator('#board-lab-panel').isVisible(), true, 'tune opens sliders in play mode');
  assert.equal(await page.locator('#generator-param-summary').isVisible(), false, 'summary hides while sliders are open');
  await reloadStored(page); await page.waitForFunction(() => preferenceUIReady);
  assert.equal(await page.locator('#board-lab-panel').isVisible(), true, 'tune state persists across reload');
  await page.locator('#board-lab-panel input[type="range"]').first().fill('2');
  await page.locator('#board-lab-panel input[type="range"]').first().dispatchEvent('input');
  assert.equal(await page.evaluate(() => gameGenerator.params.alpha), 2);
  await page.locator('#generator-tune-btn').click();
  assert.equal(await page.locator('#board-lab-panel').isVisible(), false);
  await page.locator('#generator-lab-btn').click();
  assert.deepEqual(await page.evaluate(() => [settings.playMode, gameState, gameGenerator.id]),
    ['board-lab', 'lab', 'pink-noise'], 'preview solved enters Board lab on the same size and generator');
  assert.equal(await page.locator('#board-lab-play').isVisible(), true);
  await page.locator('#board-position-done').click();
  await page.locator('#board-lab-play').click();
  assert.deepEqual(await page.evaluate(() => [settings.playMode, gameState, gameGenerator.id]),
    ['standard', 'ready', 'pink-noise'], 'play boards like this returns to Normal play');
  await page.locator('#board .cell').first().click();
  assert(await page.evaluate(() => revealedCount > 0), 'returned board plays immediately');

  // Weird normal seed generator on Expert: click reveals a playable board containing an 8.
  await page.locator('[data-difficulty="expert"]').click();
  await page.selectOption('#board-generator-select', 'weird-8');
  assert.equal(await page.locator('#generator-tune-btn').isVisible(), false, 'weird-8 has no parameters');
  await page.locator('#board .cell').first().click();
  const hasEight = await page.evaluate(() => cells.some((c) => !c.mine && c.adjacent === 8));
  assert.equal(hasEight, true, 'weird-8 Expert board contains an 8');

  // Infeasible size + generator shows inline alert with recovery buttons and blocks clicks.
  await page.locator('[data-difficulty="custom"]').click();
  await page.locator('#custom-width').fill('8');
  await page.locator('#custom-height').fill('1');
  await page.locator('#custom-mines').fill('1');
  await page.locator('#custom-form button').click();
  assert.equal(await page.locator('#generator-notice').isVisible(), true, 'infeasible size shows inline alert');
  await page.locator('#board .cell').first().click();
  assert.equal(await page.evaluate(() => revealedCount), 0, 'infeasible board blocks clicks');
  await page.locator('#generator-notice button', { hasText: 'use Default' }).click();
  assert.equal(await page.locator('#generator-notice').isVisible(), false);
  assert.equal(await page.evaluate(() => gameGenerator.id), 'uniform');

  await page.selectOption('#play-mode-select', 'mine-marking');
  await page.selectOption('#board-generator-select', 'pink-noise');
  await page.locator('[data-difficulty="intermediate"]').click();
  assert.deepEqual(await page.evaluate(() => [settings.difficulty, settings.playMode, gameGenerator.id, config]),
    ['intermediate', 'mine-marking', 'pink-noise', { width: 16, height: 16, mines: 40 }],
    'size, mode, and generator stay orthogonal');
  await page.selectOption('#play-mode-select', 'board-lab');
  assert.equal(await page.locator('#board-generator').isVisible(), true);
  assert.equal(await page.locator('#custom-form').isVisible(), false, 'Board lab on Intermediate keeps custom dimensions hidden');
  await page.locator('[data-difficulty="beginner"]').click();
  await page.selectOption('#play-mode-select', 'standard');
  await page.selectOption('#board-generator-select', 'uniform');
  console.log('Size tabs, play mode menu, and generator menu work orthogonally');
  await gotoStored(page, ORIGIN + 'settings.html');
  await page.waitForFunction(()=>settings !== null);
  assert.equal(await page.locator('[data-setting="guardianAngel"]').count(), 1, 'global gameplay setting stays on settings.html');
  assert.equal(await page.locator('[data-setting="quietWhilePlaying"]').count(), 1, 'quietWhilePlaying switch renders on settings.html');
  assert.equal(await page.locator('[data-setting="reportScope"]').count(), 1, 'global reportScope stays on settings.html');
  assert.equal(await page.locator('#coach-sounds').count(), 1, 'coach-sounds section exists for deep links from the Coach bar');
  assert.equal(await page.locator('[data-setting="coachSounds"]').count(), 1, 'coachSounds radio group renders on settings.html');
  assert.equal(await page.locator('[data-setting="coachSoundVolume"]').count(), 1, 'coachSoundVolume slider renders on settings.html');
  assert.equal(await page.locator('.coach-sound-preview-btn').count(), 6, 'all 6 Coach audio cue previews render');
  await page.locator('[data-setting="coachSounds"] input[value="corrections"]').check();
  assert.equal(await page.evaluate(() => settings.coachSounds), 'corrections');
  await page.locator('[data-setting="coachSoundVolume"] input[type="range"]').fill('70');
  await page.locator('[data-setting="coachSoundVolume"] input[type="range"]').dispatchEvent('change');
  assert.equal(await page.evaluate(() => settings.coachSoundVolume), 70);
  await page.locator('.coach-sound-preview-btn').first().click();
  await page.locator('[data-setting="coachSounds"] input[value="off"]').check();
  await page.locator('[data-setting="coachSoundVolume"] input[type="range"]').fill('50');
  await page.locator('[data-setting="coachSoundVolume"] input[type="range"]').dispatchEvent('change');
  assert.equal(await page.locator('.setting-option').count(), 0, 'result-section switches live on the game page, not settings.html');
  await page.evaluate(()=>importPreferences(preferencesFromText(JSON.stringify({pathView:'progress',replayOverlays:{moves:false,mines:false,probs:true,pointless:true,purposeful:true,movement:true},trialSpeedBucketMs:375,resultView:'scores'}))));
  const prefs=await page.evaluate(()=>JSON.parse(exportPreferences()));
  // Wait for the navigation itself: evaluated on the settings page, the name is undefined.
  await navigateStored(page, () => page.locator('.return-to-game').first().click(), onTestOrigin('index.html'));
  await page.waitForFunction(()=>typeof preferenceUIReady !== 'undefined' && preferenceUIReady);
  assert.equal(await page.evaluate(()=>settings.pathView),'progress');
  assert.equal(await page.locator('#result-summary').innerText().then(t=>t.startsWith('High scores')),true);
  assert.equal(await page.evaluate(()=>settings.trialSpeedBucketMs),375);
  assert.equal(await page.evaluate(()=>settings.replayOverlays.probs),true);
  console.log('Preferences import applied and kept separate');
  const before=await page.evaluate(()=>JSON.stringify(settings));
  await page.evaluate(()=>importHistory(JSON.stringify({settings:{cellSize:16,playMode:'angelic'},'9x9/10@standard':[]})));
  assert.equal(await page.evaluate(()=>settings.cellSize),40);
  assert.equal(await page.evaluate(()=>settings.playMode),'standard');
  await page.click('#export-btn',{force:true});
  await page.waitForFunction(() => document.getElementById('export-file').href.startsWith('blob:'));
  const exported=await page.evaluate(async()=>JSON.parse(await(await fetch(document.getElementById('export-file').href)).text()));
  assert(!('settings' in exported));
  assert(!('history' in prefs));
  console.log('History import/export do not transfer preferences');
  await page.evaluate(() => importPreferences(preferencesFromText(JSON.stringify({
    difficulty: 'beginner', cellSize: 28, resultView: 'game', guardianAngel: false,
    replayPosition: { endedAt: null, step: 0 },
    panels: { ...PANEL_OPEN_DEFAULTS, motionStats: true }, pathView: 'off', replayOverlays: { ...REPLAY_OVERLAY_DEFAULTS },
  }))));
  await reloadStored(page); await page.waitForFunction(() => preferenceUIReady);
  await page.evaluate(() => restoredAnalysisReady);
  await page.waitForFunction(() => !waitingForRestoredLayout);
  const quietReady = await page.evaluate(() => {
    const r = document.getElementById('game-frame').getBoundingClientRect();
    return {
      quietCount: document.querySelectorAll('.play-quiet').length,
      targetCount: document.querySelectorAll('.play-quiet-target').length,
      frame: { x: r.x, y: r.y, w: r.width, h: r.height },
    };
  });
  assert.equal(quietReady.quietCount, 0, 'chrome is not quieted before the first click');
  assert.ok(quietReady.targetCount >= 8, 'non-play chrome targets exist');
  await page.locator('#board .cell').first().click();
  const quietPlaying = await page.evaluate(() => {
    const r = document.getElementById('game-frame').getBoundingClientRect();
    const unquietIds = ['play-limits-use', 'archive-chip', 'coach-bar', 'mode-options', 'coop-main-notice'];
    const anyProtectedQuieted = unquietIds.some((id) => {
      const el = document.getElementById(id);
      return el !== null && (el.classList.contains('play-quiet') || el.closest('.play-quiet') !== null);
    });
    return {
      quietCount: document.querySelectorAll('.play-quiet').length,
      targetCount: document.querySelectorAll('.play-quiet-target').length,
      anyProtectedQuieted,
      frame: { x: r.x, y: r.y, w: r.width, h: r.height },
    };
  });
  assert.equal(quietPlaying.quietCount, quietPlaying.targetCount, 'active solo play marks all non-play chrome targets quiet');
  assert.equal(quietPlaying.anyProtectedQuieted, false, 'play-critical alerts and Coach bar never dim');
  assert.deepEqual(quietPlaying.frame, quietReady.frame, 'active-play chrome quieting shifts the board by 0 px');
  await page.keyboard.press('Space');
  assert.equal(await page.evaluate(() => document.querySelectorAll('.play-quiet').length), 0,
    'restarting a board clears active-play chrome quieting immediately');
  await page.evaluate(() => updateSettings({ quietWhilePlaying: false }));
  await page.locator('#board .cell').first().click();
  assert.equal(await page.evaluate(() => document.querySelectorAll('.play-quiet').length), 0,
    'disabling quietWhilePlaying keeps all chrome unquieted during play');
  await page.evaluate(() => updateSettings({ quietWhilePlaying: true }));
  await page.keyboard.press('Space');
  await page.locator('#board .cell').first().click();
  const mine = await page.evaluate(() => cells.findIndex((cell) => cell.mine));
  await page.locator('#board .cell').nth(mine).click();
  await page.waitForFunction(() => gameState === 'lost' && settings.replayPosition.endedAt !== null);
  assert.equal(await page.evaluate(() => document.querySelectorAll('.play-quiet').length), 0,
    'finishing a game clears active-play chrome quieting immediately');
  assert.equal(await page.locator('#replay-controls').isVisible(), true, 'the transport shows under the finished board');
  assert.equal(await page.locator('#replay-controls [data-path-view="progress"]').isVisible(), false,
    'the analysis rows stay hidden until analysis is shown');
  await page.locator('#replay-analysis').click();
  assert.equal(await page.locator('#replay-controls [data-path-view="progress"]').isVisible(), true,
    'show analysis brings the view toggles, behind no other opener');
  await page.locator('[data-path-view="raw-path"]').click();
  await page.locator('[data-path-view="raw-path"]').click();
  assert.equal(await page.evaluate(() => settings.pathView), 'off', 'pressing the shown path view turns the path off');
  await page.locator('[data-path-view="raw-path"]').click();
  await page.locator('[data-path-view="progress"]').click();
  assert.equal(await page.locator('[data-path-view="raw-path"]').getAttribute('aria-pressed'), 'false',
    'pressing another path view switches to it');
  await page.locator('[data-replay-overlay="probs"]').click();
  await page.evaluate(() => {
    const input = document.getElementById('replay-slider');
    input.value = '0'; input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForFunction(() => !resultRanks.hasAttribute('aria-busy') && finalMotion !== null);
  const historyBefore = await page.evaluate(() => JSON.stringify(history));
  const motionCharts = await page.locator('.motion-chart').count();
  assert(motionCharts > 0, 'the finished game shows its motion charts');
  await reloadStored(page); await page.waitForFunction(() => preferenceUIReady);
  await page.evaluate(() => restoredAnalysisReady);
  await page.waitForFunction(() => !waitingForRestoredLayout);
  assert.equal(await page.evaluate(() => gameState), 'lost');
  assert.equal(await page.evaluate(() => replayStep), 0);
  assert.equal(await page.evaluate(() => replayEnabled), true);
  assert.equal(await page.evaluate(() => settings.pathView), 'progress');
  assert.equal(await page.evaluate(() => settings.replayOverlays.probs), true);
  assert.equal(await page.evaluate(() => settings.replayAnalysis), true);
  assert.equal(await page.locator('#replay-controls').isVisible(), true);
  assert.equal(await page.evaluate(() => JSON.stringify(history)), historyBefore);
  assert.equal(await page.locator('.motion-chart').count(), motionCharts);
  console.log('Finished game, replay frame, path, overlays, and motion charts restored without recording another game');
  await page.evaluate(() => window.scrollTo(0, 350));
  await page.waitForFunction(() => settings.viewPosition.pageY === window.scrollY && window.scrollY > 0);
  const scrollBefore = await page.evaluate(() => settings.viewPosition.pageY);
  await reloadStored(page); await page.waitForFunction(() => preferenceUIReady);
  await page.evaluate(() => restoredAnalysisReady);
  await page.waitForFunction(() => !waitingForRestoredLayout);
  assert.equal(await page.evaluate(() => window.scrollY), scrollBefore);
  console.log('Page scroll restored');
  await page.locator('#replay-last').click();
  await page.waitForFunction(() => !replayEnabled && settings.replayPosition.step === replayDecisionCount());
  await reloadStored(page); await page.waitForFunction(() => preferenceUIReady);
  await page.evaluate(() => restoredAnalysisReady);
  await page.waitForFunction(() => !waitingForRestoredLayout);
  assert.equal(await page.evaluate(() => replayEnabled), false);
  assert.equal(await page.evaluate(() => replayStep), await page.evaluate(() => replayDecisionCount()));
  assert.equal(await page.locator('#replay-controls').isVisible(), true);
  console.log('The finished-board position survives redraw and reload');
  await gotoStored(page, ORIGIN + 'settings.html');
  await page.waitForFunction(() => settings !== null);
  const beforePreferences = await page.evaluate(() => new Promise((resolve) => {
    const r = db.transaction(RECORD_STORE).objectStore(RECORD_STORE).getAll();
    r.onsuccess = () => resolve(JSON.stringify(r.result));
  }));
  await page.locator('#preferences-import-text').fill(JSON.stringify({ cellSize: 56 }));
  await page.locator('#preferences-import-form button').click();
  assert.equal(await page.evaluate(() => settings.cellSize), 56);
  const afterPreferences = await page.evaluate(() => new Promise((resolve) => {
    const r = db.transaction(RECORD_STORE).objectStore(RECORD_STORE).getAll();
    r.onsuccess = () => resolve(JSON.stringify(r.result));
  }));
  assert.equal(beforePreferences, afterPreferences);
  await page.locator('#preferences-import-text').fill('{"history":{}}');
  await page.locator('#preferences-import-form button').click();
  assert((await page.locator('#settings-status').innerText()).includes('unknown preference'));
  assert.equal(await page.evaluate(() => settings.cellSize), 56);
  await page.locator('#preferences-export').click();
  const preferenceExport = await page.evaluate(async () => JSON.parse(await (await fetch(document.getElementById('preferences-download').href)).text()));
  assert.equal(preferenceExport.cellSize, 56);
  assert(!('history' in preferenceExport));
  // A file the browser cannot read says so beside the import, and choosing
  // the same file again reads it.
  const preferenceFile = { name: 'prefs.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ cellSize: 40 })) };
  await page.evaluate(() => {
    const text = File.prototype.text;
    File.prototype.text = function () {
      File.prototype.text = text;
      return Promise.reject(new DOMException('the file was moved', 'NotReadableError'));
    };
  });
  await page.locator('#preferences-import-file').setInputFiles(preferenceFile);
  await page.locator('#settings-status', { hasText: 'Preferences import failed: could not read prefs.json (the file was moved); choose the file again.' }).waitFor();
  assert.equal(await page.evaluate(() => settings.cellSize), 56);
  await page.locator('#preferences-import-file').setInputFiles(preferenceFile);
  await page.locator('#settings-status', { hasText: 'Preferences imported.' }).waitFor();
  assert.equal(await page.evaluate(() => settings.cellSize), 40);
  console.log('Preferences-only import/export UI leaves game history untouched; an unreadable file can be chosen again; an import whose save fails keeps its text');
  // An import whose save aborts keeps its text and saved draft for another
  // try, with the storage failure's reload button; after a reload the draft
  // is still there, and importing it again stores it and clears it.
  const storedSetting = (path) => page.evaluate((key) => new Promise((resolve, reject) => {
    const tx = db.transaction('userdata');
    const request = tx.objectStore('userdata').get(key);
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error);
  }), ['settings', ...path]);
  const importText = JSON.stringify({ cellSize: 36 });
  await page.locator('#preferences-import-text').fill(importText);
  assert.equal(await storedSetting(['drafts', 'preferencesImport']), importText, 'the typed draft is stored');
  await page.evaluate(() => {
    const original = db.transaction;
    db.transaction = function (stores, mode, ...rest) {
      const tx = original.call(this, stores, mode, ...rest);
      // persistSettingsEntries commits at once, so the abort takes its place.
      if (mode === 'readwrite') {
        db.transaction = original;
        tx.commit = () => tx.abort();
      }
      return tx;
    };
  });
  await page.locator('#preferences-import-form button').click();
  await page.locator('#settings-status', { hasText: 'settings save failed: transaction aborted' }).waitFor();
  assert.deepEqual(await page.evaluate(() => ({
    text: document.getElementById('preferences-import-text').value,
    draft: settings.drafts.preferencesImport,
    reload: document.querySelector('#settings-status button')?.textContent ?? null,
  })), { text: importText, draft: importText, reload: 'Reload the page' });
  assert.equal(await storedSetting(['drafts', 'preferencesImport']), importText, 'the draft stays stored');
  assert.notEqual(await storedSetting(['cellSize']), 36);
  assert.deepEqual(errors.splice(0).map((message) => /^settings save failed: transaction aborted/.test(message)), [true]);
  await reloadAfterFailedSave(page); await page.waitForFunction(() => settings !== null);
  assert.equal(await page.locator('#preferences-import-text').inputValue(), importText);
  await page.locator('#preferences-import-form button').click();
  await page.locator('#settings-status', { hasText: 'Preferences imported.' }).waitFor();
  assert.equal(await page.locator('#preferences-import-text').inputValue(), '');
  assert.equal(await storedSetting(['cellSize']), 36);
  assert.equal(await storedSetting(['drafts', 'preferencesImport']), '');
  // The next write's transaction stays open until releaseImportSave().
  const holdNextWrite = () => page.evaluate(() => {
    const original = db.transaction;
    db.transaction = function (stores, mode, ...rest) {
      const tx = original.call(this, stores, mode, ...rest);
      if (mode === 'readwrite') {
        db.transaction = original;
        // Requests in a chain keep the transaction from committing until
        // released; persistSettingsEntries' own commit would end the chain.
        let held = true;
        window.releaseImportSave = () => { held = false; };
        tx.commit = () => {};
        const store = tx.objectStore('userdata');
        const keep = () => { if (held) store.get('hold').onsuccess = keep; };
        keep();
      }
      return tx;
    };
  });
  // Text entered while an import's save is pending stays, draft included,
  // when that import commits.
  await holdNextWrite();
  const firstImport = JSON.stringify({ cellSize: 32 });
  const laterText = JSON.stringify({ cellSize: 48 });
  await page.evaluate((text) => {
    const input = document.getElementById('preferences-import-text');
    input.value = text;
    settingsStatus.hidden = true;
    settingsStatus.textContent = '';
    document.querySelector('#preferences-import-form button').click();
  }, firstImport);
  await page.locator('#preferences-import-text').fill(laterText);
  await page.evaluate(() => window.releaseImportSave());
  await page.locator('#settings-status', { hasText: 'Preferences imported.' }).waitFor();
  assert.equal(await page.locator('#preferences-import-text').inputValue(), laterText);
  assert.equal(await storedSetting(['cellSize']), 32);
  assert.equal(await storedSetting(['drafts', 'preferencesImport']), laterText);
  await page.locator('#preferences-import-text').fill('');
  assert.equal(await storedSetting(['drafts', 'preferencesImport']), '');
  // settingsStored, called while an import's save is in flight, also waits
  // for the save that import sends once stored, clearing its draft.
  await page.evaluate(() => { settingsStatus.hidden = true; settingsStatus.textContent = ''; });
  await page.locator('#preferences-import-text').fill(JSON.stringify({ cellSize: 48 }));
  await settingsStored(page);
  await page.evaluate(() => {
    // Holds the next two writes, each until releaseWrite[n]() (n = 1, 2).
    const original = db.transaction;
    window.heldWrites = 0;
    window.releaseWrite = {};
    db.transaction = function (stores, mode, ...rest) {
      const tx = original.call(this, stores, mode, ...rest);
      if (mode === 'readwrite') {
        const n = ++window.heldWrites;
        if (n === 2) db.transaction = original;
        let held = true;
        window.releaseWrite[n] = () => { held = false; };
        tx.commit = () => {};
        const store = tx.objectStore('userdata');
        const keep = () => { if (held) store.get('hold').onsuccess = keep; };
        keep();
      }
      return tx;
    };
  });
  await page.locator('#preferences-import-form button').click();
  await page.waitForFunction(() => window.heldWrites === 1);
  let allStored = false;
  const storing = settingsStored(page).then(() => { allStored = true; });
  await page.evaluate(() => window.releaseWrite[1]());
  await page.locator('#settings-status', { hasText: 'Preferences imported.' }).waitFor();
  assert.equal(await page.evaluate(() => window.heldWrites), 2, 'the stored import sends a save clearing its draft');
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 300)));
  assert.equal(allStored, false, 'settingsStored waits for the draft-clearing save');
  await page.evaluate(() => window.releaseWrite[2]());
  await storing;
  assert.equal(await storedSetting(['cellSize']), 48);
  assert.equal(await storedSetting(['drafts', 'preferencesImport']), '');
  // When that draft-clearing save fails at once, settingsStored reports the
  // unsaved change instead of waiting on (its own profile, since the page
  // stops at the failure).
  const failContext = await browser.newContext();
  const failPage = await failContext.newPage();
  const failErrors = [];
  failPage.on('pageerror', (error) => failErrors.push(error.message));
  await gotoStored(failPage, ORIGIN + 'settings.html');
  await failPage.waitForFunction(() => settings !== null);
  await failPage.locator('#preferences-import-text').fill(JSON.stringify({ cellSize: 48 }));
  await settingsStored(failPage);
  await failPage.evaluate(() => {
    // Holds the next write, the import's save, until releaseImportSave();
    // the write after it cannot open its transaction.
    const original = db.transaction;
    let writes = 0;
    db.transaction = function (stores, mode, ...rest) {
      if (mode !== 'readwrite') return original.call(this, stores, mode, ...rest);
      if (++writes === 2) {
        db.transaction = original;
        throw new DOMException('the disk is full', 'QuotaExceededError');
      }
      const tx = original.call(this, stores, mode, ...rest);
      let held = true;
      window.releaseImportSave = () => { held = false; };
      tx.commit = () => {};
      const store = tx.objectStore('userdata');
      const keep = () => { if (held) store.get('hold').onsuccess = keep; };
      keep();
      return tx;
    };
  });
  await failPage.locator('#preferences-import-form button').click();
  await failPage.waitForFunction(() => typeof window.releaseImportSave === 'function');
  const failedOutcome = settingsStored(failPage).then(() => 'stored', (error) => error.message);
  await failPage.evaluate(() => window.releaseImportSave());
  let stillWaiting;
  const outcome = await Promise.race([failedOutcome,
    new Promise((resolve) => { stillWaiting = setTimeout(() => resolve('still waiting after 5 s'), 5000); })]);
  clearTimeout(stillWaiting);
  assert.equal(outcome.split('\n')[0], `every settings change ${ORIGIN}settings.html sent is stored`,
    'settingsStored reports a draft-clearing save that failed at once');
  assert.deepEqual(failErrors, ['settings not saved: QuotaExceededError: the disk is full; reload this page']);
  await failContext.close();
  // A file import made while a text import's save is pending, which itself
  // sets the import draft, keeps that draft when the older import commits.
  await holdNextWrite();
  const textImport = JSON.stringify({ cellSize: 24 });
  await page.evaluate((text) => {
    document.getElementById('preferences-import-text').value = text;
    settingsStatus.hidden = true;
    settingsStatus.textContent = '';
    document.querySelector('#preferences-import-form button').click();
  }, textImport);
  const fileDrafts = await page.evaluate(() => ({ ...settings.drafts, preferencesImport: 'keep' }));
  await page.locator('#preferences-import-file').setInputFiles({ name: 'drafts.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ drafts: fileDrafts })) });
  await page.waitForFunction(() => settings.drafts.preferencesImport === 'keep');
  await page.evaluate(() => window.releaseImportSave());
  await page.locator('#settings-status', { hasText: 'Preferences imported.' }).waitFor();
  assert.equal(await storedSetting(['drafts', 'preferencesImport']), 'keep');
  assert.equal(await storedSetting(['cellSize']), 24);
  assert.equal(await page.locator('#preferences-import-text').inputValue(), textImport,
    'the older import, no longer the newest, clears nothing');
  await page.locator('#preferences-import-text').fill('');
  assert.equal(await storedSetting(['drafts', 'preferencesImport']), '');

  // An older file read that resolves after a newer text import must not
  // overwrite the newer import's settings or status.
  await page.evaluate(() => {
    const origText = File.prototype.text;
    window.pendingFileReads = [];
    File.prototype.text = function () {
      if (this.name === 'slow-a.json' || this.name === 'slow-b.json') {
        return new Promise((resolve, reject) => {
          window.pendingFileReads.push({ name: this.name, resolve, reject });
        });
      }
      return origText.call(this);
    };
    window.restoreFileText = () => { File.prototype.text = origText; };
  });
  await page.locator('#preferences-import-file').setInputFiles({ name: 'slow-a.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ cellSize: 20 })) });
  await page.waitForFunction(() => window.pendingFileReads.length === 1);
  await page.locator('#preferences-import-text').fill(JSON.stringify({ cellSize: 48 }));
  await page.locator('#preferences-import-form button').click();
  await page.locator('#settings-status', { hasText: 'Preferences imported.' }).waitFor();
  assert.equal(await storedSetting(['cellSize']), 48);
  await page.evaluate(() => {
    window.pendingFileReads.shift().resolve(JSON.stringify({ cellSize: 20 }));
    return Promise.resolve().then(() => Promise.resolve());
  });
  assert.equal(await page.evaluate(() => settings.cellSize), 48, 'older file import must not replace newer text import');
  assert.equal(await storedSetting(['cellSize']), 48);

  // Two pending file reads: the older rejection must not suppress or replace
  // the newer file read's error.
  await page.locator('#preferences-import-file').setInputFiles({ name: 'slow-a.json', mimeType: 'application/json',
    buffer: Buffer.from('{}') });
  await page.locator('#preferences-import-file').setInputFiles({ name: 'slow-b.json', mimeType: 'application/json',
    buffer: Buffer.from('{}') });
  await page.waitForFunction(() => window.pendingFileReads.length === 2);
  await page.evaluate(() => {
    window.pendingFileReads[0].reject(new Error('older failure'));
    window.pendingFileReads[1].reject(new Error('newer failure'));
    window.pendingFileReads.length = 0;
    window.restoreFileText();
  });
  await page.locator('#settings-status', { hasText: 'could not read slow-b.json (newer failure)' }).waitFor();
  console.log('Preferences file ownership blocks older resolutions and preserves newer file errors');

  await page.evaluate(() => new Promise((resolve, reject) => {
    const tx = db.transaction('userdata', 'readwrite');
    const store = tx.objectStore('userdata');
    // A profile from before tags moved into settings: no preferences at all.
    store.delete('settings');
    store.delete(settingsEntryKeys());
    store.put([{ name: 'legacy tag', active: true }], 'states');
    tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
  }));
  await reloadStored(page); await page.waitForFunction(() => settings !== null);
  assert.deepEqual(await page.evaluate(() => settings.playerStates), [{ name: 'legacy tag', active: true }]);
  const oldTags = await page.evaluate(() => new Promise((resolve) => {
    const r = db.transaction('userdata').objectStore('userdata').get('states'); r.onsuccess = () => resolve(r.result);
  }));
  assert.equal(oldTags, undefined);
  console.log('Existing player tags consolidated into preferences');
  // A profile saved before per-field entries: the single entry splits at
  // load into field entries and, for panels, member entries; a field or
  // member saved as its own entry since then stays, and a whole panels
  // entry splits too.
  await page.evaluate(() => new Promise((resolve, reject) => {
    const tx = db.transaction('userdata', 'readwrite');
    const store = tx.objectStore('userdata');
    store.delete(settingsEntryKeys());
    store.put({ cellSize: 40, coopStatus: 'private', panels: { states: true, dataFormat: true },
      drafts: { stateName: 'old draft', historyImport: '', preferencesImport: '' } }, 'settings');
    store.put(48, ['settings', 'cellSize']);
    store.put(false, ['settings', 'panels', 'dataFormat']);
    store.put({ stateName: 'newer draft' }, ['settings', 'drafts']);
    tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
  }));
  await reloadStored(page); await page.waitForFunction(() => settings !== null);
  assert.deepEqual(await page.evaluate(() => [settings.cellSize, settings.coopStatus, settings.panels.states,
    settings.panels.dataFormat, settings.drafts.stateName]), [48, 'private', true, false, 'newer draft']);
  const entries = await page.evaluate(() => new Promise((resolve) => {
    const tx = db.transaction('userdata');
    const store = tx.objectStore('userdata');
    const single = store.get('settings');
    const keys = store.getAllKeys(settingsEntryKeys());
    const values = store.getAll(settingsEntryKeys());
    tx.oncomplete = () => resolve([single.result, keys.result.map((key, i) => [key.slice(1).join('.'), values.result[i]])]);
  }));
  assert.equal(entries[0], undefined);
  const stored = Object.fromEntries(entries[1]);
  assert.deepEqual([stored.cellSize, stored.coopStatus, stored['panels.states'], stored['panels.dataFormat'],
    stored['drafts.stateName'], stored['drafts.historyImport']], [48, 'private', true, false, 'newer draft', undefined],
  'a whole drafts entry is newer than the single entry, which adds nothing to drafts');
  assert.equal(Object.hasOwn(stored, 'panels'), false, 'a field of independent members is stored member by member');
  assert.equal(Object.hasOwn(stored, 'drafts'), false, 'a whole entry of such a field is split');
  console.log('Single settings entry split into field and member entries');
  // Once another tab upgrades the database and closes this page's connection,
  // importing preferences or changing a switch reports the closed database with
  // a reload button instead of throwing raw InvalidStateError or mutating RAM.
  const closedErrors = [];
  const closedPage = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  closedPage.on('pageerror', (error) => closedErrors.push(error.message));
  await gotoStored(closedPage, ORIGIN + 'settings.html');
  await closedPage.waitForFunction(() => settings !== null);
  const beforeClosedCellSize = await closedPage.evaluate(() => settings.cellSize);
  await closedPage.evaluate(() => setTimeout(() => db.onversionchange()));
  await closedPage.waitForFunction(() => databaseClosedReason !== null);
  await closedPage.locator('#settings-status button', { hasText: 'Reload the page' }).waitFor();
  await closedPage.locator('#preferences-import-text').fill('{"cellSize": 24}');
  await closedPage.locator('#preferences-import-form button').click();
  await closedPage.locator('#settings-status', { hasText: 'preferences not imported: database changed in another tab; reload this page' }).waitFor();
  assert.equal(await closedPage.locator('#settings-status button', { hasText: 'Reload the page' }).count(), 1);
  assert.equal(await closedPage.evaluate(() => settings.cellSize), beforeClosedCellSize,
    'a closed-database preference import leaves RAM settings untouched');
  await closedPage.locator('[data-setting="guardianAngel"] input[type="checkbox"]').click();
  await closedPage.locator('#settings-status', { hasText: 'settings not saved: database changed in another tab; reload this page' }).waitFor();
  assert.equal(await closedPage.locator('#settings-status button', { hasText: 'Reload the page' }).count(), 1);
  // Typing into the import box saves its draft, which fails the same way.
  assert.deepEqual(closedErrors, [
    'database changed in another tab; reload this page',
    'settings not saved: database changed in another tab; reload this page',
    'preferences not imported: database changed in another tab; reload this page',
    'settings not saved: database changed in another tab; reload this page',
  ]);
  await closedPage.close();

  // Delayed preferences callbacks after database closure (file read rejection
  // and a save completing with no draft cleanup) must keep the reload notice.
  const closedRaceErrors = [];
  const closedRacePage = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  closedRacePage.on('pageerror', (error) => closedRaceErrors.push(error.message));
  await gotoStored(closedRacePage, ORIGIN + 'settings.html');
  await closedRacePage.waitForFunction(() => settings !== null);
  await closedRacePage.locator('#preferences-import-text').fill('');
  await closedRacePage.evaluate(() => {
    const origText = File.prototype.text;
    File.prototype.text = function () {
      return new Promise((resolve, reject) => { window.rejectClosedFile = () => reject(new Error('late disk error')); });
    };
    window.restoreClosedFileText = () => { File.prototype.text = origText; };
  });
  await closedRacePage.locator('#preferences-import-file').setInputFiles({ name: 'late.json', mimeType: 'application/json',
    buffer: Buffer.from('{}') });
  await closedRacePage.waitForFunction(() => typeof window.rejectClosedFile === 'function');
  await closedRacePage.evaluate(() => setTimeout(() => db.onversionchange()));
  await closedRacePage.waitForFunction(() => databaseClosedReason !== null);
  await closedRacePage.locator('#settings-status button', { hasText: 'Reload the page' }).waitFor();
  await closedRacePage.evaluate(() => {
    window.rejectClosedFile();
    window.restoreClosedFileText();
    return Promise.resolve().then(() => Promise.resolve());
  });
  assert.equal(await closedRacePage.locator('#settings-status button', { hasText: 'Reload the page' }).count(), 1,
    'delayed file rejection keeps the closed-database reload button');
  assert.match(await closedRacePage.locator('#settings-status').textContent(), /database changed in another tab; reload this page/);
  await closedRacePage.close();

  const closedCommitErrors = [];
  const closedCommitPage = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  closedCommitPage.on('pageerror', (error) => closedCommitErrors.push(error.message));
  await gotoStored(closedCommitPage, ORIGIN + 'settings.html');
  await closedCommitPage.waitForFunction(() => settings !== null);
  await closedCommitPage.locator('#preferences-import-text').fill('');
  await closedCommitPage.evaluate(() => {
    const original = db.transaction;
    window.closedCommitSettled = false;
    db.transaction = function (stores, mode, ...rest) {
      const tx = original.call(this, stores, mode, ...rest);
      if (mode === 'readwrite') {
        db.transaction = original;
        let held = true;
        window.releaseClosedCommit = () => { held = false; };
        tx.commit = () => {};
        tx.addEventListener('complete', () => { window.closedCommitSettled = true; });
        const store = tx.objectStore('userdata');
        const keep = () => { if (held) store.get('hold').onsuccess = keep; };
        keep();
      }
      return tx;
    };
  });
  await closedCommitPage.locator('#preferences-import-file').setInputFiles({ name: 'ok.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ cellSize: 56 })) });
  await closedCommitPage.waitForFunction(() => typeof window.releaseClosedCommit === 'function');
  await closedCommitPage.evaluate(() => setTimeout(() => db.onversionchange()));
  await closedCommitPage.waitForFunction(() => databaseClosedReason !== null);
  await closedCommitPage.locator('#settings-status button', { hasText: 'Reload the page' }).waitFor();
  await closedCommitPage.evaluate(() => window.releaseClosedCommit());
  await closedCommitPage.waitForFunction(() => window.closedCommitSettled === true);
  assert.equal(await closedCommitPage.locator('#settings-status button', { hasText: 'Reload the page' }).count(), 1,
    'import completion after database closure keeps the reload button');
  assert.match(await closedCommitPage.locator('#settings-status').textContent(), /database changed in another tab; reload this page/);
  assert.deepEqual(closedRaceErrors, ['database changed in another tab; reload this page']);
  assert.deepEqual(closedCommitErrors, ['database changed in another tab; reload this page']);
  await closedCommitPage.close();
  console.log('Closed database on Settings shows reload recovery on import, switch edits, and delayed callbacks');
  assert.deepEqual(errors, []);

  // A tab of an older build holds the database open, so the settings page's
  // upgrade waits and says why; once that tab closes the upgrade goes through
  // and the notice is gone.
  const blockedContext = await browser.newContext();
  const holder = await blockedContext.newPage();
  await gotoStored(holder, ORIGIN + 'tests/');
  await holder.evaluate(() => new Promise((resolve, reject) => {
    // Version 8 is the oldest database still upgraded (older ones are refused).
    const request = indexedDB.open('minesweeper-friendly', 8);
    request.onupgradeneeded = () => {
      const held = request.result;
      held.createObjectStore('traces', { keyPath: 'endedAt' })
        .createIndex('boardsByModeAndSize', ['mode', 'finalBoard.cells.length']);
      held.createObjectStore('userdata');
      held.createObjectStore('records');
      held.createObjectStore('selfChecks', { keyPath: 'startedAt' });
      held.createObjectStore('playSpans', { keyPath: 'startedAt' });
    };
    request.onsuccess = () => { window.heldDb = request.result; resolve(); };
    request.onerror = () => reject(request.error);
  }));
  const blockedErrors = [];
  const blockedPage = await blockedContext.newPage();
  blockedPage.on('pageerror', (e) => blockedErrors.push(e.message));
  await gotoStored(blockedPage, ORIGIN + 'settings.html');
  const blockedText = 'database update blocked; close the other tabs of this site and reload this page';
  await blockedPage.locator('#settings-status', { hasText: blockedText }).waitFor();
  await holder.close();
  await blockedPage.waitForFunction(() => settings !== null);
  assert.equal(await blockedPage.locator('#settings-status').isHidden(), true);
  assert.equal(await blockedPage.locator('#settings-status').innerText(), '');
  assert.equal(await blockedPage.locator('.page-errors').isHidden(), true, 'the error bar drops the blocked line');
  assert.deepEqual(blockedErrors, [blockedText]);
  await blockedContext.close();
  console.log('Settings page: a blocked upgrade that goes through clears its notice');

  // Once the browser has begun closing the connection (site data cleared),
  // the spec makes creating a transaction throw until the close event
  // arrives (Chromium still opens one there). A save then fails through the
  // settings page's own report and keeps its setting marked unsaved. The
  // page's own db.close() stands in: it leaves databaseClosedReason unset.
  const closingContext = await browser.newContext();
  const closingPage = await closingContext.newPage();
  const closingErrors = [];
  closingPage.on('pageerror', (e) => closingErrors.push(e.message));
  await gotoStored(closingPage, ORIGIN + 'settings.html');
  await closingPage.waitForFunction(() => settings !== null);
  await closingPage.evaluate(() => db.close());
  await closingPage.locator('[data-setting="guardianAngel"] input[type="checkbox"]').click();
  await closingPage.locator('#settings-status', { hasText: 'settings not saved: InvalidStateError' }).waitFor();
  assert.equal(await closingPage.locator('#settings-status button', { hasText: 'Reload the page' }).count(), 1);
  assert.equal(await closingPage.evaluate(() => settingsUnsaved.has(JSON.stringify(['guardianAngel']))), true,
    'the save that could not open stays marked unsaved');
  assert.equal(closingErrors.length, 1, closingErrors.join(' | '));
  assert.match(closingErrors[0], /^settings not saved: InvalidStateError: .+; reload this page$/);
  await closingContext.close();
  assert.deepEqual(refused, [], 'no request left the test origin');
  console.log('Settings page: a save that cannot open its transaction keeps its setting unsaved');
 } finally {await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
