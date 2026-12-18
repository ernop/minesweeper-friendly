"""Tests for jump_landing.py on hand-built rows and synthetic fits.

Usage: .venv/bin/python test_jump_landing.py
"""
from __future__ import annotations

import math
import pathlib
import subprocess
import tempfile
from types import SimpleNamespace

import numpy as np

import evaluate as ev
import jump_landing as jl
import optional_jumps as oj


def make_rows(key: str, records: list[dict]) -> ev.Rows:
    """Build a minimal Rows-like namespace for jump-landing feature and scoring tests."""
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


def cell9(x: int, y: int) -> int:
    return y * 9 + x


def test_features_exact_causality_sweep_and_memory() -> None:
    rev, flg, chd = ev.KINDS.index("reveal"), ev.KINDS.index("flag"), ev.KINDS.index("chord")
    # Build a 10-move game on 9x9/10@standard so k=10 tests the 10-move memory threshold
    # and a 4-move sweep with a single-step backstep (moves k-5..k-1: (0,0)->(2,0)->(4,0)->(5,0)->(4,0)).
    # Moves 0..9 (prev_index at k=1..10):
    #   move 0 = (0,0)  [k=1 prev]
    #   move 1 = (1,0)  [k=2 prev]
    #   move 2 = (2,0)
    #   move 3 = (3,0)
    #   move 4 = (4,0)
    #   move 5 = (4,2)  [anchor for k=10: k-1-4 = 9-4 = 5 -> (4,2)]
    #   move 6 = (4,4)
    #   move 7 = (4,6)
    #   move 8 = (5,7)  [single hop 8->9 steps UP-LEFT to (4,6), while 4-move sweep 5->9 is DOWN (0,+4)]
    #   move 9 = (4,6)  [k=10 prev]
    path = [
        cell9(0, 0), cell9(1, 0), cell9(2, 0), cell9(3, 0), cell9(4, 0),
        cell9(4, 2), cell9(4, 4), cell9(4, 6), cell9(5, 7), cell9(4, 6),
    ]
    records: list[dict] = []
    for step in range(9):
        k = step + 1
        prev_c = path[step]
        next_c = path[step + 1]
        records.append({
            "game": 1, "k": k, "prev": prev_c, "index": next_c, "target": 0,
            "trail0": -1 if step == 0 else path[step - 1],
            "prev_opened_zeros": 1 if step == 0 else 0,
            "cands": [(next_c, rev, 0, 0, 0)],
        })

    # Row 9 (k=10, prev=(4,6)): prev_opened_zeros=2; 4-move sweep from move 5 (4,2) to move 9 (4,6) is (0, +4).
    # Candidates:
    #   0: (4,5) local (dist=1), reveal, age=0, level=0, extra=0  -> bridges prev=(4,6) to (4,3) (dist 2 from (4,5))!
    #   1: (4,3) jump (cheb=3, euc=3.0), chord, age=0, level=0, extra=4
    #        - same cluster as prev via (4,5) -> cluster size 2 {(4,5),(4,3)} (small pocket <=2, has chord, has fresh)
    #        - last_area_step[(4,3)] = 6 (move 6 at (4,4) is within cheb 2 of (4,3); move 7 at (4,6) is dist 3 > 2)
    #        - moves_ago = 10 - 6 = 4 (< 10) -> most recently visited jump cand
    #        - dx=0, dy=-3 -> reverses 4-move sweep (cos=-1.0), vert_dir=-1, horiz_dir=0
    #   2: (7,8) jump (cheb=3, euc=sqrt(13)), flag, age=2, level=1, extra=1
    #        - touches cand 3 at (8,8), disconnected from prev's cluster -> cluster size 2 {(7,8),(8,8)}
    #        - last_area_step[(7,8)] = 8 (move 8 at (5,7) is cheb 2 from (7,8)!) -> WAIT: (7-5=2, 8-7=1) -> step 8!
    #          So let's instead put cand 2 at (8,8) (dist 3 from (5,7)) and cand 3 at (0,2) (near move 0 at (0,0), dist 2 -> step 0, moves_ago=10!).
    # Wait: let's place candidates cleanly so EVERY single feature is exercised unambiguously:
    #   0: (4,5) local (dist=1), reveal, age=1, level=0, extra=0
    #   1: (4,3) jump (cheb=3, euc=3.0), chord, age=0, level=0, extra=4
    #        - same cluster as prev via (4,5); cluster={(4,5),(4,3)} (size 2, small_pocket=1, has_chord=1, has_fresh=1)
    #        - last_area_step[(4,3)] = 6 (move 6=(4,4), moves_ago=4, < 10, max_far_visited=6)
    #        - touches nothing else (dist from (4,5) is 2, not 1) -> touching=0
    #        - sweep=(0,+4), d=(0,-3) -> cos=-1.0 (reverses=1)
    #   2: (7,8) jump (cheb=3, euc=sqrt(13)), reveal, age=0, level=0, extra=1 (reachable by chord)
    #        - disconnected cluster {(7,8),(8,8)} (size 2, small_pocket=1, has_chord=0, has_fresh=1)
    #        - touching=1 ((8,8))
    #        - last_area_step[(7,8)] = 8 (move 8=(5,7) has cheb 2 from (7,8)), moves_ago=2 -> max_far_visited=8!
    #        - sweep=(0,+4), d=(+3,+2) -> cos = 8/(4*sqrt(13)) = 2/sqrt(13) = 0.5547 >= 0.5 (continues=1), on_edge=1 (y=8)
    #   3: (8,8) jump (cheb=4, euc=sqrt(20)), flag, age=5, level=2, extra=1 (completes number)
    #        - same cluster as (7,8), touching=1 ((7,8)), never visited earlier (move 8 at (5,7) is cheb 3 away)
    #   4: (0,2) jump (cheb=4, euc=sqrt(32)), reveal, age=3, level=1, extra=0
    #        - disconnected cluster {(0,2)} (size 1, small_pocket=1, has_chord=0, has_fresh=0)
    #        - last_area_step[(0,2)] = 0 (move 0=(0,0) is cheb 2 from (0,2); move 1=(1,0) is cheb 2 from (0,2)! -> step 1!)
    #          Let's use (0,2) vs move 0: (1,0) is dist 2 from (0,2); move 2=(2,0) is dist 2 from (0,2) too!
    #          Better: for moves_ago == 10 (last_area_step == 0), pick cell (0,0) only if move 1 moved far away, OR
    #          use 12 moves so move 0=(0,0), move 1=(3,0) -> (0,0) is only within 2 of move 0!
    # Let's make path step 0=(0,0), step 1=(3,0), step 2=(4,0), ..., so cell (0,2) has last_area_step == 0 (exact moves_ago=10)!
    path[1] = cell9(3, 0)
    path[2] = cell9(4, 0)
    path[3] = cell9(4, 1)
    path[4] = cell9(4, 2)
    path[5] = cell9(4, 2)  # move 5 = (4,2)
    records = []
    for step in range(9):
        k = step + 1
        prev_c = path[step]
        next_c = path[step + 1]
        records.append({
            "game": 1, "k": k, "prev": prev_c, "index": next_c, "target": 0,
            "trail0": -1 if step == 0 else path[step - 1],
            "prev_opened_zeros": 0,
            "cands": [(next_c, rev, 0, 0, 0)],
        })
    cands_r9 = [
        (cell9(4, 5), rev, 1, 0, 0),
        (cell9(4, 3), chd, 0, 0, 4),
        (cell9(7, 8), rev, 0, 0, 1),
        (cell9(8, 8), flg, 5, 2, 1),
        (cell9(0, 2), rev, 3, 1, 0),
    ]
    records.append({
        "game": 1, "k": 10, "prev": cell9(4, 6), "index": cell9(7, 8), "target": 2,
        "trail0": path[8], "prev_opened_zeros": 2, "cands": cands_r9,
    })
    # Game 2, k=1: ensures memory and sweep reset cleanly across games!
    records.append({
        "game": 2, "k": 1, "prev": cell9(0, 0), "index": cell9(4, 0), "target": 0,
        "trail0": -1, "prev_opened_zeros": 0,
        "cands": [(cell9(4, 0), rev, 2, 0, 0)],
    })

    rows = make_rows("9x9/10@standard", records)
    out = jl.build_jump_landing_features(rows)
    px, fx, tx = out["payoff_x"], out["frontier_x"], out["trajectory_x"]

    base_pos = int(rows.offsets[9])
    # Cand 0 is local (dist=1): every landing feature must be strictly 0.
    assert np.all(px[base_pos] == 0.0)
    assert np.all(fx[base_pos] == 0.0)
    assert np.all(tx[base_pos] == 0.0)

    # Cand 1: (4,3), cheb=3 (min_far_cheb=3), euc=3.0 (min_far_euclid=3.0), chord, age=0 (min_far_age=0), extra=4, touching=0
    p1 = base_pos + 1
    assert px[p1, 0] == 1.0 and math.isclose(px[p1, 1], 0.0) and math.isclose(px[p1, 2], 0.0)
    assert px[p1, 3] == 1.0 and px[p1, 4] == 1.0 and px[p1, 5] == 1.0
    assert math.isclose(px[p1, 6], 0.0) and px[p1, 7] == 0.0
    assert math.isclose(px[p1, 8], math.log1p(4), rel_tol=1e-6)
    assert px[p1, 9] == 0.0 and px[p1, 10] == 0.0 and math.isclose(px[p1, 11], 0.0)
    # Frontier & memory for (4,3): same cluster as prev (via (4,5)), size 2, small pocket, has chord, has fresh;
    # last_area_step[(4,3)] = 6 (move 6 at (4,4)), moves_ago = 4 (< 10), not most recent (cand 2 is step 8).
    assert fx[p1, 0] == 1.0 and math.isclose(fx[p1, 1], math.log1p(2), rel_tol=1e-6)
    assert fx[p1, 2] == 1.0 and fx[p1, 3] == 1.0 and fx[p1, 4] == 1.0
    assert fx[p1, 5] == 0.0 and math.isclose(fx[p1, 6], math.log1p(4), rel_tol=1e-6)
    assert fx[p1, 7] == 0.0 and fx[p1, 8] == 0.0
    # Trajectory & scan for (4,3): sweep=(0,+4), d=(0,-3) -> cos=-1.0, reverses=1, xn=0.0, yn=3/8-0.5=-0.125, not on edge, dir=(0,-1).
    assert math.isclose(tx[p1, 0], -1.0, abs_tol=1e-6) and tx[p1, 1] == 0.0 and tx[p1, 2] == 1.0
    assert math.isclose(tx[p1, 3], 0.0, abs_tol=1e-6) and math.isclose(tx[p1, 4], -0.125, abs_tol=1e-6)
    assert tx[p1, 7] == 0.0 and tx[p1, 8] == 0.0 and tx[p1, 9] == -1.0

    # Cand 2: (7,8), cheb=3 (ties min_far_cheb!), euc=sqrt(13) > 3.0 -> excess euclid > 0!
    p2 = base_pos + 2
    assert px[p2, 0] == 1.0 and math.isclose(px[p2, 1], 0.0)
    assert math.isclose(px[p2, 2], math.log1p(math.sqrt(13.0) - 3.0), rel_tol=1e-6)
    assert px[p2, 3] == 1.0 and px[p2, 4] == 1.0 and px[p2, 5] == 1.0
    assert px[p2, 10] == 1.0 and math.isclose(px[p2, 11], math.log1p(1), rel_tol=1e-6)
    # Disconnected cluster {(7,8),(8,8)}, last_area_step=8 (move 8=(5,7)), moves_ago=2, most recent jump cand=1!
    assert fx[p2, 0] == 0.0 and fx[p2, 3] == 0.0 and fx[p2, 4] == 1.0
    assert fx[p2, 5] == 0.0 and math.isclose(fx[p2, 6], math.log1p(2), rel_tol=1e-6)
    assert fx[p2, 7] == 0.0 and fx[p2, 8] == 1.0
    # Sweep cos = 8 / (4 * sqrt(13)) = 2 / sqrt(13) >= 0.5 -> continues=1; on_edge=1; horiz=+1, vert=+1.
    assert math.isclose(tx[p2, 0], 2.0 / math.sqrt(13.0), rel_tol=1e-6)
    assert tx[p2, 1] == 1.0 and tx[p2, 2] == 0.0 and tx[p2, 7] == 1.0 and tx[p2, 8] == 1.0 and tx[p2, 9] == 1.0

    # Cand 3: (8,8), flag completes=1, non-counting level=2, never visited earlier!
    p3 = base_pos + 3
    assert px[p3, 0] == 0.0 and math.isclose(px[p3, 1], math.log1p(1), rel_tol=1e-6)
    assert px[p3, 7] == 1.0 and px[p3, 9] == 1.0
    assert fx[p3, 5] == 1.0 and fx[p3, 6] == 0.0 and fx[p3, 7] == 0.0 and fx[p3, 8] == 0.0

    # Cand 4: (0,2), visited only at move 0=(0,0) -> moves_ago = 10 >= LONG_MEMORY_MOVES (10)!
    p4 = base_pos + 4
    assert fx[p4, 5] == 0.0 and math.isclose(fx[p4, 6], math.log1p(10), rel_tol=1e-6)
    assert fx[p4, 7] == 1.0 and fx[p4, 8] == 0.0

    # Game 2, k=1: fresh game resets memory and sweep -> never_visited=1, cos_sweep=0.
    p_g2 = int(rows.offsets[10])
    assert fx[p_g2, 5] == 1.0 and fx[p_g2, 6] == 0.0 and tx[p_g2, 0] == 0.0 and tx[p_g2, 1] == 0.0 and tx[p_g2, 2] == 0.0

    # Candidate-order invariance: reverse row 9 candidates and verify identical features per candidate.
    records_rev = [dict(r) for r in records]
    records_rev[9] = dict(records[9], cands=list(reversed(cands_r9)), target=2)
    out_rev = jl.build_jump_landing_features(make_rows("9x9/10@standard", records_rev))
    n_c = len(cands_r9)
    for i in range(n_c):
        orig_pos = base_pos + i
        rev_pos = base_pos + (n_c - 1 - i)
        assert np.array_equal(px[orig_pos], out_rev["payoff_x"][rev_pos])
        assert np.array_equal(fx[orig_pos], out_rev["frontier_x"][rev_pos])
        assert np.array_equal(tx[orig_pos], out_rev["trajectory_x"][rev_pos])


