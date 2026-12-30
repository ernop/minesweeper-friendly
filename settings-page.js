'use strict';

//-------THE SETTINGS PAGE (settings.html)-------

// The full settings page, created 2026-08-23 when the in-page drawer was
// retired, and stripped to just the switches later that day (a demo
// world briefly lived beside them). It shares the game's schema
// (settings-core.js) and database (storage.js). Every change saves
// immediately; the game page reads settings fresh on every load, so
// returning to the game applies them.

const settingsStatus = document.getElementById('settings-status');

function settingsReloadButton() {
  const reload = document.createElement('button');
  reload.type = 'button';
  reload.textContent = 'Reload the page';
  reload.addEventListener('click', () => location.reload());
  return reload;
}

function storageFailure(what) {
  settingsStatus.hidden = false;
  settingsStatus.replaceChildren(what + ' ', settingsReloadButton());
  if (databaseClosedReason !== null && playLimitDialog.open) {
    if (playLimitEdit !== null) renderPlayLimitDialog();
    else renderPlayLimitPenaltyDialog();
  }
  throw new Error(what);
}

function userdataReady() {
  // A blocked upgrade that the other tab let through.
  if (storageOpenFailureShown) {
    settingsStatus.hidden = true;
    settingsStatus.replaceChildren();
  }
  readAllUserdata((got) => {
    loadSettings(got);
    buildSettingsColumn();
    initPreferencesTransfer();
    loadArchive(renderArchiveSettings);
    startPlayLimits();
  });
}

//-------DAILY LIMITS (rules in play-limits.js)-------

// Limits and the penalty are their own userdata kinds, outside
// SETTINGS_SCHEMA, so a preferences import can never lift one. Each change
// goes through two confirmations; the second checks the lock again at the
// moment it applies.
let playLimits = null;
let playLimitPenalty = null;
const playSpans = new Map();  // id -> span
const playLimitsChannel = new BroadcastChannel(PLAY_LIMITS_CHANNEL);
const playLimitTable = document.getElementById('play-limit-table');
const playLimitPenaltyLine = document.getElementById('play-limit-penalty');
const playLimitDialog = document.getElementById('play-limit-dialog');
let playLimitChangeTimer = null;
let playLimitEdit = null;  // { kind, step: 'edit' | 'confirm', value, error }
let playLimitPenaltyEdit = null;  // { step: 'edit' | 'confirm', value, error }
// Reads of the stored limits, penalty, and the day's spans, numbered as
// created (refreshPlayLimits).
let playLimitReadsSent = 0;
let playLimitReadApplied = 0;

// Another tab announces a stored span with the span, and a stored limit or
// penalty change with a notice that sends this page back to the store, so a
// late message cannot undo a newer change. Listening starts before the first
// read, so every change is in that read or heard after it.
function startPlayLimits() {
  playLimitsChannel.addEventListener('message', ({ data }) => {
    if (data.span !== undefined) {
      if (playSpanFurtherOn(playSpans.get(data.span.id), data.span)) playSpans.set(data.span.id, data.span);
      // Spans heard before the first read completes wait for it to draw.
      if (playLimits !== null) renderPlayLimitTable();
    }
    if (data.limitsStored === true) refreshPlayLimitsInBackground();
  });
  refreshPlayLimits(() => {});
}

// Reads the stored limits, penalty, and the day's spans, then runs then()
// with this page holding them or newer. A read sees every write committed
// before it was created, so a later read sees at least what an earlier one
// did, and an earlier read completing after a later one was applied is
// dropped. A stored span replaces the one held only when it is further on.
function refreshPlayLimits(then) {
  const read = ++playLimitReadsSent;
  return readPlayLimitState(playDayStart(Date.now()), (stored, spans) => {
    if (read > playLimitReadApplied) {
      playLimitReadApplied = read;
      playLimits = playLimitsFrom(stored.playLimits);
      playLimitPenalty = playLimitPenaltyFrom(stored.playLimitPenalty);
      for (const span of spans) if (playSpanFurtherOn(playSpans.get(span.id), span)) playSpans.set(span.id, span);
      renderPlayLimitTable();
    }
    then();
  });
}

// A refresh no one waits on, after a message or the page shown again. Once
// the database is closed for another tab's upgrade, which this page already
// says, there is nothing to read.
function refreshPlayLimitsInBackground() {
  if (databaseClosedReason === null) refreshPlayLimits(() => {});
}

// A page shown again, or restored from the back-forward cache, may have
// missed messages. Before the first read starts there is nothing to refresh.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && playLimitReadsSent > 0) refreshPlayLimitsInBackground();
});
window.addEventListener('pageshow', (event) => {
  if (event.persisted) refreshPlayLimitsInBackground();
});
// A reply waiting on storage applies only to the dialog it came from. The
// close event comes after the dialog has closed, so a dialog opened again
// in between shows a newer edit, which it leaves in place.
playLimitDialog.addEventListener('close', () => {
  if (playLimitDialog.open) return;
  playLimitEdit = null;
  playLimitPenaltyEdit = null;
});

function playDayUseNow() {
  return playDayUse(playSpans.values(), Date.now());
}

function playLimitCell(className, text) {
  const cell = document.createElement('span');
  cell.className = className;
  cell.setAttribute('role', 'cell');
  cell.textContent = text;
  return cell;
}

function playLimitLockText(lock) {
  return lock === 'reached' ? 'reached, so locked until ' + PLAY_DAY_START_TEXT
    : 'over ' + formatPlayLimitDuration(PLAY_LIMIT_LOOSEN_MAX_PLAYED_MS) + ' played today, so locked until '
      + PLAY_DAY_START_TEXT;
}

