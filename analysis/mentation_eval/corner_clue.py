"""Exploratory clue-contrast study on the top-left corner opening (design fixed before running).

Answers BACKLOG "Which clue changes the next click?": after revealing
``A1=(0,0) -> A2=(0,1) -> A3=(0,2) -> B3=(1,2)`` in order with ``A1=1, A2=1``
(no flags, no zero cascade), the digit revealed on ``B3`` at move 4 creates or
withholds the overlap proof that ``{C2, C3, C4}`` are safe:

- ``1/1`` (``A3=1, B3=1``) vs ``1/2`` (``A3=1, B3=2``): same visible board
  before move 4, changing only ``B3`` by +1 removes the ``{C2, C3, C4}`` proof.
- ``2/2`` (``A3=2, B3=2``) vs ``2/3`` (``A3=2, B3=3``): same proof-vs-control
  contrast at ``A3=2``.
- ``1/1`` vs ``2/2``: both prove the exact same three squares ``{C2, C3, C4}``
  safe, with different digits.

``1/1 vs 1/2`` and ``2/2 vs 2/3`` hold the board size, ``A3`` and the
visible board before move 4 fixed, so they measure how move 5 responds to the
two clue configurations. They cannot separate seeing the proof from a
reaction to the ``B3`` digit itself or to the changed risk (in the controls
one of ``C2..C4`` holds a mine). ``1/1 vs 2/2`` also differs before ``B3``
opens, since ``A3`` differs.

Primary contrasts (fixed before any run on real traces): the family is these
6 within-size proof-vs-control tests. Each gets a 99.17% (alpha 0.05 / 6)
sitting-cluster bootstrap CI, so the six together target 95% simultaneous
coverage (Bonferroni, as accurate as the bootstrap's own coverage), plus a
nominal 95% CI:
1. ``1/1 vs 1/2`` — C1 reveal rate on move 5 (within-size CMH-weighted)
2. ``1/1 vs 1/2`` — ``{C2, C3, C4}`` (proven-safe in ``1/1``) reveal rate on move 5
3. ``1/1 vs 1/2`` — ``log(pressGapMs)`` on move 5 (valid gaps in ``[35, 15000] ms``)
4. ``2/2 vs 2/3`` — C1 reveal rate on move 5 (within-size CMH-weighted)
5. ``2/2 vs 2/3`` — ``{C2, C3, C4}`` (proven-safe in ``2/2``) reveal rate on move 5
6. ``2/2 vs 2/3`` — ``log(pressGapMs)`` on move 5 (valid gaps in ``[35, 15000] ms``)

Every contrast is also computed within ``(size, sitting)`` using research
sittings from ``analysis/state_drift/drift.py`` (``> 15 min`` idle break) as a
robustness check outside the family, with nominal 95% CIs only. Every
bootstrap resamples by sitting. Rules fixed before any run withhold an
interval when an arm spans fewer than ``MIN_BOOT_CLUSTERS`` (10) sittings,
when an arm holds one value throughout, when a 0/1 outcome's value appears in
fewer than ``MIN_OUTCOME_SITTINGS`` (5) sittings of an arm (1 C1 reveal in 40
games, say), or when every resample gives the same difference (a zero-width
interval such as ``[1, 1]`` or ``[0.5, 0.5]``). Secondary outputs:
``1/1 vs 2/2`` (digit contrast with identical proof), pooled ``{1/1, 2/2} vs
{1/2, 2/3}`` stratified by ``(size, A3)`` and ``(size, sitting, A3)``, per-size
tables, move-5 action breakdown, ``revealToPressMs``, pre-B3 ``preGapMs``
randomization balance checks, and no-noop sensitivity checks.

Usage (from analysis/mentation_eval):
  .venv/bin/python corner_clue.py DATA_DIR OUT_JSON [--max-ended-at MS]
"""

from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import gzip
import json
import math
import pathlib
import sys
from typing import Any

import numpy as np

REPO = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "analysis" / "state_drift"))
import drift as dr  # noqa: E402

