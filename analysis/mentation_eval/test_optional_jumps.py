"""Tests for optional_jumps.py on hand-built rows and synthetic scores.

Usage: .venv/bin/python test_optional_jumps.py
"""
from __future__ import annotations

import math
import pathlib
import subprocess
import tempfile
import threading
from types import SimpleNamespace

import numpy as np

import evaluate as ev
import loss_cue as lc
import optional_jumps as oj


def make_rows(key: str, records: list[dict]) -> ev.Rows:
    """Build a minimal Rows-like namespace for optional-jump feature and scoring tests."""
    offsets = [0]
    c_index, c_kind, c_age, c_level, c_extra = [], [], [], [], []
    for rec in records:
        for cell, kind, age, level, extra in rec["cands"]:
            c_index.append(cell)
            c_kind.append(kind)
            c_age.append(age)
            c_level.append(level)
            c_extra.append(extra)
        offsets.append(len(c_index))
    trail = np.full((len(records), ev.TRAIL_LEN), -1, dtype=np.int32)
    for i, rec in enumerate(records):
        if "trail0" in rec:
            trail[i, 0] = rec["trail0"]
    return SimpleNamespace(
        key=key,
        game=np.array([r["game"] for r in records], dtype=np.int64),
        k=np.array([r["k"] for r in records], dtype=np.int64),
        prev_index=np.array([r["prev"] for r in records], dtype=np.int32),
        prev_kind=np.array([r.get("prev_kind", 0) for r in records], dtype=np.int32),
        index=np.array([r["index"] for r in records], dtype=np.int32),
        target=np.array([r["target"] for r in records], dtype=np.int64),
        prev_opened=np.array([r.get("prev_opened", -1) for r in records], dtype=np.int32),
        prev_opened_zeros=np.array([r.get("prev_opened_zeros", 0) for r in records], dtype=np.int32),
        prev_gap=np.array([r.get("prev_gap", np.nan) for r in records], dtype=np.float64),
        rem_safe=np.array([r.get("rem_safe", 50) for r in records], dtype=np.int32),
        trail=trail,
        offsets=np.array(offsets, dtype=np.int64),
        c_index=np.array(c_index, dtype=np.int32),
        c_kind=np.array(c_kind, dtype=np.int32),
        c_age=np.array(c_age, dtype=np.int32),
        c_level=np.array(c_level, dtype=np.int32),
        c_extra=np.array(c_extra, dtype=np.int32),
    )


