"""Tests for time_left_confirm.py on synthetic checkpoints.

Usage (from analysis/mentation_eval): .venv/bin/python ../solve_time/test_time_left_confirm.py
"""
from __future__ import annotations

import hashlib
import pathlib
import tempfile

import numpy as np

import time_left_confirm as tlc

tl, cc = tlc.tl, tlc.cc


def synthetic(rng: np.random.Generator, n_games: int, remaining_effect: float) -> tuple[tl.Checkpoints, np.ndarray]:
    shares = tl.REPORT_AT
    started = np.arange(n_games) * 100_000
    ended = started + 60_000
    game_of = np.repeat(np.arange(n_games), len(shares))
    n = len(game_of)
    groups = {"pace": rng.normal(size=(n, 5)), "form": rng.normal(size=(n, 3)), "board": rng.normal(size=(n, 4)),
              "remaining": rng.normal(size=(n, 5))}
    log_left = (9.0 + 0.3 * groups["pace"][:, 0] + remaining_effect * groups["remaining"][:, 0]
                + 0.05 * rng.normal(size=n))
    c = tl.Checkpoints(games=[{"endedAt": int(e)} for e in ended], started=started, ended=ended,
                       form=np.zeros(n_games), game_of=game_of, f=np.tile(np.array(shares), n_games),
                       elapsed=np.zeros(n), remaining=np.zeros(n), done=np.zeros(n), left=np.exp(log_left),
                       groups=groups)
    day = np.array([f"d{i // 10:02d}" for i in range(n_games)])
    return c, day


def test_split() -> None:
    # Game 3 finished before the cutoff but after the earliest confirming start
    # (game 2's, 200): it is neither training nor confirming.
    started = np.array([0, 100, 200, 250, 400])
    ended = np.array([90, 190, 300, 280, 480])
    training, confirming = tlc.split(started, ended, 300, "k")
    assert confirming.tolist() == [False, False, True, False, True]
    assert training.tolist() == [True, True, False, False, False]
    try:
        tlc.split(started, ended, 500, "k")
    except ValueError as e:
        assert "k: no confirming win" in str(e), e
    else:
        raise AssertionError("expected ValueError with no confirming win")


def test_is_confirmed() -> None:
    assert not tlc.is_confirmed({"maeChangeMs": -5.0, "ci95": [-10.0, 2.0]})
    assert not tlc.is_confirmed({"maeChangeMs": -5.0, "ci95": [-10.0, 0.0]})  # upper end exactly 0
    assert tlc.is_confirmed({"maeChangeMs": -5.0, "ci95": [-10.0, -0.1]})


def test_paired_change() -> None:
    # Two units with 1 and 3 rows: the pooled change weighs rows, and
    # resampling unit 0 twice gives its own change.
    base = np.array([10.0, 10.0, 10.0, 10.0])
    with_ = np.array([4.0, 10.0, 10.0, 7.0])
    unit = np.array([0, 1, 1, 1])
    draws = np.array([[0, 0], [1, 1], [0, 1]])
    out = tlc.paired_change(base, with_, unit, draws)
    assert out["maeChangeMs"] == -2.25
    # Resamples: unit 0 twice, -12 / 2 rows; unit 1 twice, -6 / 6; both, -9 / 4.
    boot = [-6.0, -1.0, -2.25]
    assert np.allclose(out["ci95"], [np.percentile(boot, 2.5), np.percentile(boot, 97.5)]), out


def test_traced_and_derived() -> None:
    extract = {"traces": [["30x16/99@standard", 5, "win"], ["30x16/99@standard", 6, "loss"],
                          ["9x9/10@nf", 7, "win"], ["9x9/10@standard", 8, "win"]]}
    traced = tlc.traced_wins(extract)
    assert traced == {("30x16/99@standard", 5), ("9x9/10@standard", 8)}
    tlc.check_derived("f", [{"key": "30x16/99@standard", "endedAt": 5}, {"key": "9x9/10@standard", "endedAt": 8},
                            {"key": "9x9/10@nf", "endedAt": 7}], traced)
    for rows in ([{"key": "30x16/99@standard", "endedAt": 5}],
                 [{"key": "30x16/99@standard", "endedAt": 5}, {"key": "9x9/10@standard", "endedAt": 8},
                  {"key": "16x16/40@standard", "endedAt": 9}]):
        try:
            tlc.check_derived("f", rows, traced)
        except ValueError as e:
            assert "rebuild it from this extract" in str(e), e
        else:
            raise AssertionError(f"expected ValueError for {rows}")
    try:
        tlc.check_derived("f", [{"key": "30x16/99@standard", "endedAt": 5}, {"key": "30x16/99@standard", "endedAt": 5},
                                {"key": "9x9/10@standard", "endedAt": 8}], traced)
    except ValueError as e:
        assert "1 duplicate rows" in str(e), e
    else:
        raise AssertionError("expected ValueError for a duplicate row")


