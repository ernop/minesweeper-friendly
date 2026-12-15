"""Tests for hand_slips.py on hand-built rows and synthetic landings.

Usage: .venv/bin/python test_hand_slips.py
"""
from __future__ import annotations

from types import SimpleNamespace

import numpy as np

import hand_slips as hs

RIGHT = frozenset({(1, 0)})
APPROACH = (1, 0, 1)
SPREAD = 0.2
TOLERANCE = 0.03


def check_geometry() -> None:
    offsets = np.array([[0.3, 0.0], [-0.3, 0.0], [0.2, 0.2], [0.2, -0.2], [-0.2, 0.2]])
    assert hs.near_mask(offsets, RIGHT).tolist() == [True, False, True, True, False]
    # A diagonal neighbor's near region is the quarter at the shared corner.
    assert hs.near_mask(offsets, frozenset({(1, 1)})).tolist() == [False, False, True, False, False]
    assert hs.near_mask(offsets, frozenset({(1, 0), (-1, 0)})).tolist() == [True, True, True, True, True]
    # Square 12 on a 10-wide board, previous move 1 (column 1, row 0): left and above, one away.
    assert hs.approach_of(12, 1, 10) == (1, 1, 1)
    assert hs.approach_of(12, 12, 10) == (0, 0, 0)
    assert hs.approach_of(12, 15, 10) == (-1, 0, 2)
    assert hs.approach_of(12, 17, 10) == (-1, 0, 3)
    assert hs.approach_of(0, 99, 10) == (-1, -1, 3)


def check_rows_helpers() -> None:
    # One game on a 10-wide board: reveal 12 (pressed on 13), then reveal 13;
    # then a flag on 30, then an unflag; the last move ends the game.
    rows = SimpleNamespace(game=np.array([1, 1, 1, 1]), kind=np.array([hs.KIND_REVEAL, hs.KIND_REVEAL, hs.KIND_FLAG, hs.KIND_UNFLAG]),
                           index=np.array([12, 13, 30, 30]),
                           press_xy=np.array([[3.4, 1.5], [3.5, 1.5], [np.nan, np.nan], [np.nan, np.nan]]))
    assert hs.next_on_neighbor(rows, 0, 4, hs.KIND_REVEAL, 12, {13, 50}, 10) is True
    assert hs.next_on_neighbor(rows, 0, 4, hs.KIND_REVEAL, 12, {50}, 10) is False
    assert hs.next_on_neighbor(rows, 1, 4, hs.KIND_REVEAL, 13, {30}, 10) is False, 'another button is not a neighbor move'
    assert hs.next_on_neighbor(rows, 3, 4, hs.KIND_UNFLAG, 30, set(), 10) is None
    assert hs.pressed_on_of(rows, 0, hs.KIND_REVEAL, 12, {13}, 10) == "candidate"
    assert hs.pressed_on_of(rows, 0, hs.KIND_REVEAL, 12, set(), 10) == "other"
    assert hs.pressed_on_of(rows, 1, hs.KIND_REVEAL, 13, {12}, 10) is None, 'pressed where it was released'
    assert hs.pressed_on_of(rows, 2, hs.KIND_FLAG, 30, {31}, 10) is None


def landing(rng: np.random.Generator, n: int, shift: float = 0.0) -> np.ndarray:
    return np.clip(rng.normal(0, SPREAD, size=(n, 2)) + [shift, 0], -0.4999, 0.4999)


def synthetic(rng: np.random.Generator, n: int, slip: float, game_from: int, shift: float) -> list[dict]:
    """Clicks beside a candidate to the right: a share ``slip`` land in the
    right half (aimed at the neighbor), the rest as decisions; half are
    followed by a move to that neighbor, and those decisions land ``shift``
    toward it."""
    clicks = []
    for i in range(n):
        following = bool(i % 2)
        slipped = bool(rng.random() < slip)
        if slipped:
            offset = np.array([rng.uniform(0.02, 0.4999), np.clip(rng.normal(0, SPREAD), -0.4999, 0.4999)])
        else:
            offset = landing(rng, 1, shift if following else 0.0)[0]
        clicks.append(dict(button=hs.KIND_REVEAL, approach=APPROACH, directions=RIGHT, offset=offset,
                           game=game_from + i // 10, next_neighbor=following, slip=slipped))
    return clicks


def check_estimators() -> None:
    rng = np.random.default_rng(7)
    reference = {hs.KIND_REVEAL: {APPROACH: landing(rng, 40000)}, hs.KIND_FLAG: {}}
    # Decisions land like the reference: the raw share recovers the slip share.
    plain = synthetic(rng, 20000, 0.3, 0, 0.0)
    hs.far_chances(plain, reference)
    raw = hs.raw_summary(plain, rng)
    assert abs(raw["slipShare"] - 0.3) < TOLERANCE, raw
    assert raw["slipShare95"][0] < 0.3 < raw["slipShare95"][1], raw
    # Decisions followed by a move to the neighbor land toward it, in the
    # placebo as in the class: the raw share overstates, the calibrated share
    # recovers it, and a slip-free placebo calibrates to zero.
    placebo = synthetic(rng, 20000, 0.0, 10000, 0.12)
    errors = synthetic(rng, 20000, 0.3, 20000, 0.12)
    hs.far_chances(placebo + errors, reference)
    assert hs.raw_summary(errors, rng)["slipShare"] > 0.3 + 2 * TOLERANCE
    calibrated = hs.calibrated_share(errors, placebo, rng, label=True)
    assert abs(calibrated["calibratedSlipShare"] - 0.3) < TOLERANCE, calibrated
    assert calibrated["calibratedSlipShare95"][0] < 0.3 < calibrated["calibratedSlipShare95"][1], calibrated
    # The replay label's precision and recall match what the generated slips give.
    fired = [c for c in errors if c["fires"]]
    precision = sum(c["slip"] for c in fired) / len(fired)
    recall = sum(c["fires"] for c in errors if c["slip"]) / sum(c["slip"] for c in errors)
    assert abs(calibrated["replayLabelPrecision"] - precision) < 2 * TOLERANCE, (calibrated, precision)
    assert abs(calibrated["replayLabelRecall"] - recall) < 2 * TOLERANCE, (calibrated, recall)
    assert hs.replay_label_fires(np.array([[0.25, 0.1], [0.25, 0.25], [0.2, 0.0]]), RIGHT).tolist() == [True, False, False]
    itself = hs.calibrated_share(placebo, placebo, rng, label=True)
    assert abs(itself["calibratedSlipShare"]) < 1e-9 and "replayLabelPrecision" not in itself
    try:
        hs.far_chances([dict(plain[0], approach=(0, 0, 0))], reference)
    except ValueError as error:
        assert "fewer than" in str(error)
    else:
        raise AssertionError("an approach with too few reference clicks must be refused")


def check_excess() -> None:
    rng = np.random.default_rng(3)
    group = [dict(game=g, hit=g < 3) for g in range(10)]
    placebo = [dict(game=g, hit=g == 0) for g in range(20)]
    got = hs.excess_rate(group, placebo, lambda c: c["hit"], lambda c: True, rng)
    assert (got["rate"], got["placeboRate"], got["excess"]) == (0.3, 0.05, 0.25), got
    assert got["excess95"][0] <= 0.25 <= got["excess95"][1]


if __name__ == "__main__":
    check_geometry()
    check_rows_helpers()
    check_estimators()
    check_excess()
    print("test_hand_slips: all checks passed")
