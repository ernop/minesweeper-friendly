"""Unit checks for state_terms.py helpers.

Usage: .venv/bin/python test_state_terms.py
"""
from __future__ import annotations

import numpy as np

import state_terms as stt


def test_session_so_far_uses_only_games_finished_before_start() -> None:
    # Rows in finish order: game B (ends 50, starts 10) twice, game A (ends
    # 100, starts 0, overlapping B in another tab), game C (ends 200, starts
    # 120). A must not see B; C sees both.
    resid = np.array([1.0, 1.0, 3.0, 0.0])
    session = np.array([7, 7, 7, 7])
    game = np.array([50, 50, 100, 200])
    start = np.array([10, 10, 0, 120])
    out = stt.session_so_far(resid, session, game, start, shrink=1)
    assert np.allclose(out, [0.0, 0.0, 0.0, 5.0 / 4.0]), out


def test_session_so_far_without_overlap_is_cumulative() -> None:
    resid = np.array([2.0, np.nan, 4.0, 1.0, 5.0])
    session = np.array([1, 1, 1, 2, 2])
    game = np.array([10, 10, 20, 30, 40])
    start = np.array([0, 0, 15, 25, 35])
    out = stt.session_so_far(resid, session, game, start, shrink=2)
    assert np.allclose(out, [0.0, 0.0, 2.0 / 3.0, 0.0, 1.0 / 3.0]), out


if __name__ == "__main__":
    test_session_so_far_uses_only_games_finished_before_start()
    test_session_so_far_without_overlap_is_cumulative()
    print("test_state_terms: ok")
