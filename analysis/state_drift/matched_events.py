"""Do the changes after a survived guess hold against counting reveals that
opened as many squares? reference/internal-state-2026-12-13.md section 6
found that from the move before a guess that did not end the game to the
move after it, tempo slows 21% and top-1 falls 13 points more than around
the game's other moves, and noted that
the guess usually opens new board, so the change may come from the
position rather than the player.

Each move's change is internal_state.mirrored_changes (the mean after
minus the mean before, at offsets 1, 2, and 3-5), in games with a play
day, losses dropping their final 5 moves, exactly as internal_state's
after-event contrast. Signals are internal_state's cross-fitted per-move
move tempo, next-move top-1, and surprise.

Fixed before any result was read: the contrast is the mean change at
survived guesses (internal_state's definition: the move was not among the
proven candidates and classifies as a guess) minus the mean change at
control moves within strata, weighted by the guesses in each stratum, over
strata holding both. Four controls:
- ``all other moves``, strata by board size (the report's comparison, pooled
  over moves rather than averaged per game);
- ``counting reveals``, strata by board size;
- ``counting reveals, same squares opened`` (the primary contrast): strata
  by board size and exact opened count;
- ``... and game third``: also by the third of the board's safe squares
  opened before the move.
95% intervals resample play days, recomputing every stratum mean. The
primary test is the next move (offset 1) against the primary control: the
slowdown holds if its move-tempo interval lies entirely above 0, the top-1
drop if its top-1 interval lies entirely below 0. Other offsets, controls,
and surprise are secondary.

Usage (from analysis/mentation_eval):
  .venv/bin/python ../state_drift/matched_events.py data data/matched-events.json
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

OUTCOMES = (("move_tempo", "% slower"), ("top1", "pct points"), ("surprise", "nats"))
CONTROLS = ("all other moves", "counting reveals", "counting reveals, same squares opened",
            "counting reveals, same squares opened and game third")
PRIMARY = CONTROLS[2]
BOOTSTRAP = 2000
SEED = 20261216


def scaled(unit: str, v: np.ndarray | float) -> np.ndarray | float:
    if unit == "% slower":
        return 100.0 * (np.exp(v) - 1.0)
    if unit == "pct points":
        return 100.0 * v
    return v


def change_table(moves: dict[str, dict[str, np.ndarray]], outcome_of: dict[tuple[str, int], str],
                 day_of: dict[tuple[str, int], str]) -> dict[str, np.ndarray]:
    """One row per move that internal_state's after-event contrast scores:
    board size, play day, guess and counting-reveal flags, opened count, game
    third, the change per outcome and offset label, and per outcome the
    values at the moves just before and after (``{o} before1``, ``{o}
    after1``), nan unless both are finite, so their difference is the
    offset-1 change on the same moves."""
    max_off = max(o for _, offs in ist.EVENT_OFFSETS for o in offs)
    cols: dict[str, list] = {c: [] for c in ("size", "day", "guess", "counting", "kind", "opened", "next_cands", "next_new_cands", "third")}
    changes: dict[str, list] = {f"{o} {label}": [] for o, _ in OUTCOMES for label, _ in ist.EVENT_OFFSETS}
    changes |= {f"{o} {side}1": [] for o, _ in OUTCOMES for side in ("before", "after")}
    for size, key in enumerate(ist.KEYS):
        m = moves[key]
        bounds = np.flatnonzero(np.r_[True, m["game"][1:] != m["game"][:-1], True])
        for lo, hi in zip(bounds[:-1], bounds[1:]):
            if not m["has_day"][lo]:
                continue
            g = int(m["game"][lo])
            end = hi - ist.LOSS_TAIL_EXCLUDE if outcome_of[(key, g)] == "loss" else hi
            if end - lo <= 2 * max_off:
                continue
            t = np.arange(lo + max_off, end - max_off)
            n = len(t)
            cols["size"].append(np.full(n, size))
            cols["day"].append(np.full(n, day_of[(key, g)], dtype=object))
            cols["guess"].append(m["survived_guess"][t] == 1.0)
            cols["counting"].append(m["counting_reveal"][t] == 1.0)
            cols["kind"].append(m["kind"][t])
            cols["opened"].append(m["opened"][t])
            cols["next_cands"].append(m["next_cands"][t])
            cols["next_new_cands"].append(m["next_new_cands"][t])
            cols["third"].append(np.minimum((m["progress"][t] * 3).astype(int), 2))
            for o, _ in OUTCOMES:
                for label, offs in ist.EVENT_OFFSETS:
                    changes[f"{o} {label}"].append(ist.mirrored_changes(m[o][lo:end], offs, max_off)[max_off:end - lo - max_off])
                before, after = m[o][t - 1], m[o][t + 1]
                both = np.isfinite(before) & np.isfinite(after)
                changes[f"{o} before1"].append(np.where(both, before, np.nan))
                changes[f"{o} after1"].append(np.where(both, after, np.nan))
    out = {c: np.concatenate(v) for c, v in cols.items()}
    out |= {c: np.concatenate(v) for c, v in changes.items()}
    if any(np.isnan(out[c]).any() for c in ("opened", "next_cands", "next_new_cands")):
        raise ValueError("a scored move has no next row (a game's last row cannot be scored)")
    return out


def stratified_contrast(d: np.ndarray, event: np.ndarray, control: np.ndarray, stratum: np.ndarray,
                        day: np.ndarray, rng: np.random.Generator, what: str) -> dict:
    """Mean of d at events minus at controls within each stratum, weighted by
    the stratum's events, over strata with both; and the same over play-day
    resamples. Returns raw (unscaled) values. Raises if the data or any
    resample has no stratum holding both, where the contrast is undefined."""
    ok = np.isfinite(d) & (event | control)
    d, event, stratum, day = d[ok], event[ok], stratum[ok], day[ok]
    s_ids, s = np.unique(stratum, return_inverse=True)
    d_ids, dd = np.unique(day, return_inverse=True)
    cell = dd * len(s_ids) + s
    shape = (len(d_ids), len(s_ids))

    def sums(mask: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        return (np.bincount(cell[mask], weights=d[mask], minlength=shape[0] * shape[1]).reshape(shape),
                np.bincount(cell[mask], minlength=shape[0] * shape[1]).reshape(shape).astype(float))
    e_sum, e_n = sums(event)
    c_sum, c_n = sums(~event)

    def contrast(es: np.ndarray, en: np.ndarray, cs: np.ndarray, cn: np.ndarray) -> np.ndarray:
        both = (en > 0) & (cn > 0)
        weight = (en * both).sum(-1)
        if not (weight > 0).all():
            raise ValueError(f"{what}: {int(np.sum(weight == 0))} of {np.size(weight)} samples "
                             "have no stratum holding both events and controls")
        diff = np.where(both, es / np.where(both, en, 1) - cs / np.where(both, cn, 1), 0.0)
        return (en * diff * both).sum(-1) / weight

    point = float(contrast(e_sum.sum(0), e_n.sum(0), c_sum.sum(0), c_n.sum(0)))
    weights = np.zeros((BOOTSTRAP, shape[0]))
    draws = rng.integers(0, shape[0], size=(BOOTSTRAP, shape[0]))
    np.add.at(weights, (np.arange(BOOTSTRAP)[:, None], draws), 1)
    boot = contrast(weights @ e_sum, weights @ e_n, weights @ c_sum, weights @ c_n)
    both = (e_n.sum(0) > 0) & (c_n.sum(0) > 0)
    return {"contrast": point, "ci95": [float(np.percentile(boot, 2.5)), float(np.percentile(boot, 97.5))],
            "events": int(e_n.sum()), "matchedEvents": int(e_n.sum(0)[both].sum()),
            "controls": int(c_n.sum(0)[both].sum())}


Spec = tuple[str, np.ndarray, np.ndarray, np.ndarray]  # (name, events, controls, strata)


def contrasts(table: dict[str, np.ndarray], specs: list[Spec], rng: np.random.Generator) -> dict:
    """Every spec's stratified_contrast per outcome and offset label, raw and scaled."""
    out: dict = {}
    for o, unit in OUTCOMES:
        out[o] = {"unit": unit}
        for label, _ in ist.EVENT_OFFSETS:
            out[o][label] = {}
            for name, events, control, stratum in specs:
                r = stratified_contrast(table[f"{o} {label}"], events, control, stratum, table["day"], rng,
                                        f"{o} offset {label} vs {name}")
                out[o][label][name] = r | {"scaled": float(scaled(unit, r["contrast"])),
                                           "scaledCi95": [float(scaled(unit, v)) for v in r["ci95"]]}
    return out


