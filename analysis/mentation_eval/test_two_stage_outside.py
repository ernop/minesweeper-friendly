"""Known answers for two_stage_outside.py's helpers (no data needed)."""
from __future__ import annotations

import pathlib
import sys

import numpy as np

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import two_stage_outside as to  # noqa: E402


def test_outside_games() -> None:
    window = np.array([10, 20, 30, 40, 50])
    logit = window[:3]
    # Game 40 started at 25, before the last logit game (30) ended: left out, as in nextMoveFitSplit.
    # Game 50 started at 30: kept. A game without rows (no start) is left out.
    assert to.outside_games(window, logit, {10: 1, 20: 11, 30: 21, 40: 25, 50: 30}).tolist() == [50]
    assert to.outside_games(window, logit, {10: 1, 20: 11, 30: 21, 40: 31, 50: 41}).tolist() == [40, 50]
    for start_of in ({10: 1, 20: 11, 30: 21, 40: 25, 50: 29}, {10: 1, 20: 11, 30: 21}):
        try:
            to.outside_games(window, logit, start_of)
        except ValueError:
            pass
        else:
            raise AssertionError("no outside-model game must raise")


def test_contrast() -> None:
    # Two games; hybrid loses 0.1 less per position on game 1 (2 positions) and 0.4 more on game 2 (1 position).
    base = [{"game": np.array([1, 1, 2]), "row": np.array([0, 1, 2]), "logP": np.array([-1.0, -1.0, -1.0])}]
    hybrid = [{"game": np.array([1, 1, 2]), "row": np.array([0, 1, 2]), "logP": np.array([-0.9, -0.9, -1.4])}]
    c = to.contrast(base, hybrid, np.random.default_rng(0))
    assert c["games"] == 2 and c["positions"] == 3
    assert abs(c["logLossChange"] - (0.4 - 0.2) / 3) < 1e-12, c
    lo, hi = c["interval"]
    assert lo <= c["logLossChange"] <= hi and lo >= -0.1 - 1e-12 and hi <= 0.4 + 1e-12
    hybrid[0]["row"] = np.array([0, 1, 3])
    try:
        to.contrast(base, hybrid, np.random.default_rng(0))
    except RuntimeError:
        pass
    else:
        raise AssertionError("readouts scored on different positions must raise")


if __name__ == "__main__":
    test_outside_games()
    test_contrast()
    print("test_two_stage_outside: ok")
