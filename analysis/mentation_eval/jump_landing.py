"""Held-out test of where an optional jump (and any multi-option jump) lands.

reference/optional-jumps-2026-12-14.md found that adding 22 strictly causal
at-(k-1) position context features interacted with ``is_jump_cand``
(``+jump gate``) improves optional-jump binary log-loss by -0.0122 nats/move
(ROC-AUC 0.776 -> 0.803) and lifts optional-jump top-1 from 4.36% to 6.29%,
yet the model still does not rank first the square of 93.7% of optional jumps.
That is structural: a row-level jump gate shifts every jump candidate by the
same scalar, leaving the conditional landing distribution P(c | c in J) among
jump candidates J = {c : dist(c, prev) >= JUMP_DIST} unchanged up to shared
base-weight refitting. Descriptively, 70.0% of held-out optional jumps land in
the same connected frontier cluster (Chebyshev <= 2) as the previous move, and
30.0% switch to a disconnected cluster.

This script defines 31 strictly causal, at-(k-1) jump-landing features that
are nonzero only on jump candidates (dist >= JUMP_DIST) and vary *across*
jump candidates within the same position (inter-move events such as no-op
clicks, pointer detours, and post-(k-1) cursor motion are excluded):
- ``jump payoff & rank`` (12 features): within-jump relative distance and
  freshness (nearest jump candidate in Chebyshev distance, log excess Chebyshev
  and Euclidean distance beyond the nearest jump candidate, freshest jump
  candidate) plus jump-specific candidate salience (fresh age == 0, fresh after
  a zero opening, log(1+age), non-counting proof level, chord payoff
  log(1+cells), flag completes a number, reveal reachable by a ready chord,
  and log(1+other distinct candidate cells touching it)).
- ``frontier & memory`` (9 features): jump-interacted connected frontier
  cluster structure under Chebyshev <= 2 (same cluster as previous move,
  cluster cell count, small pocket <= 2 cells, cluster has chord, cluster has
  fresh move) plus per-candidate whole-game visit memory over earlier moves
  0..k-2 (cell area never visited earlier within Chebyshev <= 2, log(1+moves
  since cell area visited), visited 10+ moves ago strictly beyond base's
  k-2..k-9 trail window, and most recently visited jump candidate).
- ``trajectory & scan`` (10 features): multi-move sweep alignment using the
  strictly causal displacement from move max(0, k-1-SWEEP_LAG) to move k-1
  (SWEEP_LAG = 4, smoothing out single-move flag/chord backsteps: cosine
  alignment, continues >= 0.5, reverses <= -0.5) plus jump-specific board
  coordinates (x, y, x*y, distance from center, on board edge) and signed
  jump direction (+1 right/-1 left, +1 below/-1 above).

Exploratory, not confirmatory: the held-out games (evaluate.split_games) were
already scored by earlier next-move studies (mentation-eval-2026-12-10.md,
jump-area-2026-12-14.md, and optional-jumps-2026-12-14.md among them), and
their results motivated this design, so the bootstrap intervals do not account
for how the comparison was chosen. A gain here is a candidate for a confirming
test on games finished after this run, with the design fixed beforehand; it is
not established here.

Fixed before this comparison was run:
- Rows: every traced Standard move per board size; chronological split
  evaluate.split_games (latest TEST_FRACTION of games held out, checked with
  check_no_overlap).
- Prefix-defined scopes over scorable moves (target >= 0):
  - ``allMoves``: all scorable moves.
  - ``bothLocalAndFar``: at least one local candidate (dist < JUMP_DIST) and
    at least one jump candidate (dist >= JUMP_DIST).
  - ``localOnly``: every candidate has dist < JUMP_DIST.
  - ``forcedJumps``: every candidate has dist >= JUMP_DIST.
  - ``forcedMultiJump``: forcedJumps with >= 2 jump candidates.
- Outcome-conditioned descriptive scopes (reported explicitly as descriptive):
  - ``optionalJumps``: bothLocalAndFar with actual move dist >= JUMP_DIST.
  - ``stayedLocal``: bothLocalAndFar with actual move dist < JUMP_DIST.
  - ``optionalMultiJump``: optionalJumps with >= 2 jump candidates.
  - ``optionalSameClusterMultiJump`` / ``optionalDiffClusterMultiJump``:
    optionalMultiJump split by whether the actual move's connected cluster
    touches prev_index.
- Joint next-move conditional logits (fit on all training scorable moves with
  evaluate.fit_logit, LOGIT_L2 = 1e-3):
  - ``base``: evaluate.logit_features (103 columns).
  - ``+jump gate``: base plus optional_jumps.py's 22 jump-gate columns (125).
  - ``+gate + payoff/rank``: +jump gate plus the 12 payoff/rank columns (137).
  - ``+gate + frontier/memory``: +jump gate plus the 9 frontier/memory cols (134).
  - ``+gate + trajectory/scan``: +jump gate plus the 10 trajectory/scan cols (135).
  - ``+gate + landing``: +jump gate plus all 31 jump-landing columns (156).
- Dedicated jump-only conditional logits (fit only on training scorable jump
  moves with >= 2 jump candidates, restricted to the jump candidate pool J,
  using evaluate.segment_softmax_loss with LOGIT_L2 = 1e-3):
  - ``jumpOnlyBase``: base's 103 columns alone (tests whether decoupling base
    weights from the local-move majority improves conditional jump landing).
  - ``jumpOnlyLanding``: base's 103 columns plus all 31 landing columns (134).
- Primary comparison (fixed in advance, exploratory): change in held-out
  candidate negative log-likelihood (nats/move, ``+gate + landing`` minus
  ``+jump gate``) over all ``bothLocalAndFar`` scorable moves, pooled over the
  three board sizes, with a 95% interval from 2,000 paired resamples of
  held-out games keyed by (size, endedAt). An interval entirely below 0 is an
  exploratory gain above the already-tested jump gate.
- Exact additive NLL decomposition on ``bothLocalAndFar``: for every row,
  candidate NLL equals binary jump-gate NLL plus local-choice NLL contribution
  (0 on jumps) plus conditional jump-landing NLL contribution (0 on stays);
  each component and its paired 95% interval are reported alongside the total.
- Secondary (all with paired game-bootstrap 95% intervals, pooled and per size):
  - Joint choice metrics (top-1, top-3, NLL) for every joint variant against
    both ``+jump gate`` and ``base`` across the choice scopes, plus the exact
    ``bothLocalAndFar`` NLL decomposition.
  - Conditional jump-landing metrics on P(c | c in J) (within-jump top-1,
    within-jump cluster top-1, within-jump top-3, and conditional within-jump
    NLL) across ``forcedMultiJump`` (prefix-defined) and ``optionalMultiJump``,
    ``optionalSameClusterMultiJump``, ``optionalDiffClusterMultiJump``
    (descriptive), comparing all joint landing variants, ``jumpOnlyBase``, and
    ``jumpOnlyLanding`` against both ``+jump gate`` and ``base``.
  - Learned weights for the 31 jump-landing columns in the joint variants and
    in ``jumpOnlyLanding``.
  - An empty secondary scope is reported as not estimable with zero counts; an
    empty primary scope (``allMoves`` or ``bothLocalAndFar``) or empty
    jump-only training set raises.
- Provenance: records the SHA-256 of steps.jsonl.gz, history.json, and
  evaluate.FEATURE_SOURCES, the code revision (refusing uncommitted changes in
  CODE_DEPENDENCIES), and split game/move counts; game finish-time boundaries
  sit under ``manifest`` (stripped for any committed snapshot). The output is
  published whole through optional_jumps.publish (per-run temp file +
  exclusive link), so it is never overwritten.

Usage: .venv/bin/python jump_landing.py DATA_DIR OUT_JSON
"""
from __future__ import annotations

