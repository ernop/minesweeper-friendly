"""Does a fixed-weight or shrunken index of a session's first games predict
the rest of the session better than each measure's own first-game value,
for measures beyond move tempo? reference/replay-index-2026-12-13.md found
that a least-squares index of the five core replay signals, with four free
extra weights, gained no held-out accuracy over move tempo alone for the
rest of the session's move tempo, and left open a shrunken or fixed-weight
index and other targets.

Exploratory: every game here was already used by internal_state.py and
replay_index.py, so a result here is a lead for a later confirming test on
new games, not a confirmation.

Sessions, games, and signals are replay_index.py's, unchanged: its 5 outer
play-day folds, its nested cross-fitting (no signal used for outer fold k
comes from a model that saw fold k), its games carrying all five core
signals, centered per board size by the outer fold's training games, and
its sessions with at least n + 3 such games, each in one play day.

- Targets (rest-of-session means): move tempo, tempo spread, move
  surprise, detour share, no-op share (the five core signals), and loss
  share (the share of the rest's games lost). Like every target, loss
  share counts only games carrying all five signals, so a game too short
  to carry them (often an early loss) is in no session here.
- Each prefix feature is the mean of the first n games' centered signal,
  divided by the training games' standard deviation of that centered
  signal (all sizes pooled). Loss is not a core signal: its own prefix
  value is the first n games' loss share, unscaled.
- Three predictors per target, each fitted on the outer fold's training
  sessions and predicting its held-out sessions:
  - own: least squares with an intercept on the target's own prefix value.
  - own + PC1 (fixed weights): least squares with an intercept on the own
    prefix value and the prefix's first-principal-component score. The
    component's loadings come from the training games' scaled five-signal
    matrix (unsupervised: they never see a target), sign set so that move
    tempo loads positively; the score is the loadings applied to the
    scaled prefix means. One extra fitted weight.
  - ridge (shrunken): ridge regression with an unpenalized intercept on the
    five scaled prefix means (plus the own prefix value for loss share).
    The penalty is chosen per outer fold from RIDGE_PENALTIES by the least
    summed squared error over 4 inner folds of contiguous training play
    days (ties go to the larger penalty).
- Score: the held-out sum of squared errors over all 5 outer folds; a
  change is a predictor's sum minus own's, as % of own's.
- Intervals: 2000 play-day resamples of the held-out sessions, the same
  resampled days for every target (weights are not refitted, so the
  intervals leave out the variation from fitting them).

Fixed before any result was read: the above, and one primary test. With the
first game (n = 1), the mean over the six targets of own + PC1's change
against own: the fixed-weight index predicts better if its 95% interval
lies entirely below 0, worse if entirely above. Every per-target change,
ridge, n = 2, 3, 5, own against the training mean, and the loadings and
penalties are secondary or descriptive. Reproduction check: own's held-out
squared error for move tempo must equal replay_index.py's tempo-only
(0.2919 with n = 1 on the 2026-12-11 data), since scaling a single input
leaves least-squares predictions unchanged.

Usage (from analysis/mentation_eval):
  .venv/bin/python ../state_drift/index_targets.py data data/index-targets.json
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
import replay_index as ri  # noqa: E402

dr, ev = ist.dr, ist.ev
SEED = 20261222
FEATURES = ist.CORE_REPLAY_FEATURES
LOSS = "loss"
TARGETS = FEATURES + ("loss share",)
PRIMARY_PREFIX = 1
PREFIXES = ist.PREFIX_GAME_COUNTS
MIN_REST = ist.MIN_REST_SESSION
RIDGE_PENALTIES = (0.1, 0.3, 1.0, 3.0, 10.0, 30.0, 100.0, 300.0, 1000.0)
INNER_FOLDS = 4
PREDICTORS = ("own", "own+pc1", "ridge")


def training_scale(train_rows: np.ndarray) -> np.ndarray:
    """Per-feature standard deviation of the training games' centered signals."""
    sd = np.std(train_rows, axis=0, ddof=1)
    if not np.all(sd > 0):
        raise ValueError(f"zero spread in a training signal: {dict(zip(FEATURES, sd))}")
    return sd


