"""Tests for index_targets.py on hand-built games and signals.

Usage (from analysis/mentation_eval): .venv/bin/python ../state_drift/test_index_targets.py
"""
from __future__ import annotations

import math

import numpy as np

import index_targets as it
import internal_state as ist
import replay_index as ri

DAYS_PER_FOLD = 2
GAMES_PER_SESSION = 6


class Logged(dict):
    """A dict that records which keys were read."""

    def __init__(self, *a, **kw):
        super().__init__(*a, **kw)
        self.read: list = []

    def __getitem__(self, key):
        self.read.append(key)
        return super().__getitem__(key)


def synthetic(rng: np.random.Generator) -> tuple[list[dict], dict]:
    """Per play day: one session of 6 games per board size, sharing a
    session level; per game every exclusion set holding its fold gives it
    signals."""
    games, signals = [], {key: Logged({e: {} for e in ri.exclusion_sets(ist.CROSS_FOLDS)}) for key in ist.KEYS}
    ended, session = 1_000, 0
    for fold in range(ist.CROSS_FOLDS):
        for d in range(DAYS_PER_FOLD):
            for key in ist.KEYS:
                level = rng.normal()
                for _ in range(GAMES_PER_SESSION):
                    ended += 1
                    games.append({"key": key, "endedAt": ended, "day": f"f{fold}d{d}", "fold": fold,
                                  "session": session,
                                  "record": {"loss": float(rng.random() < 0.3), "no-op share": float(rng.random())}})
                    for e in signals[key]:
                        if fold in e:
                            signals[key][e][ended] = {f: level + float(rng.normal())
                                                      for f in it.FEATURES if f != "no-op share"}
                session += 1
    return games, signals


def test_no_signal_from_a_model_that_saw_the_outer_fold() -> None:
    games, signals = synthetic(np.random.default_rng(1))
    per_fold = DAYS_PER_FOLD * len(ist.KEYS)
    for outer in range(ist.CROSS_FOLDS):
        for key in ist.KEYS:
            signals[key].read.clear()
        s = it.outer_samples(games, signals, outer, 1)
        assert len(s["test"]["y"]) == per_fold and len(s["train"]["y"]) == 4 * per_fold
        assert {d[:2] for d in s["test"]["day"]} == {f"f{outer}"}
        assert all(not d.startswith(f"f{outer}") for d in s["train"]["day"])
        read = [e for key in ist.KEYS for e in signals[key].read]
        assert read and all(outer in e for e in read), (outer, read)


def test_loss_prefix_and_rest() -> None:
    games, signals = synthetic(np.random.default_rng(2))
    outer, n = 3, 2
    s = it.outer_samples(games, signals, outer, n)
    by_session: dict[int, list[float]] = {}
    for g in games:
        if g["fold"] == outer:
            by_session.setdefault(g["session"], []).append(g["record"]["loss"])
    losses = list(by_session.values())
    assert np.allclose(s["test"]["ownLoss"], [np.mean(v[:n]) for v in losses])
    assert np.allclose(s["test"]["y"][:, it.TARGETS.index("loss share")], [np.mean(v[n:]) for v in losses])


def test_centering_scale_and_loadings_use_training_games_only() -> None:
    games, signals = synthetic(np.random.default_rng(3))
    outer = 1
    base = it.outer_samples(games, signals, outer, 2)
    for key in ist.KEYS:
        for v in signals[key][frozenset({outer})].values():
            for f in v:
                v[f] = 50.0 + 7.0 * v[f]
    moved = it.outer_samples(games, signals, outer, 2)
    assert np.array_equal(base["scale"], moved["scale"]) and np.array_equal(base["loadings"], moved["loadings"])
    assert np.array_equal(base["train"]["x"], moved["train"]["x"])
    assert np.array_equal(base["train"]["y"], moved["train"]["y"])
    assert not np.allclose(base["test"]["x"], moved["test"]["x"])
    noop = it.FEATURES.index("no-op share")
    assert np.array_equal(base["test"]["x"][:, noop], moved["test"]["x"][:, noop])


