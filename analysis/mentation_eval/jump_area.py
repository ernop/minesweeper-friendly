"""Held-out test of frontier-cluster and board-scan features for jump-area
prediction in the next-move model.

reference/mentation-eval-2026-12-10.md found that the next-move conditional
logit (next-move.js) reaches 53.3% top-1 overall on Expert (70.5% on fresh
moves) but only 21.5% on jumps (3+ cells from the previous move), with
distance from the previous move misleading 81.5% of wrong jump picks. The
base model sees individual-cell distances to the previous move and moves
k-2..k-9, 1-2 cell neighbor counts, direction from the previous move, and
board edge, but has no notion of connected work-area clusters (frontier
components), no memory of earlier clusters beyond 8 moves, and no absolute
board scan-order prior.

This script adds two strictly causal, prefix-only feature groups (23 columns)
computed from each position's proven candidates and earlier moves of the same
game:
- ``frontier clusters`` (15 features): partition the position's candidates
  into connected components under Chebyshev distance <= 2 (the non-jump
  radius, JUMP_DIST - 1). Features describe whether a candidate's cluster
  touches the previous move, its distinct cell count, small-pocket indicator
  (<= 2 cells), chord presence, freshly proven work (min age == 0), whole-game
  cluster recency (moves since any earlier move 0..k-2 landed within 2 cells
  of the cluster, plus never-visited), whether it is the nearest / most
  recently visited / largest disconnected cluster, and interactions with
  forced jumps (min candidate distance >= 3) and jump candidates (dist >= 3).
- ``board scan order`` (8 features): normalized board coordinates
  x in [-0.5, 0.5], y in [-0.5, 0.5], x*y, distance from center, and
  interactions of x and y with jump candidates and forced jumps.

Exploratory, not confirmatory: the held-out games are the ones earlier
next-move studies (mentation-eval-2026-12-10.md among them) already scored,
and their results motivated this design, so the bootstrap interval does not
account for how the comparison was chosen. A gain here is a candidate for a
confirming test on games finished after this run, with the design fixed
beforehand; it is not established here.

Fixed before this comparison was run (32564ce, then the pre-run Codex audit
434 fixes):
- Rows: every traced Standard move per board size; chronological split
  evaluate.split_games (latest TEST_FRACTION of games held out, checked with
  check_no_overlap).
- Models: ``base`` (evaluate.logit_features), ``+frontier clusters``,
  ``+board scan order``, and ``+jump area`` (both groups), each fit per board
  size on the training games with evaluate.fit_logit (LOGIT_L2 = 1e-3).
- Primary comparison: change in held-out top-1 accuracy over all scorable
  moves (``+jump area`` minus ``base``), pooled over the three board sizes,
  with a 95% interval from 2,000 paired resamples over held-out games (games
  keyed by (size, endedAt)). An interval entirely above 0 is an exploratory
  gain (see above).
- Secondary (also with paired game-bootstrap 95% intervals):
  - Prefix-defined scopes: ``forcedJumps`` (min candidate distance >= 3),
    ``forcedMultiCluster`` (forced jumps with >= 2 candidate clusters),
    ``nonForcedLocal`` (min candidate distance < 3, regression guardrail).
  - Outcome-conditioned jump scopes (interpreted alongside the prefix scopes):
    ``allJumps`` (actual move distance >= 3) and ``jumpRegime``
    (regime == "jump", matching mentation-eval-2026-12-10.md).
  - Exact top-1, cluster top-1 (every top-scoring candidate lies in the actual
    move's connected cluster; ties across clusters count as misses), top-3,
    and negative log-likelihood (nats/move), pooled and per board size, plus
    the two single-group variants and learned weights for the 23 new columns.
  - A secondary scope with no held-out moves (for one size or pooled) is
    reported as not estimable with its zero counts; an empty ``allMoves``
    raises.
- Provenance: the output records the steps.jsonl.gz SHA-256, the code
  revision, and per-size game counts on each side of the split; the split
  boundaries (game finish times) sit under ``manifest``, which the committed
  snapshot leaves out. The output is written once and never overwritten.

Usage: .venv/bin/python jump_area.py DATA_DIR OUT_JSON
"""
from __future__ import annotations

