"""Tests for hand_slips.py on hand-built rows and synthetic landings.

Usage: .venv/bin/python test_hand_slips.py
"""
from __future__ import annotations

from types import SimpleNamespace

import numpy as np

import hand_slips as hs

RIGHT = frozenset({(1, 0)})
RIGHT_DOWN = frozenset({(1, 0), (0, 1)})
ACROSS = frozenset({(1, 0), (-1, 0)})
NONE = frozenset()
APPROACH = (1, 0, 1)
SPREAD = 0.2
GAMES = 2000
TOLERANCE = 0.03


def far_of(offsets: list[list[float]], directions: frozenset) -> list[bool]:
    return hs.far_cells(directions)[hs.landing_cell(np.array(offsets))].tolist()


def fires_of(offsets: list[list[float]], directions: frozenset) -> list[bool]:
    return hs.label_cells(directions)[hs.landing_cell(np.array(offsets))].tolist()


def check_geometry() -> None:
    offsets = [[0.3, 0.0], [-0.3, 0.0], [0.2, 0.2], [0.2, -0.2], [-0.2, 0.2]]
    assert far_of(offsets, RIGHT) == [False, True, False, False, True]
    # A diagonal neighbor is near only in the quarter at the shared corner.
    assert far_of(offsets, frozenset({(1, 1)})) == [True, True, False, True, True]
    # Neighbors on opposite sides leave only the center line far.
    assert far_of(offsets, ACROSS) == [False] * 5
    assert far_of([[0.0, 0.3]], ACROSS) == [True]
    assert far_of(offsets, NONE) == [True] * 5
    # The replay label: within REPLAY_EDGE of an edge (inclusive), stepping onto a candidate.
    assert fires_of([[0.25, 0.1], [0.25, 0.25], [0.2, 0.0], [0.22, 0.0], [-0.3, 0.0]], RIGHT) == [True, False, False, True, False]
    assert fires_of([[0.25, 0.25]], frozenset({(1, 1)})) == [True]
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


def landing(rng: np.random.Generator, shift: float = 0.0) -> np.ndarray:
    return np.clip(rng.normal(0, SPREAD, size=2) + [shift, 0], -0.4999, 0.4999)


