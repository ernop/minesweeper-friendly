"""Held-out test of the previous click's landing point as a next-move cue.

reference/hand-slips-2026-12-14.md found that a correct click beside a
candidate lands toward it far more often when that candidate is played next
(slip-share placebo 0.21 against 0.07 for reveals, 0.12 against -0.04 for
flags). The next-move model knows the previous move's square and kind but
not where in that square the click landed. If giving it the landing point
lets it predict the next move better on held-out games, the landing point
is a learnable cue to what the player meant to do next.

Rows: every traced Standard move, per board size; split
evaluate.split_games (the latest TEST_FRACTION of games held out, no
training game ending after a held-out game started). The previous row of
the same game is the previous move (its square is the row's prev_index).
Feature per candidate: where the previous move's deciding button event
landed (actionXY), measured from the center of that move's own square, as
it lies toward the candidate (``toward = offset . step``, ``step`` the
signs of the column and row steps from that square to the candidate), for
a candidate adjacent to that square (Chebyshev distance 1), else 0. One
column per previous move kind (reveal, flag, chord, unflag), since a
reveal lands at its release and a flag at its press.

**Exploratory on this extraction.** The hand-slip study that suggested
the cue read every game of the 2026-12-11 extraction, the held-out ones
included, so a gain here is exploratory, not a confirmation (Codex audit
560). A confirmation needs games played after this design and the code
were frozen: train on every game before the freeze, test on games that
ended after it, with this script's models and primary test unchanged.

Fixed before any result was read:
- Models: ``base`` (evaluate.logit_features) and ``+landing`` (base plus
  the four columns), each fit on the training games of its size.
- Primary test: the change in held-out top-1 at moves where some candidate
  is adjacent to the previous move's square (the feature can be nonzero),
  pooled over the three sizes (moves whose actual move is a candidate). The
  model learns the cue if its 95% interval, from a paired bootstrap over
  held-out games, lies entirely above 0.
- Secondary: the same per size; the change over all held-out moves (pooled
  and per size); the change by previous move kind (pooled); and the
  fitted weights of the four columns per size, descriptive.

Usage: .venv/bin/python landing_cue.py DATA_DIR OUT_JSON
"""
from __future__ import annotations

import json
import pathlib
import sys

import numpy as np

import evaluate as ev
import state_terms as st

BOOTSTRAP_SEED = 20261214
MODELS = ("base", "+landing")