def test_context_features_and_order_invariance() -> None:
    rev, flg, chd = ev.KINDS.index("reveal"), ev.KINDS.index("flag"), ev.KINDS.index("chord")
    # 9x9/10@standard: SAFE_SQUARES = 71.
    # Row 0 (game 1, k=1): first scored move after opening at (0,0)=0, opened zeros=1, no prev_gap.
    #   Local cand: (2,0)=2 (dist=2, flag, age=1, level=1 overlap, extra=0 non-completing).
    #   Far cands:  (6,0)=6 (dist=6, chord, age=0, level=0 counting, extra=3), (7,0)=7 (dist=7, reveal, age=2, level=1, extra=0).
    # Row 1 (game 1, k=2): prev=(6,0)=6 (move k-1 jumped dist=6 from move k-2=(0,0)=0), prev_kind=chord(2),
    #   prev_opened=4 (2-5 band), prev_opened_zeros=0, prev_gap=500.0 ms, rem_safe=35.
    #   Local cands: (5,0)=5 (dist=1, reveal, age=0, level=0, extra=0), (7,0)=7 (dist=1, flag, age=2, level=0, extra=1).
    #   No far cands -> localOnly.
    # Row 2 (game 2, k=1): fresh game, forced jump only -> (8,8)=80 from prev=(0,0)=0; prev_gap=30000 ms (clipped to MAX_GAP_MS).
    rec0 = {
        "game": 1, "k": 1, "prev": 0, "prev_kind": 0, "index": 6, "target": 1,
        "prev_opened": -1, "prev_opened_zeros": 2, "prev_gap": np.nan, "rem_safe": 71, "trail0": -1,
        "cands": [(2, flg, 1, 1, 0), (6, chd, 0, 0, 3), (7, rev, 2, 1, 0)],
    }
    rec1 = {
        "game": 1, "k": 2, "prev": 6, "prev_kind": chd, "index": 5, "target": 0,
        "prev_opened": 4, "prev_opened_zeros": 0, "prev_gap": 500.0, "rem_safe": 35, "trail0": 0,
        "cands": [(5, rev, 0, 0, 0), (7, flg, 2, 0, 1)],
    }
    rec2 = {
        "game": 2, "k": 1, "prev": 0, "prev_kind": flg, "index": 80, "target": 0,
        "prev_opened": 8, "prev_opened_zeros": 0, "prev_gap": 30000.0, "rem_safe": 0, "trail0": -1,
        "cands": [(80, rev, 3, 2, 0)],
    }
    rows = make_rows("9x9/10@standard", [rec0, rec1, rec2])
    pctx, lfctx, has_loc, has_far, is_jump = oj.build_context_features(rows)

    assert has_loc.tolist() == [True, True, False], has_loc
    assert has_far.tolist() == [True, False, True], has_far
    assert is_jump.tolist() == [False, True, True, False, False, True], is_jump

    # Row 0 prev context: reveal(0), not jump, first_scored=1, opened_zeros=1, no_gap=1, progress=0.0
    assert pctx[0, 0] == 0.0 and pctx[0, 1] == 0.0 and pctx[0, 2] == 0.0 and pctx[0, 3] == 0.0
    assert pctx[0, 4] == 1.0 and pctx[0, 5] == 0.0 and pctx[0, 6] == 0.0 and pctx[0, 7] == 1.0
    assert pctx[0, 8] == 0.0 and pctx[0, 9] == 1.0 and math.isclose(pctx[0, 10], 0.0)
    # Row 0 local/far: 1 local at dist 2, no chord, not fresh, no counting, only flags, only non-completing flags;
    #   2 far, far fresh=1, far chord=1, far counting=1.
    assert math.isclose(lfctx[0, 0], math.log1p(1))
    assert lfctx[0, 1:7].tolist() == [1.0, 0.0, 0.0, 1.0, 1.0, 1.0], lfctx[0, 1:7]
    assert math.isclose(lfctx[0, 7], math.log1p(2))
    assert lfctx[0, 8:11].tolist() == [1.0, 1.0, 1.0], lfctx[0, 8:11]

    # Row 1 prev context: chord(1), prev_was_jump=1 (dist 0->6 = 6), opened 2-5=1, log(0.5), progress=36/71
    assert pctx[1, 1] == 1.0 and pctx[1, 3] == 1.0 and pctx[1, 4] == 0.0 and pctx[1, 5] == 1.0
    assert math.isclose(pctx[1, 8], math.log(0.5), rel_tol=1e-9) and pctx[1, 9] == 0.0
    assert math.isclose(pctx[1, 10], 1.0 - 35.0 / 71.0, rel_tol=1e-9)
    # Row 1 local/far: 2 local (min dist 1, no chord, fresh=1, has counting, not only flags), 0 far.
    assert math.isclose(lfctx[1, 0], math.log1p(2))
    assert lfctx[1, 1:7].tolist() == [0.0, 0.0, 1.0, 0.0, 0.0, 0.0], lfctx[1, 1:7]
    assert lfctx[1, 7:11].tolist() == [0.0, 0.0, 0.0, 0.0], lfctx[1, 7:11]

    # Row 2 prev context: flag, opened 6+, prev_gap clipped to MAX_GAP_MS (15 s), progress=1.0
    assert pctx[2, 0] == 1.0 and pctx[2, 6] == 1.0
    assert math.isclose(pctx[2, 8], math.log(ev.MAX_GAP_MS / 1000.0), rel_tol=1e-9) and pctx[2, 9] == 0.0
    assert math.isclose(pctx[2, 10], 1.0)
    assert lfctx[2, 0:7].tolist() == [0.0] * 7
    assert math.isclose(lfctx[2, 7], math.log1p(1)) and lfctx[2, 8:11].tolist() == [0.0, 0.0, 0.0]

    # Jump gate matrix must be 0 on non-jump candidates and exact row context on jump candidates.
    row_of = np.repeat(np.arange(3), np.diff(rows.offsets))
    all_ctx = np.hstack([pctx, lfctx])
    gate = oj.build_jump_gate_matrix(all_ctx, row_of, is_jump)
    assert np.all(gate[0] == 0.0) and np.all(gate[3] == 0.0) and np.all(gate[4] == 0.0)
    assert np.allclose(gate[1], all_ctx[0]) and np.allclose(gate[2], all_ctx[0])
    assert np.allclose(gate[5], all_ctx[2])

    # Permuting candidate order inside rows must produce identical row context features.
    rec0_rev = dict(rec0, cands=list(reversed(rec0["cands"])), target=1)
    rec1_rev = dict(rec1, cands=list(reversed(rec1["cands"])), target=1)
    rows_rev = make_rows("9x9/10@standard", [rec0_rev, rec1_rev, rec2])
    pctx_r, lfctx_r, has_loc_r, has_far_r, _ = oj.build_context_features(rows_rev)
    assert np.array_equal(pctx, pctx_r) and np.array_equal(lfctx, lfctx_r)
    assert np.array_equal(has_loc, has_loc_r) and np.array_equal(has_far, has_far_r)


