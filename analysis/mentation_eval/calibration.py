"""Calibration of the next-move model's probabilities and the timing model's
per-move intervals on held-out games: the numbers any readout would show.

Split (evaluate.split_games): the latest TEST_FRACTION of games are held out.
The earlier games split again in time: the models are fit on the first
(1 - VALIDATION_FRACTION) of them, and the calibration is fit on the rest.

- **Next move:** the logit's softmax over a position's candidate moves:
  proven reveals and flags, and chords on numbers whose placed flags match
  the number (a chord can rest on a wrong flag). Positions with no
  candidate are left out. A position where the actual move is not a
  candidate counts as a miss for the top candidate; ``rawActualIsCandidate`` repeats the reliability without those
  positions. ``withOutsideModel`` adds a logistic model, fit on the validation
  games, of the chance q that the player leaves the candidate moves (candidate
  count, top probability, progress, a no-op just before, previous action),
  and scales every candidate's probability by (1 - q). Reliability is the top
  candidate's probability against its hit rate, in RELIABILITY_BINS
  equal-width bins; ECE is the move-weighted mean gap. A temperature T (scores / T) is fit on the validation games by log
  loss of the actual move and applied to the held-out games.
- **Think time:** an INTERVAL press-gap range per move, from the validation
  games' residual quantiles of the timing model given the actual move, with
  its held-out coverage over moves with a known gap of evaluate.MIN_GAP_MS
  to evaluate.MAX_GAP_MS.

``readoutModel`` per board size holds the logit weights and the outside
model, which explain.py loads, so its per-move readout shows the
probabilities measured here. ``checkGame`` records, position by position,
the outside share and top probability of the latest held-out game with a
candidate move (``heldOutIndex`` counts from the end, as explain.py's
GAME_INDEX does); explain.py checks itself against it.

Usage: .venv/bin/python calibration.py DATA_DIR OUT_JSON
"""
from __future__ import annotations

import json
import pathlib
import sys

import numpy as np
from scipy.optimize import minimize_scalar

import evaluate as ev
from loss_cue import auc, fit_logistic

VALIDATION_FRACTION = 0.2
RELIABILITY_BINS = 10
INTERVAL = (0.1, 0.9)
TEMPERATURE_BOUNDS = (0.2, 5.0)
OUTSIDE_FEATURES = ("log(1+candidates)", "top probability", "progress", "no-op just before",
                    "previous action 1", "previous action 2", "previous action 3")


def softmax_stats(scores: np.ndarray, rows: ev.Rows, sel: np.ndarray, temperature: float) -> dict[str, np.ndarray]:
    """Per selected position with candidates: top probability, top hit, whether the actual move is outside
    the candidates, and log p(actual) (nan when it is outside)."""
    has = np.diff(rows.offsets)[sel] > 0
    sel = sel[has]
    top_p, hit, log_p_actual = np.empty(len(sel)), np.empty(len(sel)), np.full(len(sel), np.nan)
    for i, r in enumerate(sel):
        s = scores[rows.offsets[r]:rows.offsets[r + 1]] / temperature
        s = s - s.max()
        log_z = np.log(np.exp(s).sum())
        best = int(np.argmax(s))
        top_p[i] = np.exp(s[best] - log_z)
        t = rows.target[r]
        hit[i] = t == best
        if t >= 0:
            log_p_actual[i] = s[t] - log_z
    return {"topP": top_p, "hit": hit, "outside": np.isnan(log_p_actual), "logPActual": log_p_actual,
            "game": rows.game[sel], "row": sel}


def outside_features(rows: ev.Rows, stats: dict[str, np.ndarray]) -> np.ndarray:
    """Per position, known before the move: the candidate count, the model's top
    probability, game progress, a no-op just before, and the previous action."""
    r = stats["row"]
    safe = ev.WIDTHS[rows.key] * ev.HEIGHTS[rows.key] - int(rows.key.split("/")[1].split("@")[0])
    cols = [np.log1p(np.diff(rows.offsets)[r]), stats["topP"], 1 - rows.rem_safe[r] / safe, rows.noops[r] > 0]
    cols += [rows.prev_kind[r] == k for k in range(1, 4)]
    x = np.stack(cols, axis=1).astype(np.float64)
    if x.shape[1] != len(OUTSIDE_FEATURES):
        raise ValueError(f"outside features {x.shape[1]} != names {len(OUTSIDE_FEATURES)}")
    return x


