'use strict';

// The current game's state and the page's shared DOM handles. The game/
// scripts are classic scripts loaded in index.html order and share one
// global scope; this one loads first.

//-------CORE STATE-------

let config = { ...DIFFICULTIES.beginner };
let cells = [];            // {mine, revealed, flagged, adjacent}
let cellElements = [];
let gameState = 'ready';   // ready | playing | won | lost | lab (Board lab display)
let minesPlaced = false;
let flagsCount = 0;
let revealedCount = 0;
let startTime = 0;
let finalTimeMs = 0;
let timerInterval = null;
let boardChangingClicks = 0; // reveals, flags, flag removals, and accepted chords
let chordClicks = 0;   // accepted chords among those (the chord share numerator)
let noOpClicks = 0;    // board clicks that changed nothing
let inputActionCount = 0; // every accepted board input, including no-ops
let flagsPlaced = 0;   // flags the player placed (removals don't subtract)
let flagsRemoved = 0;  // flag states the player turned off; each placement
                       // and each removal is a separate board-changing click
let unusedCorrectFlags = 0; // win-only correct flags never consumed by a chord
let activeFlagEpisodes = new Map(); // cell index -> placement evaluation/use state
let flagEpisodes = []; // every placement, retained until the outcome is known
let gameSeed = null;    // 128-bit seed for placement and Guardian Angel redraws
let firstRevealIndex = null; // the game-starting reveal's cell on an unopened board
let gameRandom = null;  // the one deterministic random stream for this game
// Frozen per board at newGame so a mid-board settings import cannot make
// the finished record disagree with the placement that actually ran.
let gameGenerator = null;
let boardGeneratorBlocked = false;
let lastPlayableMode = 'standard';
let trialSession = null;   // userdata 'trial'; null when none stored
let trialPresentation = null; // current trial board, or null
let lastTrialReview = null;   // ended session waiting to be shown
let pregenBatch = null;       // ten seed-backed candidates in descending 3BV order
let pregenCurrent = null;     // rank/3BV of the candidate currently being played

// Press-preview state (held mouse button and last known viewport pointer)
let leftDown = false;
let rightDown = false;
let pressedIndices = [];
let lastPointerClientX = null;
let lastPointerClientY = null;
// Both-button chords (game/controls.js). chordGesture: both buttons have been
// down together since the left or right press that began the gesture (or a
// swapped-mode left chord press is held), so the left release chords and never
// reveals. pendingRightPress: a right press on an open cell, a no-op only if it
// ends without a left press joining it.
let chordGesture = false;
let pendingRightPress = null;
let pendingLeftChord = null;

//-------DOM-------

const boardElement = document.getElementById('board');
const faceButton = document.getElementById('face-button');
const mineCounter = document.getElementById('mine-counter');
const timerDisplay = document.getElementById('timer');
const resultSummary = document.getElementById('result-summary');
const resultStats = document.getElementById('result-stats');
const resultAnalysis = document.getElementById('result-analysis');
const pregenCharts = document.getElementById('pregen-charts');
const resultRanks = document.getElementById('result-ranks');
const gameArea = document.getElementById('game-area');
const gameFrame = document.getElementById('game-frame');
const scoresNav = document.getElementById('scores-nav');
const resultsBox = document.getElementById('results');
const mainElement = document.querySelector('main');
const pageLayout = document.getElementById('page-layout');
const pageHead = document.getElementById('page-head');
const topBar = document.getElementById('top-bar');
const topStage = document.getElementById('top-stage');
const gameSidebar = document.getElementById('game-sidebar');
const sideResults = document.getElementById('side-results');
const sideResize = document.getElementById('side-resize');
const underBoard = document.getElementById('under-board');
const topRight = document.getElementById('top-right');
const difficultyTabs = document.getElementById('difficulty-tabs');
const playModeSelect = document.getElementById('play-mode-select');
const modeOptions = document.getElementById('mode-options');
const customForm = document.getElementById('custom-form');
const boardGeneratorChoice = document.getElementById('board-generator');
const boardGeneratorSelect = document.getElementById('board-generator-select');
const generatorPlayControls = document.getElementById('generator-play-controls');
const generatorParamSummary = document.getElementById('generator-param-summary');
const generatorTuneBtn = document.getElementById('generator-tune-btn');
const generatorLabBtn = document.getElementById('generator-lab-btn');
const boardLabPanel = document.getElementById('board-lab-panel');
const guardianAngelLive = document.getElementById('guardian-angel-live');
// The status line beside the backup controls carries every area's
// progress and failure messages.
const backupStatus = document.getElementById('backup-status');