def test_validation_fails_loudly() -> None:
    rev = ev.KINDS.index("reveal")
    bad_cases = [
        make_rows("9x9/10@standard", [{"game": 1, "k": 1, "prev": 0, "index": 4, "target": 0,
                                       "prev_opened_zeros": -1, "cands": [(4, rev, 0, 0, 0)]}]),
        make_rows("9x9/10@standard", [{"game": 1, "k": 1, "prev": 0, "index": 4, "target": 0,
                                       "cands": [(4, rev, -1, 0, 0)]}]),
        make_rows("9x9/10@standard", [{"game": 1, "k": 1, "prev": 0, "index": 4, "target": 0,
                                       "cands": [(4, 3, 0, 0, 0)]}]),
        make_rows("9x9/10@standard", [{"game": 1, "k": 1, "prev": 0, "index": 4, "target": 0,
                                       "cands": [(81, rev, 0, 0, 0)]}]),
    ]
    for bad in bad_cases:
        try:
            jl.build_jump_landing_features(bad)
        except ValueError:
            pass
        else:
            raise AssertionError("expected ValueError on invalid row/candidate field")


def test_exact_decomposition_and_within_jump_ties() -> None:
    rev = ev.KINDS.index("reveal")
    # Row 0: bothLocalAndFar, actual stays local (cand 0). Extreme logits test log-space stability.
    # Row 1: bothLocalAndFar, actual jumps to cand 2; cand 1 and cand 2 tie in score in different clusters!
    # Row 2: forcedMultiJump, actual jumps to cand 1 (wins uniquely over cand 0).
    rows = make_rows("9x9/10@standard", [
        {"game": 1, "k": 1, "prev": cell9(0, 0), "index": cell9(1, 0), "target": 0, "trail0": -1,
         "cands": [(cell9(1, 0), rev, 0, 0, 0), (cell9(5, 0), rev, 0, 0, 0), (cell9(8, 8), rev, 0, 0, 0)]},
        {"game": 2, "k": 1, "prev": cell9(0, 0), "index": cell9(8, 8), "target": 2, "trail0": -1,
         "cands": [(cell9(1, 0), rev, 0, 0, 0), (cell9(5, 0), rev, 0, 0, 0), (cell9(8, 8), rev, 0, 0, 0)]},
        {"game": 3, "k": 1, "prev": cell9(0, 0), "index": cell9(8, 8), "target": 1, "trail0": -1,
         "cands": [(cell9(5, 0), rev, 0, 0, 0), (cell9(8, 8), rev, 0, 0, 0)]},
    ])
    lf = jl.build_jump_landing_features(rows)
    is_jump = lf["is_jump_cand"]
    cand_cluster = lf["cand_cluster"]
    actual_jump = np.array([False, True, True], dtype=bool)
    scores = np.array([
        120.0, 20.0, -50.0,   # Row 0: extreme score gap
        3.0, 2.0, 2.0,        # Row 1: jump cands tie at 2.0 in distinct clusters!
        0.5, 2.5,             # Row 2: forcedMultiJump, cand 1 wins
    ], dtype=np.float64)
    sel = np.array([0, 1, 2], dtype=np.int64)
    joint = jl.score_joint_and_decomp(scores, rows, is_jump, sel, actual_jump)
    for i in (0, 1):
        total = joint["binaryNll"][i] + joint["withinLocalNllContrib"][i] + joint["withinJumpNllContrib"][i]
        assert math.isclose(total, joint["nll"][i], rel_tol=1e-12, abs_tol=1e-12)
    assert joint["withinJumpNllContrib"][0] == 0.0 and joint["withinLocalNllContrib"][1] == 0.0
    assert np.isnan(joint["binaryNll"][2])

    # Within-jump scoring must never touch non-jump scores (even when NaN!) and must penalize ties.
    jump_only_scores = scores.copy()
    jump_only_scores[~is_jump] = np.nan
    wj = jl.score_within_jump(jump_only_scores, rows, is_jump, cand_cluster, np.array([1, 2], dtype=np.int64))
    assert wj["top1"].tolist() == [False, True], wj["top1"]
    assert wj["clusterTop1"].tolist() == [False, True], wj["clusterTop1"]
    assert wj["top3"].tolist() == [True, True]
    assert math.isclose(wj["nll"][0], math.log(2.0), rel_tol=1e-12)
    assert math.isclose(wj["nll"][1], math.log1p(math.exp(-2.0)), rel_tol=1e-12)