function renderPlayLimitTable() {
  const now = Date.now();
  const use = playDayUse(playSpans.values(), now);
  const head = document.createElement('div');
  head.className = 'play-limit-row play-limit-head';
  head.setAttribute('role', 'row');
  for (const text of ['', 'today', 'limit', '']) {
    const cell = playLimitCell('play-limit-column-name', text);
    cell.setAttribute('role', 'columnheader');
    head.appendChild(cell);
  }
  const rows = PLAY_LIMIT_KINDS.map((kind) => {
    const row = document.createElement('div');
    row.className = 'play-limit-row';
    row.dataset.limit = kind.id;
    row.setAttribute('role', 'row');
    const set = Object.hasOwn(playLimits, kind.id);
    const stage = set ? playLimitStage(kind, playLimits[kind.id], playLimitPenalty, use, now) : 'open';
    row.classList.toggle('reached', stage !== 'open');
    const name = playLimitCell('setting-name', kind.label);
    name.title = kind.describe;
    const used = playLimitCell('play-limit-used', formatPlayLimitUsed(kind, use));
    const value = playLimitCell(set ? 'play-limit-value' : 'play-limit-none',
      set ? formatPlayLimitValue(kind, playLimits[kind.id]) : 'none');
    const actions = playLimitCell('play-limit-actions', '');
    const lock = set ? playLimitLoosenLock(kind, playLimits, use, now) : null;
    if (stage !== 'open') {
      const mark = document.createElement('span');
      mark.className = 'play-limit-reached';
      mark.textContent = stage === 'closed' ? 'closed'
        : 'no flags, closes at '
          + formatPlayLimitAmount(kind, playLimitClosingUse(kind, playLimits[kind.id], playLimitPenalty));
      actions.appendChild(mark);
    }
    if (lock !== null) {
      const locked = document.createElement('span');
      locked.className = 'play-limit-lock';
      locked.textContent = 'locked until ' + PLAY_DAY_START_TEXT;
      locked.title = (kind.type === 'clock' ? 'Making it later or removing it: ' : 'Raising or removing it: ')
        + playLimitLockText(lock);
      actions.appendChild(locked);
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = set ? 'Change' : 'Set';
    button.addEventListener('click', () => openPlayLimitDialog(kind));
    actions.appendChild(button);
    row.append(name, used, value, actions);
    return row;
  });
  playLimitTable.replaceChildren(head, ...rows);
  renderPlayLimitPenaltyLine(use, now);
  clearTimeout(playLimitChangeTimer);
  playLimitChangeTimer = setTimeout(renderPlayLimitTable, nextPlayLimitChange(playLimits, now) - now);
}

// One edit at a time: opening either editor ends the other's edit, even
// before the close event of the dialog that showed it.
function openPlayLimitDialog(kind) {
  const current = playLimits[kind.id];
  playLimitPenaltyEdit = null;
  playLimitEdit = { kind, step: 'edit', value: current, error: null };
  renderPlayLimitDialog();
  playLimitDialog.showModal();
  const input = playLimitDialog.querySelector('input');
  input.focus();
  input.select();
}

function playLimitDialogButton(text, onClick, className) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = text;
  if (className !== undefined) button.className = className;
  button.addEventListener('click', onClick);
  return button;
}

function playLimitChangeText(kind, value) {
  if (value === undefined) return 'Remove the ' + kind.label + ' limit';
  if (kind.type === 'clock') return 'No new games from ' + formatMinuteOfDay(value) + ' until ' + PLAY_DAY_START_TEXT;
  if (kind.type === 'minutes') return formatPlayLimitMinutes(value) + ' of play time per day';
  return value + ' ' + kind.label + ' per day';
}

function readPlayLimitInput(kind) {
  const input = playLimitDialog.querySelector('input');
  if (kind.type === 'clock') {
    const match = /^(\d\d):(\d\d)$/.exec(input.value);
    return match === null ? null : Number(match[1]) * 60 + Number(match[2]);
  }
  return input.value.trim() === '' ? null : Number(input.value);
}

// Refusal text for moving this limit from its current value to `value`,
// given the day's use at nowMs, or null when the change is allowed.
function playLimitChangeRefusal(limits, kind, value, use, nowMs) {
  const current = limits[kind.id];
  if (value === current) return 'That is the current limit.';
  if (!playLimitLoosens(kind, current, value)) return null;
  const lock = playLimitLoosenLock(kind, limits, use, nowMs);
  if (lock === null) return null;
  return (value === undefined ? 'Removing' : kind.type === 'clock' ? 'Making it later' : 'Raising')
    + ' is locked: ' + playLimitLockText(lock) + '.';
}

// The dialog still shows this edit. Closing clears the edits only in the
// close event, which comes after the dialog has closed, so a reply arriving
// in between checks the dialog as well.
function playLimitEditShown(edit) {
  return playLimitDialog.open && (playLimitEdit === edit || playLimitPenaltyEdit === edit);
}

// The lock is checked against the stored limits and play, read now: another
// tab may have changed them without this page hearing of it.
// Each submission is its own edit, so only the latest one's reply answers.
// With the database closed, every draw of the dialog already says to
// reload, so its buttons start nothing.
function proposePlayLimit(value) {
  if (databaseClosedReason !== null) return;
  const edit = { ...playLimitEdit, ...(value === null || value === undefined ? {} : { value }) };
  playLimitEdit = edit;
  const { kind } = edit;
  const refuse = (refusal) => {
    playLimitEdit = { kind, step: 'edit', value: value === null || value === undefined ? edit.value : value,
      error: refusal };
    renderPlayLimitDialog();
  };
  if (value === null || (value !== undefined && !validPlayLimitValue(kind, value))) {
    refuse(kind.type === 'clock' ? 'Enter a time of day.'
      : 'Enter a whole number from 1 to '
        + (kind.type === 'minutes' ? PLAY_LIMIT_MAX_MINUTES : PLAY_LIMIT_MAX_GAMES) + '.');
    return;
  }
  const read = refreshPlayLimits(() => {
    if (!playLimitEditShown(edit)) return;
    const refusal = playLimitChangeRefusal(playLimits, kind, value, playDayUseNow(), Date.now());
    if (refusal !== null) {
      refuse(refusal);
      return;
    }
    playLimitEdit = { kind, step: 'confirm', value, error: null };
    renderPlayLimitDialog();
  });
  read.addEventListener('abort', () => showPlayLimitOperationFailure(edit,
    'The limits could not be read (' + transactionAbortError(read) + '). Continue tries again.'));
}