def test_scaled_prefix() -> None:
    games, signals = synthetic(np.random.default_rng(4))
    outer = 0
    s = it.outer_samples(games, signals, outer, 1)
    r = ri.outer_samples(games, signals, outer, 1)
    assert np.allclose(s["test"]["x"] * s["scale"], r["test"]["x"])
    assert np.allclose(s["train"]["x"] * s["scale"], r["train"]["x"])
    assert np.allclose(s["test"]["y"][:, : len(it.FEATURES)][:, it.FEATURES.index(ri.TARGET)], r["test"]["y"])
    try:
        it.training_scale(np.column_stack([np.ones(10), np.arange(10.0)]))
    except ValueError as e:
        assert "zero spread" in str(e), e
    else:
        raise AssertionError("expected ValueError for a training signal with zero spread")


def test_first_component() -> None:
    rng = np.random.default_rng(5)
    factor = rng.normal(size=400)
    load = np.array([0.9, 0.8, 0.5, 0.7, -0.6])
    mat = factor[:, None] * load + 0.5 * rng.normal(size=(400, len(it.FEATURES)))
    z = mat / np.std(mat, axis=0, ddof=1)
    pc = it.first_component(z - z.mean(axis=0))
    assert pc[it.FEATURES.index("move tempo")] > 0 and math.isclose(float(np.linalg.norm(pc)), 1.0)
    assert np.array_equal(np.sign(pc), np.sign(load))
    ref = ist.pca_summary(mat, it.FEATURES)["pc1Loadings"]
    assert np.allclose(pc, [ref[f] for f in it.FEATURES])
    assert np.allclose(it.first_component(-z), pc)


def test_ridge() -> None:
    rng = np.random.default_rng(6)
    x = rng.normal(size=(60, 3))
    y = 4.0 + x @ np.array([1.0, -2.0, 0.5]) + 0.1 * rng.normal(size=60)
    ols, _ = ri.ols_predict(x[:40], y[:40], x[40:])
    assert np.allclose(it.ridge_fit_predict(x[:40], y[:40], x[40:], 1e-9), ols)
    flat = it.ridge_fit_predict(x[:40], y[:40], x[40:], 1e12)
    assert np.allclose(flat, np.mean(y[:40]), atol=1e-6)  # the intercept is not shrunk


def test_inner_blocks() -> None:
    days = np.array(["d3", "d1", "d2", "d1", "d5", "d4", "d6", "d8", "d7"], dtype=object)
    blocks = it.inner_blocks(days)
    order = {d: b for d, b in zip(days, blocks)}
    assert [order[f"d{i}"] for i in range(1, 9)] == [0, 0, 1, 1, 2, 2, 3, 3]
    try:
        it.inner_blocks(np.array(["a", "b", "c"], dtype=object))
    except ValueError as e:
        assert "3 training play days for 4 inner folds" in str(e), e
    else:
        raise AssertionError("expected ValueError with fewer play days than inner folds")


def test_choose_penalty() -> None:
    rng = np.random.default_rng(7)
    days = np.array([f"d{i // 5:02d}" for i in range(80)], dtype=object)
    x = rng.normal(size=(80, 4))
    assert it.choose_penalty(x, np.full(80, 2.0), days) == max(it.RIDGE_PENALTIES)  # all tie
    exact = x @ np.array([3.0, -1.0, 2.0, 0.5])
    assert it.choose_penalty(x, exact, days) == min(it.RIDGE_PENALTIES)
    noise = rng.normal(size=80)
    assert it.choose_penalty(x, noise, days) > min(it.RIDGE_PENALTIES)


