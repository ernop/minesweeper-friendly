"""Tests for stalls.py on hand-built games.

Usage (from analysis/mentation_eval): .venv/bin/python ../solve_time/test_stalls.py
"""
from __future__ import annotations

import gzip
import json
import math
import pathlib
import tempfile

import numpy as np

import stalls as sl

INT, EXP = sl.KEYS
W = sl.DIMS[INT][0]


def row(k: int, index: int, prev_index: int, cands: list[int], target: int = 0, kind: int = 0,
        prev_t: float = 0.0, t: float = 100.0, unfocused: float = 0.0, off_board: float = 0.0,
        rem_safe: int = 100, prev_opened: int = 0) -> list:
    return [k, prev_t, t, kind, target, index, prev_index, 0, rem_safe, prev_opened, unfocused, off_board, cands]


def test_position_and_category() -> None:
    # Counting candidate at square 3 (row 0, col 3); previous move at 0; the move played at 3.
    p = sl.position(row(1, 3, 0, [3, 0, 40, 1]), W)
    assert p == {"easiest": 0, "counting": 1, "all": 2, "nearestCounting": 3, "playedCounting": True, "jump": True}
    assert sl.category(0, 0, p) == "area switch"
    local = sl.position(row(1, 1, 0, [1, 0], target=0), W)
    assert not local["jump"] and sl.category(0, 0, local) == "local, counting on offer"
    guess = sl.position(row(1, 5, 0, [], target=-1), W)
    assert guess["easiest"] == -1 and guess["nearestCounting"] == 0 and not guess["playedCounting"]
    assert sl.category(0, 0, guess) == "no proven move"
    assert sl.category(0, 0, sl.position(row(1, 5, 0, [5, 2, 6, 3]), W)) == "whole-board proof only"
    assert sl.category(0, 0, sl.position(row(1, 5, 0, [5, 1, 6, 3]), W)) == "overlap proof only"
    # Interruption, then off board, come before any position category.
    assert sl.category(1000, 5000, guess) == "interrupted"
    assert sl.category(999, 1000, guess) == "off board"
    assert sl.category(999, 999, guess) == "no proven move"
    # A played move that is a candidate only at overlap level is not a counting play.
    assert not sl.position(row(1, 7, 0, [7, 1, 9, 0], target=0), W)["playedCounting"]
    # Vertical distance counts as king moves too.
    assert sl.king_distance(0, 2 * W + 1, W) == 2


def test_row_features_and_stalls() -> None:
    rows = [row(1, 5, 0, [], target=-1, kind=0, prev_t=0, t=500, prev_opened=9),
            row(2, 6, 5, [6, 0, 7, 1], target=0, prev_t=500, t=4600),
            row(3, 9, 6, [9, 2], target=0, prev_t=4600, t=7000)]
    x = sl.row_features(rows, INT)
    safe = 16 * 16 - 40
    assert x.shape == (3, len(sl.POSITION_FEATURES))
    assert np.allclose(x[0], [0, 100 / safe, 1, 0, 0, 0, 0, 0, 0, math.log1p(9)])
    assert np.allclose(x[1], [math.log(2), 100 / safe, 0, 0, 0, math.log1p(1), math.log1p(2), math.log1p(1), 1, 0])
    assert np.allclose(x[2], [math.log(3), 100 / safe, 0, 1, 0, 0, math.log1p(1), 0, 0, 0])
    gaps = [[400, 4500, 2, 0, 0, 0], [4500, 6500, 3, 0, 0, 0], [6500, 6900, 3, 0, 0, 0], [-3000, 500, 0, 0, 0, 3400]]
    assert list(sl.stall_rows(rows, gaps, 3000)) == [False, True, False]
    assert list(sl.stall_rows(rows, gaps, 1500)) == [False, True, True]
    assert sl.stall_ms(gaps, 3000) == 4100 + 100, "time before the clock is not stall time"
    assert sl.whole_stall_ms(gaps, 3000) == 4100 + 3500


def test_fit_logistic() -> None:
    rng = np.random.default_rng(1)
    x = rng.normal(size=(4000, 2))
    y = (rng.random(4000) < 1 / (1 + np.exp(-(-1.0 + 2.0 * x[:, 0] - 0.5 * x[:, 1])))).astype(float)
    w = sl.fit_logistic(x, y, 1.0)
    p = 1 / (1 + np.exp(-(w[0] + x @ w[1:])))
    grad = np.r_[0.0, w[1:]] + np.column_stack([np.ones(len(x)), x]).T @ (p - y)
    assert np.max(np.abs(grad)) < 1e-6 and np.allclose(w, [-1.0, 2.0, -0.5], atol=0.15), w
    flat = sl.fit_logistic(x, y, 1e9)  # slopes shrink to 0, the intercept does not
    assert np.allclose(flat[1:], 0, atol=1e-4) and math.isclose(flat[0], math.log(y.mean() / (1 - y.mean())), rel_tol=1e-4)
    assert np.allclose(sl.log_loss(np.array([0.0, 1.0]), np.array([[0.0], [2.0]]), np.array([1.0, 0.0])),
                       [math.log(2), math.log(1 + math.exp(2))])
    try:
        sl.standardized(np.ones((3, 1)), np.ones((1, 1)))
    except ValueError as e:
        assert "no spread" in str(e)
    else:
        raise AssertionError("expected ValueError for a constant input")