def compare(table: dict[str, np.ndarray], rng: np.random.Generator) -> dict:
    size = table["size"].astype(np.int64)
    opened = table["opened"].astype(np.int64)
    width = int(opened.max()) + 1
    guess, counting = table["guess"], table["counting"] & ~table["guess"]
    return contrasts(table, [(CONTROLS[0], guess, ~guess, size), (CONTROLS[1], guess, counting, size),
                             (CONTROLS[2], guess, counting, size * width + opened),
                             (CONTROLS[3], guess, counting, (size * width + opened) * 3 + table["third"])], rng)


def by_guess_kind(table: dict[str, np.ndarray], rng: np.random.Generator) -> dict:
    """Added after the primary result was read, so exploratory: over half the
    guesses are flags, which open nothing and so have no counting reveal to
    match; this splits the guesses by kind against like moves."""
    size = table["size"].astype(np.int64)
    guess, kind = table["guess"], table["kind"]
    reveal_guess = guess & (kind == ev_kind("reveal"))
    flag_guess = guess & (kind == ev_kind("flag"))
    return contrasts(table, [
        ("reveal guesses vs counting reveals", reveal_guess, table["counting"] & ~guess, size),
        ("flag guesses vs all other moves", flag_guess, ~guess, size),
        ("flag guesses vs other flags", flag_guess, (kind == ev_kind("flag")) & ~guess, size),
    ], rng)


