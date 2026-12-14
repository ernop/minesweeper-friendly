"""Tests for prev_guess.py on hand-built rows.

Usage: .venv/bin/python test_prev_guess.py
"""
from __future__ import annotations

import math
from types import SimpleNamespace

import numpy as np

import evaluate as ev
import prev_guess as pg


def test_prev_reveal_guess() -> None:
    # Game 1: a reveal guess, a counting reveal, a flag guess, a move; game 2
    # starts after a reveal guess that ended game 1's rows (no carry-over).
    guess, counting = ev.TIERS.index("guess"), ev.TIERS.index("counting")
    reveal, flag = ev.KINDS.index("reveal"), ev.KINDS.index("flag")
    rows = SimpleNamespace(game=np.array([1, 1, 1, 1, 1, 2, 2]),
                           target=np.array([-1, 0, -1, 0, -1, 0, 0]),
                           tier=np.array([guess, counting, guess, counting, guess, counting, counting]),
                           kind=np.array([reveal, reveal, flag, reveal, reveal, reveal, reveal]))
    got = pg.prev_reveal_guess(rows)
    assert got.tolist() == [False, True, False, False, False, False, False], got
    # No row comes right before a survived reveal guess: row 0's guess has no
    # row before it, and row 4's guess has no row after it in game 1.
    before = pg.next_reveal_guess(rows)
    assert before.tolist() == [False] * 7, before
    rows.target[1], rows.tier[1] = -1, guess  # row 1 becomes a survived reveal guess
    assert pg.next_reveal_guess(rows).tolist() == [True, False, False, False, False, False, False]


def test_summary() -> None:
    # Held-out moves of games 1, 1, 2: after a reveal guess, after one, not.
    parts = [("a", np.array([1, 1, 2]), np.array([True, False, True]), np.array([False, True, False]),
              np.array([True, True, False]))]
    got = pg.summary(parts, np.random.default_rng(0))
    after, every = got["afterRevealGuess"], got["allMoves"]
    assert (after["moves"], after["games"], every["moves"], every["games"]) == (2, 2, 3, 2), got
    assert math.isclose(after["top1Change"], 0.5) and math.isclose(every["top1Change"], 1 / 3), got
    assert after["top1ChangeCi95"][0] <= after["top1ChangeCi95"][1], got

    # Two board sizes with a game ending at the same millisecond are separate
    # bootstrap clusters.
    one = (np.array([7]), np.array([True]), np.array([False]), np.array([True]))
    got = pg.summary([("a", *one), ("b", *one)], np.random.default_rng(0))
    assert got["afterRevealGuess"]["games"] == 2 and got["allMoves"]["games"] == 2, got


def main() -> None:
    test_prev_reveal_guess()
    test_summary()
    print("test_prev_guess: ok")


if __name__ == "__main__":
    main()
