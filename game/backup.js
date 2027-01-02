'use strict';

// History backup: export and import of history and traces, and the
// data-format reference card.

//-------BACKUP (export / import of the play history)-------

const importPanel = document.getElementById('import-panel');
const importButton = document.getElementById('import-btn');
const importText = document.getElementById('import-text');
const importFileInput = document.getElementById('import-file-input');
const exportFileLink = document.getElementById('export-file');
const exportRecentLink = document.getElementById('export-recent-file');

const RECENT_TRACE_READ_BATCH = 20;
const RECENT_IMPORT_BATCH = 25;
const STORAGE_ABORTED = Symbol('storageAborted');

function formatByteSize(bytes) {
  if (bytes >= 1048576) return (bytes / 1048576).toFixed(1) + ' MB';
  if (bytes >= 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return bytes + ' B';
}

function runStoragePromise(start) {
  return new Promise((resolve, reject) => {
    start(resolve, () => reject(STORAGE_ABORTED));
  });
}

// The import and data-format panels open under the row; each opener holds
// the pressed look while its panel is open.
function showBackupPanel(panel, opener, open) {
  panel.hidden = !open;
  opener.setAttribute('aria-expanded', String(open));
}

// Streams the last 30 days of judged game records, raw input traces, play
// spans, and replay calibration ratings as gzip-compressed JSON Lines so a
// month of full traces transfers cleanly between hosts without building a
// single giant JSON string in RAM.
let recentExportsStarted = 0;

async function exportRecentGames() {
  requireOpenDatabase('recent games not exported');
  const exportNumber = ++recentExportsStarted;
  const stillCurrent = () => exportNumber === recentExportsStarted && databaseClosedReason === null;
  if (history === null) {
    backupStatus.textContent = 'loading history\u2026';
    await ensureHistoryReady();
    if (!stillCurrent()) return;
  }
  const exportedAt = Date.now();
  const sinceMs = recentGamesCutoffMs(exportedAt);
  const recentHistory = cleanTransferredHistory(filterRecentHistory(history, sinceMs));
  const recordEntries = [];
  const traceEndedAts = [];
  const seenTraceEndedAts = new Set();
  for (const [mode, list] of Object.entries(recentHistory.history)) {
    for (const record of list) {
      recordEntries.push([mode, record]);
      if (!seenTraceEndedAts.has(record.endedAt)) {
        seenTraceEndedAts.add(record.endedAt);
        traceEndedAts.push(record.endedAt);
      }
    }
  }
  traceEndedAts.sort((a, b) => a - b);

  backupStatus.textContent = 'exporting recent games\u2026';
  let loadedSpans;
  let loadedFeedback;
  try {
    ({ spans: loadedSpans, feedback: loadedFeedback } = await runStoragePromise((resolve, onAborted) => {
      readRecentExportContext(sinceMs, (spans, feedback) => resolve({ spans, feedback }), onAborted);
    }));
  } catch (error) {
    if (error === STORAGE_ABORTED) return;
    throw error;
  }
  if (!stillCurrent()) return;

  const exportedSpans = loadedSpans
    .filter((span) => !(span.endedAt === null && playSpanLive(span, exportedAt)))
    .map((span) => cleanTransferredPlaySpan(span))
    .filter((span) => span !== null);
  const exportedFeedback = loadedFeedback && loadedFeedback.entries
    ? Object.values(loadedFeedback.entries)
        .filter((entry) => entry && typeof entry.endedAt === 'number' && entry.endedAt >= sinceMs)
        .map((entry) => cleanTransferredFeedbackEntry(entry))
        .filter((entry) => entry !== null)
        .sort((a, b) => a.endedAt - b.endedAt || a.stepIndex - b.stepIndex)
    : [];

  const compressor = new CompressionStream('gzip');
  const blobPromise = new Response(compressor.readable).blob();
  const writer = compressor.writable.getWriter();
  const encoder = new TextEncoder();
  const writeLine = (value) => writer.write(encoder.encode(JSON.stringify(value) + '\n'));
  const abortStream = () => {
    writer.abort().catch(() => {});
    blobPromise.catch(() => {});
  };

  let exportedTraces = 0;
  try {
    await writeLine(recentGamesHeader(exportedAt, sinceMs));
    for (let i = 0; i < recordEntries.length; i++) {
      const [mode, record] = recordEntries[i];
      await writeLine({ type: 'record', mode, record });
      if ((i + 1) % 100 === 0) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (!stillCurrent()) {
          abortStream();
          return;
        }
      }
    }
    for (const span of exportedSpans) {
      await writeLine({ type: 'playSpan', span });
    }
    for (const entry of exportedFeedback) {
      await writeLine({ type: 'feedback', entry });
    }
    for (let i = 0; i < traceEndedAts.length; i += RECENT_TRACE_READ_BATCH) {
      if (!stillCurrent()) {
        abortStream();
        return;
      }
      const batch = traceEndedAts.slice(i, i + RECENT_TRACE_READ_BATCH);
      const traces = await runStoragePromise((resolve, onAborted) => {
        readStoredTracesBatch(batch, resolve, onAborted);
      });
      if (!stillCurrent()) {
        abortStream();
        return;
      }
      for (const stored of traces) {
        if (stored === undefined || stored.evaluationPending === true) continue;
        if (retiredTraceFieldsIn(stored).length > 0) continue;
        await writeLine({ type: 'trace', trace: serializeTraceForTransfer(stored) });
        exportedTraces++;
      }
      if (traceEndedAts.length > RECENT_TRACE_READ_BATCH) {
        backupStatus.textContent = 'exporting recent games: '
          + Math.min(i + batch.length, traceEndedAts.length) + ' of ' + traceEndedAts.length + ' traces\u2026';
      }
    }
    await writer.close();
  } catch (error) {
    abortStream();
    if (error === STORAGE_ABORTED) return;
    if (stillCurrent()) backupStatus.textContent = 'recent games export failed: ' + error.message;
    return;
  }

  const rawBlob = await blobPromise;
  if (!stillCurrent()) return;
  const blob = new Blob([rawBlob], { type: 'application/gzip' });
  if (exportRecentLink.href) URL.revokeObjectURL(exportRecentLink.href);
  exportRecentLink.href = URL.createObjectURL(blob);
  exportRecentLink.download = 'minesweeper-friendly-recent-games-' + new Date(exportedAt).toISOString().slice(0, 10) + '.jsonl.gz';
  exportRecentLink.hidden = false;
  exportRecentLink.click();

  const parts = [
    recordEntries.length + (recordEntries.length === 1 ? ' game' : ' games'),
    exportedTraces + (exportedTraces === 1 ? ' trace' : ' traces'),
  ];
  if (exportedSpans.length > 0) {
    parts.push(exportedSpans.length + (exportedSpans.length === 1 ? ' play span' : ' play spans'));
  }
  if (exportedFeedback.length > 0) {
    parts.push(exportedFeedback.length + (exportedFeedback.length === 1 ? ' replay rating' : ' replay ratings'));
  }
  const cleanup = [];
  if (recentHistory.skippedRecords > 0) cleanup.push('omitted ' + recentHistory.skippedRecords + ' malformed games');
  if (recentHistory.unjudgedRecords > 0) cleanup.push('omitted ' + recentHistory.unjudgedRecords + ' games not yet judged');
  if (recentHistory.repairedFields > 0) cleanup.push('discarded ' + recentHistory.repairedFields + ' invalid fields');
  backupStatus.textContent = 'recent games ready (last ' + RECENT_GAMES_WINDOW_DAYS + ' days: '
    + parts.join(', ') + '; ' + formatByteSize(blob.size)
    + (cleanup.length > 0 ? '; ' + cleanup.join(', ') : '') + ')';
}

