"""Tests for jump_area.py on hand-built rows.

Usage: .venv/bin/python test_jump_area.py
"""
from __future__ import annotations

import math
from types import SimpleNamespace

import numpy as np

import evaluate as ev
import jump_area as ja


def make_rows(key: str, records: list[dict]) -> ev.Rows:
    """Build a minimal Rows-like namespace for feature and scoring unit tests."""
    offsets = [0]
    c_index, c_kind, c_age = [], [], []
    for rec in records:
        for cell, kind, age in rec["cands"]:
            c_index.append(cell)
            c_kind.append(kind)
            c_age.append(age)
        offsets.append(len(c_index))
    return SimpleNamespace(
        key=key,
        game=np.array([r["game"] for r in records], dtype=np.int64),
        k=np.array([r["k"] for r in records], dtype=np.int64),
        prev_index=np.array([r["prev"] for r in records], dtype=np.int32),
        index=np.array([r["index"] for r in records], dtype=np.int32),
        target=np.array([r["target"] for r in records], dtype=np.int64),
        regime=np.array([r.get("regime", ev.REGIMES.index("jump")) for r in records], dtype=np.int8),
        offsets=np.array(offsets, dtype=np.int64),
        c_index=np.array(c_index, dtype=np.int32),
        c_kind=np.array(c_kind, dtype=np.int32),
        c_age=np.array(c_age, dtype=np.int32),
    )


