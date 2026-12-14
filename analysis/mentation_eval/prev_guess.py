"""Held-out test of a previous-move-was-a-guess term in the next-move model.

reference/new-candidates-2026-12-13.md found that, from the move before a
survived reveal guess to the move after it, top-1 falls about 16 points more
than around a counting reveal leaving the same numbers of proven and new
proven moves next. The model sees the previous move's kind (reveal, flag,
chord, unflag) but not whether it was a guess. If giving it that fact lets
it predict the move after a guess better on held-out games, the change is a
learnable pattern in move choice after a guess.

Rows: every traced Standard move, per board size; split
evaluate.split_games (the latest TEST_FRACTION of games held out, no
training game ending after a held-out game started). Fact per move: the
previous move in the game was a survived reveal guess (not among the
proven candidates, a guess by class, a reveal; the rows after it show it
survived). A per-move fact cancels inside the softmax, so it enters as
interactions with state_terms.INTERACTED_GROUPS (distance from the previous
move, distance relative to the nearest option, and deducible-since age), as
state_terms.py enters its state terms.

Fixed before any result was read:
- Models: ``base`` (evaluate.logit_features) and ``+previous guess``
  (base plus the interactions), each fit on the training games of its size.
- Primary test: the change in held-out top-1 at moves right after a
  reveal guess, pooled over the three sizes (moves whose actual move is a
  candidate). The model learns the change if its 95% interval, from a
  paired bootstrap over held-out games, lies entirely above 0.
- Secondary: the same per size, and the change over all held-out moves
  (pooled and per size); the base model's held-out top-1 after a reveal
  guess against over all moves, descriptive.

Usage: .venv/bin/python prev_guess.py DATA_DIR OUT_JSON
"""
from __future__ import annotations

import json
import pathlib
import sys

import numpy as np

import evaluate as ev
import state_terms as st

BOOTSTRAP_SEED = 20261219


def reveal_guess(rows: ev.Rows) -> np.ndarray:
    """Per row: a reveal not among the proven candidates, a guess by class."""
    return (rows.target < 0) & (rows.tier == ev.TIERS.index("guess")) & (rows.kind == ev.KINDS.index("reveal"))


def prev_reveal_guess(rows: ev.Rows) -> np.ndarray:
    """Per row: the previous row of the same game was a survived reveal guess."""
    same_game_prev = np.r_[False, rows.game[1:] == rows.game[:-1]]
    return same_game_prev & np.r_[False, reveal_guess(rows)[:-1]]


def next_reveal_guess(rows: ev.Rows) -> np.ndarray:
    """Per row: the next row of the same game is a reveal guess that survived
    (a row follows it in the game)."""
    guess = reveal_guess(rows)
    same_next = np.r_[rows.game[1:] == rows.game[:-1], False]
    survived = np.r_[same_next[1:], False]
    return same_next & np.r_[guess[1:], False] & survived


def levels(scopes: dict[str, np.ndarray], base: np.ndarray, new: np.ndarray, cands: np.ndarray) -> dict:
    """Added after the primary result was read (exploratory, descriptive): held-out top-1
    and mean candidates per scope, no intervals."""
    return {name: {"moves": int(sel.sum()), "top1Base": float(base[sel].mean()), "top1New": float(new[sel].mean()),
                   "meanCandidates": float(cands[sel].mean())} for name, sel in scopes.items()}


def held_out_hits(rows: ev.Rows, after: np.ndarray, test: np.ndarray) -> tuple[np.ndarray, dict[str, np.ndarray]]:
    """Held-out scorable rows and, per model, whether its top choice was the actual move."""
    x, _, groups, row_of = ev.logit_features(rows)
    xs = x[:, np.isin(np.array(groups), st.INTERACTED_GROUPS)]
    test_rows = np.flatnonzero(test & (rows.target >= 0))
    hits = {}
    for name in ("base", "+previous guess"):
        xv = x if name == "base" else np.hstack([x, xs * after[row_of][:, None]])
        w = ev.fit_logit(rows, xv, row_of, ~test)
        hits[name] = ev.rank_of_target(xv.astype(np.float64) @ w, rows, test_rows) == 1
        del xv
    return test_rows, hits