// The limit dialog's problem line. The page's status line is behind the
// modal dialog, so a database closed for another tab's upgrade is said here
// in every draw until reload; otherwise the edit's own error.
function playLimitDialogProblem(error) {
  const text = databaseClosedReason ?? error;
  if (text === null) return [];
  const problem = document.createElement('p');
  problem.className = 'play-limit-warning';
  problem.setAttribute('role', 'alert');
  if (databaseClosedReason !== null) problem.replaceChildren(text + ' ', settingsReloadButton());
  else problem.textContent = text;
  return [problem];
}

// A proposal's read or a change's save that failed, said in the dialog that
// sent it, if still shown, without redrawing it (nothing typed since is
// lost); the edit can then be sent again. Other reads' failures are the
// status line's alone.
function showPlayLimitOperationFailure(edit, text) {
  if (!playLimitEditShown(edit)) return;
  const { applying, ...ready } = edit;
  if (playLimitEdit === edit) playLimitEdit = { ...ready, error: text };
  else playLimitPenaltyEdit = { ...ready, error: text };
  playLimitDialog.querySelector('p[role="alert"]')?.remove();
  playLimitDialog.querySelector('.play-limit-dialog-buttons').before(...playLimitDialogProblem(text));
}

// A limit change whose dialog was closed, or replaced by another edit,
// while it was saving: the outcome no longer belongs in the dialog, and a
// refusal is said on the page instead of passing unseen.
function sayClosedLimitRefusal(what, refusal) {
  settingsStatus.hidden = false;
  settingsStatus.textContent = what + ' was not changed. ' + refusal;
}

// The second confirmation checks the lock against the stored limits and
// the day's stored play spans in the transaction that writes them: another
// tab may have changed a limit, or played, since this page heard of it.
// Other tabs hear of the change only once it is stored. Only the edit
// still shown in the dialog takes the outcome there; a second click while
// it saves starts nothing (it would store nothing, then say so).
function applyPlayLimit() {
  if (databaseClosedReason !== null || playLimitEdit.applying) return;
  const edit = { ...playLimitEdit, applying: true };
  playLimitEdit = edit;
  const { kind, value } = edit;
  let refusal = null;
  const save = updatePlayLimitKinds(playDayStart(Date.now()), (stored, spans) => {
    const limits = playLimitsFrom(stored.playLimits);
    const now = Date.now();
    refusal = playLimitChangeRefusal(limits, kind, value, playDayUse(spans, now), now);
    if (refusal !== null) return {};
    const next = { ...limits };
    if (value === undefined) delete next[kind.id];
    else next[kind.id] = value;
    return { playLimits: next };
  }, (stored) => {
    playLimits = playLimitsFrom(stored.playLimits);
    playLimitPenalty = playLimitPenaltyFrom(stored.playLimitPenalty);
    renderPlayLimitTable();
    if (refusal === null) playLimitsChannel.postMessage({ limitsStored: true });
    if (!playLimitEditShown(edit)) {
      if (refusal !== null) {
        sayClosedLimitRefusal(kind.type === 'clock' ? 'The stop time' : 'The daily ' + kind.label + ' limit', refusal);
      }
      return;
    }
    if (refusal !== null) {
      playLimitEdit = { kind, step: 'edit', value: playLimits[kind.id], error: refusal };
      renderPlayLimitDialog();
      return;
    }
    playLimitDialog.close();
  });
  save.addEventListener('abort', () => showPlayLimitOperationFailure(edit,
    'Not saved (' + transactionAbortError(save) + '). ' + (value === undefined ? 'Remove limit' : 'Set limit') + ' tries again.'));
}

