"""Known answers for evaluate.logit_features reading build-features.js output.

On synthetic games (the switch-cost fixture's Beginner games, through
build-steps.js and build-features.js in a temporary data dir) the loaded
matrix must equal NextMove.positions densified in Node, a one-game slice
(explain.game_rows) must equal its rows of the full matrix, and the loader
must refuse a matrix built from other steps bytes, by other feature code,
cut short, or read against rows it does not line up with.

Usage: .venv/bin/python test_features.py   (needs node on PATH)
"""
from __future__ import annotations

import dataclasses
import gzip
import hashlib
import json
import pathlib
import subprocess
import tempfile

import numpy as np

import evaluate as ev
import explain

HERE = pathlib.Path(__file__).resolve().parent
KEY = "9x9/10@standard"

# Writes DATA_DIR/steps.jsonl.gz (games newest first) and prints the matrix
# NextMove.positions builds for them, densified.
STEPS_AND_EXPECTED_JS = r"""
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const repo = process.argv[1];
const Steps = require(path.join(repo, 'analysis/mentation_eval/build-steps.js'));
const NextMove = require(path.join(repo, 'next-move.js'));
const { switchCostFixtureGames } = require(path.join(repo, 'tests/switch-cost-fixture.js'));
const { deps } = Steps.loadModules();
const board = Steps.BOARDS['9x9/10@standard'];
const games = switchCostFixtureGames().filter((g) => g.key === '9x9/10@standard')
  .map((g) => Steps.buildGame(g.trace, board, deps).rows);
const lines = games.slice().reverse().flat().map((r) => JSON.stringify(r) + '\n').join('');
fs.writeFileSync(path.join(process.argv[2], 'steps.jsonl.gz'), zlib.gzipSync(lines));
const pos = NextMove.positions(games, board);
const dense = [];
for (let c = 0; c < pos.candidateCount; c++) {
  const row = new Array(pos.featureCount).fill(0);
  for (let j = pos.indptr[c]; j < pos.indptr[c + 1]; j++) row[pos.col[j]] = pos.val[j];
  dense.push(row);
}
process.stdout.write(JSON.stringify(dense));
"""


def raises(fn, fragment: str) -> None:
    try:
        fn()
    except ValueError as error:
        if fragment not in str(error):
            raise AssertionError(f"expected an error containing {fragment!r}, got {error}") from error
        return
    raise AssertionError(f"expected an error containing {fragment!r}, got none")