def previous_offset(rows: ev.Rows) -> tuple[np.ndarray, np.ndarray]:
    """Per row: whether a previous move of the same game exists, and that
    move's landing offset from the center of its own square (squares)."""
    width = ev.WIDTHS[rows.key]
    has_prev = np.r_[False, rows.game[1:] == rows.game[:-1]]
    if not np.array_equal(rows.prev_index[1:][has_prev[1:]], rows.index[:-1][has_prev[1:]]):
        raise ValueError(f"{rows.key}: a row's prev_index is not the square of the row before it")
    if not np.array_equal(rows.prev_kind[1:][has_prev[1:]], rows.kind[:-1][has_prev[1:]]):
        raise ValueError(f"{rows.key}: a row's prev_kind is not the kind of the row before it")
    centre = np.c_[rows.index % width + 0.5, rows.index // width + 0.5]
    offset = rows.action_xy - centre
    return has_prev, np.vstack([np.zeros((1, 2)), offset[:-1]])


def landing_columns(rows: ev.Rows, row_of: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Per candidate, the previous landing offset toward it, one column per
    previous move kind (0 where the candidate is not adjacent to the previous
    move's square or the row has no previous move); and per row, whether some
    candidate is adjacent to that square."""
    width = ev.WIDTHS[rows.key]
    has_prev, offset = previous_offset(rows)
    prev = rows.prev_index[row_of]
    sx = np.sign(rows.c_index % width - prev % width)
    sy = np.sign(rows.c_index // width - prev // width)
    adjacent = (np.maximum(np.abs(rows.c_index % width - prev % width), np.abs(rows.c_index // width - prev // width)) == 1)
    adjacent &= has_prev[row_of]
    toward = np.where(adjacent, offset[row_of, 0] * sx + offset[row_of, 1] * sy, 0.0)
    kind = rows.prev_kind[row_of]
    columns = np.stack([toward * (kind == k) for k in range(len(ev.KINDS))], axis=1).astype(np.float32)
    any_adjacent = np.zeros(len(rows.game), dtype=bool)
    any_adjacent[row_of[adjacent]] = True
    return columns, any_adjacent


def held_out_hits(rows: ev.Rows, test: np.ndarray) -> tuple[np.ndarray, dict[str, np.ndarray], np.ndarray, np.ndarray]:
    """Held-out scorable rows, per model whether its top choice was the
    actual move, whether each such row has a candidate beside the previous
    move's square, and the +landing model's weights on the four columns."""
    x, _, _, row_of = ev.logit_features(rows)
    columns, any_adjacent = landing_columns(rows, row_of)
    test_rows = np.flatnonzero(test & (rows.target >= 0))
    hits = {}
    weights = None
    for name in MODELS:
        xv = x if name == "base" else np.hstack([x, columns])
        w = ev.fit_logit(rows, xv, row_of, ~test)
        hits[name] = ev.rank_of_target(xv.astype(np.float64) @ w, rows, test_rows) == 1
        if name == "+landing":
            weights = w[-len(ev.KINDS):]
        del xv
    return test_rows, hits, any_adjacent[test_rows], weights


def summary(parts: list[tuple[str, np.ndarray, np.ndarray, np.ndarray, np.ndarray]], rng: np.random.Generator) -> dict:
    """parts: (key, games, scope, base hits, new hits) per held-out scorable row."""
    diff_by_game: dict[tuple[str, int], list[float]] = {}
    base_hits, new_hits = [], []
    for key, games, scope, base, new in parts:
        base_hits.append(base[scope])
        new_hits.append(new[scope])
        for g, d in zip(games[scope], new[scope].astype(float) - base[scope].astype(float)):
            diff_by_game.setdefault((key, int(g)), []).append(float(d))
    b, n = np.concatenate(base_hits), np.concatenate(new_hits)
    if len(b) == 0:
        raise ValueError("no held-out moves in this scope")
    return {"moves": int(len(b)), "games": len(diff_by_game), "top1Base": float(b.mean()), "top1New": float(n.mean()),
            "top1Change": float(n.mean() - b.mean()), "top1ChangeCi95": st.paired(diff_by_game, rng)}


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit("usage: landing_cue.py DATA_DIR OUT_JSON")
    data_dir, out_path = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
    rng = np.random.default_rng(BOOTSTRAP_SEED)
    rows_by_key = ev.load(data_dir)
    first = next(iter(rows_by_key.values()))
    report: dict = {"source": {"stepsSha256": first.steps_sha256, "historySha256": first.history_sha256},
                    "definitions": {"testFraction": ev.TEST_FRACTION, "bootstrap": st.BOOTSTRAP, "seed": BOOTSTRAP_SEED,
                                    "columns": [f"landing toward, previous {k}" for k in ev.KINDS]},
                    "bySize": {}}
    parts = []
    for key in st.drift.KEYS:
        rows = rows_by_key.pop(key)
        test = ev.split_games(rows)
        test_rows, hits, adjacent, weights = held_out_hits(rows, test)
        games = rows.game[test_rows]
        prev_kind = rows.prev_kind[test_rows]
        parts.append((key, games, adjacent, prev_kind, hits["base"], hits["+landing"]))
        report["bySize"][key] = {
            "weights": {k: float(v) for k, v in zip(ev.KINDS, weights)},
            "besideCandidate": summary([(key, games, adjacent, hits["base"], hits["+landing"])], rng),
            "allMoves": summary([(key, games, np.ones(len(games), dtype=bool), hits["base"], hits["+landing"])], rng)}
        del rows
    report["pooled"] = {
        "besideCandidate": summary([(k, g, a, b, n) for k, g, a, _, b, n in parts], rng),
        "allMoves": summary([(k, g, np.ones(len(g), dtype=bool), b, n) for k, g, _, _, b, n in parts], rng),
        "besideCandidateByPreviousKind": {
            kind: summary([(k, g, a & (pk == i), b, n) for k, g, a, pk, b, n in parts], rng)
            for i, kind in enumerate(ev.KINDS) if any((a & (pk == i)).any() for _, _, a, pk, _, _ in parts)}}
    out_path.write_text(json.dumps(report, indent=1) + "\n")
    for scope_name, res in [*report["bySize"].items(), ("pooled", report["pooled"])]:
        for scope in ("besideCandidate", "allMoves"):
            m = res[scope]
            print(f"{scope_name:18s} {scope:16s} {m['moves']:6d} moves  top1 {100 * m['top1Base']:.2f} -> "
                  f"{100 * m['top1New']:.2f}  change {100 * m['top1Change']:+.2f} "
                  f"[{100 * m['top1ChangeCi95'][0]:+.2f}, {100 * m['top1ChangeCi95'][1]:+.2f}] pts", flush=True)


if __name__ == "__main__":
    main()
