"""Known answers for two_stage_window.py's window rule and stage row counts
(no data needed)."""
from __future__ import annotations

import pathlib
import sys
from types import SimpleNamespace

import numpy as np

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import two_stage_window as tw  # noqa: E402


def test_window_logit_games() -> None:
    ended = np.array([1, 2, 3, 4, 5])
    rows = np.array([3, 4, 2, 5, 6])
    # Cap 13: newest first 6 (game 5), +5 = 11 (game 4), +2 = 13 (game 3), +4 > 13 stops.
    # Window games 3, 4, 5; the logit's are the older floor(3 * 0.8) = 2: games 3 and 4.
    assert tw.window_logit_games(ended, rows, 13, 0.8).tolist() == [3, 4]
    # A cap that fits every game keeps them all, and the logit the older 4 of 5.
    assert tw.window_logit_games(ended, rows, 100, 0.8).tolist() == [1, 2, 3, 4]
    # A game without rows stays in the window and counts toward the split, as in the app:
    # games 3 (0 rows), 4 and 5 fit in 11; floor(3 * 0.8) = 2 logit games: 3 and 4.
    assert tw.window_logit_games(ended, np.array([3, 4, 0, 5, 6]), 11, 0.8).tolist() == [3, 4]
    try:
        tw.window_logit_games(np.array([1, 3, 2]), np.array([1, 1, 1]), 10, 0.8)
    except ValueError:
        pass
    else:
        raise AssertionError("an unsorted inventory must raise")


def test_training_inventory() -> None:
    steps_games = {"games": [
        {"key": "a", "endedAt": 5, "rows": 2, "status": "replayed"},
        {"key": "a", "endedAt": 2, "rows": 0, "status": "replayed"},
        {"key": "b", "endedAt": 3, "rows": 4, "status": "replayed"},
        {"key": "a", "endedAt": 9, "rows": 7, "status": "replayed"},
    ]}
    ended, rows = tw.training_inventory(steps_games, "a", 9)
    assert ended.tolist() == [2, 5] and rows.tolist() == [0, 2]
    steps_games["games"].append({"key": "a", "endedAt": 1, "rows": 0, "status": "no-trace"})
    try:
        tw.training_inventory(steps_games, "a", 9)
    except ValueError:
        pass
    else:
        raise AssertionError("a training game that was not replayed must raise")


def test_stage_fit_rows() -> None:
    # Row 0: 3 candidates, the first two local, move on candidate 0 (a stay with 2 local).
    # Row 1: 3 candidates, one local, move on candidate 0 (a stay with 1 local: not fitted).
    # Row 2: 3 candidates, two jumps, move on candidate 2 (a jump with 2 jumps).
    # Row 3: 2 candidates, one jump, move on candidate 1 (a jump with 1 jump: not fitted).
    # Row 4: move off every candidate (target -1).
    # Row 5: like row 0 but outside the fit rows.
    is_jump = np.array([0, 0, 1, 0, 1, 1, 0, 1, 1, 0, 1, 0, 0, 1, 0, 0, 1], dtype=bool)
    rows = SimpleNamespace(offsets=np.array([0, 3, 6, 9, 11, 14, 17]), target=np.array([0, 0, 2, 1, -1, 0]))
    fit = np.array([True, True, True, True, True, False])
    assert tw.stage_fit_rows(rows, is_jump, fit) == (1, 1)


def test_rule_from_next_move() -> None:
    cap, share = tw.readout_window_rule()
    assert cap == 20000 and share == 0.8, (cap, share)


if __name__ == "__main__":
    test_window_logit_games()
    test_training_inventory()
    test_stage_fit_rows()
    test_rule_from_next_move()
    print("test_two_stage_window: ok")