def main() -> None:
    with tempfile.TemporaryDirectory(prefix="test-features-") as tmp:
        data = pathlib.Path(tmp)
        expected = np.array(json.loads(subprocess.run(
            ["node", "-e", STEPS_AND_EXPECTED_JS, str(ev.REPO), str(data)],
            check=True, capture_output=True, text=True).stdout), dtype=np.float32)
        subprocess.run(["node", str(HERE / "build-features.js"), str(data)], check=True, capture_output=True)
        features = data / ev.FEATURES_DIR
        ended = sorted({json.loads(line)["endedAt"] for line in gzip.decompress((data / "steps.jsonl.gz").read_bytes()).decode().splitlines()})
        (data / "history.json").write_text(json.dumps({KEY: [{"endedAt": e, "timeMs": 1000} for e in ended]}))

        rows = ev.load(data)[KEY]
        x, names, groups, row_of = ev.logit_features(rows)
        assert len(names) == len(groups) == x.shape[1] == expected.shape[1]
        assert np.array_equal(x.view(np.uint32), expected.view(np.uint32)), "loaded matrix equals NextMove.positions"
        assert np.array_equal(row_of, np.repeat(np.arange(len(rows.k)), np.diff(rows.offsets)))

        games = np.unique(rows.game)
        for g in (games[0], games[len(games) // 2], games[-1]):
            sub = explain.game_rows(rows, int(g))
            first = int(rows.offsets[np.flatnonzero(rows.game == g)[0]])
            xs = ev.logit_features(sub)[0]
            assert np.array_equal(xs.view(np.uint32), x[first:first + len(xs)].view(np.uint32)), f"game {g} slice"

        raises(lambda: ev.logit_features(dataclasses.replace(rows, row_first=1)), "lie past")

        # A held-out game that started before the last training game ended.
        test = ev.split_games(rows)
        early = np.where(rows.game == rows.game[test].min(), rows.game[~test].max() - 1, rows.start)
        raises(lambda: ev.split_games(dataclasses.replace(rows, start=early)), "purge overlapping games")
        # An inner split (fit on the earlier games, check on the later ones).
        games_all = np.unique(rows.game)
        fit, later = rows.game < games_all[2], rows.game >= games_all[2]
        ev.check_no_overlap(rows, fit, later, "inner")
        early2 = np.where(rows.game == games_all[2], games_all[1] - 1, rows.start)
        raises(lambda: ev.check_no_overlap(dataclasses.replace(rows, start=early2), fit, later, "inner"), "inner: a fitted game")
        sub = explain.game_rows(rows, int(games[1]))
        raises(lambda: ev.logit_features(dataclasses.replace(sub, row_first=sub.row_first + 1)), "do not line up")
        raises(lambda: ev.logit_features(dataclasses.replace(rows, k=rows.k + 1)), "do not line up")
        raises(lambda: ev.logit_features(dataclasses.replace(rows, c_kind=(rows.c_kind + 1) % 3)), "do not line up")

        # Same squares, other steps bytes (a move's remaining-safe count
        # changed): reloading in the same process is refused, while rows
        # parsed from the original bytes still read their own matrix.
        steps = data / "steps.jsonl.gz"
        original = steps.read_bytes()
        lines = gzip.decompress(original).decode().splitlines()
        first = json.loads(lines[0])
        first["remSafe"] += 1
        steps.write_bytes(gzip.compress(("\n".join([json.dumps(first, separators=(",", ":"))] + lines[1:]) + "\n").encode()))
        raises(lambda: ev.logit_features(ev.load(data)[KEY]), "other steps.jsonl.gz bytes")
        assert np.array_equal(ev.logit_features(rows)[0], x)
        steps.write_bytes(original)

        meta_file = features / "features.json"
        meta = json.loads(meta_file.read_text())
        meta_file.write_text(json.dumps({**meta, "sources": {**meta["sources"], "next-move.js": "0" * 64}}))
        raises(lambda: ev.logit_features(rows), "other feature code (next-move.js)")
        meta_file.write_text(json.dumps(meta))
        # Rows name the feature code as load read it: a matrix rebuilt by
        # code changed since then is refused even if the disk now matches it.
        stale = dataclasses.replace(rows, feature_sources={**rows.feature_sources, "next-move.js": "0" * 64})
        raises(lambda: ev.logit_features(stale), "other feature code (next-move.js)")

        # Same-shaped values from another build: refused by their bytes.
        val = features / "9x9_10_standard.val.f32"
        val_bytes = val.read_bytes()
        val.write_bytes(np.frombuffer(val_bytes, dtype=np.float32).copy().__iadd__(1).tobytes())
        raises(lambda: ev.logit_features(rows), "val.f32 is not the file features.json was written with")
        val.write_bytes(val_bytes)
        assert np.array_equal(ev.logit_features(rows)[0], x)

        move = features / "9x9_10_standard.move.i32"
        move.write_bytes(move.read_bytes()[:-4])
        raises(lambda: ev.logit_features(rows), "move.i32 is not the file features.json was written with")
        sizes = {**meta["sizes"]}
        sizes[KEY] = {**sizes[KEY], "sha256": {**sizes[KEY]["sha256"], "move.i32": hashlib.sha256(move.read_bytes()).hexdigest()}}
        meta_file.write_text(json.dumps({**meta, "sizes": sizes}))
        raises(lambda: ev.logit_features(rows), "move.i32 holds")
    print("test_features: ok")


if __name__ == "__main__":
    main()