def outside_model_json(model: tuple[np.ndarray, np.ndarray, np.ndarray]) -> dict:
    w, mu, sd = model
    return {"features": list(OUTSIDE_FEATURES), "intercept": float(w[0]), "coef": w[1:].tolist(),
            "mean": mu.tolist(), "std": sd.tolist()}


def outside_share(model: dict, x: np.ndarray) -> np.ndarray:
    """The chance of leaving the candidate moves, from the saved model, so the
    numbers reported here and explain.py's readout share one path."""
    if model["features"] != list(OUTSIDE_FEATURES):
        raise ValueError("outside model was saved with other features; rerun calibration.py")
    z = model["intercept"] + ((x - np.array(model["mean"])) / np.array(model["std"])) @ np.array(model["coef"])
    return 1 / (1 + np.exp(-z))


def reliability(stats: dict[str, np.ndarray], candidate_only: bool = False) -> dict:
    if candidate_only:
        keep = ~stats["outside"]
        stats = {k: v[keep] for k, v in stats.items()}
    edges = np.linspace(0, 1, RELIABILITY_BINS + 1)
    b = np.clip(np.digitize(stats["topP"], edges) - 1, 0, RELIABILITY_BINS - 1)
    bins, ece = [], 0.0
    for k in range(RELIABILITY_BINS):
        m = b == k
        if m.any():
            conf, acc = float(stats["topP"][m].mean()), float(stats["hit"][m].mean())
            bins.append({"from": float(edges[k]), "to": float(edges[k + 1]), "moves": int(m.sum()),
                         "meanTopProbability": conf, "topHitRate": acc})
            ece += m.sum() * abs(conf - acc)
    lp = stats["logPActual"]
    # logLossActual covers the positions where log p(actual) exists: those
    # with the actual move among the candidates, or every position once the
    # outside share gives outside moves a probability.
    return {"moves": int(len(b)), "ece": float(ece / len(b)), "meanTopProbability": float(stats["topP"].mean()),
            "top1": float(stats["hit"].mean()), "logLossActual": float(-np.nanmean(lp)),
            "logLossPositions": int(np.isfinite(lp).sum()), "actualOutside": float(stats["outside"].mean()), "bins": bins}


