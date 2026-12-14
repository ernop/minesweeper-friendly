"""Usage (from analysis/mentation_eval): .venv/bin/python ../solve_time/test_confirmation_count.py"""
from __future__ import annotations

import confirmation_count as cc


def main() -> None:
    c = cc.CUTOFF_MS
    games = [
        (cc.EXPERT, c - 1, {"outcome": "win"}),  # before the cutoff
        (cc.EXPERT, c, {"outcome": "win"}),  # at the cutoff, traced: counts
        (cc.EXPERT, c + 1, {"outcome": "win", "evaluationPending": True}),  # record pending
        (cc.EXPERT, c + 2, {"outcome": "loss"}),  # loss
        ("30x16/99@mine-marking", c + 3, {"outcome": "win"}),  # not Standard
        ("9x9/10@standard", c + 4, {"outcome": "win"}),  # non-Expert, untraced
        ("20x20/50@standard", c + 5, {"outcome": "win"}),  # custom Standard board: excluded
        (cc.EXPERT, c + 6, {"outcome": "win"}),  # untraced Expert win: excluded from expert_wins
        (cc.EXPERT, c + 7, {"outcome": "win"}),  # trace pending: excluded from expert_wins
        (cc.EXPERT, c + 8, {"outcome": "win"}),  # trace from another mode at same ms: untraced
    ]
    traces = {
        c: {"endedAt": c, "mode": cc.EXPERT, "outcome": "win"},
        c + 2: {"endedAt": c + 2, "mode": cc.EXPERT, "outcome": "loss"},
        c + 7: {"endedAt": c + 7, "mode": cc.EXPERT, "outcome": "win", "evaluationPending": True},
        c + 8: {"endedAt": c + 8, "mode": "9x9/10@standard", "outcome": "win"},
    }
    got = cc.tally(games, traces)
    assert got == {
        (cc.EXPERT, "win", "traced"): 1,
        (cc.EXPERT, "win", "pending"): 2,
        (cc.EXPERT, "win", "untraced"): 2,
        (cc.EXPERT, "loss", "traced"): 1,
        ("9x9/10@standard", "win", "untraced"): 1,
    }, got
    assert cc.expert_wins(got) == 1, cc.expert_wins(got)

    # Outcome or timestamp mismatch between record and trace fails loudly.
    for bad_trace in (
        {"endedAt": c + 9, "mode": cc.EXPERT, "outcome": "loss"},
        {"endedAt": c + 10, "mode": cc.EXPERT, "outcome": "win"},
    ):
        try:
            cc.tally([(cc.EXPERT, c + 9, {"outcome": "win"})], {c + 9: bad_trace})
        except ValueError:
            pass
        else:
            raise AssertionError(f"expected ValueError for {bad_trace!r}")

    # Session pace: traced Intermediate wins with a UTC offset at or after its later cutoff.
    p, inter = cc.SESSION_PACE_CUTOFF_MS, cc.INTERMEDIATE
    assert p > c
    later = [
        (inter, p - 1, {"outcome": "win", "utcOffsetMin": 480}),  # before the session-pace cutoff
        (inter, p, {"outcome": "win", "utcOffsetMin": 480}),  # at the cutoff, traced: counts
        (inter, p + 1, {"outcome": "win"}),  # no recorded UTC offset
        (inter, p + 2, {"outcome": "win", "utcOffsetMin": 480}),  # untraced
        (inter, p + 3, {"outcome": "loss", "utcOffsetMin": 480}),  # loss
        (cc.EXPERT, p + 4, {"outcome": "win", "utcOffsetMin": 480}),  # another size
        (inter, p + 5, {"outcome": "win", "utcOffsetMin": 480}),  # traced: counts
    ]
    later_traces = {e: {"endedAt": e, "mode": m, "outcome": r["outcome"]} for m, e, r in later if e != p + 2}
    for _, e, r in later:
        r |= {"endedAt": e, "timeMs": 60_000}
    got = cc.session_pace_days(later, later_traces)
    assert got == [cc.drift.play_day(later[1][2]), cc.drift.play_day(later[6][2])], got

    print("test_confirmation_count: ok")


if __name__ == "__main__":
    main()
