"""Unit tests for internal_state.py helpers (day folds, bootstrap math,
timescale separation, preceding play day, within-game shuffle expectation, and
the mirrored-window event difference-in-differences).

Usage: ../mentation_eval/.venv/bin/python test_internal_state.py
"""

from __future__ import annotations

import itertools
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

    res = ist.compute_timescales(games, np.random.default_rng(1), np.random.default_rng(2))["move tempo"]
    # Lag-1 pairs: day1 (0->1, 1->2, 2->3) = 3; day2 s200 (0->1, 1->2) = 2;
    # day2 s300: (0->2 skipped!), (2->3, 3->4) = 2. Total = 7.
    assert res["lag1SameSession"]["n"] == 7, res["lag1SameSession"]
    # Earlier session same day: only games in session 300 (4 games) have >= 3 games in earlier session 200.
    assert res["earlierSessionSameDay"]["n"] == 4, res["earlierSessionSameDay"]
    # Lag-2+ in same session (requiring >= 2 games at gap >= 2):
    # day1 idx 3 has indices 0,1 (2 games) -> 1; s300 idx 3 (sidx=3) has only sidx=0 (1 game),
    # s300 idx 4 (sidx=4) has sidx=0,2 (2 games) -> 1. Total = 2 (< 3 so r is None, n=2).
    assert res["earlierSameSessionLag2Plus"]["n"] == 2, res["earlierSameSessionLag2Plus"]


def test_lag_decay_with_interleaved_sizes() -> None:
    # One session alternating two board sizes: size_center groups by size, so
    # the lag walk must re-sort by session index to find all 5 lag-1 pairs.
    games = [{"key": ist.KEYS[i % 2], "endedAt": 1000 + i, "day": "2026-10-01", "dayFold": 0,
              "session": 1, "sessionIndex": i, "y": {"move tempo": float(i * i % 7)}} for i in range(6)]
    res = ist.compute_timescales(games, np.random.default_rng(1), np.random.default_rng(2))["move tempo"]
    assert res["sessionLagDecay"]["1"]["n"] == 5, res["sessionLagDecay"]["1"]


def _size_sessions(shared: bool) -> list[dict]:
    # 240 sessions of 8 games on two sizes in random order; the session's
    # offset is shared across sizes or drawn separately per size.
    rng = np.random.default_rng(11)
    games = []
    for s in range(240):
        offsets = rng.normal(size=2)
        if shared:
            offsets[1] = offsets[0]
        for i in range(8):
            k = int(rng.integers(2))
            games.append({"key": ist.KEYS[k], "endedAt": 1000 * s + i, "day": f"d{s % 40:02d}", "dayFold": 0,
                          "session": s, "sessionIndex": i,
                          "y": {"move tempo": float(offsets[k] + rng.normal(scale=0.7))}})
    return games


def test_size_split_separates_sizes() -> None:
    shared = ist.compute_timescales(_size_sessions(True), np.random.default_rng(1), np.random.default_rng(2))["move tempo"]
    per_size = ist.compute_timescales(_size_sessions(False), np.random.default_rng(1), np.random.default_rng(2))["move tempo"]
    m = shared["matchedSameVsOtherSize"]
    assert m["n"] > 200 and m["a"]["r"] > 0.5 and m["b"]["r"] > 0.5, m
    assert m["diff"]["ci95"][0] < 0 < m["diff"]["ci95"][1], m
    m = per_size["matchedSameVsOtherSize"]
    assert m["a"]["r"] > 0.5 and abs(m["b"]["r"]) < 0.15, m
    lag = per_size["sessionLagDecayBySize"]
    assert lag["sameSize"]["1"]["r"] > 0.4 and abs(lag["otherSize"]["1"]["r"]) < 0.15, lag
    assert lag["sameSize"]["1"]["n"] + lag["otherSize"]["1"]["n"] == per_size["sessionLagDecay"]["1"]["n"]
    back = shared["matchedSizeMeanGamesBack"]
    assert back["sameSize"] > 0 and back["otherSize"] > 0, back


