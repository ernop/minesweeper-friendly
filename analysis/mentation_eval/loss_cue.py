"""Does the pre-loss slowdown predict an upcoming loss? A held-out test of a
possible live-coach cue (reference/state-drift-2026-12-10.md found the 5
moves before a loss 5.4% slower than the timing model expects).

At every move of a traced Standard game except its last, predict whether the
game is lost within the next HORIZON moves (the fatal click is a lost game's
last row), using only what is known once the move is made. Two targets:
``anyLoss``, and ``avoidableLoss``, a loss whose fatal position still had a
proven move (an unforced guess, or a chord on a wrong flag). Features:
- ``board``: game progress, log safe squares left, and the proven moves the
  next position offers (log(1+count), and none at all, which means a guess);
- ``board+state``: the same plus the player's think-time residual (timing
  model, given the move) over the last RECENT moves and over the game's
  earlier moves, each a shrunk mean, and the no-op clicks before the last
  RECENT moves.

Split: evaluate.split_games (latest TEST_FRACTION of games held out); the
timing model and both logistic models are fit on the other games. Metrics on
held-out moves: AUC, log loss, and the loss share among the riskiest
TOP_SHARE of moves; 95% intervals for the change by paired bootstrap over
games.

Usage: .venv/bin/python loss_cue.py DATA_DIR OUT_JSON
"""
from __future__ import annotations

import json
import pathlib
import sys

import numpy as np
from scipy.optimize import minimize
from scipy.stats import rankdata

import evaluate as ev

KEYS = tuple(ev.WIDTHS)
SAFE_SQUARES = {k: ev.WIDTHS[k] * ev.HEIGHTS[k] - int(k.split("/")[1].split("@")[0]) for k in KEYS}
HORIZON = 5
RECENT = 5
RECENT_SHRINK = 1
EARLIER_SHRINK = 5
LOGISTIC_L2 = 1e-3
TOP_SHARE = 0.05
BOOTSTRAP = 1000
BOOTSTRAP_SEED = 20261210


def shrunk_window_mean(values: np.ndarray, starts: np.ndarray, ends: np.ndarray, shrink: float) -> np.ndarray:
    """sum / (n + shrink) of finite values in [starts[i], ends[i]) per row."""
    finite = np.isfinite(values)
    csum = np.r_[0.0, np.cumsum(np.where(finite, values, 0.0))]
    ccount = np.r_[0, np.cumsum(finite)]
    return (csum[ends] - csum[starts]) / (ccount[ends] - ccount[starts] + shrink)


def features(rows: ev.Rows, resid: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray, list[str], np.ndarray]:
    """Per scored move: board columns, state columns, names, and the index of its game's last row."""
    n = len(rows.k)
    first = np.flatnonzero(np.r_[True, rows.game[1:] != rows.game[:-1]])
    last = np.r_[first[1:], n] - 1
    game_first = np.repeat(first, last - first + 1)
    game_last = np.repeat(last, last - first + 1)
    idx = np.arange(n)
    nxt = np.minimum(idx + 1, n - 1)  # unused on each game's last row, which is not scored
    next_options = np.diff(rows.offsets)[nxt]
    board = np.stack([1 - rows.rem_safe[nxt] / SAFE_SQUARES[rows.key], np.log(rows.rem_safe[nxt]),
                      np.log1p(next_options), next_options == 0], axis=1).astype(np.float64)
    recent_start = np.maximum(game_first, idx - RECENT + 1)
    state = np.stack([
        shrunk_window_mean(resid, recent_start, idx + 1, RECENT_SHRINK),
        shrunk_window_mean(resid, game_first, recent_start, EARLIER_SHRINK),
        shrunk_window_mean((rows.noops > 0).astype(float), recent_start, idx + 1, 0.0),
    ], axis=1)
    names = ["progress after the move", "log safe squares left", "log(1+proven next moves)", "no proven next move",
             f"think-time residual, last {RECENT} moves", "think-time residual, earlier moves",
             f"share of the last {RECENT} moves after a no-op"]
    return board, state, idx != game_last, names, game_last


