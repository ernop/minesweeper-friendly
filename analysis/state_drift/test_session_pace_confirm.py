"""Tests for session_pace_confirm.py on synthetic checkpoints and records.

Usage (from analysis/mentation_eval): .venv/bin/python ../state_drift/test_session_pace_confirm.py
"""
from __future__ import annotations

import pathlib
import tempfile
from datetime import datetime, timezone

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
    day = np.array([f"d{i // 20:02d}" for i in range(n_games)])
    return c, term, day


def test_split() -> None:
    # Game 3 finished before the cutoff but after the earliest confirming start
    # (game 2's, 200): it is neither training nor confirming.
    started = np.array([0, 100, 200, 250, 400])
    ended = np.array([90, 190, 300, 280, 480])
    training, confirming = spc.split(started, ended, 300)
    assert confirming.tolist() == [False, False, True, False, True]
    assert training.tolist() == [True, True, False, False, False]
    try:
        spc.split(started, ended, 500)
    except ValueError as e:
        assert "no confirming win" in str(e), e
    else:
        raise AssertionError("expected ValueError with no confirming win")


def test_is_confirmed() -> None:
    assert not spc.is_confirmed({"maeChangeMs": -5.0, "ci95": [-10.0, 2.0]})  # negative mean, interval crosses 0
    assert not spc.is_confirmed({"maeChangeMs": -5.0, "ci95": [-10.0, 0.0]})  # upper end exactly 0
    assert spc.is_confirmed({"maeChangeMs": -5.0, "ci95": [-10.0, -0.1]})


def test_endpoint() -> None:
    wins = ["2026-12-15"] * 3 + ["2026-12-16", "2026-12-18"] + ["2026-12-19"] * 4
    later = ["2026-12-14", "2026-12-20"]
    assert spc.endpoint(wins, later, 5, 3) == "2026-12-18"  # 5 wins over 3 days by its end
    assert spc.endpoint(wins, later, 4, 2) == "2026-12-16"
    assert spc.endpoint(wins, later, 2, 3) == "2026-12-18"  # wins reached first, days decide
    for needed, days, other, message in ((10, 3, later, "9 candidate wins over 4 play days"),
                                         (5, 5, later, "9 candidate wins over 4 play days"),
                                         (9, 4, ["2026-12-19"], "is not complete")):
        try:
            spc.endpoint(wins, other, needed, days)
        except ValueError as e:
            assert message in str(e), e
        else:
            raise AssertionError(f"expected ValueError for {needed} wins over {days} days")


def test_session_days() -> None:
    def ms(iso: str) -> int:
        return int(datetime.fromisoformat(iso).replace(tzinfo=timezone.utc).timestamp() * 1000)
    mode = spc.KEY
    # One session crossing the 04:00 turn: both games take the first game's play day.
    first = {"endedAt": ms("2026-12-15T03:51:00"), "timeMs": 60_000, "utcOffsetMin": 0}
    second = {"endedAt": ms("2026-12-15T04:11:00"), "timeMs": 60_000, "utcOffsetMin": 0}
    old = {"endedAt": ms("2026-01-01T12:00:00"), "timeMs": 60_000}  # no recorded offset
    history = {mode: [first, second, old]}
    sessions = {(mode, first["endedAt"]): {"session": 1, "index": 0}, (mode, second["endedAt"]): {"session": 1, "index": 1},
                (mode, old["endedAt"]): {"session": 2, "index": 0}}
    got = spc.session_days(history, sessions)
    assert got == {(mode, first["endedAt"]): "2026-12-14", (mode, second["endedAt"]): "2026-12-14"}, got
    assert spc.drift.play_day(second) == "2026-12-15"


def test_write_once() -> None:
    with tempfile.TemporaryDirectory() as d:
        path = pathlib.Path(d) / "out.json"
        spc.write_once(path, "a")
        try:
            spc.write_once(path, "b")
        except FileExistsError:
            pass
        else:
            raise AssertionError("expected FileExistsError on a second write")
        assert path.read_text() == "a"


def test_frozen_revision() -> None:
    spec = spc.SPEC
    try:
        with tempfile.TemporaryDirectory() as d:
            # 95b7383 holds the spec before session_pace_confirm.py existed.
            for text, message in (("Frozen code: `95b7383`\n", "pinned code differs from the frozen revision 95b7383"),
                                  ("no revision\n", "names no frozen code revision")):
                spc.SPEC = pathlib.Path(d) / "spec.md"
                spc.SPEC.write_text(text)
                try:
                    spc.frozen_revision()
                except ValueError as e:
                    assert message in str(e), e
                else:
                    raise AssertionError(f"expected ValueError for {text!r}")
    finally:
        spc.SPEC = spec
    assert spc.frozen_revision() == "f5c7dc1"


def test_confirms_a_real_term() -> None:
    c, term, day = synthetic(np.random.default_rng(6), 400, 0.4)
    got = spc.confirm(c, term, day, int(c.ended[230]), np.random.default_rng(spc.SEED))
    assert got["confirmingWins"] == 170 and got["trainingWins"] == 230 and got["confirmingCheckpoints"] == 680, got
    assert got["confirmingPlayDays"] == len(set(day[230:]))
    assert got["confirmed"] and got["change"]["maeChangeMs"] < 0 and got["standardizedCoefficient"] > 0, got
    assert np.isclose(got["changeShareOfBase"], got["change"]["maeChangeMs"] / got["maeMs"]["base"])
    assert got["confirmingEndedAt"] == [int(e) for e in c.ended[230:]] and len(got["trainingEndedAt"]) == 230


def test_no_term_is_not_confirmed() -> None:
    c, term, day = synthetic(np.random.default_rng(7), 400, 0.0)
    got = spc.confirm(c, term, day, int(c.ended[230]), np.random.default_rng(spc.SEED))
    assert not got["confirmed"], got


def main() -> None:
    test_split()
    test_is_confirmed()
    test_endpoint()
    test_session_days()
    test_write_once()
    test_frozen_revision()
    test_confirms_a_real_term()
    test_no_term_is_not_confirmed()
    print("test_session_pace_confirm: ok")


if __name__ == "__main__":
    main()
