"""Does the change after a reveal guess hold when the next position offers
as many proven moves? reference/matched-events-2026-12-13.md found that,
from the move before a survived reveal guess to the move after it, tempo
slows 8.3% and top-1 falls 19.2 points more than around a counting reveal
that opened as many squares, and noted that the position after a guess may
offer fewer proven moves.

Moves, changes, signals, and the stratified contrast are
matched_events.py's (internal_state's after-event moves and mirrored
changes; strata weighted by their events; play-day resamples). The proven
moves a position offers are the next move's candidates (next-move.js:
chord-ready numbers, squares proven safe, and squares proven to be mines,
at any deduction level).

Fixed before any result was read: events are survived guesses that are
reveals; controls are counting reveals. Controls by stratum:
- ``same squares opened``: board size and exact squares opened
  (matched_events' primary, here with reveal guesses only);
- ``same proven moves next``: board size and the exact number of proven
  moves the next position offers;
- ``same squares opened and proven moves next`` (the primary contrast);
- ``... and game third``: also by the third of the board's safe squares
  opened before the move.
The primary test is the next move (offset 1) against the primary control:
the slowdown holds if its move-tempo interval lies entirely above 0, the
top-1 drop if its top-1 interval lies entirely below 0. Other offsets,
controls, and surprise are secondary.

Usage (from analysis/mentation_eval):
  .venv/bin/python ../state_drift/proven_moves.py data data/proven-moves.json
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

CONTROLS = ("same squares opened", "same proven moves next", "same squares opened and proven moves next",
            "same squares opened and proven moves next and game third")
PRIMARY = CONTROLS[2]
SEED = 20261217
QUANTILES = ("0.1", "0.25", "0.5", "0.75", "0.9")


def compare(table: dict[str, np.ndarray], rng: np.random.Generator) -> dict:
    size = table["size"].astype(np.int64)
    opened = table["opened"].astype(np.int64)
    cands = table["next_cands"].astype(np.int64)
    opened_w, cands_w = int(opened.max()) + 1, int(cands.max()) + 1
    both = (size * opened_w + opened) * cands_w + cands
    guess = table["guess"] & (table["kind"] == me.ev_kind("reveal"))
    counting = table["counting"] & ~table["guess"]
    return me.contrasts(table, [(CONTROLS[0], guess, counting, size * opened_w + opened),
                                (CONTROLS[1], guess, counting, size * cands_w + cands),
                                (CONTROLS[2], guess, counting, both),
                                (CONTROLS[3], guess, counting, both * 3 + table["third"])], rng)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("data_dir", type=pathlib.Path)
    parser.add_argument("out_json", type=pathlib.Path)
    args = parser.parse_args()
    _, moves, outcome_of, day_of, _ = ist.build_game_table(args.data_dir)
    table = me.change_table(moves, outcome_of, day_of)
    del moves
    guess = table["guess"] & (table["kind"] == me.ev_kind("reveal"))
    counting = table["counting"] & ~table["guess"]

    def proven_next(mask: np.ndarray) -> dict:
        c = table["next_cands"][mask]
        return {"moves": int(mask.sum()), "noneShare": float(np.mean(c == 0)),
                "quantiles": {q: float(np.quantile(c, float(q))) for q in QUANTILES}}
    report = {"definitions": {"offsets": {label: list(offs) for label, offs in ist.EVENT_OFFSETS},
                              "lossTailExclude": ist.LOSS_TAIL_EXCLUDE, "bootstrap": me.BOOTSTRAP, "seed": SEED,
                              "primary": PRIMARY},
              "scoredMoves": int(len(guess)), "playDays": int(len(np.unique(table["day"]))),
              "provenMovesNext": {"revealGuesses": proven_next(guess), "countingReveals": proven_next(counting)},
              "contrasts": compare(table, np.random.default_rng(SEED))}
    args.out_json.write_text(json.dumps(report, indent=1) + "\n")
    print(f"{report['scoredMoves']} scored moves over {report['playDays']} play days; proven moves next: "
          f"{json.dumps(report['provenMovesNext'])}")
    for o, unit in me.OUTCOMES:
        for label, _ in ist.EVENT_OFFSETS:
            for name, r in report["contrasts"][o][label].items():
                print(f"{o:10s} {label:3s} vs {name:58s} {r['scaled']:+7.2f} {unit} "
                      f"[{r['scaledCi95'][0]:+.2f}, {r['scaledCi95'][1]:+.2f}]  matched {r['matchedEvents']}/{r['events']}")


if __name__ == "__main__":
    main()
