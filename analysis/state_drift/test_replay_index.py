"""Tests for replay_index.py on hand-built games and signals.

Usage (from analysis/mentation_eval): .venv/bin/python ../state_drift/test_replay_index.py
"""
from __future__ import annotations

import math

import numpy as np

import internal_state as ist
import replay_index as ri


class Logged(dict):
    """A dict that records which keys were read."""

    def __init__(self, *a, **kw):
        super().__init__(*a, **kw)
        self.read: list = []

    def __getitem__(self, key):
        self.read.append(key)
        return super().__getitem__(key)


def synthetic(rng: np.random.Generator) -> tuple[list[dict], dict]:
    """Per fold: 3 sessions of 5 games, one board size each; per game every
    exclusion set holding its fold gives it signals."""
    games, signals = [], {key: Logged({e: {} for e in ri.exclusion_sets(ist.CROSS_FOLDS)}) for key in ist.KEYS}
    ended = 1_000
    for fold in range(ist.CROSS_FOLDS):
        for s in range(3):
            key = ist.KEYS[s]
            for _ in range(5):
                ended += 1
                games.append({"key": key, "endedAt": ended, "day": f"day{fold}", "fold": fold,
                              "session": fold * 3 + s, "record": {"loss": 0.0, "no-op share": float(rng.random())}})
                for e in signals[key]:
                    if fold in e:
                        signals[key][e][ended] = {f: float(rng.normal()) for f in ri.FEATURES if f != "no-op share"}
    return games, signals


def test_exclusion_sets() -> None:
    sets = ri.exclusion_sets(5)
    assert len(sets) == len(set(sets)) == 15
    for outer in range(5):
        for fold in range(5):
            e = ri.signal_set(fold, outer)
            assert e in sets and outer in e and fold in e, (fold, outer, e)
        assert ri.signal_set(outer, outer) == frozenset({outer})


def test_no_signal_from_a_model_that_saw_the_outer_fold() -> None:
    games, signals = synthetic(np.random.default_rng(1))
    for outer in range(ist.CROSS_FOLDS):
        for key in ist.KEYS:
            signals[key].read.clear()
        s = ri.outer_samples(games, signals, outer, 1)
        assert len(s["test"]["y"]) == 3 and len(s["train"]["y"]) == 12, {k: len(v["y"]) for k, v in s.items()}
        assert set(s["test"]["day"]) == {f"day{outer}"} and f"day{outer}" not in set(s["train"]["day"])
        read = [e for key in ist.KEYS for e in signals[key].read]
        assert read and all(outer in e for e in read), (outer, read)
        assert frozenset({outer}) in read


def test_centering_uses_training_games_only() -> None:
    games, signals = synthetic(np.random.default_rng(2))
    outer = 2
    base = ri.outer_samples(games, signals, outer, 2)
    for key in ist.KEYS:
        for v in signals[key][frozenset({outer})].values():
            for f in v:
                v[f] += 50.0
    shifted = ri.outer_samples(games, signals, outer, 2)
    assert np.array_equal(base["train"]["x"], shifted["train"]["x"])
    assert np.array_equal(base["train"]["y"], shifted["train"]["y"])
    t = ri.FEATURES.index(ri.TARGET)
    moved = np.array([0.0 if f == "no-op share" else 50.0 for f in ri.FEATURES])
    assert np.allclose(shifted["test"]["x"] - base["test"]["x"], moved, rtol=0, atol=1e-9)
    assert np.allclose(shifted["test"]["y"] - base["test"]["y"], moved[t], rtol=0, atol=1e-9)


def test_short_sessions_dropped() -> None:
    games, signals = synthetic(np.random.default_rng(3))
    s = ri.outer_samples(games, signals, 0, 3)  # 5 games < 3 + MIN_REST
    assert ri.MIN_REST == 3 and len(s["train"]["y"]) == 0 and len(s["test"]["y"]) == 0


def test_ols_and_sse_change() -> None:
    rng = np.random.default_rng(4)
    x = rng.normal(size=(30, 2))
    y = 1.5 + x @ np.array([2.0, -1.0])
    pred, beta = ri.ols_predict(x[:20], y[:20], x[20:])
    assert np.allclose(beta, [1.5, 2.0, -1.0]) and np.allclose(pred, y[20:])
    try:
        ri.ols_predict(x[:3], y[:3], x[3:])
    except ValueError as e:
        assert "3 training sessions for 3 coefficients" in str(e), e
    else:
        raise AssertionError("expected ValueError with as many sessions as coefficients")

    days = np.array(["a", "a", "b", "c"], dtype=object)
    yy = np.array([1.0, 2.0, 3.0, 4.0])
    base, new = np.zeros(4), np.array([1.0, 2.0, 3.0, 0.0])
    got = ri.sse_change(days, yy, base, new, np.random.default_rng(5))
    assert math.isclose(got["change"], 100.0 * (16 - 30) / 30)
    draws = np.random.default_rng(5).integers(0, 3, size=(ist.BOOTSTRAP, 3))
    sb, sn = np.array([5.0, 9.0, 16.0]), np.array([0.0, 0.0, 16.0])
    boot = 100.0 * (sn[draws].sum(axis=1) - sb[draws].sum(axis=1)) / sb[draws].sum(axis=1)
    assert np.allclose(got["ci95"], np.percentile(boot, [2.5, 97.5]))


