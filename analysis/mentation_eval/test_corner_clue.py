"""Unit tests for corner_clue.py on hand-built synthetic games and sittings.

Never reads real player data.
Usage (from analysis/mentation_eval): .venv/bin/python test_corner_clue.py
"""

from __future__ import annotations

import gzip
import json
import math
import pathlib
import tempfile

import numpy as np

import corner_clue as cc

MODE_B = "9x9/10@standard"
MODE_I = "16x16/40@standard"


def make_row(
    mode: str,
    ended_at: int,
    pair: str,
    move5_target: str,
    gap_ms: int | None = 300,
    pre_gap_ms: int = 200,
    noops_before_5: int = 0,
) -> dict:
    a3, b3 = (int(x) for x in pair.split("/"))
    w = cc.WIDTHS[mode]
    c1 = 2
    c234 = cc.expected_c234(w)
    proven = c234 if pair in cc.PROVEN_PAIRS else []
    if move5_target == "c1":
        m_kind, m_idx = "reveal", c1
    elif move5_target == "c2":
        m_kind, m_idx = "reveal", c234[0]
    elif move5_target == "flag":
        m_kind, m_idx = "flag", w + 1
    else:
        m_kind, m_idx = "reveal", w * 4 + 4
    return {
        "key": mode,
        "endedAt": ended_at,
        "outcome": "loss",
        "a1": 1,
        "a2": 1,
        "a3": a3,
        "b3": b3,
        "pair": pair,
        "provenSafe": proven,
        "provenMine": [],
        "move5Kind": m_kind,
        "move5Index": m_idx,
        "move5Col": m_idx % w,
        "move5Row": m_idx // w,
        "isC1Reveal": m_kind == "reveal" and m_idx == c1,
        "isC234Reveal": m_kind == "reveal" and m_idx in c234,
        "isProvenSafeReveal": m_kind == "reveal" and m_idx in proven,
        "move5Survived": True,
        "move6Kind": "reveal",
        "move6Index": c234[0],
        "move6PlaysC234": True,
        "gapMs": gap_ms,
        "preGapMs": pre_gap_ms,
        "triggerGapMs": gap_ms,
        "revealToPressMs": None if gap_ms is None else max(0, gap_ms - 40),
        "noopsInPrefix": 0,
        "noopsBefore5": noops_before_5,
        "b3T": 760,
        "a3T": 540,
    }


def write_synthetic_dir(tmp: pathlib.Path, rows: list[dict]) -> None:
    history: dict[str, list[dict]] = {}
    for r in rows:
        history.setdefault(r["key"], []).append({
            "endedAt": r["endedAt"],
            "timeMs": 5000,
            "outcome": r["outcome"],
        })
    (tmp / "history.json").write_text(json.dumps(history))
    (tmp / "play-spans.json").write_text("[]")
    (tmp / "corner-clue-meta.json").write_text(json.dumps({"standardTraces": len(rows), "matched": len(rows)}))
    with gzip.open(tmp / "corner-clue.jsonl.gz", "wt", encoding="utf-8") as fh:
        for r in rows:
            fh.write(json.dumps(r) + "\n")


def test_cmh_weighting_and_sparse_clusters() -> None:
    # Stratum 1: A=[1,1], B=[0,0] -> diff +1.0, w = 4/4 = 1.0
    # Stratum 2: A=[1,0,0,0], B=[1,1,0,0] -> diff -0.25, w = 16/8 = 2.0
    # Weighted mean = (1.0*1.0 + 2.0*(-0.25)) / 3.0 = 0.5 / 3.0.
    est, den, active, na, nb = cc.cmh_point([([1, 1], [0, 0]), ([1, 0, 0, 0], [1, 1, 0, 0]), ([1], [])])
    assert est is not None and math.isclose(est, 0.5 / 3.0, rel_tol=1e-12)
    assert math.isclose(den, 3.0) and active == 2 and na == 6 and nb == 6

    # Fewer than MIN_BOOT_CLUSTERS sittings withholds bootstrap intervals.
    rows_a = [{"key": MODE_B, "sitting": 1, "isC1Reveal": True}]
    rows_b = [{"key": MODE_B, "sitting": 1, "isC1Reveal": False}]
    res = cc.stratified_contrast(
        rows_a, rows_b, lambda r: float(r["isC1Reveal"]), lambda r: r["key"], np.random.default_rng(1), binary=True
    )
    assert math.isclose(res["estimate"], 1.0)
    assert res["ci95"] is None and res["ciFamily"] is None


