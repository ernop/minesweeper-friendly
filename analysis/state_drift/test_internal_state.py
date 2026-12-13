"""Unit tests for internal_state.py helpers (zero-leakage folds, bootstrap math,
timescale separation, and difference-in-differences event control).

Usage: ../mentation_eval/.venv/bin/python test_internal_state.py
"""

from __future__ import annotations

import pathlib
import sys

import numpy as np

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import internal_state as ist  # noqa: E402


def test_day_folds() -> None:
    days = [f"2026-10-{d:02d}" for d in range(1, 11)]
    folds = ist.contiguous_day_folds(days + ["2026-10-01", "2026-10-05"], n_folds=5)
    assert len(folds) == 10
    assert [folds[d] for d in days] == [0, 0, 1, 1, 2, 2, 3, 3, 4, 4]
    try:
        ist.contiguous_day_folds(["2026-10-01", "2026-10-02"], n_folds=5)
        raise AssertionError("expected ValueError when fewer days than folds")
    except ValueError:
        pass


def test_cluster_sums_matches_direct_concat() -> None:
    rng = np.random.default_rng(7)
    clusters = np.array(["a", "a", "a", "b", "b", "c", "c", "c", "c", "d", "d"])
    x = rng.normal(size=len(clusters))
    y = 0.6 * x + rng.normal(scale=0.5, size=len(clusters))
    uniq, n_c, sx, sy, sxx, syy, sxy = ist._cluster_sums(clusters, x, y)
    weights = np.array([[2, 0, 1, 1], [1, 2, 0, 1], [0, 1, 3, 0]], dtype=np.float64)
    fast = ist._corr_from_sums(weights @ n_c, weights @ sx, weights @ sy,
                               weights @ sxx, weights @ syy, weights @ sxy)
    for row_i, w in enumerate(weights):
        pick = np.concatenate([np.tile(np.flatnonzero(clusters == u), int(cnt))
                               for u, cnt in zip(uniq, w) if cnt > 0])
        exact = float(np.corrcoef(x[pick], y[pick])[0, 1])
        assert abs(float(fast[row_i]) - exact) < 1e-12


def test_timescale_disjointness() -> None:
    # Two play days, day 2 has two sessions (sid=200 and sid=300).
    # Verify earlierSessionSameDay uses only sid < current sid, and lag1 requires sessionIndex diff == 1.
    games = []
    # Day 1: 4 games in session 100
    for i in range(4):
        games.append({"key": ist.KEYS[0], "endedAt": 1000 + i, "day": "2026-10-01", "dayFold": 0,
                      "session": 100, "sessionIndex": i, "y": {"move tempo": float(i)}})
    # Day 2, session 200: 3 games
    for i in range(3):
        games.append({"key": ist.KEYS[0], "endedAt": 2000 + i, "day": "2026-10-02", "dayFold": 1,
                      "session": 200, "sessionIndex": i, "y": {"move tempo": 10.0 + i}})
    # Day 2, session 300: games at sessionIndex 0, 2, 3, 4 (index 1 omitted to test strict lag-1)
    for idx_i, sidx in enumerate((0, 2, 3, 4)):
        games.append({"key": ist.KEYS[0], "endedAt": 3000 + idx_i, "day": "2026-10-02", "dayFold": 1,
                      "session": 300, "sessionIndex": sidx, "y": {"move tempo": 20.0 + idx_i}})

    res = ist.compute_timescales(games, np.random.default_rng(1))["move tempo"]
    # Lag-1 pairs: day1 (0->1, 1->2, 2->3) = 3; day2 s200 (0->1, 1->2) = 2;
    # day2 s300: (0->2 skipped!), (2->3, 3->4) = 2. Total = 7.
    assert res["lag1SameSession"]["n"] == 7, res["lag1SameSession"]
    # Earlier session same day: only games in session 300 (4 games) have >= 3 games in earlier session 200.
    assert res["earlierSessionSameDay"]["n"] == 4, res["earlierSessionSameDay"]
    # Lag-2+ in same session (requiring >= 2 games at gap >= 2):
    # day1 idx 3 has indices 0,1 (2 games) -> 1; s300 idx 3 (sidx=3) has only sidx=0 (1 game),
    # s300 idx 4 (sidx=4) has sidx=0,2 (2 games) -> 1. Total = 2 (< 3 so r is None, n=2).
    assert res["earlierSameSessionLag2Plus"]["n"] == 2, res["earlierSameSessionLag2Plus"]


def test_event_did_unbiased_on_iid_and_detects_shock() -> None:
    rng = np.random.default_rng(42)
    # Under IID Bernoulli events (even when the outcome IS the event indicator itself!),
    # conditioning pre-window on zero events must produce ~0 DiD against clean-pre controls.
    iid_diffs = []
    for _ in range(400):
        ev_mask = rng.random(80) < 0.08
        vals = ev_mask.astype(np.float64)
        res = ist.event_did_for_segment(ev_mask, vals)
        if res is not None and "1" in res:
            iid_diffs.append(res["1"])
    mean_iid = float(np.mean(iid_diffs))
    assert abs(mean_iid) < 0.02, f"expected ~0 DiD under IID, got {mean_iid}"

    # Inject a +0.5 shock at t+1 and +0.25 at t+2 after every onset event.
    shock_1, shock_2, shock_35 = [], [], []
    for _ in range(300):
        ev_mask = np.zeros(80, dtype=bool)
        ev_mask[20] = True
        ev_mask[50] = True
        vals = rng.normal(scale=0.1, size=80)
        vals[21] += 0.5
        vals[22] += 0.25
        vals[51] += 0.5
        vals[52] += 0.25
        res = ist.event_did_for_segment(ev_mask, vals)
        assert res is not None
        shock_1.append(res["1"])
        shock_2.append(res["2"])
        shock_35.append(res["3-5"])
    assert abs(float(np.mean(shock_1)) - 0.5) < 0.03
    assert abs(float(np.mean(shock_2)) - 0.25) < 0.03
    assert abs(float(np.mean(shock_35))) < 0.03


def test_oof_ridge_no_leakage() -> None:
    rng = np.random.default_rng(99)
    n = 150
    folds = np.repeat(np.arange(5), n // 5)
    x = rng.normal(size=(n, 5))
    y = rng.normal(size=n)  # pure noise
    preds, alphas = ist.fit_ridge_cv_by_fold(x, y, folds)
    assert np.all(np.isfinite(preds))
    assert np.all(np.isin(alphas, ist.RIDGE_ALPHAS))
    assert abs(ist.safe_corr(preds, y)) < 0.25


def main() -> None:
    test_day_folds()
    test_cluster_sums_matches_direct_concat()
    test_timescale_disjointness()
    test_event_did_unbiased_on_iid_and_detects_shock()
    test_oof_ridge_no_leakage()
    print("test_internal_state: ok")


if __name__ == "__main__":
    main()