def test_clusters_recency_and_order_invariance() -> None:
    # 9x9 board. Move 0 (first reveal) is (0, 0) = 0.
    # Row 0 (k=1): prev=(0,0), actual=(8,8)=80 (a jump away from top-left).
    #   Candidates:
    #     - (1,0)=1, (3,0)=3 -> bridged by Chebyshev <= 2 into one 2-cell cluster touching prev=(0,0).
    #     - (7,7)=70, (8,7)=71, (8,8)=80 -> one 3-cell disconnected cluster (has chord at 70).
    # Row 1 (k=2): prev=(8,8)=80. Move 0 at (0,0) is now in history (step 0 -> age 2).
    #   No candidate within 2 of (8,8) -> forced jump!
    #   Clusters:
    #     - A: (1,1)=10 (1 cell, within 2 of move 0 -> last_step=0, age=2; farthest from (8,8) dist=7)
    #     - B: (4,4)=40, (5,5)=50 (2 cells, never visited, min dist to (8,8) = 3 -> nearest & largest)
    # Row 2 (new game, k=1): history must reset so (0,0) is never_visited again.
    rev, flg, chd = ev.KINDS.index("reveal"), ev.KINDS.index("flag"), ev.KINDS.index("chord")
    rec0 = {"game": 100, "k": 1, "prev": 0, "index": 80, "target": 4,
            "cands": [(1, rev, 0), (3, flg, 2), (70, chd, 1), (71, rev, 3), (80, rev, 0)]}
    rec1 = {"game": 100, "k": 2, "prev": 80, "index": 10, "target": 0,
            "cands": [(10, rev, 4), (40, chd, 0), (50, rev, 1)]}
    rec2 = {"game": 200, "k": 1, "prev": 80, "index": 10, "target": 0,
            "cands": [(10, rev, 0)]}
    rows = make_rows("9x9/10@standard", [rec0, rec1, rec2])
    cx, sx, cc, nc, fj = ja.build_jump_area_features(rows)

    assert nc.tolist() == [2, 2, 1], nc
    assert fj.tolist() == [False, True, True], fj
    # Row 0: (1,0) and (3,0) share cluster; (70,71,80) share cluster.
    assert cc[0] == cc[1] and cc[2] == cc[3] == cc[4] and cc[0] != cc[2], cc[:5]
    # Row 0, cand 0 ((1,0)): touches_prev=1, cells=2, small_pocket=1, has_chord=0, fresh=1, never_visited=1.
    assert cx[0, 0] == 1.0 and math.isclose(cx[0, 1], math.log1p(2), rel_tol=1e-6)
    assert cx[0, 2] == 1.0 and cx[0, 3] == 0.0 and cx[0, 4] == 1.0 and cx[0, 5] == 1.0 and cx[0, 6] == 0.0
    # Row 0, cand 2 ((7,7) in 3-cell cluster): not touching prev, nearest/largest other, has_chord=1, fresh=1, not small.
    assert cx[2, 0] == 0.0 and math.isclose(cx[2, 1], math.log1p(3), rel_tol=1e-6)
    assert cx[2, 2] == 0.0 and cx[2, 3] == 1.0 and cx[2, 4] == 1.0
    assert cx[2, 7] == 1.0 and cx[2, 8] == 0.0 and cx[2, 9] == 1.0
    # Row 1 (forced jump): cand 5 is (1,1)=10 (visited at step 0 -> age 2, most_recent_other=1).
    assert cx[5, 5] == 0.0 and math.isclose(cx[5, 6], math.log1p(2), rel_tol=1e-6)
    assert cx[5, 7] == 0.0 and cx[5, 8] == 1.0 and cx[5, 9] == 0.0
    assert cx[5, 11] == 1.0 and cx[5, 12] == 0.0 and cx[5, 13] == 0.0
    # Row 1: cand 6 is (4,4)=40 (never visited, nearest & largest other, has_chord=1, forced interactions active).
    assert cx[6, 5] == 1.0 and cx[6, 6] == 0.0 and cx[6, 7] == 1.0 and cx[6, 8] == 0.0 and cx[6, 9] == 1.0
    assert math.isclose(cx[6, 10], math.log1p(2), rel_tol=1e-6) and cx[6, 12] == 1.0 and cx[6, 13] == 1.0
    # Row 2 (new game): (1,1)=10 must NOT inherit game 100's visit at (0,0).
    assert cx[8, 5] == 1.0 and cx[8, 6] == 0.0
    # Scan order coordinates for (0,0) vs (8,8): cand 4 is (8,8) -> x=+0.5, y=+0.5, xy=+0.25.
    assert math.isclose(sx[4, 0], 0.5) and math.isclose(sx[4, 1], 0.5) and math.isclose(sx[4, 2], 0.25)
    assert math.isclose(sx[4, 3], math.hypot(0.5, 0.5), rel_tol=1e-6)

    # Permuting candidate order inside a row must produce identical features per candidate.
    rec0_rev = dict(rec0, cands=list(reversed(rec0["cands"])), target=0)
    rec1_rev = dict(rec1, cands=list(reversed(rec1["cands"])), target=2)
    rows_rev = make_rows("9x9/10@standard", [rec0_rev, rec1_rev, rec2])
    cx_r, sx_r, _, nc_r, fj_r = ja.build_jump_area_features(rows_rev)
    assert nc_r.tolist() == nc.tolist() and fj_r.tolist() == fj.tolist()
    assert np.allclose(cx[:5][::-1], cx_r[:5])
    assert np.allclose(sx[:5][::-1], sx_r[:5])
    assert np.allclose(cx[5:8][::-1], cx_r[5:8])
    assert np.allclose(sx[5:8][::-1], sx_r[5:8])


def test_non_consecutive_rows_fail_loudly() -> None:
    rev = ev.KINDS.index("reveal")
    bad_k = make_rows("9x9/10@standard", [
        {"game": 1, "k": 1, "prev": 0, "index": 1, "target": 0, "cands": [(1, rev, 0)]},
        {"game": 1, "k": 3, "prev": 1, "index": 2, "target": 0, "cands": [(2, rev, 0)]},
    ])
    try:
        ja.build_jump_area_features(bad_k)
        raise AssertionError("expected ValueError on non-consecutive k")
    except ValueError:
        pass

    bad_prev = make_rows("9x9/10@standard", [
        {"game": 1, "k": 1, "prev": 0, "index": 1, "target": 0, "cands": [(1, rev, 0)]},
        {"game": 1, "k": 2, "prev": 9, "index": 2, "target": 0, "cands": [(2, rev, 0)]},
    ])
    try:
        ja.build_jump_area_features(bad_prev)
        raise AssertionError("expected ValueError on mismatched prev_index")
    except ValueError:
        pass