def test_end_to_end_analysis_and_validation() -> None:
    # Build 14 separate research sittings (each separated by 1 hour > 15 min),
    # each containing one 1/1 (opens C2, slower 600ms), one 1/2 (opens C1, 300ms),
    # one 2/2 (opens C2, 600ms), and one 2/3 (opens C1, 300ms).
    rows: list[dict] = []
    t0 = 1700000000000
    hour = 3600_000
    for s in range(14):
        base = t0 + s * hour
        mode = MODE_B if s < 7 else MODE_I
        rows.append(make_row(mode, base + 10_000, "1/1", "c2", gap_ms=600, pre_gap_ms=220))
        rows.append(make_row(mode, base + 20_000, "1/2", "c1", gap_ms=300, pre_gap_ms=220))
        rows.append(make_row(mode, base + 30_000, "2/2", "c2", gap_ms=600, pre_gap_ms=220))
        rows.append(make_row(mode, base + 40_000, "2/3", "c1", gap_ms=300, pre_gap_ms=220))
    # One extra 1/1 row with an out-of-range gap (> 15000 ms) to check exclusion counting.
    rows.append(make_row(MODE_B, t0 + 14 * hour + 10_000, "1/1", "c2", gap_ms=25_000, pre_gap_ms=220, noops_before_5=1))

    with tempfile.TemporaryDirectory() as td:
        tmp = pathlib.Path(td)
        write_synthetic_dir(tmp, rows)
        loaded, meta = cc.load_rows(tmp)
        res = cc.analyze(loaded, meta)

        # Primary 1/1 vs 1/2: C1 diff = -1.0, C2..C4 diff = +1.0, gap ratio = 2.0.
        p11 = res["primary"]["1/1_vs_1/2"]["withinSize"]
        assert math.isclose(p11["c1Reveal"]["estimate"], -1.0)
        assert math.isclose(p11["c234Reveal"]["estimate"], 1.0)
        assert math.isclose(p11["logPressGap"]["ratio"], 2.0, rel_tol=1e-12)
        assert p11["c1Reveal"]["sittings"] == 15
        # Every 1/1 game opens C2 and every 1/2 game opens C1: one value per
        # arm, so every resample would give -1 and the interval is withheld.
        assert p11["c1Reveal"]["ci95"] is None and p11["c1Reveal"]["ciFamily"] is None
        assert "holds one value throughout" in p11["c1Reveal"]["note"]
        assert p11["logPressGap"]["ciFamily"] is None

        # Within-(size, sitting) matches the 14 sittings holding both arms.
        ps11 = res["primary"]["1/1_vs_1/2"]["withinSizeSitting"]
        assert ps11["c1Reveal"]["sittings"] == 14
        assert math.isclose(ps11["c1Reveal"]["estimate"], -1.0)
        assert math.isclose(ps11["logPressGap"]["ratio"], 2.0, rel_tol=1e-12)

        # Pre-B3 balance check must be exactly 0.0 (ratio 1.0).
        assert math.isclose(p11["balanceLogPreGap"]["estimate"], 0.0, abs_tol=1e-12)
        # Outlier gap counted, not silently dropped.
        assert res["cells"]["1/1"]["pressGapMs"]["excluded"]["aboveMax"] == 1
        assert res["cells"]["1/1"]["cleanNoNoopsN"] == 14

        # Pooled proof vs control stratifies by (size, A3) cleanly.
        pooled = res["secondary"]["pooled_proof_vs_control"]["withinSize"]
        assert math.isclose(pooled["c234Reveal"]["estimate"], 1.0)
        assert pooled["c234Reveal"]["strata"] == 4  # 2 sizes x 2 A3 values

        # --max-ended-at fails loudly when violated.
        try:
            cc.load_rows(tmp, max_ended_at=t0 + 1000)
            raise AssertionError("expected ValueError on max_ended_at")
        except ValueError as exc:
            assert "exceeds --max-ended-at" in str(exc)

        # A flag cannot end the game, and a proven-safe square cannot hit a mine.
        for bad_row, message in (
            (dict(rows[1], move5Kind="flag", isC1Reveal=False, move5Survived=False), "only a reveal can end"),
            (dict(rows[0], move5Survived=False), "proven-safe move 5 cannot hit"),
        ):
            write_synthetic_dir(tmp, [bad_row])
            try:
                cc.load_rows(tmp)
                raise AssertionError("expected ValueError: " + message)
            except ValueError as exc:
                assert message in str(exc)

        # Corrupted proof in a 1/1 row fails loudly.
        bad = [dict(rows[0], provenSafe=[])]
        write_synthetic_dir(tmp, bad)
        try:
            cc.load_rows(tmp)
            raise AssertionError("expected ValueError on proof mismatch")
        except ValueError as exc:
            assert "proof mismatch" in str(exc)


