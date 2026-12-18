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
    # One game in scope: every bootstrap draw is that game, so the interval
    # is its own change, untouched by game 2 outside the scope.
    assert got["top1ChangeCi95"] == [0.5, 0.5], got
    # Games, not moves, are resampled: game 1 gains on 3 moves, game 2 on
    # none of 1. Drawing both twice gives 0 or 1 a quarter of the time each,
    # so the interval is [0, 1]; resampling the 4 moves would give [0.25, 1].
    uneven = [("a", np.array([1, 1, 1, 2]), np.ones(4, dtype=bool), np.zeros(4, dtype=bool),
               np.array([True, True, True, False]))]
    got = lc.summary(uneven, np.random.default_rng(0))
    assert (got["moves"], got["games"], got["top1Change"], got["top1ChangeCi95"]) == (4, 2, 0.75, [0.0, 1.0]), got
    # Two board sizes with the same game id are separate clusters: merged,
    # the interval would be the single game's [0.5, 0.5].
    sizes = [("a", np.array([7]), np.array([True]), np.array([False]), np.array([True])),
             ("b", np.array([7]), np.array([True]), np.array([False]), np.array([False]))]
    got = lc.summary(sizes, np.random.default_rng(0))
    assert (got["games"], got["top1ChangeCi95"]) == (2, [0.0, 1.0]), got
    # Pooled, not equal-weighted: the share of moves in the drawn games. Eight
    # games, the odd ones gaining on 4 moves, the even ones on none of 1: the
    # interval is [4/11, 28/29], where averaging game means would give
    # [0.125, 0.875].
    games = np.array([g for g in range(1, 9) for _ in range(4 if g % 2 else 1)])
    pooled = [("a", games, np.ones(20, dtype=bool), np.zeros(20, dtype=bool), games % 2 == 1)]
    assert np.allclose(lc.summary(pooled, np.random.default_rng(0))["top1ChangeCi95"], [4 / 11, 28 / 29])
    try:
        lc.summary([("a", np.array([1]), np.array([False]), np.array([True]), np.array([True]))], np.random.default_rng(0))
    except ValueError as error:
        assert "no held-out moves" in str(error)
    else:
        raise AssertionError("an empty scope must be refused")


def isolation_rows() -> tuple[SimpleNamespace, np.ndarray, np.ndarray]:
    """Fifteen one-move games with two candidates scoring +x and -x: the
    first six (training) mostly play the +1 candidate, the last nine (held
    out) mostly the -1 one. Returns the rows, the held-out mask, and the
    feature matrix logit_features stands in for."""
    games = np.arange(1, 16)
    target = np.array([0, 0, 0, 0, 0, 1] + [1] * 8 + [0])
    c_index = np.tile([10, 40], 15)
    rows = SimpleNamespace(
        key=KEY, game=games, target=target, offsets=np.arange(0, 31, 2), c_index=c_index,
        index=c_index[np.arange(15) * 2 + target], prev_index=np.zeros(15, dtype=int),
        kind=np.full(15, REVEAL), prev_kind=np.full(15, REVEAL), action_xy=np.full((15, 2), 0.5))
    return rows, games >= 7, np.tile([[1.0], [-1.0]], (15, 1))


def test_landing_cue_reaches_the_fit() -> None:
    # Ten two-move games: a reveal of square 40 landing 0.3 right of its
    # center, then a choice between 39 (left) and 41 (right). The base
    # features are all zero, so only the landing toward each candidate can
    # tell them apart: the training games mostly go right, and +landing
    # picks 41 on every held-out second move with a positive reveal weight,
    # while base ties (ties count against it) and hits none.
    second = np.tile([False, True], 10)
    target = second.astype(int)
    target[11] = 0  # game 6, in training, goes left once
    rows = SimpleNamespace(
        key=KEY, game=np.repeat(np.arange(1, 11), 2), target=target, offsets=np.arange(0, 41, 2),
        c_index=np.tile([40, 70, 39, 41], 10), index=np.where(second, np.where(target == 1, 41, 39), 40),
        prev_index=np.where(second, 40, 0), kind=np.full(20, REVEAL), prev_kind=np.full(20, REVEAL),
        action_xy=np.tile([[4.8, 4.5]], (20, 1)))
    row_of = np.repeat(np.arange(20), 2)
    real = ev.logit_features
    ev.logit_features = lambda _rows: (np.zeros((40, 1)), ["x"], ["group"], row_of)
    try:
        test_rows, hits, adjacent, weights = lc.held_out_hits(rows, rows.game >= 7)
    finally:
        ev.logit_features = real
    assert test_rows.tolist() == list(range(12, 20)), test_rows
    assert hits["base"].tolist() == [False] * 8, hits["base"]
    assert hits["+landing"].tolist() == [False, True] * 4, hits["+landing"]
    assert adjacent.tolist() == [False, True] * 4, adjacent
    assert weights[REVEAL] > 0 and np.count_nonzero(weights) == 1, weights


def test_held_out_isolation() -> None:
    # Fit on the training games, the model plays +1 and hits only the last
    # held-out move; fit on the held-out games, or on every game, it plays
    # -1 and hits the other eight instead.
    rows, test, x = isolation_rows()
    row_of = np.repeat(np.arange(15), 2)
    real = ev.logit_features
    ev.logit_features = lambda _rows: (x, ["x"], ["group"], row_of)
    try:
        test_rows, hits, adjacent, weights = lc.held_out_hits(rows, test)
    finally:
        ev.logit_features = real
    assert test_rows.tolist() == list(range(6, 15)), test_rows
    for name in lc.MODELS:
        assert hits[name].tolist() == [False] * 8 + [True], (name, hits[name])
    # No previous move in a one-move game: no landing column, no weight on it.
    assert not adjacent.any() and weights.tolist() == [0.0] * len(ev.KINDS), (adjacent, weights)


if __name__ == "__main__":
    test_landing_columns()
    test_checks()
    test_summary()
    test_held_out_isolation()
    test_landing_cue_reaches_the_fit()
    print("test_landing_cue: all checks passed")
