"""Held-out prediction of a won Standard game's solve time from its board.

Reads ``solve-boards.jsonl`` (build-boards.js) and ``history.json``. Per board
size, the latest ``TEST_FRACTION`` of traced wins by ``endedAt`` are held out;
models fit on earlier wins only. Two targets, both on a log scale and read
back as ``exp`` (a median, in ms):

- ``solveTime``: the record's solve time.
- ``flowTime``: solve time minus every press-to-press gap longer than
  ``STALL_GAP_MS`` (stalls). Stalls are few but carry most of the Expert
  variance, and no board feature can say when one happens.

Models (ridge regression on standardized features; the ridge strength is
chosen by forward-chaining cross-validation inside the training wins):

- ``median``: the training median time.
- ``bv3``: log 3BV alone.
- ``workload``: log 3BV, ZiNi, and HZiNi.
- ``board``: every board feature group below.
- ``bv3+form`` and ``board+form``: plus the player's recent form, the median
  log time per 3BV over their previous ``FORM_WINDOW`` wins on that board
  size (any win in the history, traced or not, ended before this game
  started) and how many wins came before. Form is known before the game, so
  it separates board difficulty from the player's drift over time.

Board feature groups: workload (3BV, ZiNi, HZiNi), openings (opening count,
isolated safe cells, zero-opening coverage, largest opening, first-click
flood), work geometry (spread, minimum spanning tree length, remaining work
clusters), number mix (share of safe cells showing 1, 2, 3, 4+), and pattern
mix (a canonical logic solve's cells proven at each proof level, forced
guesses, rounds; one- and two-clue deduction coverage and depth).

Two held-out schemes: ``holdout`` (the latest TEST_FRACTION of wins) and
``rollingOrigin`` (each later fifth of the wins predicted by a model fit on
everything before it, pooled; 60% of the wins get a held-out prediction,
so its intervals are tighter). The group ablation runs on rollingOrigin.

Error bars: 95% bootstrap intervals over held-out wins for MAE and R^2, and
an 80% prediction interval per game from the out-of-fold training residuals
(its held-out coverage is reported).

Usage: python solve_time.py DATA_DIR OUT_JSON
"""

from __future__ import annotations

import argparse
import json
import pathlib

import numpy as np

TEST_FRACTION = 0.2
# Longer than every press gap in half of Expert wins (their median longest gap is 2.8 s).
STALL_GAP_MS = 3000
FORM_WINDOW = 20
ALPHAS = (0.01, 0.1, 1.0, 10.0, 100.0, 1000.0)
CV_FOLDS = 5
ROLLING_BLOCKS = 5
ROLLING_FIRST_TEST_BLOCK = 2  # the first prediction is fit on 40% of the wins
BOOTSTRAP = 2000
BOOTSTRAP_SEED = 20261210
INTERVAL = (0.1, 0.9)
KEYS = ("9x9/10@standard", "16x16/40@standard", "30x16/99@standard")
LEVELS = ("counting", "overlap", "allNumbers", "mineTotal")
BOARD_GROUPS = ("workload", "openings", "work geometry", "number mix", "pattern mix")
MODELS = {
    "bv3": ("bv3",),
    "workload": ("workload",),
    "board": BOARD_GROUPS,
    "bv3+form": ("bv3", "recent form"),
    "board+form": BOARD_GROUPS + ("recent form",),
}


def board_features(b: dict) -> list[tuple[str, str, float]]:
    """(group, name, value) for one board; counts that scale with board size
    enter as shares of safe cells or logs."""
    safe = b["safeCells"]
    solve = b["solve"]
    clue = b["clueCounts"]
    out = [
        ("workload", "log 3BV", np.log(b["bv3"])),
        ("workload", "log ZiNi", np.log(b["zini"])),
        ("workload", "log HZiNi", np.log(b["hzini"])),
        ("openings", "log(1+openings)", np.log1p(b["openings"])),
        ("openings", "log(1+isolated safe cells)", np.log1p(b["isolatedSafes"])),
        ("openings", "zero-opening coverage", b["zeroOpenedCells"] / safe),
        ("openings", "0-1 share", b["zeroOpenedZeroOneCells"] / safe),
        ("openings", "largest opening share", b["largestOpeningCells"] / safe),
        ("openings", "first-click flood share", b["firstFloodCells"] / safe),
        ("work geometry", "3BV spread (cells)", b["spreadCells"]),
        ("work geometry", "log work tree length (cells)", np.log1p(b["treeLengthCells"])),
        ("work geometry", "log(1+remaining work clusters)", np.log1p(b["remainingWorkClusters"])),
        ("work geometry", "largest remaining work cluster share", b["largestRemainingWorkCluster"] / safe),
        ("number mix", "1s share", clue[1] / safe),
        ("number mix", "2s share", clue[2] / safe),
        ("number mix", "3s share", clue[3] / safe),
        ("number mix", "4+ share", sum(clue[4:]) / safe),
    ]
    for level in LEVELS[1:]:
        out.append(("pattern mix", f"log(1+safe cells first proven at {level})", np.log1p(solve["safeByLevel"][level])))
        out.append(("pattern mix", f"log(1+mines first proven at {level})", np.log1p(solve["minesByLevel"][level])))
    out += [
        ("pattern mix", "log(1+forced guesses)", np.log1p(solve["guesses"])),
        ("pattern mix", "log logic rounds", np.log(solve["rounds"])),
        ("pattern mix", "one-clue unsolved share", b["oneClueRemainingSafeCells"] / safe),
        ("pattern mix", "two-clue unsolved share", b["twoClueRemainingSafeCells"] / safe),
        ("pattern mix", "log(1+two-clue rounds)", np.log1p(b["twoClueRounds"])),
    ]
    return out