function renderPlayLimitDialog() {
  const { kind, step, value, error } = playLimitEdit;
  const set = Object.hasOwn(playLimits, kind.id);
  const title = document.createElement('h2');
  title.id = 'play-limit-dialog-title';
  const parts = [title];
  const buttons = document.createElement('div');
  buttons.className = 'play-limit-dialog-buttons';
  if (step === 'edit') {
    title.textContent = kind.type === 'clock' ? 'Stop time' : 'Daily ' + kind.label + ' limit';
    const describe = document.createElement('p');
    describe.textContent = kind.describe[0].toUpperCase() + kind.describe.slice(1) + '.';
    parts.push(describe);
    if (kind.type !== 'clock') {
      const today = document.createElement('p');
      const amount = document.createElement('span');
      amount.className = 'play-limit-amount';
      amount.textContent = formatPlayLimitUsed(kind, playDayUseNow());
      today.append('Today: ', amount, kind.type === 'minutes' ? ' played' : ' ' + kind.label);
      parts.push(today);
    }
    const field = document.createElement('label');
    field.className = 'play-limit-field';
    const input = document.createElement('input');
    if (kind.type === 'clock') {
      input.type = 'time';
      input.step = '60';
      input.value = value === undefined ? '23:00'
        : String(Math.floor(value / 60)).padStart(2, '0') + ':' + String(value % 60).padStart(2, '0');
      field.append('no new games from ', input, ' until ' + PLAY_DAY_START_TEXT);
    } else {
      input.type = 'number';
      input.min = '1';
      input.step = '1';
      input.max = String(kind.type === 'minutes' ? PLAY_LIMIT_MAX_MINUTES : PLAY_LIMIT_MAX_GAMES);
      input.value = value === undefined ? '' : String(value);
      field.append(input, kind.type === 'minutes' ? ' minutes per day' : ' ' + kind.label + ' per day');
    }
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      proposePlayLimit(readPlayLimitInput(kind));
    });
    parts.push(field);
    const rule = document.createElement('p');
    rule.textContent = kind.type === 'clock'
      ? 'Adding a stop time or making it earlier works any time. Making it later or removing it works only while the day\u2019s play is at most '
        + formatPlayLimitDuration(PLAY_LIMIT_LOOSEN_MAX_PLAYED_MS) + ' and the stop time has not come.'
      : 'Adding or lowering a limit works any time. Raising or removing it works only while the day\u2019s play is at most '
        + formatPlayLimitDuration(PLAY_LIMIT_LOOSEN_MAX_PLAYED_MS) + ' and it is not reached.';
    parts.push(rule);
    const lock = set ? playLimitLoosenLock(kind, playLimits, playDayUseNow(), Date.now()) : null;
    if (lock !== null && error === null) {
      const locked = document.createElement('p');
      locked.className = 'play-limit-warning';
      locked.textContent = 'Today it can only be ' + (kind.type === 'clock' ? 'made earlier' : 'lowered')
        + ': ' + playLimitLockText(lock) + '.';
      parts.push(locked);
    }
    buttons.append(playLimitDialogButton('Cancel', () => playLimitDialog.close()));
    if (set) buttons.append(playLimitDialogButton('Remove limit', () => proposePlayLimit(undefined)));
    buttons.append(playLimitDialogButton('Continue', () => proposePlayLimit(readPlayLimitInput(kind)), 'primary'));
  } else {
    title.textContent = 'Confirm again';
    const change = document.createElement('p');
    change.className = 'play-limit-change';
    change.textContent = playLimitChangeText(kind, value);
    parts.push(change);
    const stage = value === undefined ? 'open'
      : playLimitStage(kind, value, playLimitPenalty, playDayUseNow(), Date.now());
    if (stage !== 'open') {
      const reached = document.createElement('p');
      reached.className = 'play-limit-warning';
      reached.textContent = stage === 'closed'
        ? 'Already reached today: no new games until ' + PLAY_DAY_START_TEXT + '.'
        : 'Already reached today: no new flags on the next boards, and no new games from '
          + formatPlayLimitAmount(kind, playLimitClosingUse(kind, value, playLimitPenalty))
          + (kind.type === 'minutes' ? ' played' : ' ' + kind.label) + '.';
      parts.push(reached);
    }
    // The confirm button sits where the first step had Cancel, so a double
    // click on Continue cannot confirm.
    buttons.classList.add('confirm-step');
    buttons.append(
      playLimitDialogButton(value === undefined ? 'Remove limit' : 'Set limit', applyPlayLimit, 'primary'),
      playLimitDialogButton('Back', () => {
        playLimitEdit = { kind, step: 'edit', value, error: null };
        renderPlayLimitDialog();
      }));
  }
  parts.push(...playLimitDialogProblem(error), buttons);
  playLimitDialog.replaceChildren(...parts);
}

// What reaching a limit does: one line under the table, changed through the
// same two confirmations and loosening lock as a limit.
function renderPlayLimitPenaltyLine(use, now) {
  const name = document.createElement('span');
  name.className = 'setting-name';
  name.textContent = 'when a limit is reached';
  const penalty = playLimitPenaltySpec(playLimitPenalty);
  const value = document.createElement('span');
  value.className = 'play-limit-value';
  value.textContent = penalty.label;
  value.title = penalty.describe[0].toUpperCase() + penalty.describe.slice(1) + '.';
  const actions = document.createElement('span');
  actions.className = 'play-limit-actions';
  if (playLimitPenalty === 'closed') {
    const lock = playLimitPenaltyLoosenLock(playLimits, use, now);
    if (lock !== null) {
      const locked = document.createElement('span');
      locked.className = 'play-limit-lock';
      locked.textContent = 'locked until ' + PLAY_DAY_START_TEXT;
      locked.title = 'Going back to no flags first: ' + playLimitLockText(lock);
      actions.appendChild(locked);
    }
  }
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'Change';
  button.addEventListener('click', openPlayLimitPenaltyDialog);
  actions.appendChild(button);
  playLimitPenaltyLine.replaceChildren(name, value, actions);
}

function openPlayLimitPenaltyDialog() {
  playLimitEdit = null;
  playLimitPenaltyEdit = { step: 'edit', value: playLimitPenalty, error: null };
  renderPlayLimitPenaltyDialog();
  playLimitDialog.showModal();
  playLimitDialog.querySelector('input:checked').focus();
}

function playLimitPenaltyChangeRefusal(limits, penalty, value, use, nowMs) {
  if (value === penalty) return 'That is the current choice.';
  if (!playLimitPenaltyLoosens(penalty, value)) return null;
  const lock = playLimitPenaltyLoosenLock(limits, use, nowMs);
  return lock === null ? null : 'Going back to no flags first is locked: ' + playLimitLockText(lock) + '.';
}

