"""Held-out test of when the player makes an optional jump (local work
available, yet the move lands 3+ cells away).

reference/jump-area-2026-12-14.md found that forced jumps (every proven
candidate 3+ cells away) are predicted about as well as moves overall (54.0%
top-1), whereas optional jumps (made while at least one proven candidate lies
within 2 cells) are predicted only 4.4% of the time by the base next-move
model and hold 80.0% of the base model's jump misses (6,143 of 7,682).

The base conditional logit (next-move.js) scores each candidate from its own
distance, age, level, trail, dwell, and neighborhood counts, so position-level
facts known at the moment move k-1 finishes — whether local work just ran dry
or consists only of hard patterns or non-completing flags, whether move k-1
opened a zero flood or followed a slow pause, and how much fresh or chord work
waits farther out — cancel out of the softmax unless interacted with whether a
candidate is a jump (dist >= JUMP_DIST).

This script defines 22 strictly causal, at-(k-1) position context features
(known the instant move k-1 completes; inter-move events such as no-op clicks
between moves k-1 and k or pointer detours are excluded):
- ``prev context`` (11 features): previous move kind (flag, chord, unflag vs
  reveal), whether move k-1 itself was a jump (from move k-2), first scored
  move after opening (prev_opened < 0), previous move opened 2-5 or 6+ cells,
  previous move opened at least one zero, log(prev gap seconds) clipped to
  [MIN_GAP_MS, MAX_GAP_MS] plus missing-gap indicator, and game progress.
- ``local/far context`` (11 features): local candidate count log(1+n), nearest
  local candidate at distance 2 (none touching), local chord / fresh move /
  no counting move / only flags / only non-completing flags, plus far
  candidate count log(1+n) and far fresh / chord / counting indicators.

Exploratory, not confirmatory: the held-out games (evaluate.split_games) were
already scored by earlier next-move studies (mentation-eval-2026-12-10.md and
jump-area-2026-12-14.md among them), and those results plus training-split
optional-jump rates motivated this design. A gain here is a candidate for a
confirming test on games finished after this run, with the design fixed
beforehand; it is not established here.

Fixed before this comparison was run:
- Rows: every traced Standard move per board size; chronological split
  evaluate.split_games (latest TEST_FRACTION of games held out, checked with
  check_no_overlap).
- Prefix-defined partition of all scorable moves (target >= 0):
  - ``bothLocalAndFar``: at least one candidate with dist < JUMP_DIST and at
    least one with dist >= JUMP_DIST (exact set where an optional jump is
    possible among proven candidates).
  - ``localOnly``: every candidate has dist < JUMP_DIST.
  - ``forcedJumps``: every candidate has dist >= JUMP_DIST.
  - ``allMoves``: all scorable moves (disjoint union of the three above).
- Descriptive outcome-conditioned subsets of ``bothLocalAndFar``:
  - ``optionalJumps``: actual move dist >= JUMP_DIST.
  - ``stayedLocal``: actual move dist < JUMP_DIST.
- Models fit per board size on the training games (evaluate.fit_logit,
  LOGIT_L2 = 1e-3):
  - ``base``: evaluate.logit_features (103 columns).
  - ``+prev context``: base plus (cand_dist >= JUMP_DIST) x prev context (11).
  - ``+local/far context``: base plus (cand_dist >= JUMP_DIST) x local/far (11).
  - ``+jump gate``: base plus (cand_dist >= JUMP_DIST) x all 22 context cols.
  - ``contextBinary``: standalone L2 logistic model (loss_cue.fit_logistic)
    fit on training ``bothLocalAndFar`` rows using the 22 context columns alone
    (no individual-candidate features), predicting y = (actual_dist >= JUMP_DIST).
- Primary comparison (fixed in advance, exploratory): change in held-out
  binary optional-jump log-loss (nats/move, ``+jump gate`` minus ``base``) over
  all ``bothLocalAndFar`` scorable moves, pooled over the three board sizes,
  where each conditional logit's jump probability is the exact softmax mass on
  dist >= JUMP_DIST candidates computed in log space, with a 95% interval from
  2,000 paired resamples of held-out games keyed by (size, endedAt). An
  interval entirely below 0 is an exploratory gain.
- Secondary (also with paired game-bootstrap 95% intervals, pooled and per
  board size):
  - Binary optional-jump prediction on ``bothLocalAndFar``: log-loss, Brier
    score, tie-aware ROC-AUC, and tie-aware PR-AUC (average precision) for
    ``+jump gate``, ``+prev context``, ``+local/far context``, and
    ``contextBinary`` against ``base``; the mean predicted and actual jump
    rates are descriptive point estimates without intervals.
  - Next-move candidate prediction across all 6 scopes: exact top-1, top-3,
    and candidate NLL (nats/move) for ``+jump gate``, ``+prev context``, and
    ``+local/far context`` against ``base``.
  - Descriptive counts of held-out optional jumps that land in the same
    connected frontier cluster (jump_area.CLUSTER_RADIUS = 2) as the previous
    move vs a disconnected cluster, plus the learned jump-gate and
    contextBinary weights.
  - An empty secondary scope is reported as not estimable with zero counts; an
    empty primary scope (``allMoves`` or ``bothLocalAndFar``) or a single-class
    binary scope (in data or any bootstrap resample) raises.
- Provenance: records the SHA-256 of steps.jsonl.gz, history.json (its
  durations give the game starts the split's overlap check uses), and the
  feature sources (evaluate.FEATURE_SOURCES), the code revision (refusing
  uncommitted changes in CODE_DEPENDENCIES), and split game/move counts;
  game finish-time boundaries sit under ``manifest`` (stripped for the
  committed snapshot). The output is published whole through a temporary
  file created for the run and an exclusive link, so it is never
  overwritten, even by a run started concurrently.

Usage: .venv/bin/python optional_jumps.py DATA_DIR OUT_JSON
"""
from __future__ import annotations

