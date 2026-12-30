'use strict';

// Single source of truth for board look and input preferences shared by the
// game, settings, problems, training, AI coaches, and Guardian Angel guide.
// Requires board-icons.js loaded first.

// The three ways a revealed cell's adjacent-mine count can be drawn.
// All three use the classic number-color palette, so the color always
// carries the count; letters map A=1 … H=8, a dot carries only its color.
const NUMBER_DISPLAY_CHOICES = [
  ['numbers', 'numbers', 'the classic digits 1\u20138'],
  ['letters', 'letters', 'letters A\u2013H (A=1 \u2026 H=8) in the digit colors'],
  ['dots', 'dots', 'one dot per cell \u2014 the count lives only in the color'],
];

const MINE_STYLE_CHOICES = MINE_STYLES.map((style) => [style.id, style.label, style.describe]);
const FLAG_STYLE_CHOICES = FLAG_STYLES.map((style) => [style.id, style.label, style.describe]);

// Visual cues that follow the mouse across the board (settings.hoverStyle).
// Independent of actOnPress; 'off' disables mouseover feedback completely.
const HOVER_STYLE_CHOICES = [
  ['off', 'off', 'no mouseover effect while moving the pointer; holding a button still previews clicks when act on button down is off'],
  ['soft-shade', 'soft shade', 'keeps the raised bevel intact and gently darkens only the flat silver center of a covered square, avoiding white-edge flicker and never looking like an opened blank'],
  ['warm-tint', 'warm tint', 'shifts a covered square\u2019s center to a warm sand tone at nearly the same brightness as silver, giving clear position feedback with almost no brightness flash'],
  ['corner-brackets', 'corner brackets', 'draws four small dark corner ticks inside covered squares, flags, and revealed numbers — leaves the bevel and center untouched for crisp edge tracking with minimal screen change'],
  ['inner-frame', 'inner frame', 'traces a thin dark outline inside covered squares, flags, and revealed numbers while leaving the bevel and fill untouched'],
  ['center-cross', 'center cross', 'places a small neutral aiming cross in the center of the covered square under the mouse, showing the exact landing point with minimal screen change'],
  ['fade-in', 'fade in', 'fades a soft inset shade into a covered square over about a tenth of a second: squares you sweep quickly past barely stir, while the square you pause on settles into focus'],
  ['crosshair', 'row & column guides', 'draws faint dark drafting guides across the hovered square\u2019s full row and column so peripheral vision tracks your pointer even while reading numbers elsewhere on the board'],
  ['chord-neighbors', 'chord neighbors', 'frames a covered square quietly, and over an active revealed number frames the number while placing small calm dots on the covered neighbors a chord would open — without flattening any bevels'],
  ['depress', 'classic depress', 'flattens the covered square under the mouse as if the button were already held down (the original act-on-press preview)'],
];

// Slider settings: whole numbers from min to max in steps, with a numbered
// notch every labelStep.
const FLAG_SIZE_SCALE = { min: 20, max: 100, step: 5, labelStep: 10, unit: '%' };
const FLAG_INTENSITY_SCALE = { min: 10, max: 100, step: 10, labelStep: 10, unit: '' };
const NUMBER_SIZE_SCALE = { min: 50, max: 120, step: 5, labelStep: 10, unit: '%' };
const MINE_SIZE_SCALE = { min: 50, max: 100, step: 5, labelStep: 10, unit: '%' };

const CELL_SIZE_CHOICES = [16, 20, 24, 28, 32, 36, 40, 48, 56, 64, 80, 96];

