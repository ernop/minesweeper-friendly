"""Tests for stall_motion.py on hand-built games, paths, and ages.

Usage (from analysis/mentation_eval): .venv/bin/python ../solve_time/test_stall_motion.py
"""
from __future__ import annotations

import gzip
import json
import pathlib
import tempfile

import numpy as np

import stall_motion as sm
import stalls as sl
from test_stalls import row

INT, EXP = sl.KEYS
W = sl.DIMS[INT][0]


def raises(fn, message: str) -> None:
    try:
        fn()
    except (ValueError, KeyError) as e:
        assert message in str(e), e
        return
    raise AssertionError(f"expected an error with {message!r}")


def test_geometry() -> None:
    assert sm.target_xy(W + 2, W) == (2.5, 1.5)
    pts = np.array([[1.0, 0.0], [1.0, 2.0], [-1.0, 0.0], [5.0, 3.0]])
    d = sm.segment_distance(pts, np.array([0.0, 0.0]), np.array([4.0, 0.0]))
    assert np.allclose(d, [0.0, 2.0, 1.0, np.hypot(1.0, 3.0)])
    assert np.allclose(sm.segment_distance(pts[:2], np.zeros(2), np.zeros(2)), [1.0, np.hypot(1.0, 2.0)])


def test_window_motion_and_type() -> None:
    # Start at (1.5, 1.5); target (6.5, 1.5). The final second is the approach and is left out.
    pts = [[0, 1.5, 1.5], [500, 1.5, 4.5], [1500, 3.5, 1.5], [3200, 6.5, 1.5], [3600, 1.5, 9.5]]
    m = sm.window_motion(pts, 0, 4500, (6.5, 1.5))
    assert np.isclose(m["path"], 3.0 + np.hypot(2.0, 3.0) + 3.0)
    assert np.isclose(m["excursion"], 3.0)
    assert sm.motion_type(m) == "localized" and sm.motion_type(m, 2.0) == "sweep"
    assert sm.motion_type({"path": 0.9, "excursion": 0.5}) == "motionless"
    assert sm.motion_type({"path": 0.9, "excursion": 4.0}) == "motionless"
    assert sm.motion_type({"path": 5.0, "excursion": 3.01}) == "sweep"
    # Travel straight toward a far target adds no excursion.
    straight = [[0, 0.5, 0.5], [1000, 5.5, 0.5], [2000, 9.5, 0.5]]
    assert sm.window_motion(straight, 0, 3500, (12.5, 0.5))["excursion"] == 0.0
    raises(lambda: sm.window_motion(pts, 0, 900, (6.5, 1.5)), "no search window")
    raises(lambda: sm.window_motion(pts[1:], 0, 4500, (6.5, 1.5)), "not at the stall's start")


def test_ages() -> None:
    r = row(5, 10, 9, [10, 0, 30, 1, 11, 0], target=0)
    assert sm.counting_ages(r, [2, 0, 7]) == [2, 7]
    assert sm.played_age(r, [2, 0, 7]) == 2
    assert sm.played_age(row(5, 30, 9, [10, 0, 30, 1], target=1), [2, 0]) is None  # an overlap candidate
    assert sm.played_age(row(5, 40, 9, [10, 0], target=-1), [2]) is None
    f = sm.age_features([r, row(6, 1, 0, [30, 1]), row(7, 1, 0, [1, 0, 2, 0])], [[2, 0, 7], [0], [0, 12]])
    assert np.allclose(f, [[0, np.log1p(2), np.log1p(7)], [0, 0, 0], [1, 0, np.log1p(12)]])
    assert [sm.age_band(a) for a in (0, 1, 2, 3, 4, 9, 10, 500)] == [0, 1, 2, 2, 3, 3, 4, 4]


def test_share_difference() -> None:
    # Every day holds both groups; on day "c" the group always hits and the rest never does.
    days = np.array(["a", "a", "b", "b", "c", "c"], dtype=object)
    group = np.array([1, 0, 1, 0, 1, 0], dtype=bool)
    hit = np.array([1, 1, 0, 0, 1, 0], dtype=bool)
    d = sm.share_difference(days, group, hit, np.random.default_rng(1), 0.95)
    assert np.isclose(d["value"], 100 * (2 / 3 - 1 / 3)) and d["inGroup"] == 3 and d["rest"] == 3
    assert np.isclose(d["shareInGroup"], 200 / 3) and np.isclose(d["shareInRest"], 100 / 3)
    assert -100 <= d["ci"][0] <= d["value"] <= d["ci"][1] <= 100
    only = np.array(["a", "b"], dtype=object)
    raises(lambda: sm.share_difference(only, np.array([1, 0], dtype=bool), np.array([1, 1], dtype=bool),
                                       np.random.default_rng(1), 0.95), "no row in one group")


