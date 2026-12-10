# Mentation evaluation harness

Held-out evaluation of next-move prediction (cell + action) and press-to-press
timing over the player's real traced Standard games, with interpretable reason
features per move. Results and findings:
[reference/mentation-eval-2026-12-09.md](../../reference/mentation-eval-2026-12-09.md).

## Pipeline

1. **Extract** (`extract_idb.py`, Python venv): reads the game's IndexedDB
   SQLite file read-only in place (`file:...?mode=ro`) from a Firefox profile
   and writes `data/history.json` (the "export history" shape) and
   `data/traces.jsonl.gz` (one "export traces" object per line). It decodes
   Firefox's snappy structured clones with `dfindexeddb`, subclassed to keep
   typed-array element types and signed int32s (the library returns raw
   bytes and unsigned values). Records and traces still `evaluationPending`
   are skipped, as the exports skip them.
   - Why not the game's own exports: this PC has no archive folder and no
     traces export on disk. Why not a browser: Playwright's Firefox (157) is
     older than the live profile's Firefox (162) and refuses its storage.
   - On linux-pc the hosted origin's database is
     `~/.mozilla/firefox/lfnt5ahn.default-release/storage/default/https+++minesweeper-friendly.fuseki.net/idb/1772811732myilndensewierefp-er.sqlite`.
2. **Build rows** (`build-steps.js`, Node, all cores): replays every
   `9x9/10`, `16x16/40`, `30x16/99` `@standard` trace with
   `TrainingCore.replay` and `GuardianAngel.proveLevels`, exactly as
   `mind-map.js` does, and writes `data/steps.jsonl.gz`: one row per
   effective move after the first reveal. The row holds:
   - the candidate set before the move: every proven-safe covered cell
     (reveal), proven mine not yet flagged (flag), and chord-ready number
     (chord), each `[index, kind, age, level, extra]`. `age` is
     deducible-since in effective moves (chord: chord-ready since), `level` is
     the proof level, and `extra` is the cells a chord opens, the numbers a
     flag makes chord-ready, or whether a ready chord could open a reveal
     candidate.
   - the actual move (`index`, `kind`, `target` = its position in the
     candidates, or `-1` for guesses, unflags, and wrong flags), and
     press-to-press `gapMs` (`ldown`/`rdown` to `ldown`/`rdown`; the
     mind-map 2 s press-matching window).
   - reason annotations: `noopsBefore`, mind-map technique `techId`/`tier`,
     and `pointer` (pre-down hover, departure, detour, slow-on-clue, speed
     budget, path ratio from `mindMapDissectInterval`). Pointer annotations
     use cursor samples after the previous move, so they explain a move and
     never feed a prefix-only prediction.
   - `mind-map.js` exports only its page API, so the builder loads its
     source with `vm.runInThisContext` to reach the pure classifier and
     interval dissection without editing a shipped file.
3. **Evaluate** (`evaluate.py`, Python venv): per board size, the latest 20%
   of games by `endedAt` are held out; everything earlier trains. Next-move
   models rank the candidate set:
   - `nearest`: closest candidate to the previous move, ties to the
     youngest age, then chord > flag > reveal.
   - `logit`: conditional logit (softmax within the row's candidates,
     L-BFGS, L2 `1e-3`) on distance band x action, deducible-since band x
     action, action transition, proof level, chord size, flag-completes-a-
     number, reveal-reachable-by-chord, direction, edge. Its weights are the
     reasons.

   Timing models (ridge on log gap; gaps outside the mind-map 35 ms–15 s
   window excluded):
   - `median`: the training median.
   - `prefix`: only what is known before the move.
   - `given_move`: plus the actual move's transition, distance, age, and tier.

   Breakdowns by actual action, technique tier, and mind-map regime (fresh,
   queued, deferred, jump, detour, post-no-op, unproven).

## Run

```
cd analysis/mentation_eval
python3 -m venv .venv
.venv/bin/pip install --no-deps -r requirements.txt
.venv/bin/python extract_idb.py <IDB_SQLITE> data
node build-steps.js data            # ~25 s on 32 cores for 6,770 games
.venv/bin/python evaluate.py data data/results.json   # ~2 min
```

`--no-deps` is required: `dfindexeddb` pins `python-snappy==0.6.1`, which
does not build on Python 3.14; `python-snappy` 0.7 (pure Python over
`cramjam`) has the same API. `data/` and `.venv/` are git-ignored (personal
data); each dated `results-YYYY-MM-DD.json` beside this file is a committed
snapshot of `evaluate.py` output (aggregates and weights only) for comparing
later models against. `tests/mentation-eval-test.js` holds known answers for the row
builder.
