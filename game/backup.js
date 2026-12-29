'use strict';

// History backup: export and import of history and traces, and the
// data-format reference card.

//-------BACKUP (export / import of the play history)-------

const importPanel = document.getElementById('import-panel');
const importButton = document.getElementById('import-btn');
const importText = document.getElementById('import-text');
const importFileInput = document.getElementById('import-file-input');
const exportFileLink = document.getElementById('export-file');

// The import and data-format panels open under the row; each opener holds
// the pressed look while its panel is open.
function showBackupPanel(panel, opener, open) {
  panel.hidden = !open;
  opener.setAttribute('aria-expanded', String(open));
}

document.getElementById('export-btn').addEventListener('click', async () => {
  if (history === null) {
    backupStatus.textContent = 'loading history\u2026';
    await ensureHistoryReady();
  }
  const games = cleanTransferredHistory(history);
  const json = JSON.stringify(games.history);
  const cleanup = [];
  if (games.skippedRecords > 0) cleanup.push('omitted ' + games.skippedRecords + ' malformed games');
  if (games.unjudgedRecords > 0) cleanup.push('omitted ' + games.unjudgedRecords + ' games not yet judged');
  if (games.skippedLists > 0) cleanup.push('omitted ' + games.skippedLists + ' malformed lists');
  if (games.repairedFields > 0) {
    cleanup.push('discarded ' + games.repairedFields
      + ' invalid fields');
  }
  const status = 'export copied to clipboard (' + games.gameCount + ' games)'
    + (cleanup.length > 0 ? '; ' + cleanup.join(', ') : '');
  if (exportFileLink.href) URL.revokeObjectURL(exportFileLink.href);
  exportFileLink.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  exportFileLink.download = 'minesweeper-friendly-history-' + new Date().toISOString().slice(0, 10) + '.json';
  exportFileLink.hidden = false;
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    navigator.clipboard.writeText(json).then(
      () => { backupStatus.textContent = status; },
      (err) => { backupStatus.textContent = 'clipboard copy failed: ' + err.message; },
    );
  } else {
    backupStatus.textContent = 'export ready to download (' + games.gameCount + ' games'
      + (cleanup.length > 0 ? '; ' + cleanup.join(', ') : '') + ')';
  }
});

// Traces export as a JSON array of per-game trace objects (typed arrays
// converted back to plain arrays), download-only — traces are far too
// large for the clipboard. Consumed by the offline analysis pipelines
// (see analysis/ and docs/implementation/offline-analysis.md). A trace whose
// game's evaluation is still pending, in the moment after its game ends, is
// not exported: its decisions are not judged yet.
const exportTracesLink = document.getElementById('export-traces-file');

document.getElementById('export-traces-btn').addEventListener('click', () => {
  const tx = storageTransaction('trace export failed', TRACE_STORE);
  const request = tx.objectStore(TRACE_STORE).getAll();
  tx.onabort = () => storageFailure('trace export failed: ' + transactionAbortError(tx));
  tx.oncomplete = () => {
    const games = request.result.filter((s) => s.evaluationPending !== true)
      .map((s) => Object.fromEntries(Object.entries(s).map(([field, value]) =>
      [field, ArrayBuffer.isView(value) ? Array.from(value) : value])));
    const json = JSON.stringify(games);
    if (exportTracesLink.href) URL.revokeObjectURL(exportTracesLink.href);
    exportTracesLink.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    exportTracesLink.download = 'minesweeper-friendly-traces-' + new Date().toISOString().slice(0, 10) + '.json';
    exportTracesLink.hidden = false;
    backupStatus.textContent = games.length + ' traces ready (' + (json.length / 1048576).toFixed(1) + ' MB)';
  };
});

// Merges an exported history into the stored one. endedAt identifies a
// record within a mode (one player cannot finish two games of the same mode
// in the same millisecond), so re-importing the same blob is a no-op. The
// reserved "settings" key in older combined exports is ignored; importing
// game history never changes personal preferences. Malformed optional fields are discarded and malformed
// records or lists are skipped, so one damaged item never prevents the rest
// of a backup from being recovered.
let historyImportsStarted = 0;

