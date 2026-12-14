"""Held-out test of a complete two-stage (nested) next-move model.

reference/jump-landing-2026-12-14.md found that adding 31 strictly causal
at-(k-1) jump-landing features on top of the 22-feature optional-jump gate
(``+gate + landing``) lowers held-out candidate NLL on ``bothLocalAndFar``
positions by -0.0101 [-0.0111, -0.0090] nats/move and lifts forced-jump top-1
by +1.88 [+1.03, +2.79] points, yet conditional logits fit *only* on jumps
(``jumpOnlyBase`` / ``jumpOnlyLanding``) beat ``+gate + landing`` by another
+1.71 to +1.93 points on conditional within-jump top-1 (one hypothesis is that
the single-stage model's shared base weights are dominated by local stays,
~90% of moves, though the comparison changes both training rows and candidate
sets).

That study only scored ``jumpOnlyBase`` and ``jumpOnlyLanding`` *given* that a
jump occurred, not as a complete next-move probability distribution over all
candidates ``C = L U J`` (local ``L = {c : dist < JUMP_DIST}``, jump
``J = {c : dist >= JUMP_DIST}``). Before fixing a prospective confirmation
design on games finished after 2026-12-14, this exploratory study tests whether
a complete two-stage (hierarchical / nested) model beats both ``base`` and the
best single-stage model (``+gate + landing``) over *all* scorable moves:

- **Stage 2a (within-local conditional logit):** ``localOnlyBase``, fit only on
  training scorable local moves with ``|L| >= 2``, restricted to local
  candidates ``L``, using ``base``'s 103 features (``LOGIT_L2 = 1e-3``).
- **Stage 2b (within-jump conditional logit):** ``jumpOnlyBase`` (103 base
  features) and ``jumpOnlyLanding`` (103 base + 31 jump-landing features), each
  fit only on training scorable jump moves with ``|J| >= 2``, restricted to
  jump candidates ``J`` (``jump_landing.fit_jump_only_logit``).
- **Stage 1 (binary jump gate on ``bothLocalAndFar``):** predicts
  ``p_J = P(y in J | position)`` using strictly out-of-fold inclusive values
  ``I_L = logsumexp_{c in L}(u_L(c))`` and ``I_J = logsumexp_{c in J}(u_J(c))``
  from Stage 2a/2b (computed via ``OOF_FOLDS = 5`` contiguous game blocks
  inside the training split, purging any training game whose ``[start, end]``
  temporally overlaps a validation block's ``[min_start, max_end]``), with or
  without ``optional_jumps.py``'s 22 strictly causal at-(k-1) context features.
- **Full-position log-probability combination:**
  - ``localOnly`` (``|L| >= 1, |J| == 0``): ``log P_L(c | L)`` from Stage 2a.
  - ``forcedJumps`` (``|L| == 0, |J| >= 1``): ``log P_J(c | J)`` from Stage 2b.
  - ``bothLocalAndFar`` (``|L| >= 1, |J| >= 1``):
    ``log(1 - p_J) + log P_L(c | L)`` for ``c in L`` and
    ``log(p_J) + log P_J(c | J)`` for ``c in J``.

Exploratory, not confirmatory: the held-out games (``evaluate.split_games``)
were already scored by earlier next-move studies
(``mentation-eval-2026-12-10.md``, ``jump-area-2026-12-14.md``,
``optional-jumps-2026-12-14.md``, and ``jump-landing-2026-12-14.md``), and
their results motivated this design, so the bootstrap intervals do not account
for how the comparison was chosen. Any gain here selects a candidate
architecture for a frozen confirming test on games finished after 2026-12-14.

Fixed before this comparison was run:
- Rows: every traced Standard move per board size; chronological split
  ``evaluate.split_games`` (latest ``TEST_FRACTION`` of games held out, checked
  with ``evaluate.check_no_overlap``).
- Models compared per board size:
  - Single-stage baselines:
    - ``base``: ``evaluate.logit_features`` (103 columns).
    - ``+jump gate``: ``base`` + 22 jump-gate columns (125 columns).
    - ``+gate + landing``: ``base`` + 22 jump-gate + 31 landing columns (156).
  - Complete two-stage models:
    - ``hybridFullGate``: ``+gate + landing``'s exact binary jump probability
      ``p_J`` on ``bothLocalAndFar``, paired with ``localOnlyBase`` on ``L``
      and ``jumpOnlyLanding`` on ``J`` (isolates pure Stage 2 specialization
      with zero gate difference vs ``+gate + landing``).
    - ``twoStagePureNested``: ``localOnlyBase`` + ``jumpOnlyLanding`` + OOF
      nested-logit gate using only ``(I_L, I_J)`` (2 features + intercept).
    - ``twoStageBase``: ``localOnlyBase`` + ``jumpOnlyBase`` (no landing
      features) + OOF nested-logit gate using ``(I_L, I_J)`` + 22 context cols.
    - ``twoStageLanding``: ``localOnlyBase`` + ``jumpOnlyLanding`` + OOF
      nested-logit gate using ``(I_L, I_J)`` + 22 context cols.
- Primary comparison (fixed in advance, exploratory): change in held-out
  candidate negative log-likelihood (nats/move, ``twoStageLanding`` minus
  ``+gate + landing``) over *all* scorable moves (``allMoves``), pooled over
  the three board sizes, with a 95% interval from 2,000 paired resamples of
  held-out games keyed by ``(size, endedAt)``. An interval entirely below 0 is
  an exploratory gain over the best single-stage model.
- Exact 5-part additive NLL decomposition on ``allMoves``: every scorable row's
  NLL equals the sum of its ``localOnly``, ``forcedJumps``, ``bothLocalAndFar``
  binary gate, ``bothLocalAndFar`` within-local, and ``bothLocalAndFar``
  within-jump contributions (exactly one or two terms nonzero per row; verified
  row-by-row within ``1e-9``), reported with paired 95% CIs.
- Secondary (all with paired game-bootstrap 95% CIs, pooled and per size):
  - Choice metrics (``top1``, ``top3``, ``nll``) across prefix-defined scopes
    (``allMoves``, ``bothLocalAndFar``, ``localOnly``, ``localOnlyMulti``,
    ``forcedJumps``, ``forcedMultiJump``) and outcome-conditioned descriptive
    scopes (``optionalJumps``, ``stayedLocal``, ``stayedLocalMulti``,
    ``optionalMultiJump``) against both ``+gate + landing`` and ``base``.
  - Binary jump-gate metrics on ``bothLocalAndFar`` (``binaryNll``, ``brier``,
    tie-aware ``rocAuc`` and ``prAuc``, plus descriptive mean predicted vs
    actual jump rates) against both ``+gate + landing`` and ``base``.
  - Conditional within-local choice metrics on ``P(c | c in L)`` across
    ``localOnlyMulti`` (prefix-defined) and ``stayedLocalMulti`` (descriptive).
  - Conditional within-jump landing metrics on ``P(c | c in J)`` across
    ``forcedMultiJump`` (prefix-defined) and ``optionalMultiJump``,
    ``optionalSameClusterMultiJump``, ``optionalDiffClusterMultiJump``
    (descriptive).
  - Descriptive Stage 1 gate weights and per-fold OOF overlap purge counts.
  - Empty secondary scopes report ``estimable: False`` with zero counts; empty
    primary scopes (``allMoves`` or ``bothLocalAndFar``), empty local/jump
    training sets, or single-class binary scopes raise loudly.
- Provenance: records the SHA-256 of ``steps.jsonl.gz``, ``history.json``
  (checked before and after the run), and ``evaluate.FEATURE_SOURCES``, the git
  revision (refusing uncommitted changes in ``CODE_DEPENDENCIES``), and split
  counts; game finish-time boundaries sit under ``manifest`` (stripped for any
  committed snapshot). Published whole via ``optional_jumps.publish``
  (per-run temp file + exclusive link, never overwriting).

Usage: .venv/bin/python two_stage_jumps.py DATA_DIR OUT_JSON
"""
from __future__ import annotations

