"""Tests for prev_guess.py on hand-built rows.

Usage: .venv/bin/python test_prev_guess.py
"""
from __future__ import annotations

import math
from types import SimpleNamespace

import numpy as np

import evaluate as ev
import prev_guess as pg
import state_terms as st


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
    # Games, not moves, are resampled. After a guess: two one-move games
    # changing by 1 and 0, so [0, 1]. Every move: game 1 changes by 1 of 2
    # moves, game 2 by 0 of 1; drawing two games gives 0.5, 1/3, or 0, so
    # [0, 0.5], where resampling the 3 moves would reach 1.
    assert after["top1ChangeCi95"] == [0.0, 1.0] and every["top1ChangeCi95"] == [0.0, 0.5], got

    # Two board sizes with a game ending at the same millisecond are separate
    # bootstrap clusters.
    one = (np.array([7]), np.array([True]), np.array([False]), np.array([True]))
    got = pg.summary([("a", *one), ("b", *one)], np.random.default_rng(0))
    assert got["afterRevealGuess"]["games"] == 2 and got["allMoves"]["games"] == 2, got


def test_held_out_isolation() -> None:
    # Fifteen one-move games with two candidates scoring +x and -x: the first
    # six (training) mostly play +1, the last nine (held out) mostly -1. Fit
    # on the training games the model hits only the last held-out move; fit
    # on the held-out games, or on every game, it hits the other eight.
    target = np.array([0, 0, 0, 0, 0, 1] + [1] * 8 + [0])
    rows = SimpleNamespace(game=np.arange(1, 16), target=target, offsets=np.arange(0, 31, 2))
    test = rows.game >= 7
    x = np.tile([[1.0], [-1.0]], (15, 1))
    row_of = np.repeat(np.arange(15), 2)
    real = ev.logit_features
    ev.logit_features = lambda _rows: (x, ["x"], [st.INTERACTED_GROUPS[0]], row_of)
    try:
        test_rows, hits = pg.held_out_hits(rows, np.zeros(15, dtype=bool), test)
    finally:
        ev.logit_features = real
    assert test_rows.tolist() == list(range(6, 15)), test_rows
    for name, hit in hits.items():
        assert hit.tolist() == [False] * 8 + [True], (name, hit)


def main() -> None:
    test_prev_reveal_guess()
    test_summary()
    test_held_out_isolation()
    print("test_prev_guess: ok")


if __name__ == "__main__":
    main()