def test_fit_jump_only_logit_and_scopes() -> None:
    rev = ev.KINDS.index("reveal")
    # 12 synthetic games where feature 0 = 1 marks the winning jump candidate, while local candidates have noise.
    records = []
    for g in range(12):
        records.append({
            "game": g + 1, "k": 1, "prev": cell9(0, 0), "index": cell9(8, 8), "target": 2, "trail0": -1,
            "cands": [(cell9(1, 0), rev, 0, 0, 0), (cell9(5, 0), rev, 0, 0, 0), (cell9(8, 8), rev, 0, 0, 0)],
        })
    rows = make_rows("9x9/10@standard", records)
    lf = jl.build_jump_landing_features(rows)
    is_jump = lf["is_jump_cand"]
    # Feature 0 is +1 on the winning jump cand (8,8) and -1 on (5,0), and +100 (poison) on local cand (1,0).
    x = np.zeros((len(is_jump), 2), dtype=np.float32)
    for g in range(12):
        base = 3 * g
        x[base, 0] = 100.0
        x[base + 1, 0] = -1.0
        x[base + 2, 0] = 1.0
        x[base + 2, 1] = 0.0
    train_mask = np.array([g < 8 for g in range(12)], dtype=bool)
    w = jl.fit_jump_only_logit(rows, x, is_jump, train_mask)
    assert w[0] > 1.0 and abs(w[1]) < 1e-6, w

    # Raises loudly when no multi-jump training rows exist.
    no_train = np.zeros(12, dtype=bool)
    try:
        jl.fit_jump_only_logit(rows, x, is_jump, no_train)
    except ValueError:
        pass
    else:
        raise AssertionError("expected ValueError when training has no multi-jump rows")

    # Empty secondary scopes return estimable=False while empty primary raises.
    scopes = jl.build_scopes(
        has_local=np.array([True, True]),
        has_far=np.array([True, True]),
        far_count=np.array([2, 2]),
        actual_jump=np.array([True, False]),
        target_touches_prev=np.array([True, True]),
    )
    assert scopes["optionalMultiJump"].tolist() == [True, False]
    assert scopes["optionalSameClusterMultiJump"].tolist() == [True, False]
    assert scopes["optionalDiffClusterMultiJump"].tolist() == [False, False]
    assert scopes["forcedMultiJump"].tolist() == [False, False]

    dummy_choice = {
        "top1": np.array([True, False]), "top3": np.array([True, True]),
        "nll": np.array([0.5, 0.7]), "binaryNll": np.array([0.2, 0.3]),
        "withinLocalNllContrib": np.array([0.0, 0.4]), "withinJumpNllContrib": np.array([0.3, 0.0]),
    }
    dummy_land = {
        "top1": np.array([True]), "clusterTop1": np.array([True]), "top3": np.array([True]),
        "nll": np.array([0.3]), "nJumpCands": np.array([2]),
    }
    part = {
        "key": "9x9/10@standard", "games": np.array([1, 2]), "scopes": scopes,
        "landingIndex": np.array([0, -1]),
        "choice": {"+jump gate": dummy_choice, "+gate + landing": dummy_choice},
        "landing": {"+jump gate": dummy_land, "+gate + landing": dummy_land},
    }
    rng = np.random.default_rng(1)
    ch = jl.summarize_choice_vs([part], "+jump gate", "+gate + landing", rng, bootstrap=50)
    assert ch["bothLocalAndFar"]["estimable"] is True
    assert ch["forcedMultiJump"] == {"estimable": False, "moves": 0, "games": 0}
    ld = jl.summarize_landing_vs([part], "+jump gate", "+gate + landing", rng, bootstrap=50)
    assert ld["optionalSameClusterMultiJump"]["estimable"] is True
    assert ld["optionalDiffClusterMultiJump"] == {"estimable": False, "moves": 0, "games": 0}
    assert ld["forcedMultiJump"] == {"estimable": False, "moves": 0, "games": 0}


    # Empty primary scope must raise ValueError.
    part_empty = dict(part, scopes=dict(scopes, bothLocalAndFar=np.array([False, False])))
    try:
        jl.summarize_choice_vs([part_empty], "+jump gate", "+gate + landing", rng, bootstrap=50)
    except ValueError:
        pass
    else:
        raise AssertionError("expected ValueError when primary scope bothLocalAndFar is empty")