def summary(parts: list[tuple[str, np.ndarray, np.ndarray, np.ndarray, np.ndarray]],
            rng: np.random.Generator) -> dict:
    """parts: (key, games, after, base hits, new hits) per held-out scorable row."""
    out = {}
    for scope in ("afterRevealGuess", "allMoves"):
        diff_by_game: dict[tuple[str, int], list[float]] = {}
        base_hits, new_hits = [], []
        for key, games, after, base, new in parts:
            sel = after if scope == "afterRevealGuess" else np.ones(len(after), dtype=bool)
            base_hits.append(base[sel])
            new_hits.append(new[sel])
            for g, d in zip(games[sel], new[sel].astype(float) - base[sel].astype(float)):
                diff_by_game.setdefault((key, int(g)), []).append(float(d))
        b, n = np.concatenate(base_hits), np.concatenate(new_hits)
        if len(b) == 0:
            raise ValueError(f"{scope}: no held-out moves")
        out[scope] = {"moves": int(len(b)), "games": len(diff_by_game), "top1Base": float(b.mean()),
                      "top1New": float(n.mean()), "top1Change": float(n.mean() - b.mean()),
                      "top1ChangeCi95": st.paired(diff_by_game, rng)}
    return out


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit("usage: prev_guess.py DATA_DIR OUT_JSON")
    data_dir, out_path = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
    rng = np.random.default_rng(BOOTSTRAP_SEED)
    rows_by_key = ev.load(data_dir)
    parts = []
    level_parts = []
    report: dict = {"definitions": {"interactedGroups": list(st.INTERACTED_GROUPS), "testFraction": ev.TEST_FRACTION,
                                    "bootstrap": st.BOOTSTRAP, "seed": BOOTSTRAP_SEED}, "bySize": {}}
    for key in st.drift.KEYS:
        rows = rows_by_key.pop(key)
        test = ev.split_games(rows)
        after = prev_reveal_guess(rows)
        test_rows, hits = held_out_hits(rows, after, test)
        parts.append((key, rows.game[test_rows], after[test_rows], hits["base"], hits["+previous guess"]))
        level_parts.append(({"beforeRevealGuess": next_reveal_guess(rows)[test_rows], "afterRevealGuess": after[test_rows],
                             "allMoves": np.ones(len(test_rows), dtype=bool)},
                            hits["base"], hits["+previous guess"], np.diff(rows.offsets)[test_rows]))
        report["bySize"][key] = {"trainingRevealGuessFollowers": int((after & ~test & (rows.target >= 0)).sum())} \
            | summary(parts[-1:], rng)
        del rows
    report["pooled"] = summary(parts, rng)
    report["exploratoryLevels"] = {key: levels(*lp) for key, lp in zip(st.drift.KEYS, level_parts)}
    report["exploratoryLevels"]["pooled"] = levels(
        {name: np.concatenate([lp[0][name] for lp in level_parts]) for name in level_parts[0][0]},
        *(np.concatenate([lp[i] for lp in level_parts]) for i in (1, 2, 3)))
    out_path.write_text(json.dumps(report, indent=1) + "\n")
    for scope_name, res in [*report["bySize"].items(), ("pooled", report["pooled"])]:
        for scope in ("afterRevealGuess", "allMoves"):
            m = res[scope]
            print(f"{scope_name:18s} {scope:16s} {m['moves']:6d} moves  top1 {100 * m['top1Base']:.2f} -> "
                  f"{100 * m['top1New']:.2f}  change {100 * m['top1Change']:+.2f} "
                  f"[{100 * m['top1ChangeCi95'][0]:+.2f}, {100 * m['top1ChangeCi95'][1]:+.2f}] pts", flush=True)
    for scope_name, res in report["exploratoryLevels"].items():
        for name, m in res.items():
            print(f"levels {scope_name:18s} {name:18s} {m['moves']:6d} moves  top1 base {100 * m['top1Base']:.2f}  "
                  f"new {100 * m['top1New']:.2f}  mean candidates {m['meanCandidates']:.1f}")


if __name__ == "__main__":
    main()