def test_cluster_top1_ties_and_nll() -> None:
    rev = ev.KINDS.index("reveal")
    rows = make_rows("9x9/10@standard", [
        # Row 0: cands 0,1 in cluster 0 (target=1); cand 2 in cluster 1.
        # Cand 0 scores highest -> exact top-1 False, cluster top-1 True.
        {"game": 1, "k": 1, "prev": 80, "index": 1, "target": 1,
         "cands": [(0, rev, 0), (1, rev, 0), (50, rev, 0)]},
        # Row 1: exact tie between cluster 0 (target=0) and cluster 1 (cand 2) -> both top1 and clusterTop1 False.
        {"game": 1, "k": 2, "prev": 1, "index": 0, "target": 0,
         "cands": [(0, rev, 0), (1, rev, 0), (50, rev, 0)]},
    ])
    _, _, cc, _, _ = ja.build_jump_area_features(rows)
    scores = np.array([2.0, 1.0, 0.0, 1.0, 0.0, 1.0], dtype=np.float64)
    got = ja.score_rows(scores, rows, cc, np.array([0, 1]))
    assert got["top1"].tolist() == [False, False], got["top1"]
    assert got["clusterTop1"].tolist() == [True, False], got["clusterTop1"]
    assert got["top3"].tolist() == [True, True], got["top3"]
    expected_nll0 = -(1.0 - 2.0 - math.log(1.0 + math.exp(-1.0) + math.exp(-2.0)))
    assert math.isclose(got["nll"][0], expected_nll0, rel_tol=1e-9)


def test_summary_separate_size_game_clusters() -> None:
    def make_part(key: str, base_hit: bool, new_hit: bool) -> dict:
        sel = np.array([True])
        return {
            "key": key,
            "games": np.array([7]),
            "scopes": {s: sel for s in ("allMoves", "forcedJumps", "forcedMultiCluster",
                                        "nonForcedLocal", "allJumps", "jumpRegime")},
            "metrics": {
                "base": {"top1": np.array([base_hit]), "clusterTop1": np.array([base_hit]),
                         "top3": np.array([True]), "nll": np.array([1.0])},
                "+jump area": {"top1": np.array([new_hit]), "clusterTop1": np.array([new_hit]),
                               "top3": np.array([True]), "nll": np.array([0.5])},
            },
        }

    got = ja.summarize_variant([make_part("a", False, True), make_part("b", True, True)],
                               "+jump area", np.random.default_rng(0), bootstrap=200)
    m = got["allMoves"]
    assert m["moves"] == 2 and m["games"] == 2, m
    assert math.isclose(m["top1Change"], 0.5) and math.isclose(m["nllChange"], -0.5), m


def test_empty_secondary_scope_is_not_estimable() -> None:
    def make_part(scope_hit: dict[str, bool]) -> dict:
        hit = np.array([True])
        return {
            "key": "a",
            "games": np.array([7]),
            "scopes": {s: np.array([scope_hit.get(s, True)]) for s in ja.SCOPES},
            "metrics": {v: {"top1": hit, "clusterTop1": hit, "top3": hit, "nll": np.array([1.0])}
                        for v in ("base", "+jump area")},
        }

    got = ja.summarize_variant([make_part({"forcedMultiCluster": False})], "+jump area",
                               np.random.default_rng(0), bootstrap=50)
    assert got["forcedMultiCluster"] == {"estimable": False, "moves": 0, "games": 0}, got["forcedMultiCluster"]
    assert got["allMoves"]["estimable"] and got["allMoves"]["moves"] == 1, got["allMoves"]
    try:
        ja.summarize_variant([make_part({"allMoves": False})], "+jump area", np.random.default_rng(0), bootstrap=50)
    except ValueError as e:
        assert "allMoves: no held-out moves" in str(e), e
    else:
        raise AssertionError("expected ValueError for an empty primary scope")


def main() -> None:
    test_clusters_recency_and_order_invariance()
    test_non_consecutive_rows_fail_loudly()
    test_cluster_top1_ties_and_nll()
    test_summary_separate_size_game_clusters()
    test_empty_secondary_scope_is_not_estimable()
    print("test_jump_area: ok")


if __name__ == "__main__":
    main()
