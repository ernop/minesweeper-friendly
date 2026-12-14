"""Per-move "why" readout of the fitted next-move model on one game.

For every move of the chosen game it prints the model's top candidates with
their probabilities and, for each, the feature groups that make it stand out
from the other candidates in that position (group score minus the mean over
the position's candidates). Below them it prints the chance that the player
leaves the candidate moves (a guess, an unproven flag, a misread); every
candidate's probability is scaled by one minus that chance. Candidate moves
are proven reveals and flags plus chords on numbers whose placed flags
match the number.

The model comes from a ``calibration.py`` results file (its
``readoutModel``), so the printed probabilities are the ones whose held-out
reliability that study measured. On the file's ``checkGame`` (the latest
held-out game with a candidate move) the readout checks every position's
outside share and top probability against the file's record.

Usage: .venv/bin/python explain.py DATA_DIR CALIBRATION_JSON KEY GAME_INDEX [--top N]
  GAME_INDEX counts held-out games of KEY in time order; -1 is the latest.
"""

from __future__ import annotations

import argparse
import dataclasses
import json
import pathlib

import numpy as np

import calibration as cal
import evaluate as ev

ROW_FIELDS_PER_CANDIDATE = ("c_index", "c_kind", "c_age", "c_level", "c_extra", "c_tech")
GROUPS_SHOWN = 3


def game_rows(rows: ev.Rows, game: int) -> ev.Rows:
    """The rows of one game; every feature is computed within a row, so a
    one-game Rows scores exactly as it does inside the full set."""
    idx = np.flatnonzero(rows.game == game)
    # A game's rows are contiguous, so its features are one slice of the
    # feature matrix.
    if not np.array_equal(idx, np.arange(idx[0], idx[-1] + 1)):
        raise ValueError(f"game {game}: rows are not contiguous")
    starts, ends = rows.offsets[idx], rows.offsets[idx + 1]
    take = np.concatenate([np.arange(a, b) for a, b in zip(starts, ends)])
    fields = {}
    for f in dataclasses.fields(rows):
        value = getattr(rows, f.name)
        if f.name in ("key", "data_dir", "steps_sha256", "history_sha256", "feature_sources", "tech_names"):
            fields[f.name] = value
        elif f.name == "row_first":
            fields[f.name] = value + int(idx[0])
        elif f.name == "offsets":
            fields[f.name] = np.r_[0, np.cumsum(ends - starts)]
        elif f.name in ROW_FIELDS_PER_CANDIDATE:
            fields[f.name] = value[take]
        elif f.name == "tech":
            fields[f.name] = [value[i] for i in idx]
        else:
            fields[f.name] = value[idx]
    return ev.Rows(**fields)


def cell(index: int, width: int) -> str:
    return f"c{index % width + 1} r{index // width + 1}"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("data_dir", type=pathlib.Path)
    parser.add_argument("calibration", type=pathlib.Path)
    parser.add_argument("key")
    parser.add_argument("game_index", type=int)
    parser.add_argument("--top", type=int, default=3)
    args = parser.parse_args()

    board = json.loads(args.calibration.read_text())[args.key]
    model = board["readoutModel"]
    weights = {d["feature"]: d["weight"] for d in model["logitWeights"]}
    rows = ev.load(args.data_dir)[args.key]
    test_games = np.unique(rows.game[ev.split_games(rows)])
    game = int(test_games[args.game_index])
    sub = game_rows(rows, game)
    x, names, groups, _ = ev.logit_features(sub)
    if set(names) != set(weights):
        raise ValueError(f"{args.calibration} was fit on other features than build-features.js wrote; rerun calibration.py")
    w = np.array([weights[n] for n in names])
    scores = x.astype(np.float64) @ w
    contrib, group_names = ev.group_contributions(x, w, groups)
    width = ev.WIDTHS[args.key]

    stats = cal.softmax_stats(scores, sub, np.arange(len(sub.k)), 1.0)
    shares = cal.outside_share(model["outside"], cal.outside_features(sub, stats))
    outside = dict(zip(stats["row"].tolist(), shares.tolist()))
    known = board["checkGame"]
    if game == test_games[known["heldOutIndex"]]:
        for name, found, expected in (("outside shares", shares, known["outsideShares"]),
                                      ("top probabilities", stats["topP"], known["topProbabilities"])):
            if len(found) != len(expected) or not np.allclose(found, expected, rtol=1e-9, atol=0):
                raise ValueError(f"check game {name} differ from {args.calibration}: {found.tolist()} != {expected}")

    ranks = ev.rank_of_target(scores, sub, np.arange(len(sub.k)))
    print(f"{args.key} held-out game {args.game_index}: {len(sub.k)} moves, "
          f"top-1 {np.mean(ranks == 1):.0%}, top-3 {np.mean((ranks >= 1) & (ranks <= 3)):.0%}, "
          f"left the candidate moves {np.mean(ranks[stats['row']] == 0):.0%} (expected {shares.mean():.0%})")
    for r in range(len(sub.k)):
        a, b = sub.offsets[r], sub.offsets[r + 1]
        actual = f"{ev.KINDS[sub.kind[r]]} {cell(sub.index[r], width)}"
        gap = "" if np.isnan(sub.gap[r]) else f", {sub.gap[r]:.0f} ms"
        if b == a:
            print(f"\nmove {sub.k[r]}: {actual} ({ev.REGIMES[sub.regime[r]]}{gap}); nothing is provable")
            continue
        verdict = "not provable from the visible clues" if ranks[r] == 0 else f"ranked {ranks[r]} of {b - a}"
        print(f"\nmove {sub.k[r]}: {actual} ({ev.REGIMES[sub.regime[r]]}{gap}); {verdict}")
        seg = scores[a:b]
        q = outside[r]
        prob = np.exp(seg - seg.max())
        prob *= (1 - q) / prob.sum()
        stand_out = contrib[a:b] - contrib[a:b].mean(axis=0)
        for c in np.argsort(-seg, kind="stable")[:args.top]:
            mark = "*" if c == sub.target[r] else " "
            why = sorted(range(len(group_names)), key=lambda g: -abs(stand_out[c, g]))[:GROUPS_SHOWN]
            reasons = ", ".join(f"{group_names[g]} {stand_out[c, g]:+.2f}" for g in why)
            print(f" {mark}{prob[c]:4.0%} {ev.KINDS[sub.c_kind[a + c]]:6s} {cell(sub.c_index[a + c], width):8s} {reasons}")
        print(f" {'*' if ranks[r] == 0 else ' '}{q:4.0%} outside the candidate moves")


if __name__ == "__main__":
    main()