def test_pooled_changes() -> None:
    days = np.array(["a", "a", "b", "c"], dtype=object)
    c0, n0 = np.array([1.0, 2.0, 3.0, 4.0]), np.array([1.0, 2.0, 3.0, 0.0])
    c1, n1 = np.ones(4), np.array([1.0, 0.0, 1.0, 0.0])
    y = np.column_stack([c0, c1] * 3)
    new = np.column_stack([n0, n1] * 3)
    got = it.pooled_changes(days, y, np.zeros_like(y), new, np.random.default_rng(8))
    t0, t1 = 100.0 * (16 - 30) / 30, 100.0 * (2 - 4) / 4
    assert all(math.isclose(got["byTarget"][name]["change"], (t0, t1)[t % 2]) for t, name in enumerate(it.TARGETS))
    assert math.isclose(got["mean"]["change"], (t0 + t1) / 2)
    draws = np.random.default_rng(8).integers(0, 3, size=(ist.BOOTSTRAP, 3))
    sb = np.array([[5.0, 9.0, 16.0], [2.0, 1.0, 1.0]] * 3)
    sn = np.array([[0.0, 0.0, 16.0], [1.0, 0.0, 1.0]] * 3)
    boot = 100.0 * (sn[:, draws].sum(axis=2) - sb[:, draws].sum(axis=2)) / sb[:, draws].sum(axis=2)
    assert np.allclose(got["byTarget"][it.TARGETS[1]]["ci95"], np.percentile(boot[1], [2.5, 97.5]))
    assert np.allclose(got["mean"]["ci95"], np.percentile(boot.mean(axis=0), [2.5, 97.5]))
    for bad_y, bad_base, text in ((y[:, :2], np.zeros((4, 2)), "2 target columns for 6 targets"),
                                  (y, np.column_stack([c0, c1, c0, c1, c0, c0]), "no base error")):
        try:
            it.pooled_changes(days, bad_y, bad_base, bad_y, np.random.default_rng(8))
        except ValueError as e:
            assert text in str(e), e
        else:
            raise AssertionError(f"expected ValueError: {text}")


def test_evaluate_and_own_matches_tempo_only() -> None:
    games, signals = synthetic(np.random.default_rng(9))
    got = it.evaluate(games, signals, 1, np.random.default_rng(10))
    assert got["sessions"] == ist.CROSS_FOLDS * DAYS_PER_FOLD * len(ist.KEYS)
    assert got["playDays"] == ist.CROSS_FOLDS * DAYS_PER_FOLD
    for name in ("pc1VsOwn", "ridgeVsOwn", "ownVsTrainingMean"):
        assert set(got[name]["byTarget"]) == set(it.TARGETS)
        assert all(math.isfinite(v["change"]) for v in got[name]["byTarget"].values())
    assert all(f["ridgePenalty"][t] in it.RIDGE_PENALTIES for f in got["byOuterFold"] for t in it.TARGETS)
    tempo = it.TARGETS.index(ri.TARGET)
    own_sse, ref_sse = 0.0, 0.0
    for outer in range(ist.CROSS_FOLDS):
        s = it.outer_samples(games, signals, outer, 1)
        r = ri.outer_samples(games, signals, outer, 1)
        own, _ = ri.ols_predict(it.own_column(s["train"], tempo)[:, None], s["train"]["y"][:, tempo],
                                it.own_column(s["test"], tempo)[:, None])
        ref, _ = ri.ols_predict(r["train"]["x"][:, [tempo]], r["train"]["y"], r["test"]["x"][:, [tempo]])
        assert np.allclose(own, ref)
        own_sse += float(np.sum((s["test"]["y"][:, tempo] - own) ** 2))
        ref_sse += float(np.sum((r["test"]["y"] - ref) ** 2))
    assert math.isclose(own_sse, ref_sse)


def main() -> None:
    test_no_signal_from_a_model_that_saw_the_outer_fold()
    test_loss_prefix_and_rest()
    test_centering_scale_and_loadings_use_training_games_only()
    test_scaled_prefix()
    test_first_component()
    test_ridge()
    test_inner_blocks()
    test_choose_penalty()
    test_pooled_changes()
    test_evaluate_and_own_matches_tempo_only()
    print("test_index_targets: ok")


if __name__ == "__main__":
    main()