def test_family_intervals() -> None:
    # 14 sittings whose move-5 choices and gaps vary within each arm.
    rows: list[dict] = []
    t0 = 1700000000000
    hour = 3600_000
    for s in range(14):
        base = t0 + s * hour
        mode = MODE_B if s < 7 else MODE_I
        proof_target = "c1" if s % 3 == 0 else "c2"
        control_target = "c2" if s % 3 == 1 else "c1"
        rows.append(make_row(mode, base + 10_000, "1/1", proof_target, gap_ms=500 + 13 * s))
        rows.append(make_row(mode, base + 20_000, "1/2", control_target, gap_ms=300 + 11 * s))
        rows.append(make_row(mode, base + 30_000, "2/2", proof_target, gap_ms=520 + 9 * s))
        rows.append(make_row(mode, base + 40_000, "2/3", control_target, gap_ms=310 + 5 * s))
    with tempfile.TemporaryDirectory() as td:
        tmp = pathlib.Path(td)
        write_synthetic_dir(tmp, rows)
        res = cc.analyze(*cc.load_rows(tmp))
    assert math.isclose(res["design"]["familyIntervalLevel"], 1 - 0.05 / 6)
    assert math.isclose(res["design"]["familyWiseTarget"], 0.95)
    family = 0
    for pair in ("1/1_vs_1/2", "2/2_vs_2/3"):
        for metric in ("c1Reveal", "c234Reveal", "logPressGap"):
            entry = res["primary"][pair]["withinSize"][metric]
            lo, hi = entry["ciFamily"]
            lo95, hi95 = entry["ci95"]
            assert lo <= lo95 <= hi95 <= hi
            family += 1
            # The within-(size, sitting) view is a nominal robustness check.
            sitting = res["primary"][pair]["withinSizeSitting"][metric]
            assert sitting["ci95"] is not None and sitting["ciFamily"] is None
    assert family == cc.PRIMARY_TESTS
    for pair in ("1/1_vs_2/2", "pooled_proof_vs_control"):
        assert res["secondary"][pair]["withinSize"]["c1Reveal"]["ciFamily"] is None


def sitting_rows(values_by_sitting: list[list[int]]) -> list[dict]:
    return [{"key": MODE_B, "sitting": sid, "v": v} for sid, values in enumerate(values_by_sitting) for v in values]


def test_unsupported_intervals() -> None:
    value = lambda r: float(r["v"])
    stratum = lambda r: (r["key"],)
    sitting_stratum = lambda r: (r["key"], r["sitting"])
    varied = sitting_rows([[1, 0, 0, 0] if sid % 2 else [1, 1, 0, 0] for sid in range(10)])

    # 1 C1 reveal in 40 games varies, but from one sitting only.
    one_in_forty = sitting_rows([[1, 0, 0, 0] if sid == 0 else [0, 0, 0, 0] for sid in range(10)])
    for within_sitting, stratum_fn in ((False, stratum), (True, sitting_stratum)):
        res = cc.stratified_contrast(one_in_forty, varied, value, stratum_fn, np.random.default_rng(1),
                                     within_sitting, cc.FAMILY_ALPHA, binary=True)
        assert math.isclose(res["estimate"], 1 / 40 - 15 / 40)
        assert res["ci95"] is None and res["ciFamily"] is None
        assert res["note"] == "arm A: value 1 appears in 1 sittings, fewer than 5"

    # Both arms vary, but every sitting is alike, so every resample gives 0.5.
    for within_sitting, stratum_fn in ((False, stratum), (True, sitting_stratum)):
        res = cc.stratified_contrast(sitting_rows([[0, 1, 1, 1]] * 10), sitting_rows([[0, 0, 0, 1]] * 10), value,
                                     stratum_fn, np.random.default_rng(1), within_sitting, cc.FAMILY_ALPHA, binary=True)
        assert math.isclose(res["estimate"], 0.5)
        assert res["ci95"] is None and res["ciFamily"] is None
        assert res["note"] == "95% bootstrap interval width is at most 1e-9; intervals withheld"

    # An arm from fewer than 10 sittings has no interval even when the total reaches 10.
    res = cc.stratified_contrast(sitting_rows([[0, 1]] * 9), varied, value, stratum, np.random.default_rng(1),
                                 False, None, binary=True)
    assert res["sittings"] == 10 and res["note"] == "arm A spans 9 sittings, fewer than 10"

    # A 0/1 outcome holding another value is a caller error.
    try:
        cc.stratified_contrast(sitting_rows([[0, 2]] * 10), varied, value, stratum, np.random.default_rng(1),
                               binary=True)
        raise AssertionError("expected ValueError on a non-0/1 binary outcome")
    except ValueError as exc:
        assert "other than 0 and 1" in str(exc)


def main() -> None:
    test_cmh_weighting_and_sparse_clusters()
    test_end_to_end_analysis_and_validation()
    test_family_intervals()
    test_unsupported_intervals()
    print("test_corner_clue: ok")


if __name__ == "__main__":
    main()
