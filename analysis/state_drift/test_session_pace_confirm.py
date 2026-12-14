"""Tests for session_pace_confirm.py on synthetic checkpoints.

Usage (from analysis/mentation_eval): .venv/bin/python ../state_drift/test_session_pace_confirm.py
"""
from __future__ import annotations

import numpy as np

import session_pace_confirm as spc

tl = spc.tl


def synthetic(rng: np.random.Generator, n_games: int, term_effect: float) -> tuple[tl.Checkpoints, np.ndarray, np.ndarray]:
    rows_per_game = 4
    started = np.arange(n_games) * 100_000
    ended = started + 60_000
    game_of = np.repeat(np.arange(n_games), rows_per_game)
    n = len(game_of)
    groups = {"pace": rng.normal(size=(n, 5)), "form": rng.normal(size=(n, 3)), "board": rng.normal(size=(n, 4)),
              "remaining": rng.normal(size=(n, 5))}
    term = rng.normal(size=n_games)
    log_left = 9.0 + 0.3 * groups["pace"][:, 0] + term_effect * term[game_of] + 0.05 * rng.normal(size=n)
    c = tl.Checkpoints(games=[{"endedAt": int(e)} for e in ended], started=started, ended=ended,
                       form=np.zeros(n_games), game_of=game_of, f=np.zeros(n), elapsed=np.zeros(n),
                       remaining=np.zeros(n), done=np.zeros(n), left=np.exp(log_left), groups=groups)
    day = np.array([f"d{i // 20}" for i in range(n_games)])
    return c, term, day


def test_split() -> None:
    started = np.array([0, 100, 200, 290, 400])
    ended = np.array([90, 190, 300, 380, 480])
    training, confirming = spc.split(started, ended, 300, 2)
    # Confirming: ended at or after 300 (games 2, 3, 4); training: ended before the earliest such start (200).
    assert confirming.tolist() == [False, False, True, True, True]
    assert training.tolist() == [True, True, False, False, False]
    try:
        spc.split(started, ended, 300, 4)
    except ValueError as e:
        assert "3 confirming wins; the frozen spec needs 4" in str(e), e
    else:
        raise AssertionError("expected ValueError with too few confirming wins")


def test_confirms_a_real_term() -> None:
    c, term, day = synthetic(np.random.default_rng(6), 400, 0.4)
    got = spc.confirm(c, term, day, int(c.ended[230]), 165, np.random.default_rng(spc.SEED))
    assert got["confirmingWins"] == 170 and got["trainingWins"] == 230 and got["confirmingCheckpoints"] == 680, got
    assert got["confirmed"] and got["change"]["maeChangeMs"] < 0 and got["standardizedCoefficient"] > 0, got
    assert np.isclose(got["changeShareOfBase"], got["change"]["maeChangeMs"] / got["maeMs"]["base"])


def test_no_term_is_not_confirmed() -> None:
    c, term, day = synthetic(np.random.default_rng(7), 400, 0.0)
    got = spc.confirm(c, term, day, int(c.ended[230]), 165, np.random.default_rng(spc.SEED))
    assert not got["confirmed"], got


def main() -> None:
    test_split()
    test_confirms_a_real_term()
    test_no_term_is_not_confirmed()
    print("test_session_pace_confirm: ok")


if __name__ == "__main__":
    main()