def game(key: str, ended: int, day: str, rows: list, gaps: list, ages: list, paths: dict) -> dict:
    return {"key": key, "endedAt": ended, "started": ended - 50_000, "outcome": "win", "status": "replayed",
            "day": day, "rows": rows, "gaps": gaps, "ages": ages, "paths": paths}


def hand_game() -> dict:
    """Four stalls: a sweep before an area switch, a motionless one before a
    local move, one interrupted, one at a position with nothing proven."""
    rows = [row(1, 20, 0, [20, 0], prev_t=0, t=500),
            row(2, 21, 20, [21, 0, 60, 0], prev_t=500, t=5000),        # local, after a motionless stall
            row(3, 60, 21, [60, 0, 22, 0], prev_t=5000, t=9000),       # area switch after a sweep
            row(4, 22, 60, [22, 0], prev_t=9000, t=14000),             # interrupted stall
            row(5, 99, 22, [], target=-1, prev_t=14000, t=19000)]      # nothing proven
    ages = [[0], [0, 5], [6, 1], [7], []]
    gaps = [[600, 4900, 2, 0, 0, 0], [5100, 8900, 3, 0, 0, 0], [9100, 13900, 4, 2000, 0, 0],
            [14100, 18900, 5, 0, 0, 0], [100, 400, 1, 0, 0, 0]]
    s20, s21 = sm.target_xy(20, W), sm.target_xy(21, W)
    paths = {0: [[600, *s20], [700, s20[0] + 0.2, s20[1]]],
             1: [[5100, *s21], [6000, s21[0], s21[1] + 6.0], [7000, s21[0] + 1, s21[1] + 6.0]],
             2: [[9100, 0.5, 0.5]], 3: [[14100, 0.5, 0.5]]}
    return game(INT, 1000, "d1", rows, gaps, ages, paths)


def test_easy_stalls_and_choice() -> None:
    g = hand_game()
    s = sm.easy_stalls([g], 3000)
    assert [(x["category"], sm.motion_type(x["motion"]), x["playedAge"]) for x in s] == [
        ("local, counting on offer", "motionless", 0), ("area switch", "sweep", 6)]
    c = sm.choice_rows([g], 3000)
    # Move 1 (no stall, fresh), move 2 (after a motionless stall, age 0), move 3 (after a sweep, age 6);
    # move 4's stall was interrupted and move 5 had no counting move.
    assert list(c["stalled"]) == [False, True, True]
    assert list(c["motion"]) == ["no stall", "motionless", "sweep"]
    assert list(c["leftBehind"]) == [False, False, True]
    assert sm.easy_stalls([g], 4500) == []


def synthetic_games(rng: np.random.Generator, n_per_key: int = 60) -> list[dict]:
    """Stalls happen exactly where every counting candidate is old."""
    games, ended = [], 10_000
    for key in sl.KEYS:
        width = sl.DIMS[key][0]
        for i in range(n_per_key):
            rows, gaps, ages, paths, t, prev = [], [], [], {}, 0.0, 0
            for k in range(1, 31):
                old = rng.random() < 0.2
                index = int(rng.integers(0, 200))
                extra = int(rng.integers(1, 4))
                cands = [index, 0] + [v for _ in range(extra) for v in (int(rng.integers(0, 200)), int(rng.integers(0, 3)))]
                dt = 4000.0 if old else 600.0
                guess = rng.random() < 0.1
                rows.append(row(k, index, prev, cands, target=-1 if guess else 0, prev_t=t, t=t + dt,
                                rem_safe=200 - k, prev_opened=int(rng.integers(0, 5))))
                ages.append(([12] if old else [0]) + [int(rng.integers(13, 20)) if old else int(rng.integers(0, 3))
                                                      for _ in range(extra)])
                if old:
                    paths[len(gaps)] = [[t + 50, *sm.target_xy(prev, width)]]
                    gaps.append([t + 50, t + dt - 50, k, 0.0, 0.0, 0.0])
                t += dt
                prev = index
            ended += 100_000
            games.append(game(key, ended, f"d{i // 3:03d}", rows, gaps, ages, paths))
    return games