function importHistory(text, importNumber = undefined) {
  if (importNumber !== undefined && importNumber !== historyImportsStarted) return;
  requireOpenDatabase('games not imported');
  if (importNumber === undefined) importNumber = ++historyImportsStarted;
  if (history === null) {
    backupStatus.textContent = 'loading history\u2026';
    ensureHistoryReady().then(() => {
      if (importNumber !== historyImportsStarted || databaseClosedReason !== null) return;
      importHistory(text, importNumber);
    });
    return;
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    backupStatus.textContent = 'import failed: ' + err.message;
    return;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    backupStatus.textContent = 'import failed: the export is not an object';
    return;
  }
  const transfer = cleanTransferredHistory(parsed);
  const incoming = [];
  let dups = 0;
  for (const [mode, list] of Object.entries(transfer.history)) {
    const seen = new Set((history[mode] || []).map((r) => r.endedAt));
    for (const r of list) {
      if (seen.has(r.endedAt)) {
        dups += 1;
        continue;
      }
      seen.add(r.endedAt);
      incoming.push([mode, r]);
    }
  }
  backupStatus.textContent = 'importing ' + incoming.length + ' games...';
  // History takes what storage holds once the import is stored: a game
  // another tab saved meanwhile stays as that tab saved it. Only the newest
  // import updates #backup-status, clears the box or draft (each only while
  // it still holds the imported text), and closes the import panel when no
  // newer or unrelated draft sits in the box.
  addGameRecords(incoming, (added, kept) => {
    // Another import may have added the same games to history meanwhile.
    const held = new Map();
    for (const [mode, r] of [...added, ...kept]) {
      if (!(mode in history)) history[mode] = [];
      if (!held.has(mode)) held.set(mode, new Set(history[mode].map((record) => record.endedAt)));
      if (held.get(mode).has(r.endedAt)) continue;
      held.get(mode).add(r.endedAt);
      history[mode].push(r);
    }
    // Merged-in records restore the chronological-order invariant.
    for (const mode of new Set(incoming.map(([mode]) => mode))) history[mode].sort((a, b) => a.endedAt - b.endedAt);
    requestArchiveSync();
    if (importNumber !== historyImportsStarted || databaseClosedReason !== null) return;
    const skipped = [];
    if (transfer.skippedRecords > 0) skipped.push(transfer.skippedRecords + ' malformed games');
    if (transfer.unjudgedRecords > 0) {
      skipped.push(transfer.unjudgedRecords + ' games saved before they were judged (no replay came with them)');
    }
    if (transfer.retiredRecords > 0) {
      skipped.push(transfer.retiredRecords + ' games from a backup made before 2026-11-23 (field names this version no longer converts)');
    }
    if (transfer.skippedLists > 0) skipped.push(transfer.skippedLists + ' malformed lists');
    if (transfer.repairedFields > 0) {
      skipped.push(transfer.repairedFields + ' invalid fields');
    }
    const clearBox = importText.value === text;
    if (settings.drafts.historyImport === text) {
      rememberPreference('drafts', { ...settings.drafts, historyImport: '' });
    }
    if (clearBox) importText.value = '';
    if (importText.value === '') {
      rememberPanel('importHistory', false);
      showBackupPanel(importPanel, importButton, false);
    }
    backupStatus.textContent = 'imported ' + added.length + ' new games, skipped ' + (dups + kept.length) + ' duplicates'
      + (skipped.length > 0 ? ', ' + skipped.join(', ') : '');
  });
}

importButton.addEventListener('click', () => {
  showBackupPanel(importPanel, importButton, importPanel.hidden);
  rememberPanel('importHistory', !importPanel.hidden);
});

document.getElementById('import-apply').addEventListener('click', () => importHistory(importText.value));

document.getElementById('import-open').addEventListener('click', () => importFileInput.click());

importFileInput.addEventListener('change', () => {
  const file = importFileInput.files[0];
  importFileInput.value = '';
  if (file === undefined) return;
  requireOpenDatabase('games not imported');
  const importNumber = ++historyImportsStarted;
  file.text().then(
    (text) => importHistory(text, importNumber),
    (error) => {
      if (importNumber !== historyImportsStarted || databaseClosedReason !== null) return;
      backupStatus.textContent = 'import failed: could not read ' + file.name + ' (' + error.message
        + '); choose the file again';
    },
  );
});

//-------ARCHIVE CHIP (paused or failing archive folder, see archive.js)-------

// Quiet while the archive keeps up. A paused, failing or waiting archive
// shows in the top-right cluster. The archive line beside the backup
// controls, which nothing else writes, holds a failure until a sync succeeds
// (through a retry, waits included) and a sync waiting on saved data that
// another tab holds, with what lets it go on.
const archiveChip = document.getElementById('archive-chip');
const archiveLine = document.getElementById('archive-status');
let archiveFailureText = null;