def test_session_index_follows_finish_order() -> None:
    # Game A runs 0-100 s, game B (another tab) 10-50 s, game C 120-150 s.
    # B finished first, so it is game 0; A started before B finished, so at
    # A's start no result was known; C starts after both.
    mode = "9x9/10@standard"
    history = {mode: [{"endedAt": 100_000, "timeMs": 100_000, "outcome": "win"},
                      {"endedAt": 50_000, "timeMs": 40_000, "outcome": "loss"},
                      {"endedAt": 150_000, "timeMs": 30_000, "outcome": "win"}]}
    table = ist.dr.session_table(history, [])
    a, b, c = (table[(mode, e)] for e in (100_000, 50_000, 150_000))
    assert (b["index"], a["index"], c["index"]) == (0, 1, 2), (a, b, c)
    assert (b["finishedBefore"], a["finishedBefore"], c["finishedBefore"]) == (0, 0, 2), (a, b, c)
    assert a["previous"] == ist.dr.PREVIOUS[2] and b["previous"] == ist.dr.PREVIOUS[2], (a, b)
    assert c["previous"] == ist.dr.PREVIOUS[0], c
    assert b["minutesIn"] > 0 and a["minutesIn"] == 0, (a, b)


def test_carryover_uses_games_finished_before_start() -> None:
    # Day b: the 4th game started at 9 s, before any of the day's games had
    # finished, so it gets no earlier-today mean; the 5th sees all four.
    days = np.array(["a"] * 3 + ["b"] * 5)
    ended = np.array([1, 2, 3, 10, 11, 12, 20, 30])
    started = np.array([0, 1, 2, 5, 10, 11, 9, 25])
    y = np.array([0.0, 0.0, 0.0, 1.0, 2.0, 3.0, 4.0, 5.0])
    assert ist.dr.MIN_EARLIER_TODAY == 3
    pairs = ist.dr.carryover_pairs(days, ended, started, y)
    assert pairs == [("b", 5.0, 2.5, 0.0)], pairs
    # A day-a board left open until 40 s, past the day-b game starting at
    # 25 s: day b's mean for it holds only the three day-a games ended by
    # then (0, 0, 0); a day-b game starting at 50 s also sees it (value 8).
    days2 = np.array(["a"] * 4 + ["b"] * 5)
    ended2 = np.array([1, 2, 3, 40, 10, 11, 12, 30, 60])
    started2 = np.array([0, 1, 2, 0, 5, 6, 7, 25, 50])
    y2 = np.array([0.0, 0.0, 0.0, 8.0, 1.0, 2.0, 3.0, 4.0, 5.0])
    order = np.argsort(ended2, kind="stable")
    pairs2 = ist.dr.carryover_pairs(days2[order], ended2[order], started2[order], y2[order])
    assert pairs2 == [("b", 4.0, 2.0, 0.0), ("b", 5.0, 2.5, 2.0)], pairs2


def test_today_form_uses_wins_finished_before_start() -> None:
    # Win 2 started at 50 s, before win 1 (the day's first) finished at
    # 100 s, so it has no form yet; win 3 sees wins 1 and 2.
    boards = [{"endedAt": e, "timeMs": t, "bv3": 1} for e, t in ((10, 10), (100, 10), (200, 150), (300, 50))]
    flow = np.array([0.0, 1.0, 3.0, 9.0])
    form = ist.dr.today_form(boards, ["d1", "d2", "d2", "d2"], flow)
    assert np.allclose(form, [[0, 0], [0, 0], [0, 0], [2.0, 1.0]]), form
    # A d1 board left open finishes at 150 s, between d2's wins: it is not
    # part of d2's form for the win starting at 250 s.
    boards2 = [{"endedAt": e, "timeMs": t, "bv3": 1} for e, t in ((10, 10), (100, 10), (150, 145), (300, 50))]
    form2 = ist.dr.today_form(boards2, ["d1", "d2", "d1", "d2"], np.array([0.0, 1.0, 50.0, 9.0]))
    assert np.allclose(form2[3], [1.0, 1.0]), form2