// As proposePlayLimit: the lock is checked against what is stored now.
function proposePlayLimitPenalty(value) {
  if (databaseClosedReason !== null) return;
  const edit = { ...playLimitPenaltyEdit, value };
  playLimitPenaltyEdit = edit;
  const read = refreshPlayLimits(() => {
    if (!playLimitEditShown(edit)) return;
    const refusal = playLimitPenaltyChangeRefusal(playLimits, playLimitPenalty, value, playDayUseNow(), Date.now());
    playLimitPenaltyEdit = { step: refusal === null ? 'confirm' : 'edit', value, error: refusal };
    renderPlayLimitPenaltyDialog();
  });
  read.addEventListener('abort', () => showPlayLimitOperationFailure(edit,
    'The limits could not be read (' + transactionAbortError(read) + '). Continue tries again.'));
}

// As applyPlayLimit: the lock is checked against the stored limits,
// penalty, and play spans in the transaction that writes the penalty.
function applyPlayLimitPenalty() {
  if (databaseClosedReason !== null || playLimitPenaltyEdit.applying) return;
  const edit = { ...playLimitPenaltyEdit, applying: true };
  playLimitPenaltyEdit = edit;
  const { value } = edit;
  let refusal = null;
  const save = updatePlayLimitKinds(playDayStart(Date.now()), (stored, spans) => {
    const now = Date.now();
    refusal = playLimitPenaltyChangeRefusal(playLimitsFrom(stored.playLimits),
      playLimitPenaltyFrom(stored.playLimitPenalty), value, playDayUse(spans, now), now);
    return refusal === null ? { playLimitPenalty: value } : {};
  }, (stored) => {
    playLimits = playLimitsFrom(stored.playLimits);
    playLimitPenalty = playLimitPenaltyFrom(stored.playLimitPenalty);
    renderPlayLimitTable();
    if (refusal === null) playLimitsChannel.postMessage({ limitsStored: true });
    if (!playLimitEditShown(edit)) {
      if (refusal !== null) sayClosedLimitRefusal('The choice for when a limit is reached', refusal);
      return;
    }
    if (refusal !== null) {
      playLimitPenaltyEdit = { step: 'edit', value: playLimitPenalty, error: refusal };
      renderPlayLimitPenaltyDialog();
      return;
    }
    playLimitDialog.close();
  });
  save.addEventListener('abort', () => showPlayLimitOperationFailure(edit,
    'Not saved (' + transactionAbortError(save) + '). Change tries again.'));
}

function renderPlayLimitPenaltyDialog() {
  const { step, value, error } = playLimitPenaltyEdit;
  const title = document.createElement('h2');
  title.id = 'play-limit-dialog-title';
  const parts = [title];
  const buttons = document.createElement('div');
  buttons.className = 'play-limit-dialog-buttons';
  if (step === 'edit') {
    title.textContent = 'When a limit is reached';
    const intro = document.createElement('p');
    intro.textContent = 'The board in play always finishes. Then:';
    parts.push(intro);
    const choices = document.createElement('div');
    choices.className = 'play-limit-choices';
    for (const penalty of PLAY_LIMIT_PENALTIES) {
      const choice = document.createElement('label');
      choice.className = 'play-limit-choice';
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'play-limit-penalty';
      input.value = penalty.id;
      input.checked = penalty.id === value;
      const label = document.createElement('span');
      label.className = 'play-limit-choice-label';
      label.textContent = penalty.label + ':';
      choice.append(input, label, penalty.describe
        + (penalty.id === DEFAULT_PLAY_LIMIT_PENALTY ? ' (the default)' : ''));
      choices.appendChild(choice);
    }
    parts.push(choices);
    const rule = document.createElement('p');
    rule.textContent = 'A stop time closes at once either way. Boards dealt without flags still let you remove a flag. '
      + 'Changing to closed at once works any time. Going back to no flags first works only while the day\u2019s play is at most '
      + formatPlayLimitDuration(PLAY_LIMIT_LOOSEN_MAX_PLAYED_MS) + ' and no limit is reached.';
    parts.push(rule);
    const lock = playLimitPenalty === 'closed'
      ? playLimitPenaltyLoosenLock(playLimits, playDayUseNow(), Date.now()) : null;
    if (lock !== null && error === null) {
      const locked = document.createElement('p');
      locked.className = 'play-limit-warning';
      locked.textContent = 'Today it stays closed at once: ' + playLimitLockText(lock) + '.';
      parts.push(locked);
    }
    buttons.append(playLimitDialogButton('Cancel', () => playLimitDialog.close()),
      playLimitDialogButton('Continue', () => proposePlayLimitPenalty(
        playLimitDialog.querySelector('input[name="play-limit-penalty"]:checked').value), 'primary'));
  } else {
    title.textContent = 'Confirm again';
    const change = document.createElement('p');
    change.className = 'play-limit-change';
    change.textContent = 'When a limit is reached: ' + playLimitPenaltySpec(value).label;
    parts.push(change);
    buttons.classList.add('confirm-step');
    buttons.append(
      playLimitDialogButton('Change', applyPlayLimitPenalty, 'primary'),
      playLimitDialogButton('Back', () => {
        playLimitPenaltyEdit = { step: 'edit', value, error: null };
        renderPlayLimitPenaltyDialog();
      }));
  }
  parts.push(...playLimitDialogProblem(error), buttons);
  playLimitDialog.replaceChildren(...parts);
}

//-------ARCHIVE FOLDER (see archive.js)-------

const archiveChooseButton = document.getElementById('archive-choose');
const archiveNowButton = document.getElementById('archive-now');

let storagePersisted = null;  // the browser's answer, once known
if (navigator.storage && typeof navigator.storage.persisted === 'function') {
  navigator.storage.persisted().then((persisted) => {
    storagePersisted = persisted;
    if (archiveState.render !== null) renderArchiveSettings();
  });
}

