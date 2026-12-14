"""Tests for matched_events.py on hand-built moves.

Usage (from analysis/mentation_eval): .venv/bin/python ../state_drift/test_matched_events.py
"""
from __future__ import annotations

import math

import numpy as np

import internal_state as ist
import matched_events as me

DAY = "2026-12-01"


def test_next_row_values() -> None:
    game = np.array([1, 1, 1, 2, 2])
    prev_opened = np.array([-1, 3, 5, -1, 7])
    got = ist.next_row_values(game, prev_opened)
    assert np.array_equal(got[[0, 1, 3]], [3, 5, 7]) and np.isnan(got[[2, 4]]).all(), got


def synthetic_moves(rng: np.random.Generator) -> tuple[dict, dict, dict, dict]:
    """One won and one lost game of 30 moves for the first size; one short
    game (too short to score) for each other size."""
    moves, outcome_of, day_of = {}, {}, {}
    lengths = {ist.KEYS[0]: ((101, 30, "win"), (102, 30, "loss")), ist.KEYS[1]: ((201, 8, "win"),),
               ist.KEYS[2]: ((301, 8, "win"),)}
    for key, games in lengths.items():
        n = sum(length for _, length, _ in games)
        game = np.concatenate([np.full(length, g) for g, length, _ in games])
        for g, _, outcome in games:
            outcome_of[(key, g)] = outcome
            day_of[(key, g)] = DAY
        guess = (rng.random(n) < 0.2).astype(np.float64)
        kind = np.where(guess == 1, rng.integers(0, 2, n), 0)
        moves[key] = {"game": game, "has_day": np.ones(n, dtype=bool), "survived_guess": guess, "kind": kind,
                      "counting_reveal": (1 - guess) * (rng.random(n) < 0.6),
                      "opened": rng.integers(1, 4, n).astype(np.float64), "next_cands": rng.integers(0, 6, n).astype(np.float64), "next_new_cands": rng.integers(0, 3, n).astype(np.float64),
                      "progress": np.linspace(0, 0.99, n),
                      "move_tempo": rng.normal(size=n), "top1": (rng.random(n) < 0.5).astype(np.float64),
                      "surprise": rng.normal(size=n)}
    return moves, outcome_of, day_of, lengths


def test_change_table_matches_internal_state() -> None:
    moves, outcome_of, day_of, _ = synthetic_moves(np.random.default_rng(3))
    table = me.change_table(moves, outcome_of, day_of)
    max_off = 5
    # The won game scores moves 5..24, the lost game (final 5 dropped) 5..19.
    assert len(table["guess"]) == (30 - 2 * max_off) + (25 - 2 * max_off), len(table["guess"])
    m = moves[ist.KEYS[0]]
    won = slice(0, 30)
    for o, _ in me.OUTCOMES:
        did = ist.event_did_for_segment(m["survived_guess"][won], m[o][won])
        for label, _ in ist.EVENT_OFFSETS:
            rows = slice(0, 30 - 2 * max_off)
            d, ev = table[f"{o} {label}"][rows], table["guess"][rows]
            ok = np.isfinite(d)
            want = d[ok & ev].mean() - d[ok & ~ev].mean()
            assert math.isclose(did[label], want, rel_tol=1e-12), (o, label, did[label], want)
            one = me.stratified_contrast(d, ev, ~ev, np.zeros(len(d), dtype=int), table["day"][rows],
                                         np.random.default_rng(0), "one game")
            assert math.isclose(one["contrast"], want, rel_tol=1e-12), (o, label, one["contrast"], want)
            assert math.isclose(one["ci95"][0], want, rel_tol=1e-12) and math.isclose(one["ci95"][1], want, rel_tol=1e-12)
    assert np.array_equal(table["third"], np.minimum((m["progress"][np.r_[5:25, 35:50]] * 3).astype(int), 2))


def test_stratified_contrast() -> None:
    # Stratum 0: events 2 and 4 against control 1 (difference 2, 2 events);
    # stratum 1: event 10 against controls 4 and 6 (difference 5, 1 event);
    # stratum 2: an event with no control (unmatched); a nan change and a
    # move that is neither are dropped.
    d = np.array([2, 4, 1, 10, 4, 6, 7, np.nan, 99.0])
    ev = np.array([1, 1, 0, 1, 0, 0, 1, 1, 0], dtype=bool)
    ctrl = np.array([0, 0, 1, 0, 1, 1, 0, 0, 0], dtype=bool)
    stratum = np.array([0, 0, 0, 1, 1, 1, 2, 0, 0])
    r = me.stratified_contrast(d, ev, ctrl, stratum, np.full(9, DAY, dtype=object), np.random.default_rng(0), "hand")
    assert math.isclose(r["contrast"], (2 * 2 + 1 * 5) / 3), r
    assert (r["events"], r["matchedEvents"], r["controls"]) == (4, 3, 3), r

    # Events only in one stratum and controls only in another: the contrast
    # is undefined on the data itself, so the call fails.
    try:
        me.stratified_contrast(np.array([1.0, 2, 3, 4]), np.array([1, 1, 0, 0], dtype=bool),
                               np.array([0, 0, 1, 1], dtype=bool), np.array([0, 0, 1, 1]),
                               np.full(4, DAY, dtype=object), np.random.default_rng(0), "no overlap")
    except ValueError as e:
        assert "no overlap" in str(e) and "1 of 1 samples" in str(e), e
    else:
        raise AssertionError("expected ValueError when no stratum holds both")