def evaluate_key(rows: ev.Rows) -> dict:
    test = ev.split_games(rows)
    earlier_games = np.unique(rows.game[~test])
    cut = earlier_games[int(np.floor(len(earlier_games) * (1 - VALIDATION_FRACTION)))]
    fit, validation = ~test & (rows.game < cut), ~test & (rows.game >= cut)
    ev.check_no_overlap(rows, fit, validation, "calibration fit/validation split")

    x, names, groups, row_of = ev.logit_features(rows)
    w = ev.fit_logit(rows, x, row_of, fit)
    scores = x.astype(np.float64) @ w
    del x
    val_rows = np.flatnonzero(validation)
    test_rows = np.flatnonzero(test)

    def val_loss(log_t: float) -> float:
        st = softmax_stats(scores, rows, val_rows, float(np.exp(log_t)))
        return float(-np.nanmean(st["logPActual"]))

    res = minimize_scalar(val_loss, bounds=tuple(np.log(TEMPERATURE_BOUNDS)), method="bounded")
    if not res.success:
        raise RuntimeError(f"temperature fit failed: {res.message}")
    temperature = float(np.exp(res.x))

    # Leaving the candidate moves: fit on the validation games, applied to the
    # held-out games; every candidate's probability scales by (1 - q).
    val_stats = softmax_stats(scores, rows, val_rows, 1.0)
    test_stats = softmax_stats(scores, rows, test_rows, 1.0)
    val_out = val_stats["outside"].astype(float)
    test_out = test_stats["outside"].astype(float)
    outside_model = outside_model_json(fit_logistic(outside_features(rows, val_stats), val_out))
    q = outside_share(outside_model, outside_features(rows, test_stats))
    # The check game: the latest held-out game with a proven move to rank.
    held_out_games = np.unique(rows.game[test])
    check_game = test_stats["game"].max()
    check = test_stats["game"] == check_game
    # The combined distribution: each candidate scaled by (1 - q), and q on
    # leaving the candidates.
    with_outside = dict(test_stats, topP=(1 - q) * test_stats["topP"],
                        logPActual=np.where(test_stats["outside"], np.log(q), np.log1p(-q) + np.nan_to_num(test_stats["logPActual"])))
    out = {"games": {"fit": int(len(np.unique(rows.game[fit]))), "validation": int(len(np.unique(rows.game[validation]))),
                     "test": int(len(np.unique(rows.game[test])))},
           "temperature": temperature,
           "nextMove": {"raw": reliability(softmax_stats(scores, rows, test_rows, 1.0)),
                        "calibrated": reliability(softmax_stats(scores, rows, test_rows, temperature)),
                        "rawActualIsCandidate": reliability(softmax_stats(scores, rows, test_rows, 1.0), candidate_only=True),
                        "withOutsideModel": reliability(with_outside)},
           "outsideModel": {"heldOutShare": float(test_out.mean()), "auc": auc(q, test_out),
                            "meanPredicted": float(q.mean())},
           "readoutModel": {"logitWeights": [{"feature": n, "group": g, "weight": float(v)}
                                             for n, g, v in zip(names, groups, w)],
                            "outside": outside_model},
           "checkGame": {"heldOutIndex": int(np.searchsorted(held_out_games, check_game) - len(held_out_games)),
                         "outsideShares": q[check].tolist(), "topProbabilities": test_stats["topP"][check].tolist()}}

    valid = np.isfinite(rows.gap) & (rows.gap >= ev.MIN_GAP_MS) & (rows.gap <= ev.MAX_GAP_MS)
    tx, _ = ev.timing_features(rows, True)
    y = np.log(np.where(valid, rows.gap, 1.0))
    beta = ev.fit_ridge(tx[fit & valid], y[fit & valid])
    lo, hi = np.quantile(y[validation & valid] - tx[validation & valid] @ beta, INTERVAL)
    te = test & valid
    pred = tx[te] @ beta
    inside = (y[te] >= pred + lo) & (y[te] <= pred + hi)
    out["thinkTime"] = {"interval": list(INTERVAL), "heldOutMoves": int(te.sum()), "heldOutCoverage": float(inside.mean()),
                        "medianWidthMs": float(np.median(np.exp(pred + hi) - np.exp(pred + lo))),
                        "widthRatio": float(np.exp(hi - lo)),
                        "coverageByRegime": {label: float(inside[rows.regime[te] == i].mean())
                                             for i, label in enumerate(ev.REGIMES) if (rows.regime[te] == i).any()}}
    return out


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit("usage: calibration.py DATA_DIR OUT_JSON")
    data_dir, out_path = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
    rows_by_key = ev.load(data_dir)
    report = {}
    for key in tuple(ev.WIDTHS):
        report[key] = r = evaluate_key(rows_by_key.pop(key))
        print(f"{key}: games {r['games']}, temperature {r['temperature']:.3f}")
        for name, m in r["nextMove"].items():
            print(f"  {name:10s} ECE {m['ece']:.4f}  mean top p {m['meanTopProbability']:.3f}  top1 {m['top1']:.3f}"
                  f"  log loss {m['logLossActual']:.3f}")
            print("    bins " + "  ".join(f"{b['from']:.1f}:{b['meanTopProbability']:.2f}/{b['topHitRate']:.2f}({b['moves']})"
                                         for b in m["bins"]))
        o = r["outsideModel"]
        print(f"  outside model: held-out share {o['heldOutShare']:.3f}, mean predicted {o['meanPredicted']:.3f}, AUC {o['auc']:.3f}")
        t = r["thinkTime"]
        print(f"  think time {t['interval']} coverage {t['heldOutCoverage']:.3f}, median width {t['medianWidthMs']:.0f} ms,"
              f" hi/lo ratio {t['widthRatio']:.2f}; by regime { {k: round(v, 2) for k, v in t['coverageByRegime'].items()} }")
    out_path.write_text(json.dumps(report, indent=1))


if __name__ == "__main__":
    main()
