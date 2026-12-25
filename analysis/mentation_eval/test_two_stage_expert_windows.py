"""Known answers for two_stage_expert_windows.py's blocks and paired
contrast, and evaluate.row_range's bounds (no data needed)."""
from __future__ import annotations

import pathlib
import sys
from types import SimpleNamespace

import numpy as np

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import evaluate as ev  # noqa: E402
import two_stage_expert_windows as tx  # noqa: E402


def raises(fn, text: str) -> None:
    try:
        fn()
    except ValueError as e:
        assert text in str(e), str(e)
    else:
        raise AssertionError(f"expected a ValueError with {text!r}")


def test_blocks() -> None:
    assert tx.blocks([5, 6, 7, 8, 9], 2) == [[5, 6], [7, 8], [9]]
    assert tx.blocks([5, 6], 4) == [[5, 6]]
    raises(lambda: tx.blocks([1], 0), "block size")


def test_block_range() -> None:
    rows = SimpleNamespace(game=np.array([1, 1, 2, 3, 3, 3, 4]))
    # From game 2's first row through game 3's last.
    assert tx.block_range(rows, 2, [3]) == (2, 6)
    assert tx.block_range(rows, 1, [3, 4]) == (0, 7)
    # A block in start order whose last-starting game finished first still reaches its last row.
    assert tx.block_range(rows, 2, [4, 3]) == (2, 7)
    raises(lambda: tx.block_range(rows, 2, [3, 9]), "must have rows")
    raises(lambda: tx.block_range(rows, 9, [3]), "must have rows")


def test_paired_contrast() -> None:
    # Two games: game 0 has moves 0-1, game 1 has move 2. new - old = -0.3, -0.1, +0.1.
    game_of = np.array([0, 0, 1])
    new = {"nll": np.array([1.0, 1.0, 1.0]), "top1": np.array([1.0, 0.0, 1.0])}
    old = {"nll": np.array([1.3, 1.1, 0.9]), "top1": np.array([0.0, 0.0, 1.0])}
    # Resamples: both games once; game 0 twice; game 1 twice, twice.
    picks = np.array([[0, 1], [0, 0], [1, 1], [1, 1]])
    c = tx.paired_contrast(game_of, picks, new, old, 0.5)
    assert abs(c["nllChange"] - (-0.1)) < 1e-12
    # Draws: (-0.4 + 0.1) / 3 = -0.1; -0.8 / 4 = -0.2; 0.2 / 2 = 0.1, twice. Quartiles of those.
    lo, hi = np.quantile([-0.1, -0.2, 0.1, 0.1], [0.25, 0.75])
    assert hi > 0.05
    assert np.allclose(c["interval"], [lo, hi])
    assert abs(c["top1Change"] - 1 / 3) < 1e-12 and c["intervalBelowZero"] is False


def test_logit_games() -> None:
    ended = np.array([1, 2, 3, 4, 5, 6])
    counts = np.array([5, 5, 5, 5, 5, 5])
    # App window of cap 10: games 5 and 6; its logit floor(2 * 0.8) = 1 game (5), its outside game 6.
    assert tx.logit_games(ended, counts, 10, 10, 0.8, "app").tolist() == [5]
    # Cap 20 split as the app splits it: window 3-6, logit the older floor(4 * 0.8) = 3: games 3-5.
    assert tx.logit_games(ended, counts, 20, 10, 0.8, "app").tolist() == [3, 4, 5]
    # Cap 20 with the app window's outside game (6) fixed: every older window game, 3-5.
    assert tx.logit_games(ended, counts, 20, 10, 0.8, "fixed outside").tolist() == [3, 4, 5]
    # Cap 30: window 1-6; the app split gives floor(6 * 0.8) = 4 games (1-4), dropping game 5,
    # while the fixed outside keeps 1-5.
    assert tx.logit_games(ended, counts, 30, 10, 0.8, "app").tolist() == [1, 2, 3, 4]
    assert tx.logit_games(ended, counts, 30, 10, 0.8, "fixed outside").tolist() == [1, 2, 3, 4, 5]
    raises(lambda: tx.logit_games(ended, counts, 30, 10, 0.8, "other"), "split")


def test_row_range_bounds() -> None:
    rows = SimpleNamespace(k=np.arange(4), game=np.array([1, 1, 2, 2]))
    raises(lambda: ev.row_range(rows, 1, 4), "splits a game")
    raises(lambda: ev.row_range(rows, 0, 3), "splits a game")
    raises(lambda: ev.row_range(rows, 2, 2), "is not inside")
    raises(lambda: ev.row_range(rows, 0, 5), "is not inside")


if __name__ == "__main__":
    test_blocks()
    test_block_range()
    test_paired_contrast()
    test_logit_games()
    test_row_range_bounds()
    print("test_two_stage_expert_windows: ok")