def fit_logistic(x: np.ndarray, y: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    mu, sd = x.mean(axis=0), x.std(axis=0)
    sd[sd == 0] = 1.0
    xs = np.c_[np.ones(len(x)), (x - mu) / sd]

    def loss(w):
        z = xs @ w
        p = 1 / (1 + np.exp(-z))
        ll = np.mean(np.logaddexp(0, z) - y * z)
        return ll + LOGISTIC_L2 * (w[1:] @ w[1:]), xs.T @ (p - y) / len(y) + 2 * LOGISTIC_L2 * np.r_[0, w[1:]]

    res = minimize(loss, np.zeros(xs.shape[1]), jac=True, method="L-BFGS-B")
    if not res.success:
        raise RuntimeError(f"logistic fit failed: {res.message}")
    return res.x, mu, sd


def predict(model, x: np.ndarray) -> np.ndarray:
    w, mu, sd = model
    return 1 / (1 + np.exp(-(w[0] + ((x - mu) / sd) @ w[1:])))


def auc(p: np.ndarray, y: np.ndarray) -> float:
    r = rankdata(p)
    pos = y == 1
    n_pos, n_neg = pos.sum(), (~pos).sum()
    return float((r[pos].sum() - n_pos * (n_pos + 1) / 2) / (n_pos * n_neg))


def scores(p: np.ndarray, y: np.ndarray) -> dict:
    top = p >= np.quantile(p, 1 - TOP_SHARE)
    eps = 1e-12
    return {"auc": auc(p, y), "logLoss": float(-np.mean(y * np.log(p + eps) + (1 - y) * np.log(1 - p + eps))),
            "lossShareInTopRisk": float(y[top].mean())}


def compare(board: np.ndarray, state: np.ndarray, label: np.ndarray, tr: np.ndarray, te: np.ndarray,
            games: np.ndarray, names: list[str], rng: np.random.Generator) -> dict:
    models = {"board": board, "board+state": np.hstack([board, state])}
    preds, fits = {}, {}
    for name, x in models.items():
        fits[name] = fit_logistic(x[tr], label[tr])
        preds[name] = predict(fits[name], x[te])
    y = label[te]
    uniq, inverse = np.unique(games, return_inverse=True)
    members = [np.flatnonzero(inverse == j) for j in range(len(uniq))]
    out = {"heldOutGames": int(len(uniq)), "heldOutMoves": int(te.sum()), "positiveShare": float(y.mean()),
           "models": {n: scores(p, y) for n, p in preds.items()}}
    draws = {m: np.empty(BOOTSTRAP) for m in ("auc", "logLoss", "lossShareInTopRisk")}
    for i in range(BOOTSTRAP):
        pick = np.concatenate([members[j] for j in rng.integers(0, len(uniq), len(uniq))])
        a, b = scores(preds["board"][pick], y[pick]), scores(preds["board+state"][pick], y[pick])
        for m in draws:
            draws[m][i] = b[m] - a[m]
    out["stateMinusBoard"] = {m: {"change": out["models"]["board+state"][m] - out["models"]["board"][m],
                                  "ci95": [float(v) for v in np.quantile(d, [0.025, 0.975])]} for m, d in draws.items()}
    w, _, _ = fits["board+state"]
    out["standardizedCoefficients"] = {n: float(v) for n, v in zip(names, w[1:])}
    return out


def evaluate_key(rows: ev.Rows, lost_games: set[int], rng: np.random.Generator) -> dict:
    test = ev.split_games(rows)
    valid = np.isfinite(rows.gap) & (rows.gap >= ev.MIN_GAP_MS) & (rows.gap <= ev.MAX_GAP_MS)
    y_gap = np.log(np.where(valid, rows.gap, 1.0))
    tx, _ = ev.timing_features(rows, True)
    beta = ev.fit_ridge(tx[valid & ~test], y_gap[valid & ~test])
    resid = np.where(valid, y_gap - tx @ beta, np.nan)
    board, state, scored, names, game_last = features(rows, resid)
    lost = np.array([int(g) in lost_games for g in rows.game])
    soon = game_last - np.arange(len(rows.k)) <= HORIZON
    fatal_had_proven_move = np.diff(rows.offsets)[game_last] > 0
    tr, te = scored & ~test, scored & test
    out = {"lostGames": {"all": int(len({int(g) for g in rows.game[lost]})),
                         "avoidable": int(len({int(g) for g in rows.game[lost & fatal_had_proven_move]}))}}
    for target, label in (("anyLoss", lost & soon), ("avoidableLoss", lost & soon & fatal_had_proven_move)):
        out[target] = compare(board, state, label.astype(float), tr, te, rows.game[te], names, rng)
    return out


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit("usage: loss_cue.py DATA_DIR OUT_JSON")
    data_dir, out_path = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
    rng = np.random.default_rng(BOOTSTRAP_SEED)
    history = json.loads((data_dir / "history.json").read_text())
    rows_by_key = ev.load(data_dir)
    report = {}
    for key in KEYS:
        lost_games = {r["endedAt"] for r in history[key] if r["outcome"] == "loss"}
        report[key] = evaluate_key(rows_by_key.pop(key), lost_games, rng)
        print(f"{key}: lost games {report[key]['lostGames']}")
        for target in ("anyLoss", "avoidableLoss"):
            r = report[key][target]
            print(f" {target}: {r['heldOutGames']} held-out games, {r['heldOutMoves']} moves, positive within {HORIZON}: {r['positiveShare']:.4f}")
            for n, m in r["models"].items():
                print(f"  {n:12s} AUC {m['auc']:.3f}  log loss {m['logLoss']:.4f}  share in top {TOP_SHARE:.0%} risk {m['lossShareInTopRisk']:.3f}")
            for m, d in r["stateMinusBoard"].items():
                print(f"  change {m:20s} {d['change']:+.4f} [{d['ci95'][0]:+.4f}, {d['ci95'][1]:+.4f}]")
            print("  coefficients", {n: round(v, 3) for n, v in r["standardizedCoefficients"].items()})
    out_path.write_text(json.dumps(report, indent=1))


if __name__ == "__main__":
    main()