import json
import math
import pathlib
import subprocess
import sys

import numpy as np
from scipy.optimize import minimize
from scipy.special import expit, logsumexp

import evaluate as ev
import jump_area as ja
import jump_landing as jl
import optional_jumps as oj

BOOTSTRAP = 2000
BOOTSTRAP_SEED = 20261227
OOF_FOLDS = 5
GATE_L2 = 1e-3
KEYS = jl.KEYS
REPO = pathlib.Path(__file__).resolve().parents[2]
CODE_DEPENDENCIES = jl.CODE_DEPENDENCIES

INCLUSIVE_FEATURES = (
    "inclusive value: local nest logsumexp(u_L)",
    "inclusive value: jump nest logsumexp(u_J)",
)
FULL_GATE_FEATURES = INCLUSIVE_FEATURES + oj.ALL_CONTEXT_FEATURES

SINGLE_STAGE_VARIANTS = ("base", "+jump gate", "+gate + landing")
TWO_STAGE_VARIANTS = (
    "hybridFullGate",
    "twoStagePureNested",
    "twoStageBase",
    "twoStageLanding",
)
ALL_VARIANTS = SINGLE_STAGE_VARIANTS + TWO_STAGE_VARIANTS

CHOICE_SCOPES = (
    "allMoves",
    "bothLocalAndFar",
    "localOnly",
    "localOnlyMulti",
    "forcedJumps",
    "forcedMultiJump",
    "optionalJumps",
    "stayedLocal",
    "stayedLocalMulti",
    "optionalMultiJump",
)
PRIMARY_CHOICE_SCOPES = ("allMoves", "bothLocalAndFar")
LOCAL_SCOPES = ("localOnlyMulti", "stayedLocalMulti")
LANDING_SCOPES = jl.LANDING_SCOPES


def fit_local_only_logit(rows: ev.Rows, x: np.ndarray, is_jump_cand: np.ndarray,
                         train_mask: np.ndarray) -> np.ndarray:
    """Fit conditional logit over local candidates L on training stays with |L| >= 2."""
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
        if bool(is_jump_cand[a + t]):
            continue
        loc_rel = np.flatnonzero(~is_jump_cand[a:b])
        if len(loc_rel) < 2:
            continue
        t_loc_hits = np.flatnonzero(loc_rel == t)
        if len(t_loc_hits) != 1:
            raise ValueError(f"row {r}: local target {t} not unique in local candidate slice")
        keep_slices.append(a + loc_rel)
        target_offsets.append(int(t_loc_hits[0]))
        lens.append(len(loc_rel))

    if not keep_slices:
        raise ValueError(f"{rows.key}: no training local rows with >= 2 local candidates")

    take = np.concatenate(keep_slices)
    sub_x = x[take].astype(np.float64)
    lens_arr = np.array(lens, dtype=np.int64)
    sub_offsets = np.r_[0, np.cumsum(lens_arr)]
    sub_row_of = np.repeat(np.arange(len(lens_arr)), lens_arr)
    target_pos = sub_offsets[:-1] + np.array(target_offsets, dtype=np.int64)
    w0 = np.zeros(x.shape[1], dtype=np.float64)
    res = minimize(ev.segment_softmax_loss, w0, jac=True, method="L-BFGS-B",
                   args=(sub_x, sub_row_of, sub_offsets, target_pos, sub_x[target_pos].sum(axis=0)))
    if not res.success or not np.all(np.isfinite(res.x)):
        raise RuntimeError(f"local-only logit fit failed: {res.message}")
    return res.x


def build_oof_folds(rows: ev.Rows, train_mask: np.ndarray,
                    n_folds: int = OOF_FOLDS) -> list[tuple[np.ndarray, np.ndarray, int]]:
    """Split training games into contiguous blocks, purging temporal overlaps from each inner fit.

    Returns a list of ``(fit_mask, val_mask, purged_games)`` tuples whose ``val_mask``
    entries partition ``train_mask`` disjointly and exhaustively. A training game outside
    ``val_mask`` is purged from ``fit_mask`` whenever its ``(start, end)`` strictly overlaps
    the validation block's ``(min_start, max_end)``.
    """
    if n_folds < 2:
        raise ValueError(f"n_folds must be >= 2, got {n_folds}")
    if not train_mask.any():
        raise ValueError(f"{rows.key}: empty train_mask")
    if (rows.start[train_mask] > rows.game[train_mask]).any():
        raise ValueError(f"{rows.key}: training row has start > endedAt")

    train_games = np.unique(rows.game[train_mask])
    if len(train_games) < n_folds:
        raise ValueError(f"{rows.key}: need at least {n_folds} training games for OOF, got {len(train_games)}")

    blocks = np.array_split(train_games, n_folds)
    folds: list[tuple[np.ndarray, np.ndarray, int]] = []
    covered = np.zeros(len(rows.k), dtype=bool)
    for f_idx, val_games in enumerate(blocks):
        if len(val_games) == 0:
            raise ValueError(f"{rows.key}: empty OOF fold {f_idx}")
        val_mask = train_mask & np.isin(rows.game, val_games)
        if not val_mask.any():
            raise ValueError(f"{rows.key}: OOF fold {f_idx} has no rows")
        if (covered & val_mask).any():
            raise RuntimeError(f"{rows.key}: OOF fold {f_idx} overlaps an earlier fold")
        covered |= val_mask

        val_min_start = int(rows.start[val_mask].min())
        val_max_end = int(rows.game[val_mask].max())
        other_mask = train_mask & (~val_mask)
        overlaps = other_mask & (rows.game > val_min_start) & (rows.start < val_max_end)
        fit_mask = other_mask & (~overlaps)
        if not fit_mask.any():
            raise ValueError(f"{rows.key}: OOF fold {f_idx} has no non-overlapping inner-fit rows")
        if (fit_mask & (rows.game > val_min_start) & (rows.start < val_max_end)).any():
            raise RuntimeError(f"{rows.key}: OOF fold {f_idx} temporal overlap check failed")
        purged_games = int(len(np.unique(rows.game[overlaps]))) if overlaps.any() else 0
        folds.append((fit_mask, val_mask, purged_games))

    if not np.array_equal(covered, train_mask):
        raise RuntimeError(f"{rows.key}: OOF folds do not partition train_mask")
    return folds


