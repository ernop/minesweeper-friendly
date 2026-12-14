"""Does the larger top-1 fall around a reveal guess hold when the next
position's candidates are also matched on how many the guess itself
proved? reference/proven-moves-2026-12-13.md found that, from the move
before a survived reveal guess to the move after it, top-1 falls 21.8
points more than around a counting reveal that opened as many squares and
leaves as many proven moves next. The next-move model ranks candidates
partly by how long they have been proven, and after a guess many
candidates may have just been proven by it.

Moves, changes, signals, and the stratified contrast are
matched_events.py's. The proven moves next are the next move's candidates
(proven_moves.py); the new ones are those first proven, or first ready to
chord, at that position, so by the move before it
(internal_state.new_candidates: age 0, the timing model's new-candidate
count).

Fixed before any result was read: events are survived guesses that are
reveals; controls are counting reveals. Controls by stratum, all within
board size:
- ``same squares opened and proven moves next`` (proven_moves.py's
  primary);
- ``same new proven moves next``;
- ``same proven moves next and new``;
- ``same squares opened, proven moves next, and new`` (the primary
  contrast).
The primary test is the top-1 change at the next move (offset 1) against
the primary control: the drop holds if its interval lies entirely below 0.
Move tempo, surprise, other offsets, and other controls are secondary.

Usage (from analysis/mentation_eval):
  .venv/bin/python ../state_drift/new_candidates.py data data/new-candidates.json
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

CONTROLS = ("same squares opened and proven moves next", "same new proven moves next",
            "same proven moves next and new", "same squares opened, proven moves next, and new")
PRIMARY = CONTROLS[3]
SEED = 20261218
QUANTILES = ("0.1", "0.25", "0.5", "0.75", "0.9")


def strata(table: dict[str, np.ndarray]) -> tuple[np.ndarray, np.ndarray]:
    """(squares opened with proven moves next, and that with new) strata codes."""
    size = table["size"].astype(np.int64)
    opened = table["opened"].astype(np.int64)
    cands = table["next_cands"].astype(np.int64)
    new = table["next_new_cands"].astype(np.int64)
    opened_cands = (size * (int(opened.max()) + 1) + opened) * (int(cands.max()) + 1) + cands
    return opened_cands, opened_cands * (int(new.max()) + 1) + new


def compare(table: dict[str, np.ndarray], rng: np.random.Generator) -> dict:
    size = table["size"].astype(np.int64)
    cands = table["next_cands"].astype(np.int64)
    new = table["next_new_cands"].astype(np.int64)
    cands_w, new_w = int(cands.max()) + 1, int(new.max()) + 1
    opened_cands, fine = strata(table)
    guess = table["guess"] & (table["kind"] == me.ev_kind("reveal"))
    counting = table["counting"] & ~table["guess"]
    return me.contrasts(table, [(CONTROLS[0], guess, counting, opened_cands),
                                (CONTROLS[1], guess, counting, size * new_w + new),
                                (CONTROLS[2], guess, counting, (size * cands_w + cands) * new_w + new),
                                (CONTROLS[3], guess, counting, fine)], rng)


def common_cohort(table: dict[str, np.ndarray], rng: np.random.Generator) -> dict:
    """Added after audit 398, so exploratory: the primary and the control
    without new proven moves matched different guesses, so their difference
    mixes the added match with the changed sample. Here both run on the
    guesses the primary matched (per outcome and offset, those with a finite
    change in a primary stratum holding a counting reveal with one); each
    such guess is also matched under the coarser control."""
    coarse, fine = strata(table)
    guess = table["guess"] & (table["kind"] == me.ev_kind("reveal"))
    counting = table["counting"] & ~table["guess"]
    out: dict = {}
    for o, unit in me.OUTCOMES:
        out[o] = {"unit": unit}
        for label, _ in ist.EVENT_OFFSETS:
            d = table[f"{o} {label}"]
            ok = np.isfinite(d)
            matched = guess & ok & np.isin(fine, fine[counting & ok])
            out[o][label] = {}
            for name, stratum in ((CONTROLS[0], coarse), (CONTROLS[3], fine)):
                r = me.stratified_contrast(d, matched, counting, stratum, table["day"], rng,
                                           f"{o} offset {label} vs {name} (common cohort)")
                if r["matchedEvents"] != int(matched.sum()):
                    raise ValueError(f"{o} {label} {name}: {r['matchedEvents']} of {int(matched.sum())} cohort guesses matched")
                out[o][label][name] = r | {"scaled": float(me.scaled(unit, r["contrast"])),
                                           "scaledCi95": [float(me.scaled(unit, v)) for v in r["ci95"]]}
    return out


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

    def next_position(mask: np.ndarray) -> dict:
        new, cands = table["next_new_cands"][mask], table["next_cands"][mask]
        if (new > cands).any():
            raise ValueError("a position has more new candidates than candidates")
        has = cands > 0
        return {"moves": int(mask.sum()), "noNewShare": float(np.mean(new == 0)),
                "newQuantiles": {q: float(np.quantile(new, float(q))) for q in QUANTILES},
                "newShareOfCandidatesMean": float(np.mean(new[has] / cands[has]))}
    report = {"definitions": {"offsets": {label: list(offs) for label, offs in ist.EVENT_OFFSETS},
                              "lossTailExclude": ist.LOSS_TAIL_EXCLUDE, "bootstrap": me.BOOTSTRAP, "seed": SEED,
                              "primary": PRIMARY},
              "scoredMoves": int(len(guess)), "playDays": int(len(np.unique(table["day"]))),
              "nextPosition": {"revealGuesses": next_position(guess), "countingReveals": next_position(counting)},
              "contrasts": compare(table, np.random.default_rng(SEED)),
              "exploratoryCommonCohort": common_cohort(table, np.random.default_rng(SEED + 1))}
    args.out_json.write_text(json.dumps(report, indent=1) + "\n")
    print(f"{report['scoredMoves']} scored moves over {report['playDays']} play days; next position: "
          f"{json.dumps(report['nextPosition'])}")
    for section in ("contrasts", "exploratoryCommonCohort"):
        print(section)
        for o, unit in me.OUTCOMES:
            for label, _ in ist.EVENT_OFFSETS:
                for name, r in report[section][o][label].items():
                    print(f"{o:10s} {label:3s} vs {name:50s} {r['scaled']:+7.2f} {unit} "
                          f"[{r['scaledCi95'][0]:+.2f}, {r['scaledCi95'][1]:+.2f}]  matched {r['matchedEvents']}/{r['events']}")


if __name__ == "__main__":
    main()