def test_ratio_ci() -> None:
    days = np.array(["a", "a", "b", "c"], dtype=object)
    num, den = np.array([1.0, 2.0, 3.0, 4.0]), np.array([2.0, 2.0, 1.0, 5.0])
    got = sl.ratio_ci(days, num, den, np.random.default_rng(2), 0.975, scale=100.0)
    assert math.isclose(got["value"], 100 * 10 / 10) and got["level"] == 0.975
    draws = np.random.default_rng(2).integers(0, 3, size=(sl.BOOTSTRAP, 3))
    n_day, d_day = np.array([3.0, 3.0, 4.0]), np.array([4.0, 1.0, 5.0])
    boot = 100 * n_day[draws].sum(axis=1) / d_day[draws].sum(axis=1)
    assert np.allclose(got["ci"], np.percentile(boot, [1.25, 98.75]))
    try:
        sl.ratio_ci(days, num, np.array([0.0, 0.0, 1.0, 1.0]), np.random.default_rng(3), 0.95)
    except ValueError as e:
        assert "zero denominator" in str(e)
    else:
        raise AssertionError("expected ValueError when a resampled denominator is 0")


def synthetic_games(rng: np.random.Generator, n_per_key: int = 60) -> list[dict]:
    """Games whose stalls happen exactly at positions with nothing proven."""
    games, ended = [], 10_000
    for key in sl.KEYS:
        for i in range(n_per_key):
            rows, gaps, t = [], [], 0.0
            for k in range(1, 31):
                forced = rng.random() < 0.15
                cands = [] if forced else [int(rng.integers(0, 200)), int(rng.integers(0, 3))]
                dt = 4000.0 if forced else 600.0
                rows.append(row(k, int(rng.integers(0, 200)), int(rng.integers(0, 200)), cands,
                                target=-1 if forced else 0, prev_t=t, t=t + dt, rem_safe=200 - k,
                                prev_opened=int(rng.integers(0, 5))))
                if forced:
                    gaps.append([t + 50, t + dt - 50, k, 0.0, 0.0, 0.0])
                t += dt
            ended += 100_000
            games.append({"key": key, "endedAt": ended, "started": ended - 50_000, "outcome": "win",
                          "day": f"d{i // 3:03d}", "rows": rows, "gaps": gaps})
    return games


def test_occurrence_and_attribution() -> None:
    games = synthetic_games(np.random.default_rng(4))
    got = sl.occurrence(games, sl.KEYS, 3000, np.random.default_rng(5), sl.PRIMARY_LEVEL)
    assert got["change"]["value"] < 0 and got["change"]["ci"][1] < 0, got["change"]
    assert set(got["byKey"]) == set(sl.KEYS) and all(v["heldOutMoves"] > 0 for v in got["byKey"].values())
    a = sl.attribution([g for g in games if g["key"] == INT], 3000, np.random.default_rng(6))
    assert a["byCategory"]["no proven move"]["shareOfStalls"]["value"] == 1.0
    assert a["byCategory"]["no proven move"]["stallRate"]["value"] == 1.0
    assert a["byCategory"]["local, counting on offer"]["stalls"] == 0
    assert a["countingOnOfferStalls"] == 0 and a["countingOnOfferPlayedCounting"] is None
    assert a["unassigned"] == {"mostly before the clock started": {"stalls": 0, "seconds": 0.0},
                               "mostly after the last move": {"stalls": 0, "seconds": 0.0}}