def first_component(scaled: np.ndarray) -> np.ndarray:
    """Loadings of the first principal component of the scaled training
    games, signed so that move tempo loads positively."""
    cov = np.cov(scaled, rowvar=False)
    vals, vecs = np.linalg.eigh(cov)
    pc = vecs[:, int(np.argmax(vals))]
    tempo = FEATURES.index("move tempo")
    if pc[tempo] == 0:
        raise ValueError("move tempo does not load on the first component; its sign is undefined")
    return pc if pc[tempo] > 0 else -pc


def outer_samples(games: list[dict], signals: dict, outer: int, n_prefix: int) -> dict:
    """Training and held-out sessions of outer fold ``outer``: scaled prefix
    means of the five signals, prefix loss share, rest-of-session target
    means, play day, the fold's first-component loadings and scales."""
    carrying = []
    for g in games:
        y = signals[g["key"]][ri.signal_set(g["fold"], outer)].get(g["endedAt"], {}) | g["record"]
        if all(f in y for f in FEATURES):
            carrying.append((g, np.array([y[f] for f in FEATURES]), float(y[LOSS])))
    center: dict[str, np.ndarray] = {}
    for key in ist.KEYS:
        tr = [v for g, v, _ in carrying if g["key"] == key and g["fold"] != outer]
        if not tr:
            raise ValueError(f"outer fold {outer}: no {key} training game carries all of {FEATURES}")
        center[key] = np.mean(tr, axis=0)
    centered = [(g, v - center[g["key"]], loss) for g, v, loss in carrying]
    train_games = np.array([v for g, v, _ in centered if g["fold"] != outer])
    scale = training_scale(train_games)
    loadings = first_component(train_games / scale)
    by_session: dict[int, list] = {}
    for g, v, loss in centered:
        by_session.setdefault(g["session"], []).append((g, v, loss))
    parts = {name: {"x": [], "own_loss": [], "y": [], "day": []} for name in ("train", "test")}
    for items in by_session.values():
        if len(items) < n_prefix + MIN_REST:
            continue
        part = parts["test" if items[0][0]["fold"] == outer else "train"]
        prefix, rest = items[:n_prefix], items[n_prefix:]
        part["x"].append(np.mean([v for _, v, _ in prefix], axis=0) / scale)
        part["own_loss"].append(float(np.mean([loss for _, _, loss in prefix])))
        part["y"].append(np.r_[np.mean([v for _, v, _ in rest], axis=0), np.mean([loss for _, _, loss in rest])])
        part["day"].append(items[0][0]["day"])
    out = {}
    for name, p in parts.items():
        out[name] = {"x": np.array(p["x"]).reshape(-1, len(FEATURES)), "ownLoss": np.array(p["own_loss"]),
                     "y": np.array(p["y"]).reshape(-1, len(TARGETS)), "day": np.array(p["day"], dtype=object)}
    out["loadings"], out["scale"] = loadings, scale
    return out


def own_column(sample: dict, target: int) -> np.ndarray:
    """The target's own prefix value: its scaled signal, or the prefix loss share."""
    return sample["ownLoss"] if TARGETS[target] == "loss share" else sample["x"][:, target]


def ridge_columns(sample: dict, target: int) -> np.ndarray:
    """Ridge inputs: the five scaled signals, plus the own prefix value for loss share."""
    if TARGETS[target] == "loss share":
        return np.column_stack([sample["x"], sample["ownLoss"]])
    return sample["x"]


def ridge_fit_predict(x_train: np.ndarray, y_train: np.ndarray, x_test: np.ndarray, penalty: float) -> np.ndarray:
    """Ridge with an unpenalized intercept: held-out predictions."""
    mx, my = x_train.mean(axis=0), float(y_train.mean())
    xc = x_train - mx
    beta = np.linalg.solve(xc.T @ xc + penalty * np.eye(x_train.shape[1]), xc.T @ (y_train - my))
    return my + (x_test - mx) @ beta