import hashlib
import json
import os
import pathlib
import subprocess
import sys
import tempfile

import numpy as np
from scipy.special import logsumexp

import evaluate as ev
import jump_area as ja
import loss_cue as lc

BOOTSTRAP = 2000
BOOTSTRAP_SEED = 20261225
KEYS = ja.KEYS
REPO = pathlib.Path(__file__).resolve().parents[2]
# Everything this run's results depend on that git tracks: this folder, the
# drift.py it imports (through state_terms), and the next-move feature code.
CODE_DEPENDENCIES = ("analysis/mentation_eval/", "analysis/state_drift/drift.py") + ev.FEATURE_SOURCES
CHOICE_SCOPES = ("allMoves", "bothLocalAndFar", "localOnly", "forcedJumps", "optionalJumps", "stayedLocal")
PRIMARY_CHOICE_SCOPES = ("allMoves", "bothLocalAndFar")

PREV_CONTEXT_FEATURES = (
    "prev kind is flag",
    "prev kind is chord",
    "prev kind is unflag",
    "prev move was a jump",
    "first scored move after opening",
    "prev opened 2-5 cells",
    "prev opened 6+ cells",
    "prev move opened a zero",
    "log(prev gap seconds)",
    "no prev gap",
    "game progress",
)

LOCAL_FAR_CONTEXT_FEATURES = (
    "log(1+local candidates)",
    "nearest local candidate is 2 cells away",
    "local has chord",
    "local has fresh move",
    "local has no counting move",
    "local has only flags",
    "local has only non-completing flags",
    "log(1+far candidates)",
    "far has fresh move",
    "far has chord",
    "far has counting move",
)

ALL_CONTEXT_FEATURES = PREV_CONTEXT_FEATURES + LOCAL_FAR_CONTEXT_FEATURES


def validate_row_order(rows: ev.Rows) -> None:
    """Fail loudly on non-consecutive k, mismatched prev_index/trail, or invalid rem_safe."""
    n = len(rows.k)
    safe_total = lc.SAFE_SQUARES[rows.key]
    if n == 0:
        return
    if (rows.rem_safe < 0).any() or (rows.rem_safe > safe_total).any():
        raise ValueError(f"{rows.key}: rem_safe outside [0, {safe_total}]")
    games = rows.game.tolist()
    ks = rows.k.tolist()
    prev_indices = rows.prev_index.tolist()
    actual_indices = rows.index.tolist()
    k2_trail = rows.trail[:, 0].tolist()
    for r in range(n):
        if r == 0 or games[r] != games[r - 1]:
            if ks[r] != 1:
                raise ValueError(f"{rows.key} game {games[r]}: first row has k={ks[r]}, want 1")
            if k2_trail[r] != -1:
                raise ValueError(f"{rows.key} game {games[r]}: first row trail[0]={k2_trail[r]}, want -1")
        else:
            if ks[r] != ks[r - 1] + 1:
                raise ValueError(f"{rows.key} game {games[r]}: non-consecutive k {ks[r - 1]} -> {ks[r]}")
            if prev_indices[r] != actual_indices[r - 1]:
                raise ValueError(
                    f"{rows.key} game {games[r]} k={ks[r]}: prev_index {prev_indices[r]} != previous index {actual_indices[r - 1]}"
                )
            if k2_trail[r] != prev_indices[r - 1]:
                raise ValueError(
                    f"{rows.key} game {games[r]} k={ks[r]}: trail[0] {k2_trail[r]} != prev_index[r-1] {prev_indices[r - 1]}"
                )


