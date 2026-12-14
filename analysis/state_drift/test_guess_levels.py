"""Tests for guess_levels.py and change_table's offset-1 levels on hand-built moves.

Usage (from analysis/mentation_eval): .venv/bin/python ../state_drift/test_guess_levels.py
"""
from __future__ import annotations

import math

import numpy as np

import guess_levels as gl
import internal_state as ist
import matched_events as me
import test_matched_events as tme


def test_levels_in_change_table() -> None:
    moves, outcome_of, day_of, _ = tme.synthetic_moves(np.random.default_rng(4))
    moves[ist.KEYS[0]]["top1"][7] = np.nan  # the move before scored move 8 and after scored move 6
    table = me.change_table(moves, outcome_of, day_of)
    m = moves[ist.KEYS[0]]
    t = np.r_[5:25, 35:50]  # the scored moves of the first size's two games
    for o, _ in me.OUTCOMES:
        before, after = table[f"{o} before1"], table[f"{o} after1"]
        both = np.isfinite(m[o][t - 1]) & np.isfinite(m[o][t + 1])
        assert np.array_equal(np.isfinite(before), both) and np.array_equal(np.isfinite(after), both), o
        assert np.array_equal(before[both], m[o][t - 1][both]) and np.array_equal(after[both], m[o][t + 1][both]), o
        change = table[f"{o} 1"]
        assert np.array_equal(np.isfinite(change), both), o
        assert np.allclose(change[both], after[both] - before[both], rtol=0, atol=1e-12), o
    assert np.isnan(table["top1 before1"][8 - 5]) and np.isnan(table["top1 after1"][6 - 5])


def test_compare_splits_the_change() -> None:
    # One stratum: a reveal guess with before 1, after 0 and a counting reveal
    # with before 0.5, after 0.75: change -1 against +0.25, so -1.25 =
    # after (0 - 0.75) minus before (1 - 0.5).
    reveal = me.ev_kind("reveal")
    n = 2
    table = {"size": np.zeros(n, dtype=int), "day": np.full(n, "2026-12-01", dtype=object),
             "guess": np.array([True, False]), "counting": np.array([False, True]), "kind": np.full(n, reveal),
             "opened": np.ones(n), "next_cands": np.full(n, 3.0), "next_new_cands": np.ones(n),
             "third": np.zeros(n, dtype=int)}
    for o, _ in me.OUTCOMES:
        table[f"{o} before1"] = np.array([1.0, 0.5])
        table[f"{o} after1"] = np.array([0.0, 0.75])
        table[f"{o} 1"] = table[f"{o} after1"] - table[f"{o} before1"]
    got = gl.compare(table)["top1"]
    assert math.isclose(got["change"]["contrast"], -1.25) and math.isclose(got["before"]["contrast"], 0.5)
    assert math.isclose(got["after"]["contrast"], -0.75), got
    assert math.isclose(got["after"]["scaled"], -75.0), got

    table["top1 1"] = table["top1 1"] + np.array([0.1, 0.0])  # the guess's change only: the call must fail
    try:
        gl.compare(table)
    except ValueError as e:
        assert "is not after" in str(e), e
    else:
        raise AssertionError("expected ValueError when the change is not after minus before")


def main() -> None:
    test_levels_in_change_table()
    test_compare_splits_the_change()
    print("test_guess_levels: ok")


if __name__ == "__main__":
    main()
