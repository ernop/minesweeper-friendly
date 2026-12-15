"""Tests for stall_next_move.py on hand-built rows and cursor lines.

Usage (from analysis/mentation_eval): .venv/bin/python test_stall_next_move.py
"""
from __future__ import annotations

import gzip
import json
import pathlib
import tempfile
from types import SimpleNamespace

import numpy as np

import stall_next_move as sn

INT = sn.KEYS[0]
W = 16


def raises(fn, message: str) -> None:
    try:
        fn()
    except (ValueError, KeyError, RuntimeError) as e:
        assert message in str(e), e
        return
    raise AssertionError(f"expected an error with {message!r}")


def fake_rows(cands_per_row: list[list[int]], targets: list[int], games: list[int], ks: list[int],
              prev: list[int], ages: list[list[int]] | None = None) -> SimpleNamespace:
    lens = [len(c) for c in cands_per_row]
    flat = np.array([c for cs in cands_per_row for c in cs], dtype=np.int64)
    return SimpleNamespace(
        key=INT, game=np.array(games), k=np.array(ks), prev_index=np.array(prev), target=np.array(targets),
        offsets=np.r_[0, np.cumsum(lens)], c_index=flat,
        c_age=np.array([a for aa in (ages or [[0] * n for n in lens]) for a in aa]),
        c_level=np.zeros(len(flat), dtype=np.int64), c_kind=np.zeros(len(flat), dtype=np.int64))