def test_attribution_by_hand() -> None:
    rows = [row(1, 1, 0, [1, 0, 9, 1], target=0, prev_t=0, t=5000),            # local, counting played
            row(2, 40, 1, [2, 0], target=-1, prev_t=5000, t=10000),            # area switch, guess played
            row(3, 41, 40, [41, 1], target=0, prev_t=10000, t=11000),          # overlap only, no stall
            row(4, 42, 41, [], target=-1, prev_t=11000, t=20000, unfocused=4000)]  # interrupted interval
    gaps = [[100, 4900, 1, 0, 0, 0], [5100, 9900, 2, 0, 0, 0], [11100, 19900, 4, 4000, 0, 0],
            [19900, 24000, -1, 0, 0, 0], [-5000, 300, 0, 0, 0, 5000]]
    a = sl.attribution([{"key": INT, "day": "d1", "rows": rows, "gaps": gaps}], 3000, np.random.default_rng(11))
    by = a["byCategory"]
    assert a["stalls"] == 3 and math.isclose(a["stallSeconds"], 4.8 + 4.8 + 8.8)
    assert [by[c]["stalls"] for c in ("local, counting on offer", "area switch", "interrupted")] == [1, 1, 1]
    assert math.isclose(by["interrupted"]["shareOfStallTime"]["value"], 8.8 / 18.4)
    assert by["overlap proof only"]["moveRows"] == 1 and by["overlap proof only"]["stallRate"]["value"] == 0.0
    assert a["unassigned"] == {"mostly before the clock started": {"stalls": 1, "seconds": 5.3},
                               "mostly after the last move": {"stalls": 1, "seconds": 4.1}}
    assert a["countingOnOfferStalls"] == 2 and a["countingOnOfferPlayedCounting"]["value"] == 0.5


def test_game_stall_and_two_part() -> None:
    rng = np.random.default_rng(7)
    n = 200
    x = rng.normal(size=(n, 3))
    joined, solve = [], []
    for i in range(n):
        s = float(np.expm1(max(0.0, 1.5 + 1.2 * x[i, 0] + 0.3 * rng.normal())) * 1000)
        gaps = [[0.0, s, 1, 0.0, 0.0, 0.0]] if s > 3000 else []
        joined.append({"endedAt": 1000 * (i + 1), "started": 1000 * i + 10, "day": f"d{i // 4:03d}", "gaps": gaps})
        solve.append(60_000 + sl.stall_ms(gaps, 3000) + 5000 * rng.random())
    got = sl.game_stall(joined, x, 3000, np.random.default_rng(8), sl.PRIMARY_LEVEL)
    assert got["change"]["ci"][1] < 0, got
    tp = sl.two_part(joined, x, np.array(solve), np.random.default_rng(9))
    assert tp["heldOutWins"] == got["heldOutWins"] and math.isfinite(tp["change"]["value"])


def test_stall_match_and_load() -> None:
    gaps = [[0.0, 3500.5, 1, 0, 0, 500.0], [4000.0, 5000.0, 2, 0, 0, 0]]
    assert sl.stall_ms(gaps, 3000) == 3000.5
    sl.check_stall_match([{"key": EXP, "endedAt": 5, "longPressGapsMs": [3500.5, 1000.0]}], [{"gaps": gaps}])
    try:
        sl.check_stall_match([{"key": EXP, "endedAt": 5, "longPressGapsMs": [3600.0]}], [{"gaps": gaps}])
    except ValueError as e:
        assert "stall time differs" in str(e)
    else:
        raise AssertionError("expected ValueError for a stall-time mismatch")
    history = {INT: [{"endedAt": 1, "timeMs": 900, "utcOffsetMin": -480, "outcome": "win"},
                     {"endedAt": 2, "timeMs": 900, "outcome": "loss"}],
               EXP: [{"endedAt": 3, "timeMs": 900, "utcOffsetMin": -480, "outcome": "loss"}]}
    lines = [{"key": INT, "endedAt": 1, "outcome": "win", "status": "replayed", "rows": [], "gaps": []},
             {"key": INT, "endedAt": 2, "outcome": "loss", "status": "replayed", "rows": [], "gaps": []},
             {"key": EXP, "endedAt": 3, "outcome": "loss", "status": "no initialPageState", "rows": [], "gaps": []},
             {"key": EXP, "endedAt": 4, "outcome": "loss", "status": "replayed", "rows": [], "gaps": []}]
    with tempfile.TemporaryDirectory() as tmp:
        with gzip.open(pathlib.Path(tmp) / "stall-moves.jsonl.gz", "wt") as f:
            f.write("".join(json.dumps(g) + "\n" for g in lines))
        games, left_out = sl.load_games(pathlib.Path(tmp), history)
    assert [(g["key"], g["endedAt"], g["started"]) for g in games] == [(INT, 1, 1 - 900)]
    assert left_out == {f"{INT}: no UTC offset": 1, f"{EXP}: no initialPageState": 1, f"{EXP}: no history record": 1}


def main() -> None:
    test_position_and_category()
    test_row_features_and_stalls()
    test_fit_logistic()
    test_ratio_ci()
    test_occurrence_and_attribution()
    test_attribution_by_hand()
    test_game_stall_and_two_part()
    test_stall_match_and_load()
    print("test_stalls: ok")


if __name__ == "__main__":
    main()