def compute_inclusive_values(rows: ev.Rows, is_jump_cand: np.ndarray,
                             local_scores: np.ndarray, jump_scores: np.ndarray,
                             row_indices: np.ndarray) -> np.ndarray:
    """Compute ``[I_L, I_J]`` = ``[logsumexp(u_L), logsumexp(u_J)]`` on ``bothLocalAndFar`` rows."""
    out = np.empty((len(row_indices), 2), dtype=np.float64)
    offsets = rows.offsets
    for i, r in enumerate(row_indices):
        a, b = int(offsets[r]), int(offsets[r + 1])
        if b <= a:
            raise ValueError(f"row {r}: empty candidate slice")
        far_mask = is_jump_cand[a:b]
        loc_mask = ~far_mask
        if not (loc_mask.any() and far_mask.any()):
            raise ValueError(f"row {r}: inclusive values require both local and jump candidates")
        loc_seg = local_scores[a:b][loc_mask]
        far_seg = jump_scores[a:b][far_mask]
        if not (np.all(np.isfinite(loc_seg)) and np.all(np.isfinite(far_seg))):
            raise ValueError(f"row {r}: non-finite candidate score in inclusive value")
        out[i, 0] = float(logsumexp(loc_seg))
        out[i, 1] = float(logsumexp(far_seg))
    return out


def fit_gate_logistic(x: np.ndarray, y: np.ndarray,
                      l2: float = GATE_L2) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Overflow-safe standardized L2 binary logistic regression for the Stage 1 jump gate."""
    x_arr = np.asarray(x, dtype=np.float64)
    y_arr = np.asarray(y, dtype=np.float64)
    if x_arr.ndim != 2 or len(x_arr) != len(y_arr) or len(y_arr) == 0:
        raise ValueError(f"invalid gate design shape x={x_arr.shape}, y={y_arr.shape}")
    if not (np.all(np.isfinite(x_arr)) and np.all(np.isfinite(y_arr))):
        raise ValueError("non-finite values in Stage 1 gate fit")
    if not np.all((y_arr == 0.0) | (y_arr == 1.0)):
        raise ValueError("Stage 1 gate labels must be binary {0, 1}")
    pos = float(y_arr.sum())
    if pos <= 0.0 or pos >= float(len(y_arr)):
        raise ValueError(f"Stage 1 gate training set is single-class (pos={pos}, n={len(y_arr)})")

    mu = x_arr.mean(axis=0)
    sd = x_arr.std(axis=0)
    sd[sd == 0.0] = 1.0
    xs = np.c_[np.ones(len(x_arr), dtype=np.float64), (x_arr - mu) / sd]

    def loss(w: np.ndarray) -> tuple[float, np.ndarray]:
        z = xs @ w
        p = expit(z)
        ll = float(np.mean(np.logaddexp(0.0, z) - y_arr * z))
        reg = l2 * float(w[1:] @ w[1:])
        grad = xs.T @ (p - y_arr) / len(y_arr) + 2.0 * l2 * np.r_[0.0, w[1:]]
        return ll + reg, grad

    res = minimize(loss, np.zeros(xs.shape[1], dtype=np.float64), jac=True, method="L-BFGS-B")
    if not res.success or not np.all(np.isfinite(res.x)):
        raise RuntimeError(f"Stage 1 gate logistic fit failed: {res.message}")
    return res.x, mu, sd


def extract_joint_gate_log_probs(scores: np.ndarray, rows: ev.Rows, is_jump_cand: np.ndarray,
                                 both_rows: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Extract exact ``(log p_J, log(1 - p_J))`` per row from a single-stage model on ``both_rows``."""
    n_rows = len(rows.k)
    gate_log_p = np.full(n_rows, np.nan, dtype=np.float64)
    gate_log_1mp = np.full(n_rows, np.nan, dtype=np.float64)
    offsets = rows.offsets
    for r in both_rows:
        a, b = int(offsets[r]), int(offsets[r + 1])
        seg = scores[a:b]
        if not np.all(np.isfinite(seg)):
            raise ValueError(f"row {r}: non-finite joint score")
        far_mask = is_jump_cand[a:b]
        loc_mask = ~far_mask
        if not (loc_mask.any() and far_mask.any()):
            raise ValueError(f"row {r}: expected both local and far candidates")
        log_z = float(logsumexp(seg))
        gate_log_p[r] = float(logsumexp(seg[far_mask])) - log_z
        gate_log_1mp[r] = float(logsumexp(seg[loc_mask])) - log_z
    return gate_log_p, gate_log_1mp


def combine_two_stage_log_probs(rows: ev.Rows, is_jump_cand: np.ndarray,
                                local_scores: np.ndarray, jump_scores: np.ndarray,
                                gate_log_p: np.ndarray, gate_log_1mp: np.ndarray,
                                sel: np.ndarray) -> np.ndarray:
    """Combine Stage 1 gate and Stage 2 local/jump scores into normalized candidate log-probs.

    Only candidates belonging to rows in ``sel`` are populated; all other entries stay NaN
    so unused scores can never silently leak into downstream evaluation.
    """
    log_probs = np.full(len(is_jump_cand), np.nan, dtype=np.float64)
    offsets = rows.offsets
    for r in sel:
        a, b = int(offsets[r]), int(offsets[r + 1])
        if b <= a:
            raise ValueError(f"row {r}: empty candidate slice")
        far_mask = is_jump_cand[a:b]
        loc_mask = ~far_mask
        has_l = bool(loc_mask.any())
        has_j = bool(far_mask.any())
        seg_out = np.empty(b - a, dtype=np.float64)

        if has_l and not has_j:
            loc_seg = local_scores[a:b]
            if not np.all(np.isfinite(loc_seg)):
                raise ValueError(f"row {r}: non-finite local score on localOnly row")
            seg_out[:] = loc_seg - float(logsumexp(loc_seg))
        elif has_j and not has_l:
            far_seg = jump_scores[a:b]
            if not np.all(np.isfinite(far_seg)):
                raise ValueError(f"row {r}: non-finite jump score on forcedJump row")
            seg_out[:] = far_seg - float(logsumexp(far_seg))
        elif has_l and has_j:
            loc_seg = local_scores[a:b][loc_mask]
            far_seg = jump_scores[a:b][far_mask]
            if not (np.all(np.isfinite(loc_seg)) and np.all(np.isfinite(far_seg))):
                raise ValueError(f"row {r}: non-finite Stage 2 score on bothLocalAndFar row")
            lp = float(gate_log_p[r])
            l1mp = float(gate_log_1mp[r])
            if not (math.isfinite(lp) and math.isfinite(l1mp)):
                raise ValueError(f"row {r}: non-finite Stage 1 gate log-prob")
            if abs(float(np.logaddexp(lp, l1mp))) > 1e-9:
                raise ValueError(f"row {r}: unnormalized Stage 1 gate (logaddexp={float(np.logaddexp(lp, l1mp))})")
            seg_out[loc_mask] = l1mp + (loc_seg - float(logsumexp(loc_seg)))
            seg_out[far_mask] = lp + (far_seg - float(logsumexp(far_seg)))
        else:
            raise ValueError(f"row {r}: candidate slice has neither local nor jump candidates")

        norm_err = abs(float(logsumexp(seg_out)))
        if norm_err > 1e-9:
            raise RuntimeError(f"row {r}: combined two-stage distribution not normalized (err={norm_err})")
        log_probs[a:b] = seg_out
    return log_probs