const BoardSettings = (() => {
  const GAME_DB_NAME = 'minesweeper-friendly';
  const USERDATA_STORE = 'userdata';

  const onScale = (scale) => (v) => Number.isInteger(v) && v >= scale.min && v <= scale.max
    && (v - scale.min) % scale.step === 0;

  const SCHEMA_MAP = new Map([
    ['cellSize', {
      field: 'cellSize',
      default: 28,
      valid: (v) => CELL_SIZE_CHOICES.includes(v),
      choices: CELL_SIZE_CHOICES,
      group: 'gameplay',
      label: 'cell size',
      describe: 'cell size in pixels; chosen with Zoom in the settings row at the foot of the game page and remembered between visits',
      control: 'none',
    }],
    ['leftClickFlags', {
      field: 'leftClickFlags',
      default: false,
      valid: (v) => typeof v === 'boolean',
      group: 'input',
      label: 'left-click marks, right-click opens',
      hint: 'left-click flags covered squares and chords numbers; right-click opens covered squares',
      describe: 'swap which button marks and which opens: left-clicking a covered square toggles a flag immediately, left-clicking an open number chords it, and right-clicking a covered square opens it (on release by default, or immediately on press when act on button down is enabled)',
    }],
    ['actOnPress', {
      field: 'actOnPress',
      default: false,
      valid: (v) => typeof v === 'boolean',
      group: 'input',
      label: 'act on button down',
      hint: 'opens and chords act immediately on press instead of waiting for button release',
      describe: 'off (default) = opens and chords wait for button release so moving the mouse while holding can shift or cancel the square; on = opens, flags, and chords act immediately as soon as the button goes down in both the standard and swapped button schemes',
    }],
    ['ctrlChord', {
      field: 'ctrlChord',
      default: false,
      valid: (v) => typeof v === 'boolean',
      group: 'input',
      label: 'Ctrl key chords under cursor',
      hint: 'pressing Ctrl chords the square the mouse pointer is currently over',
      describe: 'pressing Ctrl on the keyboard while the mouse pointer rests over a revealed number chords it immediately; key repeat is ignored and Ctrl never opens a covered square',
    }],
    ['recoverEarlyMineMarkings', {
      field: 'recoverEarlyMineMarkings',
      default: true,
      valid: (v) => typeof v === 'boolean',
      group: 'input',
      label: 'recover early mine markings',
      hint: 'if a right-press lands early on an open square or the board border, releasing over an unmarked square still marks it',
      describe: 'on (default) = in the standard button scheme, if right-down lands on an already-open square or the board border without a left-press joining a 1.5-click and right-up lands on an unmarked covered square, that square is marked on release (never unmarking an already-marked square); if right-down lands on a covered square, it marks or unmarks immediately and button release does nothing. off = right-click acts only on button down',
    }],
    ['recoverEarlyChords', {
      field: 'recoverEarlyChords',
      default: true,
      valid: (v) => typeof v === 'boolean',
      group: 'input',
      label: 'recover early chords',
      hint: 'if a left-press lands early on the board border or a square that cannot chord, releasing over a ready number still chords it',
      describe: 'on (default) = if left-down lands on the board border, or (with act on button down) on a flag, zero, finished number, unsatisfied number, or covered square during a both-button chord, and left-up lands on a revealed number whose flags match its count, that number chords on release (never opening a covered square on release after an early press; an immediate open or valid chord still acts on press and ignores release). off = early border or non-chording presses never recover on release',
    }],
    ['hoverStyle', {
      field: 'hoverStyle',
      default: 'off',
      valid: (v) => HOVER_STYLE_CHOICES.some(([id]) => id === v),
      group: 'input',
      label: 'mouseover effect',
      describe: 'visual cue that follows the mouse across the board (independent of act on button down): off disables it completely, and each option highlights the square under the pointer in a different low-glare way',
      control: 'choice',
      choices: HOVER_STYLE_CHOICES,
    }],
    ['numberDisplay', {
      field: 'numberDisplay',
      default: 'numbers',
      valid: (v) => NUMBER_DISPLAY_CHOICES.some(([id]) => id === v),
      group: 'gameplay',
      label: 'number display',
      describe: 'how a revealed cell\u2019s adjacent-mine count is drawn: the classic digits, letters A\u2013H in the same colors, or a bare colored dot',
      control: 'choice',
      choices: NUMBER_DISPLAY_CHOICES,
    }],
    ['numberSize', {
      field: 'numberSize',
      default: OWN_SIZE_PERCENT,
      valid: onScale(NUMBER_SIZE_SCALE),
      group: 'gameplay',
      label: 'number size',
      describe: 'how large a revealed cell\u2019s count is drawn, as a percent of its standard size for the chosen Zoom',
      control: 'slider',
      scale: NUMBER_SIZE_SCALE,
    }],
    ['flagStyle', {
      field: 'flagStyle',
      default: CLASSIC_FLAG.style,
      valid: (v) => FLAG_STYLE_CHOICES.some(([id]) => id === v),
      group: 'gameplay',
      label: 'flag style',
      describe: 'how a flag on a covered square is drawn; each choice is shown on a board in play',
      control: 'choice',
      choices: FLAG_STYLE_CHOICES,
    }],
    ['flagSize', {
      field: 'flagSize',
      default: CLASSIC_FLAG.sizePercent,
      valid: onScale(FLAG_SIZE_SCALE),
      group: 'gameplay',
      label: 'flag size',
      describe: 'how much of the square a flag covers, as a percent of the square\u2019s width',
      control: 'slider',
      scale: FLAG_SIZE_SCALE,
    }],
    ['flagIntensity', {
      field: 'flagIntensity',
      default: CLASSIC_FLAG.intensityPercent,
      valid: onScale(FLAG_INTENSITY_SCALE),
      group: 'gameplay',
      label: 'flag color strength',
      describe: 'how vivid the flag\u2019s magenta is: 100 is full-strength magenta, and lower values are paler, closer to the gray of a covered square',
      control: 'slider',
      scale: FLAG_INTENSITY_SCALE,
    }],
    ['mineStyle', {
      field: 'mineStyle',
      default: 'classic',
      valid: (v) => MINE_STYLE_CHOICES.some(([id]) => id === v),
      group: 'gameplay',
      label: 'mine style',
      describe: 'how mines are drawn when a game is lost, in replays, and on game data\u2019s example boards; each choice is shown as it looks on the board',
      control: 'choice',
      choices: MINE_STYLE_CHOICES,
    }],
    ['mineSize', {
      field: 'mineSize',
      default: OWN_SIZE_PERCENT,
      valid: onScale(MINE_SIZE_SCALE),
      group: 'gameplay',
      label: 'mine size',
      describe: 'how large mines are drawn, as a percent of their style\u2019s own size; 100 is the largest because every style but classic is drawn nearly as wide as the square',
      control: 'slider',
      scale: MINE_SIZE_SCALE,
    }],
  ]);

  const FIELD_NAMES = Object.freeze([...SCHEMA_MAP.keys()]);
  const LOOK_FIELDS = Object.freeze([
    'numberDisplay', 'numberSize', 'flagStyle', 'flagSize', 'flagIntensity', 'mineStyle', 'mineSize',
  ]);
  const INPUT_FIELDS = Object.freeze([
    'leftClickFlags', 'actOnPress', 'ctrlChord', 'recoverEarlyMineMarkings', 'recoverEarlyChords', 'hoverStyle',
  ]);

  const DEFAULTS = Object.freeze(Object.fromEntries(
    FIELD_NAMES.map((name) => [name, SCHEMA_MAP.get(name).default])
  ));

  function fieldSchema(name) {
    const def = SCHEMA_MAP.get(name);
    if (def === undefined) throw new Error('unknown board setting: ' + name);
    return def;
  }

  function fromStored(stored) {
    const src = stored !== null && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
    const out = {};
    for (const name of FIELD_NAMES) {
      const def = SCHEMA_MAP.get(name);
      const raw = src[name];
      out[name] = def.valid(raw) ? raw : def.default;
    }
    const cellDef = SCHEMA_MAP.get('cellSize');
    out.savedCellSize = cellDef.valid(src.cellSize) ? src.cellSize : null;
    return out;
  }

  // Reads the player's board appearance and input preferences from the main
  // minesweeper-friendly IndexedDB when it already exists on this origin,
  // without creating or upgrading it when absent, closing immediately after.
  function readExisting() {
    return new Promise((resolve, reject) => {
      let existed = true;
      const req = indexedDB.open(GAME_DB_NAME);
      req.onupgradeneeded = (event) => {
        if (event.oldVersion === 0) {
          existed = false;
          event.target.transaction.abort();
        }
      };
      req.onerror = () => {
        if (existed) reject(new Error('the game database failed to open: ' + req.error));
        else resolve(fromStored(null));
      };
      req.onsuccess = () => {
        const gameDb = req.result;
        gameDb.onversionchange = () => gameDb.close();
        if (!existed || !gameDb.objectStoreNames.contains(USERDATA_STORE)) {
          gameDb.close();
          resolve(fromStored(null));
          return;
        }
        const tx = gameDb.transaction(USERDATA_STORE);
        const store = tx.objectStore(USERDATA_STORE);
        const legacy = store.get('settings');
        const perField = FIELD_NAMES.map((name) => [name, store.get(['settings', name])]);
        tx.oncomplete = () => {
          const merged = legacy.result !== null && typeof legacy.result === 'object' && !Array.isArray(legacy.result)
            ? { ...legacy.result } : {};
          for (const [name, request] of perField) {
            if (request.result !== undefined) merged[name] = request.result;
          }
          gameDb.close();
          resolve(fromStored(merged));
        };
        tx.onabort = () => {
          gameDb.close();
          reject(new Error('board settings failed to load: ' + (tx.error || 'transaction aborted')));
        };
      };
    });
  }

  return Object.freeze({
    GAME_DB_NAME,
    USERDATA_STORE,
    FIELD_NAMES,
    LOOK_FIELDS,
    INPUT_FIELDS,
    DEFAULTS,
    fieldSchema,
    fromStored,
    readExisting,
  });
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    BoardSettings,
    NUMBER_DISPLAY_CHOICES,
    MINE_STYLE_CHOICES,
    FLAG_STYLE_CHOICES,
    HOVER_STYLE_CHOICES,
    FLAG_SIZE_SCALE,
    FLAG_INTENSITY_SCALE,
    NUMBER_SIZE_SCALE,
    MINE_SIZE_SCALE,
    CELL_SIZE_CHOICES,
  };
}
