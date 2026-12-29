'use strict';

// Interactive playable boards for guardian-angel-help.html.
// Every board runs live through GuardianAngel.certifyEntry / certifyEntries /
// redrawEntry, Solver.adjacentMap / layoutAgrees, Odds.analyzeView, and the
// shared BoardUI renderer driven by the player's saved board appearance and
// input preferences. Exported as GuardianAngelHelp for unit verification.

const GuardianAngelHelp = (() => {
  const EXAMPLES = [
    // --- Hero comparison pair (mounted side-by-side at the top of the page) ---
    {
      id: 'endgame-5050',
      group: 'protected-common',
      hero: 'protected',
      title: 'Boxed-in 50/50',
      verdict: 'protected',
      verdictText: 'Protected \u00b7 1 in 2 safe',
      rows: [
        '...*',
        '...#',
        '..MM',
        '....',
      ],
      labels: {},
      expectProtected: [[3, 0], [3, 1]],
      summary: 'One mine sits in the two covered squares at the top-right. Proven mines below wall them off, and every visible clue sees both squares identically.',
      detail: 'Either square opens safely. Opening the top-right square moves the mine and wins in one intervention.',
    },
    {
      id: 'safe-observer-5050',
      group: 'not-protected',
      hero: 'risk',
      title: '50/50 with a safe move',
      verdict: 'not-protected',
      verdictText: 'Not protected \u00b7 safe move exists',
      rows: [
        '...*',
        '...#',
        '..M#',
        '....',
      ],
      labels: {},
      expectUnprotected: [[3, 0], [3, 1], [3, 2]],
      summary: 'The same top-right pair still holds one mine, except the covered square below it is provably safe (the {c1} below it already touches a proven mine).',
      detail: 'Opening that safe square below reveals {c1} and settles the pair with zero risk. Opening the top-right square directly is not protected and detonates the mine.',
    },

    // --- Protected: Common situations ---
    {
      id: 'midgame-5050',
      group: 'protected-common',
      title: 'Boxed-in 50/50 mid-game',
      verdict: 'protected',
      verdictText: 'Protected \u00b7 1 in 2 safe',
      rows: [
        '....*',
        '....#',
        '...MM',
        '#*...',
        '##...',
      ],
      labels: {},
      expectProtected: [[4, 0], [4, 1]],
      expectUnprotected: [[0, 3], [1, 3], [0, 4], [1, 4]],
      summary: 'Active solvable squares remain at the bottom-left, yet the two covered squares at the top-right are already isolated by proven mines and the board edge.',
      detail: 'No later move at the bottom-left can touch that pair or change its mine count. Protection applies immediately without waiting for the endgame.',
    },
    {
      id: 'one-of-three',
      group: 'protected-common',
      title: '1 mine among 3 squares',
      verdict: 'protected',
      verdictText: 'Protected \u00b7 2 in 3 safe',
      rows: [
        '..M#*',
        '..M.#',
        '..MMM',
        '.....',
      ],
      labels: {},
      expectProtected: [[3, 0], [4, 0], [4, 1]],
      summary: 'The {c6} inside the walled-off corner already touches five proven mines, leaving one mine among the three covered squares while proven mines wall off every other side.',
      detail: 'Protection covers any forced equal-risk group, not only 50/50s. Each of the three squares carries the same 1-in-3 mine risk, so the first opening into the group is guaranteed safe.',
    },
    {
      id: 'shared-number-pairs',
      group: 'protected-common',
      title: 'Two 50/50s sharing a clue',
      verdict: 'protected',
      verdictText: 'Protected \u00b7 1 in 2 safe each',
      wide: true,
      rows: [
        '.M..M..',
        'M..M...',
        '.MMMMM.',
        '.M#.*..',
        '..*.#..',
      ],
      labels: { '2,3': '1', '2,4': '2', '4,3': '3', '4,4': '4' },
      expectProtected: [[2, 3], [2, 4], [4, 3], [4, 4]],
      summary: 'The right-hand {c1} puts one mine in {3}/{4}; the middle {c2} sees all four marked squares, forcing the other mine into {1}/{2}. Revealed squares sit physically between the two pairs, while proven mines wall off the top and left.',
      detail: 'Neither pair can reveal information about the other. Guardian Angel evaluates each pair independently as its own 50/50.',
    },

    // --- Protected: Complex and coupled situations ---
    {
      id: 'long-chain',
      group: 'protected-complex',
      title: 'Alternating 50/50 chain',
      verdict: 'protected',
      verdictText: 'Protected \u00b7 1 in 2 safe',
      wide: true,
      rows: [
        '...........',
        'MMMMMMMMMMM',
        '*.#.*.#.*.#',
      ],
      labels: { '0,2': '1', '2,2': '2', '4,2': '3', '6,2': '4', '8,2': '5', '10,2': '6' },
      expectProtected: [[0, 2], [2, 2], [4, 2], [6, 2], [8, 2], [10, 2]],
      summary: 'Each {c4} in the corridor links its two unknown neighbors: one mine in {1}/{2}, one in {2}/{3}, and so on across all six squares. Only two full layouts fit: mines at {1}, {3}, {5} or mines at {2}, {4}, {6}.',
      detail: 'The entire six-square chain is one forced 50/50. Opening any marked square is guaranteed safe; learning it is clear immediately settles the remaining five.',
    },
    {
      id: 'mine-count-corner',
      group: 'protected-complex',
      title: 'Corner 50/50 finished by the mine total',
      verdict: 'protected',
      verdictText: 'Protected \u00b7 1 in 2 safe',
      rows: [
        '.M*#..',
        '.M#*..',
        '.M..M.',
        '...M..',
      ],
      labels: { '2,0': '1', '3,0': '2', '2,1': '3', '3,1': '4' },
      expectProtected: [[2, 0], [3, 0], [2, 1], [3, 1]],
      summary: 'The right-hand {c1} and {c2} put one mine in {2}/{4}; the {c4} and {c3} below put one mine in {3}/{4}. By clues alone, either {4} holds one mine or {2} and {3} hold two. Square {1} touches no clue.',
      detail: 'Two mines remain on the board, leaving only two layouts: {2} + {3} or {1} + {4}. All four squares have 50% mine risk and qualify as one protected guess.',
    },
    {
      id: 'corner-and-chain',
      group: 'protected-complex',
      title: 'Corner 50/50 touching a 4-square alternating loop',
      verdict: 'protected',
      verdictText: 'Protected \u00b7 1 in 2 safe',
      rows: [
        '....*#',
        'MM..#*',
        '..#*..',
        '..*#..',
      ],
      labels: { '4,0': '1', '5,0': '2', '4,1': '3', '5,1': '4', '2,2': '5', '3,2': '6', '2,3': '7', '3,3': '8' },
      expectProtected: [[4, 0], [5, 0], [4, 1], [5, 1], [2, 2], [3, 2], [2, 3], [3, 3]],
      summary: 'A mine-count corner at the top-right ({1}\u2013{4}) meets a 4-square alternating loop below ({5}\u2013{8}) diagonally at {3} and {6}. Each side can inform the other, and neither can be settled from outside.',
      detail: 'Together the eight squares allow four layouts, all with four mines and 50% risk on every square. Opening {3} or {6} solves all eight squares in one intervention.',
    },
    {
      id: 'touching-5050s',
      group: 'protected-complex',
      title: 'Two diagonally touching 50/50s',
      verdict: 'protected',
      verdictText: 'Protected \u00b7 1 in 2 safe',
      rows: [
        '......',
        '..MMM.',
        '...*..',
        '.M.#..',
        '..MM*#',
        '...M..',
        '......',
      ],
      labels: { '3,2': '1', '3,3': '2', '4,4': '3', '5,4': '4' },
      expectProtected: [[3, 2], [3, 3], [4, 4], [5, 4]],
      summary: '{1}/{2} holds one mine and {3}/{4} holds one mine, and {2} touches {3} diagonally. Neither pair is isolated alone because opening {3} settles {1}/{2} and opening {2} settles {3}/{4}. Together all four squares are walled off with 50% risk on each.',
      detail: 'Square choice still matters for intervention count: opening {2} or {3} reveals a number that solves all four squares in one intervention, whereas opening {1} or {4} leaves a second standalone 50/50 (two interventions).',
    },
    {
      id: 'triple-touching',
      group: 'protected-complex',
      title: 'Three mutually blocking 50/50s',
      verdict: 'protected',
      verdictText: 'Protected \u00b7 1 in 2 safe',
      rows: [
        '.........',
        '..MMM....',
        '...*.....',
        '.M.#..MM.',
        '..MM*#MM.',
        '...M..*..',
        '......#..',
        '.....MMM.',
        '.........',
      ],
      labels: { '3,2': '1', '3,3': '2', '4,4': '3', '5,4': '4', '6,5': '5', '6,6': '6' },
      expectProtected: [[3, 2], [3, 3], [4, 4], [5, 4], [6, 5], [6, 6]],
      summary: 'Three 50/50 pairs ({1}/{2}, {3}/{4}, {5}/{6}) meet diagonally: {2} touches {3} and {4} touches {5}. None stands alone, yet all six squares together are walled off with eight equal-odds layouts (3 mines among 6 squares).',
      detail: 'The mutual-blocking rule scales to clusters of any size. Opening {2} or {5} solves all six squares in one intervention half the time (1.5 expected), whereas opening {1}, {3}, {4}, or {6} always leaves another 50/50 (2 interventions).',
    },
    {
      id: 'two-coupled-corners',
      group: 'protected-complex',
      title: 'Two separate corners linked only by the mine total',
      verdict: 'protected',
      verdictText: 'Protected \u00b7 1 in 2 safe',
      wide: true,
      rows: [
        '.M*#..',
        '.M#*..',
        '.M..M.',
        '...M..',
      ].map((r) => r + '.' + r.split('').reverse().join('')),
      labels: {},
      expectProtected: [[2, 0], [3, 0], [2, 1], [3, 1], [9, 0], [10, 0], [9, 1], [10, 1]],
      summary: 'Two identical 2\u00d72 corners sit on opposite sides of the board with four mines left across all eight squares. Neither corner has a fixed mine count on its own (each can hold 1, 2, or 3 mines across the six joint layouts).',
      detail: 'Even though the two corners never touch, the board mine total couples them into one forced group where all eight squares carry exact 50% mine risk. The first entry is protected.',
    },

    // --- Protected: Large blind areas ---
    {
      id: 'corner-3-blind',
      group: 'protected-large',
      title: 'Corner 3 leaving a large untouched board',
      verdict: 'protected',
      verdictText: 'Protected \u00b7 95 in 116 safe (first click)',
      wide: true,
      rows: (() => {
        const g = Array.from({ length: 10 }, () => new Array(12).fill('#'));
        g[0][0] = '.';
        g[0][1] = 'M';
        g[1][0] = 'M';
        g[1][1] = 'M';
        const pts = [
          [0, 5], [0, 10], [1, 7], [2, 3], [2, 9], [3, 1], [3, 6],
          [3, 11], [4, 4], [4, 8], [5, 2], [5, 10], [6, 0], [6, 5],
          [6, 9], [7, 3], [7, 7], [8, 1], [8, 11], [9, 4], [9, 8],
        ];
        for (const [y, x] of pts) g[y][x] = '*';
        return g.map((r) => r.join(''));
      })(),
      labels: {},
      expectProtected: [[6, 5], [11, 9], [2, 0]],
      summary: 'The opening corner shows {c3}, proving all three neighbors are mines and revealing nothing about the remaining 116 squares holding 21 mines. Every untouched square has the exact same 21-in-116 risk.',
      detail: 'Like the safe opening click of a fresh board, the first move anywhere in this 116-square blind region is guaranteed safe. Once that opening shows a number, normal risk resumes.',
    },
    {
      id: 'disconnected-blind-islands',
      group: 'protected-large',
      title: 'Separate walled-off untouched rooms sharing one mine count',
      verdict: 'protected',
      verdictText: 'Protected \u00b7 11 in 15 safe (first click)',
      wide: true,
      rows: [
        '#*#M...M#*',
        '###M...M##',
        '*##M...M*#',
        'MMMM...MMM',
        '..........',
      ],
      labels: {},
      expectProtected: [[0, 0], [1, 0], [2, 2], [8, 0], [9, 2]],
      summary: 'Proven mines wall off a 3\u00d73 room on the left and a 2\u00d73 room on the right. Four mines sit somewhere among the 15 untouched squares, with no clues touching either room.',
      detail: 'Even though the two rooms are physically disconnected, every square across both rooms carries the same 4-in-15 risk and nothing outside can inform either room. The first move into either room is guaranteed safe.',
    },

    // --- Not protected: Where risk stays real ---
    {
      id: 'open-field-corner-1',
      group: 'not-protected',
      title: 'Early-game open field (corner 1)',
      verdict: 'not-protected',
      verdictText: 'Not protected \u00b7 real risk',
      wide: true,
      rows: (() => {
        const g = Array.from({ length: 7 }, () => new Array(10).fill('#'));
        g[0][0] = '.';
        g[1][1] = '*';
        const pts = [
          [0, 5], [0, 9], [1, 6], [2, 2], [2, 8], [3, 0],
          [3, 5], [4, 3], [4, 9], [5, 1], [5, 6], [6, 4], [6, 8],
        ];
        for (const [y, x] of pts) g[y][x] = '*';
        return g.map((r) => r.join(''));
      })(),
      labels: {},
      expectUnprotected: [[1, 0], [1, 1], [5, 3], [9, 6]],
      summary: 'No provably safe square exists, so you must gamble somewhere. However, the three neighbors of the corner {c1} have 33% mine risk while the 66 open-field squares have 20% risk, and opening the field can inform the corner.',
      detail: 'Choosing where to explore on an open random board is normal Minesweeper skill. Guardian Angel does not protect open-field gambles.',
    },
    {
      id: 'open-flank-pair',
      group: 'not-protected',
      title: 'Pair that outside play can still settle',
      verdict: 'not-protected',
      verdictText: 'Not protected \u00b7 real risk',
      rows: [
        '..##*',
        '..*##',
        '.MM##',
        '...##',
      ],
      labels: { '2,0': '1', '2,1': '2' },
      expectUnprotected: [[2, 0], [2, 1], [3, 2], [3, 3]],
      summary: '{1} and {2} hold one mine and look like a boxed-in 50/50 from the left, yet the board continues to the right. The bottom {c2} already touches two proven mines, proving the two covered squares to its right are safe.',
      detail: 'Opening the safe squares on the right flank works up to the pair and settles whether {1} or {2} is mined without guessing. Opening {1} or {2} early is real risk.',
    },
    {
      id: 'one-way-dependency',
      group: 'not-protected',
      title: 'One-way dependency between two 50/50s',
      verdict: 'mixed',
      verdictText: 'Lower pair protected \u00b7 upper pair real risk',
      rows: [
        '.*..',
        '.#M.',
        '*#M.',
        '..M.',
        '....',
      ],
      labels: { '1,0': '1', '1,1': '2', '0,2': '3', '1,2': '4' },
      expectProtected: [[0, 2], [1, 2]],
      expectUnprotected: [[1, 0], [1, 1]],
      summary: '{1}/{2} holds one mine and {3}/{4} holds one mine. Both {3} and {4} touch {2} (and not {1}), so opening either one safely settles {1}/{2}. In the other direction, {2} touches both {3} and {4} together, so opening {2} cannot tell them apart.',
      detail: 'Because {3}/{4} is self-contained while {1}/{2} depends on it, only {3} and {4} are protected. Opening {3} or {4} first solves {1}/{2} safely; opening {1} or {2} directly is real risk.',
    },
    {
      id: 'unequal-odds-touching',
      group: 'not-protected',
      title: 'Walled-off touching groups with unequal risk',
      verdict: 'not-protected',
      verdictText: 'Not protected \u00b7 50% vs 33% risk',
      wide: true,
      rows: [
        '......',
        '..MMM.',
        '...*..',
        '.M.#MM',
        '..MM*#',
        '...M.#',
      ],
      labels: { '3,2': '1', '3,3': '2', '4,4': '3', '5,4': '4', '5,5': '5' },
      expectUnprotected: [[3, 2], [3, 3], [4, 4], [5, 4], [5, 5]],
      summary: '{1}/{2} holds 1 mine in 2 squares (50% risk), {3}/{4}/{5} holds 1 mine in 3 squares (33% risk), and {2} touches {3} diagonally (and not {4} or {5}). Opening {2} informs the triple and opening {3} informs the pair, so the two groups block each other in both directions.',
      detail: 'Because the coupled cluster has unequal odds ({3}, {4}, and {5} are strictly safer than {1} and {2}), neither group is protected. Spotting the safer side stays real Minesweeper.',
    },
    {
      id: 'global-count-short-circuit',
      group: 'not-protected',
      title: 'Blind room linked by mine total to an uneven frontier',
      verdict: 'not-protected',
      verdictText: 'Not protected \u00b7 global count links them',
      wide: true,
      rows: [
        '#M...M*#..',
        '#M...M#*..',
        'MM...M..M.',
        '........M.',
      ],
      labels: { '0,0': '1', '0,1': '2', '6,0': '3', '7,0': '4', '6,1': '5', '7,1': '6' },
      expectUnprotected: [[0, 0], [0, 1], [6, 0], [7, 0], [6, 1], [7, 1]],
      summary: '{1} and {2} sit in a walled-off blind room on the left, while the right-hand corner ({3}\u2013{6}) can hold either one or two mines depending on {6} vs {4}/{5}. Two mines remain across all six marked squares.',
      detail: 'Global mine counting couples the blind room to the uneven right-hand frontier with unequal odds (25% on {1}\u2013{5} vs 75% on {6}). Neither area is protected while the frontier can still shift the mine count.',
    },
    {
      id: 'provable-mine',
      group: 'not-protected',
      title: 'Provable mine (1-2-1)',
      verdict: 'not-protected',
      verdictText: 'Not protected \u00b7 deduction mistake',
      rows: [
        '...',
        '...',
        '*#*',
      ],
      labels: {},
      expectUnprotected: [[0, 2], [1, 2], [2, 2]],
      summary: 'In a classic 1-2-1, the visible numbers already prove the two outer bottom squares are mines and the middle square is safe.',
      detail: 'Opening any square that the visible numbers and mine total already prove is a mine is a player mistake, never protected.',
    },
    {
      id: 'chord-never-protected',
      group: 'not-protected',
      title: 'Chords and wrong flags are never protected',
      verdict: 'mixed',
      verdictText: 'Plain opening protected \u00b7 chord kills',
      rows: [
        '...*',
        '...w',
        '..MM',
        '....',
      ],
      labels: {},
      expectProtected: [[3, 0], [3, 1]],
      isChordExample: true,
      summary: 'This is the same boxed-in 50/50 shown at the top of the page, except a wrong flag sits on the lower square of the pair, making the adjacent {c1} appear satisfied.',
      detail: 'Opening the top-right square directly (or unflagging and opening the lower square) is protected. Chording the {c1} opens the top-right square without protection and detonates the mine, because flags are player claims rather than board facts.',
    },
  ];

  function parseExample(spec) {
    const height = spec.rows.length;
    const width = spec.rows[0].length;
    const mines = [];
    const revealed = [];
    const flagged = [];
    for (const row of spec.rows) {
      if (row.length !== width) throw new Error('ragged board in ' + spec.id);
      for (const ch of row) {
        if (!'.*#Mw'.includes(ch)) throw new Error('bad board char ' + ch + ' in ' + spec.id);
        mines.push(ch === '*' || ch === 'M');
        revealed.push(ch === '.');
        flagged.push(ch === 'M' || ch === 'w');
      }
    }
    const mineTotal = mines.filter(Boolean).length;
    const adjacent = mines.map((mine, i) => (mine ? 0
      : GuardianAngel.neighbors(i, width, height).filter((n) => mines[n]).length));
    return { width, height, mines, revealed, flagged, mineTotal, adjacent };
  }

  function formatInterventionCount(count) {
    if (count === 1) return 'once';
    if (count === 2) return 'twice';
    return count + ' times';
  }

  function createRng(seedNum) {
    const hex = (seedNum >>> 0).toString(16).padStart(8, '0')
      + ((Math.imul(seedNum, 2654435761) >>> 0).toString(16).padStart(8, '0'))
      + 'a5c39f217b4e6d80';
    return GameRandom.fromSeed(hex);
  }

  // Renders `{1}`..`{9}` reference tokens as outlined circle badges matching
  // `.cell-ref-badge`, and `{c1}`..`{c8}` clue tokens in the player's chosen
  // numberDisplay mode (colored digit, colored letter A-H, or colored dot + count).
  function appendAnnotatedText(el, text, boardPrefs) {
    const mode = boardPrefs ? boardPrefs.numberDisplay : 'numbers';
    const parts = text.split(/(\{(?:c[1-8]|[1-9])\})/g);
    for (const part of parts) {
      if (part.length === 3 && part[0] === '{' && part[2] === '}') {
        const badge = document.createElement('span');
        badge.className = 'ga-ref-pill';
        badge.textContent = part[1];
        el.appendChild(badge);
      } else if (part.length === 4 && part.startsWith('{c') && part[3] === '}') {
        const n = Number(part[2]);
        const clue = document.createElement('strong');
        clue.className = 'ga-clue n' + n;
        if (mode === 'letters') {
          clue.textContent = String.fromCharCode(64 + n);
        } else if (mode === 'dots') {
          const dot = document.createElement('span');
          dot.className = 'ga-clue-dot';
          clue.append(dot, String(n));
        } else {
          clue.textContent = String(n);
        }
        el.appendChild(clue);
      } else if (part.length > 0) {
        el.appendChild(document.createTextNode(part));
      }
    }
  }

  function mountBoard(spec, container, boardPrefs) {
    const parsed = parseExample(spec);
    const { width, height, mineTotal } = parsed;
    const cellPx = spec.hero ? 34 : (width >= 11 ? 24 : (width >= 9 ? 26 : 28));

    const card = document.createElement('article');
    card.className = 'ga-card'
      + (spec.wide ? ' ga-card-wide' : '')
      + (spec.hero ? ' ga-hero-card ga-hero-' + spec.hero : '');
    card.id = 'example-' + spec.id;

    const head = document.createElement('div');
    head.className = 'ga-card-head';
    const title = document.createElement(spec.hero ? 'h2' : 'h3');
    title.className = 'ga-card-title';
    title.textContent = spec.title;
    const verdict = document.createElement('span');
    verdict.className = 'ga-verdict-tag ' + (
      spec.verdict === 'protected' ? 'ga-verdict-save'
        : spec.verdict === 'not-protected' ? 'ga-verdict-kill'
          : 'ga-verdict-mixed'
    );
    verdict.textContent = spec.verdictText;
    head.append(title, verdict);

    const body = document.createElement('div');
    body.className = 'ga-card-body';

    const boardPane = document.createElement('div');
    boardPane.className = 'ga-board-pane';

    const toolbar = document.createElement('div');
    toolbar.className = 'ga-board-toolbar';
    const minesLeftEl = document.createElement('span');
    minesLeftEl.className = 'ga-mines-left';

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'ui-button';
    resetBtn.textContent = 'Reset';

    const showBtn = document.createElement('button');
    showBtn.type = 'button';
    showBtn.className = 'ui-button';
    showBtn.setAttribute('aria-pressed', 'false');
    showBtn.textContent = 'Show protected';

    toolbar.append(minesLeftEl, resetBtn, showBtn);

    const scrollWrap = document.createElement('div');
    scrollWrap.className = 'ga-board-scroll';

    const frame = document.createElement('div');
    frame.className = 'board-grid-frame';

    const grid = document.createElement('div');
    const cellEls = BoardUI.createGrid(grid, width, height, cellPx);
    BoardUI.applyLook(grid, boardPrefs);
    frame.appendChild(grid);
    scrollWrap.appendChild(frame);

    const statusEl = document.createElement('div');
    statusEl.className = 'ga-status';
    statusEl.setAttribute('aria-live', 'polite');

    boardPane.append(toolbar, scrollWrap, statusEl);

    const textPane = document.createElement('div');
    textPane.className = 'ga-text-pane';
    const p1 = document.createElement('p');
    appendAnnotatedText(p1, spec.summary, boardPrefs);
    const p2 = document.createElement('p');
    appendAnnotatedText(p2, spec.detail, boardPrefs);
    textPane.append(p1, p2);

    body.append(boardPane, textPane);
    card.append(head, body);
    container.appendChild(card);

    let resetCount = 0;
    let showProtected = false;
    let mines = [];
    let adjacent = [];
    let revealed = [];
    let flagged = [];
    let state = 'playing'; // 'playing' | 'won' | 'lost'
    let explodedIndex = -1;
    let interventions = 0;
    let rng = createRng(1);
    let inputBinding = null;

    function currentView() {
      return {
        width,
        height,
        mines: mineTotal,
        revealed: revealed.slice(),
        adjacent: adjacent.slice(),
      };
    }

    function recomputeAdjacent() {
      adjacent = Solver.adjacentMap(width, height, mines);
    }

    function floodReveal(start) {
      const stack = [start];
      while (stack.length > 0) {
        const i = stack.pop();
        if (revealed[i] || flagged[i] || mines[i]) continue;
        revealed[i] = true;
        if (adjacent[i] === 0) {
          for (const nb of GuardianAngel.neighbors(i, width, height)) {
            if (!revealed[nb] && !flagged[nb]) stack.push(nb);
          }
        }
      }
    }

    function countSafeRemaining() {
      let left = 0;
      for (let i = 0; i < mines.length; i++) if (!mines[i] && !revealed[i]) left++;
      return left;
    }

    function setStatus(text, tone) {
      statusEl.textContent = text;
      statusEl.className = 'ga-status' + (tone ? ' ga-status-' + tone : '');
    }

    function render() {
      let flags = 0;
      for (let i = 0; i < flagged.length; i++) if (flagged[i]) flags++;
      const left = mineTotal - flags;
      minesLeftEl.textContent = (left === 1 ? '1 mine left' : left + ' mines left');

      let protectedSet = null;
      if (showProtected && state === 'playing') {
        const covered = [];
        for (let i = 0; i < revealed.length; i++) if (!revealed[i]) covered.push(i);
        protectedSet = GuardianAngel.certifyEntries(currentView(), covered);
      }

      for (let i = 0; i < cellEls.length; i++) {
        const el = cellEls[i];
        const x = i % width;
        const y = (i - x) / width;
        const key = x + ',' + y;
        const refBadge = spec.labels && spec.labels[key];

        if (revealed[i]) {
          let extraClass = '';
          const n = adjacent[i];
          if (n > 0 && state === 'playing') {
            const nbs = GuardianAngel.neighbors(i, width, height);
            const flagCount = nbs.filter((nb) => flagged[nb]).length;
            const coveredUnflagged = nbs.some((nb) => !revealed[nb] && !flagged[nb]);
            if (flagCount === n && coveredUnflagged) extraClass = 'chordable';
          }
          BoardUI.paintCell(el, { kind: 'open', adjacent: n }, boardPrefs, extraClass ? { extraClass } : undefined);
        } else if (state === 'lost') {
          if (i === explodedIndex) {
            BoardUI.paintCell(el, { kind: 'mine-hit' }, boardPrefs);
          } else if (mines[i] && !flagged[i]) {
            BoardUI.paintCell(el, { kind: 'mine' }, boardPrefs);
          } else if (!mines[i] && flagged[i]) {
            BoardUI.paintCell(el, { kind: 'wrong-flag' }, boardPrefs);
          } else if (flagged[i]) {
            BoardUI.paintCell(el, { kind: 'flag' }, boardPrefs);
          } else {
            BoardUI.paintCell(el, { kind: 'covered' }, boardPrefs);
          }
        } else {
          const extraClass = protectedSet !== null && protectedSet.has(i) ? 'protected-mark' : '';
          if (flagged[i]) {
            BoardUI.paintCell(el, { kind: 'flag' }, boardPrefs, extraClass ? { extraClass } : undefined);
          } else {
            BoardUI.paintCell(el, { kind: 'covered', refBadge }, boardPrefs, extraClass ? { extraClass } : undefined);
          }
        }
      }
    }

    function checkWin() {
      if (countSafeRemaining() === 0) {
        state = 'won';
        for (let i = 0; i < mines.length; i++) if (mines[i]) flagged[i] = true;
        setStatus(
          interventions > 0
            ? 'Solved \u2014 Guardian Angel intervened ' + formatInterventionCount(interventions) + '.'
            : 'Solved \u2014 0 interventions.',
          'save'
        );
        return true;
      }
      return false;
    }

    function openCell(index) {
      if (state !== 'playing' || revealed[index] || flagged[index]) return;
      const view = currentView();
      const cert = GuardianAngel.certifyEntry(view, index);
      let wasProtected = false;
      let preRiskText = '';

      if (cert !== null) {
        wasProtected = true;
        interventions++;
        const redrawn = GuardianAngel.redrawEntry(cert, index, mines, rng);
        if (!Solver.layoutAgrees(view, redrawn) || redrawn[index]) {
          throw new Error('Guardian Angel redraw contradicted visible numbers in ' + spec.id);
        }
        mines = redrawn;
        recomputeAdjacent();
      } else {
        const structure = GuardianAngel.buildStructure(view);
        if (structure.facts.get(index) === 2) {
          preRiskText = 'proven safe';
        } else if (structure.facts.get(index) === 1) {
          preRiskText = 'proven mine';
        } else {
          const odds = Odds.analyzeView(view, { structure });
          const pct = Math.round(odds.pMine[index] * 100);
          preRiskText = pct + '% mine risk';
        }
      }

      if (mines[index]) {
        state = 'lost';
        explodedIndex = index;
        setStatus(
          'Not protected \u2014 mine hit (' + (preRiskText || 'real risk') + ').',
          'kill'
        );
        render();
        return;
      }

      floodReveal(index);
      if (!checkWin()) {
        if (wasProtected) {
          setStatus(
            'Protected by Guardian Angel (' + interventions
              + (interventions === 1 ? ' intervention' : ' interventions')
              + ') \u2014 safe.',
            'save'
          );
        } else if (preRiskText === 'proven safe') {
          setStatus('Proven safe \u2014 opened with no risk.', '');
        } else {
          setStatus(
            'Not protected \u2014 opened safely (' + preRiskText + ').',
            ''
          );
        }
      }
      render();
    }

    function chordCell(index) {
      if (state !== 'playing' || !revealed[index] || adjacent[index] === 0) return;
      const nbs = GuardianAngel.neighbors(index, width, height);
      const flagCount = nbs.filter((nb) => flagged[nb]).length;
      if (flagCount !== adjacent[index]) return;
      const targets = nbs.filter((nb) => !revealed[nb] && !flagged[nb]);
      if (targets.length === 0) return;

      for (const target of targets) {
        if (mines[target]) {
          state = 'lost';
          explodedIndex = target;
          setStatus('Chord hit a mine \u2014 chords are never protected.', 'kill');
          render();
          return;
        }
      }
      for (const target of targets) {
        floodReveal(target);
      }
      if (!checkWin()) {
        setStatus('Chord opened ' + targets.length + (targets.length === 1 ? ' square.' : ' squares.'), '');
      }
      render();
    }

    function toggleFlag(index) {
      if (state !== 'playing' || revealed[index]) return;
      flagged[index] = !flagged[index];
      render();
    }

    function reset() {
      resetCount++;
      mines = parsed.mines.slice();
      adjacent = parsed.adjacent.slice();
      revealed = parsed.revealed.slice();
      flagged = parsed.flagged.slice();
      state = 'playing';
      explodedIndex = -1;
      interventions = 0;
      rng = createRng(resetCount * 2654435761 + spec.id.length * 97);
      setStatus('', '');
      render();
      if (inputBinding) {
        inputBinding.clearPresses();
        inputBinding.refreshHover();
      }
    }

    inputBinding = BoardUI.bindInput(grid, cellEls, {
      getControls: () => boardPrefs,
      isActive: () => state === 'playing',
      getCell: (i) => ({
        revealed: revealed[i],
        flagged: flagged[i],
        exploded: i === explodedIndex,
        adjacent: adjacent[i],
      }),
      neighbors: (i) => GuardianAngel.neighbors(i, width, height),
      onOpen: openCell,
      onFlag: toggleFlag,
      onChord: chordCell,
    });

    resetBtn.addEventListener('click', reset);

    showBtn.addEventListener('click', () => {
      showProtected = !showProtected;
      showBtn.setAttribute('aria-pressed', showProtected ? 'true' : 'false');
      if (state === 'playing') {
        if (showProtected) {
          const covered = [];
          for (let i = 0; i < revealed.length; i++) if (!revealed[i]) covered.push(i);
          const count = GuardianAngel.certifyEntries(currentView(), covered).size;
          if (count === 0 && (statusEl.textContent === '' || statusEl.textContent === '0 protected squares in this position.')) {
            setStatus('0 protected squares in this position.', '');
          }
        } else if (statusEl.textContent === '0 protected squares in this position.') {
          setStatus('', '');
        }
      }
      render();
      inputBinding.refreshHover();
    });

    reset();
  }

  async function initPage() {
    if (typeof document === 'undefined') return;
    let boardPrefs;
    try {
      boardPrefs = await BoardSettings.readExisting();
    } catch (error) {
      const status = document.getElementById('ga-help-status');
      if (status) {
        status.textContent = 'Saved board preferences could not be loaded: ' + error.message;
        status.hidden = false;
      }
      throw error;
    }

    BoardUI.applyLook(document.documentElement, boardPrefs);

    const heroContainer = document.getElementById('ga-hero-compare');
    const containers = {
      'protected-common': document.getElementById('ga-grid-common'),
      'protected-complex': document.getElementById('ga-grid-complex'),
      'protected-large': document.getElementById('ga-grid-large'),
      'not-protected': document.getElementById('ga-grid-unprotected'),
    };

    const groupCounts = {
      'protected-common': 0,
      'protected-complex': 0,
      'protected-large': 0,
      'not-protected': 0,
    };

    for (const spec of EXAMPLES) {
      if (spec.hero) {
        if (heroContainer) mountBoard(spec, heroContainer, boardPrefs);
      } else {
        const mount = containers[spec.group];
        if (mount) {
          mountBoard(spec, mount, boardPrefs);
          groupCounts[spec.group]++;
        }
      }
    }

    const nav = document.getElementById('ga-jump-nav');
    if (nav) {
      for (const link of nav.querySelectorAll('a[data-group]')) {
        const group = link.dataset.group;
        if (group && Object.prototype.hasOwnProperty.call(groupCounts, group)) {
          link.textContent = link.textContent + ' (' + groupCounts[group] + ')';
        }
      }
    }

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        location.href = 'index.html';
      }
    });
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initPage);
    } else {
      initPage();
    }
  }

  return { EXAMPLES, parseExample };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = GuardianAngelHelp;
}
