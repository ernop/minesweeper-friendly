"""Known answers for two_stage_window.py's window rule (no data needed)."""
from __future__ import annotations

import pathlib
import sys

import numpy as np

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import two_stage_window as tw  # noqa: E402


def test_window_mask() -> None:
    # Games (finish times) 1..5 with 3, 4, 2, 5, 6 rows; game 6 (2 rows) is not training.
    game = np.repeat([1, 2, 3, 4, 5, 6], [3, 4, 2, 5, 6, 2])
    train = game <= 5
    # Cap 13: newest first 6 (game 5), +5 = 11 (game 4), +2 = 13 (game 3), +4 > 13 stops.
    # Window games 3, 4, 5; the logit's are the older floor(3 * 0.8) = 2: games 3 and 4.
    mask = tw.window_mask(game, train, 13, 0.8)
    assert np.array_equal(mask, np.isin(game, [3, 4])), mask
    # A cap that fits every training game keeps them all, and the logit the older 4 of 5.
    assert np.array_equal(tw.window_mask(game, train, 100, 0.8), np.isin(game, [1, 2, 3, 4]))
    # Never a row outside training, even when the cap would reach it.
    assert not (tw.window_mask(game, train, 100, 1.0) & ~train).any()


def test_rule_from_next_move() -> None:
    cap, share = tw.readout_window_rule()
    assert cap == 20000 and share == 0.8, (cap, share)


if __name__ == "__main__":
    test_window_mask()
    test_rule_from_next_move()
    print("test_two_stage_window: ok")