def build_context_features(rows: ev.Rows) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Build strictly causal at-(k-1) row context features and prefix scope masks.

    Returns ``(prev_ctx, local_far_ctx, has_local, has_far, is_jump_cand)`` where:
    - ``prev_ctx``: (n_rows, len(PREV_CONTEXT_FEATURES)) float64
    - ``local_far_ctx``: (n_rows, len(LOCAL_FAR_CONTEXT_FEATURES)) float64
    - ``has_local``: (n_rows,) bool, at least one candidate with dist < JUMP_DIST
    - ``has_far``: (n_rows,) bool, at least one candidate with dist >= JUMP_DIST
    - ``is_jump_cand``: (n_cands,) bool, candidate Chebyshev dist >= JUMP_DIST
    """
    validate_row_order(rows)
    width = ev.WIDTHS[rows.key]
    safe_total = float(lc.SAFE_SQUARES[rows.key])
    n_rows = len(rows.k)
    _, _, _, cand_dist, _ = ev.candidate_geometry(rows)
    is_jump_cand = cand_dist >= ev.JUMP_DIST

    k2 = rows.trail[:, 0]
    has_k2 = k2 >= 0
    k2_safe = np.where(has_k2, k2, 0)
    prev_step_dist = np.maximum(
        np.abs(rows.prev_index % width - k2_safe % width),
        np.abs(rows.prev_index // width - k2_safe // width),
    )
    prev_was_jump = has_k2 & (prev_step_dist >= ev.JUMP_DIST)

    has_prev_gap = np.isfinite(rows.prev_gap) & (rows.prev_gap >= ev.MIN_GAP_MS)
    clipped_gap = np.clip(np.nan_to_num(rows.prev_gap, nan=1000.0), ev.MIN_GAP_MS, ev.MAX_GAP_MS)
    log_prev_gap_sec = np.where(has_prev_gap, np.log(clipped_gap / 1000.0), 0.0)
    progress = 1.0 - rows.rem_safe.astype(np.float64) / safe_total

    prev_ctx = np.column_stack([
        (rows.prev_kind == 1).astype(np.float64),
        (rows.prev_kind == 2).astype(np.float64),
        (rows.prev_kind == 3).astype(np.float64),
        prev_was_jump.astype(np.float64),
        (rows.prev_opened < 0).astype(np.float64),
        ((rows.prev_opened >= 2) & (rows.prev_opened <= 5)).astype(np.float64),
        (rows.prev_opened >= 6).astype(np.float64),
        (rows.prev_opened_zeros > 0).astype(np.float64),
        log_prev_gap_sec,
        (~has_prev_gap).astype(np.float64),
        progress,
    ])
    if prev_ctx.shape[1] != len(PREV_CONTEXT_FEATURES):
        raise ValueError(f"prev_ctx columns {prev_ctx.shape[1]} != {len(PREV_CONTEXT_FEATURES)}")

    local_far_ctx = np.zeros((n_rows, len(LOCAL_FAR_CONTEXT_FEATURES)), dtype=np.float64)
    has_local = np.zeros(n_rows, dtype=bool)
    has_far = np.zeros(n_rows, dtype=bool)

    flag_kind = ev.KINDS.index("flag")
    chord_kind = ev.KINDS.index("chord")
    offsets = rows.offsets.tolist()
    c_dist_arr = cand_dist
    c_kind_arr = rows.c_kind
    c_age_arr = rows.c_age
    c_level_arr = rows.c_level
    c_extra_arr = rows.c_extra

    for r in range(n_rows):
        a, b = offsets[r], offsets[r + 1]
        if a == b:
            continue
        d = c_dist_arr[a:b]
        kd = c_kind_arr[a:b]
        ag = c_age_arr[a:b]
        lv = c_level_arr[a:b]
        ex = c_extra_arr[a:b]
        loc = d < ev.JUMP_DIST
        far = ~loc
        loc_n = int(loc.sum())
        far_n = int(far.sum())
        has_local[r] = loc_n > 0
        has_far[r] = far_n > 0
        if loc_n > 0:
            local_far_ctx[r, 0] = float(np.log1p(loc_n))
            local_far_ctx[r, 1] = 1.0 if int(d[loc].min()) == 2 else 0.0
            local_far_ctx[r, 2] = 1.0 if bool((kd[loc] == chord_kind).any()) else 0.0
            local_far_ctx[r, 3] = 1.0 if bool((ag[loc] == 0).any()) else 0.0
            local_far_ctx[r, 4] = 1.0 if bool((lv[loc] > 0).all()) else 0.0
            local_far_ctx[r, 5] = 1.0 if bool((kd[loc] == flag_kind).all()) else 0.0
            local_far_ctx[r, 6] = 1.0 if bool(((kd[loc] == flag_kind) & (ex[loc] == 0)).all()) else 0.0
        if far_n > 0:
            local_far_ctx[r, 7] = float(np.log1p(far_n))
            local_far_ctx[r, 8] = 1.0 if bool((ag[far] == 0).any()) else 0.0
            local_far_ctx[r, 9] = 1.0 if bool((kd[far] == chord_kind).any()) else 0.0
            local_far_ctx[r, 10] = 1.0 if bool((lv[far] == 0).any()) else 0.0

    return prev_ctx, local_far_ctx, has_local, has_far, is_jump_cand


def build_jump_gate_matrix(row_ctx: np.ndarray, row_of: np.ndarray, is_jump_cand: np.ndarray) -> np.ndarray:
    """Interact row-level context features with whether each candidate is a jump (dist >= JUMP_DIST)."""
    out = np.zeros((len(row_of), row_ctx.shape[1]), dtype=np.float32)
    if is_jump_cand.any():
        out[is_jump_cand] = row_ctx[row_of[is_jump_cand]].astype(np.float32)
    return out


def predict_logistic_logspace(model: tuple[np.ndarray, np.ndarray, np.ndarray], x: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Return (prob, log_p, log_1mp) stably in log space for a loss_cue.fit_logistic model."""
    w, mu, sd = model
    z = w[0] + ((x - mu) / sd) @ w[1:]
    log_p = -np.logaddexp(0.0, -z)
    log_1mp = -np.logaddexp(0.0, z)
    return np.exp(log_p), log_p, log_1mp


