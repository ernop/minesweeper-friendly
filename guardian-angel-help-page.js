'use strict';

// Interactive playable boards for guardian-angel-help.html.
// Every board runs live through GuardianAngel.certifyEntry / certifyEntries /
// redrawEntry, Solver.adjacentMap / layoutAgrees, and Odds.analyzeView — no
// hardcoded outcomes. Exported as GuardianAngelHelp for unit verification.

const GuardianAngelHelp = (() => {
  const EXAMPLES = [
    // --- Protected: Common situations ---
    {
      id: 'endgame-5050',
      group: 'protected-common',
      title: 'Endgame 50/50',
      verdict: 'protected',
      verdictText: 'Protected · 1 in 2 safe',
      rows: [
        '...*',
        '...#',
        '..MM',
        '....',
      ],
      labels: { '3,0': 'A', '3,1': 'B' },
      expectProtected: [[3, 0], [3, 1]],
      summary: 'One mine remains in A or B at the edge of the board. The two proven mines below wall them off, and every visible number sees A and B identically.',
      detail: 'Nothing else on the board can break the tie. Opening either A or B is guaranteed safe and counts as one intervention.',
    },
    {
      id: 'midgame-5050',
      group: 'protected-common',
      title: 'Boxed-in 50/50 mid-game',
      verdict: 'protected',
      verdictText: 'Protected · 1 in 2 safe',
      rows: [
        '....*',
        '....#',
        '...MM',
        '#*...',
        '##...',
      ],
      labels: { '4,0': 'A', '4,1': 'B' },
      expectProtected: [[4, 0], [4, 1]],
      expectUnprotected: [[0, 3], [1, 3], [0, 4], [1, 4]],
      summary: 'Active solvable squares remain at the bottom-left, yet A and B at the top-right are already isolated by proven mines and the board edge.',
      detail: 'No later move in the bottom-left can touch A or B or change the mine count between them. Protection applies immediately without waiting for the endgame.',
    },
    {
      id: 'one-of-three',
      group: 'protected-common',
      title: '1 mine among 3 squares',
      verdict: 'protected',
      verdictText: 'Protected · 2 in 3 safe',
      rows: [
        '..M#*',
        '..M.#',
        '..MMM',
        '.....',
      ],
      labels: { '3,0': 'A', '4,0': 'B', '4,1': 'C' },
      expectProtected: [[3, 0], [4, 0], [4, 1]],
      summary: 'The 6 inside the walled-off corner already touches five proven mines, leaving one mine among A, B, and C, while proven mines wall off every other side.',
      detail: 'Protection covers any forced equal-risk group, not only 50/50s. Each square carries the same 1-in-3 mine risk, so the first opening into the group is guaranteed safe.',
    },
    {
      id: 'shared-number-pairs',
      group: 'protected-common',
      title: 'Two 50/50s sharing a number',
      verdict: 'protected',
      verdictText: 'Protected · 1 in 2 safe each',
      rows: [
        '.M..M..',
        'M..M...',
        '.MMMMM.',
        '.M#.*..',
        '..*.#..',
      ],
      labels: { '2,3': 'A', '2,4': 'B', '4,3': 'C', '4,4': 'D' },
      expectProtected: [[2, 3], [2, 4], [4, 3], [4, 4]],
      summary: 'The right-hand 1 puts one mine in C/D; the middle 2 sees all four squares, which forces the other mine into A/B. The revealed 5 and 2 sit physically between the two pairs, while proven mines wall off the top and left.',
      detail: 'Neither pair can reveal information about the other. Guardian Angel evaluates each pair independently as its own 50/50.',
    },

    // --- Protected: Complex and coupled situations ---
    {
      id: 'long-chain',
      group: 'protected-complex',
      title: 'Alternating 50/50 chain',
      verdict: 'protected',
      verdictText: 'Protected · 1 in 2 safe',
      wide: true,
      rows: [
        '...........',
        'MMMMMMMMMMM',
        '*.#.*.#.*.#',
      ],
      labels: { '0,2': 'A', '2,2': 'B', '4,2': 'C', '6,2': 'D', '8,2': 'E', '10,2': 'F' },
      expectProtected: [[0, 2], [2, 2], [4, 2], [6, 2], [8, 2], [10, 2]],
      summary: 'Each 4 in the corridor links its two unknown neighbors: one mine in A/B, one in B/C, and so on across six squares. Only two full layouts fit: mines at A, C, E or mines at B, D, F.',
      detail: 'The entire six-square chain is one forced 50/50. Opening any square in the chain is guaranteed safe; learning that square is clear immediately settles the remaining five.',
    },
    {
      id: 'mine-count-corner',
      group: 'protected-complex',
      title: 'Corner 50/50 finished by the mine total',
      verdict: 'protected',
      verdictText: 'Protected · 1 in 2 safe',
      rows: [
        '.M*#..',
        '.M#*..',
        '.M..M.',
        '...M..',
      ],
      labels: { '2,0': 'A', '3,0': 'B', '2,1': 'C', '3,1': 'D' },
      expectProtected: [[2, 0], [3, 0], [2, 1], [3, 1]],
      summary: 'The right-hand 1 and 2 put one mine in B/D; the 4 and 3 below put one mine in C/D. By numbers alone, either D holds one mine or B and C hold two. Square A touches no number.',
      detail: 'Two mines remain on the board, which leaves only two layouts: {B, C} or {A, D}. All four squares have 50% mine risk and qualify as one protected guess.',
    },
    {
      id: 'corner-and-chain',
      group: 'protected-complex',
      title: 'Corner 50/50 touching a 4-square alternating loop',
      verdict: 'protected',
      verdictText: 'Protected · 1 in 2 safe',
      rows: [
        '....*#',
        'MM..#*',
        '..#*..',
        '..*#..',
      ],
      labels: { '4,0': 'A', '5,0': 'B', '4,1': 'C', '5,1': 'D', '2,2': 'E', '3,2': 'F', '2,3': 'G', '3,3': 'H' },
      expectProtected: [[4, 0], [5, 0], [4, 1], [5, 1], [2, 2], [3, 2], [2, 3], [3, 3]],
      summary: 'A mine-count corner at the top-right (A-D) meets a 4-square alternating loop at the bottom-center (E-H) diagonally at C and F. Each side can distinguish the other, and neither can be settled from outside.',
      detail: 'Together the eight squares allow four layouts, all with four mines and 50% risk on every square. Opening C or F solves all eight squares in one intervention.',
    },
    {
      id: 'touching-5050s',
      group: 'protected-complex',
      title: 'Two diagonally touching 50/50s',
      verdict: 'protected',
      verdictText: 'Protected · 1 in 2 safe',
      rows: [
        '......',
        '..MMM.',
        '...*..',
        '.M.#..',
        '..MM*#',
        '...M..',
        '......',
      ],
      labels: { '3,2': 'A', '3,3': 'B', '4,4': 'C', '5,4': 'D' },
      expectProtected: [[3, 2], [3, 3], [4, 4], [5, 4]],
      summary: 'A/B holds one mine and C/D holds one mine, and B touches C diagonally. Neither pair is isolated alone because opening C settles A/B and opening B settles C/D. Together, all four squares are walled off with four valid layouts and 50% risk on every square.',
      detail: 'Square choice still matters for intervention count: opening B or C reveals a number that solves all four squares in one intervention, whereas opening A or D leaves the second pair as a standalone 50/50 (two interventions).',
    },
    {
      id: 'triple-touching',
      group: 'protected-complex',
      title: 'Three mutually blocking 50/50s',
      verdict: 'protected',
      verdictText: 'Protected · 1 in 2 safe',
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
      labels: { '3,2': 'A', '3,3': 'B', '4,4': 'C', '5,4': 'D', '6,5': 'E', '6,6': 'F' },
      expectProtected: [[3, 2], [3, 3], [4, 4], [5, 4], [6, 5], [6, 6]],
      summary: 'Three 50/50 pairs (A/B, C/D, E/F) meet diagonally in a cluster: B touches C and D touches E. None of the three pairs can stand alone, yet all six squares together are walled off with eight equal-odds layouts (3 mines among 6 squares).',
      detail: 'The mutual-blocking rule scales to clusters of any size. Opening B or E solves all six squares in one intervention half the time (1.5 expected), whereas opening A, C, D, or F always leaves at least one remaining 50/50 (2 interventions).',
    },
    {
      id: 'two-coupled-corners',
      group: 'protected-complex',
      title: 'Two separate corners linked only by the mine total',
      verdict: 'protected',
      verdictText: 'Protected · 1 in 2 safe',
      wide: true,
      rows: [
        '.M*#..',
        '.M#*..',
        '.M..M.',
        '...M..',
      ].map((r) => r + '.' + r.split('').reverse().join('')),
      labels: { '2,0': 'L1', '3,0': 'L2', '2,1': 'L3', '3,1': 'L4', '9,0': 'R1', '10,0': 'R2', '9,1': 'R3', '10,1': 'R4' },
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
      verdictText: 'Protected · 95 in 116 safe (first click)',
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
      summary: 'The opening corner shows 3, proving all three neighbors are mines and revealing nothing about the remaining 116 squares holding 21 mines. Every untouched square has the exact same 21-in-116 risk.',
      detail: 'Like the safe opening click of a fresh board, the first move anywhere in this 116-square blind region is guaranteed safe. Once that click opens a number, normal risk resumes.',
    },
    {
      id: 'disconnected-blind-islands',
      group: 'protected-large',
      title: 'Separate walled-off untouched rooms sharing one mine count',
      verdict: 'protected',
      verdictText: 'Protected · 11 in 15 safe (first click)',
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
      verdictText: 'Not protected · real risk',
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
      summary: 'No provably safe square exists, so you must gamble somewhere. However, the three neighbors of the 1 have 33% mine risk while the 66 open-field squares have 20% risk, and opening the field can inform the corner.',
      detail: 'Choosing where to explore on an open random board is normal Minesweeper skill. Guardian Angel does not protect open-field gambles.',
    },
    {
      id: 'open-flank-pair',
      group: 'not-protected',
      title: 'Pair that outside play can still settle',
      verdict: 'not-protected',
      verdictText: 'Not protected · real risk',
      rows: [
        '..##*',
        '..*##',
        '.MM##',
        '...##',
      ],
      labels: { '2,0': 'A', '2,1': 'B' },
      expectUnprotected: [[2, 0], [2, 1], [3, 2], [3, 3]],
      summary: 'A and B hold one mine and look like a boxed-in 50/50 from the left, yet the board continues to the right. The bottom 2 already touches two proven mines, proving the two covered squares to its right are safe.',
      detail: 'Opening the safe squares on the right flank works up to the pair and settles whether A or B is mined without guessing. Clicking A or B early is real risk.',
    },
    {
      id: 'safe-observer-5050',
      group: 'not-protected',
      title: 'Covered proven-safe square beside a 50/50',
      verdict: 'not-protected',
      verdictText: 'Not protected · safe move exists',
      rows: [
        '.*.',
        '.#.',
        'MM#',
        '...',
      ],
      labels: { '1,0': 'A', '1,1': 'B', '2,2': 'S' },
      expectUnprotected: [[1, 0], [1, 1], [2, 2]],
      summary: 'A and B hold one mine, and S is still covered — yet the bottom-right 1 already touches a proven mine, which proves S is safe. S touches B and not A.',
      detail: 'Because S is provably safe and its number will settle A/B, A and B are not a forced guess. Opening S solves the board with zero risk; clicking A or B directly can lose.',
    },
    {
      id: 'one-way-dependency',
      group: 'not-protected',
      title: 'One-way dependency between two 50/50s',
      verdict: 'mixed',
      verdictText: 'C/D protected · A/B real risk',
      rows: [
        '.*..',
        '.#M.',
        '*#M.',
        '..M.',
        '....',
      ],
      labels: { '1,0': 'A', '1,1': 'B', '0,2': 'C', '1,2': 'D' },
      expectProtected: [[0, 2], [1, 2]],
      expectUnprotected: [[1, 0], [1, 1]],
      summary: 'A/B holds one mine and C/D holds one mine. Both C and D touch B (and not A), so opening either one safely settles A/B. In the other direction, B touches both C and D together, so opening B cannot tell C and D apart.',
      detail: 'Because C/D is self-contained while A/B depends on C/D, only C and D are protected. Opening C or D first solves A/B safely; clicking A or B directly is real risk.',
    },
    {
      id: 'unequal-odds-touching',
      group: 'not-protected',
      title: 'Walled-off touching groups with unequal risk',
      verdict: 'not-protected',
      verdictText: 'Not protected · 50% vs 33% risk',
      rows: [
        '......',
        '..MMM.',
        '...*..',
        '.M.#MM',
        '..MM*#',
        '...M.#',
      ],
      labels: { '3,2': 'A', '3,3': 'B', '4,4': 'C', '5,4': 'D', '5,5': 'E' },
      expectUnprotected: [[3, 2], [3, 3], [4, 4], [5, 4], [5, 5]],
      summary: 'A/B holds 1 mine in 2 squares (50% risk), C/D/E holds 1 mine in 3 squares (33% risk), and B touches C diagonally (and not D or E). Because opening B informs C/D/E and opening C informs A/B, the two groups block each other in both directions — neither side stands alone like C/D in the one-way dependency.',
      detail: 'Because the coupled cluster has unequal odds (C, D, and E are strictly safer than A and B), neither group is protected. Spotting the safer side stays real Minesweeper.',
    },
    {
      id: 'global-count-short-circuit',
      group: 'not-protected',
      title: 'Blind room linked by mine total to an uneven frontier',
      verdict: 'not-protected',
      verdictText: 'Not protected · global count links them',
      wide: true,
      rows: [
        '#M...M*#..',
        '#M...M#*..',
        'MM...M..M.',
        '........M.',
      ],
      labels: { '0,0': 'S1', '0,1': 'S2', '6,0': 'A', '7,0': 'B', '6,1': 'C', '7,1': 'D' },
      expectUnprotected: [[0, 0], [0, 1], [6, 0], [7, 0], [6, 1], [7, 1]],
      summary: 'S1 and S2 sit in a walled-off blind room on the left, while the right-hand corner can hold either one or two mines depending on D vs B/C. Two mines remain across all six squares.',
      detail: 'Global mine counting couples the blind room to the uneven right-hand frontier with unequal odds (25% on S1, S2, A, B, C vs 75% on D). Neither area is protected while the frontier can still shift the mine count.',
    },
    {
      id: 'provable-mine',
      group: 'not-protected',
      title: 'Provable mine (1-2-1)',
      verdict: 'not-protected',
      verdictText: 'Not protected · deduction mistake',
      rows: [
        '...',
        '...',
        '*#*',
      ],
      labels: { '0,2': 'X', '1,2': 'Y', '2,2': 'Z' },
      expectUnprotected: [[0, 2], [1, 2], [2, 2]],
      summary: 'In a classic 1-2-1, the numbers already prove X and Z are mines and Y is safe.',
      detail: 'Any click on a square that the visible numbers and mine total already prove is a mine is a player mistake, never protected.',
    },
    {
      id: 'chord-never-protected',
      group: 'not-protected',
      title: 'Chords and wrong flags are never protected',
      verdict: 'mixed',
      verdictText: 'Plain click protected · chord kills',
      rows: [
        '...*',
        '...w',
        '..MM',
        '....',
      ],
      labels: { '3,0': 'A', '3,1': 'B' },
      expectProtected: [[3, 0], [3, 1]],
      isChordExample: true,
      summary: 'This is the exact same boxed-in 50/50 as the first example, except a wrong flag sits on the lower square of the pair, making the adjacent 1 appear satisfied.',
      detail: 'A plain left-click on A (or on the lower square after unflagging) is protected. Left-clicking the 1 to chord opens A without protection and detonates the mine, because flags are player claims rather than board facts.',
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

  function mountBoard(spec, container) {
    const parsed = parseExample(spec);
    const { width, height, mineTotal } = parsed;
    const cellPx = width >= 11 ? 22 : (width >= 9 ? 24 : 28);
    const fontPx = width >= 11 ? 13 : (width >= 9 ? 14 : 16);

    const card = document.createElement('article');
    card.className = 'ga-card' + (spec.wide ? ' ga-card-wide' : '');
    card.id = 'example-' + spec.id;

    const head = document.createElement('div');
    head.className = 'ga-card-head';
    const title = document.createElement('h3');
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
    frame.className = 'ga-board-frame';

    const grid = document.createElement('div');
    grid.className = 'ga-board';
    grid.style.setProperty('--cols', String(width));
    grid.style.setProperty('--cell', cellPx + 'px');
    grid.style.setProperty('--font', fontPx + 'px');
    frame.appendChild(grid);
    scrollWrap.appendChild(frame);

    const statusEl = document.createElement('div');
    statusEl.className = 'ga-status';
    statusEl.setAttribute('aria-live', 'polite');

    boardPane.append(scrollWrap, statusEl);

    const textPane = document.createElement('div');
    textPane.className = 'ga-text-pane';
    const p1 = document.createElement('p');
    p1.textContent = spec.summary;
    const p2 = document.createElement('p');
    p2.textContent = spec.detail;
    textPane.append(p1, p2);

    body.append(boardPane, textPane);
    card.append(head, toolbar, body);
    container.appendChild(card);

    const cellEls = [];
    for (let i = 0; i < width * height; i++) {
      const el = document.createElement('div');
      el.className = 'ga-cell';
      el.dataset.index = String(i);
      grid.appendChild(el);
      cellEls.push(el);
    }

    const flagMarkup = flagSvg(CLASSIC_FLAG.style, CLASSIC_FLAG.intensityPercent);
    const mineMarkup = mineSvg('classic');
    const wrongFlagMarkup = wrongFlagSvg('classic');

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
        const label = spec.labels && spec.labels[key];
        el.innerHTML = '';
        el.className = 'ga-cell';

        if (revealed[i]) {
          el.classList.add('revealed');
          const n = adjacent[i];
          if (n > 0) {
            el.classList.add('n' + n);
            el.textContent = String(n);
            if (state === 'playing') {
              const nbs = GuardianAngel.neighbors(i, width, height);
              const flagCount = nbs.filter((nb) => flagged[nb]).length;
              const coveredUnflagged = nbs.some((nb) => !revealed[nb] && !flagged[nb]);
              if (flagCount === n && coveredUnflagged) el.classList.add('chordable');
            }
          }
        } else if (state === 'lost') {
          if (i === explodedIndex) {
            el.classList.add('revealed', 'exploded');
            el.innerHTML = mineMarkup;
          } else if (mines[i] && !flagged[i]) {
            el.classList.add('revealed');
            el.innerHTML = mineMarkup;
          } else if (!mines[i] && flagged[i]) {
            el.classList.add('revealed');
            el.innerHTML = wrongFlagMarkup;
          } else if (flagged[i]) {
            el.classList.add('covered');
            el.innerHTML = flagMarkup;
          } else {
            el.classList.add('covered');
          }
        } else {
          el.classList.add('covered');
          if (protectedSet !== null && protectedSet.has(i)) {
            el.classList.add('protected-mark');
          }
          if (flagged[i]) {
            el.classList.add('flagged');
            el.innerHTML = flagMarkup;
          } else if (label) {
            const span = document.createElement('span');
            span.className = 'ga-label';
            span.textContent = label;
            el.appendChild(span);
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
            ? 'Solved — Guardian Angel intervened ' + formatInterventionCount(interventions) + '.'
            : 'Solved — 0 interventions.',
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
          'Not protected — mine hit (' + (preRiskText || 'real risk') + ').',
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
              + ') — safe.',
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
          setStatus('Chord hit a mine — chords are never protected.', 'kill');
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
    }

    grid.addEventListener('click', (event) => {
      const target = event.target.closest('.ga-cell');
      if (!target) return;
      const index = Number(target.dataset.index);
      if (revealed[index]) chordCell(index);
      else openCell(index);
    });

    grid.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      const target = event.target.closest('.ga-cell');
      if (!target) return;
      toggleFlag(Number(target.dataset.index));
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
    });

    reset();
  }

  function initPage() {
    if (typeof document === 'undefined') return;
    const containers = {
      'protected-common': document.getElementById('ga-grid-common'),
      'protected-complex': document.getElementById('ga-grid-complex'),
      'protected-large': document.getElementById('ga-grid-large'),
      'not-protected': document.getElementById('ga-grid-unprotected'),
    };
    for (const spec of EXAMPLES) {
      const mount = containers[spec.group];
      if (mount) mountBoard(spec, mount);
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
