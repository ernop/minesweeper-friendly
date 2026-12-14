"""Cross-check of next-move.js's fits against the offline harness, step 2 of 2.

Compares, per board size, the readout model NextMove.fit built
(next-move-check.js) with the scipy fits (evaluate.fit_logit,
loss_cue.fit_logistic) on the same rows and features (build-features.js):
the same window of recent games before the held-out ones, split 80/20 into
logit and outside-model games, less any outside-model game that started
before the last logit game ended (next-move.js nextMoveFitSplit). Raises on
any mismatch beyond optimizer tolerance.

Usage: node next-move-check.js DATA_DIR && .venv/bin/python next_move_check.py DATA_DIR
"""
from __future__ import annotations

import json
import pathlib
import sys

import numpy as np

import calibration as cal
import evaluate as ev
import training_size as ts
from loss_cue import fit_logistic

POSITION_CAP = 20000  # next-move.js NEXT_MOVE_POSITION_CAP
LOGIT_SHARE = 0.8  # next-move.js NEXT_MOVE_LOGIT_SHARE
# Two optimizers stop at slightly different points of the same convex loss.
LOSS_TOLERANCE = 1e-6
PROBABILITY_TOLERANCE = 0.01
OUTSIDE_SHARE_TOLERANCE = 0.005


def check_key(rows: ev.Rows, check_dir: pathlib.Path) -> dict:
    slug = "".join(c if c.isalnum() else "_" for c in rows.key)
    model = json.loads((check_dir / f"{slug}.model.json").read_text())

    x, names, groups, row_of = ev.logit_features(rows)
    if model["names"] != names or model["groups"] != groups:
        raise ValueError(f"{rows.key}: feature names or groups differ")

    test = ev.split_games(rows)
    window = ts.recent_rows(rows, ~test, POSITION_CAP)
    games = np.unique(rows.game[window])
    cut = games[int(np.floor(len(games) * LOGIT_SHARE))]
    fit = window & (rows.game < cut)
    rest = window & (rows.game >= cut) & (rows.start >= rows.game[fit].max())
    used = np.unique(rows.game[fit | rest])
    if (len(used), int((fit | rest).sum()), int(used[0]), int(used[-1])) != (
            model["games"], model["positions"], model["firstEndedAt"], model["lastEndedAt"]):
        raise ValueError(f"{rows.key}: JS fit {model['games']} games / {model['positions']} positions differs")
    w_py = ev.fit_logit(rows, x, row_of, fit)
    w_js = np.array(model["weights"])

    keep = np.flatnonzero(fit & (rows.target >= 0))
    take = np.concatenate([np.arange(rows.offsets[r], rows.offsets[r + 1]) for r in keep])
    lens = np.diff(rows.offsets)[keep]
    sub_offsets = np.r_[0, np.cumsum(lens)]
    sub_x = x[take].astype(np.float64)
    target_pos = sub_offsets[:-1] + rows.target[keep]
    loss_args = (sub_x, np.repeat(np.arange(len(keep)), lens), sub_offsets, target_pos, sub_x[target_pos].sum(axis=0))
    loss_py, _ = ev.segment_softmax_loss(w_py, *loss_args)
    loss_js, _ = ev.segment_softmax_loss(w_js, *loss_args)
    del sub_x, take
    if loss_js > loss_py + LOSS_TOLERANCE:
        raise ValueError(f"{rows.key}: JS fit loss {loss_js} above scipy's {loss_py}")

    held_out = np.flatnonzero(test)
    scores_py = x.astype(np.float64) @ w_py
    scores_js = x.astype(np.float64) @ w_js
    del x
    st_py = cal.softmax_stats(scores_py, rows, held_out, 1.0)
    st_js = cal.softmax_stats(scores_js, rows, held_out, 1.0)
    top_gap = float(np.abs(st_py["topP"] - st_js["topP"]).max())
    if top_gap > PROBABILITY_TOLERANCE:
        raise ValueError(f"{rows.key}: held-out top probabilities differ by up to {top_gap}")

    # The outside model, refit in Python on the JS logit's scores so it
    # checks the Newton fit alone.
    rest_js = cal.softmax_stats(scores_js, rows, np.flatnonzero(rest), 1.0)
    outside_py = cal.outside_model_json(fit_logistic(cal.outside_features(rows, rest_js), rest_js["outside"].astype(float)))
    if model["outside"]["features"] != outside_py["features"]:
        raise ValueError(f"{rows.key}: outside features differ")
    q_js = cal.outside_share(model["outside"], cal.outside_features(rows, st_js))
    q_py = cal.outside_share(outside_py, cal.outside_features(rows, st_js))
    share_gap = float(np.abs(q_js - q_py).max())
    if share_gap > OUTSIDE_SHARE_TOLERANCE:
        raise ValueError(f"{rows.key}: held-out outside shares differ by up to {share_gap}")
    return {"candidates": int(rows.offsets[-1]),
            "fitLoss": {"scipy": loss_py, "js": loss_js}, "maxWeightDiff": float(np.abs(w_py - w_js).max()),
            "heldOutTop1": {"scipy": float(st_py["hit"].mean()), "js": float(st_js["hit"].mean())},
            "maxTopProbabilityDiff": top_gap, "maxOutsideShareDiff": share_gap}


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit("usage: next_move_check.py DATA_DIR")
    data_dir = pathlib.Path(sys.argv[1])
    rows_by_key = ev.load(data_dir)
    report = {}
    for key in tuple(ev.WIDTHS):
        report[key] = check_key(rows_by_key.pop(key), data_dir / "next-move-check")
        print(key, json.dumps(report[key]))
    (data_dir / "next-move-check" / "report.json").write_text(json.dumps(report, indent=1) + "\n")


if __name__ == "__main__":
    main()