function renderArchiveSettings() {
  document.getElementById('archive-status-text').textContent = archiveStatusText();
  const choiceError = document.getElementById('archive-choice-error');
  choiceError.hidden = archiveState.folderChoiceError === null;
  choiceError.textContent = archiveState.folderChoiceError === null ? ''
    : 'The folder was not changed: ' + archiveState.folderChoiceError + '. Choose a folder to try again.';
  const chosen = archiveState.folder !== null;
  document.getElementById('storage-persistence-text').textContent = storagePersisted === null ? ''
    : storagePersisted ? 'The browser keeps this site\u2019s saved data until you delete it.'
      : 'The browser may delete this site\u2019s saved data when disk space runs low; '
        + (chosen ? 'the archive folder keeps a copy.' : 'choose an archive folder to keep a copy.');
  archiveChooseButton.textContent = chosen ? 'Change folder' : 'Choose folder';
  archiveChooseButton.hidden = !archiveCanChooseFolder();
  // A folder that failed to load is retried from here too.
  archiveNowButton.hidden = archiveState.status !== 'error' && (!chosen || archiveState.status === 'loading');
}

archiveChooseButton.addEventListener('click', chooseArchiveFolder);
archiveNowButton.addEventListener('click', () => {
  if (archiveState.status === 'needs-permission') resumeArchive();
  else retryArchive();
});

// Esc returns to the game, like the ×/Esc on the old drawer did.
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !playLimitDialog.open) location.href = 'index.html';
});

// A switch row is one wide click target: name on the left, the rare
// visible hint in its own middle column, and the control at the right.
function buildSettingRow(s) {
  const row = document.createElement('label');
  row.className = 'setting-row setting-toggle-row';
  row.dataset.setting = s.field;

  const name = document.createElement('span');
  name.className = 'setting-name';
  name.textContent = s.label;
  name.title = s.describe;
  row.appendChild(name);

  if (s.hint !== undefined) {
    const describe = document.createElement('span');
    describe.className = 'setting-describe';
    describe.textContent = s.hint;
    row.appendChild(describe);
  }

  const box = document.createElement('input');
  box.type = 'checkbox';
  box.checked = settings[s.field];
  box.addEventListener('change', () => {
    settings[s.field] = box.checked;
    saveSettings();
  });
  row.appendChild(box);
  return row;
}

function previewCell(square, prefs) {
  const cell = document.createElement('span');
  BoardUI.paintCell(cell, square, prefs);
  return cell;
}

function previewCountCell(count, numberDisplay) {
  return previewCell({ kind: 'open', adjacent: count }, { ...settings, numberDisplay });
}

// Demo boards, five by three, row by row: M an unflagged mine shown after a
// loss, H the mine that was hit, F a flagged mine, W a flag on a safe square
// shown after a loss, m a covered mine, # a covered safe square, and . an
// open square showing its count.
const FLAG_STYLE_DEMO_BOARD = ['.F..#', '...Fm', 'F...#'];
const MINE_STYLE_DEMO_BOARD = ['.M.F.', '..H.W', '#..M.'];
const HOVER_STYLE_DEMO_BOARD = ['..F#m', '...##', '..Fm#'];

function demoBoardCount(rows, row, column) {
  let count = 0;
  for (let r = row - 1; r <= row + 1; r++) {
    for (let c = column - 1; c <= column + 1; c++) {
      if ('MHFm'.includes(rows[r]?.[c] ?? '.')) count++;
    }
  }
  return count;
}

const HOVER_STYLE_DEMO_WIDTH = HOVER_STYLE_DEMO_BOARD[0].length;
const HOVER_STYLE_DEMO_HEIGHT = HOVER_STYLE_DEMO_BOARD.length;
const HOVER_STYLE_DEMO_CELLS = HOVER_STYLE_DEMO_BOARD.flatMap((line, row) => [...line].map((mark, column) => ({
  revealed: mark === '.',
  flagged: mark === 'F',
  exploded: false,
  adjacent: mark === '.' ? demoBoardCount(HOVER_STYLE_DEMO_BOARD, row, column) : 0,
})));

function hoverDemoNeighbors(index) {
  const col = index % HOVER_STYLE_DEMO_WIDTH;
  const row = Math.floor(index / HOVER_STYLE_DEMO_WIDTH);
  const out = [];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dy === 0) continue;
      const x = col + dx;
      const y = row + dy;
      if (x >= 0 && x < HOVER_STYLE_DEMO_WIDTH && y >= 0 && y < HOVER_STYLE_DEMO_HEIGHT) {
        out.push(y * HOVER_STYLE_DEMO_WIDTH + x);
      }
    }
  }
  return out;
}

function defaultHoverDemoIndex(style) {
  if (style === 'off') return null;
  // Chord neighbors shows its revealed-number + neighbor-dot preview on the '3' at (1, 2).
  if (style === 'chord-neighbors') return 7;
  // All other styles preview on the covered frontier square at (1, 3).
  return 8;
}

const hoverPreviewStates = new WeakMap();

function applyHoverPreviewDemo(preview, index) {
  const style = preview.dataset.value;
  const cells = [...preview.children];
  const prev = hoverPreviewStates.get(preview) || null;
  const next = BoardUI.applyHover(preview, cells, prev, {
    style,
    index,
    width: HOVER_STYLE_DEMO_WIDTH,
    getCell: (i) => HOVER_STYLE_DEMO_CELLS[i],
    neighbors: hoverDemoNeighbors,
  });
  hoverPreviewStates.set(preview, next);
}