def test_validation_fails_loudly() -> None:
    rev = ev.KINDS.index("reveal")
    bad_cases = [
        # Non-consecutive k
        make_rows("9x9/10@standard", [
            {"game": 1, "k": 1, "prev": 0, "index": 1, "target": 0, "trail0": -1, "cands": [(1, rev, 0, 0, 0)]},
            {"game": 1, "k": 3, "prev": 1, "index": 2, "target": 0, "trail0": 0, "cands": [(2, rev, 0, 0, 0)]},
        ]),
        # Mismatched prev_index
        make_rows("9x9/10@standard", [
            {"game": 1, "k": 1, "prev": 0, "index": 1, "target": 0, "trail0": -1, "cands": [(1, rev, 0, 0, 0)]},
            {"game": 1, "k": 2, "prev": 9, "index": 2, "target": 0, "trail0": 0, "cands": [(2, rev, 0, 0, 0)]},
        ]),
        # Mismatched trail0
        make_rows("9x9/10@standard", [
            {"game": 1, "k": 1, "prev": 0, "index": 1, "target": 0, "trail0": -1, "cands": [(1, rev, 0, 0, 0)]},
            {"game": 1, "k": 2, "prev": 1, "index": 2, "target": 0, "trail0": 5, "cands": [(2, rev, 0, 0, 0)]},
        ]),
        # Out-of-range rem_safe (> 71 on Beginner)
        make_rows("9x9/10@standard", [
            {"game": 1, "k": 1, "prev": 0, "index": 1, "target": 0, "trail0": -1, "rem_safe": 72,
             "cands": [(1, rev, 0, 0, 0)]},
        ]),
    ]
    for bad in bad_cases:
        try:
            oj.build_context_features(bad)
            raise AssertionError("expected ValueError")
        except ValueError:
            pass


def test_binary_scoring_and_logspace_stability() -> None:
    rev = ev.KINDS.index("reveal")
    rows = make_rows("9x9/10@standard", [
        # Row 0: local cand (1,0)=1, far cand (8,8)=80; actual is far (target=1)
        {"game": 1, "k": 1, "prev": 0, "index": 80, "target": 1, "trail0": -1,
         "cands": [(1, rev, 0, 0, 0), (80, rev, 0, 0, 0)]},
        # Row 1: extreme scores (+500 local, -500 far), actual is far (target=1) -> p underflows to 0, log-space NLL exact 1000
        {"game": 2, "k": 1, "prev": 0, "index": 80, "target": 1, "trail0": -1,
         "cands": [(1, rev, 0, 0, 0), (80, rev, 0, 0, 0)]},
    ])
    _, _, _, _, is_jump = oj.build_context_features(rows)
    scores = np.array([1.0, 2.0, 500.0, -500.0], dtype=np.float64)
    got = oj.score_choice_and_jump(scores, rows, is_jump, np.array([0, 1]), np.array([True, True]))
    p0 = math.exp(2.0) / (math.exp(1.0) + math.exp(2.0))
    assert math.isclose(got["pJump"][0], p0, rel_tol=1e-12)
    assert math.isclose(got["binaryNll"][0], -math.log(p0), rel_tol=1e-12)
    assert math.isclose(got["brier"][0], (p0 - 1.0) ** 2, rel_tol=1e-12)
    assert got["pJump"][1] == 0.0
    assert math.isfinite(got["binaryNll"][1]) and math.isclose(got["binaryNll"][1], 1000.0, rel_tol=1e-12)