def inner_blocks(days: np.ndarray, n_blocks: int = INNER_FOLDS) -> np.ndarray:
    """Per training session, its inner fold: contiguous blocks of its sorted play days."""
    uniq = sorted(set(days))
    if len(uniq) < n_blocks:
        raise ValueError(f"{len(uniq)} training play days for {n_blocks} inner folds")
    block_of = {d: i * n_blocks // len(uniq) for i, d in enumerate(uniq)}
    return np.array([block_of[d] for d in days])


def choose_penalty(x: np.ndarray, y: np.ndarray, days: np.ndarray) -> float:
    """The penalty with the least inner held-out squared error (ties: the larger)."""
    blocks = inner_blocks(days)
    best, best_sse = None, np.inf
    for penalty in RIDGE_PENALTIES:
        sse = 0.0
        for b in range(INNER_FOLDS):
            held = blocks == b
            pred = ridge_fit_predict(x[~held], y[~held], x[held], penalty)
            sse += float(np.sum((y[held] - pred) ** 2))
        if sse <= best_sse:
            best, best_sse = penalty, sse
    return best


def pooled_changes(days: np.ndarray, y: np.ndarray, base: np.ndarray, new: np.ndarray,
                   rng: np.random.Generator) -> dict:
    """Per target and averaged over targets: ``new``'s held-out sum of squared
    errors minus ``base``'s, as % of ``base``'s, with 95% intervals from the
    same play-day resamples for every target."""
    uniq, inv = np.unique(days, return_inverse=True)
    sb = np.stack([np.bincount(inv, weights=(y[:, t] - base[:, t]) ** 2, minlength=len(uniq))
                   for t in range(y.shape[1])])
    sn = np.stack([np.bincount(inv, weights=(y[:, t] - new[:, t]) ** 2, minlength=len(uniq))
                   for t in range(y.shape[1])])
    if y.shape[1] != len(TARGETS):
        raise ValueError(f"{y.shape[1]} target columns for {len(TARGETS)} targets")
    draws = rng.integers(0, len(uniq), size=(ist.BOOTSTRAP, len(uniq)))
    base_draws = sb[:, draws].sum(axis=2)
    if not np.all(base_draws > 0):
        raise ValueError("a resample has no base error for some target; its change is undefined")
    boot = 100.0 * (sn[:, draws].sum(axis=2) - base_draws) / base_draws
    point = 100.0 * (sn.sum(axis=1) - sb.sum(axis=1)) / sb.sum(axis=1)

    def summary(p: float, b: np.ndarray) -> dict:
        lo, hi = np.percentile(b, [2.5, 97.5])
        return {"change": float(p), "ci95": [float(lo), float(hi)]}

    return {"mean": summary(float(point.mean()), boot.mean(axis=0)),
            "byTarget": {name: summary(point[t], boot[t]) for t, name in enumerate(TARGETS)}}


def evaluate(games: list[dict], signals: dict, n_prefix: int, rng: np.random.Generator) -> dict:
    y, days = [], []
    preds = {name: [] for name in PREDICTORS + ("trainingMean",)}
    folds = []
    for outer in range(ist.CROSS_FOLDS):
        s = outer_samples(games, signals, outer, n_prefix)
        tr, te = s["train"], s["test"]
        if len(te["y"]) == 0:
            raise ValueError(f"n={n_prefix} outer fold {outer}: no held-out session")
        pc_train, pc_test = tr["x"] @ s["loadings"], te["x"] @ s["loadings"]
        fold_pred = {name: np.empty_like(te["y"]) for name in preds}
        penalties = {}
        for t, target in enumerate(TARGETS):
            fold_pred["trainingMean"][:, t] = float(np.mean(tr["y"][:, t]))
            fold_pred["own"][:, t], _ = ri.ols_predict(own_column(tr, t)[:, None], tr["y"][:, t],
                                                       own_column(te, t)[:, None])
            fold_pred["own+pc1"][:, t], _ = ri.ols_predict(np.column_stack([own_column(tr, t), pc_train]),
                                                           tr["y"][:, t],
                                                           np.column_stack([own_column(te, t), pc_test]))
            penalty = choose_penalty(ridge_columns(tr, t), tr["y"][:, t], tr["day"])
            penalties[target] = penalty
            fold_pred["ridge"][:, t] = ridge_fit_predict(ridge_columns(tr, t), tr["y"][:, t],
                                                         ridge_columns(te, t), penalty)
        for name in preds:
            preds[name].append(fold_pred[name])
        y.append(te["y"])
        days.append(te["day"])
        folds.append({"trainSessions": int(len(tr["y"])), "heldOutSessions": int(len(te["y"])),
                      "pc1Loadings": dict(zip(FEATURES, map(float, s["loadings"]))),
                      "ridgePenalty": penalties})
    y, days = np.concatenate(y), np.concatenate(days)
    preds = {name: np.concatenate(p) for name, p in preds.items()}
    return {
        "sessions": int(len(y)), "playDays": int(len(set(days))),
        "pc1VsOwn": pooled_changes(days, y, preds["own"], preds["own+pc1"], rng),
        "ridgeVsOwn": pooled_changes(days, y, preds["own"], preds["ridge"], rng),
        "ownVsTrainingMean": pooled_changes(days, y, preds["trainingMean"], preds["own"], rng),
        "byOuterFold": folds,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("data_dir", type=pathlib.Path)
    parser.add_argument("out_json", type=pathlib.Path)
    args = parser.parse_args()
    history = json.loads((args.data_dir / "history.json").read_text())
    sessions = dr.session_table(history, json.loads((args.data_dir / "play-spans.json").read_text()))
    day_of = {(key, int(r["endedAt"])): dr.play_day(r) for key in ist.KEYS for r in history[key] if "utcOffsetMin" in r}
    day_fold = ist.contiguous_day_folds(list(day_of.values()))
    games = ri.game_table(history, sessions, day_of, day_fold)
    rows_by_key = ev.load(args.data_dir)
    signals = {}
    for key in ist.KEYS:
        k_day = {ended: d for (k, ended), d in day_of.items() if k == key}
        signals[key] = ri.nested_signals(rows_by_key[key], k_day, day_fold)
        del rows_by_key[key]
    rng = np.random.default_rng(SEED)
    report = {"definitions": {"features": list(FEATURES), "targets": list(TARGETS), "predictors": list(PREDICTORS),
                              "primaryPrefixGames": PRIMARY_PREFIX, "primaryTest": "n=1 mean over targets, own+pc1 vs own",
                              "minRestGames": MIN_REST, "outerFolds": ist.CROSS_FOLDS, "innerFolds": INNER_FOLDS,
                              "ridgePenalties": list(RIDGE_PENALTIES), "foldUnit": "playDay",
                              "bootstrap": ist.BOOTSTRAP, "bootstrapUnit": "playDay", "seed": SEED,
                              "minScoredMoves": ist.MIN_SCORED_MOVES},
              "playDays": len(day_fold),
              "byPrefix": {str(n): evaluate(games, signals, n, rng) for n in PREFIXES}}
    args.out_json.write_text(json.dumps(report, indent=1) + "\n")
    for n in PREFIXES:
        r = report["byPrefix"][str(n)]
        line = [f"n={n}: {r['sessions']} sessions over {r['playDays']} days"]
        for name in ("pc1VsOwn", "ridgeVsOwn", "ownVsTrainingMean"):
            m = r[name]["mean"]
            line.append(f"{name} {m['change']:+.1f}% [{m['ci95'][0]:+.1f}, {m['ci95'][1]:+.1f}]")
        print("; ".join(line))
        for t in TARGETS:
            c = r["pc1VsOwn"]["byTarget"][t]
            d = r["ridgeVsOwn"]["byTarget"][t]
            print(f"   {t:<13} pc1 {c['change']:+6.1f}% [{c['ci95'][0]:+.1f}, {c['ci95'][1]:+.1f}]"
                  f"  ridge {d['change']:+6.1f}% [{d['ci95'][0]:+.1f}, {d['ci95'][1]:+.1f}]")


if __name__ == "__main__":
    main()
