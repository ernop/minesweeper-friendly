"""Exploratory: the readout's chance of another move with the hybrid model.

The app's next-move readout scales every candidate's chance by one minus an
outside share q, the chance the player makes none of the candidate moves (a
guess, a flag no number proves, removing a flag). q comes from a logistic
model (calibration.py's OUTSIDE_FEATURES, one of them the logit's top
probability) fitted on the newer games of the readout's window
(nextMoveFitSplit). Moving the readout to the hybrid two-stage model changes
that top probability, so the outside model has to be refitted on the
hybrid's probabilities. This fits both readouts as the app would, at the
readout's window before the confirmation's games, and scores them on those
games (two_stage_window.py's design):

- **base:** today's readout: the conditional logit on the window's older
  games, the outside model on its newer games.
- **hybrid:** the three hybrid models on the older games
  (two_stage_confirm.score_size's fits), the outside model refitted on the
  hybrid's probabilities on the newer games.

Per readout, over the moves made where the board offered at least one
candidate (elsewhere the readout says "no candidate move" and gives no
chances; their count is reported): the log loss of the move played, outside moves included (log q
for an outside move, log(1 - q) + log p for a candidate); the mean q
against the outside share observed; q's AUC; and the top candidate's
reliability with q applied (calibration.reliability). The contrast hybrid
minus base on that log loss has a 95% interval from paired resamples of the
scored games. Nothing here is a test.

Usage, from analysis/mentation_eval, on a data directory as for
two_stage_window.py:

    .venv/bin/python two_stage_outside.py DIR CONFIRM_JSON OUT_JSON
"""
from __future__ import annotations

import json
import pathlib
import sys

import numpy as np

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import calibration as cal  # noqa: E402
import evaluate as ev  # noqa: E402
import jump_landing as jl  # noqa: E402
import optional_jumps as oj  # noqa: E402
import two_stage_confirm as tc  # noqa: E402
import two_stage_jumps as ts  # noqa: E402
import two_stage_window as tw  # noqa: E402
from loss_cue import auc, fit_logistic  # noqa: E402

BOOTSTRAP = 2000
SEED = 20261225
LEVEL = 0.95
READOUTS = ("base", "hybrid")
Q_BANDS = 5


def outside_games(window: np.ndarray, logit: np.ndarray, start_of: dict[int, int]) -> np.ndarray:
    """The window's games after the logit's that started at or after the last
    logit game ended (nextMoveFitSplit's outside-model games); a game without
    rows has no start here and adds no rows, so it is left out."""
    if len(logit) == 0:
        raise ValueError("the window has no logit game")
    rest = [int(g) for g in window[len(logit):] if int(g) in start_of and start_of[int(g)] >= int(logit[-1])]
    if not rest:
        raise ValueError("no outside-model game started at or after the last logit game ended")
    return np.array(rest, dtype=np.int64)


def hybrid_log_probs(rows: ev.Rows, base_x: np.ndarray, gate_x: np.ndarray, landing_x: tuple[np.ndarray, ...],
                     row_of: np.ndarray, is_jump: np.ndarray, has_local: np.ndarray, has_far: np.ndarray,
                     fit_rows: np.ndarray, sel: np.ndarray) -> np.ndarray:
    """Per candidate of the rows ``sel`` (each with candidates), the hybrid's
    log probability, fitted on ``fit_rows`` as two_stage_confirm.score_size
    fits it (NaN elsewhere)."""
    full_x = np.hstack((base_x, gate_x) + landing_x)
    full = full_x.astype(np.float64) @ ev.fit_logit(rows, full_x, row_of, fit_rows)
    del full_x
    local = np.full(len(is_jump), np.nan)
    local[~is_jump] = base_x[~is_jump].astype(np.float64) @ ts.fit_local_only_logit(rows, base_x, is_jump, fit_rows)
    jump_x = np.hstack((base_x,) + landing_x)
    jump = np.full(len(is_jump), np.nan)
    jump[is_jump] = jump_x[is_jump].astype(np.float64) @ jl.fit_jump_only_logit(rows, jump_x, is_jump, fit_rows)
    del jump_x
    both = sel[has_local[sel] & has_far[sel]]
    gate_log_p, gate_log_1mp = ts.extract_joint_gate_log_probs(full, rows, is_jump, both)
    return ts.combine_two_stage_log_probs(rows, is_jump, local, jump, gate_log_p, gate_log_1mp, sel)