import json
import pathlib
import subprocess
import sys
from collections import deque

import numpy as np

import evaluate as ev
import state_terms as st

CLUSTER_RADIUS = ev.JUMP_DIST - 1  # Chebyshev <= 2: within one non-jump work area
BOOTSTRAP = 2000
BOOTSTRAP_SEED = 20261224
KEYS = st.drift.KEYS
SCOPES = ("allMoves", "forcedJumps", "forcedMultiCluster", "nonForcedLocal", "allJumps", "jumpRegime")
PRIMARY_SCOPE = "allMoves"
REPO = pathlib.Path(__file__).resolve().parents[2]

CLUSTER_FEATURES = (
    "same cluster as previous",
    "log(1+cluster cells)",
    "small pocket (<=2 cells)",
    "cluster has chord",
    "cluster has fresh move",
    "cluster never visited earlier",
    "log(1+moves since cluster visited)",
    "nearest other cluster",
    "most recently visited other cluster",
    "largest other cluster",
    "forced jump x log(1+cluster cells)",
    "forced jump x most recently visited other cluster",
    "forced jump x cluster never visited earlier",
    "forced jump x cluster has chord",
    "jump candidate x log(1+cluster cells)",
)

SCAN_FEATURES = (
    "board x (-0.5 left to +0.5 right)",
    "board y (-0.5 top to +0.5 bottom)",
    "board x*y",
    "distance from board center",
    "jump candidate x board x",
    "jump candidate x board y",
    "forced jump x board x",
    "forced jump x board y",
)

ALL_NEW_FEATURES = CLUSTER_FEATURES + SCAN_FEATURES


def neighbors_within_radius(width: int, height: int, radius: int) -> list[tuple[int, ...]]:
    """Precomputed cell indices within Chebyshev ``radius`` (inclusive) of each cell."""
    out: list[tuple[int, ...]] = []
    for idx in range(width * height):
        x, y = idx % width, idx // width
        x0, x1 = max(0, x - radius), min(width - 1, x + radius)
        y0, y1 = max(0, y - radius), min(height - 1, y + radius)
        out.append(tuple(ny * width + nx for ny in range(y0, y1 + 1) for nx in range(x0, x1 + 1)))
    return out


