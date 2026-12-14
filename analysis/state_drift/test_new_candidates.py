"""Tests for new_candidates.py on hand-built moves.

Usage (from analysis/mentation_eval): .venv/bin/python ../state_drift/test_new_candidates.py
"""
from __future__ import annotations

import math
from types import SimpleNamespace

import numpy as np

import internal_state as ist
import matched_events as me
import new_candidates as nc


def test_new_candidates() -> None:
    # Row 0's candidates have ages 0 and 3, row 1 has none, row 2's ages 0, 0, 1.
    rows = SimpleNamespace(k=np.arange(3), offsets=np.array([0, 2, 2, 5]), c_age=np.array([0, 3, 0, 0, 1]))
    got = ist.new_candidates(rows)
    assert np.array_equal(got, [1, 0, 2]), got


def test_compare_controls() -> None:
    # A reveal guess (change 5) that opened 1 square, with 4 proven moves
    # next of which 2 are new. Counting reveals (opened / next / new ->
    # change): 1/4/2 -> 1, 1/4/0 -> 9, 2/6/2 -> 13, 2/4/2 -> 21.
    reveal = me.ev_kind("reveal")
    n = 5
    table = {"size": np.zeros(n, dtype=int), "day": np.full(n, "2026-12-01", dtype=object),
             "guess": np.array([True, False, False, False, False]),
             "counting": np.array([False, True, True, True, True]), "kind": np.full(n, reveal),
             "opened": np.array([1.0, 1, 1, 2, 2]), "next_cands": np.array([4.0, 4, 4, 6, 4]),
             "next_new_cands": np.array([2.0, 2, 0, 2, 2]), "third": np.zeros(n, dtype=int)}
    for o, _ in me.OUTCOMES:
        for label, _ in ist.EVENT_OFFSETS:
            table[f"{o} {label}"] = np.array([5.0, 1, 9, 13, 21])
    got = nc.compare(table, np.random.default_rng(0))["top1"]["1"]
    want = {nc.CONTROLS[0]: 5 - 5.0, nc.CONTROLS[1]: 5 - 35 / 3, nc.CONTROLS[2]: 5 - 11.0, nc.CONTROLS[3]: 4.0}
    assert set(got) == set(want), got
    for name, value in want.items():
        assert math.isclose(got[name]["contrast"], value, abs_tol=1e-12), (name, got[name])


def test_common_cohort() -> None:
    # Guess A (change 5): opened 1, 4 proven next, 2 new; guess B (50): 1/4/3,
    # whose fine stratum has no counting reveal. Counting reveals 1/4/2 -> 1
    # and 1/4/0 -> 9. All guesses against the coarse control give
    # (5 + 50) / 2 - 5 = 22.5; on the primary's cohort (A only), 5 - 5 = 0,
    # and the primary itself 5 - 1 = 4.
    reveal = me.ev_kind("reveal")
    n = 4
    table = {"size": np.zeros(n, dtype=int), "day": np.full(n, "2026-12-01", dtype=object),
             "guess": np.array([True, True, False, False]), "counting": np.array([False, False, True, True]),
             "kind": np.full(n, reveal), "opened": np.ones(n), "next_cands": np.full(n, 4.0),
             "next_new_cands": np.array([2.0, 3, 2, 0]), "third": np.zeros(n, dtype=int)}
    for o, _ in me.OUTCOMES:
        for label, _ in ist.EVENT_OFFSETS:
            table[f"{o} {label}"] = np.array([5.0, 50, 1, 9])
    assert math.isclose(nc.compare(table, np.random.default_rng(0))["top1"]["1"][nc.CONTROLS[0]]["contrast"], 22.5)
    got = nc.common_cohort(table, np.random.default_rng(0))["top1"]["1"]
    assert set(got) == {nc.CONTROLS[0], nc.CONTROLS[3]}, got
    assert math.isclose(got[nc.CONTROLS[0]]["contrast"], 0.0, abs_tol=1e-12), got
    assert math.isclose(got[nc.CONTROLS[3]]["contrast"], 4.0), got
    assert got[nc.CONTROLS[0]]["matchedEvents"] == got[nc.CONTROLS[3]]["matchedEvents"] == 1, got


def main() -> None:
    test_new_candidates()
    test_compare_controls()
    test_common_cohort()
    print("test_new_candidates: ok")


if __name__ == "__main__":
    main()