def score_choice_and_jump(scores: np.ndarray, rows: ev.Rows, is_jump_cand: np.ndarray,
                          sel: np.ndarray, actual_jump: np.ndarray) -> dict[str, np.ndarray]:
    """Per selected scorable row: top-1, top-3, candidate NLL, and (on bothLocalAndFar) exact jump probs/NLL."""
    n = len(sel)
    ranks = ev.rank_of_target(scores, rows, sel)
    cand_nll = np.empty(n, dtype=np.float64)
    p_jump = np.full(n, np.nan, dtype=np.float64)
    bin_nll = np.full(n, np.nan, dtype=np.float64)
    brier = np.full(n, np.nan, dtype=np.float64)
    for out_i, r in enumerate(sel):
        t = int(rows.target[r])
        if t < 0:
            raise ValueError(f"row {r} is not scorable (target={t})")
        a, b = int(rows.offsets[r]), int(rows.offsets[r + 1])
        seg = scores[a:b]
        log_z = float(logsumexp(seg))
        cand_nll[out_i] = -(float(seg[t]) - log_z)
        far_mask = is_jump_cand[a:b]
        loc_mask = ~far_mask
        if far_mask.any() and loc_mask.any():
            if bool(far_mask[t]) != bool(actual_jump[out_i]):
                raise ValueError(f"row {r}: target jump flag disagrees with actual_jump")
            log_p = float(logsumexp(seg[far_mask])) - log_z
            log_1mp = float(logsumexp(seg[loc_mask])) - log_z
            if not (np.isfinite(log_p) and np.isfinite(log_1mp)):
                raise ValueError(f"row {r}: non-finite jump log probability")
            p = float(np.exp(log_p))
            y = 1.0 if actual_jump[out_i] else 0.0
            p_jump[out_i] = p
            bin_nll[out_i] = (0.0 if log_p >= 0.0 else -log_p) if actual_jump[out_i] else (0.0 if log_1mp >= 0.0 else -log_1mp)
            brier[out_i] = (p - y) ** 2
    return {
        "top1": ranks == 1,
        "top3": (ranks >= 1) & (ranks <= 3),
        "nll": cand_nll,
        "pJump": p_jump,
        "binaryNll": bin_nll,
        "brier": brier,
    }


def _prep_rank_groups(scores: np.ndarray) -> tuple[np.ndarray, int]:
    """Map each score to its descending unique-score group id (0 = highest score)."""
    uniq, inv_asc = np.unique(scores, return_inverse=True)
    n_groups = len(uniq)
    return (n_groups - 1 - inv_asc).astype(np.int64), n_groups


def weighted_roc_pr_auc(group_id: np.ndarray, n_groups: int, y: np.ndarray,
                        weights: np.ndarray) -> tuple[float, float]:
    """Exact tie-aware weighted ROC-AUC and PR-AUC (average precision) given descending score groups."""
    w_pos = np.bincount(group_id, weights=weights * y, minlength=n_groups)
    w_neg = np.bincount(group_id, weights=weights * (1.0 - y), minlength=n_groups)
    total_pos = float(w_pos.sum())
    total_neg = float(w_neg.sum())
    if total_pos <= 0.0 or total_neg <= 0.0:
        raise ValueError(f"binary AUC undefined with single class (pos={total_pos}, neg={total_neg})")
    cum_neg = np.cumsum(w_neg)
    roc = float(np.sum(w_pos * ((total_neg - cum_neg) + 0.5 * w_neg)) / (total_pos * total_neg))

    cum_pos = np.cumsum(w_pos)
    cum_tot = cum_pos + cum_neg
    nz = w_pos > 0.0
    pr = float(np.sum(w_pos[nz] * (cum_pos[nz] / cum_tot[nz])) / total_pos)
    return roc, pr


def paired_mean_ci(diff_by_game: dict[tuple[str, int], list[float]], rng: np.random.Generator,
                   bootstrap: int = BOOTSTRAP) -> list[float]:
    """Paired cluster bootstrap 95% CI over games, preserving per-move weights."""
    games = sorted(diff_by_game)
    sums = np.array([float(np.sum(diff_by_game[g])) for g in games], dtype=np.float64)
    counts = np.array([len(diff_by_game[g]) for g in games], dtype=np.float64)
    picks = rng.integers(0, len(games), size=(bootstrap, len(games)))
    draws = sums[picks].sum(axis=1) / counts[picks].sum(axis=1)
    lo, hi = np.quantile(draws, [0.025, 0.975])
    return [float(lo), float(hi)]


