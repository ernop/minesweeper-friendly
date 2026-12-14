"""Tests for proven_moves.py on hand-built moves.

Usage (from analysis/mentation_eval): .venv/bin/python ../state_drift/test_proven_moves.py
"""
from __future__ import annotations

import math

import numpy as np

import internal_state as ist
import matched_events as me
import proven_moves as pm


def test_next_cands() -> None:
    # Rows of game 1 hold 2, 0, and 3 candidates; game 2's one row holds 1.
    offsets = np.array([0, 2, 2, 5, 6])
    got = ist.next_row_values(np.array([1, 1, 1, 2]), np.diff(offsets))
    assert np.array_equal(got[:2], [0, 3]) and np.isnan(got[2:]).all(), got


def test_compare_controls() -> None:
    # A reveal guess (change 5) that opened 1 square with 2 proven moves
    # next; counting reveals: opened 1 / 2 next (change 1), opened 1 / 7 next
    # (21), opened 3 / 2 next (11); a flag guess (100) is neither.
    reveal, flag = me.ev_kind("reveal"), me.ev_kind("flag")
    n = 5
    table = {"size": np.zeros(n, dtype=int), "day": np.full(n, "2026-12-01", dtype=object),
             "guess": np.array([True, False, False, False, True]),
             "counting": np.array([False, True, True, True, False]),
             "kind": np.array([reveal, reveal, reveal, reveal, flag]),
             "opened": np.array([1.0, 1, 1, 3, 0]), "next_cands": np.array([2.0, 2, 7, 2, 2]),
             "third": np.zeros(n, dtype=int)}
    for o, _ in me.OUTCOMES:
        for label, _ in ist.EVENT_OFFSETS:
            table[f"{o} {label}"] = np.array([5.0, 1, 21, 11, 100])
    got = pm.compare(table, np.random.default_rng(0))["move_tempo"]["2"]
    want = {pm.CONTROLS[0]: 5 - 11.0, pm.CONTROLS[1]: 5 - 6.0, pm.CONTROLS[2]: 4.0, pm.CONTROLS[3]: 4.0}
    assert set(got) == set(want), got
    for name, value in want.items():
        assert math.isclose(got[name]["contrast"], value), (name, got[name])
        assert got[name]["events"] == 1, (name, got[name])


def main() -> None:
    test_next_cands()
    test_compare_controls()
    print("test_proven_moves: ok")


if __name__ == "__main__":
    main()