def readout_scores(rows: ev.Rows, scores: np.ndarray, outside_rows: np.ndarray, test_rows: np.ndarray) -> dict:
    """The outside model fitted on ``outside_rows`` with these candidate
    scores, applied to ``test_rows``: per scored position its game, log
    probability of the move played (outside moves included), q, whether it
    was outside, and the top candidate's chance after q and whether it hit."""
    fit_stats = cal.softmax_stats(scores, rows, outside_rows, 1.0)
    model = cal.outside_model_json(fit_logistic(cal.outside_features(rows, fit_stats), fit_stats["outside"].astype(float)))
    st = cal.softmax_stats(scores, rows, test_rows, 1.0)
    q = cal.outside_share(model, cal.outside_features(rows, st))
    log_p = np.where(st["outside"], np.log(q), np.log1p(-q) + np.nan_to_num(st["logPActual"]))
    return {"game": st["game"], "row": st["row"], "logP": log_p, "q": q, "outside": st["outside"],
            "topP": (1 - q) * st["topP"], "hit": st["hit"], "fitPositions": int(len(fit_stats["row"])),
            "fitOutsideShare": float(fit_stats["outside"].mean())}


def describe(parts: list[dict]) -> dict:
    """Log loss, outside calibration (overall and by q band), q's AUC, and
    the top candidate's reliability (calibration.reliability) over ``parts``."""
    cat = {k: np.concatenate([p[k] for p in parts]) for k in ("logP", "q", "outside", "topP", "hit")}
    y = cat["outside"].astype(float)
    edges = np.quantile(cat["q"], np.linspace(0, 1, Q_BANDS + 1))
    band = np.clip(np.searchsorted(edges, cat["q"], side="right") - 1, 0, Q_BANDS - 1)
    rel = cal.reliability({"topP": cat["topP"], "hit": cat["hit"], "outside": cat["outside"], "logPActual": cat["logP"]})
    return {"positions": int(len(y)), "logLoss": float(-cat["logP"].mean()),
            "outsideObserved": float(y.mean()), "outsidePredicted": float(cat["q"].mean()), "outsideAuc": auc(cat["q"], y),
            "outsideByQBand": [{"positions": int((band == b).sum()), "meanQ": float(cat["q"][band == b].mean()),
                                "observed": float(y[band == b].mean())} for b in range(Q_BANDS)],
            "topCandidate": {k: rel[k] for k in ("ece", "meanTopProbability", "top1")}}


def contrast(base: list[dict], hybrid: list[dict], rng: np.random.Generator) -> dict:
    """Hybrid minus base log loss per position, pooled, with a 95% interval
    from paired resamples of the scored games."""
    for b, h in zip(base, hybrid):
        if not (np.array_equal(b["row"], h["row"]) and np.array_equal(b["game"], h["game"])):
            raise RuntimeError("the two readouts scored different positions")
    games = sorted({(i, int(g)) for i, part in enumerate(base) for g in part["game"]})
    index = {g: j for j, g in enumerate(games)}
    game_of = np.concatenate([[index[(i, int(g))] for g in part["game"]] for i, part in enumerate(base)])
    # Log loss is -logP, so hybrid loss minus base loss is base logP minus hybrid logP.
    diff = np.concatenate([b["logP"] - h["logP"] for b, h in zip(base, hybrid)])
    sums = np.bincount(game_of, weights=diff, minlength=len(games))
    moves = np.bincount(game_of, minlength=len(games)).astype(np.float64)
    picks = rng.integers(0, len(games), size=(BOOTSTRAP, len(games)))
    draws = sums[picks].sum(axis=1) / moves[picks].sum(axis=1)
    lo, hi = np.quantile(draws, [(1 - LEVEL) / 2, 1 - (1 - LEVEL) / 2])
    return {"games": len(games), "positions": int(len(diff)), "logLossChange": float(diff.mean()),
            "interval": [float(lo), float(hi)], "level": LEVEL}