function demoBoardCells(rows, mineStyle, flagStyle, indexed = false) {
  const prefs = { ...settings, mineStyle, flagStyle };
  let idx = 0;
  return rows.flatMap((line, row) => [...line].map((mark, column) => {
    let cell;
    if (mark === 'M') cell = previewCell({ kind: 'mine' }, prefs);
    else if (mark === 'H') cell = previewCell({ kind: 'mine-hit' }, prefs);
    else if (mark === 'F') cell = previewCell({ kind: 'flag' }, prefs);
    else if (mark === 'W') cell = previewCell({ kind: 'wrong-flag' }, prefs);
    else if (mark === 'm' || mark === '#') cell = previewCell({ kind: 'covered' }, prefs);
    else cell = previewCell({ kind: 'open', adjacent: demoBoardCount(rows, row, column) }, prefs);
    if (indexed) cell.dataset.index = String(idx);
    idx++;
    return cell;
  }));
}

// Choices that are pictures show each value on board squares beside its
// name: every count it draws, a board in play with that flag or hover style,
// or a lost board in that mine style. Each board otherwise uses the player's
// other choices, so it looks like their own board.
const CHOICE_PREVIEWS = {
  hoverStyle: {
    columns: HOVER_STYLE_DEMO_WIDTH,
    cells: () => demoBoardCells(HOVER_STYLE_DEMO_BOARD, settings.mineStyle, settings.flagStyle, true),
  },
  numberDisplay: {
    columns: 8,
    cells: (numberDisplay) => [1, 2, 3, 4, 5, 6, 7, 8].map((count) => previewCountCell(count, numberDisplay)),
  },
  flagStyle: {
    columns: FLAG_STYLE_DEMO_BOARD[0].length,
    cells: (flagStyle) => demoBoardCells(FLAG_STYLE_DEMO_BOARD, settings.mineStyle, flagStyle),
  },
  mineStyle: {
    columns: MINE_STYLE_DEMO_BOARD[0].length,
    cells: (mineStyle) => demoBoardCells(MINE_STYLE_DEMO_BOARD, mineStyle, settings.flagStyle),
  },
};

// Redraws everything on this page that shows how the board will look.
function renderBoardLook() {
  BoardUI.applyLook(document.documentElement, settings);
  for (const preview of document.querySelectorAll('.setting-choice-preview')) {
    if (preview.dataset.field === 'hoverStyle') {
      const prev = hoverPreviewStates.get(preview) || null;
      if (prev !== null) {
        BoardUI.clearHover(preview, [...preview.children], prev);
        hoverPreviewStates.set(preview, null);
      }
    }
    preview.replaceChildren(...CHOICE_PREVIEWS[preview.dataset.field].cells(preview.dataset.value));
    if (preview.dataset.field === 'hoverStyle') {
      applyHoverPreviewDemo(preview, defaultHoverDemoIndex(preview.dataset.value));
    }
  }
}

// A slider row: the current value large beside the name, then the slider
// with a notch at every step and a number at every labelStep, both ends
// included. Dragging redraws the board demos at once; letting go saves.
function buildSliderRow(s) {
  const { min, max, step, labelStep, unit } = s.scale;
  const row = document.createElement('div');
  row.className = 'setting-row setting-choice-row setting-slider-row';
  row.dataset.setting = s.field;
  const name = document.createElement('label');
  name.className = 'setting-name';
  name.htmlFor = 'setting-slider-' + s.field;
  name.title = s.describe;
  const value = document.createElement('span');
  value.className = 'setting-slider-value';
  name.append(s.label, ' ', value);
  const control = document.createElement('div');
  control.className = 'setting-slider';
  const input = document.createElement('input');
  input.type = 'range';
  input.id = 'setting-slider-' + s.field;
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  input.value = String(settings[s.field]);
  const scale = document.createElement('div');
  scale.className = 'setting-slider-scale';
  scale.setAttribute('aria-hidden', 'true');
  for (let v = min; v <= max; v += step) {
    const at = String((v - min) / (max - min));
    const notch = document.createElement('span');
    notch.className = (v - min) % labelStep === 0 ? 'setting-slider-notch major' : 'setting-slider-notch';
    notch.style.setProperty('--at', at);
    scale.appendChild(notch);
    if ((v - min) % labelStep !== 0) continue;
    const number = document.createElement('span');
    number.className = 'setting-slider-number';
    number.style.setProperty('--at', at);
    number.textContent = String(v);
    scale.appendChild(number);
  }
  const show = () => { value.textContent = settings[s.field] + unit; };
  input.addEventListener('input', () => {
    settings[s.field] = Number(input.value);
    show();
    renderBoardLook();
  });
  input.addEventListener('change', () => {
    saveSettings();
    if (s.field === 'coachSoundVolume' && typeof CoachSounds !== 'undefined') {
      CoachSounds.preview('easy-here', settings.coachSoundVolume);
    }
  });
  show();
  control.append(input, scale);
  row.append(name, control);
  return row;
}

// Choice settings use the same two-column row, with the complete radio
// group occupying the control column.
function buildChoiceRow(s) {
  const row = document.createElement('div');
  row.className = 'setting-row setting-choice-row';
  row.dataset.setting = s.field;
  const name = document.createElement('span');
  name.className = 'setting-name';
  name.textContent = s.label;
  name.title = s.describe;
  row.appendChild(name);
  const group = document.createElement('div');
  group.className = 'setting-choices';
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', s.label);
  for (const [value, label, description] of s.choices) {
    const item = document.createElement('label');
    item.className = 'setting-choice';
    item.title = description;
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'setting-choice-' + s.field;
    radio.value = String(value);
    radio.checked = settings[s.field] === value;
    radio.addEventListener('change', () => {
      if (!radio.checked) return;
      settings[s.field] = value;
      saveSettings();
      renderBoardLook();
    });
    item.append(radio);
    if (Object.hasOwn(CHOICE_PREVIEWS, s.field)) {
      const preview = document.createElement('span');
      preview.className = 'setting-choice-preview';
      preview.dataset.field = s.field;
      preview.dataset.value = value;
      preview.style.gridTemplateColumns = 'repeat(' + CHOICE_PREVIEWS[s.field].columns + ', var(--cell-size))';
      if (s.field === 'hoverStyle') {
        preview.addEventListener('mouseover', (event) => {
          const cell = event.target && event.target.closest ? event.target.closest('.cell') : null;
          if (!cell || !preview.contains(cell)) return;
          const idx = Number(cell.dataset.index);
          if (Number.isInteger(idx)) applyHoverPreviewDemo(preview, idx);
        });
        preview.addEventListener('mouseleave', () => {
          applyHoverPreviewDemo(preview, defaultHoverDemoIndex(value));
        });
      }
      item.append(preview);
    }
    item.append(document.createTextNode(label));
    group.appendChild(item);
  }
  row.appendChild(group);
  return row;
}