def paired_auc_bootstrap(p_base: np.ndarray, p_new: np.ndarray, y: np.ndarray,
                         game_keys: list[tuple[str, int]], rng: np.random.Generator,
                         bootstrap: int = BOOTSTRAP) -> dict:
    """Exact tie-aware ROC-AUC & PR-AUC for base and new, plus paired game-bootstrap 95% CIs on (new - base)."""
    uniq_games = sorted(set(game_keys))
    game_index = {g: i for i, g in enumerate(uniq_games)}
    row_game = np.array([game_index[g] for g in game_keys], dtype=np.int64)
    y_f = y.astype(np.float64)
    ones = np.ones(len(y_f), dtype=np.float64)

    g_base, ng_base = _prep_rank_groups(p_base)
    g_new, ng_new = _prep_rank_groups(p_new)
    roc_base, pr_base = weighted_roc_pr_auc(g_base, ng_base, y_f, ones)
    roc_new, pr_new = weighted_roc_pr_auc(g_new, ng_new, y_f, ones)

    n_games = len(uniq_games)
    picks = rng.integers(0, n_games, size=(bootstrap, n_games))
    d_roc = np.empty(bootstrap, dtype=np.float64)
    d_pr = np.empty(bootstrap, dtype=np.float64)
    for b in range(bootstrap):
        mult = np.bincount(picks[b], minlength=n_games).astype(np.float64)
        w = mult[row_game]
        rb, pb = weighted_roc_pr_auc(g_base, ng_base, y_f, w)
        rn, pn = weighted_roc_pr_auc(g_new, ng_new, y_f, w)
        d_roc[b] = rn - rb
        d_pr[b] = pn - pb

    roc_lo, roc_hi = np.quantile(d_roc, [0.025, 0.975])
    pr_lo, pr_hi = np.quantile(d_pr, [0.025, 0.975])
    return {
        "rocAucBase": roc_base,
        "rocAucNew": roc_new,
        "rocAucChange": roc_new - roc_base,
        "rocAucChangeCi95": [float(roc_lo), float(roc_hi)],
        "prAucBase": pr_base,
        "prAucNew": pr_new,
        "prAucChange": pr_new - pr_base,
        "prAucChangeCi95": [float(pr_lo), float(pr_hi)],
    }


def summarize_binary(parts: list[dict], variant: str, rng: np.random.Generator,
                     bootstrap: int = BOOTSTRAP) -> dict:
    """Compare binary optional-jump prediction of ``variant`` vs ``base`` on ``bothLocalAndFar``."""
    p_base_l, p_new_l, y_l = [], [], []
    nll_b_l, nll_n_l, br_b_l, br_n_l = [], [], [], []
    game_keys: list[tuple[str, int]] = []
    d_nll: dict[tuple[str, int], list[float]] = {}
    d_br: dict[tuple[str, int], list[float]] = {}
    for part in parts:
        sel = part["scopes"]["bothLocalAndFar"]
        if not sel.any():
            continue
        key = part["key"]
        games = part["games"][sel]
        y = part["actualJump"][sel]
        bm = part["binary"]["base"]
        nm = part["binary"][variant]
        pb, pn = bm["pJump"], nm["pJump"]
        nb, nn = bm["binaryNll"], nm["binaryNll"]
        brb, brn = bm["brier"], nm["brier"]
        if len(pb) != len(y) or len(pn) != len(y):
            raise ValueError(f"{key}/{variant}: binary metric length mismatch ({len(pb)}, {len(pn)} vs {len(y)})")
        p_base_l.append(pb)
        p_new_l.append(pn)
        y_l.append(y)
        nll_b_l.append(nb)
        nll_n_l.append(nn)
        br_b_l.append(brb)
        br_n_l.append(brn)
        for g, dn, dbr in zip(games, nn - nb, brn - brb):
            gk = (key, int(g))
            game_keys.append(gk)
            d_nll.setdefault(gk, []).append(float(dn))
            d_br.setdefault(gk, []).append(float(dbr))
    if not y_l:
        raise ValueError(f"{variant}/bothLocalAndFar: no held-out moves")
    pb_a, pn_a = np.concatenate(p_base_l), np.concatenate(p_new_l)
    y_a = np.concatenate(y_l)
    nb_a, nn_a = np.concatenate(nll_b_l), np.concatenate(nll_n_l)
    brb_a, brn_a = np.concatenate(br_b_l), np.concatenate(br_n_l)
    auc_block = paired_auc_bootstrap(pb_a, pn_a, y_a, game_keys, rng, bootstrap)
    return {
        "estimable": True,
        "moves": int(len(y_a)),
        "optionalJumps": int(y_a.sum()),
        "games": len(d_nll),
        "actualJumpRate": float(y_a.mean()),
        "meanPredJumpRateBase": float(pb_a.mean()),
        "meanPredJumpRateNew": float(pn_a.mean()),
        "binaryNllBase": float(nb_a.mean()),
        "binaryNllNew": float(nn_a.mean()),
        "binaryNllChange": float(nn_a.mean() - nb_a.mean()),
        "binaryNllChangeCi95": paired_mean_ci(d_nll, rng, bootstrap),
        "brierBase": float(brb_a.mean()),
        "brierNew": float(brn_a.mean()),
        "brierChange": float(brn_a.mean() - brb_a.mean()),
        "brierChangeCi95": paired_mean_ci(d_br, rng, bootstrap),
    } | auc_block