def test_band_onehot() -> None:
    oh = sn.band_onehot(np.array([0, 1, 3, 9, 400]), sn.AGE_BANDS)
    assert oh.tolist() == [[0, 0, 0, 0], [1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]
    raises(lambda: sn.band_onehot(np.array([-1]), sn.AGE_BANDS), "outside every band")


def cursor_line(game: int, n_rows: int, quiet: list) -> dict:
    return {"key": INT, "endedAt": game, "status": "replayed", "rows": n_rows, "quiet": quiet}


def test_load_cursor_and_eligible() -> None:
    rows = fake_rows([[1, 2], [3], [4, 5, 6], [7, 8]], [0, 0, -1, 1], [10, 10, 10, 20], [1, 2, 3, 1], [0, 1, 3, 0])
    cut = lambda unf, off: [unf, off, 1.5, 1.5, [[0, 0], [0, 0]]]  # noqa: E731
    lines = [cursor_line(10, 3, [[1, 2500, [1, 2], [[2000, *cut(0, 0)]]], [2, 4000, [3], [[2000, *cut(0, 0)], [3000, *cut(0, 0)]]],
                                 [3, 2100, [4, 5, 6], [[2000, *cut(0, 0)]]]]),
             cursor_line(20, 1, [[1, 3500, [7, 8], [[2000, *cut(1200, 0)], [3000, *cut(0, 1500)]]]]),
             {"key": sn.KEYS[1], "endedAt": 10, "status": "replayed", "rows": 9, "quiet": []}]

    def run(ls: list[dict]) -> dict:
        with tempfile.TemporaryDirectory() as tmp:
            with gzip.open(pathlib.Path(tmp) / "stall-cursor.jsonl.gz", "wt") as f:
                f.write("".join(json.dumps(x) + "\n" for x in ls))
            return sn.load_cursor(pathlib.Path(tmp), rows)

    cursor, skipped = run(lines)
    assert sorted(cursor) == [0, 1, 2, 3] and cursor[1][0] == 4000 and set(cursor[1][1]) == {2000, 3000}
    assert skipped.tolist() == []
    # A game build-stalls skipped for lacking a page state is left out and named; any other status raises.
    no_state = json.loads(json.dumps(lines))
    no_state[1] = {"key": INT, "endedAt": 20, "status": sn.NO_PAGE_STATE, "rows": 0, "quiet": []}
    cursor2, skipped2 = run(no_state)
    assert sorted(cursor2) == [0, 1, 2] and skipped2.tolist() == [20]
    no_state[1]["status"] = "no replay"
    raises(lambda: run(no_state), "stall-cursor has 0 rows (no replay)")
    sel, left = sn.eligible(rows, cursor, 2000)
    # Row 1 has one candidate and row 2 no candidate played; row 3 was unfocused 1.2 s.
    assert sel.tolist() == [0] and left == {"not scorable": 2, "unfocused 1 s or more": 1, "off board 1 s or more": 0}
    sel, left = sn.eligible(rows, cursor, 3000)
    assert sel.tolist() == [] and left["off board 1 s or more"] == 1 and left["not scorable"] == 1
    bad = json.loads(json.dumps(lines))
    bad[0]["quiet"][0][2] = [2, 1]
    raises(lambda: run(bad), "candidates differ")
    bad = json.loads(json.dumps(lines))
    bad[1]["rows"] = 2
    raises(lambda: run(bad), "stall-cursor has 2 rows")
    raises(lambda: run(lines[:1]), "20")
    raises(lambda: run(lines + [cursor_line(30, 4, [])]), "replayed games with rows that steps lacks")


def test_design() -> None:
    # Previous move at square 0; candidates at 1 (distance 1), 18 (distance 2), 40 (distance 8).
    rows = fake_rows([[1, 18, 40]], [2], [10], [1], [0], ages=[[0, 5, 12]])
    rows.c_kind = np.array([0, 1, 2])
    rows.c_level = np.array([0, 1, 0])
    base = np.array([0.5, -1.0, 2.0])
    cursor = {0: [3000, {2000: [0, 0, 8.2, 2.7, [[0, 0], [1000, 0], [0, 2000]]]}]}
    d = sn.design(rows, base, np.array([0]), cursor, 2000)
    x = d["x"]
    assert x.shape == (3, 1 + len(sn.STALL_NAMES) + len(sn.CURSOR_NAMES))
    assert x[:, 0].tolist() == base.tolist()
    names = ["base", *sn.STALL_NAMES, *sn.CURSOR_NAMES]
    col = {n: i for i, n in enumerate(names)}
    assert x[1, col["deducible for 4-9 moves"]] == 1 and x[2, col["deducible for 10-10000 moves"]] == 1
    assert x[0, col["1-1 cells from the previous move"]] == 1 and x[1, col["2-2 cells from the previous move"]] == 1
    assert x[2, col["8-10000 cells from the previous move"]] == 1
    assert x[:, col["counting move"]].tolist() == [1, 0, 1]
    assert x[:, col["flag"]].tolist() == [0, 1, 0] and x[:, col["chord"]].tolist() == [0, 0, 1]
    assert np.allclose(x[:, col[sn.CURSOR_NAMES[0]]], np.log1p([0, 1, 0]))
    assert np.allclose(x[:, col[sn.CURSOR_NAMES[1]]], np.log1p([0, 0, 2]))
    # The cursor is over square (8, 2) = 40: distances 7, 6, 0 from squares 1 = (1, 0), 18 = (2, 1), 40.
    assert x[0, col["cursor 5-7 cells from it now"]] == 1 and x[1, col["cursor 5-7 cells from it now"]] == 1
    assert x[2, len(names) - 5:].sum() == 0
    assert d["offsets"].tolist() == [0, 3] and d["target"].tolist() == [2]


def synthetic(rng: np.random.Generator, n: int) -> dict:
    """Rows where the late-second dwell marks the played candidate half the time."""
    parts = []
    for _ in range(n):
        m = int(rng.integers(2, 6))
        target = int(rng.integers(0, m))
        x = np.zeros((m, 1 + len(sn.STALL_NAMES) + len(sn.CURSOR_NAMES)))
        x[:, 0] = rng.normal(size=m)
        if rng.random() < 0.5:
            x[target, 1 + len(sn.STALL_NAMES) + 1] = np.log1p(0.8)
        parts.append((x, target))
    lens = [len(x) for x, _ in parts]
    return {"x": np.vstack([x for x, _ in parts]), "offsets": np.r_[0, np.cumsum(lens)],
            "target": np.array([tg for _, tg in parts])}


def test_fit_and_score() -> None:
    rng = np.random.default_rng(1)
    train, test = synthetic(rng, 600), synthetic(rng, 300)
    assert train["offsets"][-1] == len(train["x"]) and len(train["target"]) == 600
    w = {m: sn.fit(train, sn.model_columns(m)) for m in sn.MODELS}
    loss = {m: sn.score(test, sn.model_columns(m), w[m])[0].mean() for m in sn.MODELS}
    assert loss["M2"] < loss["M1"] - 0.1, loss
    assert w["M2"][1 + len(sn.STALL_NAMES) + 1] > 1.0
    # Score by hand on one row.
    d = {"x": np.array([[1.0], [0.0], [2.0]]), "offsets": np.array([0, 3]), "target": np.array([0])}
    loss1, hit1 = sn.score(d, np.arange(1), np.ones(1))
    assert np.isclose(loss1[0], np.log(np.e + 1 + np.e ** 2) - 1) and hit1[0] == 0.0


def test_stall_design_and_chronology() -> None:
    rows = fake_rows([[1, 18], [3, 4], [5, 6]], [0, 1, 0], [100, 200, 300], [1, 1, 1], [0, 0, 0])
    rows.start = rows.game - 50
    d = sn.stall_design(rows, np.arange(6, dtype=np.float64), np.array([0, 2]))
    assert d["x"].shape == (4, 1 + len(sn.STALL_NAMES)) and d["x"][:, 0].tolist() == [0, 1, 4, 5]
    assert d["offsets"].tolist() == [0, 2, 4] and d["target"].tolist() == [0, 0]
    sn.check_chronology(rows, np.array([0]), np.array([1, 2]), "ok")
    # Game 200 ended after game 300 began (at 250) would be fine; game 300 ending after 200 began is not.
    raises(lambda: sn.check_chronology(rows, np.array([2]), np.array([1]), "staggered"), "ended after a held-out game began")
    sn.check_chronology(rows, np.array([], dtype=np.int64), np.array([1]), "empty")
    # In order by end time but overlapping: training ends at 200, the held-out game ran 150-300.
    overlap = fake_rows([[1, 2], [3, 4]], [0, 0], [200, 300], [1, 1], [0, 0])
    overlap.start = np.array([120, 150])
    raises(lambda: sn.check_chronology(overlap, np.array([0]), np.array([1]), "overlap"), "ended after a held-out game began")
    overlap.start = np.array([120, 200])
    raises(lambda: sn.check_chronology(overlap, np.array([0]), np.array([1]), "touching"), "ended after a held-out game began")
    overlap.start = np.array([120, 201])
    sn.check_chronology(overlap, np.array([0]), np.array([1]), "after")


def test_contrast_needs_days() -> None:
    rng = np.random.default_rng(1)
    few = sn.contrast(np.array(["a", "a", "b"], dtype=object), np.array([-1.0, -2.0, 0.0]), rng, 0.95)
    assert few == {"value": -1.0, "moves": 3, "days": 2}
    days = np.array([f"d{i % 12}" for i in range(48)], dtype=object)
    enough = sn.contrast(days, np.full(48, -0.5), rng, 0.95)
    assert enough["days"] == 12 and enough["ci"] == [-0.5, -0.5] and enough["value"] == -0.5


def test_evaluate_cut_fits_each_size() -> None:
    rng = np.random.default_rng(3)
    per_key = {}
    for key in sn.KEYS:
        train, test, control = synthetic(rng, 500), synthetic(rng, 240), synthetic(rng, 500)
        control["x"] = control["x"][:, :1 + len(sn.STALL_NAMES)]
        test["rows"] = np.arange(240)
        per_key[key] = {"train": {2000: train}, "test": {2000: test}, "control": {2000: control},
                        "rows": SimpleNamespace(game=np.arange(240)), "day": {g: f"d{g % 15}" for g in range(240)},
                        "cursor": {i: [2000.0 + 10.0 * i, {}] for i in range(240)}}
    out = sn.evaluate_cut(per_key, 2000, np.random.default_rng(4))
    assert set(out["weights"]) == set(sn.KEYS) and set(out["byKey"]) == set(sn.KEYS)
    p = out["pooled"]
    assert p["moves"] == 480 and p["Q2"]["days"] == 15 and p["Q2"]["ci"][1] < 0 and p["Q2"]["level"] == sn.PRIMARY_LEVEL
    # Horizons 0, 10, ..., 2390 ms per size.
    assert [b["moves"] for b in out["byHorizon"]] == [100, 200, 180] and all("Q2" in b for b in out["byHorizon"])
    assert set(p["Q1 control"]) == {"M1 refit on moves without a stall - M0", "M1 - M1 refit on moves without a stall"}


def test_constants() -> None:
    assert sn.PREDICT_MS == (2000, 3000) and sn.PRIMARY_MS == 2000 and sn.AWAY_MS == 1000
    assert sn.PRIMARY_LEVEL == 1 - 0.05 / 2 and sn.MIN_DAYS == 10 and sn.CONTROL_SEED != sn.SEED
    assert len(sn.STALL_NAMES) == 4 + 5 + 3 and len(sn.CURSOR_NAMES) == 2 + 5
    assert [len(sn.model_columns(m)) for m in sn.MODELS] == [1, 13, 20]


def main() -> None:
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
    print("test_stall_next_move: ok")


if __name__ == "__main__":
    main()