def synthetic(rng: np.random.Generator, n: int, slip: dict[frozenset, float], lean: float,
              open_share: float = 1.0) -> list[dict]:
    """Clicks cycling through the geometries of ``slip``, each a slip with
    that geometry's chance: a slip lands in the half facing one of its
    neighbors, a decision as correct clicks do, ``lean`` toward the right
    when the next move is on a neighbor (every other click). A share
    ``open_share`` of clicks may fire the replay label at all."""
    geometries = list(slip)
    clicks = []
    for i in range(n):
        directions = geometries[i % len(geometries)]
        following = bool((i // len(geometries)) % 2)
        slipped = bool(rng.random() < slip[directions])
        if slipped:
            dx, dy = sorted(directions)[rng.integers(len(directions))]
            offset = landing(rng)
            if dx:
                offset[0] = dx * rng.uniform(0.02, 0.4999)
            if dy:
                offset[1] = dy * rng.uniform(0.02, 0.4999)
        else:
            offset = landing(rng, lean if following else 0.0)
        clicks.append(dict(button=hs.KIND_REVEAL, approach=APPROACH, directions=directions,
                           cell=int(hs.landing_cell(offset[None, :])[0]), game=i % GAMES,
                           next_neighbor=following, open=bool(rng.random() < open_share), slip=slipped))
    hs.annotate(clicks)
    return clicks


def truth(clicks: list[dict]) -> dict:
    identified = [c for c in clicks if c["directions"] in (RIGHT, RIGHT_DOWN)]
    fired = [c for c in identified if c["fires"]]
    slips = [c for c in identified if c["slip"]]
    return {"share": len(slips) / len(identified),
            "ofClass": len(slips) / (len(identified) + sum(not c["directions"] for c in clicks)),
            "precision": sum(c["slip"] for c in fired) / len(fired),
            "recall": sum(c["fires"] for c in slips) / len(slips)}


def check_estimators() -> None:
    rng = np.random.default_rng(7)
    reference_clicks = [(hs.KIND_REVEAL, APPROACH, i % GAMES, int(hs.landing_cell(landing(rng)[None, :])[0]))
                        for i in range(40000)]
    draws = hs.Draws(list(range(GAMES)), rng)
    reference = hs.Reference(reference_clicks, draws)
    slips = {RIGHT: 0.2, RIGHT_DOWN: 0.6, NONE: 0.0, ACROSS: 0.5}
    # Decisions land as correct clicks: the raw share recovers the share of
    # clicks even though the two geometries slip at different rates (a
    # far-chance-weighted rate would not), and the label's precision and
    # recall come out right with the label shut for some clicks.
    plain = synthetic(rng, 40000, slips, 0.0, open_share=0.7)
    raw = hs.estimate(plain, None, reference, draws, label=True)
    known = truth(plain)
    assert abs(raw["slipShare"] - known["share"]) < TOLERANCE, (raw, known)
    assert raw["slipShare95"][0] < known["share"] < raw["slipShare95"][1], (raw, known)
    assert abs(raw["slipShareOfClass"] - known["ofClass"]) < TOLERANCE, (raw, known)
    assert raw["noCandidate"] == 10000 and raw["unidentified"] == 10000
    identified = [c for c in plain if c["directions"] in (RIGHT, RIGHT_DOWN)]
    weighted = 1 - sum(c["far"] for c in identified) / sum(reference.chances(hs.geometry(c))[0][0] for c in identified)
    assert abs(weighted - known["share"]) > 2 * TOLERANCE, 'the test must tell the share of clicks from a weighted rate'
    assert abs(raw["replayLabelPrecision"] - known["precision"]) < TOLERANCE, (raw, known)
    assert abs(raw["replayLabelRecall"] - known["recall"]) < 2 * TOLERANCE, (raw, known)
    # Decisions followed by a move to the neighbor lean toward it, in the
    # placebo as in the class: the raw share overstates, the calibrated share
    # recovers it, and so do the label's precision and recall.
    placebo = synthetic(rng, 40000, {RIGHT: 0.0, RIGHT_DOWN: 0.0}, 0.12)
    errors = synthetic(rng, 40000, {RIGHT: 0.2, RIGHT_DOWN: 0.6}, 0.12, open_share=0.7)
    known = truth(errors)
    assert hs.estimate(errors, None, reference, draws)["slipShare"] > known["share"] + 2 * TOLERANCE
    calibrated = hs.estimate(errors, placebo, reference, draws, label=True)
    assert abs(calibrated["slipShare"] - known["share"]) < TOLERANCE, (calibrated, known)
    assert calibrated["slipShare95"][0] < known["share"] < calibrated["slipShare95"][1], (calibrated, known)
    assert abs(calibrated["replayLabelPrecision"] - known["precision"]) < TOLERANCE, (calibrated, known)
    assert abs(calibrated["replayLabelRecall"] - known["recall"]) < 2 * TOLERANCE, (calibrated, known)
    assert abs(hs.estimate(placebo, placebo, reference, draws)["slipShare"]) < TOLERANCE
    # Row 0 of the draws is the data as observed.
    assert draws.total(plain)[0] == len(plain)
    try:
        reference.chances((hs.KIND_REVEAL, (0, 0, 0), RIGHT))
    except ValueError as error:
        assert "fewer than" in str(error)
    else:
        raise AssertionError("an approach with too few reference clicks must be refused")


def check_excess() -> None:
    draws = hs.Draws(list(range(20)), np.random.default_rng(3))
    group = [dict(game=g, hit=g < 3) for g in range(10)]
    placebo = [dict(game=g, hit=g == 0) for g in range(20)]
    got = hs.excess_rate(group, placebo, lambda c: c["hit"], lambda c: True, draws)
    assert (got["rate"], got["placeboRate"], got["excess"]) == (0.3, 0.05, 0.25), got


if __name__ == "__main__":
    check_geometry()
    check_rows_helpers()
    check_estimators()
    check_excess()
    print("test_hand_slips: all checks passed")