def test_day_bootstrap() -> None:
    # Three days, each holding events and controls in two strata: every
    # resample's contrast equals the contrast recomputed from the days drawn.
    rng = np.random.default_rng(5)
    n = 90
    day = np.array([f"2026-12-0{i % 3 + 1}" for i in range(n)], dtype=object)
    stratum = np.arange(n) % 2
    ev = (np.arange(n) // 6) % 2 == 0
    d = rng.normal(size=n) + ev
    r = me.stratified_contrast(d, ev, ~ev, stratum, day, np.random.default_rng(11), "days")

    def direct(rows: np.ndarray) -> float:
        total = weight = 0.0
        for k in (0, 1):
            e, c = rows[ev[rows] & (stratum[rows] == k)], rows[~ev[rows] & (stratum[rows] == k)]
            total += len(e) * (d[e].mean() - d[c].mean())
            weight += len(e)
        return total / weight

    days = np.unique(day)
    assert math.isclose(r["contrast"], direct(np.arange(n)), rel_tol=1e-12)
    draws = np.random.default_rng(11).integers(0, len(days), size=(me.BOOTSTRAP, len(days)))
    boot = [direct(np.concatenate([np.flatnonzero(day == days[i]) for i in draw])) for draw in draws]
    assert np.allclose([np.percentile(boot, 2.5), np.percentile(boot, 97.5)], r["ci95"], rtol=1e-12), (r["ci95"], boot[:3])

    # Events only on one day and controls only on the other: some resamples
    # draw one day twice and hold no stratum with both, so the call fails.
    two = np.array(["2026-12-01"] * 3 + ["2026-12-02"] * 3, dtype=object)
    try:
        me.stratified_contrast(np.arange(6.0), np.array([1, 1, 1, 0, 0, 0], dtype=bool),
                               np.array([0, 0, 0, 1, 1, 1], dtype=bool), np.zeros(6, dtype=int), two,
                               np.random.default_rng(0), "split days")
    except ValueError as e:
        assert "split days" in str(e), e
    else:
        raise AssertionError("expected ValueError when a resample has no stratum with both")


def test_compare_controls() -> None:
    # One guess that opened 1 square (change 5); counting reveals that opened
    # 1 (change 1) and 9 (change 100); one other move (change 50).
    n = 4
    table = {"size": np.zeros(n, dtype=int), "day": np.full(n, DAY, dtype=object),
             "guess": np.array([True, False, False, False]), "counting": np.array([False, True, True, False]),
             "kind": np.zeros(n, dtype=int), "opened": np.array([1.0, 1, 9, 1]), "third": np.zeros(n, dtype=int)}
    for o, _ in me.OUTCOMES:
        for label, _ in ist.EVENT_OFFSETS:
            table[f"{o} {label}"] = np.array([5.0, 1, 100, 50])
    got = me.compare(table, np.random.default_rng(0))["top1"]["1"]
    want = {me.CONTROLS[0]: 5 - 151 / 3, me.CONTROLS[1]: 5 - 50.5, me.CONTROLS[2]: 4.0, me.CONTROLS[3]: 4.0}
    for name, value in want.items():
        assert math.isclose(got[name]["contrast"], value), (name, got[name])
        assert math.isclose(got[name]["scaled"], 100 * value), (name, got[name])


def test_by_guess_kind() -> None:
    # A reveal guess (change 5), a flag guess (7), a counting reveal (1), a
    # flag that is not a guess (3), and a chord (20).
    reveal, flag, chord = (ist.ev.KINDS.index(k) for k in ("reveal", "flag", "chord"))
    n = 5
    table = {"size": np.zeros(n, dtype=int), "day": np.full(n, DAY, dtype=object),
             "guess": np.array([True, True, False, False, False]), "counting": np.array([False, False, True, False, False]),
             "kind": np.array([reveal, flag, reveal, flag, chord]), "opened": np.array([2.0, 0, 2, 0, 6]),
             "third": np.zeros(n, dtype=int)}
    for o, _ in me.OUTCOMES:
        for label, _ in ist.EVENT_OFFSETS:
            table[f"{o} {label}"] = np.array([5.0, 7, 1, 3, 20])
    got = me.by_guess_kind(table, np.random.default_rng(0))["surprise"]["3-5"]
    want = {"reveal guesses vs counting reveals": 4.0, "flag guesses vs all other moves": 7 - 8.0,
            "flag guesses vs other flags": 4.0}
    assert set(got) == set(want), got
    for name, value in want.items():
        assert math.isclose(got[name]["contrast"], value), (name, got[name])


def main() -> None:
    test_next_row_values()
    test_change_table_matches_internal_state()
    test_stratified_contrast()
    test_day_bootstrap()
    test_compare_controls()
    test_by_guess_kind()
    print("test_matched_events: ok")


if __name__ == "__main__":
    main()