def test_zero_sweep_and_single_jump_exclusion() -> None:
    rev = ev.KINDS.index("reveal")
    # Game with a loop back to (0,0) at k=3 (moves 0=(0,0), 1=(2,0), 2=(0,0) -> sweep_vec=(0,0) at k=3!).
    # Row 2 (k=3) has only 1 jump candidate -> must be excluded from fit_jump_only_logit and multi-jump scopes,
    # and fresh cand with prev_opened_zeros=0 must have fresh_after_zero=0.
    rows = make_rows("9x9/10@standard", [
        {"game": 1, "k": 1, "prev": cell9(0, 0), "index": cell9(2, 0), "target": 0, "trail0": -1,
         "cands": [(cell9(2, 0), rev, 0, 0, 0)]},
        {"game": 1, "k": 2, "prev": cell9(2, 0), "index": cell9(0, 0), "target": 0, "trail0": cell9(0, 0),
         "cands": [(cell9(0, 0), rev, 0, 0, 0)]},
        {"game": 1, "k": 3, "prev": cell9(0, 0), "index": cell9(5, 0), "target": 1, "trail0": cell9(2, 0),
         "prev_opened_zeros": 0,
         "cands": [(cell9(1, 0), rev, 0, 0, 0), (cell9(5, 0), rev, 0, 0, 0)]},
    ])
    out = jl.build_jump_landing_features(rows)
    p_far = int(rows.offsets[2]) + 1
    # Zero net displacement -> cos_sweep=0, continues=0, reverses=0; prev_opened_zeros=0 -> fresh_after_zero=0.
    assert out["trajectory_x"][p_far, 0] == 0.0 and out["trajectory_x"][p_far, 1] == 0.0 and out["trajectory_x"][p_far, 2] == 0.0
    assert out["payoff_x"][p_far, 4] == 1.0 and out["payoff_x"][p_far, 5] == 0.0
    assert out["far_count"].tolist() == [0, 0, 1]

    # Single-jump-candidate row must not enter fit_jump_only_logit.
    x = np.ones((len(out["is_jump_cand"]), 1), dtype=np.float32)
    try:
        jl.fit_jump_only_logit(rows, x, out["is_jump_cand"], np.ones(3, dtype=bool))
    except ValueError:
        pass
    else:
        raise AssertionError("expected ValueError when only |J|==1 jump rows exist")

    # Additive NLL decomposition change identity across pooled summary.
    scopes = jl.build_scopes(
        has_local=np.array([True, True]), has_far=np.array([True, True]), far_count=np.array([2, 2]),
        actual_jump=np.array([True, False]), target_touches_prev=np.array([True, False]),
    )
    gate_ch = {
        "top1": np.array([False, True]), "top3": np.array([True, True]),
        "nll": np.array([2.5, 0.8]), "binaryNll": np.array([1.2, 0.3]),
        "withinLocalNllContrib": np.array([0.0, 0.5]), "withinJumpNllContrib": np.array([1.3, 0.0]),
    }
    land_ch = {
        "top1": np.array([True, True]), "top3": np.array([True, True]),
        "nll": np.array([1.9, 0.85]), "binaryNll": np.array([1.1, 0.32]),
        "withinLocalNllContrib": np.array([0.0, 0.53]), "withinJumpNllContrib": np.array([0.8, 0.0]),
    }
    part = {
        "key": "9x9/10@standard", "games": np.array([1, 2]), "scopes": scopes,
        "landingIndex": np.array([0, -1]),
        "choice": {"+jump gate": gate_ch, "+gate + landing": land_ch},
        "landing": {},
    }
    res = jl.summarize_choice_vs([part], "+jump gate", "+gate + landing", np.random.default_rng(7), bootstrap=50)
    b = res["bothLocalAndFar"]
    parts_sum = b["binaryNllChange"] + b["withinLocalNllContribChange"] + b["withinJumpNllContribChange"]
    assert math.isclose(parts_sum, b["nllChange"], rel_tol=1e-12, abs_tol=1e-12)
    # Each change is +gate + landing minus +jump gate, by hand: log-loss
    # (1.9 + 0.85) / 2 - (2.5 + 0.8) / 2, its three parts, and top-1 1 - 0.5.
    # Negating every change keeps the sum above, not these.
    want = {"nllChange": -0.275, "binaryNllChange": -0.04, "withinLocalNllContribChange": 0.015,
            "withinJumpNllContribChange": -0.25, "top1Change": 0.5}
    for name, value in want.items():
        assert math.isclose(b[name], value, rel_tol=1e-12, abs_tol=1e-12), (name, b[name])