def test_recent_form_uses_wins_finished_before_start() -> None:
    # Wins end at 10, 20, ..., 220 s; a game started at 205 s knows only the
    # 20 wins ended by then, not the one ending at 210 s in another tab.
    w = ist.st.FORM_WINDOW
    wins = [{"endedAt": 10_000 * (i + 1), "timeMs": 1000 * (i + 1), "bv3": 1} for i in range(w + 2)]
    form, prior = ist.st.recent_form(np.array([205_000, 220_001]), wins)
    assert np.allclose(prior, np.log1p([20, 22])), prior
    rates = np.log([1000.0 * (i + 1) for i in range(w + 2)])
    assert np.isclose(form[0], np.median(rates[0:20])) and np.isclose(form[1], np.median(rates[2:22])), form


def test_check_chronological_catches_overlaps() -> None:
    # Ten games, each 5 s long and ending 10 s apart.
    end = np.arange(1, 11) * 10_000
    start = end - 5_000
    folds = ist.st.split_sets(10)["holdout"]
    ist.st.check_chronological(start, end, folds, "clean")
    def expect(s: np.ndarray, fragment: str) -> None:
        try:
            ist.st.check_chronological(s, end, folds, "fixture")
        except ValueError as e:
            assert str(e).startswith(fragment) and "purge" in str(e), e
            return
        raise AssertionError(f"{fragment}: no overlap reported")
    s = start.copy()
    s[8] = end[7] - 1  # the first held-out game started before the last training game ended
    expect(s, "fixture: ")
    s = start.copy()
    s[4] = end[3] - 1  # inside the training set, at an inner forward-chaining boundary
    inner = [tr for tr, _ in ist.st.forward_folds(8)]
    assert any(len(tr) == 4 for tr in inner), inner
    expect(s, "fixture, inner CV: ")
    # Time left fits only games with checkpoint rows: with game 0 absent,
    # the folds over games 1-7 have a boundary between games 1 and 2, which
    # the check finds when given exactly the fitted games.
    s = start.copy()
    s[2] = end[1] - 1
    try:
        ist.st.check_chronological(s, end, [(np.arange(1, 8), np.arange(8, 10))], "time left")
        raise AssertionError("overlap between fitted games 1 and 2 not reported")
    except ValueError as e:
        assert "inner CV" in str(e), e


def test_preceding_day_is_never_replaced() -> None:
    # Day 2 has one game, too few: day 3 gets no preceding-day value (not
    # day 1's), and its 3 games are counted.
    games = []
    for day, count in (("2026-10-01", 3), ("2026-10-02", 1), ("2026-10-03", 3)):
        for i in range(count):
            games.append({"day": day, "y": {"x": float(len(games))}})
    centered = {i: float(i) for i in range(len(games))}
    means, too_few = ist.preceding_day_means(games, centered)
    assert means == {"2026-10-02": 1.0}, means
    assert too_few == 3, too_few


def test_shuffle_expectation_is_exact() -> None:
    seg = np.array([0.3, np.nan, 1.7, -0.4, 2.2, np.nan, 0.9])
    fin = np.flatnonzero(np.isfinite(seg))
    for lag in (1, 2, 3):
        num, null, pairs, sq, cnt = ist.game_lag_sums(seg, lag)
        total = 0.0
        perms = list(itertools.permutations(seg[fin]))
        for perm in perms:
            shuffled = seg.copy()
            shuffled[fin] = perm
            total += ist.game_lag_sums(shuffled, lag)[0]
        assert abs(total / len(perms) - null) < 1e-12, (lag, total / len(perms), null)
        assert cnt == 5.0