document.getElementById('export-recent-btn').addEventListener('click', () => {
  requireOpenDatabase('recent games not exported');
  exportRecentGames();
});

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
      .map((s) => serializeTraceForTransfer(s));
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

function mergeImportedRecordsIntoRam(added, kept) {
  const held = new Map();
  const touchedModes = new Set();
  for (const [mode, r] of [...added, ...kept]) {
    if (!(mode in history)) history[mode] = [];
    if (!held.has(mode)) held.set(mode, new Set(history[mode].map((record) => record.endedAt)));
    if (held.get(mode).has(r.endedAt)) continue;
    held.get(mode).add(r.endedAt);
    history[mode].push(r);
    touchedModes.add(mode);
  }
  for (const mode of touchedModes) history[mode].sort((a, b) => a.endedAt - b.endedAt);
}

function mergeImportedSpansIntoRam(added, kept) {
  const todayStart = playDayStart(Date.now());
  for (const span of [...added, ...kept]) {
    if (playSpanFurtherOn(playSpans.get(span.id), span)) playSpans.set(span.id, span);
  }
  for (const span of added) {
    if (span.startedAt >= todayStart) playLimitsChannel.postMessage({ span });
  }
}

function finishImportUi(clearSourceText) {
  if (clearSourceText !== null) {
    const clearBox = importText.value === clearSourceText;
    if (settings.drafts.historyImport === clearSourceText) {
      rememberPreference('drafts', { ...settings.drafts, historyImport: '' });
    }
    if (clearBox) importText.value = '';
  }
  if (importText.value === '') {
    rememberPanel('importHistory', false);
    showBackupPanel(importPanel, importButton, false);
  }
}