import json
import math
import pathlib
import subprocess
import sys

import numpy as np
from scipy.optimize import minimize
from scipy.special import logsumexp

import evaluate as ev
import jump_area as ja
import optional_jumps as oj

BOOTSTRAP = 2000
BOOTSTRAP_SEED = 20261226
SWEEP_LAG = 4
LONG_MEMORY_MOVES = 10
KEYS = oj.KEYS
REPO = pathlib.Path(__file__).resolve().parents[2]
CODE_DEPENDENCIES = oj.CODE_DEPENDENCIES + ("analysis/solve_time/solve_time.py",)

CHOICE_SCOPES = (
    "allMoves",
    "bothLocalAndFar",
    "localOnly",
    "forcedJumps",
    "forcedMultiJump",
    "optionalJumps",
    "stayedLocal",
    "optionalMultiJump",
)
PRIMARY_CHOICE_SCOPES = ("allMoves", "bothLocalAndFar")
LANDING_SCOPES = (
    "forcedMultiJump",
    "optionalMultiJump",
    "optionalSameClusterMultiJump",
    "optionalDiffClusterMultiJump",
)

PAYOFF_RANK_FEATURES = (
    "jump: nearest jump candidate (chebyshev)",
    "jump: log(1+excess chebyshev over nearest jump)",
    "jump: log(1+excess euclidean over nearest jump)",
    "jump: freshest jump candidate",
    "jump: fresh candidate (age == 0)",
    "jump: fresh after zero opening",
    "jump: log(1+age)",
    "jump: non-counting proof level",
    "jump: chord opens log(1+cells)",
    "jump: flag completes a number",
    "jump: reveal reachable by ready chord",
    "jump: log(1+other options touching)",
)

FRONTIER_MEMORY_FEATURES = (
    "jump: same frontier cluster as previous",
    "jump: log(1+cluster cells)",
    "jump: small pocket (<=2 cells)",
    "jump: cluster has chord",
    "jump: cluster has fresh move",
    "jump: cell area never visited earlier",
    "jump: log(1+moves since cell area visited)",
    "jump: cell area visited 10+ moves ago",
    "jump: most recently visited jump candidate",
)

TRAJECTORY_SCAN_FEATURES = (
    "jump: sweep alignment cosine (4-move)",
    "jump: continues 4-move sweep (cos >= 0.5)",
    "jump: reverses 4-move sweep (cos <= -0.5)",
    "jump: board x (-0.5 left to +0.5 right)",
    "jump: board y (-0.5 top to +0.5 bottom)",
    "jump: board x*y",
    "jump: distance from board center",
    "jump: on board edge",
    "jump: horizontal direction (+1 right, -1 left)",
    "jump: vertical direction (+1 below, -1 above)",
)

ALL_LANDING_FEATURES = PAYOFF_RANK_FEATURES + FRONTIER_MEMORY_FEATURES + TRAJECTORY_SCAN_FEATURES

JOINT_VARIANTS = (
    "+gate + payoff/rank",
    "+gate + frontier/memory",
    "+gate + trajectory/scan",
    "+gate + landing",
)
LANDING_VARIANTS = JOINT_VARIANTS + ("jumpOnlyBase", "jumpOnlyLanding")