def summarize_choice(parts: list[dict], variant: str, rng: np.random.Generator,
                     bootstrap: int = BOOTSTRAP) -> dict:
    """Compare next-move candidate prediction of ``variant`` vs ``base`` across all choice scopes."""
    out: dict = {}
    for scope in CHOICE_SCOPES:
        bt1_l, nt1_l, bt3_l, nt3_l, bn_l, nn_l = [], [], [], [], [], []
        d_t1: dict[tuple[str, int], list[float]] = {}
        d_t3: dict[tuple[str, int], list[float]] = {}
        d_nll: dict[tuple[str, int], list[float]] = {}
        for part in parts:
            sel = part["scopes"][scope]
            if not sel.any():
                continue
            key = part["key"]
            games = part["games"][sel]
            bm = part["choice"]["base"]
            nm = part["choice"][variant]
            bt1, nt1 = bm["top1"][sel].astype(np.float64), nm["top1"][sel].astype(np.float64)
            bt3, nt3 = bm["top3"][sel].astype(np.float64), nm["top3"][sel].astype(np.float64)
            bn, nn = bm["nll"][sel], nm["nll"][sel]
            bt1_l.append(bt1)
            nt1_l.append(nt1)
            bt3_l.append(bt3)
            nt3_l.append(nt3)
            bn_l.append(bn)
            nn_l.append(nn)
            for g, dt1, dt3, dn in zip(games, nt1 - bt1, nt3 - bt3, nn - bn):
                gk = (key, int(g))
                d_t1.setdefault(gk, []).append(float(dt1))
                d_t3.setdefault(gk, []).append(float(dt3))
                d_nll.setdefault(gk, []).append(float(dn))
        if not bt1_l:
            if scope in PRIMARY_CHOICE_SCOPES:
                raise ValueError(f"{variant}/{scope}: no held-out moves")
            out[scope] = {"estimable": False, "moves": 0, "games": 0}
            continue
        bt1_a, nt1_a = np.concatenate(bt1_l), np.concatenate(nt1_l)
        bt3_a, nt3_a = np.concatenate(bt3_l), np.concatenate(nt3_l)
        bn_a, nn_a = np.concatenate(bn_l), np.concatenate(nn_l)
        out[scope] = {
            "estimable": True,
            "moves": int(len(bt1_a)),
            "games": len(d_t1),
            "top1Base": float(bt1_a.mean()),
            "top1New": float(nt1_a.mean()),
            "top1Change": float(nt1_a.mean() - bt1_a.mean()),
            "top1ChangeCi95": paired_mean_ci(d_t1, rng, bootstrap),
            "top3Base": float(bt3_a.mean()),
            "top3New": float(nt3_a.mean()),
            "top3Change": float(nt3_a.mean() - bt3_a.mean()),
            "top3ChangeCi95": paired_mean_ci(d_t3, rng, bootstrap),
            "nllBase": float(bn_a.mean()),
            "nllNew": float(nn_a.mean()),
            "nllChange": float(nn_a.mean() - bn_a.mean()),
            "nllChangeCi95": paired_mean_ci(d_nll, rng, bootstrap),
        }
    return out


def row_scopes(has_local: np.ndarray, has_far: np.ndarray, actual_jump: np.ndarray) -> dict[str, np.ndarray]:
    """Boolean masks over selected scorable test rows for prefix and descriptive scopes."""
    both = has_local & has_far
    local_only = has_local & (~has_far)
    forced = (~has_local) & has_far
    if not np.array_equal(both | local_only | forced, np.ones(len(has_local), dtype=bool)):
        raise ValueError("scorable row has neither local nor far candidates")
    return {
        "allMoves": np.ones(len(has_local), dtype=bool),
        "bothLocalAndFar": both,
        "localOnly": local_only,
        "forcedJumps": forced,
        "optionalJumps": both & actual_jump,
        "stayedLocal": both & (~actual_jump),
    }


def optional_jump_cluster_breakdown(rows: ev.Rows, test_rows: np.ndarray,
                                    opt_mask: np.ndarray, cluster_x: np.ndarray) -> dict:
    """Descriptive count of held-out optional jumps whose target cluster touches prev_index vs is disconnected."""
    sel_rows = test_rows[opt_mask]
    n = int(len(sel_rows))
    if n == 0:
        return {"moves": 0, "targetClusterTouchesPrev": 0, "targetClusterDisconnected": 0,
                "targetClusterTouchesPrevShare": None}
    touches_prev = 0
    for r in sel_rows:
        pos = int(rows.offsets[r]) + int(rows.target[r])
        if cluster_x[pos, 0] > 0.5:
            touches_prev += 1
    return {
        "moves": n,
        "targetClusterTouchesPrev": touches_prev,
        "targetClusterDisconnected": n - touches_prev,
        "targetClusterTouchesPrevShare": float(touches_prev / n),
    }