MODES = ("9x9/10@standard", "16x16/40@standard", "30x16/99@standard")
WIDTHS = {"9x9/10@standard": 9, "16x16/40@standard": 16, "30x16/99@standard": 30}
TARGET_PAIRS = ("1/1", "1/2", "2/2", "2/3")
PROVEN_PAIRS = frozenset(("1/1", "2/2"))
MIN_GAP_MS = 35  # evaluate.py MIN_GAP_MS
MAX_GAP_MS = 15000  # evaluate.py MAX_GAP_MS
MIN_BOOT_CLUSTERS = 10  # stall_next_move.py minimum clusters for an interval
# A 0/1 outcome needs each value in this many sittings of each arm: the usual
# five successes and five failures, counted in independent sittings.
MIN_OUTCOME_SITTINGS = 5
# Resampled differences can disagree only in float rounding when every
# resample holds the same difference; any real spread is far wider.
ZERO_WIDTH_TOLERANCE = 1e-9
BOOT_DRAWS = 4000
PRIMARY_TESTS = 6
FAMILY_ALPHA = 0.05 / PRIMARY_TESTS
NOMINAL_ALPHA = 0.05
MIN_VALID_BOOT_SHARE = 0.95
SEED = 20261216


def expected_c234(width: int) -> list[int]:
    return sorted((width + 2, 2 * width + 2, 3 * width + 2))


def valid_press_gap(ms: float | int | None) -> bool:
    return ms is not None and math.isfinite(ms) and MIN_GAP_MS <= ms <= MAX_GAP_MS


def valid_reveal_to_press(ms: float | int | None) -> bool:
    return ms is not None and math.isfinite(ms) and 0 <= ms <= MAX_GAP_MS