def main(data_dir: pathlib.Path, confirm_json: pathlib.Path, out_json: pathlib.Path) -> None:
    if out_json.exists():
        raise FileExistsError(f"{out_json} exists")
    cap, share = tw.readout_window_rule()
    confirmation = json.loads(confirm_json.read_text())
    confirming = {(key, int(e)) for key, e in confirmation["manifest"]["confirming"]}
    rows_by_key = ev.load(data_dir)
    steps_games = json.loads((data_dir / "steps-games.json").read_text())
    if steps_games["stepsSha256"] != rows_by_key[tc.KEYS[0]].steps_sha256:
        raise ValueError(f"{data_dir}/steps-games.json was not written with these rows")
    split = tc.masks(rows_by_key, confirming)
    first_start = min(int(rows.start[np.flatnonzero(rows.game == e)[0]]) for key, rows in rows_by_key.items()
                      for k, e in confirming if k == key)
    parts: dict[str, list[dict]] = {name: [] for name in READOUTS}
    per_size = {}
    for key in tc.KEYS:
        rows = rows_by_key[key]
        train, test = split[key]
        if not np.array_equal(train, rows.game < first_start):
            raise RuntimeError(f"{key}: training rows are not the rows of games that ended before the first confirming start")
        ended, row_counts = tw.training_inventory(steps_games, key, first_start)
        window = tw.recent_window(ended, row_counts, cap)
        logit = window[:int(np.floor(len(window) * share))]
        first_row = np.unique(rows.game, return_index=True)
        start_of = dict(zip(first_row[0].tolist(), rows.start[first_row[1]].tolist()))
        outside = outside_games(window, logit, start_of)
        logit_rows = train & np.isin(rows.game, logit)
        outside_rows = train & np.isin(rows.game, outside)
        ncand = np.diff(rows.offsets)
        sel = np.flatnonzero((outside_rows | test) & (ncand > 0))

        base_x, _, _, row_of = ev.logit_features(rows)
        prev_ctx, local_far_ctx, has_local, has_far, is_jump_ctx = oj.build_context_features(rows)
        gate_x = oj.build_jump_gate_matrix(np.hstack([prev_ctx, local_far_ctx]), row_of, is_jump_ctx)
        lf = jl.build_jump_landing_features(rows)
        if not np.array_equal(lf["is_jump_cand"], is_jump_ctx):
            raise RuntimeError(f"{key}: jump candidate mask differs between optional_jumps and jump_landing")
        scores = {"base": base_x.astype(np.float64) @ ev.fit_logit(rows, base_x, row_of, logit_rows),
                  "hybrid": hybrid_log_probs(rows, base_x, gate_x, (lf["payoff_x"], lf["frontier_x"], lf["trajectory_x"]),
                                             row_of, lf["is_jump_cand"], has_local, has_far, logit_rows, sel)}
        per_size[key] = {"windowGames": int(len(window)), "logitGames": int(len(logit)), "outsideGames": int(len(outside)),
                         "confirmingPositions": int(test.sum()),
                         "confirmingPositionsWithoutCandidates": int((test & (ncand == 0)).sum())}
        for name in READOUTS:
            part = readout_scores(rows, scores[name], np.flatnonzero(outside_rows), np.flatnonzero(test))
            parts[name].append(part)
            per_size[key][name] = {"outsideFitPositions": part["fitPositions"],
                                   "outsideFitShare": part["fitOutsideShare"]} | describe([part])
        print(f"{key}: log loss base {per_size[key]['base']['logLoss']:.4f}, hybrid {per_size[key]['hybrid']['logLoss']:.4f}; "
              f"outside observed {per_size[key]['base']['outsideObserved']:.4f}, predicted base "
              f"{per_size[key]['base']['outsidePredicted']:.4f}, hybrid {per_size[key]['hybrid']['outsidePredicted']:.4f}", flush=True)
    rng = np.random.default_rng(SEED)
    report = {
        "question": "the readout's outside share and log loss on positions with candidates, with the hybrid model, fitted as the app would",
        "windowPositions": cap, "logitShare": share, "bootstrap": BOOTSTRAP, "seed": SEED, "level": LEVEL,
        "stepsSha256": rows_by_key[tc.KEYS[0]].steps_sha256, "featureSources": rows_by_key[tc.KEYS[0]].feature_sources,
        "perSize": per_size,
        "pooled": {name: describe(parts[name]) for name in READOUTS},
        "hybridMinusBase": contrast(parts["base"], parts["hybrid"], rng),
    }
    for key in tc.KEYS:
        i = tc.KEYS.index(key)
        report["perSize"][key]["hybridMinusBase"] = contrast([parts["base"][i]], [parts["hybrid"][i]], rng)
    oj.publish(out_json, json.dumps(report, indent=1) + "\n")
    c = report["hybridMinusBase"]
    print(f"hybrid minus base, positions with candidates: {c['logLossChange']:+.4f} [{c['interval'][0]:+.4f}, {c['interval'][1]:+.4f}] "
          f"on {c['positions']} positions of {c['games']} games")


if __name__ == "__main__":
    if len(sys.argv) != 4:
        raise SystemExit(__doc__)
    main(pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2]), pathlib.Path(sys.argv[3]))
