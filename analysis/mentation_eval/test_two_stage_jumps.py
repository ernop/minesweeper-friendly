"""Tests for two_stage_jumps.py on hand-built rows and synthetic fits.

Usage: .venv/bin/python test_two_stage_jumps.py
"""
from __future__ import annotations

import math
import pathlib
import subprocess
import tempfile
from types import SimpleNamespace

import numpy as np
from scipy.special import logsumexp

import evaluate as ev
import optional_jumps as oj
import two_stage_jumps as ts


def cell9(x: int, y: int) -> int:
    return y * 9 + x


def make_rows(key: str, records: list[dict]) -> ev.Rows:
    """Build a minimal Rows-like namespace including start timestamps for two-stage tests."""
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
    games = np.array([r["game"] for r in records], dtype=np.int64)
    starts = np.array([r.get("start", r["game"] - 50) for r in records], dtype=np.int64)
    return SimpleNamespace(
        key=key,
        game=games,
        start=starts,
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


def test_fit_local_only_logit_filters_and_order_invariance() -> None:
    rev, chd = ev.KINDS.index("reveal"), ev.KINDS.index("chord")
    # Build training rows:
    # - 8 local multi-candidate moves where the preferred local candidate (x[:,0]=1) is chosen
    # - 2 jump moves with opposite feature signal (must be ignored by fit_local_only_logit!)
    # - 2 single-local rows and 1 non-scorable row (must be ignored!)
    records = []
    feats = []
    for g in range(1, 9):
        # prev=(2,2): local (2,1) & (3,2), far (8,8)
        records.append({
            "game": g * 100, "k": 1, "prev": cell9(2, 2), "index": cell9(2, 1), "target": 0,
            "cands": [
                (cell9(2, 1), chd, 0, 0, 2),
                (cell9(3, 2), rev, 2, 0, 0),
                (cell9(8, 8), rev, 0, 0, 0),
            ],
        })
        feats.extend([[1.0, 0.0], [0.0, 1.0], [0.0, 5.0]])
    # Jump moves where x[:,1]=1 is chosen: must NOT pollute local weights.
    for g in range(9, 13):
        records.append({
            "game": g * 100, "k": 1, "prev": cell9(2, 2), "index": cell9(8, 8), "target": 2,
            "cands": [
                (cell9(2, 1), chd, 0, 0, 2),
                (cell9(3, 2), rev, 2, 0, 0),
                (cell9(8, 8), rev, 0, 0, 0),
            ],
        })
        feats.extend([[10.0, 0.0], [0.0, 0.0], [0.0, 10.0]])
    # Single-local and non-scorable rows.
    records.append({
        "game": 1300, "k": 1, "prev": cell9(2, 2), "index": cell9(2, 1), "target": 0,
        "cands": [(cell9(2, 1), rev, 0, 0, 0), (cell9(8, 8), rev, 0, 0, 0)],
    })
    feats.extend([[0.0, 99.0], [99.0, 0.0]])
    records.append({
        "game": 1400, "k": 1, "prev": cell9(2, 2), "index": cell9(5, 5), "target": -1,
        "cands": [(cell9(2, 1), rev, 0, 0, 0), (cell9(3, 2), rev, 0, 0, 0)],
    })
    feats.extend([[0.0, 99.0], [99.0, 0.0]])

    rows = make_rows("9x9/10@standard", records)
    x = np.array(feats, dtype=np.float32)
    _, _, _, dist, _ = ev.candidate_geometry(rows)
    is_jump = dist >= ev.JUMP_DIST
    train = np.ones(len(records), dtype=bool)

    w = ts.fit_local_only_logit(rows, x, is_jump, train)
    assert w[0] > 1.0 and w[1] < -1.0, f"local-only weights did not ignore jumps/singletons: {w}"

    # Permute candidate order on every row and confirm identical fitted weights.
    perm_records = []
    perm_feats = []
    cursor = 0
    for rec in records:
        nc = len(rec["cands"])
        block_f = feats[cursor:cursor + nc]
        cursor += nc
        order = list(reversed(range(nc)))
        new_cands = [rec["cands"][j] for j in order]
        new_t = order.index(rec["target"]) if rec["target"] >= 0 else -1
        perm_records.append(dict(rec, cands=new_cands, target=new_t))
        perm_feats.extend(block_f[j] for j in order)
    rows_p = make_rows("9x9/10@standard", perm_records)
    x_p = np.array(perm_feats, dtype=np.float32)
    _, _, _, dist_p, _ = ev.candidate_geometry(rows_p)
    w_p = ts.fit_local_only_logit(rows_p, x_p, dist_p >= ev.JUMP_DIST, train)
    assert np.allclose(w, w_p, atol=1e-6), f"candidate-order sensitivity: {w} vs {w_p}"

    # Empty local-multi training set must raise loudly.
    only_jumps = np.zeros(len(records), dtype=bool)
    only_jumps[8:13] = True
    try:
        ts.fit_local_only_logit(rows, x, is_jump, only_jumps)
        raise AssertionError("expected ValueError when no multi-local training rows exist")
    except ValueError:
        pass


def test_build_oof_folds_partition_and_overlap_purging() -> None:
    rev = ev.KINDS.index("reveal")
    # 10 training games; game 4 starts early and ends inside fold 1, while game 5
    # starts before game 4 ends -> strict overlap across fold boundary!
    # Fold blocks (10 games, 5 folds -> 2 games per fold):
    #   fold 0: games 100 (50..100), 200 (150..200)
    #   fold 1: games 300 (250..300), 400 (180..400)  <-- starts at 180 (< 200), so overlaps game 200!
    #   fold 2: games 500 (350..500), 600 (500..600)  <-- game 500 starts at 350 (< 400), overlaps fold 1!
    #                                                     game 600 starts at 500 == 500 (exact touch, no overlap with 500)
    #   fold 3: games 700 (650..700), 800 (750..800)
    #   fold 4: games 900 (850..900), 1000 (950..1000)
    specs = [
        (100, 50), (200, 150),
        (300, 250), (400, 180),
        (500, 350), (600, 500),
        (700, 650), (800, 750),
        (900, 850), (1000, 950),
        (1200, 1100),  # test game
    ]
    records = [{
        "game": end, "start": st, "k": 1, "prev": cell9(0, 0), "index": cell9(1, 0), "target": 0,
        "cands": [(cell9(1, 0), rev, 0, 0, 0)],
    } for end, st in specs]
    rows = make_rows("9x9/10@standard", records)
    train_mask = rows.game <= 1000
    folds = ts.build_oof_folds(rows, train_mask, n_folds=5)
    assert len(folds) == 5

    covered = np.zeros(len(records), dtype=bool)
    for f_idx, (fit_m, val_m, purged) in enumerate(folds):
        assert not (fit_m & val_m).any()
        assert not (fit_m & (~train_mask)).any()
        assert not (val_m & (~train_mask)).any()
        assert not (covered & val_m).any()
        covered |= val_m
        v_min = int(rows.start[val_m].min())
        v_max = int(rows.game[val_m].max())
        assert not ((rows.game[fit_m] > v_min) & (rows.start[fit_m] < v_max)).any()
        if f_idx == 0:
            # fold 0 span is [50, 200]; game 400 (180..400) overlaps -> 1 purged.
            assert purged == 1 and not fit_m[3] and fit_m[2]
        elif f_idx == 1:
            # fold 1 span is [180, 400]; game 200 (150..200) and game 500 (350..500) overlap -> 2 purged.
            assert purged == 2 and not fit_m[1] and not fit_m[4] and fit_m[0] and fit_m[5]
        elif f_idx == 2:
            # fold 2 span is [350, 600]; game 400 (180..400) overlaps -> 1 purged; game 700 (650..700) does not.
            assert purged == 1 and not fit_m[3] and fit_m[6]
        else:
            assert purged == 0
    assert np.array_equal(covered, train_mask)

    # Too few games raises.
    try:
        ts.build_oof_folds(rows, rows.game <= 300, n_folds=5)
        raise AssertionError("expected ValueError with fewer training games than folds")
    except ValueError as error:
        assert "need at least 5 training games" in str(error), error

    # A start after its end raises for that reason, with games enough for the
    # folds so the game count cannot be what refuses it.
    bad_rows = make_rows("9x9/10@standard", [dict(records[0], start=records[0]["game"] + 100)] + records[1:])
    try:
        ts.build_oof_folds(bad_rows, np.ones(len(bad_rows.game), dtype=bool), n_folds=2)
        raise AssertionError("expected ValueError on start > endedAt")
    except ValueError as error:
        assert "start > endedAt" in str(error), error


def test_compute_inclusive_values_and_nan_isolation() -> None:
    rev = ev.KINDS.index("reveal")
    records = [
        # bothLocalAndFar
        {
            "game": 100, "k": 1, "prev": cell9(1, 1), "index": cell9(2, 1), "target": 0,
            "cands": [
                (cell9(2, 1), rev, 0, 0, 0),  # local
                (cell9(1, 2), rev, 0, 0, 0),  # local
                (cell9(7, 7), rev, 0, 0, 0),  # jump
                (cell9(8, 8), rev, 0, 0, 0),  # jump
            ],
        },
        # localOnly
        {
            "game": 100, "k": 2, "prev": cell9(2, 1), "index": cell9(1, 1), "target": 0,
            "cands": [(cell9(1, 1), rev, 0, 0, 0)],
        },
    ]
    rows = make_rows("9x9/10@standard", records)
    _, _, _, dist, _ = ev.candidate_geometry(rows)
    is_jump = dist >= ev.JUMP_DIST

    # NaN in unused pools proves strict isolation.
    loc_scores = np.array([1.2, -0.4, np.nan, np.nan, 0.5], dtype=np.float64)
    jmp_scores = np.array([np.nan, np.nan, 0.7, 2.1, np.nan], dtype=np.float64)
    inc = ts.compute_inclusive_values(rows, is_jump, loc_scores, jmp_scores, np.array([0]))
    assert math.isclose(inc[0, 0], float(logsumexp([1.2, -0.4])), rel_tol=1e-12)
    assert math.isclose(inc[0, 1], float(logsumexp([0.7, 2.1])), rel_tol=1e-12)

    # Calling on localOnly row must raise loudly.
    try:
        ts.compute_inclusive_values(rows, is_jump, loc_scores, jmp_scores, np.array([1]))
        raise AssertionError("expected ValueError on localOnly row")
    except ValueError:
        pass


def test_fit_gate_logistic_stability_and_errors() -> None:
    rng = np.random.default_rng(42)
    n = 200
    signal = rng.normal(size=n)
    const_col = np.full(n, 3.0)
    x = np.column_stack([signal, const_col])
    y = (signal > 0.0).astype(np.float64)
    model = ts.fit_gate_logistic(x, y)
    p, lp, l1mp = oj.predict_logistic_logspace(model, x)
    assert np.all(np.isfinite(p)) and np.all(np.isfinite(lp)) and np.all(np.isfinite(l1mp))
    assert float(p[y == 1].mean()) > 0.90 and float(p[y == 0].mean()) < 0.10
    assert abs(model[0][2]) < 1e-9  # constant column stays zero weight

    # Single-class y raises.
    try:
        ts.fit_gate_logistic(x, np.zeros(n))
        raise AssertionError("expected ValueError on single-class training gate")
    except ValueError:
        pass

    # Non-finite x raises.
    x_bad = x.copy()
    x_bad[0, 0] = np.nan
    try:
        ts.fit_gate_logistic(x_bad, y)
        raise AssertionError("expected ValueError on NaN feature")
    except ValueError:
        pass


def test_combine_two_stage_log_probs_exact_factorization_and_isolation() -> None:
    rev = ev.KINDS.index("reveal")
    records = [
        # Row 0: localOnly (2 local cands)
        {
            "game": 100, "k": 1, "prev": cell9(1, 1), "index": cell9(2, 1), "target": 0,
            "cands": [(cell9(2, 1), rev, 0, 0, 0), (cell9(1, 2), rev, 0, 0, 0)],
        },
        # Row 1: forcedJumps (2 jump cands)
        {
            "game": 100, "k": 2, "prev": cell9(1, 1), "index": cell9(7, 7), "target": 0,
            "cands": [(cell9(7, 7), rev, 0, 0, 0), (cell9(8, 8), rev, 0, 0, 0)],
        },
        # Row 2: bothLocalAndFar (2 local + 2 jump)
        {
            "game": 100, "k": 3, "prev": cell9(1, 1), "index": cell9(7, 7), "target": 2,
            "cands": [
                (cell9(2, 1), rev, 0, 0, 0),
                (cell9(1, 2), rev, 0, 0, 0),
                (cell9(7, 7), rev, 0, 0, 0),
                (cell9(8, 8), rev, 0, 0, 0),
            ],
        },
        # Row 3: unselected row (stays NaN)
        {
            "game": 100, "k": 4, "prev": cell9(1, 1), "index": cell9(2, 1), "target": 0,
            "cands": [(cell9(2, 1), rev, 0, 0, 0)],
        },
    ]
    rows = make_rows("9x9/10@standard", records)
    _, _, _, dist, _ = ev.candidate_geometry(rows)
    is_jump = dist >= ev.JUMP_DIST

    loc_scores = np.array([1.5, -0.5, np.nan, np.nan, 0.8, -0.2, np.nan, np.nan, 99.0], dtype=np.float64)
    jmp_scores = np.array([np.nan, np.nan, 2.0, 0.0, np.nan, np.nan, 1.0, -1.0, np.nan], dtype=np.float64)
    p_j = 0.25
    glp = np.array([np.nan, np.nan, math.log(p_j), np.nan], dtype=np.float64)
    gl1mp = np.array([np.nan, np.nan, math.log(1.0 - p_j), np.nan], dtype=np.float64)

    comb = ts.combine_two_stage_log_probs(rows, is_jump, loc_scores, jmp_scores, glp, gl1mp, np.array([0, 1, 2]))
    assert np.isnan(comb[8])
    for r in range(3):
        a, b = int(rows.offsets[r]), int(rows.offsets[r + 1])
        assert abs(float(logsumexp(comb[a:b]))) < 1e-12

    # Verify exact factorization on row 2.
    seg2 = comb[4:8]
    probs2 = np.exp(seg2)
    assert math.isclose(float(probs2[:2].sum()), 1.0 - p_j, rel_tol=1e-12)
    assert math.isclose(float(probs2[2:].sum()), p_j, rel_tol=1e-12)
    cond_l = np.exp(np.array([0.8, -0.2]) - logsumexp([0.8, -0.2]))
    cond_j = np.exp(np.array([1.0, -1.0]) - logsumexp([1.0, -1.0]))
    assert np.allclose(probs2[:2] / (1.0 - p_j), cond_l, atol=1e-12)
    assert np.allclose(probs2[2:] / p_j, cond_j, atol=1e-12)

    # Unnormalized gate must raise loudly.
    bad_glp = glp.copy()
    bad_glp[2] = math.log(0.4)
    try:
        ts.combine_two_stage_log_probs(rows, is_jump, loc_scores, jmp_scores, bad_glp, gl1mp, np.array([2]))
        raise AssertionError("expected ValueError on unnormalized gate")
    except ValueError:
        pass


def test_score_full_5part_decomp_and_within_local_ties() -> None:
    rev = ev.KINDS.index("reveal")
    records = [
        # Row 0: localOnly, tied top scores -> top1 must be False (ties count against model).
        {
            "game": 100, "k": 1, "prev": cell9(1, 1), "index": cell9(2, 1), "target": 0,
            "cands": [(cell9(2, 1), rev, 0, 0, 0), (cell9(1, 2), rev, 0, 0, 0)],
        },
        # Row 1: forcedJumps, strict top1
        {
            "game": 100, "k": 2, "prev": cell9(1, 1), "index": cell9(7, 7), "target": 0,
            "cands": [(cell9(7, 7), rev, 0, 0, 0), (cell9(8, 8), rev, 0, 0, 0)],
        },
        # Row 2: bothLocalAndFar, stayed local
        {
            "game": 100, "k": 3, "prev": cell9(1, 1), "index": cell9(2, 1), "target": 0,
            "cands": [(cell9(2, 1), rev, 0, 0, 0), (cell9(1, 2), rev, 0, 0, 0), (cell9(8, 8), rev, 0, 0, 0)],
        },
        # Row 3: bothLocalAndFar, optional jump
        {
            "game": 100, "k": 4, "prev": cell9(1, 1), "index": cell9(7, 7), "target": 1,
            "cands": [(cell9(2, 1), rev, 0, 0, 0), (cell9(7, 7), rev, 0, 0, 0), (cell9(8, 8), rev, 0, 0, 0)],
        },
    ]
    rows = make_rows("9x9/10@standard", records)
    _, _, _, dist, _ = ev.candidate_geometry(rows)
    is_jump = dist >= ev.JUMP_DIST
    scores = np.array([
        1.0, 1.0,             # row 0: tie
        2.0, 0.5,             # row 1: strict top1
        1.5, 0.2, -0.3,       # row 2: stay
        0.9, 1.4, 0.1,        # row 3: optional jump
    ], dtype=np.float64)
    sel = np.array([0, 1, 2, 3])
    actual_jump = np.array([False, True, False, True])

    sc = ts.score_full_and_decomp(scores, rows, is_jump, sel, actual_jump)
    assert not sc["top1"][0] and sc["top1"][1] and sc["top1"][2] and sc["top1"][3]
    total_5 = (
        sc["localOnlyNllContrib"] + sc["forcedJumpNllContrib"]
        + sc["bothBinaryNllContrib"] + sc["bothWithinLocalNllContrib"] + sc["bothWithinJumpNllContrib"]
    )
    assert np.allclose(total_5, sc["nll"], atol=1e-12)
    assert sc["localOnlyNllContrib"][0] == sc["nll"][0] and sc["localOnlyNllContrib"][1:].sum() == 0.0
    assert sc["forcedJumpNllContrib"][1] == sc["nll"][1] and sc["forcedJumpNllContrib"][[0, 2, 3]].sum() == 0.0
    assert np.isnan(sc["binaryNll"][0]) and np.isnan(sc["binaryNll"][1])
    assert math.isclose(sc["binaryNll"][2] + sc["withinLocalNllContrib"][2], sc["nll"][2], rel_tol=1e-12)
    assert sc["withinJumpNllContrib"][2] == 0.0
    assert math.isclose(sc["binaryNll"][3] + sc["withinJumpNllContrib"][3], sc["nll"][3], rel_tol=1e-12)
    assert sc["withinLocalNllContrib"][3] == 0.0

    # Within-local scoring checks tie handling and rejects jump rows.
    loc_sc = ts.score_within_local(scores, rows, is_jump, np.array([0, 2]))
    assert not loc_sc["top1"][0] and loc_sc["top1"][1]
    assert np.array_equal(loc_sc["nLocalCands"], np.array([2, 2]))
    try:
        ts.score_within_local(scores, rows, is_jump, np.array([1]))
        raise AssertionError("expected ValueError when passing a jump row to score_within_local")
    except ValueError:
        pass


def test_end_to_end_synthetic_two_stage_pipeline_and_identities() -> None:
    rev, flg, chd = ev.KINDS.index("reveal"), ev.KINDS.index("flag"), ev.KINDS.index("chord")
    rng = np.random.default_rng(20261227)
    records = []
    # 15 sequential non-overlapping games (12 train + 3 test under TEST_FRACTION=0.2),
    # each containing localOnlyMulti, forcedMultiJump, bothLocalAndFar stay, and bothLocalAndFar jump.
    for g in range(1, 16):
        end_t = g * 1000
        start_t = end_t - 400
        # Move 1: localOnlyMulti (2 local cands)
        records.append({
            "game": end_t, "start": start_t, "k": 1, "prev": cell9(1, 1),
            "index": cell9(2, 1), "target": 0, "prev_opened": 3, "prev_opened_zeros": 1,
            "cands": [(cell9(2, 1), chd, 0, 0, 3), (cell9(1, 2), rev, 4, 1, 0)],
        })
        # Move 2: forcedMultiJump (2 jump cands)
        records.append({
            "game": end_t, "start": start_t, "k": 2, "prev": cell9(2, 1), "trail0": cell9(1, 1),
            "index": cell9(7, 1), "target": 0, "prev_opened": 1, "prev_opened_zeros": 0,
            "prev_gap": 240.0,
            "cands": [(cell9(7, 1), chd, 0, 0, 4), (cell9(8, 8), rev, 6, 1, 0)],
        })
        # Move 3: bothLocalAndFar -> stayed local
        records.append({
            "game": end_t, "start": start_t, "k": 3, "prev": cell9(7, 1), "trail0": cell9(2, 1),
            "index": cell9(6, 1), "target": 0, "prev_opened": 2, "prev_opened_zeros": 0,
            "prev_gap": 180.0,
            "cands": [
                (cell9(6, 1), chd, 0, 0, 2),
                (cell9(7, 2), rev, 3, 0, 0),
                (cell9(1, 7), rev, 5, 1, 0),
                (cell9(0, 8), rev, 8, 1, 0),
            ],
        })
        # Move 4: bothLocalAndFar -> optional jump (local has only stale non-completing flag)
        records.append({
            "game": end_t, "start": start_t, "k": 4, "prev": cell9(6, 1), "trail0": cell9(7, 1),
            "index": cell9(1, 7), "target": 1, "prev_opened": 0, "prev_opened_zeros": 0,
            "prev_gap": 700.0, "prev_kind": 1,
            "cands": [
                (cell9(5, 1), flg, 5, 1, 0),
                (cell9(1, 7), chd, 0, 0, 4),
                (cell9(0, 8), rev, 7, 1, 0),
            ],
        })
        # Move 5: bothLocalAndFar -> alternates stay vs optional jump across games
        m5_target = 2 if g % 2 == 0 else 0
        m5_cands = [
            (cell9(2, 7), rev, 1, 0, 0),
            (cell9(1, 6), flg, 4, 0, 0),
            (cell9(6, 7), chd, 0, 0, 3),
            (cell9(8, 2), rev, 6, 1, 0),
        ]
        records.append({
            "game": end_t, "start": start_t, "k": 5, "prev": cell9(1, 7), "trail0": cell9(6, 1),
            "index": m5_cands[m5_target][0], "target": m5_target, "prev_opened": 1, "prev_opened_zeros": 0,
            "prev_gap": 420.0,
            "cands": m5_cands,
        })

    rows = make_rows("9x9/10@standard", records)
    n_cands = len(rows.c_index)
    row_of = np.repeat(np.arange(len(records)), np.diff(rows.offsets))
    # Synthetic base features (4 clean columns: chord, fresh, level, noise)
    base_x = np.column_stack([
        (rows.c_kind == chd).astype(np.float32),
        (rows.c_age == 0).astype(np.float32),
        (rows.c_level > 0).astype(np.float32),
        rng.normal(scale=0.1, size=n_cands).astype(np.float32),
    ])

    orig_logit_features = ev.logit_features
    try:
        ev.logit_features = lambda _rows: (base_x, ["chord", "fresh", "level", "noise"], ["g"] * 4, row_of)
        part, meta, boundary = ts.evaluate_size(rows)
    finally:
        ev.logit_features = orig_logit_features

    assert meta["trainGames"] == 12 and meta["testGames"] == 3
    assert meta["oofFolds"] == ts.OOF_FOLDS
    assert meta["oofPurgedGamesByFold"] == [0] * ts.OOF_FOLDS
    assert boundary["lastTrainingGameEndedAt"] == 12000
    assert boundary["firstHeldOutGameEndedAt"] == 13000
    assert list(meta["gateWeights"]["twoStagePureNested"]["standardizedWeights"]) == list(ts.INCLUSIVE_FEATURES)
    assert list(meta["gateWeights"]["twoStageLanding"]["standardizedWeights"]) == list(ts.FULL_GATE_FEATURES)

    boot_rng = np.random.default_rng(123)
    for v in ts.TWO_STAGE_VARIANTS:
        ch = ts.summarize_choice_vs([part], "+gate + landing", v, boot_rng, bootstrap=100)
        am = ch["allMoves"]
        assert am["estimable"] and am["moves"] == 15 and am["games"] == 3
        decomp_sum = (
            am["localOnlyNllContribChange"] + am["forcedJumpNllContribChange"]
            + am["bothBinaryNllContribChange"] + am["bothWithinLocalNllContribChange"]
            + am["bothWithinJumpNllContribChange"]
        )
        assert math.isclose(decomp_sum, am["nllChange"], rel_tol=1e-11, abs_tol=1e-11)
        # Each change is the variant's mean over the scored moves minus +gate +
        # landing's, so a reversed sign fails even though the sum still holds.
        every = part["scopes"]["allMoves"]
        for metric in ("top1", "nll", "localOnlyNllContrib", "forcedJumpNllContrib", "bothBinaryNllContrib",
                       "bothWithinLocalNllContrib", "bothWithinJumpNllContrib"):
            want = (part["choice"][v][metric][every].astype(np.float64).mean()
                    - part["choice"]["+gate + landing"][metric][every].astype(np.float64).mean())
            assert math.isclose(am[f"{metric}Change"], want, rel_tol=1e-9, abs_tol=1e-12), (v, metric, am[f"{metric}Change"], want)

        bn = ts.summarize_binary_vs([part], "+gate + landing", v, boot_rng, bootstrap=100)
        assert bn["estimable"] and bn["moves"] == 9
        wl = ts.summarize_within_local_vs([part], "+gate + landing", v, boot_rng, bootstrap=100)
        assert wl["localOnlyMulti"]["estimable"] and wl["stayedLocalMulti"]["estimable"]
        ld = ts.summarize_landing_vs([part], "+gate + landing", v, boot_rng, bootstrap=100)
        assert ld["forcedMultiJump"]["estimable"] and ld["optionalMultiJump"]["estimable"]
        # In this synthetic dataset optional jumps never share a cluster with prev -> empty secondary scope!
        assert ld["optionalSameClusterMultiJump"] == {"estimable": False, "moves": 0, "games": 0}

        if v == "hybridFullGate":
            # hybridFullGate uses +gate + landing's exact binary gate -> zero binary difference identically!
            assert abs(am["bothBinaryNllContribChange"]) < 1e-12
            assert abs(bn["binaryNllChange"]) < 1e-12
            assert abs(bn["rocAucChange"]) < 1e-12
            assert bn["rocAucChangeCi95"] == [0.0, 0.0]
            assert bn["prAucChangeCi95"] == [0.0, 0.0]

    # twoStageLanding vs hybridFullGate share identical Stage 2a/2b models -> only Stage 1 gate differs!
    vs_hyb = ts.summarize_choice_vs([part], "hybridFullGate", "twoStageLanding", boot_rng, bootstrap=100)["allMoves"]
    assert abs(vs_hyb["localOnlyNllContribChange"]) < 1e-12
    assert abs(vs_hyb["forcedJumpNllContribChange"]) < 1e-12
    assert abs(vs_hyb["bothWithinLocalNllContribChange"]) < 1e-12
    assert abs(vs_hyb["bothWithinJumpNllContribChange"]) < 1e-12
    assert math.isclose(vs_hyb["bothBinaryNllContribChange"], vs_hyb["nllChange"], rel_tol=1e-11, abs_tol=1e-11)

    # Empty primary scope must raise loudly.
    empty_part = dict(part, scopes=dict(part["scopes"], allMoves=np.zeros(len(part["games"]), dtype=bool)))
    try:
        ts.summarize_choice_vs([empty_part], "+gate + landing", "twoStageLanding", boot_rng, bootstrap=20)
        raise AssertionError("expected ValueError on empty primary scope")
    except ValueError:
        pass


def test_clean_code_dependency_check() -> None:
    assert "analysis/solve_time/solve_time.py" in ts.CODE_DEPENDENCIES
    with tempfile.TemporaryDirectory() as tmp:
        repo = pathlib.Path(tmp)
        subprocess.run(["git", "-C", str(repo), "init", "-q"], check=True)
        subprocess.run(["git", "-C", str(repo), "config", "user.email", "t@example.com"], check=True)
        subprocess.run(["git", "-C", str(repo), "config", "user.name", "t"], check=True)
        dep = repo / "analysis" / "solve_time" / "solve_time.py"
        dep.parent.mkdir(parents=True)
        dep.write_text("# clean\n")
        subprocess.run(["git", "-C", str(repo), "add", "."], check=True)
        subprocess.run(["git", "-C", str(repo), "commit", "-q", "-m", "init"], check=True)
        oj.check_clean(repo, ("analysis/solve_time/solve_time.py",))
        dep.write_text("# dirty\n")
        try:
            oj.check_clean(repo, ("analysis/solve_time/solve_time.py",))
            raise AssertionError("expected RuntimeError on dirty transitive dependency")
        except RuntimeError:
            pass


def main() -> None:
    test_fit_local_only_logit_filters_and_order_invariance()
    test_build_oof_folds_partition_and_overlap_purging()
    test_compute_inclusive_values_and_nan_isolation()
    test_fit_gate_logistic_stability_and_errors()
    test_combine_two_stage_log_probs_exact_factorization_and_isolation()
    test_score_full_5part_decomp_and_within_local_ties()
    test_end_to_end_synthetic_two_stage_pipeline_and_identities()
    test_clean_code_dependency_check()
    print("two_stage_jumps tests passed")


if __name__ == "__main__":
    main()