def evaluate_size(rows: ev.Rows) -> tuple[dict, dict, dict]:
    """Fit all variants on one board size and score held-out rows."""
    test = ev.split_games(rows)
    base_x, _, _, row_of = ev.logit_features(rows)
    prev_ctx, local_far_ctx, has_local, has_far, is_jump_cand = build_context_features(rows)
    all_ctx = np.hstack([prev_ctx, local_far_ctx])
    cluster_x, _, _, _, _ = ja.build_jump_area_features(rows)

    width = ev.WIDTHS[rows.key]
    dx = np.abs(rows.index % width - rows.prev_index % width)
    dy = np.abs(rows.index // width - rows.prev_index // width)
    actual_jump_all = np.maximum(dx, dy) >= ev.JUMP_DIST

    train_mask = ~test
    test_rows = np.flatnonzero(test & (rows.target >= 0))
    actual_jump_test = actual_jump_all[test_rows]
    scopes = row_scopes(has_local[test_rows], has_far[test_rows], actual_jump_test)

    gate_prev = build_jump_gate_matrix(prev_ctx, row_of, is_jump_cand)
    gate_lf = build_jump_gate_matrix(local_far_ctx, row_of, is_jump_cand)
    gate_all = build_jump_gate_matrix(all_ctx, row_of, is_jump_cand)

    logit_variants = {
        "base": base_x,
        "+prev context": np.hstack([base_x, gate_prev]),
        "+local/far context": np.hstack([base_x, gate_lf]),
        "+jump gate": np.hstack([base_x, gate_all]),
    }
    name_map = {
        "+prev context": PREV_CONTEXT_FEATURES,
        "+local/far context": LOCAL_FAR_CONTEXT_FEATURES,
        "+jump gate": ALL_CONTEXT_FEATURES,
    }
    base_cols = base_x.shape[1]
    choice_metrics: dict[str, dict[str, np.ndarray]] = {}
    binary_metrics: dict[str, dict[str, np.ndarray]] = {}
    new_weights: dict[str, dict[str, float]] = {}
    both_mask = scopes["bothLocalAndFar"]

    for name, xv in logit_variants.items():
        w = ev.fit_logit(rows, xv, row_of, train_mask)
        scores = xv.astype(np.float64) @ w
        scored = score_choice_and_jump(scores, rows, is_jump_cand, test_rows, actual_jump_test)
        choice_metrics[name] = {"top1": scored["top1"], "top3": scored["top3"], "nll": scored["nll"]}
        binary_metrics[name] = {
            "pJump": scored["pJump"][both_mask],
            "binaryNll": scored["binaryNll"][both_mask],
            "brier": scored["brier"][both_mask],
        }
        if name in name_map:
            new_weights[name] = {fn: float(val) for fn, val in zip(name_map[name], w[base_cols:])}
        del scores

    # Standalone binary logistic model on bothLocalAndFar training rows using the 22 context features alone.
    train_both_rows = np.flatnonzero(train_mask & (rows.target >= 0) & has_local & has_far)
    test_both_rows = test_rows[both_mask]
    y_train_both = actual_jump_all[train_both_rows].astype(np.float64)
    y_test_both = actual_jump_test[both_mask]
    if len(train_both_rows) == 0 or y_train_both.sum() == 0 or y_train_both.sum() == len(y_train_both):
        raise ValueError(f"{rows.key}: training bothLocalAndFar lacks both classes")
    ctx_model = lc.fit_logistic(all_ctx[train_both_rows], y_train_both)
    p_ctx, log_p_ctx, log_1mp_ctx = predict_logistic_logspace(ctx_model, all_ctx[test_both_rows])
    binary_metrics["contextBinary"] = {
        "pJump": p_ctx,
        "binaryNll": np.where(y_test_both, -log_p_ctx, -log_1mp_ctx),
        "brier": (p_ctx - y_test_both.astype(np.float64)) ** 2,
    }
    w_ctx, _, _ = ctx_model
    new_weights["contextBinaryStandardized"] = {
        "intercept": float(w_ctx[0]),
        **{fn: float(val) for fn, val in zip(ALL_CONTEXT_FEATURES, w_ctx[1:])},
    }

    part = {
        "key": rows.key,
        "games": rows.game[test_rows],
        "actualJump": actual_jump_test,
        "scopes": scopes,
        "choice": choice_metrics,
        "binary": binary_metrics,
    }
    meta = {
        "trainGames": int(len(np.unique(rows.game[train_mask]))),
        "testGames": int(len(np.unique(rows.game[test]))),
        "trainScorableMoves": int((train_mask & (rows.target >= 0)).sum()),
        "trainBothLocalAndFar": int(len(train_both_rows)),
        "trainOptionalJumps": int(y_train_both.sum()),
        "testScorableMoves": int(len(test_rows)),
        "testBothLocalAndFar": int(both_mask.sum()),
        "testOptionalJumps": int(y_test_both.sum()),
        "optionalJumpClusters": optional_jump_cluster_breakdown(rows, test_rows, scopes["optionalJumps"], cluster_x),
        "newFeatureWeights": new_weights,
    }
    boundary = {
        "lastTrainingGameEndedAt": int(rows.game[train_mask].max()),
        "firstHeldOutGameEndedAt": int(rows.game[test].min()),
    }
    return part, meta, boundary


def check_clean(repo: pathlib.Path, paths: tuple[str, ...]) -> None:
    """Raises if git reports any change (staged, unstaged, or untracked) under ``paths``."""
    dirty = subprocess.run(["git", "-C", str(repo), "status", "--porcelain", "--", *paths],
                           capture_output=True, text=True, check=True).stdout
    if dirty:
        raise RuntimeError(f"uncommitted changes in the code this run depends on; commit before the run:\n{dirty}")


def file_sha256(path: pathlib.Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def publish(path: pathlib.Path, text: str) -> None:
    """Write ``path`` whole or not at all through a temporary file created
    for this call alone; raises FileExistsError if ``path`` exists."""
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w") as f:
            f.write(text)
        os.link(tmp, path)
    finally:
        os.unlink(tmp)


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit("usage: optional_jumps.py DATA_DIR OUT_JSON")
    data_dir, out_path = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
    if out_path.exists():
        raise FileExistsError(f"{out_path} exists: this comparison runs once")
    check_clean(REPO, CODE_DEPENDENCIES)
    revision = subprocess.run(["git", "-C", str(REPO), "rev-parse", "HEAD"], capture_output=True, text=True,
                              check=True).stdout.strip()
    history_sha256 = file_sha256(data_dir / "history.json")
    feature_sources = {f: file_sha256(REPO / f) for f in ev.FEATURE_SOURCES}

    rng = np.random.default_rng(BOOTSTRAP_SEED)
    rows_by_key = ev.load(data_dir)
    steps_sha256 = {rows.steps_sha256 for rows in rows_by_key.values()}
    if len(steps_sha256) != 1:
        raise ValueError(f"rows carry {len(steps_sha256)} steps hashes")

    choice_variants = ("+jump gate", "+prev context", "+local/far context")
    binary_variants = ("+jump gate", "+prev context", "+local/far context", "contextBinary")
    parts: list[dict] = []
    report: dict = {
        "definitions": {
            "jumpDist": ev.JUMP_DIST,
            "clusterRadius": ja.CLUSTER_RADIUS,
            "testFraction": ev.TEST_FRACTION,
            "logitL2": ev.LOGIT_L2,
            "logisticL2": lc.LOGISTIC_L2,
            "bootstrap": BOOTSTRAP,
            "seed": BOOTSTRAP_SEED,
            "prevContextFeatures": list(PREV_CONTEXT_FEATURES),
            "localFarContextFeatures": list(LOCAL_FAR_CONTEXT_FEATURES),
            "primaryComparison": "pooled bothLocalAndFar binaryNllChange (+jump gate minus base, nats/move), "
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
            "binary": {v: summarize_binary([part], v, rng) for v in binary_variants},
            "choice": {v: summarize_choice([part], v, rng) for v in choice_variants},
        }
        del rows

    pooled_opt = sum(report["bySize"][k]["optionalJumpClusters"]["moves"] for k in KEYS)
    pooled_touch = sum(report["bySize"][k]["optionalJumpClusters"]["targetClusterTouchesPrev"] for k in KEYS)
    report["pooled"] = {
        "optionalJumpClusters": {
            "moves": pooled_opt,
            "targetClusterTouchesPrev": pooled_touch,
            "targetClusterDisconnected": pooled_opt - pooled_touch,
            "targetClusterTouchesPrevShare": float(pooled_touch / pooled_opt) if pooled_opt else None,
        },
        "binary": {v: summarize_binary(parts, v, rng) for v in binary_variants},
        "choice": {v: summarize_choice(parts, v, rng) for v in choice_variants},
    }
    if file_sha256(data_dir / "history.json") != history_sha256:
        raise RuntimeError("history.json changed during the run")
    publish(out_path, json.dumps(report | {"manifest": manifest}, indent=1) + "\n")

    print("=== Binary optional-jump prediction (pooled bothLocalAndFar) ===", flush=True)
    for v in binary_variants:
        b = report["pooled"]["binary"][v]
        print(
            f"  {v:19s} {b['moves']:6d}m/{b['games']:4d}g ({100 * b['actualJumpRate']:.2f}% jumps)  "
            f"nll {b['binaryNllBase']:.4f}->{b['binaryNllNew']:.4f} "
            f"({b['binaryNllChange']:+.4f} [{b['binaryNllChangeCi95'][0]:+.4f}, {b['binaryNllChangeCi95'][1]:+.4f}])  "
            f"roc {b['rocAucBase']:.4f}->{b['rocAucNew']:.4f} "
            f"({b['rocAucChange']:+.4f} [{b['rocAucChangeCi95'][0]:+.4f}, {b['rocAucChangeCi95'][1]:+.4f}])  "
            f"pr {b['prAucBase']:.4f}->{b['prAucNew']:.4f} "
            f"({b['prAucChange']:+.4f} [{b['prAucChangeCi95'][0]:+.4f}, {b['prAucChangeCi95'][1]:+.4f}])",
            flush=True,
        )
    for v in choice_variants:
        print(f"=== Choice {v} (pooled) ===", flush=True)
        for scope in CHOICE_SCOPES:
            m = report["pooled"]["choice"][v][scope]
            if not m["estimable"]:
                print(f"  {scope:17s} no held-out moves", flush=True)
                continue
            print(
                f"  {scope:17s} {m['moves']:6d}m/{m['games']:4d}g  "
                f"top1 {100 * m['top1Base']:5.2f}->{100 * m['top1New']:5.2f} "
                f"({100 * m['top1Change']:+.2f} [{100 * m['top1ChangeCi95'][0]:+.2f}, {100 * m['top1ChangeCi95'][1]:+.2f}])  "
                f"nll {m['nllChange']:+.4f} [{m['nllChangeCi95'][0]:+.4f}, {m['nllChangeCi95'][1]:+.4f}]",
                flush=True,
            )


if __name__ == "__main__":
    main()