def test_sessions_spanning_days_raise() -> None:
    history = {key: [] for key in ist.KEYS}
    k = ist.KEYS[0]
    history[k] = [{"endedAt": 1, "outcome": "win", "boardChangingClicks": 3, "noOpClicks": 1},
                  {"endedAt": 2, "outcome": "win", "boardChangingClicks": 3, "noOpClicks": 0}]
    sessions = {(k, 1): {"session": 7}, (k, 2): {"session": 7}}
    day_of = {(k, 1): "d1", (k, 2): "d2"}
    for day_fold in ({"d1": 0, "d2": 1}, {"d1": 0, "d2": 0}):  # across folds, and across days in one fold
        try:
            ri.game_table(history, sessions, day_of, day_fold)
        except ValueError as e:
            assert "1 sessions span play days" in str(e), e
        else:
            raise AssertionError(f"expected ValueError for a session spanning play days ({day_fold})")
    games = ri.game_table(history, sessions, {(k, 1): "d1", (k, 2): "d1"}, {"d1": 0})
    assert [g["record"]["no-op share"] for g in games] == [0.25, 0.0]


def test_fold_signals_fit_only_outside_the_exclusion() -> None:
    # Six one-row games on folds 0, 0, 1, 1, 2 and none (-1). Both fits must
    # train only on rows on folds outside the exclusion set and score only
    # rows on folds inside it; the unfolded row takes part in neither.
    from types import SimpleNamespace
    fold = np.array([0, 0, 1, 1, 2, -1])
    rows = SimpleNamespace(key="9x9/10@standard", game=np.arange(1, 7), k=np.zeros(6), target=np.zeros(6, dtype=int),
                           gap=np.full(6, 1000.0))
    rows.gap[1] = np.nan  # no timing for game 2
    fits = {"surprise": [], "tempo": []}

    def surprise(_rows, _x, _row_of, train, sel):
        fits["surprise"].append((train.copy(), sel.copy()))
        return None, np.zeros(len(sel))

    def tempo(_x, _y, train, scored):
        fits["tempo"].append((train.copy(), scored.copy()))
        return np.zeros(int(scored.sum()))

    stand_ins = {(ri.ev, "logit_features"): lambda _rows: (np.zeros((6, 1)), None, None, np.arange(6)),
                 (ist, "timing_features_without_prev_gap"): lambda _rows: (None, np.zeros((6, 1))),
                 (ist, "detour_flags"): lambda _rows: np.zeros(6),
                 (ist, "logit_top1_surprise"): surprise, (ist, "ridge_residuals"): tempo}
    real = {k: getattr(*k) for k in stand_ins}
    for (module, name), f in stand_ins.items():
        setattr(module, name, f)
    exclusions = [frozenset({0}), frozenset({1, 2})]
    try:
        out = ri.fold_signals(rows, fold, exclusions)
    finally:
        for (module, name), f in real.items():
            setattr(module, name, f)
    timed = np.isfinite(rows.gap)
    for i, excl in enumerate(exclusions):
        held = np.isin(fold, sorted(excl))
        train = (fold >= 0) & ~held
        assert np.array_equal(fits["surprise"][i][0], train) and fits["surprise"][i][1].tolist() == np.flatnonzero(held).tolist(), (excl, fits["surprise"][i])
        assert np.array_equal(fits["tempo"][i][0], train & timed) and np.array_equal(fits["tempo"][i][1], held & timed), (excl, fits["tempo"][i])
        assert set(out[excl]) == {int(g) for g in rows.game[held]}, (excl, out[excl])


def main() -> None:
    test_exclusion_sets()
    test_fold_signals_fit_only_outside_the_exclusion()
    test_no_signal_from_a_model_that_saw_the_outer_fold()
    test_centering_uses_training_games_only()
    test_short_sessions_dropped()
    test_ols_and_sse_change()
    test_sessions_spanning_days_raise()
    print("test_replay_index: ok")


if __name__ == "__main__":
    main()
