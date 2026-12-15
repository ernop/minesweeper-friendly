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
# A second approach whose correct clicks land further left.
APPROACH_LEFT = (-1, 0, 1)
LEFT_SHIFT = -0.12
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


def synthetic(rng: np.random.Generator, n: int, slip: dict[frozenset, float], lean: float | dict[frozenset, float],
              open_share: float = 1.0, approach: tuple = APPROACH, ended_share: float = 0.0,
              games: range = range(GAMES)) -> list[dict]:
    """Clicks cycling through the geometries of ``slip``, each a slip with
    that geometry's chance: a slip lands in the half facing one of its
    neighbors, a decision as correct clicks of ``approach`` do, ``lean``
    (per geometry if a dict) toward the right when the next move is on a
    neighbor (every other click). A share ``open_share`` of clicks may fire
    the replay label at all; a share ``ended_share`` ended the game."""
    geometries = list(slip)
    shift = LEFT_SHIFT if approach == APPROACH_LEFT else 0.0
    clicks = []
    for i in range(n):
        directions = geometries[i % len(geometries)]
        following = bool((i // len(geometries)) % 2)
        lean_here = lean[directions] if isinstance(lean, dict) else lean
        slipped = bool(rng.random() < slip[directions])
        if slipped:
            dx, dy = sorted(directions)[rng.integers(len(directions))]
            offset = landing(rng)
            if dx:
                offset[0] = dx * rng.uniform(0.02, 0.4999)
            if dy:
                offset[1] = dy * rng.uniform(0.02, 0.4999)
        else:
            offset = landing(rng, shift + (lean_here if following else 0.0))
        ended = bool(rng.random() < ended_share)
        clicks.append(dict(button=hs.KIND_REVEAL, approach=approach, directions=directions,
                           cell=int(hs.landing_cell(offset[None, :])[0]), game=games[i % len(games)],
                           next_neighbor=None if ended else following, open=bool(rng.random() < open_share),
                           slip=slipped))
    hs.annotate(clicks)
    return clicks


def truth(clicks: list[dict]) -> dict:
    identified = [c for c in clicks if c["directions"] in (RIGHT, RIGHT_DOWN)]
    if not any(c["directions"] == NONE for c in clicks):
        identified = [c for c in identified if c["next_neighbor"] is not None]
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
    reference_clicks += [(hs.KIND_REVEAL, APPROACH_LEFT, i % GAMES,
                          int(hs.landing_cell(landing(rng, LEFT_SHIFT)[None, :])[0])) for i in range(40000)]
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
    assert raw["replayLabelFiresUnidentified"] == sum(c["fires"] for c in plain if c["directions"] == ACROSS) > 0
    identified = [c for c in plain if c["directions"] in (RIGHT, RIGHT_DOWN)]
    weighted = 1 - sum(c["far"] for c in identified) / sum(reference.chances(hs.geometry(c))[0][0] for c in identified)
    assert abs(weighted - known["share"]) > 2 * TOLERANCE, 'the test must tell the share of clicks from a weighted rate'
    assert abs(raw["replayLabelPrecision"] - known["precision"]) < TOLERANCE, (raw, known)
    assert abs(raw["replayLabelRecall"] - known["recall"]) < 2 * TOLERANCE, (raw, known)
    # Decisions followed by a move to the neighbor lean toward it, in the
    # placebo as in the class: the raw share overstates, the calibrated share
    # recovers it, and so do the label's precision and recall. The lean
    # differs by geometry (none beside one neighbor, strong beside two), and
    # the class holds the geometries in another mix than the placebo (4 to 1
    # against 1 to 1). Clicks that ended the game are counted apart.
    lean = {RIGHT: 0.0, RIGHT_DOWN: 0.2}
    placebo = synthetic(rng, 40000, {RIGHT: 0.0, RIGHT_DOWN: 0.0}, lean)
    errors = (synthetic(rng, 24000, {RIGHT_DOWN: 0.6}, lean, open_share=0.7, ended_share=0.1) +
              synthetic(rng, 6000, {RIGHT: 0.2}, lean, open_share=0.7, ended_share=0.1))
    known = truth(errors)
    assert hs.estimate(errors, None, reference, draws)["slipShare"] > known["share"] + 2 * TOLERANCE
    calibrated = hs.estimate(errors, placebo, reference, draws, label=True)
    assert abs(calibrated["slipShare"] - known["share"]) < TOLERANCE, (calibrated, known)
    assert calibrated["slipShare95"][0] < known["share"] < calibrated["slipShare95"][1], (calibrated, known)
    assert abs(calibrated["replayLabelPrecision"] - known["precision"]) < TOLERANCE, (calibrated, known)
    assert abs(calibrated["replayLabelRecall"] - known["recall"]) < 2 * TOLERANCE, (calibrated, known)
    assert not calibrated["replayLabelRecallOutsideUnitRange"], calibrated
    assert calibrated["sameClicksRaw"]["identified"] == calibrated["identified"]
    assert calibrated["sameClicksRaw"]["slipShare"] > known["share"] + 2 * TOLERANCE
    assert calibrated["gameEnded"] == sum(c["next_neighbor"] is None for c in errors)
    assert calibrated["identified"] + calibrated["gameEnded"] == len(errors)
    assert abs(hs.estimate(placebo, placebo, reference, draws)["slipShare"]) < TOLERANCE
    # Slip-free clicks in the class's mix: the per-cell lean gives zero, a
    # lean pooled over directions (kept apart by kind of next move) does not.
    slip_free = (synthetic(rng, 16000, {RIGHT_DOWN: 0.0}, lean) + synthetic(rng, 4000, {RIGHT: 0.0}, lean))
    assert abs(hs.estimate(slip_free, placebo, reference, draws)["slipShare"]) < TOLERANCE
    r = lambda c: reference.chances(hs.geometry(c))[0][0]
    pooled_q = {following: sum(c["far"] for c in placebo if c["next_neighbor"] == following) /
                sum(r(c) for c in placebo if c["next_neighbor"] == following) for following in (False, True)}
    pooled = 1 - sum(c["far"] / (r(c) * pooled_q[c["next_neighbor"]]) for c in slip_free) / len(slip_free)
    assert abs(pooled) > 2 * TOLERANCE, ('the test must tell a per-cell lean from one pooled over directions', pooled)
    # Within one cell, the lean differs between two approaches whose
    # decisions land differently, and the class holds the approaches in
    # another mix than the placebo: the estimate misses, the approach check
    # shows by how much, and the lean taken per approach gives zero.
    mixed = (synthetic(rng, 20000, {RIGHT: 0.0}, 0.0) +
             synthetic(rng, 20000, {RIGHT: 0.0}, 0.4, approach=APPROACH_LEFT))
    tilted = (synthetic(rng, 4000, {RIGHT: 0.0}, 0.0) +
              synthetic(rng, 16000, {RIGHT: 0.0}, 0.4, approach=APPROACH_LEFT))
    checked = hs.approach_check(tilted, mixed, reference, draws)
    assert checked["identified"] == len(tilted)
    assert abs(checked["slipShareByApproach"]) < TOLERANCE, checked
    assert abs(checked["slipShare"]) > 2 * TOLERANCE, checked
    assert checked["slipShare"] == hs.estimate(tilted, mixed, reference, draws)["slipShare"], checked
    assert checked["difference95"][0] <= checked["difference"] <= checked["difference95"][1], checked
    assert not (checked["difference95"][0] < 0 < checked["difference95"][1]), checked
    # A cell needs MIN_PLACEBO placebo clicks: one fewer leaves its clicks
    # uncalibrated.
    aimed = [c for c in synthetic(rng, 400, {RIGHT: 0.2}, 0.0) if c["next_neighbor"]]
    enough = [c for c in synthetic(rng, 2 * hs.MIN_PLACEBO, {RIGHT: 0.0}, 0.0) if c["next_neighbor"]]
    assert len(enough) == hs.MIN_PLACEBO
    got = hs.estimate(aimed, enough, reference, draws)
    assert got["identified"] == len(aimed) and got["uncalibrated"] == 0, got
    got = hs.estimate(aimed, enough[1:], reference, draws)
    assert got["identified"] == 0 and got["uncalibrated"] == len(aimed) and "slipShare" not in got, got
    # Too few identified clicks for a share.
    few = [c for c in plain if c["directions"] == RIGHT][:hs.MIN_IDENTIFIED - 1]
    assert "slipShare" not in hs.estimate(few, None, reference, draws)
    assert "slipShare" in hs.estimate(few + [c for c in plain if c["directions"] == RIGHT][-1:], None, reference, draws)
    # The change between two groups of games, each against its own placebo.
    early, late = range(GAMES // 2), range(GAMES // 2, GAMES)
    first = synthetic(rng, 20000, {RIGHT: 0.2}, 0.1, games=early)
    last = synthetic(rng, 20000, {RIGHT: 0.4}, 0.1, games=late)
    placebos = (synthetic(rng, 20000, {RIGHT: 0.0}, 0.1, games=early), synthetic(rng, 20000, {RIGHT: 0.0}, 0.1, games=late))
    moved = hs.change(first, last, placebos, reference, draws)
    known_change = truth(last)["share"] - truth(first)["share"]
    # One draw's interval misses its truth 1 time in 20, so this checks the
    # error and that the change is told from none.
    assert abs(moved["change"] - known_change) < 2 * TOLERANCE, (moved, known_change)
    assert 0 < moved["change95"][0] <= moved["change"] <= moved["change95"][1], moved
    # Row 0 of the draws is the data as observed.
    assert draws.total(plain)[0] == len(plain)
    try:
        reference.chances((hs.KIND_REVEAL, (0, 0, 0), RIGHT))
    except ValueError as error:
        assert "fewer than" in str(error)
    else:
        raise AssertionError("an approach with too few reference clicks must be refused")


def check_proportion() -> None:
    half = np.array([0.5] + [0.4, 0.6] * 500)
    assert hs.proportion("x", half) == {"x": 0.5, "x95": [0.4, 0.6], "xOutsideUnitRange": False}
    # Wholly above 1: kept as estimated (not cut into a reversed interval) and flagged.
    above = hs.proportion("x", np.array([1.2] + [1.1, 1.3] * 500))
    assert above == {"x": 1.2, "x95": [1.1, 1.3], "xOutsideUnitRange": True}, above
    assert hs.proportion("x", np.array([-0.1] + [0.2] * 1000))["xOutsideUnitRange"]
    assert hs.proportion("x", np.array([0.9] + [0.8, 1.05] * 500))["xOutsideUnitRange"]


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
    check_proportion()
    check_excess()
    print("test_hand_slips: all checks passed")