def score_full_and_decomp(scores: np.ndarray, rows: ev.Rows, is_jump_cand: np.ndarray,
                          sel: np.ndarray, actual_jump: np.ndarray) -> dict[str, np.ndarray]:
    """Score any full-position model with exact 5-part ``allMoves`` and 3-part ``bothLocalAndFar`` NLL splits."""
    n = len(sel)
    ranks = ev.rank_of_target(scores, rows, sel)
    cand_nll = np.empty(n, dtype=np.float64)

    # Exact 5-part additive NLL decomposition over allMoves (sums to cand_nll on every row).
    loc_only_c = np.zeros(n, dtype=np.float64)
    forced_jmp_c = np.zeros(n, dtype=np.float64)
    both_bin_c = np.zeros(n, dtype=np.float64)
    both_loc_c = np.zeros(n, dtype=np.float64)
    both_jmp_c = np.zeros(n, dtype=np.float64)

    # bothLocalAndFar-specific metrics (NaN outside bothLocalAndFar).
    p_jump = np.full(n, np.nan, dtype=np.float64)
    brier = np.full(n, np.nan, dtype=np.float64)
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
        raw_nll = -(float(seg[t]) - log_z)
        if raw_nll < -1e-9:
            raise RuntimeError(f"row {r}: negative candidate NLL ({raw_nll})")
        nll_val = max(0.0, raw_nll)
        cand_nll[out_i] = nll_val

        far_mask = is_jump_cand[a:b]
        loc_mask = ~far_mask
        has_l = bool(loc_mask.any())
        has_j = bool(far_mask.any())
        if bool(far_mask[t]) != bool(actual_jump[out_i]):
            raise ValueError(f"row {r}: target jump flag disagrees with actual_jump")

        if has_l and not has_j:
            loc_only_c[out_i] = nll_val
        elif has_j and not has_l:
            forced_jmp_c[out_i] = nll_val
        elif has_l and has_j:
            log_z_loc = float(logsumexp(seg[loc_mask]))
            log_z_far = float(logsumexp(seg[far_mask]))
            log_p = log_z_far - log_z
            log_1mp = log_z_loc - log_z
            if log_p > 1e-9 or log_1mp > 1e-9:
                raise RuntimeError(f"row {r}: positive log jump/stay probability ({log_p}, {log_1mp})")
            p = float(np.exp(min(0.0, log_p)))
            y = 1.0 if actual_jump[out_i] else 0.0
            if actual_jump[out_i]:
                bin_raw = -log_p
                loc_raw = 0.0
                jmp_raw = -(float(seg[t]) - log_z_far)
            else:
                bin_raw = -log_1mp
                loc_raw = -(float(seg[t]) - log_z_loc)
                jmp_raw = 0.0
            if min(bin_raw, loc_raw, jmp_raw) < -1e-9:
                raise RuntimeError(f"row {r}: negative NLL component ({bin_raw}, {loc_raw}, {jmp_raw})")
            bin_v = max(0.0, bin_raw)
            loc_v = max(0.0, loc_raw)
            jmp_v = max(0.0, jmp_raw)
            if not math.isclose(bin_v + loc_v + jmp_v, nll_val, rel_tol=1e-9, abs_tol=1e-9):
                raise RuntimeError(
                    f"row {r}: bothLocalAndFar NLL mismatch ({bin_v + loc_v + jmp_v} vs {nll_val})"
                )
            both_bin_c[out_i] = bin_v
            both_loc_c[out_i] = loc_v
            both_jmp_c[out_i] = jmp_v
            p_jump[out_i] = p
            brier[out_i] = (p - y) ** 2
            binary_nll[out_i] = bin_v
            within_local_contrib[out_i] = loc_v
            within_jump_contrib[out_i] = jmp_v
        else:
            raise ValueError(f"row {r}: candidate slice has neither local nor jump candidates")

        total_5 = (
            loc_only_c[out_i] + forced_jmp_c[out_i]
            + both_bin_c[out_i] + both_loc_c[out_i] + both_jmp_c[out_i]
        )
        if not math.isclose(total_5, nll_val, rel_tol=1e-9, abs_tol=1e-9):
            raise RuntimeError(f"row {r}: 5-part NLL mismatch ({total_5} vs {nll_val})")

    return {
        "top1": ranks == 1,
        "top3": (ranks >= 1) & (ranks <= 3),
        "nll": cand_nll,
        "localOnlyNllContrib": loc_only_c,
        "forcedJumpNllContrib": forced_jmp_c,
        "bothBinaryNllContrib": both_bin_c,
        "bothWithinLocalNllContrib": both_loc_c,
        "bothWithinJumpNllContrib": both_jmp_c,
        "pJump": p_jump,
        "brier": brier,
        "binaryNll": binary_nll,
        "withinLocalNllContrib": within_local_contrib,
        "withinJumpNllContrib": within_jump_contrib,
    }


def score_within_local(scores: np.ndarray, rows: ev.Rows, is_jump_cand: np.ndarray,
                       sel: np.ndarray) -> dict[str, np.ndarray]:
    """Score conditional local choice P(c | c in L) on selected local rows (reads only local scores)."""
    n = len(sel)
    top1 = np.zeros(n, dtype=bool)
    top3 = np.zeros(n, dtype=bool)
    nll = np.empty(n, dtype=np.float64)
    n_loc = np.empty(n, dtype=np.int32)

    for out_i, r in enumerate(sel):
        t = int(rows.target[r])
        if t < 0:
            raise ValueError(f"row {r} is not scorable (target={t})")
        a, b = int(rows.offsets[r]), int(rows.offsets[r + 1])
        loc_rel = np.flatnonzero(~is_jump_cand[a:b])
        if len(loc_rel) == 0:
            raise ValueError(f"row {r}: no local candidates")
        t_loc_hits = np.flatnonzero(loc_rel == t)
        if len(t_loc_hits) != 1:
            raise ValueError(f"row {r}: actual move {t} is not a local candidate")
        t_loc = int(t_loc_hits[0])
        seg_loc = scores[a + loc_rel]
        if not np.all(np.isfinite(seg_loc)):
            raise ValueError(f"row {r}: non-finite local candidate score")

        rank = int((seg_loc >= seg_loc[t_loc]).sum())
        log_z_loc = float(logsumexp(seg_loc))
        raw_nll = -(float(seg_loc[t_loc]) - log_z_loc)
        if raw_nll < -1e-9:
            raise RuntimeError(f"row {r}: negative within-local NLL ({raw_nll})")
        top1[out_i] = rank == 1
        top3[out_i] = 1 <= rank <= 3
        nll[out_i] = max(0.0, raw_nll)
        n_loc[out_i] = len(loc_rel)

    return {
        "top1": top1,
        "top3": top3,
        "nll": nll,
        "nLocalCands": n_loc,
    }


