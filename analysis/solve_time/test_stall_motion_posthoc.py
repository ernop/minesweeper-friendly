"""Tests for stall_motion_posthoc.py on hand-built games.

Usage (from analysis/mentation_eval): .venv/bin/python ../solve_time/test_stall_motion_posthoc.py
"""
from __future__ import annotations

import numpy as np

import stall_motion as sm
import stall_motion_posthoc as ph
from test_stall_motion import game, hand_game, raises, row
from test_stalls import INT, W


def test_easy_moves() -> None:
    m = ph.easy_moves([hand_game()], 3000)
    # Moves 1-3 as in choice_rows; move 4's stall was interrupted, move 5 had no counting move.
    # Squares 0 -> 20 -> 21 -> 60 on a 16-wide board: 4, 1, and 7 squares apart.
    assert list(m["category"]) == ["area switch", "local, counting on offer", "area switch"]
    assert list(m["stalled"]) == [False, True, True]
    assert list(m["playedCounting"]) == [True, True, True]
    assert list(m["leftBehind"]) == [False, False, True]
    # Counting ages per move: [0], [0, 5], [6, 1]: a young candidate on offer each time.
    assert list(m["youngOnOffer"]) == [True, True, True]
    c = sm.choice_rows([hand_game()], 3000)
    assert list(c["stalled"]) == list(m["stalled"][m["playedCounting"]])
    # A move played off the candidates keeps its row, without a counting move.
    rows = [row(1, 20, 0, [20, 0], prev_t=0, t=500), row(2, 77, 20, [21, 0], target=-1, prev_t=500, t=6000)]
    m = ph.easy_moves([game(INT, 1, "d1", rows, [[600, 5900, 2, 0, 0, 0]], [[0], [3]], {})], 3000)
    assert list(m["playedCounting"]) == [True, False] and list(m["leftBehind"]) == [False, False]
    assert list(m["youngOnOffer"]) == [True, True]  # age 3 is young
    assert list(m["category"]) == ["area switch", "area switch"]


def test_by_category() -> None:
    # Two days, each with a stalled and an unstalled move per category; the young cut
    # keeps the moves with a young candidate on offer (the first three on each day).
    row_ = [("area switch", True, True, True, True), ("area switch", False, True, False, True),
            ("local, counting on offer", True, True, False, True), ("local, counting on offer", False, True, True, False),
            ("area switch", False, False, False, False), ("local, counting on offer", True, True, True, False)]
    rows = row_ * 2
    m = {"day": np.array(["a"] * 6 + ["b"] * 6, dtype=object), "key": np.array([INT] * 12, dtype=object),
         "category": np.array([r[0] for r in rows], dtype=object)}
    for i, name in enumerate(("stalled", "playedCounting", "leftBehind", "youngOnOffer"), start=1):
        m[name] = np.array([r[i] for r in rows], dtype=bool)
    r = ph.by_category(m, np.random.default_rng(1), ("both",))
    assert set(r) == {*sm.EASY, "both"} and "leftBehindWithYoungOnOffer" not in r[sm.AREA_SWITCH]
    both = r["both"]["leftBehindAfterStallMinusNoStall"]
    # Counting moves: stalled 3 per day (2 left behind), unstalled 2 per day (1 left behind).
    assert (both["inGroup"], both["rest"]) == (6, 4) and np.isclose(both["value"], 100 * (2 / 3 - 1 / 2))
    young = r["both"]["leftBehindWithYoungOnOffer"]
    assert (young["inGroup"], young["rest"]) == (4, 2) and np.isclose(young["value"], 100 * (1 / 2 - 0))
    counting = r[sm.AREA_SWITCH]["countingMoveAfterStallMinusNoStall"]
    assert (counting["inGroup"], counting["rest"]) == (2, 4) and np.isclose(counting["value"], 100 * (1 - 1 / 2))


def test_check_against_run() -> None:
    m = ph.easy_moves([hand_game()], 3000)
    p3 = {"inGroup": 2, "rest": 1, "value": 50.0}
    ph.check_against_run(m, {"primary": {ph.P3_NAME: p3}})
    raises(lambda: ph.check_against_run(m, {"primary": {ph.P3_NAME: p3 | {"rest": 2}}}), "differ from the run")
    raises(lambda: ph.check_against_run(m, {"primary": {ph.P3_NAME: p3 | {"value": 49.0}}}), "differ from the run")


def test_path_summary() -> None:
    motion = lambda path: {"path": path, "excursion": 0.0, "radius": 0.0, "layoutChanged": False}  # noqa: E731
    stalls = [{"category": sm.AREA_SWITCH, "motion": motion(p)} for p in (0.5, 2.0, 4.0, 12.0)]
    stalls.append({"category": sm.AREA_SWITCH, "motion": motion(50.0) | {"layoutChanged": True}})
    stalls.append({"category": sm.EASY[1], "motion": motion(1.0)})
    s = ph.path_summary(stalls)
    assert s[sm.AREA_SWITCH]["stalls"] == 4
    assert np.allclose(s[sm.AREA_SWITCH]["pathCellsQuartiles"], np.percentile([0.5, 2.0, 4.0, 12.0], [25, 50, 75]))
    assert s[sm.AREA_SWITCH]["shareUnder"] == {"1": 25.0, "3": 50.0, "10": 75.0}
    assert s[sm.EASY[1]]["shareUnder"]["1"] == 0.0


def main() -> None:
    assert W == sm.sl.DIMS[INT][0]
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
    print("test_stall_motion_posthoc: ok")


if __name__ == "__main__":
    main()
