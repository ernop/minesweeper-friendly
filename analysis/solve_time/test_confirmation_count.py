"""Usage (from analysis/mentation_eval): .venv/bin/python ../solve_time/test_confirmation_count.py"""
from __future__ import annotations

import confirmation_count as cc


def main() -> None:
    c = cc.CUTOFF_MS
    games = [
        (cc.EXPERT, c - 1, {"outcome": "win"}),  # before the cutoff
        (cc.EXPERT, c, {"outcome": "win"}),  # at the cutoff counts
        (cc.EXPERT, c + 1, {"outcome": "win", "evaluationPending": True}),
        (cc.EXPERT, c + 2, {"outcome": "loss"}),
        ("30x16/99@mine-marking", c + 3, {"outcome": "win"}),  # not Standard
        ("9x9/10@standard", c + 4, {"outcome": "win"}),
    ]
    got = cc.tally(games, traced={c, c + 2})
    assert got == {(cc.EXPERT, "win", "traced"): 1, (cc.EXPERT, "win", "pending"): 1, (cc.EXPERT, "loss", "traced"): 1,
                   ("9x9/10@standard", "win", "untraced"): 1}, got
    print("test_confirmation_count: ok")


if __name__ == "__main__":
    main()