async function* linesFromTextStream(textStream) {
  const reader = textStream.getReader();
  let buffer = '';
  let finished = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      let newline = buffer.indexOf('\n');
      while (newline !== -1) {
        const line = buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        if (line.length > 0) yield line;
        newline = buffer.indexOf('\n');
      }
    }
    finished = true;
    const tail = buffer.replace(/\r$/, '');
    if (tail.length > 0) yield tail;
  } finally {
    if (!finished) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function importRecentGames(lineSource, importNumber, clearSourceText = null) {
  const stillCurrent = () => importNumber === historyImportsStarted && databaseClosedReason === null;
  if (!stillCurrent()) return;
  if (history === null) {
    backupStatus.textContent = 'loading history\u2026';
    await ensureHistoryReady();
    if (!stillCurrent()) return;
  }

  const counts = {
    addedRecords: 0, dupRecords: 0, skippedRecords: 0, unjudgedRecords: 0, retiredRecords: 0, repairedFields: 0,
    addedTraces: 0, dupTraces: 0, skippedTraces: 0, unjudgedTraces: 0, retiredTraces: 0,
    addedSpans: 0, dupSpans: 0, skippedSpans: 0,
    addedFeedback: 0, dupFeedback: 0, skippedFeedback: 0,
    malformedLines: 0, unknownLines: 0,
  };
  const seenRecordsByMode = new Map();
  const seenTraceEndedAts = new Set();
  const seenSpanById = new Map();
  let recordBatch = [];
  let traceBatch = [];
  let spanBatchMap = new Map();
  const feedbackEntries = [];

  const flushBatch = async () => {
    const records = recordBatch;
    const traces = traceBatch;
    const spans = [...spanBatchMap.values()];
    if (records.length === 0 && traces.length === 0 && spans.length === 0) return;
    recordBatch = [];
    traceBatch = [];
    spanBatchMap = new Map();
    const result = await runStoragePromise((resolve, onAborted) => {
      importRecentBatch(records, traces, spans, playSpanFurtherOn, resolve, onAborted);
    });
    counts.addedRecords += result.addedRecords.length;
    counts.dupRecords += result.keptRecords.length;
    counts.addedTraces += result.addedTraces.length;
    counts.dupTraces += result.keptTraces.length;
    counts.addedSpans += result.addedSpans.length;
    counts.dupSpans += result.keptSpans.length;
    mergeImportedRecordsIntoRam(result.addedRecords, result.keptRecords);
    mergeImportedSpansIntoRam(result.addedSpans, result.keptSpans);
    if (stillCurrent()) {
      backupStatus.textContent = 'importing recent games: '
        + counts.addedRecords + ' games, ' + counts.addedTraces + ' traces\u2026';
    }
  };

  let sawHeader = false;
  try {
    for await (const line of lineSource) {
      if (!stillCurrent()) return;
      if (!sawHeader) {
        sawHeader = true;
        let header;
        try {
          header = JSON.parse(line);
        } catch (err) {
          if (stillCurrent()) backupStatus.textContent = 'import failed: ' + err.message;
          return;
        }
        const check = validateRecentGamesHeader(header);
        if (!check.ok) {
          if (stillCurrent()) backupStatus.textContent = 'import failed: ' + check.error;
          return;
        }
        backupStatus.textContent = 'importing recent games\u2026';
        continue;
      }
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        counts.malformedLines++;
        continue;
      }
      const item = cleanTransferredRecentLine(parsed);
      if (item.kind === 'record') {
        if (item.unjudged) counts.unjudgedRecords++;
        else if (item.retired) counts.retiredRecords++;
        else if (item.record === null) counts.skippedRecords++;
        else {
          counts.repairedFields += item.repairedFields;
          if (!seenRecordsByMode.has(item.mode)) {
            seenRecordsByMode.set(item.mode, new Set((history[item.mode] || []).map((r) => r.endedAt)));
          }
          const seen = seenRecordsByMode.get(item.mode);
          if (seen.has(item.record.endedAt)) counts.dupRecords++;
          else {
            seen.add(item.record.endedAt);
            recordBatch.push([item.mode, item.record]);
          }
        }
      } else if (item.kind === 'trace') {
        if (item.unjudged) counts.unjudgedTraces++;
        else if (item.retired) counts.retiredTraces++;
        else if (item.trace === null) counts.skippedTraces++;
        else if (seenTraceEndedAts.has(item.trace.endedAt)) counts.dupTraces++;
        else {
          seenTraceEndedAts.add(item.trace.endedAt);
          traceBatch.push(item.trace);
        }
      } else if (item.kind === 'playSpan') {
        if (item.span === null) counts.skippedSpans++;
        else {
          const prev = seenSpanById.get(item.span.id);
          if (prev !== undefined && !playSpanFurtherOn(prev, item.span)) {
            counts.dupSpans++;
          } else {
            if (prev !== undefined) counts.dupSpans++;
            seenSpanById.set(item.span.id, item.span);
            spanBatchMap.set(item.span.id, item.span);
          }
        }
      } else if (item.kind === 'feedback') {
        if (item.entry === null) counts.skippedFeedback++;
        else feedbackEntries.push(item.entry);
      } else if (item.kind === 'unknown') {
        counts.unknownLines++;
      } else {
        counts.malformedLines++;
      }
      if (recordBatch.length + traceBatch.length + spanBatchMap.size >= RECENT_IMPORT_BATCH) {
        await flushBatch();
        if (!stillCurrent()) return;
      }
    }
    if (!sawHeader) {
      if (stillCurrent()) backupStatus.textContent = 'import failed: file is empty';
      return;
    }
    await flushBatch();
    if (!stillCurrent()) return;
    if (feedbackEntries.length > 0) {
      let feedbackResult = { added: 0, skipped: 0 };
      const storedFeedback = await runStoragePromise((resolve, onFailed) => {
        updateUserdata('mentationFeedback', (stored) => {
          feedbackResult = mentationFeedbackWithMissing(stored, feedbackEntries);
          return feedbackResult.value;
        }, resolve, onFailed);
      });
      if (storedFeedback !== undefined) replayFeedback = storedFeedback;
      counts.addedFeedback += feedbackResult.added;
      counts.dupFeedback += feedbackResult.skipped;
    }
  } catch (error) {
    if (error === STORAGE_ABORTED) return;
    if (counts.addedSpans > 0) renderPlayLimits();
    if (counts.addedRecords > 0 || counts.addedTraces > 0) requestArchiveSync();
    if (stillCurrent()) {
      const partial = counts.addedRecords > 0 || counts.addedTraces > 0 || counts.addedSpans > 0
        ? ' (already imported ' + counts.addedRecords + ' games, ' + counts.addedTraces + ' traces)'
        : '';
      backupStatus.textContent = 'import failed: ' + error.message + partial;
    }
    return;
  }

  if (counts.addedSpans > 0) renderPlayLimits();
  if (counts.addedRecords > 0 || counts.addedTraces > 0) requestArchiveSync();
  if (!stillCurrent()) return;
  finishImportUi(clearSourceText);

  const added = [
    counts.addedRecords + ' new ' + (counts.addedRecords === 1 ? 'game' : 'games'),
    counts.addedTraces + ' ' + (counts.addedTraces === 1 ? 'trace' : 'traces'),
  ];
  if (counts.addedSpans > 0) {
    added.push(counts.addedSpans + ' ' + (counts.addedSpans === 1 ? 'play span' : 'play spans'));
  }
  if (counts.addedFeedback > 0) {
    added.push(counts.addedFeedback + ' ' + (counts.addedFeedback === 1 ? 'replay rating' : 'replay ratings'));
  }
  const skipped = [];
  if (counts.dupRecords > 0) skipped.push(counts.dupRecords + ' duplicate ' + (counts.dupRecords === 1 ? 'game' : 'games'));
  if (counts.dupTraces > 0) skipped.push(counts.dupTraces + ' duplicate ' + (counts.dupTraces === 1 ? 'trace' : 'traces'));
  if (counts.dupSpans > 0) skipped.push(counts.dupSpans + ' duplicate ' + (counts.dupSpans === 1 ? 'play span' : 'play spans'));
  if (counts.dupFeedback > 0) skipped.push(counts.dupFeedback + ' duplicate ' + (counts.dupFeedback === 1 ? 'replay rating' : 'replay ratings'));
  if (counts.skippedRecords > 0) skipped.push(counts.skippedRecords + ' malformed games');
  if (counts.unjudgedRecords > 0) skipped.push(counts.unjudgedRecords + ' unjudged games');
  if (counts.retiredRecords > 0) skipped.push(counts.retiredRecords + ' pre-2026-11-23 games');
  if (counts.repairedFields > 0) skipped.push(counts.repairedFields + ' invalid fields');
  if (counts.skippedTraces > 0) skipped.push(counts.skippedTraces + ' malformed traces');
  if (counts.unjudgedTraces > 0) skipped.push(counts.unjudgedTraces + ' unjudged traces');
  if (counts.retiredTraces > 0) skipped.push(counts.retiredTraces + ' pre-2026-11-23 traces');
  if (counts.skippedSpans > 0) skipped.push(counts.skippedSpans + ' malformed play spans');
  if (counts.skippedFeedback > 0) skipped.push(counts.skippedFeedback + ' malformed replay ratings');
  if (counts.malformedLines > 0) skipped.push(counts.malformedLines + ' malformed lines');
  if (counts.unknownLines > 0) skipped.push(counts.unknownLines + ' unknown lines');
  backupStatus.textContent = 'imported ' + added.join(', ')
    + (skipped.length > 0 ? '; skipped ' + skipped.join(', ') : '');
}