def build_scopes(has_local: np.ndarray, has_far: np.ndarray, local_count: np.ndarray,
                 far_count: np.ndarray, actual_jump: np.ndarray,
                 target_touches_prev: np.ndarray) -> dict[str, np.ndarray]:
    """Prefix-defined and outcome-conditioned boolean masks over selected scorable rows."""
    scopes = jl.build_scopes(has_local, has_far, far_count, actual_jump, target_touches_prev)
    multi_loc = local_count >= 2
    return scopes | {
        "localOnlyMulti": scopes["localOnly"] & multi_loc,
        "stayedLocalMulti": scopes["stayedLocal"] & multi_loc,
    }


def _summarize_section_pair(parts: list[dict], section: str, scope: str, baseline: str, variant: str,
                            metric_keys: tuple[str, ...], rng: np.random.Generator,
                            bootstrap: int, require_nonempty: bool) -> dict:
    """Pool metrics over ``parts`` and compute paired game-bootstrap 95% CIs for (variant - baseline)."""
    base_vals: dict[str, list[np.ndarray]] = {m: [] for m in metric_keys}
    new_vals: dict[str, list[np.ndarray]] = {m: [] for m in metric_keys}
    diffs_by_game: dict[str, dict[tuple[str, int], list[float]]] = {m: {} for m in metric_keys}
    cand_counts: list[np.ndarray] = []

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
            cand_counts.append(bm["nJumpCands"][row_sel].astype(np.float64))
        elif section == "withinLocal":
            idx_map = part["localIndex"][sel]
            if (idx_map < 0).any():
                raise ValueError(f"{key}/{scope}: jump row in withinLocal scope")
            row_sel = idx_map
            cand_counts.append(bm["nLocalCands"][row_sel].astype(np.float64))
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
    if cand_counts:
        count_key = "meanJumpCandidates" if section == "landing" else "meanLocalCandidates"
        out[count_key] = float(np.concatenate(cand_counts).mean())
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
    """Compare full next-move choice of ``variant`` vs ``baseline`` across all choice scopes."""
    out: dict = {}
    for scope in CHOICE_SCOPES:
        if scope == "allMoves":
            metrics = (
                "top1", "top3", "nll",
                "localOnlyNllContrib", "forcedJumpNllContrib",
                "bothBinaryNllContrib", "bothWithinLocalNllContrib", "bothWithinJumpNllContrib",
            )
        elif scope == "bothLocalAndFar":
            metrics = ("top1", "top3", "nll", "binaryNll", "withinLocalNllContrib", "withinJumpNllContrib")
        else:
            metrics = ("top1", "top3", "nll")
        out[scope] = _summarize_section_pair(
            parts, "choice", scope, baseline, variant, metrics, rng, bootstrap,
            require_nonempty=(scope in PRIMARY_CHOICE_SCOPES),
        )
    return out


def summarize_binary_vs(parts: list[dict], baseline: str, variant: str, rng: np.random.Generator,
                        bootstrap: int = BOOTSTRAP) -> dict:
    """Compare binary optional-jump prediction of ``variant`` vs ``baseline`` on ``bothLocalAndFar``."""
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
        bm = part["choice"][baseline]
        nm = part["choice"][variant]
        pb, pn = bm["pJump"][sel], nm["pJump"][sel]
        nb, nn = bm["binaryNll"][sel], nm["binaryNll"][sel]
        brb, brn = bm["brier"][sel], nm["brier"][sel]
        if not (np.all(np.isfinite(pb)) and np.all(np.isfinite(pn))
                and np.all(np.isfinite(nb)) and np.all(np.isfinite(nn))):
            raise ValueError(f"{key}/{variant}: non-finite binary jump metric")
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
        raise ValueError(f"{variant} vs {baseline} on bothLocalAndFar: no held-out moves")
    pb_a, pn_a = np.concatenate(p_base_l), np.concatenate(p_new_l)
    y_a = np.concatenate(y_l)
    nb_a, nn_a = np.concatenate(nll_b_l), np.concatenate(nll_n_l)
    brb_a, brn_a = np.concatenate(br_b_l), np.concatenate(br_n_l)
    auc_block = oj.paired_auc_bootstrap(pb_a, pn_a, y_a, game_keys, rng, bootstrap)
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
        "binaryNllChangeCi95": oj.paired_mean_ci(d_nll, rng, bootstrap),
        "brierBase": float(brb_a.mean()),
        "brierNew": float(brn_a.mean()),
        "brierChange": float(brn_a.mean() - brb_a.mean()),
        "brierChangeCi95": oj.paired_mean_ci(d_br, rng, bootstrap),
    } | auc_block


def summarize_within_local_vs(parts: list[dict], baseline: str, variant: str,
                              rng: np.random.Generator, bootstrap: int = BOOTSTRAP) -> dict:
    """Compare conditional local choice P(c | c in L) of ``variant`` vs ``baseline``."""
    metrics = ("top1", "top3", "nll")
    return {
        scope: _summarize_section_pair(
            parts, "withinLocal", scope, baseline, variant, metrics, rng, bootstrap, require_nonempty=False,
        )
        for scope in LOCAL_SCOPES
    }


def summarize_landing_vs(parts: list[dict], baseline: str, variant: str,
                         rng: np.random.Generator, bootstrap: int = BOOTSTRAP) -> dict:
    """Compare conditional jump landing P(c | c in J) of ``variant`` vs ``baseline``."""
    metrics = ("top1", "clusterTop1", "top3", "nll")
    return {
        scope: _summarize_section_pair(
            parts, "landing", scope, baseline, variant, metrics, rng, bootstrap, require_nonempty=False,
        )
        for scope in LANDING_SCOPES
    }


def _gate_weights_dict(model: tuple[np.ndarray, np.ndarray, np.ndarray],
                       names: tuple[str, ...]) -> dict:
    w, mu, sd = model
    return {
        "intercept": float(w[0]),
        "standardizedWeights": {fn: float(val) for fn, val in zip(names, w[1:])},
        "featureMean": {fn: float(val) for fn, val in zip(names, mu)},
        "featureStd": {fn: float(val) for fn, val in zip(names, sd)},
    }