def test_weighted_roc_pr_auc_exact_and_ties() -> None:
    # Hand-checked example with ties:
    # Scores: [0.9, 0.5, 0.5, 0.1], Labels: [1, 1, 0, 0]
    # Group 0 (0.9): pos=1, neg=0 -> cum_pos=1, cum_tot=1 -> prec=1.0
    # Group 1 (0.5): pos=1, neg=1 -> cum_pos=2, cum_tot=3 -> prec=2/3
    # Group 2 (0.1): pos=0, neg=1 -> cum_pos=2, cum_tot=4
    # Exact ROC = (1*(2-0+0) + 1*(2-1+0.5)) / (2*2) = (2 + 1.5)/4 = 0.875
    # Exact PR  = (1*1.0 + 1*(2/3)) / 2 = 5/6
    scores = np.array([0.9, 0.5, 0.5, 0.1])
    y = np.array([1.0, 1.0, 0.0, 0.0])
    gid, ng = oj._prep_rank_groups(scores)
    roc, pr = oj.weighted_roc_pr_auc(gid, ng, y, np.ones(4))
    assert math.isclose(roc, 0.875, rel_tol=1e-12) and math.isclose(roc, lc.auc(scores, y), rel_tol=1e-12)
    assert math.isclose(pr, 5.0 / 6.0, rel_tol=1e-12)

    # Check weighted bootstrap identity against explicit row concatenation on random data with ties.
    rng = np.random.default_rng(7)
    s_rand = rng.choice([0.1, 0.2, 0.5, 0.8], size=40)
    y_rand = rng.integers(0, 2, size=40).astype(np.float64)
    w_int = rng.integers(0, 4, size=40)
    gid_r, ng_r = oj._prep_rank_groups(s_rand)
    roc_w, pr_w = oj.weighted_roc_pr_auc(gid_r, ng_r, y_rand, w_int.astype(np.float64))
    s_exp = np.repeat(s_rand, w_int)
    y_exp = np.repeat(y_rand, w_int)
    assert math.isclose(roc_w, lc.auc(s_exp, y_exp), rel_tol=1e-12)
    gid_e, ng_e = oj._prep_rank_groups(s_exp)
    _, pr_e = oj.weighted_roc_pr_auc(gid_e, ng_e, y_exp, np.ones(len(y_exp)))
    assert math.isclose(pr_w, pr_e, rel_tol=1e-12)

    # Single-class input must raise loudly.
    try:
        oj.weighted_roc_pr_auc(gid, ng, np.zeros(4), np.ones(4))
        raise AssertionError("expected ValueError on single-class AUC")
    except ValueError:
        pass


def test_scopes_and_empty_secondary() -> None:
    scopes = oj.row_scopes(
        has_local=np.array([True, True, False, True]),
        has_far=np.array([True, False, True, True]),
        actual_jump=np.array([True, False, True, False]),
    )
    assert scopes["bothLocalAndFar"].tolist() == [True, False, False, True]
    assert scopes["localOnly"].tolist() == [False, True, False, False]
    assert scopes["forcedJumps"].tolist() == [False, False, True, False]
    assert scopes["optionalJumps"].tolist() == [True, False, False, False]
    assert scopes["stayedLocal"].tolist() == [False, False, False, True]

    part = {
        "key": "9x9/10@standard",
        "games": np.array([10, 10, 20, 20]),
        "actualJump": np.array([True, False, True, False]),
        "scopes": {
            "allMoves": np.array([True, True, True, True]),
            "bothLocalAndFar": np.array([True, True, True, True]),
            "localOnly": np.array([False, False, False, False]),
            "forcedJumps": np.array([False, False, False, False]),
            "optionalJumps": np.array([True, False, True, False]),
            "stayedLocal": np.array([False, True, False, True]),
        },
        "choice": {
            "base": {"top1": np.array([False, True, False, True]), "top3": np.array([True, True, True, True]),
                     "nll": np.array([2.0, 0.5, 2.0, 0.5])},
            "+jump gate": {"top1": np.array([True, True, True, True]), "top3": np.array([True, True, True, True]),
                           "nll": np.array([1.0, 0.5, 1.0, 0.5])},
        },
        "binary": {
            "base": {"pJump": np.array([0.2, 0.4, 0.2, 0.4]), "binaryNll": np.array([1.6, 0.5, 1.6, 0.5]),
                     "brier": np.array([0.64, 0.16, 0.64, 0.16])},
            "+jump gate": {"pJump": np.array([0.8, 0.2, 0.8, 0.2]), "binaryNll": np.array([0.2, 0.2, 0.2, 0.2]),
                           "brier": np.array([0.04, 0.04, 0.04, 0.04])},
        },
    }
    ch = oj.summarize_choice([part], "+jump gate", np.random.default_rng(0), bootstrap=50)
    assert ch["localOnly"] == {"estimable": False, "moves": 0, "games": 0}
    assert ch["forcedJumps"] == {"estimable": False, "moves": 0, "games": 0}
    assert math.isclose(ch["allMoves"]["top1Change"], 0.5)
    assert math.isclose(ch["bothLocalAndFar"]["nllChange"], -0.5)

    bn = oj.summarize_binary([part], "+jump gate", np.random.default_rng(0), bootstrap=50)
    assert bn["moves"] == 4 and bn["optionalJumps"] == 2 and bn["games"] == 2
    assert math.isclose(bn["rocAucBase"], 0.0) and math.isclose(bn["rocAucNew"], 1.0)
    assert math.isclose(bn["rocAucChange"], 1.0) and math.isclose(bn["binaryNllChange"], -0.85)

    # Empty primary scope must fail loudly.
    empty_part = dict(part, scopes={s: np.zeros(4, dtype=bool) for s in oj.CHOICE_SCOPES})
    try:
        oj.summarize_choice([empty_part], "+jump gate", np.random.default_rng(0), bootstrap=10)
        raise AssertionError("expected ValueError on empty primary scope")
    except ValueError:
        pass