def ev_kind(name: str) -> int:
    return ist.ev.KINDS.index(name)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("data_dir", type=pathlib.Path)
    parser.add_argument("out_json", type=pathlib.Path)
    args = parser.parse_args()
    _, moves, outcome_of, day_of, _ = ist.build_game_table(args.data_dir)
    table = change_table(moves, outcome_of, day_of)
    del moves
    guess, kind = table["guess"], table["kind"]
    if not np.isin(kind[guess], [ev_kind("reveal"), ev_kind("flag")]).all():
        raise ValueError("a survived guess is neither a reveal nor a flag")
    if (table["opened"][guess & (kind == ev_kind("reveal"))] < 1).any():
        raise ValueError("a reveal guess opened no square")
    guess_opened = table["opened"][guess]
    report = {"definitions": {"offsets": {label: list(offs) for label, offs in ist.EVENT_OFFSETS},
                              "lossTailExclude": ist.LOSS_TAIL_EXCLUDE, "bootstrap": BOOTSTRAP, "seed": SEED,
                              "primary": PRIMARY},
              "scoredMoves": int(len(guess)), "guesses": int(guess.sum()),
              "playDays": int(len(np.unique(table["day"]))),
              "guessesByKind": {k: int((guess & (kind == ev_kind(k))).sum()) for k in ("reveal", "flag")},
              "guessesBySize": {key: {k: int((guess & (kind == ev_kind(k)) & (table["size"] == i)).sum()) for k in ("reveal", "flag")}
                                for i, key in enumerate(ist.KEYS)},
              "revealGuessesOpeningOne": int((table["opened"][guess & (kind == ev_kind("reveal"))] == 1).sum()),
              "countingRevealsOpeningOne": int((table["opened"][table["counting"] & ~guess] == 1).sum()),
              "countingReveals": int((table["counting"] & ~guess).sum()),
              "otherFlags": int(((kind == ev_kind("flag")) & ~guess).sum()),
              "guessOpenedQuantiles": {q: float(np.quantile(guess_opened, float(q))) for q in ("0.25", "0.5", "0.75", "0.9")},
              "revealGuessOpenedQuantiles": {q: float(np.quantile(table["opened"][guess & (kind == ev_kind("reveal"))], float(q)))
                                             for q in ("0.25", "0.5", "0.75", "0.9")},
              "guessesOpeningNothing": int((guess_opened == 0).sum()),
              "contrasts": compare(table, np.random.default_rng(SEED)),
              "exploratoryByGuessKind": by_guess_kind(table, np.random.default_rng(SEED + 1))}
    args.out_json.write_text(json.dumps(report, indent=1) + "\n")
    print(f"{report['scoredMoves']} scored moves, {report['guesses']} survived guesses {report['guessesByKind']} "
          f"({report['guessesOpeningNothing']} opened nothing), {report['countingReveals']} counting reveals, "
          f"{report['otherFlags']} other flags")
    for section in ("contrasts", "exploratoryByGuessKind"):
        print(section)
        for o, unit in OUTCOMES:
            for label, _ in ist.EVENT_OFFSETS:
                for name, r in report[section][o][label].items():
                    print(f"{o:10s} {label:3s} {name:55s} {r['scaled']:+7.2f} {unit} "
                          f"[{r['scaledCi95'][0]:+.2f}, {r['scaledCi95'][1]:+.2f}]  matched {r['matchedEvents']}/{r['events']}")


if __name__ == "__main__":
    main()