function renderArchiveChip() {
  const status = archiveState.status;
  const waiting = status === 'syncing' && archiveState.waitingForOpen;
  if (status === 'error') archiveFailureText = archiveStatusText();
  else if (status !== 'syncing') archiveFailureText = null;
  const line = [archiveFailureText, waiting ? archiveStatusText() : null].filter((text) => text !== null);
  archiveLine.hidden = line.length === 0;
  archiveLine.textContent = line.join(' ');
  archiveChip.hidden = status !== 'needs-permission' && status !== 'error' && !waiting;
  if (archiveChip.hidden) return;
  archiveChip.textContent = status === 'error' ? 'archive failed' : waiting ? 'archive waiting' : 'archive paused';
  archiveChip.title = archiveStatusText() + (status === 'error' ? ' Click to try again.'
    : waiting ? ' Click to see this below the board.' : ' Click to allow writing.');
}

archiveChip.addEventListener('click', () => {
  if (archiveState.status === 'needs-permission') resumeArchive();
  else if (archiveState.status === 'syncing') archiveLine.scrollIntoView({ block: 'center' });
  else retryArchive();
});

const formatPanel = document.getElementById('format-panel');
const formatButton = document.getElementById('format-btn');

formatButton.addEventListener('click', () => {
  showBackupPanel(formatPanel, formatButton, formatPanel.hidden);
  rememberPanel('dataFormat', !formatPanel.hidden);
});

//-------DATA FORMAT CARD (the record and preference schemas as a reference)-------

// The data-format reference card, generated from both schemas and
// DIFFICULTIES so it always matches what the code writes and accepts.
function buildFormatPanel() {
  const block = (headingText) => {
    const div = document.createElement('div');
    div.className = 'format-block';
    const heading = document.createElement('h4');
    heading.textContent = headingText;
    div.appendChild(heading);
    formatPanel.appendChild(div);
    return div;
  };

  const exportBlock = block('the whole export');
  const beginnerKey = modeKeyOf(DIFFICULTIES.beginner, 'standard');
  const intermediateKey = modeKeyOf(DIFFICULTIES.intermediate, 'standard');
  const keyColumn = (key) => ('"' + key + '":').padEnd(intermediateKey.length + 4);
  const pre = document.createElement('pre');
  pre.textContent = '{\n  ' + keyColumn(beginnerKey) + '[ \u2026one record per finished game\u2026 ],\n  '
    + keyColumn(intermediateKey) + '[ \u2026 ]\n}';
  const namedModes = Object.entries(DIFFICULTIES)
    .map(([name, d]) => boardKeyOf(d) + ' = ' + difficultyDisplayName(name))
    .join(', ');
  const exportNote = document.createElement('p');
  exportNote.textContent = 'One list per board and play mode, keyed by width\u00d7height/mines@mode ('
    + namedModes + '; modes: ' + RECORD_PLAY_MODES.map((m) => m.id).join(', ')
    + '). Keys without @ are Standard. Records sit in play order, wins and losses alike. '
    + 'Personal preferences have separate export and import controls on the Settings page.';
  exportBlock.append(pre, exportNote);

  const settingsBlock = block('separate preferences file: field, default, meaning');
  settingsBlock.classList.add('settings-format-block');
  const settingsTable = document.createElement('table');
  for (const setting of SETTINGS_SCHEMA) {
    const row = document.createElement('tr');
    for (const text of [setting.field, JSON.stringify(setting.default, null, 2), setting.describe]) {
      const cell = document.createElement('td');
      cell.textContent = text;
      row.appendChild(cell);
    }
    settingsTable.appendChild(row);
  }
  settingsBlock.appendChild(settingsTable);

  const recordBlock = block('each game record');
  const table = document.createElement('table');
  const storedFields = GAME_RECORD_SCHEMA.filter((field) => !field.legacy);
  for (const f of storedFields) {
    const row = document.createElement('tr');
    for (const text of [f.field, f.example, f.describe]) {
      const cell = document.createElement('td');
      cell.textContent = text;
      row.appendChild(cell);
    }
    table.appendChild(row);
  }
  const recordNote = document.createElement('p');
  recordNote.textContent = 'Only these ' + storedFields.length + ' measurements are stored. '
    + 'Everything else on the win screen (3BV/s, clicks over 3BV, efficiency, board-changing click share, '
    + 'IOS, mouse speed, path per click, path per 3BV, every rank and chart) is '
    + 'recomputed from them at display time.';
  const statisticsNote = document.createElement('p');
  statisticsNote.textContent = 'On minesweeper-friendly.fuseki.net, play statistics \u2014 a random player '
    + 'number, active time, and game results such as level, time and 3BV/s \u2014 are recorded on the '
    + 'site\u2019s server.';
  recordBlock.append(table, recordNote, statisticsNote);
}