def test_check_clean_covers_dependencies() -> None:
    with tempfile.TemporaryDirectory() as d:
        repo = pathlib.Path(d)
        git = lambda *args: subprocess.run(["git", "-C", d, *args], check=True, capture_output=True)
        git("init", "-q")
        git("config", "user.email", "test@example.invalid")
        git("config", "user.name", "test")
        (repo / "feature.js").write_text("a\n")
        (repo / "other.js").write_text("a\n")
        git("add", ".")
        git("commit", "-q", "-m", "init")
        oj.check_clean(repo, ("feature.js",))
        (repo / "other.js").write_text("b\n")
        oj.check_clean(repo, ("feature.js",))  # outside the dependencies
        (repo / "feature.js").write_text("b\n")
        try:
            oj.check_clean(repo, ("feature.js",))
        except RuntimeError as e:
            assert "feature.js" in str(e), e
        else:
            raise AssertionError("expected RuntimeError for a modified dependency")
    assert "next-move.js" in oj.CODE_DEPENDENCIES and "analysis/state_drift/drift.py" in oj.CODE_DEPENDENCIES


def test_publish_never_overwrites() -> None:
    with tempfile.TemporaryDirectory() as d:
        path = pathlib.Path(d) / "out.json"
        path.write_text("first")  # appeared after the run's preflight check
        try:
            oj.publish(path, "second")
        except FileExistsError:
            pass
        else:
            raise AssertionError("expected FileExistsError")
        assert path.read_text() == "first" and sorted(p.name for p in pathlib.Path(d).iterdir()) == ["out.json"]
        race = pathlib.Path(d) / "race.json"
        texts = [str(i) * 100_000 for i in range(6)]
        outcomes: list[str] = []

        def run(text: str) -> None:
            try:
                oj.publish(race, text)
                outcomes.append("published")
            except FileExistsError:
                outcomes.append("exists")
        threads = [threading.Thread(target=run, args=(t,)) for t in texts]
        for th in threads:
            th.start()
        for th in threads:
            th.join()
        assert sorted(outcomes) == ["exists"] * 5 + ["published"], outcomes
        assert race.read_text() in texts
        assert sorted(p.name for p in pathlib.Path(d).iterdir()) == ["out.json", "race.json"]


def main() -> None:
    test_context_features_and_order_invariance()
    test_validation_fails_loudly()
    test_binary_scoring_and_logspace_stability()
    test_weighted_roc_pr_auc_exact_and_ties()
    test_scopes_and_empty_secondary()
    test_check_clean_covers_dependencies()
    test_publish_never_overwrites()
    print("test_optional_jumps: ok")


if __name__ == "__main__":
    main()