def test_extract_files() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        data = pathlib.Path(tmp)
        files = {}
        for name in tlc.EXTRACT_FILES:
            (data / name).write_bytes(name.encode())
            files[name] = hashlib.sha256(name.encode()).hexdigest()
        extract = {"code": {tlc.EXTRACTOR: "a" * 64}, "files": files}
        tlc.check_extract_files(extract, data, "a" * 64)
        for bad, sha, why in (({"code": {tlc.EXTRACTOR: "b" * 64}}, "a" * 64, "not the pinned"),
                              ({}, "a" * 64, "history.json differs")):
            if not bad:
                (data / "history.json").write_bytes(b"edited")
            try:
                tlc.check_extract_files(extract | bad, data, sha)
            except ValueError as e:
                assert why in str(e), e
            else:
                raise AssertionError(f"expected ValueError: {why}")


def test_chronology_over_fitted_games() -> None:
    # 60 wins, the last 10 confirming; win 10 has no checkpoint rows, so the
    # fit's inner folds over the 49 training wins with rows split before
    # win 9, where folds over all 50 training wins would split before win 10.
    def checkpoints(overlap: tuple[int, int]) -> tl.Checkpoints:
        rng = np.random.default_rng(2)
        c, _ = synthetic(rng, 60, 0.5)
        started = c.started.copy()
        ended = c.ended.copy()
        ended[overlap[0]] = started[overlap[1]] + 1000
        keep = c.game_of != 10
        groups = {k: v[keep] for k, v in c.groups.items()}
        return tl.Checkpoints(games=c.games, started=started, ended=ended, form=c.form, game_of=c.game_of[keep],
                              f=c.f[keep], elapsed=c.elapsed[keep], remaining=c.remaining[keep], done=c.done[keep],
                              left=c.left[keep], groups=groups)
    day = np.array([f"d{i // 10:02d}" for i in range(60)])
    cutoff = 50 * 100_000 + 60_000
    # Win 8 still in play when win 9 started straddles the fitted folds' edge.
    try:
        tlc.confirm(checkpoints((8, 9)), day, cutoff, cc.EXPERT, np.random.default_rng(tlc.SEED))
    except ValueError as e:
        assert "inner CV" in str(e), e
    else:
        raise AssertionError("expected ValueError for an overlap at the fitted folds' edge")
    # Win 9 still in play when win 10 started: win 10 is not fitted, so no fold splits them.
    r = tlc.confirm(checkpoints((9, 10)), day, cutoff, cc.EXPERT, np.random.default_rng(tlc.SEED))
    assert r["trainingWins"] == 50 and r["confirmingWins"] == 10, r


def test_confirm() -> None:
    rng = np.random.default_rng(1)
    for effect, confirmed in ((0.5, True), (0.0, False)):
        c, day = synthetic(rng, 300, effect)
        cutoff = int(c.ended[240])
        r = tlc.confirm(c, day, cutoff, cc.EXPERT, np.random.default_rng(tlc.SEED))
        assert r["confirmingWins"] == 60 and r["trainingWins"] == 240, r
        assert r["confirmingCheckpoints"] == 60 * len(tl.REPORT_AT)
        assert r["confirmingFinishDays"] == 6
        assert r["tested"] and r["confirmed"] is confirmed, (effect, r["change"])
        assert set(r["byCheckpoint"]) == {f"{p:.2f}" for p in tl.REPORT_AT}
        assert len(r["confirmingEndedAt"]) == 60 and min(r["confirmingEndedAt"]) == cutoff
        if confirmed:
            assert r["change"]["maeChangeMs"] < 0 and r["finishDayResampledCi95"][1] < 0
    c, day = synthetic(rng, 300, 0.5)
    r = tlc.confirm(c, day, int(c.ended[240]), "9x9/10@standard", np.random.default_rng(tlc.SEED))
    assert not r["tested"] and "confirmed" not in r


def test_frozen_list() -> None:
    try:
        tlc.check_frozen("- `analysis/solve_time/time_left.py` `" + "0" * 64 + "`\n")
    except ValueError as e:
        assert "pins" in str(e), e
    else:
        raise AssertionError("expected ValueError for a partial pin list")


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
    print("time_left_confirm: split, interval, derived-file, confirm, and pin checks pass")