def test_age_occurrence_and_rates() -> None:
    games = synthetic_games(np.random.default_rng(2))
    rng = np.random.default_rng(3)
    p2 = sm.age_occurrence(games, sl.KEYS, 3000, rng, sm.PRIMARY_LEVEL)
    assert p2["change"]["ci"][1] < 0, p2
    rates = sm.rate_by_youngest_age(games, INT, 3000, rng)
    by_band = {tuple(r["ages"]): r["stallRate"]["value"] for r in rates}
    assert by_band[(0, 0)] == 0.0 and by_band[(10, 10_000)] == 100.0
    c = sm.choice_rows(games, 3000)
    p3 = sm.left_behind_difference(c, rng, sm.PRIMARY_LEVEL)
    assert np.isclose(p3["value"], 100.0 * (1.0 - np.mean(c["leftBehind"][~c["stalled"]])))


def test_load_and_reproduction() -> None:
    history = {INT: [{"endedAt": 1, "timeMs": 900, "utcOffsetMin": -480, "outcome": "win"},
                     {"endedAt": 2, "timeMs": 900, "outcome": "loss"}], EXP: []}
    r = row(1, 3, 2, [3, 0, 4, 1])
    moves = [{"key": INT, "endedAt": 1, "outcome": "win", "status": "replayed", "rows": [r],
              "gaps": [[0, 2500, 1, 0, 0, 0], [3000, 4000, 1, 0, 0, 0]]},
             {"key": INT, "endedAt": 2, "outcome": "loss", "status": "replayed", "rows": [], "gaps": []}]
    good = [{"key": INT, "endedAt": 1, "status": "replayed", "rows": 1, "ages": [[0, 3]], "paths": [[0, [[0, 1, 1]]]]},
            {"key": INT, "endedAt": 2, "status": "replayed", "rows": 0, "ages": [], "paths": []}]

    def run(paths_lines: list[dict]) -> list[dict]:
        with tempfile.TemporaryDirectory() as tmp:
            d = pathlib.Path(tmp)
            for name, lines in (("stall-moves.jsonl.gz", moves), ("stall-paths.jsonl.gz", paths_lines)):
                with gzip.open(d / name, "wt") as f:
                    f.write("".join(json.dumps(x) + "\n" for x in lines))
            return sm.load(d, history)[0]

    games = run(good)
    assert games[0]["ages"] == [[0, 3]] and set(games[0]["paths"]) == {0}
    raises(lambda: run([good[0] | {"ages": [[0]]}, good[1]]), "ages do not match")
    raises(lambda: run([good[0] | {"paths": []}, good[1]]), "paths for gaps [0] differ")
    raises(lambda: run([good[0] | {"rows": 2}, good[1]]), "does not match stall-moves")
    raises(lambda: run([good[0]]), "left over")
    raises(lambda: run([good[1]]), "")
    snap = json.loads(sm.STALL_SNAPSHOT.read_text())["attribution"]["3000"]
    want = {k: sum(snap[k]["byCategory"][c]["stalls"] for c in sm.EASY) for k in sl.KEYS}
    sm.check_reproduction({k: [None] * n for k, n in want.items()})
    raises(lambda: sm.check_reproduction({INT: [None] * (want[INT] + 1)}), "easy stalls here")


def test_constants() -> None:
    assert [sl.POSITION_FEATURES[i] for i in sm.P2_POSITION] == [
        f for f in sl.POSITION_FEATURES if f not in ("no proven move", "whole-board proof only", "overlap proof only")]
    assert sm.PATH_FLOOR_MS == min(sm.CUTS_MS) and sm.APPROACH_MS < min(sm.CUTS_MS)
    assert sm.AGE_BANDS == ((0, 0), (1, 1), (2, 3), (4, 9), (10, 10_000))
    assert sm.LEFT_BEHIND_AGE == sm.AGE_BANDS[3][0]
    assert sm.PRIMARY_LEVEL == 1 - 0.05 / 3


def main() -> None:
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
    print("test_stall_motion: ok")


if __name__ == "__main__":
    main()