def recent_form(started: np.ndarray, history_wins: list[dict]) -> tuple[np.ndarray, np.ndarray]:
    """Median log ms per 3BV over the last FORM_WINDOW wins finished by each
    game's start, and log(1+those wins). Games on one board size can
    overlap (a board left open in another tab), so a win that finished
    during the game is not yet known at its start."""
    wins = sorted((r for r in history_wins if r["bv3"] > 0), key=lambda r: r["endedAt"])
    w_end = np.array([r["endedAt"] for r in wins])
    w_rate = np.array([np.log(r["timeMs"] / r["bv3"]) for r in wins])
    prior = np.searchsorted(w_end, started, side="right")
    if (prior < FORM_WINDOW).any():
        raise ValueError(f"{int((prior < FORM_WINDOW).sum())} wins have fewer than {FORM_WINDOW} earlier wins")
    form = np.array([np.median(w_rate[p - FORM_WINDOW:p]) for p in prior])
    return form, np.log1p(prior)


def standardize(train: np.ndarray, other: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    mean, std = train.mean(axis=0), train.std(axis=0)
    std[std == 0] = 1.0
    return (train - mean) / std, (other - mean) / std


def fit_ridge(x: np.ndarray, y: np.ndarray, alpha: float) -> tuple[float, np.ndarray]:
    """Standardized x; returns intercept and coefficients."""
    xc = x - x.mean(axis=0)
    beta = np.linalg.solve(xc.T @ xc + alpha * np.eye(x.shape[1]), xc.T @ (y - y.mean()))
    return float(y.mean() - x.mean(axis=0) @ beta), beta


def forward_folds(n: int) -> list[tuple[np.ndarray, np.ndarray]]:
    """Train on everything before each later block of the time-ordered training wins."""
    edges = np.linspace(0, n, CV_FOLDS + 1).astype(int)
    return [(np.arange(edges[k]), np.arange(edges[k], edges[k + 1])) for k in range(1, CV_FOLDS)]


def check_chronological(start: np.ndarray, end: np.ndarray, folds: list[tuple[np.ndarray, np.ndarray]],
                        what: str) -> None:
    """Raise if a fold, or a forward-chaining fold inside its training set,
    trains on a game that ended after one of its held-out games started (a
    board left open in another tab). Splits are by finish order, so such a
    game would inform the fit used on a game it overlapped."""
    def check(folds_: list[tuple[np.ndarray, np.ndarray]], s: np.ndarray, e: np.ndarray, label: str) -> None:
        for tr, te in folds_:
            if len(tr) > 0 and len(te) > 0 and e[tr].max() > s[te].min():
                raise ValueError(f"{label}: a training game ended at {int(e[tr].max())} after a held-out game "
                                 f"started at {int(s[te].min())}; purge overlapping games from training")
    check(folds, start, end, what)
    for tr, _ in folds:
        check(forward_folds(len(tr)), start[tr], end[tr], f"{what}, inner CV")


def fit_model(x_train: np.ndarray, y_train: np.ndarray) -> dict:
    """Pick alpha by forward-chaining CV, refit on all training wins, keep out-of-fold residuals."""
    folds = forward_folds(len(y_train))
    best = None
    for alpha in ALPHAS:
        residuals = []
        for tr, va in folds:
            xs_tr, xs_va = standardize(x_train[tr], x_train[va])
            b0, beta = fit_ridge(xs_tr, y_train[tr], alpha)
            residuals.append(y_train[va] - (b0 + xs_va @ beta))
        res = np.concatenate(residuals)
        score = float(np.mean(res ** 2))
        if best is None or score < best[0]:
            best = (score, alpha, res)
    _, alpha, oof = best
    xs, _ = standardize(x_train, x_train)
    b0, beta = fit_ridge(xs, y_train, alpha)
    return {"alpha": alpha, "intercept": b0, "beta": beta, "oofResiduals": oof}


def r2(pred: np.ndarray, actual: np.ndarray) -> float:
    return float(1 - np.sum((actual - pred) ** 2) / np.sum((actual - actual.mean()) ** 2))


def metrics(pred_log: np.ndarray, actual_ms: np.ndarray, rng: np.random.Generator) -> dict:
    pred_ms = np.exp(pred_log)
    actual_log = np.log(actual_ms)
    point = {"maeMs": float(np.mean(np.abs(pred_ms - actual_ms))),
             "medianAbsErrorMs": float(np.median(np.abs(pred_ms - actual_ms))),
             "r2Ms": r2(pred_ms, actual_ms), "r2Log": r2(pred_log, actual_log)}
    n = len(actual_ms)
    draws = {k: [] for k in point}
    for _ in range(BOOTSTRAP):
        i = rng.integers(0, n, n)
        draws["maeMs"].append(np.mean(np.abs(pred_ms[i] - actual_ms[i])))
        draws["medianAbsErrorMs"].append(np.median(np.abs(pred_ms[i] - actual_ms[i])))
        draws["r2Ms"].append(r2(pred_ms[i], actual_ms[i]))
        draws["r2Log"].append(r2(pred_log[i], actual_log[i]))
    return {**point, "ci95": {k: [float(np.percentile(v, 2.5)), float(np.percentile(v, 97.5))] for k, v in draws.items()}}


def key_design(boards: list[dict], history_wins: list[dict]) -> tuple[list[dict], np.ndarray, list[str], list[str]]:
    """One board size's wins in finish order, with their design matrix (board
    features, then recent form and log(1+earlier wins)), column names, and
    column groups."""
    boards = sorted(boards, key=lambda b: b["endedAt"])
    feats = [board_features(b) for b in boards]
    names = [n for _, n, _ in feats[0]]
    groups = [g for g, _, _ in feats[0]]
    x = np.array([[v for _, _, v in f] for f in feats], dtype=np.float64)
    form, prior = recent_form(np.array([b["endedAt"] - b["timeMs"] for b in boards]), history_wins)
    x = np.hstack([x, form[:, None], prior[:, None]])
    names += ["recent median log ms per 3BV", "log(1+earlier wins)"]
    groups += ["recent form", "recent form"]
    return boards, x, names, groups


def evaluate_key(boards: list[dict], history_wins: list[dict], rng: np.random.Generator) -> dict:
    boards, x, names, groups = key_design(boards, history_wins)
    ended = np.array([b["endedAt"] for b in boards])
    started = ended - np.array([b["timeMs"] for b in boards])
    for split, folds in split_sets(len(boards)).items():
        check_chronological(started, ended, folds, f"{boards[0]['key']} {split}")
    solve_ms = np.array([b["timeMs"] for b in boards], dtype=np.float64)
    stall_ms = np.array([sum(g for g in b["longPressGapsMs"] if g > STALL_GAP_MS) for b in boards], dtype=np.float64)
    group_arr = np.array(groups)
    # bv3-only models use the single log 3BV column under its own group name.
    is_bv3 = np.array([n == "log 3BV" for n in names])

    flow_log = np.log(solve_ms - stall_ms)
    result: dict = {"wins": len(boards), "stalls": {
        "winsWithAStall": float((stall_ms > 0).mean()),
        "timeShareInStalls": float(stall_ms.sum() / solve_ms.sum()),
        "logVarianceShareFromStalls": float(1 - np.var(flow_log) / np.var(np.log(solve_ms))),
    }, "targets": {}}

    def columns(model_groups: tuple[str, ...]) -> np.ndarray:
        cols = np.zeros(len(names), dtype=bool)
        for g in model_groups:
            cols |= is_bv3 if g == "bv3" else group_arr == g
        return cols

    for target, y in (("solveTime", np.log(solve_ms)), ("flowTime", flow_log)):
        result["targets"][target] = evaluate_target(x, y, names, columns, group_arr, rng)
    return result


def split_sets(n: int) -> dict[str, list[tuple[np.ndarray, np.ndarray]]]:
    """``holdout``: the latest TEST_FRACTION of wins. ``rollingOrigin``: the
    time-ordered wins in ROLLING_BLOCKS blocks; each block from
    ROLLING_FIRST_TEST_BLOCK on is predicted by a model fit on all earlier
    blocks, and the predictions are pooled."""
    n_test = int(np.ceil(n * TEST_FRACTION))
    blocks = np.array_split(np.arange(n), ROLLING_BLOCKS)
    return {"holdout": [(np.arange(n - n_test), np.arange(n - n_test, n))],
            "rollingOrigin": [(np.concatenate(blocks[:k]), blocks[k])
                              for k in range(ROLLING_FIRST_TEST_BLOCK, ROLLING_BLOCKS)]}


def evaluate_target(x: np.ndarray, y: np.ndarray, names: list[str], columns, group_arr: np.ndarray,
                    rng: np.random.Generator) -> dict:
    out = {}
    for split, folds in split_sets(len(y)).items():
        test_idx = np.concatenate([te for _, te in folds])
        actual_ms = np.exp(y[test_idx])
        median_pred = np.concatenate([np.full(len(te), np.median(y[tr])) for tr, te in folds])
        res: dict = {"testWins": len(test_idx), "models": {"median": metrics(median_pred, actual_ms, rng)}}

        def run(cols: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray, dict]:
            preds, inside, widths = [], [], []
            for tr, te in folds:
                model = fit_model(x[tr][:, cols], y[tr])
                _, xs_te = standardize(x[tr][:, cols], x[te][:, cols])
                pred = model["intercept"] + xs_te @ model["beta"]
                lo, hi = np.quantile(model["oofResiduals"], INTERVAL)
                preds.append(pred)
                inside.append((y[te] >= pred + lo) & (y[te] <= pred + hi))
                widths.append(np.exp(pred + hi) - np.exp(pred + lo))
            return np.concatenate(preds), np.concatenate(inside), np.concatenate(widths), model

        for name, model_groups in MODELS.items():
            cols = columns(model_groups)
            pred, inside, width, model = run(cols)
            m = metrics(pred, actual_ms, rng)
            m["predictionInterval80"] = {"heldOutCoverage": float(inside.mean()), "medianWidthMs": float(np.median(width))}
            if split == "holdout":
                m["alpha"] = model["alpha"]
                m["standardizedCoefficients"] = dict(sorted(
                    ((n, float(b)) for n, b in zip(np.array(names)[cols], model["beta"])), key=lambda kv: -abs(kv[1])))
            res["models"][name] = m
        if split == "rollingOrigin":
            full_cols = columns(MODELS["board+form"])
            full = res["models"]["board+form"]
            res["ablation"] = {}
            for g in MODELS["board+form"]:
                pred, _, _, _ = run(full_cols & (group_arr != g))
                m = metrics(pred, actual_ms, rng)
                res["ablation"][f"without {g}"] = {"maeMs": m["maeMs"], "r2Log": m["r2Log"],
                                                   "maeIncreaseMs": m["maeMs"] - full["maeMs"],
                                                   "r2LogDrop": full["r2Log"] - m["r2Log"]}
        out[split] = res
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("data_dir", type=pathlib.Path)
    parser.add_argument("out_json", type=pathlib.Path)
    args = parser.parse_args()
    boards = [json.loads(line) for line in (args.data_dir / "solve-boards.jsonl").read_text().splitlines()]
    history = json.loads((args.data_dir / "history.json").read_text())
    rng = np.random.default_rng(BOOTSTRAP_SEED)
    report = {"testFraction": TEST_FRACTION, "split": "chronological by endedAt, per board size, traced wins only",
              "formWindow": FORM_WINDOW, "boards": {}}
    for key in KEYS:
        wins = [r for r in history[key] if r["outcome"] == "win"]
        report["boards"][key] = evaluate_key([b for b in boards if b["key"] == key], wins, rng)
    args.out_json.write_text(json.dumps(report, indent=1) + "\n")
    for key, board in report["boards"].items():
        st = board["stalls"]
        print(f"{key}: {board['wins']} wins; wins with a stall {st['winsWithAStall']:.2f},"
              f" time in stalls {st['timeShareInStalls']:.3f}, log-variance from stalls {st['logVarianceShareFromStalls']:.2f}")
        for target, splits in board["targets"].items():
            for split, r in splits.items():
                print(f" {target} {split} ({r['testWins']} held-out wins)")
                for name, m in r["models"].items():
                    ci = m["ci95"]
                    pi = m.get("predictionInterval80")
                    pi_text = "" if pi is None else f"  80% PI cover {pi['heldOutCoverage']:.2f} width {pi['medianWidthMs']:.0f} ms"
                    print(f"  {name:11s} MAE {m['maeMs']:6.0f} ms [{ci['maeMs'][0]:.0f}, {ci['maeMs'][1]:.0f}]"
                          f"  R2log {m['r2Log']:+.2f} [{ci['r2Log'][0]:+.2f}, {ci['r2Log'][1]:+.2f}]"
                          f"  R2ms {m['r2Ms']:+.2f}{pi_text}")
                for name, a in r.get("ablation", {}).items():
                    print(f"  {name:28s} MAE {a['maeIncreaseMs']:+6.0f} ms  R2log {-a['r2LogDrop']:+.3f}")

if __name__ == "__main__":
    main()
