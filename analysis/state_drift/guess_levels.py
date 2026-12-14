"""Is the top-1 fall around a reveal guess a predictable move before it or an
unpredictable move after it? reference/new-candidates-2026-12-13.md found
that from the move before a survived reveal guess to the move after it,
top-1 falls 15.6 points more than around counting reveals with the same
board size, squares opened, and proven and new proven moves next.
reference/prev-guess-2026-12-13.md found, unmatched, that the held-out
model predicts the move right before a guess in 87% of cases and the move
right after in 71%.

At offset 1 a move's change is the value at the move after minus the value
at the move before (matched_events.change_table's ``before1`` and
``after1``, kept only where both are finite). On those moves and weights the
contrast of the change is exactly the contrast of the after values minus
the contrast of the before values, which this script checks.

Fixed before any result was read: events are survived reveal guesses,
controls counting reveals, strata new_candidates.py's primary (board size,
squares opened, proven moves next, and new proven moves next), contrasts
matched_events.stratified_contrast with play-day resamples (the same draws
for the change and both levels). Two primary tests, on top-1:
- before: the move before a reveal guess is more often the model's first
  choice than the move before a matched counting reveal if the before
  contrast's interval lies entirely above 0;
- after: the move after a reveal guess is less often the model's first
  choice than the move after a matched counting reveal if the after
  contrast's interval lies entirely below 0.
Move tempo and surprise are secondary.

Usage (from analysis/mentation_eval):
  .venv/bin/python ../state_drift/guess_levels.py data data/guess-levels.json
"""
from __future__ import annotations

import argparse
import json
import pathlib
import sys

import numpy as np

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import internal_state as ist  # noqa: E402
import matched_events as me  # noqa: E402
import new_candidates as nc  # noqa: E402

SEED = 20261220
PARTS = (("change", "1"), ("before", "before1"), ("after", "after1"))


def scale(unit: str, part: str, v: float) -> float:
    """matched_events' units, except that a move-tempo level is a log
    press-gap residual, shown x 100 rather than as a ratio."""
    return float(100.0 * v) if unit == "% slower" and part != "change" else float(me.scaled(unit, v))


def compare(table: dict[str, np.ndarray]) -> dict:
    _, fine = nc.strata(table)
    guess = table["guess"] & (table["kind"] == me.ev_kind("reveal"))
    counting = table["counting"] & ~table["guess"]
    out: dict = {}
    for o, unit in me.OUTCOMES:
        out[o] = {"unit": unit}
        for part, column in PARTS:
            r = me.stratified_contrast(table[f"{o} {column}"], guess, counting, fine, table["day"],
                                       np.random.default_rng(SEED), f"{o} {part}")
            out[o][part] = r | {"scaled": scale(unit, part, r["contrast"]),
                                "scaledCi95": [scale(unit, part, v) for v in r["ci95"]]}
        change, before, after = (out[o][part] for part, _ in PARTS)
        if not np.isclose(change["contrast"], after["contrast"] - before["contrast"], rtol=0, atol=1e-9):
            raise ValueError(f"{o}: change {change['contrast']} is not after {after['contrast']} minus before {before['contrast']}")
        if not change["matchedEvents"] == before["matchedEvents"] == after["matchedEvents"]:
            raise ValueError(f"{o}: the change and the levels matched different guesses")
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("data_dir", type=pathlib.Path)
    parser.add_argument("out_json", type=pathlib.Path)
    args = parser.parse_args()
    _, moves, outcome_of, day_of, _ = ist.build_game_table(args.data_dir)
    table = me.change_table(moves, outcome_of, day_of)
    del moves
    report = {"definitions": {"lossTailExclude": ist.LOSS_TAIL_EXCLUDE, "bootstrap": me.BOOTSTRAP, "seed": SEED,
                              "strata": nc.PRIMARY,
                              "tempoLevelUnit": "log press-gap residual x 100 (change: % slower)"},
              "scoredMoves": int(len(table["guess"])), "playDays": int(len(np.unique(table["day"]))),
              "contrasts": compare(table)}
    args.out_json.write_text(json.dumps(report, indent=1) + "\n")
    print(f"{report['scoredMoves']} scored moves over {report['playDays']} play days")
    for o, unit in me.OUTCOMES:
        for part, _ in PARTS:
            r = report["contrasts"][o][part]
            print(f"{o:10s} {part:6s} {r['scaled']:+8.2f} [{r['scaledCi95'][0]:+.2f}, {r['scaledCi95'][1]:+.2f}]  "
                  f"matched {r['matchedEvents']}/{r['events']} against {r['controls']}")


if __name__ == "__main__":
    main()