def _oof_inclusive_values(
    rows: ev.Rows,
    base_x: np.ndarray,
    jump_landing_x: np.ndarray,
    is_jump_cand: np.ndarray,
    train_both_mask: np.ndarray,
    folds: list[tuple[np.ndarray, np.ndarray, int]],
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Compute strictly out-of-fold ``[I_L, I_J]`` for ``base`` and ``landing`` jump models on ``train_both_mask``."""
    train_both_rows = np.flatnonzero(train_both_mask)
    if len(train_both_rows) == 0:
        raise ValueError(f"{rows.key}: no training bothLocalAndFar scorable rows")
    row_to_pos = np.full(len(rows.k), -1, dtype=np.int64)
    row_to_pos[train_both_rows] = np.arange(len(train_both_rows), dtype=np.int64)

    inc_base = np.full((len(train_both_rows), 2), np.nan, dtype=np.float64)
    inc_landing = np.full((len(train_both_rows), 2), np.nan, dtype=np.float64)
    loc_mask_c = ~is_jump_cand

    for fit_mask, val_mask, _ in folds:
        val_both_rows = np.flatnonzero(val_mask & train_both_mask)
        if len(val_both_rows) == 0:
            continue
        w_loc_f = fit_local_only_logit(rows, base_x, is_jump_cand, fit_mask)
        w_jmp_base_f = jl.fit_jump_only_logit(rows, base_x, is_jump_cand, fit_mask)
        w_jmp_land_f = jl.fit_jump_only_logit(rows, jump_landing_x, is_jump_cand, fit_mask)

        loc_scores_f = np.full(len(is_jump_cand), np.nan, dtype=np.float64)
        jmp_base_scores_f = np.full(len(is_jump_cand), np.nan, dtype=np.float64)
        jmp_land_scores_f = np.full(len(is_jump_cand), np.nan, dtype=np.float64)

        val_cands = np.concatenate([
            np.arange(int(rows.offsets[r]), int(rows.offsets[r + 1])) for r in val_both_rows
        ])
        val_loc = val_cands[loc_mask_c[val_cands]]
        val_jmp = val_cands[is_jump_cand[val_cands]]
        loc_scores_f[val_loc] = base_x[val_loc].astype(np.float64) @ w_loc_f
        jmp_base_scores_f[val_jmp] = base_x[val_jmp].astype(np.float64) @ w_jmp_base_f
        jmp_land_scores_f[val_jmp] = jump_landing_x[val_jmp].astype(np.float64) @ w_jmp_land_f

        pos = row_to_pos[val_both_rows]
        inc_base[pos] = compute_inclusive_values(rows, is_jump_cand, loc_scores_f, jmp_base_scores_f, val_both_rows)
        inc_landing[pos] = compute_inclusive_values(rows, is_jump_cand, loc_scores_f, jmp_land_scores_f, val_both_rows)

    if not (np.all(np.isfinite(inc_base)) and np.all(np.isfinite(inc_landing))):
        raise RuntimeError(f"{rows.key}: unfilled OOF inclusive values on training bothLocalAndFar rows")
    return train_both_rows, inc_base, inc_landing


def evaluate_size(rows: ev.Rows) -> tuple[dict, dict, dict]:
    """Fit single-stage and two-stage models on one board size and score held-out rows."""
    test = ev.split_games(rows)
    base_x, _, _, row_of = ev.logit_features(rows)
    prev_ctx, local_far_ctx, has_local, has_far, is_jump_cand_ctx = oj.build_context_features(rows)
    all_ctx = np.hstack([prev_ctx, local_far_ctx])
    gate_all = oj.build_jump_gate_matrix(all_ctx, row_of, is_jump_cand_ctx)

    lf = jl.build_jump_landing_features(rows)
    if not np.array_equal(lf["is_jump_cand"], is_jump_cand_ctx):
        raise RuntimeError(f"{rows.key}: jump candidate mask mismatch between optional_jumps and jump_landing")
    is_jump_cand = lf["is_jump_cand"]
    loc_mask_c = ~is_jump_cand
    cand_cluster = lf["cand_cluster"]
    cand_touches_prev = lf["cand_touches_prev"]
    far_count = lf["far_count"]
    local_count = np.diff(rows.offsets).astype(np.int32) - far_count
    if (local_count < 0).any():
        raise RuntimeError(f"{rows.key}: negative local candidate count")

    width = ev.WIDTHS[rows.key]
    dx = np.abs(rows.index % width - rows.prev_index % width)
    dy = np.abs(rows.index // width - rows.prev_index // width)
    actual_jump_all = np.maximum(dx, dy) >= ev.JUMP_DIST

    train_mask = ~test
    test_rows = np.flatnonzero(test & (rows.target >= 0))
    if len(test_rows) == 0:
        raise ValueError(f"{rows.key}: no held-out scorable rows")
    actual_jump_test = actual_jump_all[test_rows]
    target_pos_test = rows.offsets[test_rows] + rows.target[test_rows]
    target_touches_prev_test = cand_touches_prev[target_pos_test]
    scopes = build_scopes(
        has_local[test_rows], has_far[test_rows], local_count[test_rows], far_count[test_rows],
        actual_jump_test, target_touches_prev_test,
    )

    jump_test_rows = test_rows[actual_jump_test]
    landing_index = np.full(len(test_rows), -1, dtype=np.int64)
    landing_index[actual_jump_test] = np.arange(len(jump_test_rows), dtype=np.int64)

    local_test_mask = ~actual_jump_test
    local_test_rows = test_rows[local_test_mask]
    local_index = np.full(len(test_rows), -1, dtype=np.int64)
    local_index[local_test_mask] = np.arange(len(local_test_rows), dtype=np.int64)

    choice_metrics: dict[str, dict[str, np.ndarray]] = {}
    within_local_metrics: dict[str, dict[str, np.ndarray]] = {}
    landing_metrics: dict[str, dict[str, np.ndarray]] = {}

    landing_blocks = (lf["payoff_x"], lf["frontier_x"], lf["trajectory_x"])
    jump_landing_x = np.hstack((base_x,) + landing_blocks)

    # 1. Single-stage baselines: base, +jump gate, +gate + landing.
    full_single_scores: np.ndarray | None = None
    single_specs: list[tuple[str, tuple[np.ndarray, ...]]] = [
        ("base", (base_x,)),
        ("+jump gate", (base_x, gate_all)),
        ("+gate + landing", (base_x, gate_all) + landing_blocks),
    ]
    for name, blocks in single_specs:
        xv = blocks[0] if len(blocks) == 1 else np.hstack(blocks)
        w = ev.fit_logit(rows, xv, row_of, train_mask)
        scores = xv.astype(np.float64) @ w
        choice_metrics[name] = score_full_and_decomp(scores, rows, is_jump_cand, test_rows, actual_jump_test)
        within_local_metrics[name] = score_within_local(scores, rows, is_jump_cand, local_test_rows)
        landing_metrics[name] = jl.score_within_jump(scores, rows, is_jump_cand, cand_cluster, jump_test_rows)
        if name == "+gate + landing":
            full_single_scores = scores
        else:
            del scores
        if len(blocks) > 1:
            del xv
    if full_single_scores is None:
        raise RuntimeError("missing +gate + landing scores")

    # 2. Full-training Stage 2 component models (fit once on all training rows).
    w_loc_full = fit_local_only_logit(rows, base_x, is_jump_cand, train_mask)
    w_jmp_base_full = jl.fit_jump_only_logit(rows, base_x, is_jump_cand, train_mask)
    w_jmp_land_full = jl.fit_jump_only_logit(rows, jump_landing_x, is_jump_cand, train_mask)

    local_scores_full = np.full(len(is_jump_cand), np.nan, dtype=np.float64)
    local_scores_full[loc_mask_c] = base_x[loc_mask_c].astype(np.float64) @ w_loc_full
    jump_base_scores_full = np.full(len(is_jump_cand), np.nan, dtype=np.float64)
    jump_base_scores_full[is_jump_cand] = base_x[is_jump_cand].astype(np.float64) @ w_jmp_base_full
    jump_land_scores_full = np.full(len(is_jump_cand), np.nan, dtype=np.float64)
    jump_land_scores_full[is_jump_cand] = jump_landing_x[is_jump_cand].astype(np.float64) @ w_jmp_land_full

    # 3. Strictly out-of-fold inclusive values on training bothLocalAndFar rows for Stage 1 gates.
    folds = build_oof_folds(rows, train_mask, OOF_FOLDS)
    train_both_mask = train_mask & (rows.target >= 0) & has_local & has_far
    train_both_rows, oof_inc_base, oof_inc_land = _oof_inclusive_values(
        rows, base_x, jump_landing_x, is_jump_cand, train_both_mask, folds,
    )
    train_both_target_pos = rows.offsets[train_both_rows] + rows.target[train_both_rows]
    if not np.array_equal(is_jump_cand[train_both_target_pos], actual_jump_all[train_both_rows]):
        raise ValueError(f"{rows.key}: training target jump flag disagrees with actual_jump")
    y_train_both = actual_jump_all[train_both_rows].astype(np.float64)
    ctx_train_both = all_ctx[train_both_rows]

    gate_pure_nested = fit_gate_logistic(oof_inc_land, y_train_both)
    gate_two_stage_base = fit_gate_logistic(np.hstack([oof_inc_base, ctx_train_both]), y_train_both)
    gate_two_stage_land = fit_gate_logistic(np.hstack([oof_inc_land, ctx_train_both]), y_train_both)

    # 4. Predict Stage 1 gates on held-out bothLocalAndFar rows using full-training Stage 2 scores.
    test_both_rows = test_rows[scopes["bothLocalAndFar"]]
    if len(test_both_rows) == 0:
        raise ValueError(f"{rows.key}: no held-out bothLocalAndFar scorable rows")
    test_inc_base = compute_inclusive_values(
        rows, is_jump_cand, local_scores_full, jump_base_scores_full, test_both_rows,
    )
    test_inc_land = compute_inclusive_values(
        rows, is_jump_cand, local_scores_full, jump_land_scores_full, test_both_rows,
    )
    ctx_test_both = all_ctx[test_both_rows]

    def _gate_arrays(model: tuple[np.ndarray, np.ndarray, np.ndarray],
                     x_test: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        _, lp, l1mp = oj.predict_logistic_logspace(model, x_test)
        glp = np.full(len(rows.k), np.nan, dtype=np.float64)
        gl1mp = np.full(len(rows.k), np.nan, dtype=np.float64)
        glp[test_both_rows] = lp
        gl1mp[test_both_rows] = l1mp
        return glp, gl1mp

    hybrid_glp, hybrid_gl1mp = extract_joint_gate_log_probs(
        full_single_scores, rows, is_jump_cand, test_both_rows,
    )
    del full_single_scores

    pure_glp, pure_gl1mp = _gate_arrays(gate_pure_nested, test_inc_land)
    ts_base_glp, ts_base_gl1mp = _gate_arrays(
        gate_two_stage_base, np.hstack([test_inc_base, ctx_test_both]),
    )
    ts_land_glp, ts_land_gl1mp = _gate_arrays(
        gate_two_stage_land, np.hstack([test_inc_land, ctx_test_both]),
    )

    two_stage_specs: list[tuple[str, np.ndarray, np.ndarray, np.ndarray, np.ndarray]] = [
        ("hybridFullGate", local_scores_full, jump_land_scores_full, hybrid_glp, hybrid_gl1mp),
        ("twoStagePureNested", local_scores_full, jump_land_scores_full, pure_glp, pure_gl1mp),
        ("twoStageBase", local_scores_full, jump_base_scores_full, ts_base_glp, ts_base_gl1mp),
        ("twoStageLanding", local_scores_full, jump_land_scores_full, ts_land_glp, ts_land_gl1mp),
    ]
    for name, l_sc, j_sc, glp, gl1mp in two_stage_specs:
        comb_log_p = combine_two_stage_log_probs(rows, is_jump_cand, l_sc, j_sc, glp, gl1mp, test_rows)
        choice_metrics[name] = score_full_and_decomp(comb_log_p, rows, is_jump_cand, test_rows, actual_jump_test)
        within_local_metrics[name] = score_within_local(comb_log_p, rows, is_jump_cand, local_test_rows)
        landing_metrics[name] = jl.score_within_jump(comb_log_p, rows, is_jump_cand, cand_cluster, jump_test_rows)
        del comb_log_p

    del jump_landing_x

    train_local_multi = train_mask & (rows.target >= 0) & (~actual_jump_all) & (local_count >= 2)
    train_jump_multi = train_mask & (rows.target >= 0) & actual_jump_all & (far_count >= 2)
    part = {
        "key": rows.key,
        "games": rows.game[test_rows],
        "actualJump": actual_jump_test,
        "scopes": scopes,
        "localIndex": local_index,
        "landingIndex": landing_index,
        "choice": choice_metrics,
        "withinLocal": within_local_metrics,
        "landing": landing_metrics,
    }
    meta = {
        "trainGames": int(len(np.unique(rows.game[train_mask]))),
        "testGames": int(len(np.unique(rows.game[test]))),
        "trainScorableMoves": int((train_mask & (rows.target >= 0)).sum()),
        "trainBothLocalAndFar": int(len(train_both_rows)),
        "trainMultiLocalMoves": int(train_local_multi.sum()),
        "trainMultiJumpMoves": int(train_jump_multi.sum()),
        "oofFolds": OOF_FOLDS,
        "oofPurgedGamesByFold": [purged for _, _, purged in folds],
        "testScorableMoves": int(len(test_rows)),
        "testBothLocalAndFar": int(scopes["bothLocalAndFar"].sum()),
        "testLocalOnly": int(scopes["localOnly"].sum()),
        "testForcedJumps": int(scopes["forcedJumps"].sum()),
        "testOptionalJumps": int(scopes["optionalJumps"].sum()),
        "gateWeights": {
            "twoStagePureNested": _gate_weights_dict(gate_pure_nested, INCLUSIVE_FEATURES),
            "twoStageBase": _gate_weights_dict(gate_two_stage_base, FULL_GATE_FEATURES),
            "twoStageLanding": _gate_weights_dict(gate_two_stage_land, FULL_GATE_FEATURES),
        },
    }
    boundary = {
        "lastTrainingGameEndedAt": int(rows.game[train_mask].max()),
        "firstHeldOutGameEndedAt": int(rows.game[test].min()),
    }
    return part, meta, boundary


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit("usage: two_stage_jumps.py DATA_DIR OUT_JSON")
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
            "sweepLag": jl.SWEEP_LAG,
            "longMemoryMoves": jl.LONG_MEMORY_MOVES,
            "testFraction": ev.TEST_FRACTION,
            "logitL2": ev.LOGIT_L2,
            "gateL2": GATE_L2,
            "oofFolds": OOF_FOLDS,
            "bootstrap": BOOTSTRAP,
            "seed": BOOTSTRAP_SEED,
            "inclusiveFeatures": list(INCLUSIVE_FEATURES),
            "contextFeatures": list(oj.ALL_CONTEXT_FEATURES),
            "landingFeatures": list(jl.ALL_LANDING_FEATURES),
            "primaryComparison": (
                "pooled allMoves candidate nllChange (twoStageLanding minus +gate + landing, nats/move), "
                "95% game-bootstrap CI < 0; exploratory (reused held-out games)"
            ),
        },
        "inputs": {
            "stepsSha256": steps_sha256.pop(),
            "historySha256": history_sha256,
            "featureSources": feature_sources,
            "revision": revision,
        },
        "bySize": {},
        "pooled": {},
    }
    manifest: dict = {}
    vs_base_variants = ("+jump gate", "+gate + landing") + TWO_STAGE_VARIANTS

    for key in KEYS:
        rows = rows_by_key.pop(key)
        part, meta, manifest[key] = evaluate_size(rows)
        parts.append(part)
        report["bySize"][key] = meta | {
            "choiceVsSingleFull": {v: summarize_choice_vs([part], "+gate + landing", v, rng) for v in TWO_STAGE_VARIANTS},
            "choiceVsBase": {v: summarize_choice_vs([part], "base", v, rng) for v in vs_base_variants},
            "choiceTwoStageVsHybrid": summarize_choice_vs([part], "hybridFullGate", "twoStageLanding", rng),
            "binaryVsSingleFull": {v: summarize_binary_vs([part], "+gate + landing", v, rng) for v in TWO_STAGE_VARIANTS},
            "binaryVsBase": {v: summarize_binary_vs([part], "base", v, rng) for v in vs_base_variants},
            "binaryTwoStageVsHybrid": summarize_binary_vs([part], "hybridFullGate", "twoStageLanding", rng),
            "withinLocalVsSingleFull": {v: summarize_within_local_vs([part], "+gate + landing", v, rng) for v in TWO_STAGE_VARIANTS},
            "withinLocalVsBase": {v: summarize_within_local_vs([part], "base", v, rng) for v in vs_base_variants},
            "landingVsSingleFull": {v: summarize_landing_vs([part], "+gate + landing", v, rng) for v in TWO_STAGE_VARIANTS},
            "landingVsBase": {v: summarize_landing_vs([part], "base", v, rng) for v in vs_base_variants},
        }
        del rows

    report["pooled"] = {
        "choiceVsSingleFull": {v: summarize_choice_vs(parts, "+gate + landing", v, rng) for v in TWO_STAGE_VARIANTS},
        "choiceVsBase": {v: summarize_choice_vs(parts, "base", v, rng) for v in vs_base_variants},
        "choiceTwoStageVsHybrid": summarize_choice_vs(parts, "hybridFullGate", "twoStageLanding", rng),
        "binaryVsSingleFull": {v: summarize_binary_vs(parts, "+gate + landing", v, rng) for v in TWO_STAGE_VARIANTS},
        "binaryVsBase": {v: summarize_binary_vs(parts, "base", v, rng) for v in vs_base_variants},
        "binaryTwoStageVsHybrid": summarize_binary_vs(parts, "hybridFullGate", "twoStageLanding", rng),
        "withinLocalVsSingleFull": {v: summarize_within_local_vs(parts, "+gate + landing", v, rng) for v in TWO_STAGE_VARIANTS},
        "withinLocalVsBase": {v: summarize_within_local_vs(parts, "base", v, rng) for v in vs_base_variants},
        "landingVsSingleFull": {v: summarize_landing_vs(parts, "+gate + landing", v, rng) for v in TWO_STAGE_VARIANTS},
        "landingVsBase": {v: summarize_landing_vs(parts, "base", v, rng) for v in vs_base_variants},
    }
    if oj.file_sha256(data_dir / "history.json") != history_sha256:
        raise RuntimeError("history.json changed during the run")
    oj.publish(out_path, json.dumps(report | {"manifest": manifest}, indent=1) + "\n")

    print("=== Primary & two-stage choice vs +gate + landing (pooled allMoves) ===", flush=True)
    for v in TWO_STAGE_VARIANTS:
        m = report["pooled"]["choiceVsSingleFull"][v]["allMoves"]
        print(
            f"  {v:20s} nll {m['nllBase']:.4f}->{m['nllNew']:.4f} "
            f"({m['nllChange']:+.4f} [{m['nllChangeCi95'][0]:+.4f}, {m['nllChangeCi95'][1]:+.4f}])  "
            f"[locOnly {m['localOnlyNllContribChange']:+.4f}, forced {m['forcedJumpNllContribChange']:+.4f}, "
            f"bin {m['bothBinaryNllContribChange']:+.4f}, stay {m['bothWithinLocalNllContribChange']:+.4f}, "
            f"land {m['bothWithinJumpNllContribChange']:+.4f}]  "
            f"top1 {100 * m['top1Change']:+.2f} [{100 * m['top1ChangeCi95'][0]:+.2f}, {100 * m['top1ChangeCi95'][1]:+.2f}]",
            flush=True,
        )
    print("=== Two-stage vs base (pooled allMoves / forcedJumps / optionalJumps / stayedLocal) ===", flush=True)
    def _fmt_t1(entry: dict) -> str:
        return f"{100 * entry['top1Change']:+.2f}" if entry.get("estimable") else "n/a"

    for v in ("+gate + landing",) + TWO_STAGE_VARIANTS:
        ma = report["pooled"]["choiceVsBase"][v]["allMoves"]
        mf = report["pooled"]["choiceVsBase"][v]["forcedJumps"]
        mo = report["pooled"]["choiceVsBase"][v]["optionalJumps"]
        ms = report["pooled"]["choiceVsBase"][v]["stayedLocal"]
        print(
            f"  {v:20s} all {100 * ma['top1Change']:+.2f} (nll {ma['nllChange']:+.4f})  "
            f"forced {_fmt_t1(mf)}  opt {_fmt_t1(mo)}  stay {_fmt_t1(ms)}",
            flush=True,
        )


if __name__ == "__main__":
    main()