def test_clean_check_catches_transitive_dependency() -> None:
    with tempfile.TemporaryDirectory() as td:
        repo = pathlib.Path(td)
        subprocess.run(["git", "init", "-q"], cwd=repo, check=True)
        subprocess.run(["git", "config", "user.email", "t@example.com"], cwd=repo, check=True)
        subprocess.run(["git", "config", "user.name", "t"], cwd=repo, check=True)
        for rel in ("next-move.js", "analysis/mentation_eval/build-features.js",
                    "analysis/state_drift/drift.py", "analysis/solve_time/solve_time.py"):
            p = repo / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text("v1\n")
        subprocess.run(["git", "add", "."], cwd=repo, check=True)
        subprocess.run(["git", "commit", "-q", "-m", "init"], cwd=repo, check=True)
        oj.check_clean(repo, jl.CODE_DEPENDENCIES)
        (repo / "analysis/solve_time/solve_time.py").write_text("v2\n")
        try:
            oj.check_clean(repo, jl.CODE_DEPENDENCIES)
        except RuntimeError:
            pass
        else:
            raise AssertionError("check_clean missed modified transitive dependency solve_time.py")


if __name__ == "__main__":
    test_features_exact_causality_sweep_and_memory()
    test_validation_fails_loudly()
    test_exact_decomposition_and_within_jump_ties()
    test_fit_jump_only_logit_and_scopes()
    test_zero_sweep_and_single_jump_exclusion()
    test_clean_check_catches_transitive_dependency()
    print("OK")