def test_event_did_null_and_detection() -> None:
    rng = np.random.default_rng(42)
    # Serially correlated values with events selected on the value itself and
    # no event effect: the mirrored windows must give ~0 at every offset.
    ar = {label: [] for label, _ in ist.EVENT_OFFSETS}
    for _ in range(300):
        x = np.zeros(400)
        for t in range(1, 400):
            x[t] = 0.6 * x[t - 1] + rng.normal()
        res = ist.event_did_for_segment((x > 1.0).astype(np.float64), x)
        for label, v in res.items():
            ar[label].append(v)
    for label, vals in ar.items():
        assert abs(float(np.mean(vals))) < 0.05, f"AR(1) null {label}: {np.mean(vals)}"

    # Independent events, the outcome being the event indicator itself.
    iid = []
    for _ in range(400):
        ev_mask = (rng.random(80) < 0.08).astype(np.float64)
        res = ist.event_did_for_segment(ev_mask, ev_mask)
        if res is not None and "1" in res:
            iid.append(res["1"])
    assert abs(float(np.mean(iid))) < 0.02, f"expected ~0 under independence, got {np.mean(iid)}"

    # A +0.5 shock at t+1 and +0.25 at t+2 after every event; moves of
    # unknown event status (nan) are left out.
    shock = {label: [] for label, _ in ist.EVENT_OFFSETS}
    for _ in range(300):
        ev_mask = np.zeros(80)
        ev_mask[[20, 50]] = 1.0
        ev_mask[[30, 60]] = np.nan
        vals = rng.normal(scale=0.1, size=80)
        vals[[21, 51]] += 0.5
        vals[[22, 52]] += 0.25
        res = ist.event_did_for_segment(ev_mask, vals)
        for label, v in res.items():
            shock[label].append(v)
    assert abs(float(np.mean(shock["1"])) - 0.5) < 0.03
    assert abs(float(np.mean(shock["2"])) - 0.25) < 0.03
    assert abs(float(np.mean(shock["3-5"]))) < 0.03


def test_event_did_reverses_exactly() -> None:
    # Reversing a game in time keeps the same event and control moves and
    # negates each change, so the contrast changes sign exactly.
    rng = np.random.default_rng(5)
    vals = rng.normal(size=60)
    vals[[7, 33]] = np.nan
    ev_mask = (rng.random(60) < 0.2).astype(np.float64)
    ev_mask[12] = np.nan
    fwd = ist.event_did_for_segment(ev_mask, vals)
    back = ist.event_did_for_segment(ev_mask[::-1].copy(), vals[::-1].copy())
    assert fwd is not None and set(fwd) == set(back)
    for label in fwd:
        assert abs(fwd[label] + back[label]) < 1e-12, (label, fwd[label], back[label])


def test_autocorr_names_an_empty_lag() -> None:
    # 40-move wins finite only at moves 0-19 have no lag-20 pair: the error
    # names the scope, signal, and lag.
    vals = np.r_[np.linspace(0.0, 1.9, 20) ** 2, np.full(20, np.nan)]
    moves, outcome_of, day_of = {}, {}, {}
    for i, key in enumerate(ist.KEYS):
        moves[key] = {"game": np.full(40, i + 1), "has_day": np.ones(40, dtype=bool),
                      "move_tempo": vals, "think_time": vals, "surprise": vals}
        outcome_of[(key, i + 1)] = "win"
        day_of[(key, i + 1)] = "2026-10-01"
    try:
        ist.move_autocorrelation(moves, outcome_of, day_of, np.random.default_rng(2))
        raise AssertionError("expected ValueError for an empty lag")
    except ValueError as e:
        assert "allGamesMin25 move_tempo lag 20" in str(e), str(e)


def test_cluster_mean_ci() -> None:
    res = ist.cluster_mean_ci(["a", "a", "b", "c"], np.array([1.0, 3.0, 2.0, 6.0]), np.random.default_rng(3),
                              lambda v: v)
    assert res["n"] == 4 and res["clusters"] == 3 and res["estimate"] == 3.0
    assert res["ci95"][0] <= 3.0 <= res["ci95"][1]


def main() -> None:
    test_day_folds()
    test_cluster_sums_matches_direct_concat()
    test_timescale_disjointness()
    test_lag_decay_with_interleaved_sizes()
    test_size_split_separates_sizes()
    test_session_index_follows_finish_order()
    test_carryover_uses_games_finished_before_start()
    test_today_form_uses_wins_finished_before_start()
    test_recent_form_uses_wins_finished_before_start()
    test_check_chronological_catches_overlaps()
    test_preceding_day_is_never_replaced()
    test_shuffle_expectation_is_exact()
    test_event_did_null_and_detection()
    test_event_did_reverses_exactly()
    test_autocorr_names_an_empty_lag()
    test_cluster_mean_ci()
    print("test_internal_state: ok")


if __name__ == "__main__":
    main()
