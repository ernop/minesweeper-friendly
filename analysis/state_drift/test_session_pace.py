"""Tests for session_pace.py on a hand-built history.

Usage (from analysis/mentation_eval): .venv/bin/python ../state_drift/test_session_pace.py
"""
from __future__ import annotations

import math
from datetime import datetime, timezone

import numpy as np

import session_pace as sp

SMALL, MID, BIG = sp.st.KEYS
MIN = 60_000


def at(day: int, hour: int, minute: int = 0) -> int:
    return int(datetime(2026, 12, day, hour, minute, tzinfo=timezone.utc).timestamp() * 1000)


def win(end: int, time_ms: int, bv3: int = 10, tz: bool = True) -> dict:
    return {"endedAt": end, "timeMs": time_ms, "bv3": bv3, "outcome": "win"} | ({"utcOffsetMin": 0} if tz else {})


def history() -> dict:
    """Day 1: FORM_WINDOW wins of each of two sizes at 100 ms per 3BV, so form
    is log(100) after them. Day 2 (UTC, offset 0, the day turning at 04:00):
    - D 05:00, Intermediate win at 400 ms/3BV (pace log 4), its own session;
    - A 10:00, Beginner win at 200 ms/3BV (pace log 2);
    - B 10:01, Intermediate win at 50 ms/3BV (pace -log 2);
    - C 10:03, Beginner loss, the target;
    - E Intermediate win started 1 s before C and ending 10 s after C's
      start: not finished by C's start, so in none of C's pools;
    - F Beginner loss with no UTC offset: no play day, so no terms."""
    h = {SMALL: [], MID: [], BIG: []}
    for i in range(sp.st.FORM_WINDOW):
        h[SMALL].append(win(at(1, 10) + 2 * i * MIN + 1000, 1000))
        h[MID].append(win(at(1, 10) + (2 * i + 1) * MIN + 1000, 1000))
    c_start = at(2, 10, 3)
    h[MID].append(win(at(2, 5) + 4000, 4000))
    h[SMALL].append(win(at(2, 10) + 2000, 2000))
    h[MID].append(win(at(2, 10, 1) + 500, 500))
    h[SMALL].append({"endedAt": c_start + 30_000, "timeMs": 30_000, "bv3": 10, "outcome": "loss", "utcOffsetMin": 0})
    h[MID].append(win(c_start + 10_000, 11_000))
    h[SMALL].append({"endedAt": at(2, 10, 20), "timeMs": 5000, "bv3": 10, "outcome": "loss"})
    for recs in h.values():
        recs.sort(key=lambda r: r["endedAt"])
    return h


def test_pace_terms() -> None:
    h = history()
    terms, sizes = sp.pace_terms(h, sp.drift.session_table(h, []))
    paces = {(k, e): p for k, e, p in sp.win_paces(h)}
    # Day-1 wins lack FORM_WINDOW earlier wins of their size; the four day-2 wins (D, A, B, E) have them.
    assert len(paces) == 4, sorted(paces)
    assert math.isclose(paces[(MID, at(2, 5) + 4000)], math.log(4))
    c = terms[(SMALL, at(2, 10, 3) + 30_000)]
    expected = [math.log(2) / 6, 0.0, math.log(2) / 6, math.log(4) / 8]
    assert np.allclose(c, expected, atol=1e-12), (c, expected)
    assert sizes[(SMALL, at(2, 10, 3) + 30_000)].tolist() == [1, 2, 1, 3], "pools: A; A, B; A; D, A, B"
    assert (SMALL, at(2, 10, 20)) not in terms, "no UTC offset: no play day, no terms"
    a = terms[(SMALL, at(2, 10) + 2000)]
    assert np.allclose(a, [0, 0, 0, math.log(4) / 6]), a


def test_win_paces_rejects_a_zero_time_win() -> None:
    h = history()
    h[SMALL][0] = h[SMALL][0] | {"timeMs": 0}
    try:
        sp.win_paces(h)
    except ValueError as e:
        assert "without a positive time" in str(e), e
        return
    raise AssertionError("a zero-time win was accepted")


def test_day_changes() -> None:
    errors = {name: np.array([1.0, 2.0, 3.0, 4.0]) for name in ("base",) + sp.TERMS}
    errors[sp.PRIMARY] = np.array([0.0, 2.0, 3.0, 2.0])
    out = sp.day_changes(errors, np.array(["d1", "d1", "d2", "d2"]), np.random.default_rng(0), sp.PAIRS)
    primary = out[f"{sp.PRIMARY} minus base"]
    assert primary["maeChangeMs"] == -0.75, primary
    # Two days: -1 on d1 and -2 on d2 (each over two rows), so every resample lies in [-1, -0.5].
    assert -1.0 <= primary["ci95"][0] <= primary["ci95"][1] <= -0.5, primary
    assert out[f"{sp.TERMS[0]} minus base"] == {"maeChangeMs": 0.0, "ci95": [0.0, 0.0]}
    assert set(out) == {f"{a} minus {b}" for a, b in sp.PAIRS}


def main() -> None:
    test_pace_terms()
    test_win_paces_rejects_a_zero_time_win()
    test_day_changes()
    print("test_session_pace: ok")


if __name__ == "__main__":
    main()
