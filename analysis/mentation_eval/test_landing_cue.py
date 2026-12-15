"""Tests for landing_cue.py on hand-built rows.

Usage: .venv/bin/python test_landing_cue.py
"""
from __future__ import annotations

from types import SimpleNamespace

import numpy as np

import evaluate as ev
import landing_cue as lc

KEY = "9x9/10@standard"  # 9 squares wide
REVEAL, FLAG = ev.KINDS.index("reveal"), ev.KINDS.index("flag")


def board_rows() -> SimpleNamespace:
    # Game 1: a reveal of square 10 (column 1, row 1) landing 0.3 right and
    # 0.1 below its center; then a flag of square 20 (column 2, row 2) landing
    # 0.51 left of its center, a fraction past its edge; then one more move.
    # Game 2 starts beside square 20 but has no previous move.
    return SimpleNamespace(
        key=KEY, game=np.array([1, 1, 1, 2]), index=np.array([10, 20, 12, 21]),
        prev_index=np.array([0, 10, 20, 20]), kind=np.array([REVEAL, FLAG, REVEAL, REVEAL]),
        prev_kind=np.array([REVEAL, REVEAL, FLAG, FLAG]),
        action_xy=np.array([[1.8, 1.6], [1.99, 2.5], [3.5, 1.5], [3.5, 2.5]]),
        # Candidates: row 0 {11}; row 1 {11 right, 19 below, 20 below-right, 9 left, 30 two away};
        # row 2 {19 left, 21 right, 29 below}; row 3 {19, 21}.
        c_index=np.array([11, 11, 19, 20, 9, 30, 19, 21, 29, 19, 21]),
        offsets=np.array([0, 1, 6, 9, 11]))


def test_landing_columns() -> None:
    rows = board_rows()
    row_of = np.repeat(np.arange(4), np.diff(rows.offsets))
    columns, adjacent = lc.landing_columns(rows, row_of)
    reveal, flag = columns[:, REVEAL], columns[:, FLAG]
    # Row 0 has no previous move.
    assert columns[0].tolist() == [0, 0, 0, 0]
    # Row 1: after the reveal of 10, offset (0.3, 0.1) toward each neighbor.
    assert np.allclose(reveal[1:6], [0.3, 0.1, 0.4, -0.3, 0.0]), reveal[1:6]
    assert not flag[1:6].any()
    # Row 2: after the flag of 20, measured from 20's own center: 0.51 left,
    # so toward 19 (left) it is +0.51, toward 21 (right) -0.51, toward 29 (below) 0.
    assert np.allclose(flag[6:9], [0.51, -0.51, 0.0]), flag[6:9]
    assert not reveal[6:9].any()
    # Row 3 starts game 2: nothing carries over.
    assert not columns[9:].any()
    assert adjacent.tolist() == [False, True, True, False]


def test_checks() -> None:
    rows = board_rows()
    rows.prev_index = rows.prev_index.copy()
    rows.prev_index[2] = 21
    try:
        lc.previous_offset(rows)
    except ValueError as error:
        assert "prev_index" in str(error)
    else:
        raise AssertionError("a prev_index that is not the previous square must be refused")
    rows = board_rows()
    rows.prev_kind = rows.prev_kind.copy()
    rows.prev_kind[1] = FLAG
    try:
        lc.previous_offset(rows)
    except ValueError as error:
        assert "prev_kind" in str(error)
    else:
        raise AssertionError("a prev_kind that is not the previous kind must be refused")


def test_summary() -> None:
    # Held-out moves of games 1, 1, 2 of one size; the scope keeps the first two.
    parts = [("a", np.array([1, 1, 2]), np.array([True, True, False]), np.array([False, True, False]),
              np.array([True, True, True]))]
    got = lc.summary(parts, np.random.default_rng(0))
    assert (got["moves"], got["games"]) == (2, 1)
    assert (got["top1Base"], got["top1New"], got["top1Change"]) == (0.5, 1.0, 0.5)
    try:
        lc.summary([("a", np.array([1]), np.array([False]), np.array([True]), np.array([True]))], np.random.default_rng(0))
    except ValueError as error:
        assert "no held-out moves" in str(error)
    else:
        raise AssertionError("an empty scope must be refused")


if __name__ == "__main__":
    test_landing_columns()
    test_checks()
    test_summary()
    print("test_landing_cue: all checks passed")