async function importRecentGamesFile(file, importNumber) {
  let head;
  try {
    head = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  } catch (error) {
    if (importNumber !== historyImportsStarted || databaseClosedReason !== null) return;
    backupStatus.textContent = 'import failed: could not read ' + file.name + ' (' + error.message
      + '); choose the file again';
    return;
  }
  if (importNumber !== historyImportsStarted) return;
  requireOpenDatabase('games not imported');
  const isGzip = head.length >= 2 && head[0] === 0x1f && head[1] === 0x8b;
  if (file.name.toLowerCase().endsWith('.gz') && !isGzip) {
    backupStatus.textContent = 'import failed: ' + file.name + ' is not gzip-compressed';
    return;
  }
  const byteStream = isGzip ? file.stream().pipeThrough(new DecompressionStream('gzip')) : file.stream();
  await importRecentGames(linesFromTextStream(byteStream.pipeThrough(new TextDecoderStream())), importNumber, null);
}

function importHistory(text, importNumber = undefined) {
  if (importNumber !== undefined && importNumber !== historyImportsStarted) return;
  requireOpenDatabase('games not imported');
  if (importNumber === undefined) importNumber = ++historyImportsStarted;
  const firstNewline = text.indexOf('\n');
  const firstLine = (firstNewline === -1 ? text : text.slice(0, firstNewline)).trim();
  if (firstLine.startsWith('{') && firstLine.includes(RECENT_GAMES_FORMAT)) {
    let maybeHeader = null;
    try { maybeHeader = JSON.parse(firstLine); } catch { /* fall through to JSON.parse error below */ }
    if (maybeHeader !== null && typeof maybeHeader === 'object' && maybeHeader.format === RECENT_GAMES_FORMAT) {
      const lines = text.split(/\r?\n/).filter((line) => line.length > 0);
      importRecentGames(lines, importNumber, text);
      return;
    }
  }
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
    mergeImportedRecordsIntoRam(added, kept);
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
    finishImportUi(text);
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
  const lowerName = file.name.toLowerCase();
  if (lowerName.endsWith('.gz') || lowerName.endsWith('.jsonl')
      || file.type === 'application/gzip' || file.type === 'application/x-gzip') {
    importRecentGamesFile(file, importNumber);
    return;
  }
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

  const recentBlock = block('recent games file (.jsonl.gz)');
  const recentPre = document.createElement('pre');
  recentPre.textContent = '{"format":"' + RECENT_GAMES_FORMAT + '","formatVersion":' + RECENT_GAMES_FORMAT_VERSION
    + ',"exportedAt":\u2026,"sinceMs":\u2026,"windowDays":' + RECENT_GAMES_WINDOW_DAYS + '}\n'
    + '{"type":"record","mode":"' + beginnerKey + '","record":{\u2026}}\n'
    + '{"type":"trace","trace":{\u2026}}\n'
    + '{"type":"playSpan","span":{\u2026}}\n'
    + '{"type":"feedback","entry":{\u2026}}';
  const recentNote = document.createElement('p');
  recentNote.textContent = 'Gzip-compressed JSON Lines holding the last ' + RECENT_GAMES_WINDOW_DAYS
    + ' days of judged game records, raw input traces (typed arrays as number arrays), play spans, and replay ratings. '
    + 'Import accepts both .jsonl.gz and uncompressed .jsonl files, adds only missing records, traces, and ratings, '
    + 'and keeps whichever copy of a play span is further along.';
  recentBlock.append(recentPre, recentNote);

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