def build_jump_landing_features(rows: ev.Rows) -> dict[str, np.ndarray]:
    """Build strictly causal at-(k-1) jump-landing features (zero on local candidates).

    Returns a dict with:
    - ``payoff_x``: (n_cands, len(PAYOFF_RANK_FEATURES)) float32
    - ``frontier_x``: (n_cands, len(FRONTIER_MEMORY_FEATURES)) float32
    - ``trajectory_x``: (n_cands, len(TRAJECTORY_SCAN_FEATURES)) float32
    - ``cand_cluster``: (n_cands,) int32 connected-component id per row
    - ``cand_touches_prev``: (n_cands,) bool whether candidate's cluster touches prev_index
    - ``far_count``: (n_rows,) int32 number of jump candidates (dist >= JUMP_DIST) per row
    - ``is_jump_cand``: (n_cands,) bool
    """
    oj.validate_row_order(rows)
    if (rows.prev_opened_zeros < 0).any():
        raise ValueError(f"{rows.key}: negative prev_opened_zeros")
    if len(rows.c_age) and (rows.c_age < 0).any():
        raise ValueError(f"{rows.key}: negative candidate age")
    if len(rows.c_level) and (rows.c_level < 0).any():
        raise ValueError(f"{rows.key}: negative candidate level")
    if len(rows.c_extra) and (rows.c_extra < 0).any():
        raise ValueError(f"{rows.key}: negative candidate extra")
    if len(rows.c_kind) and ((rows.c_kind < 0) | (rows.c_kind > 2)).any():
        raise ValueError(f"{rows.key}: candidate kind outside {{0, 1, 2}}")

    width, height = ev.WIDTHS[rows.key], ev.HEIGHTS[rows.key]
    n_cells = width * height
    n_rows = len(rows.k)
    n_cands = len(rows.c_index)
    if len(rows.c_index) and ((rows.c_index < 0) | (rows.c_index >= n_cells)).any():
        raise ValueError(f"{rows.key}: candidate index outside [0, {n_cells})")

    cluster_x, _, cand_cluster, _, _ = ja.build_jump_area_features(rows)
    cand_touches_prev = cluster_x[:, 0] > 0.5
    nbrs_cluster = ja.neighbors_within_radius(width, height, ja.CLUSTER_RADIUS)
    nbrs_touch = ja.neighbors_within_radius(width, height, 1)

    _, dx, dy, cand_dist, edge = ev.candidate_geometry(rows)
    euclid = np.hypot(dx.astype(np.float64), dy.astype(np.float64))
    is_jump_cand = cand_dist >= ev.JUMP_DIST

    cx = (rows.c_index % width).astype(np.int32)
    cy = (rows.c_index // width).astype(np.int32)
    xn = cx.astype(np.float64) / (width - 1) - 0.5
    yn = cy.astype(np.float64) / (height - 1) - 0.5
    xnyn = xn * yn
    rcenter = np.hypot(xn, yn)
    on_edge = edge.astype(np.float64)
    horiz_dir = np.sign(dx).astype(np.float64)
    vert_dir = np.sign(dy).astype(np.float64)

    payoff_x = np.zeros((n_cands, len(PAYOFF_RANK_FEATURES)), dtype=np.float32)
    frontier_x = np.zeros((n_cands, len(FRONTIER_MEMORY_FEATURES)), dtype=np.float32)
    trajectory_x = np.zeros((n_cands, len(TRAJECTORY_SCAN_FEATURES)), dtype=np.float32)
    far_count = np.zeros(n_rows, dtype=np.int32)

    rev_kind = ev.KINDS.index("reveal")
    flg_kind = ev.KINDS.index("flag")
    chd_kind = ev.KINDS.index("chord")

    present = [-1] * n_cells
    last_area_step = [-1] * n_cells
    prev_history: list[int] = []

    offsets = rows.offsets.tolist()
    games = rows.game.tolist()
    ks = rows.k.tolist()
    prev_indices = rows.prev_index.tolist()
    prev_zeros = rows.prev_opened_zeros.tolist()
    c_index = rows.c_index.tolist()
    c_kind = rows.c_kind.tolist()
    c_age = rows.c_age.tolist()
    c_level = rows.c_level.tolist()
    c_extra = rows.c_extra.tolist()
    c_dist = cand_dist.tolist()
    c_euclid = euclid.tolist()
    c_dx = dx.tolist()
    c_dy = dy.tolist()

    for r in range(n_rows):
        if r == 0 or games[r] != games[r - 1]:
            last_area_step = [-1] * n_cells
            prev_history = []

        a, b = offsets[r], offsets[r + 1]
        k = ks[r]
        prev_cell = prev_indices[r]
        px, py = prev_cell % width, prev_cell // width

        sx = sy = 0.0
        sweep_norm = 0.0
        if prev_history:
            anchor = prev_history[max(0, len(prev_history) - SWEEP_LAG)]
            sx = float(px - anchor % width)
            sy = float(py - anchor // width)
            sweep_norm = float(np.hypot(sx, sy))

        if b > a:
            far_positions: list[int] = []
            for pos in range(a, b):
                present[c_index[pos]] = r
                if c_dist[pos] >= ev.JUMP_DIST:
                    far_positions.append(pos)

            far_count[r] = len(far_positions)
            if far_positions:
                min_far_cheb = min(c_dist[p] for p in far_positions)
                min_far_euclid = min(c_euclid[p] for p in far_positions)
                min_far_age = min(c_age[p] for p in far_positions)
                max_far_visited = max((last_area_step[c_index[p]] for p in far_positions if last_area_step[c_index[p]] >= 0),
                                      default=-1)
                opened_zero = prev_zeros[r] > 0

                for pos in far_positions:
                    cell = c_index[pos]
                    kd = c_kind[pos]
                    ag = c_age[pos]
                    lv = c_level[pos]
                    ex = c_extra[pos]
                    d_cheb = c_dist[pos]
                    d_euc = c_euclid[pos]

                    touching = 0
                    for v in nbrs_touch[cell]:
                        if v != cell and present[v] == r:
                            touching += 1

                    # Group A: jump payoff & rank (12 columns)
                    payoff_x[pos, 0] = 1.0 if d_cheb == min_far_cheb else 0.0
                    payoff_x[pos, 1] = float(np.log1p(d_cheb - min_far_cheb))
                    payoff_x[pos, 2] = float(np.log1p(max(0.0, d_euc - min_far_euclid)))
                    payoff_x[pos, 3] = 1.0 if ag == min_far_age else 0.0
                    payoff_x[pos, 4] = 1.0 if ag == 0 else 0.0
                    payoff_x[pos, 5] = 1.0 if (ag == 0 and opened_zero) else 0.0
                    payoff_x[pos, 6] = float(np.log1p(ag))
                    payoff_x[pos, 7] = 1.0 if lv >= 1 else 0.0
                    payoff_x[pos, 8] = float(np.log1p(ex)) if kd == chd_kind else 0.0
                    payoff_x[pos, 9] = 1.0 if (kd == flg_kind and ex > 0) else 0.0
                    payoff_x[pos, 10] = 1.0 if (kd == rev_kind and ex > 0) else 0.0
                    payoff_x[pos, 11] = float(np.log1p(touching))

                    # Group B: frontier & memory (9 columns)
                    # cluster_x[:, 0..4]: same_cluster, log1p(cluster_cells), small_pocket, has_chord, has_fresh.
                    frontier_x[pos, 0:5] = cluster_x[pos, 0:5]
                    last_step = last_area_step[cell]
                    if last_step < 0:
                        frontier_x[pos, 5] = 1.0
                        frontier_x[pos, 6] = 0.0
                        frontier_x[pos, 7] = 0.0
                        frontier_x[pos, 8] = 0.0
                    else:
                        moves_ago = k - last_step
                        frontier_x[pos, 5] = 0.0
                        frontier_x[pos, 6] = float(np.log1p(moves_ago))
                        frontier_x[pos, 7] = 1.0 if moves_ago >= LONG_MEMORY_MOVES else 0.0
                        frontier_x[pos, 8] = 1.0 if last_step == max_far_visited else 0.0

                    # Group C: trajectory & scan (10 columns)
                    cos_sweep = 0.0
                    if sweep_norm > 0.0 and d_euc > 0.0:
                        cos_sweep = (sx * c_dx[pos] + sy * c_dy[pos]) / (sweep_norm * d_euc)
                    trajectory_x[pos, 0] = float(cos_sweep)
                    trajectory_x[pos, 1] = 1.0 if cos_sweep >= 0.5 else 0.0
                    trajectory_x[pos, 2] = 1.0 if cos_sweep <= -0.5 else 0.0
                    trajectory_x[pos, 3] = float(xn[pos])
                    trajectory_x[pos, 4] = float(yn[pos])
                    trajectory_x[pos, 5] = float(xnyn[pos])
                    trajectory_x[pos, 6] = float(rcenter[pos])
                    trajectory_x[pos, 7] = float(on_edge[pos])
                    trajectory_x[pos, 8] = float(horiz_dir[pos])
                    trajectory_x[pos, 9] = float(vert_dir[pos])

        # Record move k - 1 (prev_cell) so later rows see moves 0 .. k - 2.
        prev_step = k - 1
        for v in nbrs_cluster[prev_cell]:
            last_area_step[v] = prev_step
        prev_history.append(prev_cell)

    return {
        "payoff_x": payoff_x,
        "frontier_x": frontier_x,
        "trajectory_x": trajectory_x,
        "cand_cluster": cand_cluster,
        "cand_touches_prev": cand_touches_prev,
        "far_count": far_count,
        "is_jump_cand": is_jump_cand,
    }


def fit_jump_only_logit(rows: ev.Rows, x: np.ndarray, is_jump_cand: np.ndarray,
                        train_mask: np.ndarray) -> np.ndarray:
    """Fit conditional logit over jump candidates J on training jumps with |J| >= 2."""
    offsets = rows.offsets
    keep_slices: list[np.ndarray] = []
    target_offsets: list[int] = []
    lens: list[int] = []
    n_rows = len(rows.k)

    for r in range(n_rows):
        if not train_mask[r]:
            continue
        t = int(rows.target[r])
        if t < 0:
            continue
        a, b = int(offsets[r]), int(offsets[r + 1])
        if not bool(is_jump_cand[a + t]):
            continue
        far_rel = np.flatnonzero(is_jump_cand[a:b])
        if len(far_rel) < 2:
            continue
        t_far_hits = np.flatnonzero(far_rel == t)
        if len(t_far_hits) != 1:
            raise ValueError(f"row {r}: jump target {t} not unique in jump candidate slice")
        keep_slices.append(a + far_rel)
        target_offsets.append(int(t_far_hits[0]))
        lens.append(len(far_rel))

    if not keep_slices:
        raise ValueError(f"{rows.key}: no training jump rows with >= 2 jump candidates")

    take = np.concatenate(keep_slices)
    sub_x = x[take].astype(np.float64)
    lens_arr = np.array(lens, dtype=np.int64)
    sub_offsets = np.r_[0, np.cumsum(lens_arr)]
    sub_row_of = np.repeat(np.arange(len(lens_arr)), lens_arr)
    target_pos = sub_offsets[:-1] + np.array(target_offsets, dtype=np.int64)
    w0 = np.zeros(x.shape[1], dtype=np.float64)
    res = minimize(ev.segment_softmax_loss, w0, jac=True, method="L-BFGS-B",
                   args=(sub_x, sub_row_of, sub_offsets, target_pos, sub_x[target_pos].sum(axis=0)))
    if not res.success:
        raise RuntimeError(f"jump-only logit fit failed: {res.message}")
    return res.x


def score_joint_and_decomp(scores: np.ndarray, rows: ev.Rows, is_jump_cand: np.ndarray,
                           sel: np.ndarray, actual_jump: np.ndarray) -> dict[str, np.ndarray]:
    """Score a joint model over all candidates plus exact bothLocalAndFar NLL decomposition."""
    n = len(sel)
    ranks = ev.rank_of_target(scores, rows, sel)
    cand_nll = np.empty(n, dtype=np.float64)
    binary_nll = np.full(n, np.nan, dtype=np.float64)
    within_local_contrib = np.full(n, np.nan, dtype=np.float64)
    within_jump_contrib = np.full(n, np.nan, dtype=np.float64)

    for out_i, r in enumerate(sel):
        t = int(rows.target[r])
        if t < 0:
            raise ValueError(f"row {r} is not scorable (target={t})")
        a, b = int(rows.offsets[r]), int(rows.offsets[r + 1])
        seg = scores[a:b]
        if not np.all(np.isfinite(seg)):
            raise ValueError(f"row {r}: non-finite candidate score")
        log_z = float(logsumexp(seg))
        nll_val = max(0.0, -(float(seg[t]) - log_z))
        cand_nll[out_i] = nll_val

        far_mask = is_jump_cand[a:b]
        loc_mask = ~far_mask
        if far_mask.any() and loc_mask.any():
            if bool(far_mask[t]) != bool(actual_jump[out_i]):
                raise ValueError(f"row {r}: target jump flag disagrees with actual_jump")
            log_z_loc = float(logsumexp(seg[loc_mask]))
            log_z_far = float(logsumexp(seg[far_mask]))
            if actual_jump[out_i]:
                bin_v = max(0.0, -(log_z_far - log_z))
                loc_v = 0.0
                jmp_v = max(0.0, -(float(seg[t]) - log_z_far))
            else:
                bin_v = max(0.0, -(log_z_loc - log_z))
                loc_v = max(0.0, -(float(seg[t]) - log_z_loc))
                jmp_v = 0.0
            if not math.isclose(bin_v + loc_v + jmp_v, nll_val, rel_tol=1e-9, abs_tol=1e-9):
                raise RuntimeError(
                    f"row {r}: NLL decomposition mismatch ({bin_v + loc_v + jmp_v} vs {nll_val})"
                )
            binary_nll[out_i] = bin_v
            within_local_contrib[out_i] = loc_v
            within_jump_contrib[out_i] = jmp_v

    return {
        "top1": ranks == 1,
        "top3": (ranks >= 1) & (ranks <= 3),
        "nll": cand_nll,
        "binaryNll": binary_nll,
        "withinLocalNllContrib": within_local_contrib,
        "withinJumpNllContrib": within_jump_contrib,
    }


def score_within_jump(scores: np.ndarray, rows: ev.Rows, is_jump_cand: np.ndarray,
                      cand_cluster: np.ndarray, sel: np.ndarray) -> dict[str, np.ndarray]:
    """Score conditional landing P(c | c in J) on selected jump rows (reads only jump scores)."""
    n = len(sel)
    top1 = np.zeros(n, dtype=bool)
    top3 = np.zeros(n, dtype=bool)
    cluster_top1 = np.zeros(n, dtype=bool)
    nll = np.empty(n, dtype=np.float64)
    n_far = np.empty(n, dtype=np.int32)

    for out_i, r in enumerate(sel):
        t = int(rows.target[r])
        if t < 0:
            raise ValueError(f"row {r} is not scorable (target={t})")
        a, b = int(rows.offsets[r]), int(rows.offsets[r + 1])
        far_rel = np.flatnonzero(is_jump_cand[a:b])
        if len(far_rel) == 0:
            raise ValueError(f"row {r}: no jump candidates")
        t_far_hits = np.flatnonzero(far_rel == t)
        if len(t_far_hits) != 1:
            raise ValueError(f"row {r}: actual move {t} is not a jump candidate")
        t_far = int(t_far_hits[0])
        seg_far = scores[a + far_rel]
        if not np.all(np.isfinite(seg_far)):
            raise ValueError(f"row {r}: non-finite jump candidate score")
        cids_far = cand_cluster[a + far_rel]

        rank = int((seg_far >= seg_far[t_far]).sum())
        best = float(seg_far.max())
        log_z_far = float(logsumexp(seg_far))

        top1[out_i] = rank == 1
        top3[out_i] = 1 <= rank <= 3
        cluster_top1[out_i] = bool(np.all(cids_far[seg_far == best] == cids_far[t_far]))
        nll[out_i] = max(0.0, -(float(seg_far[t_far]) - log_z_far))
        n_far[out_i] = len(far_rel)

    return {
        "top1": top1,
        "top3": top3,
        "clusterTop1": cluster_top1,
        "nll": nll,
        "nJumpCands": n_far,
    }


def build_scopes(has_local: np.ndarray, has_far: np.ndarray, far_count: np.ndarray,
                 actual_jump: np.ndarray, target_touches_prev: np.ndarray) -> dict[str, np.ndarray]:
    """Prefix-defined and outcome-conditioned boolean masks over selected scorable rows."""
    base_scopes = oj.row_scopes(has_local, has_far, actual_jump)
    multi_far = far_count >= 2
    forced_multi = base_scopes["forcedJumps"] & multi_far
    opt_multi = base_scopes["optionalJumps"] & multi_far
    return base_scopes | {
        "forcedMultiJump": forced_multi,
        "optionalMultiJump": opt_multi,
        "optionalSameClusterMultiJump": opt_multi & target_touches_prev,
        "optionalDiffClusterMultiJump": opt_multi & (~target_touches_prev),
    }


def _summarize_metric_pair(parts: list[dict], section: str, scope: str, baseline: str, variant: str,
                           metric_keys: tuple[str, ...], rng: np.random.Generator,
                           bootstrap: int, require_nonempty: bool) -> dict:
    """Pool metrics over ``parts`` and compute paired game-bootstrap 95% CIs for (variant - baseline)."""
    base_vals: dict[str, list[np.ndarray]] = {m: [] for m in metric_keys}
    new_vals: dict[str, list[np.ndarray]] = {m: [] for m in metric_keys}
    diffs_by_game: dict[str, dict[tuple[str, int], list[float]]] = {m: {} for m in metric_keys}
    extra_cands: list[np.ndarray] = []

    for part in parts:
        sel = part["scopes"][scope]
        if not sel.any():
            continue
        key = part["key"]
        games = part["games"][sel]
        bm = part[section][baseline]
        nm = part[section][variant]
        if section == "landing":
            idx_map = part["landingIndex"][sel]
            if (idx_map < 0).any():
                raise ValueError(f"{key}/{scope}: non-jump row in landing scope")
            row_sel = idx_map
            extra_cands.append(bm["nJumpCands"][row_sel].astype(np.float64))
        else:
            row_sel = sel

        for m in metric_keys:
            bv = bm[m][row_sel].astype(np.float64)
            nv = nm[m][row_sel].astype(np.float64)
            if not (np.all(np.isfinite(bv)) and np.all(np.isfinite(nv))):
                raise ValueError(f"{key}/{scope}/{variant}/{m}: non-finite metric value")
            base_vals[m].append(bv)
            new_vals[m].append(nv)
            dmap = diffs_by_game[m]
            for g, dv in zip(games, nv - bv):
                dmap.setdefault((key, int(g)), []).append(float(dv))

    if not base_vals[metric_keys[0]]:
        if require_nonempty:
            raise ValueError(f"{variant} vs {baseline} on {scope}: no held-out moves")
        return {"estimable": False, "moves": 0, "games": 0}

    first_b = np.concatenate(base_vals[metric_keys[0]])
    out: dict = {
        "estimable": True,
        "moves": int(len(first_b)),
        "games": len(diffs_by_game[metric_keys[0]]),
    }
    if extra_cands:
        out["meanJumpCandidates"] = float(np.concatenate(extra_cands).mean())
    for m in metric_keys:
        ba = np.concatenate(base_vals[m])
        na = np.concatenate(new_vals[m])
        out[f"{m}Base"] = float(ba.mean())
        out[f"{m}New"] = float(na.mean())
        out[f"{m}Change"] = float(na.mean() - ba.mean())
        out[f"{m}ChangeCi95"] = oj.paired_mean_ci(diffs_by_game[m], rng, bootstrap)
    return out


def summarize_choice_vs(parts: list[dict], baseline: str, variant: str, rng: np.random.Generator,
                        bootstrap: int = BOOTSTRAP) -> dict:
    """Compare joint next-move choice of ``variant`` vs ``baseline`` across all choice scopes."""
    out: dict = {}
    for scope in CHOICE_SCOPES:
        metrics = ("top1", "top3", "nll")
        if scope == "bothLocalAndFar":
            metrics = ("top1", "top3", "nll", "binaryNll", "withinLocalNllContrib", "withinJumpNllContrib")
        out[scope] = _summarize_metric_pair(
            parts, "choice", scope, baseline, variant, metrics, rng, bootstrap,
            require_nonempty=(scope in PRIMARY_CHOICE_SCOPES),
        )
    return out


def summarize_landing_vs(parts: list[dict], baseline: str, variant: str, rng: np.random.Generator,
                         bootstrap: int = BOOTSTRAP) -> dict:
    """Compare conditional jump-landing P(c | c in J) of ``variant`` vs ``baseline``."""
    metrics = ("top1", "clusterTop1", "top3", "nll")
    return {
        scope: _summarize_metric_pair(
            parts, "landing", scope, baseline, variant, metrics, rng, bootstrap, require_nonempty=False,
        )
        for scope in LANDING_SCOPES
    }


def evaluate_size(rows: ev.Rows) -> tuple[dict, dict, dict]:
    """Fit joint and jump-only variants on one board size and score held-out rows."""
    test = ev.split_games(rows)
    base_x, _, _, row_of = ev.logit_features(rows)
    prev_ctx, local_far_ctx, has_local, has_far, is_jump_cand_ctx = oj.build_context_features(rows)
    all_ctx = np.hstack([prev_ctx, local_far_ctx])
    gate_all = oj.build_jump_gate_matrix(all_ctx, row_of, is_jump_cand_ctx)

    lf = build_jump_landing_features(rows)
    if not np.array_equal(lf["is_jump_cand"], is_jump_cand_ctx):
        raise RuntimeError(f"{rows.key}: jump candidate mask mismatch between optional_jumps and jump_landing")
    is_jump_cand = lf["is_jump_cand"]
    payoff_x = lf["payoff_x"]
    frontier_x = lf["frontier_x"]
    trajectory_x = lf["trajectory_x"]
    cand_cluster = lf["cand_cluster"]
    cand_touches_prev = lf["cand_touches_prev"]
    far_count = lf["far_count"]

    width = ev.WIDTHS[rows.key]
    dx = np.abs(rows.index % width - rows.prev_index % width)
    dy = np.abs(rows.index // width - rows.prev_index // width)
    actual_jump_all = np.maximum(dx, dy) >= ev.JUMP_DIST

    train_mask = ~test
    test_rows = np.flatnonzero(test & (rows.target >= 0))
    actual_jump_test = actual_jump_all[test_rows]
    target_pos_test = rows.offsets[test_rows] + rows.target[test_rows]
    target_touches_prev_test = cand_touches_prev[target_pos_test]
    scopes = build_scopes(
        has_local[test_rows], has_far[test_rows], far_count[test_rows],
        actual_jump_test, target_touches_prev_test,
    )

    jump_test_mask = actual_jump_test
    jump_test_rows = test_rows[jump_test_mask]
    landing_index = np.full(len(test_rows), -1, dtype=np.int64)
    landing_index[jump_test_mask] = np.arange(len(jump_test_rows), dtype=np.int64)

    choice_metrics: dict[str, dict[str, np.ndarray]] = {}
    landing_metrics: dict[str, dict[str, np.ndarray]] = {}
    new_weights: dict[str, dict[str, float]] = {}

    base_cols = base_x.shape[1]
    gate_cols = gate_all.shape[1]
    joint_specs: list[tuple[str, tuple[np.ndarray, ...], tuple[str, ...] | None]] = [
        ("base", (base_x,), None),
        ("+jump gate", (base_x, gate_all), None),
        ("+gate + payoff/rank", (base_x, gate_all, payoff_x), PAYOFF_RANK_FEATURES),
        ("+gate + frontier/memory", (base_x, gate_all, frontier_x), FRONTIER_MEMORY_FEATURES),
        ("+gate + trajectory/scan", (base_x, gate_all, trajectory_x), TRAJECTORY_SCAN_FEATURES),
        ("+gate + landing", (base_x, gate_all, payoff_x, frontier_x, trajectory_x), ALL_LANDING_FEATURES),
    ]

    for name, blocks, feat_names in joint_specs:
        xv = blocks[0] if len(blocks) == 1 else np.hstack(blocks)
        w = ev.fit_logit(rows, xv, row_of, train_mask)
        scores = xv.astype(np.float64) @ w
        choice_metrics[name] = score_joint_and_decomp(scores, rows, is_jump_cand, test_rows, actual_jump_test)
        landing_metrics[name] = score_within_jump(scores, rows, is_jump_cand, cand_cluster, jump_test_rows)
        if feat_names is not None:
            new_weights[name] = {fn: float(val) for fn, val in zip(feat_names, w[base_cols + gate_cols:])}
        del scores
        if len(blocks) > 1:
            del xv

    # Dedicated jump-only conditional logits (fit only on training jumps with >= 2 jump candidates).
    jump_specs: list[tuple[str, tuple[np.ndarray, ...], tuple[str, ...] | None]] = [
        ("jumpOnlyBase", (base_x,), None),
        ("jumpOnlyLanding", (base_x, payoff_x, frontier_x, trajectory_x), ALL_LANDING_FEATURES),
    ]
    for name, blocks, feat_names in jump_specs:
        xv = blocks[0] if len(blocks) == 1 else np.hstack(blocks)
        w = fit_jump_only_logit(rows, xv, is_jump_cand, train_mask)
        scores = np.full(len(is_jump_cand), np.nan, dtype=np.float64)
        scores[is_jump_cand] = xv[is_jump_cand].astype(np.float64) @ w
        landing_metrics[name] = score_within_jump(scores, rows, is_jump_cand, cand_cluster, jump_test_rows)
        if feat_names is not None:
            new_weights[name] = {fn: float(val) for fn, val in zip(feat_names, w[base_cols:])}
        del scores
        if len(blocks) > 1:
            del xv

    train_jump_multi = train_mask & (rows.target >= 0) & actual_jump_all & (far_count >= 2)
    part = {
        "key": rows.key,
        "games": rows.game[test_rows],
        "scopes": scopes,
        "landingIndex": landing_index,
        "choice": choice_metrics,
        "landing": landing_metrics,
    }
    meta = {
        "trainGames": int(len(np.unique(rows.game[train_mask]))),
        "testGames": int(len(np.unique(rows.game[test]))),
        "trainScorableMoves": int((train_mask & (rows.target >= 0)).sum()),
        "trainMultiJumpMoves": int(train_jump_multi.sum()),
        "testScorableMoves": int(len(test_rows)),
        "testBothLocalAndFar": int(scopes["bothLocalAndFar"].sum()),
        "testOptionalJumps": int(scopes["optionalJumps"].sum()),
        "testOptionalMultiJump": int(scopes["optionalMultiJump"].sum()),
        "testForcedMultiJump": int(scopes["forcedMultiJump"].sum()),
        "newFeatureWeights": new_weights,
    }
    boundary = {
        "lastTrainingGameEndedAt": int(rows.game[train_mask].max()),
        "firstHeldOutGameEndedAt": int(rows.game[test].min()),
    }
    return part, meta, boundary


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit("usage: jump_landing.py DATA_DIR OUT_JSON")
    data_dir, out_path = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
    if out_path.exists():
        raise FileExistsError(f"{out_path} exists: this comparison runs once")
    oj.check_clean(REPO, CODE_DEPENDENCIES)
    revision = subprocess.run(["git", "-C", str(REPO), "rev-parse", "HEAD"], capture_output=True, text=True,
                              check=True).stdout.strip()
    history_sha256 = oj.file_sha256(data_dir / "history.json")
    feature_sources = {f: oj.file_sha256(REPO / f) for f in ev.FEATURE_SOURCES}

    rng = np.random.default_rng(BOOTSTRAP_SEED)
    rows_by_key = ev.load(data_dir)
    steps_sha256 = {rows.steps_sha256 for rows in rows_by_key.values()}
    if len(steps_sha256) != 1:
        raise ValueError(f"rows carry {len(steps_sha256)} steps hashes")

    parts: list[dict] = []
    report: dict = {
        "definitions": {
            "jumpDist": ev.JUMP_DIST,
            "clusterRadius": ja.CLUSTER_RADIUS,
            "sweepLag": SWEEP_LAG,
            "longMemoryMoves": LONG_MEMORY_MOVES,
            "testFraction": ev.TEST_FRACTION,
            "logitL2": ev.LOGIT_L2,
            "bootstrap": BOOTSTRAP,
            "seed": BOOTSTRAP_SEED,
            "payoffRankFeatures": list(PAYOFF_RANK_FEATURES),
            "frontierMemoryFeatures": list(FRONTIER_MEMORY_FEATURES),
            "trajectoryScanFeatures": list(TRAJECTORY_SCAN_FEATURES),
            "primaryComparison": "pooled bothLocalAndFar candidate nllChange (+gate + landing minus +jump gate, nats/move), "
                                 "95% game-bootstrap CI < 0; exploratory (reused held-out games)",
        },
        "inputs": {"stepsSha256": steps_sha256.pop(), "historySha256": history_sha256,
                   "featureSources": feature_sources, "revision": revision},
        "bySize": {},
        "pooled": {},
    }
    manifest: dict = {}
    for key in KEYS:
        rows = rows_by_key.pop(key)
        part, meta, manifest[key] = evaluate_size(rows)
        parts.append(part)
        report["bySize"][key] = meta | {
            "choiceVsGate": {v: summarize_choice_vs([part], "+jump gate", v, rng) for v in JOINT_VARIANTS},
            "choiceVsBase": {v: summarize_choice_vs([part], "base", v, rng) for v in ("+jump gate",) + JOINT_VARIANTS},
            "landingVsGate": {v: summarize_landing_vs([part], "+jump gate", v, rng) for v in LANDING_VARIANTS},
            "landingVsBase": {v: summarize_landing_vs([part], "base", v, rng) for v in ("+jump gate",) + LANDING_VARIANTS},
        }
        del rows

    report["pooled"] = {
        "choiceVsGate": {v: summarize_choice_vs(parts, "+jump gate", v, rng) for v in JOINT_VARIANTS},
        "choiceVsBase": {v: summarize_choice_vs(parts, "base", v, rng) for v in ("+jump gate",) + JOINT_VARIANTS},
        "landingVsGate": {v: summarize_landing_vs(parts, "+jump gate", v, rng) for v in LANDING_VARIANTS},
        "landingVsBase": {v: summarize_landing_vs(parts, "base", v, rng) for v in ("+jump gate",) + LANDING_VARIANTS},
    }
    if oj.file_sha256(data_dir / "history.json") != history_sha256:
        raise RuntimeError("history.json changed during the run")
    oj.publish(out_path, json.dumps(report | {"manifest": manifest}, indent=1) + "\n")

    print("=== Primary & joint choice vs +jump gate (pooled bothLocalAndFar) ===", flush=True)
    for v in JOINT_VARIANTS:
        m = report["pooled"]["choiceVsGate"][v]["bothLocalAndFar"]
        print(
            f"  {v:24s} nll {m['nllBase']:.4f}->{m['nllNew']:.4f} "
            f"({m['nllChange']:+.4f} [{m['nllChangeCi95'][0]:+.4f}, {m['nllChangeCi95'][1]:+.4f}])  "
            f"[bin {m['binaryNllChange']:+.4f}, loc {m['withinLocalNllContribChange']:+.4f}, "
            f"jmp {m['withinJumpNllContribChange']:+.4f}]  "
            f"top1 {100 * m['top1Change']:+.2f} [{100 * m['top1ChangeCi95'][0]:+.2f}, {100 * m['top1ChangeCi95'][1]:+.2f}]",
            flush=True,
        )
    print("=== Conditional jump landing vs +jump gate (pooled) ===", flush=True)
    for scope in LANDING_SCOPES:
        print(f"  -- {scope} --", flush=True)
        for v in LANDING_VARIANTS:
            m = report["pooled"]["landingVsGate"][v][scope]
            if not m["estimable"]:
                print(f"    {v:24s} no held-out moves", flush=True)
                continue
            print(
                f"    {v:24s} {m['moves']:5d}m/{m['games']:4d}g (avg {m['meanJumpCandidates']:.1f} J)  "
                f"nll {m['nllBase']:.4f}->{m['nllNew']:.4f} "
                f"({m['nllChange']:+.4f} [{m['nllChangeCi95'][0]:+.4f}, {m['nllChangeCi95'][1]:+.4f}])  "
                f"top1 {100 * m['top1Base']:5.2f}->{100 * m['top1New']:5.2f} "
                f"({100 * m['top1Change']:+.2f} [{100 * m['top1ChangeCi95'][0]:+.2f}, {100 * m['top1ChangeCi95'][1]:+.2f}])  "
                f"clust {100 * m['clusterTop1Base']:5.2f}->{100 * m['clusterTop1New']:5.2f}",
                flush=True,
            )


if __name__ == "__main__":
    main()
