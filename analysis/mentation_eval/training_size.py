"""How much recent history the next-move model needs: held-out accuracy of
the conditional logit fit on only the most recent N training positions.

The in-browser readout fits on the player's own games in a worker, so it
cannot hold every position (Expert: about 3.9 million candidate rows). The
split is evaluate.split_games; each fit uses the last N positions before the
held-out games (whole games, cut at the first game that would pass N), and
every fit is scored on the same held-out positions.

Usage: .venv/bin/python training_size.py DATA_DIR OUT_JSON
"""
from __future__ import annotations

import json
import pathlib
import sys
import time

import numpy as np

import calibration as cal
import evaluate as ev

POSITION_CAPS = (1000, 2000, 5000, 10000, 20000, 40000, None)


def recent_rows(rows: ev.Rows, train: np.ndarray, cap: int | None) -> np.ndarray:
    """Training rows of the most recent whole games holding at most ``cap`` positions."""
    if cap is None:
        return train
    idx = np.flatnonzero(train)
    if len(idx) <= cap:
        return train
    first_game = rows.game[idx[-cap]]
    # Whole games only: start at the first game entirely inside the window.
    if idx[-cap] > 0 and rows.game[idx[-cap] - 1] == first_game:
        later = rows.game[idx] > first_game
        first_game = rows.game[idx][later][0]
    return train & (rows.game >= first_game)


def evaluate_key(rows: ev.Rows) -> list[dict]:
    test = ev.split_games(rows)
    train = ~test
    x, _, _, row_of = ev.logit_features(rows)
    ncand = np.diff(rows.offsets)
    test_rows = np.flatnonzero(test)
    out = []
    for cap in POSITION_CAPS:
        fit_rows = recent_rows(rows, train, cap)
        started = time.perf_counter()
        w = ev.fit_logit(rows, x, row_of, fit_rows)
        seconds = time.perf_counter() - started
        scores = x.astype(np.float64) @ w
        stats = cal.softmax_stats(scores, rows, test_rows, 1.0)
        out.append({"positionCap": cap, "fitPositions": int(fit_rows.sum()),
                    "fitGames": int(len(np.unique(rows.game[fit_rows]))),
                    "fitCandidateRows": int(ncand[fit_rows].sum()), "fitSeconds": seconds,
                    "heldOutTop1": float(stats["hit"].mean()),
                    "heldOutLogLossWhereCandidate": float(-np.nanmean(stats["logPActual"]))})
    return out


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit("usage: training_size.py DATA_DIR OUT_JSON")
    data_dir, out_path = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
    rows_by_key = ev.load(data_dir)
    report = {}
    for key in tuple(ev.WIDTHS):
        report[key] = evaluate_key(rows_by_key.pop(key))
        for r in report[key]:
            print(f"{key} cap {r['positionCap']}: {r['fitPositions']} positions / {r['fitGames']} games /"
                  f" {r['fitCandidateRows']} candidate rows, fit {r['fitSeconds']:.1f} s;"
                  f" held-out top-1 {r['heldOutTop1']:.4f}, log loss {r['heldOutLogLossWhereCandidate']:.4f}")
    out_path.write_text(json.dumps(report, indent=1) + "\n")


if __name__ == "__main__":
    main()