def load_rows(data_dir: pathlib.Path, max_ended_at: int | None = None) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Load corner-clue.jsonl.gz and bind each game to history.json and its research sitting."""
    rows_path = data_dir / "corner-clue.jsonl.gz"
    meta_path = data_dir / "corner-clue-meta.json"
    hist_path = data_dir / "history.json"
    spans_path = data_dir / "play-spans.json"
    for req in (rows_path, meta_path, hist_path, spans_path):
        if not req.is_file():
            raise FileNotFoundError(f"missing required input: {req}")

    history = json.loads(hist_path.read_text())
    spans = json.loads(spans_path.read_text())
    sessions = dr.session_table(history, spans)
    hist_keys = {(mode, int(r["endedAt"])) for mode, recs in history.items() for r in recs}
    meta = json.loads(meta_path.read_text())

    rows: list[dict[str, Any]] = []
    seen_games: set[tuple[str, int]] = set()
    with gzip.open(rows_path, "rt", encoding="utf-8") as fh:
        for line_no, raw in enumerate(fh, 1):
            raw = raw.strip()
            if not raw:
                continue
            r = json.loads(raw)
            key = r["key"]
            if key not in WIDTHS:
                raise ValueError(f"line {line_no}: unexpected mode {key!r}")
            ended = int(r["endedAt"])
            if max_ended_at is not None and ended > max_ended_at:
                raise ValueError(f"line {line_no}: endedAt {ended} exceeds --max-ended-at {max_ended_at}")
            game_id = (key, ended)
            if game_id in seen_games:
                raise ValueError(f"duplicate game in corner-clue.jsonl.gz: {game_id}")
            seen_games.add(game_id)
            if game_id not in hist_keys:
                raise KeyError(f"corner-clue game {game_id} missing from history.json")
            if game_id not in sessions:
                raise KeyError(f"corner-clue game {game_id} missing from drift.session_table")

            # Re-verify solver proof invariant for the four study cells.
            pair = r["pair"]
            if pair != f"{r['a3']}/{r['b3']}":
                raise ValueError(f"line {line_no}: pair {pair!r} disagrees with a3/b3")
            if r["a1"] != 1 or r["a2"] != 1:
                raise ValueError(f"line {line_no}: expected a1=1, a2=1")
            c234 = expected_c234(WIDTHS[key])
            if pair in TARGET_PAIRS:
                want_safe = c234 if pair in PROVEN_PAIRS else []
                if sorted(r["provenSafe"]) != want_safe or r["provenMine"]:
                    raise ValueError(f"line {line_no}: proof mismatch for {pair}")
                want_proven_rev = bool(r["isC234Reveal"]) if pair in PROVEN_PAIRS else False
                if bool(r["isProvenSafeReveal"]) != want_proven_rev:
                    raise ValueError(f"line {line_no}: isProvenSafeReveal mismatch for {pair}")
            if r["move5Kind"] not in ("reveal", "flag"):
                raise ValueError(f"line {line_no}: unexpected move5Kind {r['move5Kind']!r}")
            if r["isC1Reveal"] and r["isC234Reveal"]:
                raise ValueError(f"line {line_no}: move 5 cannot be both C1 and C2..C4")
            if not r["move5Survived"] and r["move5Kind"] != "reveal":
                raise ValueError(f"line {line_no}: only a reveal can end the game on move 5")
            if r["isProvenSafeReveal"] and not r["move5Survived"]:
                raise ValueError(f"line {line_no}: a proven-safe move 5 cannot hit a mine")

            r = dict(r)
            r["sitting"] = int(sessions[game_id]["session"])
            r["sittingIndex"] = int(sessions[game_id]["index"])
            rows.append(r)

    if not rows:
        raise ValueError("corner-clue.jsonl.gz contains zero matched games")
    return rows, meta


def cmh_point(strata: list[tuple[list[float], list[float]]]) -> tuple[float | None, float, int, int, int]:
    """CMH harmonic-weighted difference mean(A) - mean(B) across strata holding both arms."""
    num = 0.0
    den = 0.0
    n_a = 0
    n_b = 0
    active = 0
    for vals_a, vals_b in strata:
        na, nb = len(vals_a), len(vals_b)
        if na == 0 or nb == 0:
            continue
        w = (na * nb) / (na + nb)
        num += w * (float(np.mean(vals_a)) - float(np.mean(vals_b)))
        den += w
        n_a += na
        n_b += nb
        active += 1
    if den == 0.0:
        return None, 0.0, 0, 0, 0
    return num / den, den, active, n_a, n_b


def _percentile_ci(draws: np.ndarray, alpha: float) -> list[float]:
    lo = float(np.quantile(draws, alpha / 2.0))
    hi = float(np.quantile(draws, 1.0 - alpha / 2.0))
    return [lo, hi]


def _support_note(obs_by_sitting: dict[int, list[tuple[Any, int, float]]], binary: bool) -> str | None:
    """Why one arm cannot support a sitting-bootstrap interval, or None."""
    for name, arm in (("A", 1), ("B", 0)):
        sittings_with: dict[float, set[int]] = defaultdict(set)
        for sid, obs in obs_by_sitting.items():
            for _, obs_arm, val in obs:
                if obs_arm == arm:
                    sittings_with[val].add(sid)
        arm_sittings = set().union(*sittings_with.values())
        if len(arm_sittings) < MIN_BOOT_CLUSTERS:
            return f"arm {name} spans {len(arm_sittings)} sittings, fewer than {MIN_BOOT_CLUSTERS}"
        if len(sittings_with) == 1:
            return f"arm {name} holds one value throughout; a sitting bootstrap cannot show its sampling uncertainty"
        if binary:
            if set(sittings_with) - {0.0, 1.0}:
                raise ValueError(f"binary outcome holds values other than 0 and 1: {sorted(sittings_with)}")
            for value in (0.0, 1.0):
                count = len(sittings_with[value])
                if count < MIN_OUTCOME_SITTINGS:
                    return (f"arm {name}: value {int(value)} appears in {count} sittings, "
                            f"fewer than {MIN_OUTCOME_SITTINGS}")
    return None


def stratified_contrast(
    rows_a: list[dict[str, Any]],
    rows_b: list[dict[str, Any]],
    value_fn,
    stratum_fn,
    rng: np.random.Generator,
    within_sitting: bool = False,
    family_alpha: float | None = None,
    *,
    binary: bool,
) -> dict[str, Any]:
    """CMH-weighted difference A - B with sitting-cluster bootstrap CIs."""
    by_stratum_a: dict[Any, list[float]] = defaultdict(list)
    by_stratum_b: dict[Any, list[float]] = defaultdict(list)
    for r in rows_a:
        by_stratum_a[stratum_fn(r)].append(float(value_fn(r)))
    for r in rows_b:
        by_stratum_b[stratum_fn(r)].append(float(value_fn(r)))

    all_strata = sorted(set(by_stratum_a) | set(by_stratum_b))
    active_strata = [s for s in all_strata if by_stratum_a[s] and by_stratum_b[s]]
    active_set = set(active_strata)

    est, weight_sum, n_strata, n_a, n_b = cmh_point([(by_stratum_a[s], by_stratum_b[s]) for s in active_strata])

    # Determine contributing sittings (only observations in active strata enter).
    obs_by_sitting: dict[int, list[tuple[Any, int, float]]] = defaultdict(list)
    for r in rows_a:
        st = stratum_fn(r)
        if st in active_set:
            obs_by_sitting[int(r["sitting"])].append((st, 1, float(value_fn(r))))
    for r in rows_b:
        st = stratum_fn(r)
        if st in active_set:
            obs_by_sitting[int(r["sitting"])].append((st, 0, float(value_fn(r))))

    sittings = sorted(obs_by_sitting)
    n_sittings = len(sittings)

    out: dict[str, Any] = {
        "estimate": est,
        "nA": n_a,
        "nB": n_b,
        "strata": n_strata,
        "sittings": n_sittings,
        "weightSum": weight_sum,
        "ci95": None,
        "ciFamily": None,
        "validBootDraws": 0,
    }
    if est is None or n_sittings < MIN_BOOT_CLUSTERS:
        out["note"] = "insufficient matched observations or sittings for interval"
        return out
    support_note = _support_note(obs_by_sitting, binary)
    if support_note is not None:
        out["note"] = support_note
        return out

    # Pre-aggregate per sitting:
    # - When within_sitting is True, each stratum lives inside one sitting, so
    #   each sitting has fixed (num_i, den_i) and cluster resampling is O(B * S).
    if within_sitting:
        s_num = np.zeros(n_sittings, dtype=np.float64)
        s_den = np.zeros(n_sittings, dtype=np.float64)
        for i, sid in enumerate(sittings):
            loc_a: dict[Any, list[float]] = defaultdict(list)
            loc_b: dict[Any, list[float]] = defaultdict(list)
            for st, arm, val in obs_by_sitting[sid]:
                (loc_a if arm == 1 else loc_b)[st].append(val)
            num_i = 0.0
            den_i = 0.0
            for st in loc_a:
                if loc_b[st]:
                    na, nb = len(loc_a[st]), len(loc_b[st])
                    w = (na * nb) / (na + nb)
                    num_i += w * (float(np.mean(loc_a[st])) - float(np.mean(loc_b[st])))
                    den_i += w
            s_num[i] = num_i
            s_den[i] = den_i
        if not np.all(s_den > 0):
            raise ValueError("within_sitting=True requires stratum_fn to partition within each sitting")
        idx = rng.integers(0, n_sittings, size=(BOOT_DRAWS, n_sittings))
        draws = s_num[idx].sum(axis=1) / s_den[idx].sum(axis=1)
        valid = draws[np.isfinite(draws)]
    else:
        stratum_id = {s: j for j, s in enumerate(active_strata)}
        m = len(active_strata)
        sa_sum = np.zeros((n_sittings, m), dtype=np.float64)
        sa_cnt = np.zeros((n_sittings, m), dtype=np.float64)
        sb_sum = np.zeros((n_sittings, m), dtype=np.float64)
        sb_cnt = np.zeros((n_sittings, m), dtype=np.float64)
        for i, sid in enumerate(sittings):
            for st, arm, val in obs_by_sitting[sid]:
                j = stratum_id[st]
                if arm == 1:
                    sa_sum[i, j] += val
                    sa_cnt[i, j] += 1.0
                else:
                    sb_sum[i, j] += val
                    sb_cnt[i, j] += 1.0

        valid_list: list[float] = []
        chunk = 500
        for start in range(0, BOOT_DRAWS, chunk):
            b = min(chunk, BOOT_DRAWS - start)
            idx = rng.integers(0, n_sittings, size=(b, n_sittings))
            a_sum = sa_sum[idx].sum(axis=1)
            a_cnt = sa_cnt[idx].sum(axis=1)
            b_sum = sb_sum[idx].sum(axis=1)
            b_cnt = sb_cnt[idx].sum(axis=1)
            both = (a_cnt > 0) & (b_cnt > 0)
            w = np.where(both, (a_cnt * b_cnt) / np.where(both, a_cnt + b_cnt, 1.0), 0.0)
            diff = np.where(both, a_sum / np.where(both, a_cnt, 1.0) - b_sum / np.where(both, b_cnt, 1.0), 0.0)
            den = w.sum(axis=1)
            ok = den > 0
            if np.any(ok):
                valid_list.extend(((w[ok] * diff[ok]).sum(axis=1) / den[ok]).tolist())
        valid = np.array(valid_list, dtype=np.float64)

    out["validBootDraws"] = int(valid.size)
    if valid.size < int(MIN_VALID_BOOT_SHARE * BOOT_DRAWS):
        out["note"] = f"only {valid.size}/{BOOT_DRAWS} bootstrap draws retained both arms"
        return out

    ci95 = _percentile_ci(valid, NOMINAL_ALPHA)
    # The family interval contains the 95% one, so this covers both.
    if ci95[1] - ci95[0] <= ZERO_WIDTH_TOLERANCE:
        out["note"] = "every sitting resample gives the same difference; the interval would have zero width"
        return out
    out["ci95"] = ci95
    if family_alpha is not None:
        out["ciFamily"] = _percentile_ci(valid, family_alpha)
        out["familyIntervalLevel"] = 1.0 - family_alpha
    return out


def describe_cell(rows: list[dict[str, Any]]) -> dict[str, Any]:
    """Descriptive counts, move-5 breakdown, and timing summaries for one cell."""
    n = len(rows)
    if n == 0:
        return {"n": 0}
    c1 = sum(1 for r in rows if r["isC1Reveal"])
    c234 = sum(1 for r in rows if r["isC234Reveal"])
    proven = sum(1 for r in rows if r["isProvenSafeReveal"])
    flags = sum(1 for r in rows if r["move5Kind"] == "flag")
    other_rev = n - c1 - c234 - flags

    # Breakdown of C2, C3, C4 separately.
    c_square = Counter()
    for r in rows:
        if r["isC234Reveal"]:
            c_square[f"C{r['move5Row'] + 1}"] += 1

    c1_survived = [r for r in rows if r["isC1Reveal"] and r["move5Survived"]]
    c1_move6_c234 = sum(1 for r in c1_survived if r["move6PlaysC234"])

    gaps_valid = [float(r["gapMs"]) for r in rows if valid_press_gap(r["gapMs"])]
    gaps_nonneg = [float(r["gapMs"]) for r in rows if r["gapMs"] is not None and r["gapMs"] >= 0]
    gap_null = sum(1 for r in rows if r["gapMs"] is None)
    gap_low = sum(1 for r in rows if r["gapMs"] is not None and r["gapMs"] < MIN_GAP_MS)
    gap_high = sum(1 for r in rows if r["gapMs"] is not None and r["gapMs"] > MAX_GAP_MS)

    rtp_valid = [float(r["revealToPressMs"]) for r in rows if valid_reveal_to_press(r["revealToPressMs"])]
    pre_valid = [float(r["preGapMs"]) for r in rows if valid_press_gap(r["preGapMs"])]

    return {
        "n": n,
        "sittings": len({r["sitting"] for r in rows}),
        "c1Reveal": {"count": c1, "rate": c1 / n},
        "c234Reveal": {"count": c234, "rate": c234 / n, "bySquare": dict(sorted(c_square.items()))},
        "provenSafeReveal": {"count": proven, "rate": proven / n},
        "otherReveal": {"count": other_rev, "rate": other_rev / n},
        "flag": {"count": flags, "rate": flags / n},
        "c1Survived": len(c1_survived),
        "c1ThenMove6C234": {"count": c1_move6_c234, "rate": c1_move6_c234 / len(c1_survived) if c1_survived else None},
        "pressGapMs": {
            "validN": len(gaps_valid),
            "medianValid": float(np.median(gaps_valid)) if gaps_valid else None,
            "geomMeanValid": float(math.exp(float(np.mean(np.log(gaps_valid))))) if gaps_valid else None,
            "medianAllNonNeg": float(np.median(gaps_nonneg)) if gaps_nonneg else None,
            "excluded": {"null": gap_null, "belowMin": gap_low, "aboveMax": gap_high},
        },
        "revealToPressMs": {
            "validN": len(rtp_valid),
            "medianValid": float(np.median(rtp_valid)) if rtp_valid else None,
        },
        "preGapMs": {
            "validN": len(pre_valid),
            "medianValid": float(np.median(pre_valid)) if pre_valid else None,
        },
        "cleanNoNoopsN": sum(1 for r in rows if r["noopsInPrefix"] == 0 and r["noopsBefore5"] == 0),
    }


def add_ratio_fields(entry: dict[str, Any]) -> dict[str, Any]:
    """Attach geometric-mean ratio exp(delta) alongside log-ms difference."""
    out = dict(entry)
    est = entry["estimate"]
    out["ratio"] = math.exp(est) if est is not None else None
    out["ratioCi95"] = [math.exp(x) for x in entry["ci95"]] if entry["ci95"] is not None else None
    out["ratioCiFamily"] = [math.exp(x) for x in entry["ciFamily"]] if entry["ciFamily"] is not None else None
    return out


def run_pair_suite(
    rows_a: list[dict[str, Any]],
    rows_b: list[dict[str, Any]],
    rng: np.random.Generator,
    base_stratum_fn,
    sitting_stratum_fn,
    family_alpha: float | None = None,
) -> dict[str, Any]:
    """Compute C1, C2..C4, log(pressGapMs), revealToPressMs, and preGap balance contrasts.

    family_alpha applies to the three within-size outcome contrasts only: they
    are the primary family. The within-(size, sitting) versions, the
    reveal-to-press time and the balance check get nominal intervals.
    """
    gap_a = [r for r in rows_a if valid_press_gap(r["gapMs"])]
    gap_b = [r for r in rows_b if valid_press_gap(r["gapMs"])]
    rtp_a = [r for r in rows_a if valid_reveal_to_press(r["revealToPressMs"])]
    rtp_b = [r for r in rows_b if valid_reveal_to_press(r["revealToPressMs"])]
    pre_a = [r for r in rows_a if valid_press_gap(r["preGapMs"])]
    pre_b = [r for r in rows_b if valid_press_gap(r["preGapMs"])]

    c1_val = lambda r: 1.0 if r["isC1Reveal"] else 0.0
    c234_val = lambda r: 1.0 if r["isC234Reveal"] else 0.0
    log_gap = lambda r: math.log(float(r["gapMs"]))
    log_rtp = lambda r: math.log1p(float(r["revealToPressMs"]))
    log_pre = lambda r: math.log(float(r["preGapMs"]))

    return {
        "withinSize": {
            "c1Reveal": stratified_contrast(rows_a, rows_b, c1_val, base_stratum_fn, rng, False, family_alpha, binary=True),
            "c234Reveal": stratified_contrast(rows_a, rows_b, c234_val, base_stratum_fn, rng, False, family_alpha, binary=True),
            "logPressGap": add_ratio_fields(
                stratified_contrast(gap_a, gap_b, log_gap, base_stratum_fn, rng, False, family_alpha, binary=False)
            ),
            "log1pRevealToPress": stratified_contrast(rtp_a, rtp_b, log_rtp, base_stratum_fn, rng, False, None, binary=False),
            "balanceLogPreGap": add_ratio_fields(
                stratified_contrast(pre_a, pre_b, log_pre, base_stratum_fn, rng, False, None, binary=False)
            ),
        },
        "withinSizeSitting": {
            "c1Reveal": stratified_contrast(rows_a, rows_b, c1_val, sitting_stratum_fn, rng, True, None, binary=True),
            "c234Reveal": stratified_contrast(rows_a, rows_b, c234_val, sitting_stratum_fn, rng, True, None, binary=True),
            "logPressGap": add_ratio_fields(
                stratified_contrast(gap_a, gap_b, log_gap, sitting_stratum_fn, rng, True, None, binary=False)
            ),
            "log1pRevealToPress": stratified_contrast(rtp_a, rtp_b, log_rtp, sitting_stratum_fn, rng, True, None, binary=False),
            "balanceLogPreGap": add_ratio_fields(
                stratified_contrast(pre_a, pre_b, log_pre, sitting_stratum_fn, rng, True, None, binary=False)
            ),
        },
    }


def analyze(rows: list[dict[str, Any]], meta: dict[str, Any]) -> dict[str, Any]:
    rng = np.random.default_rng(SEED)
    by_pair: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in rows:
        by_pair[r["pair"]].append(r)

    size_key = lambda r: (r["key"],)
    size_sitting_key = lambda r: (r["key"], int(r["sitting"]))
    # Pooled proof-vs-control stratifies on A3 so 1/1 only matches 1/2 and 2/2 only matches 2/3.
    size_a3_key = lambda r: (r["key"], int(r["a3"]))
    size_sitting_a3_key = lambda r: (r["key"], int(r["sitting"]), int(r["a3"]))

    primary = {
        "1/1_vs_1/2": run_pair_suite(
            by_pair["1/1"], by_pair["1/2"], rng, size_key, size_sitting_key, FAMILY_ALPHA
        ),
        "2/2_vs_2/3": run_pair_suite(
            by_pair["2/2"], by_pair["2/3"], rng, size_key, size_sitting_key, FAMILY_ALPHA
        ),
    }

    secondary = {
        "1/1_vs_2/2": run_pair_suite(
            by_pair["1/1"], by_pair["2/2"], rng, size_key, size_sitting_key, None
        ),
        "pooled_proof_vs_control": run_pair_suite(
            by_pair["1/1"] + by_pair["2/2"],
            by_pair["1/2"] + by_pair["2/3"],
            rng,
            size_a3_key,
            size_sitting_a3_key,
            None,
        ),
    }

    clean = [r for r in rows if r["noopsInPrefix"] == 0 and r["noopsBefore5"] == 0]
    clean_by_pair: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in clean:
        clean_by_pair[r["pair"]].append(r)
    no_noop_sensitivity = {
        "1/1_vs_1/2": run_pair_suite(
            clean_by_pair["1/1"], clean_by_pair["1/2"], rng, size_key, size_sitting_key, None
        ),
        "2/2_vs_2/3": run_pair_suite(
            clean_by_pair["2/2"], clean_by_pair["2/3"], rng, size_key, size_sitting_key, None
        ),
    }

    per_size: dict[str, dict[str, Any]] = {}
    for mode in MODES:
        per_size[mode] = {
            pair: describe_cell([r for r in by_pair[pair] if r["key"] == mode])
            for pair in TARGET_PAIRS
        }

    ended_values = [int(r["endedAt"]) for r in rows]
    other_pairs = {p: len(v) for p, v in sorted(by_pair.items()) if p not in TARGET_PAIRS}

    return {
        "design": {
            "study": "corner-clue",
            "primaryTests": PRIMARY_TESTS,
            "familyIntervalLevel": 1.0 - FAMILY_ALPHA,
            "familyWiseTarget": 1.0 - NOMINAL_ALPHA,
            "nominalLevel": 1.0 - NOMINAL_ALPHA,
            "minGapMs": MIN_GAP_MS,
            "maxGapMs": MAX_GAP_MS,
            "minBootClusters": MIN_BOOT_CLUSTERS,
            "bootDraws": BOOT_DRAWS,
            "seed": SEED,
        },
        "dataset": {
            "meta": meta,
            "matchedRows": len(rows),
            "targetRows": sum(len(by_pair[p]) for p in TARGET_PAIRS),
            "minEndedAt": min(ended_values),
            "maxEndedAt": max(ended_values),
            "otherPairs": other_pairs,
        },
        "cells": {pair: describe_cell(by_pair[pair]) for pair in TARGET_PAIRS},
        "perSize": per_size,
        "primary": primary,
        "secondary": secondary,
        "noNoopSensitivity": no_noop_sensitivity,
    }


def main() -> None:
    ap = argparse.ArgumentParser(description="Analyze top-left corner A3/B3 clue contrasts.")
    ap.add_argument("data_dir", type=pathlib.Path)
    ap.add_argument("out_json", type=pathlib.Path)
    ap.add_argument("--max-ended-at", type=int, default=None, help="Fail if any game ended after this epoch ms.")
    args = ap.parse_args()

    rows, meta = load_rows(args.data_dir, max_ended_at=args.max_ended_at)
    result = analyze(rows, meta)
    args.out_json.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({
        "matchedRows": result["dataset"]["matchedRows"],
        "targetRows": result["dataset"]["targetRows"],
        "cells": {p: result["cells"][p]["n"] for p in TARGET_PAIRS},
    }))


if __name__ == "__main__":
    main()