function buildCoachSoundPreviewsRow() {
  const row = document.createElement('div');
  row.className = 'setting-row setting-choice-row coach-sound-preview-row';
  const name = document.createElement('span');
  name.className = 'setting-name';
  name.textContent = 'preview cues';
  name.title = 'Play each Coach tone at the selected volume (works even when Coach cues are off).';
  row.appendChild(name);
  const group = document.createElement('div');
  group.className = 'coach-sound-previews';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', 'Preview Coach sound cues');
  for (const cue of CoachSounds.CUES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ui-button coach-sound-preview-btn';
    btn.dataset.cue = cue.id;
    btn.textContent = cue.label;
    btn.title = cue.describe;
    btn.addEventListener('click', () => {
      CoachSounds.preview(cue.id, settings.coachSoundVolume);
    });
    group.appendChild(btn);
  }
  row.appendChild(group);
  return row;
}

// Each schema group becomes one panel with a stable heading column and a
// control body. Control-'none' entries live directly on the game page
// (including local view composition such as result sections and charts).
function buildSettingsColumn() {
  const column = document.getElementById('settings-column');
  const transfer = document.getElementById('preferences-transfer');
  for (const built of column.querySelectorAll('[data-schema-group]')) built.remove();
  for (const [groupId, groupLabel] of SETTINGS_GROUPS) {
    const section = document.createElement('section');
    section.className = 'settings-group';
    section.id = groupId;
    section.dataset.schemaGroup = groupId;

    const heading = document.createElement('h2');
    heading.className = 'settings-group-heading';
    heading.textContent = groupLabel;
    section.appendChild(heading);

    const body = document.createElement('div');
    body.className = 'settings-group-body';
    for (const s of SETTINGS_SCHEMA) {
      if (s.group !== groupId || s.control === 'none') continue;
      if (s.control === 'choice') {
        body.appendChild(buildChoiceRow(s));
        continue;
      }
      if (s.control === 'slider') {
        body.appendChild(buildSliderRow(s));
        continue;
      }
      body.appendChild(buildSettingRow(s));
    }
    if (groupId === 'coach-sounds' && typeof CoachSounds !== 'undefined') {
      body.appendChild(buildCoachSoundPreviewsRow());
    }
    section.appendChild(body);
    column.insertBefore(section, transfer);
  }
  renderBoardLook();
}

function initPreferencesTransfer() {
  const input = document.getElementById('preferences-import-text');
  const download = document.getElementById('preferences-download');
  input.value = settings.drafts.preferencesImport;
  input.addEventListener('input', () => updateSettings({ drafts: { ...settings.drafts, preferencesImport: input.value } }));
  document.getElementById('preferences-export').addEventListener('click', () => {
    if (download.href) URL.revokeObjectURL(download.href);
    download.href = URL.createObjectURL(new Blob([exportPreferences()], { type: 'application/json' }));
    download.download = 'minesweeper-friendly-preferences-' + new Date().toISOString().slice(0, 10) + '.json';
    download.hidden = false;
    download.click();
  });
  let importsStarted = 0;
  const apply = (text, importNumber) => {
    if (importNumber !== importsStarted) return;
    requireOpenDatabase('preferences not imported');
    let source;
    try {
      source = preferencesFromText(text);
    } catch (error) {
      settingsStatus.hidden = false;
      settingsStatus.textContent = 'Preferences import failed: ' + error.message;
      return;
    }
    // The text and its saved draft stay until the import is stored: a failed
    // save (storageFailure shows why, with its reload button) leaves them
    // for another try. Only the newest import clears anything (while the
    // database stays open), and then only the box or draft still holding the
    // imported text: never text entered since, or a draft a newer import set.
    importPreferences(source, (stored) => {
      if (!stored || importNumber !== importsStarted || databaseClosedReason !== null) return;
      if (input.value === text) input.value = '';
      if (settings.drafts.preferencesImport === text) {
        updateSettings({ drafts: { ...settings.drafts, preferencesImport: '' } });
      }
      settingsStatus.hidden = false;
      settingsStatus.textContent = 'Preferences imported.';
    });
    buildSettingsColumn();
  };
  document.getElementById('preferences-import-form').addEventListener('submit', (event) => {
    event.preventDefault();
    requireOpenDatabase('preferences not imported');
    apply(input.value, ++importsStarted);
  });
  document.getElementById('preferences-import-file').addEventListener('change', (event) => {
    const file = event.target.files[0];
    event.target.value = '';
    if (file === undefined) return;
    requireOpenDatabase('preferences not imported');
    const importNumber = ++importsStarted;
    file.text().then(
      (text) => apply(text, importNumber),
      (error) => {
        if (importNumber !== importsStarted || databaseClosedReason !== null) return;
        settingsStatus.hidden = false;
        settingsStatus.textContent = 'Preferences import failed: could not read ' + file.name + ' (' + error.message
          + '); choose the file again.';
      },
    );
  });
}