def build_jump_area_features(rows: ev.Rows) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Build strictly causal frontier-cluster and board-scan features per candidate.

    Returns ``(cluster_x, scan_x, cand_cluster, n_clusters, forced_jump)`` where:
    - ``cluster_x``: (n_cands, len(CLUSTER_FEATURES)) float32
    - ``scan_x``: (n_cands, len(SCAN_FEATURES)) float32
    - ``cand_cluster``: (n_cands,) int32 connected-component id within each row
    - ``n_clusters``: (n_rows,) int32 number of candidate clusters per row
    - ``forced_jump``: (n_rows,) bool, True when min candidate Chebyshev dist >= JUMP_DIST
    """
    width, height = ev.WIDTHS[rows.key], ev.HEIGHTS[rows.key]
    n_cells = width * height
    n_rows = len(rows.k)
    n_cands = len(rows.c_index)
    nbrs = neighbors_within_radius(width, height, CLUSTER_RADIUS)

    row_of, _, _, cand_dist, _ = ev.candidate_geometry(rows)
    cx = (rows.c_index % width).astype(np.float64)
    cy = (rows.c_index // width).astype(np.float64)
    xn = cx / (width - 1) - 0.5
    yn = cy / (height - 1) - 0.5
    xnyn = xn * yn
    rcenter = np.hypot(xn, yn)

    cluster_x = np.zeros((n_cands, len(CLUSTER_FEATURES)), dtype=np.float32)
    cand_cluster = np.full(n_cands, -1, dtype=np.int32)
    n_clusters = np.zeros(n_rows, dtype=np.int32)
    forced_jump = np.zeros(n_rows, dtype=bool)

    present = [-1] * n_cells
    visited = [-1] * n_cells
    cell_comp = [-1] * n_cells
    last_area_step = [-1] * n_cells

    c_index = rows.c_index.tolist()
    c_kind = rows.c_kind.tolist()
    c_age = rows.c_age.tolist()
    c_dist = cand_dist.tolist()
    offsets = rows.offsets.tolist()
    games = rows.game.tolist()
    ks = rows.k.tolist()
    prev_indices = rows.prev_index.tolist()
    actual_indices = rows.index.tolist()
    chord_kind = ev.KINDS.index("chord")

    for r in range(n_rows):
        if r == 0 or games[r] != games[r - 1]:
            if ks[r] != 1:
                raise ValueError(f"{rows.key} game {games[r]}: first row has k={ks[r]}, want 1")
            last_area_step = [-1] * n_cells
        else:
            if ks[r] != ks[r - 1] + 1:
                raise ValueError(f"{rows.key} game {games[r]}: non-consecutive k {ks[r - 1]} -> {ks[r]}")
            if prev_indices[r] != actual_indices[r - 1]:
                raise ValueError(
                    f"{rows.key} game {games[r]} k={ks[r]}: prev_index {prev_indices[r]} != previous index {actual_indices[r - 1]}"
                )

        a, b = offsets[r], offsets[r + 1]
        k = ks[r]
        if b > a:
            min_row_dist = min(c_dist[a:b])
            is_forced = min_row_dist >= ev.JUMP_DIST
            forced_jump[r] = is_forced

            uniq_cells: list[int] = []
            for pos in range(a, b):
                cell = c_index[pos]
                if present[cell] != r:
                    present[cell] = r
                    uniq_cells.append(cell)

            comp_count = 0
            comp_cells: list[int] = []
            comp_last_step: list[int] = []
            for seed in uniq_cells:
                if visited[seed] == r:
                    continue
                cid = comp_count
                comp_count += 1
                q: deque[int] = deque([seed])
                visited[seed] = r
                cell_comp[seed] = cid
                cells_in = 0
                best_step = -1
                while q:
                    u = q.popleft()
                    cells_in += 1
                    st_u = last_area_step[u]
                    if st_u > best_step:
                        best_step = st_u
                    for v in nbrs[u]:
                        if present[v] == r and visited[v] != r:
                            visited[v] = r
                            cell_comp[v] = cid
                            q.append(v)
                comp_cells.append(cells_in)
                comp_last_step.append(best_step)

            n_clusters[r] = comp_count
            comp_has_chord = [False] * comp_count
            comp_fresh = [False] * comp_count
            comp_min_dist = [10_000] * comp_count

            for pos in range(a, b):
                cid = cell_comp[c_index[pos]]
                cand_cluster[pos] = cid
                if c_kind[pos] == chord_kind:
                    comp_has_chord[cid] = True
                if c_age[pos] == 0:
                    comp_fresh[cid] = True
                d = c_dist[pos]
                if d < comp_min_dist[cid]:
                    comp_min_dist[cid] = d

            comp_touches_prev = [d <= CLUSTER_RADIUS for d in comp_min_dist]
            other_ids = [cid for cid in range(comp_count) if not comp_touches_prev[cid]]
            min_other_dist = min((comp_min_dist[cid] for cid in other_ids), default=-1)
            max_other_step = max((comp_last_step[cid] for cid in other_ids if comp_last_step[cid] >= 0), default=-1)
            max_other_cells = max((comp_cells[cid] for cid in other_ids), default=-1)

            for pos in range(a, b):
                cid = cand_cluster[pos]
                touches = comp_touches_prev[cid]
                cells_in = comp_cells[cid]
                log_cells = float(np.log1p(cells_in))
                small_pocket = 1.0 if cells_in <= 2 else 0.0
                has_chord = 1.0 if comp_has_chord[cid] else 0.0
                fresh = 1.0 if comp_fresh[cid] else 0.0
                last_step = comp_last_step[cid]
                never_visited = 1.0 if last_step < 0 else 0.0
                log_recency = float(np.log1p(k - last_step)) if last_step >= 0 else 0.0
                nearest_other = 1.0 if (not touches and comp_min_dist[cid] == min_other_dist) else 0.0
                most_recent_other = 1.0 if (not touches and max_other_step >= 0 and last_step == max_other_step) else 0.0
                largest_other = 1.0 if (not touches and cells_in == max_other_cells) else 0.0
                is_jump_cand = 1.0 if c_dist[pos] >= ev.JUMP_DIST else 0.0
                forced_f = 1.0 if is_forced else 0.0

                cluster_x[pos, 0] = 1.0 if touches else 0.0
                cluster_x[pos, 1] = log_cells
                cluster_x[pos, 2] = small_pocket
                cluster_x[pos, 3] = has_chord
                cluster_x[pos, 4] = fresh
                cluster_x[pos, 5] = never_visited
                cluster_x[pos, 6] = log_recency
                cluster_x[pos, 7] = nearest_other
                cluster_x[pos, 8] = most_recent_other
                cluster_x[pos, 9] = largest_other
                cluster_x[pos, 10] = forced_f * log_cells
                cluster_x[pos, 11] = forced_f * most_recent_other
                cluster_x[pos, 12] = forced_f * never_visited
                cluster_x[pos, 13] = forced_f * has_chord
                cluster_x[pos, 14] = is_jump_cand * log_cells

        # Record move k - 1 (prev_indices[r]) so later rows see moves 0 .. k - 2.
        prev_step = k - 1
        for v in nbrs[prev_indices[r]]:
            last_area_step[v] = prev_step

    is_jump_cand_arr = (cand_dist >= ev.JUMP_DIST).astype(np.float64)
    is_forced_cand_arr = forced_jump[row_of].astype(np.float64)
    scan_x = np.column_stack([
        xn,
        yn,
        xnyn,
        rcenter,
        is_jump_cand_arr * xn,
        is_jump_cand_arr * yn,
        is_forced_cand_arr * xn,
        is_forced_cand_arr * yn,
    ]).astype(np.float32)

    return cluster_x, scan_x, cand_cluster, n_clusters, forced_jump


def score_rows(scores: np.ndarray, rows: ev.Rows, cand_cluster: np.ndarray,
               sel: np.ndarray) -> dict[str, np.ndarray]:
    """Per selected scorable row: exact top-1, cluster top-1, top-3, and NLL (nats).

    Ties count against the model for both exact top-1 (rank_of_target) and
    cluster top-1 (every candidate achieving the row's maximum score must lie
    in the target candidate's cluster).
    """
    n = len(sel)
    ranks = ev.rank_of_target(scores, rows, sel)
    cluster_hit = np.zeros(n, dtype=bool)
    nll = np.zeros(n, dtype=np.float64)
    for out_i, r in enumerate(sel):
        t = int(rows.target[r])
        if t < 0:
            raise ValueError(f"row {r} is not scorable (target={t})")
        a, b = int(rows.offsets[r]), int(rows.offsets[r + 1])
        seg = scores[a:b]
        cids = cand_cluster[a:b]
        best = float(seg.max())
        cluster_hit[out_i] = bool(np.all(cids[seg == best] == cids[t]))
        nll[out_i] = -(float(seg[t]) - best - float(np.log(np.exp(seg - best).sum())))
    return {
        "top1": ranks == 1,
        "clusterTop1": cluster_hit,
        "top3": (ranks >= 1) & (ranks <= 3),
        "nll": nll,
    }


def paired_ci(diff_by_game: dict[tuple[str, int], list[float]], rng: np.random.Generator,
              bootstrap: int = BOOTSTRAP) -> list[float]:
    """Paired cluster bootstrap 95% CI over games, preserving per-move weights."""
    games = sorted(diff_by_game)
    sums = np.array([float(np.sum(diff_by_game[g])) for g in games], dtype=np.float64)
    counts = np.array([len(diff_by_game[g]) for g in games], dtype=np.float64)
    picks = rng.integers(0, len(games), size=(bootstrap, len(games)))
    draws = sums[picks].sum(axis=1) / counts[picks].sum(axis=1)
    lo, hi = np.quantile(draws, [0.025, 0.975])
    return [float(lo), float(hi)]


def summarize_variant(parts: list[dict], variant: str, rng: np.random.Generator,
                      bootstrap: int = BOOTSTRAP) -> dict:
    """Aggregate base vs ``variant`` metrics across all scopes for one size or pooled."""
    out: dict = {}
    for scope in SCOPES:
        base_t1, new_t1 = [], []
        base_ct1, new_ct1 = [], []
        base_t3, new_t3 = [], []
        base_nll, new_nll = [], []
        d_t1: dict[tuple[str, int], list[float]] = {}
        d_ct1: dict[tuple[str, int], list[float]] = {}
        d_t3: dict[tuple[str, int], list[float]] = {}
        d_nll: dict[tuple[str, int], list[float]] = {}
        for part in parts:
            sel = part["scopes"][scope]
            if not sel.any():
                continue
            key = part["key"]
            games = part["games"][sel]
            bm = part["metrics"]["base"]
            nm = part["metrics"][variant]
            bt1, nt1 = bm["top1"][sel].astype(np.float64), nm["top1"][sel].astype(np.float64)
            bct1, nct1 = bm["clusterTop1"][sel].astype(np.float64), nm["clusterTop1"][sel].astype(np.float64)
            bt3, nt3 = bm["top3"][sel].astype(np.float64), nm["top3"][sel].astype(np.float64)
            bnll, nnll = bm["nll"][sel], nm["nll"][sel]
            base_t1.append(bt1)
            new_t1.append(nt1)
            base_ct1.append(bct1)
            new_ct1.append(nct1)
            base_t3.append(bt3)
            new_t3.append(nt3)
            base_nll.append(bnll)
            new_nll.append(nnll)
            for g, dt1, dct1, dt3, dnll in zip(games, nt1 - bt1, nct1 - bct1, nt3 - bt3, nnll - bnll):
                gk = (key, int(g))
                d_t1.setdefault(gk, []).append(float(dt1))
                d_ct1.setdefault(gk, []).append(float(dct1))
                d_t3.setdefault(gk, []).append(float(dt3))
                d_nll.setdefault(gk, []).append(float(dnll))
        if not base_t1:
            if scope == PRIMARY_SCOPE:
                raise ValueError(f"{variant}/{scope}: no held-out moves")
            out[scope] = {"estimable": False, "moves": 0, "games": 0}
            continue
        bt1_a, nt1_a = np.concatenate(base_t1), np.concatenate(new_t1)
        bct1_a, nct1_a = np.concatenate(base_ct1), np.concatenate(new_ct1)
        bt3_a, nt3_a = np.concatenate(base_t3), np.concatenate(new_t3)
        bnll_a, nnll_a = np.concatenate(base_nll), np.concatenate(new_nll)
        out[scope] = {
            "estimable": True,
            "moves": int(len(bt1_a)),
            "games": len(d_t1),
            "top1Base": float(bt1_a.mean()),
            "top1New": float(nt1_a.mean()),
            "top1Change": float(nt1_a.mean() - bt1_a.mean()),
            "top1ChangeCi95": paired_ci(d_t1, rng, bootstrap),
            "clusterTop1Base": float(bct1_a.mean()),
            "clusterTop1New": float(nct1_a.mean()),
            "clusterTop1Change": float(nct1_a.mean() - bct1_a.mean()),
            "clusterTop1ChangeCi95": paired_ci(d_ct1, rng, bootstrap),
            "top3Base": float(bt3_a.mean()),
            "top3New": float(nt3_a.mean()),
            "top3Change": float(nt3_a.mean() - bt3_a.mean()),
            "top3ChangeCi95": paired_ci(d_t3, rng, bootstrap),
            "nllBase": float(bnll_a.mean()),
            "nllNew": float(nnll_a.mean()),
            "nllChange": float(nnll_a.mean() - bnll_a.mean()),
            "nllChangeCi95": paired_ci(d_nll, rng, bootstrap),
        }
    return out


def row_scopes(rows: ev.Rows, test_rows: np.ndarray, n_clusters: np.ndarray,
               forced_jump: np.ndarray) -> dict[str, np.ndarray]:
    """Boolean masks over ``test_rows`` for all pre-registered scopes."""
    width = ev.WIDTHS[rows.key]
    dx = np.abs(rows.index[test_rows] % width - rows.prev_index[test_rows] % width)
    dy = np.abs(rows.index[test_rows] // width - rows.prev_index[test_rows] // width)
    actual_dist = np.maximum(dx, dy)
    fj = forced_jump[test_rows]
    nc = n_clusters[test_rows]
    return {
        "allMoves": np.ones(len(test_rows), dtype=bool),
        "forcedJumps": fj,
        "forcedMultiCluster": fj & (nc >= 2),
        "nonForcedLocal": ~fj,
        "allJumps": actual_dist >= ev.JUMP_DIST,
        "jumpRegime": rows.regime[test_rows] == ev.REGIMES.index("jump"),
    }


def evaluate_size(rows: ev.Rows) -> tuple[dict, dict, dict]:
    """Fit all four variants on one board size and score held-out rows."""
    test = ev.split_games(rows)
    base_x, _, _, row_of = ev.logit_features(rows)
    cluster_x, scan_x, cand_cluster, n_clusters, forced_jump = build_jump_area_features(rows)
    test_rows = np.flatnonzero(test & (rows.target >= 0))
    train_mask = ~test

    variants = {
        "base": base_x,
        "+frontier clusters": np.hstack([base_x, cluster_x]),
        "+board scan order": np.hstack([base_x, scan_x]),
        "+jump area": np.hstack([base_x, cluster_x, scan_x]),
    }
    metrics: dict[str, dict[str, np.ndarray]] = {}
    new_weights: dict[str, dict[str, float]] = {}
    base_cols = base_x.shape[1]
    name_map = {
        "+frontier clusters": CLUSTER_FEATURES,
        "+board scan order": SCAN_FEATURES,
        "+jump area": ALL_NEW_FEATURES,
    }
    for name, xv in variants.items():
        w = ev.fit_logit(rows, xv, row_of, train_mask)
        scores = xv.astype(np.float64) @ w
        metrics[name] = score_rows(scores, rows, cand_cluster, test_rows)
        if name in name_map:
            new_weights[name] = {fn: float(val) for fn, val in zip(name_map[name], w[base_cols:])}
        del scores

    part = {
        "key": rows.key,
        "games": rows.game[test_rows],
        "scopes": row_scopes(rows, test_rows, n_clusters, forced_jump),
        "metrics": metrics,
    }
    meta = {
        "trainGames": int(len(np.unique(rows.game[train_mask]))),
        "testGames": int(len(np.unique(rows.game[test]))),
        "trainScorableMoves": int((train_mask & (rows.target >= 0)).sum()),
        "trainForcedJumps": int((train_mask & (rows.target >= 0) & forced_jump).sum()),
        "testScorableMoves": int(len(test_rows)),
        "newFeatureWeights": new_weights,
    }
    boundary = {"lastTrainingGameEndedAt": int(rows.game[train_mask].max()),
                "firstHeldOutGameEndedAt": int(rows.game[test].min())}
    return part, meta, boundary


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit("usage: jump_area.py DATA_DIR OUT_JSON")
    data_dir, out_path = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
    if out_path.exists():
        raise FileExistsError(f"{out_path} exists: this comparison runs once")
    revision = subprocess.run(["git", "-C", str(REPO), "rev-parse", "HEAD"], capture_output=True, text=True,
                              check=True).stdout.strip()
    dirty = subprocess.run(["git", "-C", str(REPO), "status", "--porcelain", "--", "analysis/mentation_eval/"],
                           capture_output=True, text=True, check=True).stdout
    if dirty:
        raise RuntimeError(f"analysis/mentation_eval has uncommitted changes; commit before the run:\n{dirty}")
    rng = np.random.default_rng(BOOTSTRAP_SEED)
    rows_by_key = ev.load(data_dir)
    steps_sha256 = {rows.steps_sha256 for rows in rows_by_key.values()}
    if len(steps_sha256) != 1:
        raise ValueError(f"rows carry {len(steps_sha256)} steps hashes")
    variant_names = ("+jump area", "+frontier clusters", "+board scan order")
    parts: list[dict] = []
    report: dict = {
        "definitions": {
            "clusterRadius": CLUSTER_RADIUS,
            "jumpDist": ev.JUMP_DIST,
            "testFraction": ev.TEST_FRACTION,
            "logitL2": ev.LOGIT_L2,
            "bootstrap": BOOTSTRAP,
            "seed": BOOTSTRAP_SEED,
            "clusterFeatures": list(CLUSTER_FEATURES),
            "scanFeatures": list(SCAN_FEATURES),
            "primaryComparison": "pooled allMoves top1Change (+jump area minus base), 95% game-bootstrap CI > 0; "
                                 "exploratory (reused held-out games)",
        },
        "inputs": {"stepsSha256": steps_sha256.pop(), "revision": revision},
        "bySize": {},
        "pooled": {},
    }
    manifest: dict = {}
    for key in KEYS:
        rows = rows_by_key.pop(key)
        part, meta, manifest[key] = evaluate_size(rows)
        parts.append(part)
        report["bySize"][key] = meta | {
            "variants": {v: summarize_variant([part], v, rng) for v in variant_names},
        }
        del rows

    report["pooled"] = {v: summarize_variant(parts, v, rng) for v in variant_names}
    out_path.write_text(json.dumps(report | {"manifest": manifest}, indent=1) + "\n")

    for v in variant_names:
        print(f"=== {v} (pooled) ===", flush=True)
        for scope in SCOPES:
            m = report["pooled"][v][scope]
            if not m["estimable"]:
                print(f"  {scope:19s} no held-out moves", flush=True)
                continue
            print(
                f"  {scope:19s} {m['moves']:6d}m/{m['games']:4d}g  "
                f"top1 {100 * m['top1Base']:5.2f}->{100 * m['top1New']:5.2f} "
                f"({100 * m['top1Change']:+.2f} [{100 * m['top1ChangeCi95'][0]:+.2f}, {100 * m['top1ChangeCi95'][1]:+.2f}])  "
                f"clus1 {100 * m['clusterTop1Base']:5.2f}->{100 * m['clusterTop1New']:5.2f} "
                f"({100 * m['clusterTop1Change']:+.2f} [{100 * m['clusterTop1ChangeCi95'][0]:+.2f}, {100 * m['clusterTop1ChangeCi95'][1]:+.2f}])  "
                f"nll {m['nllChange']:+.4f} [{m['nllChangeCi95'][0]:+.4f}, {m['nllChangeCi95'][1]:+.4f}]",
                flush=True,
            )


if __name__ == "__main__":
    main()
