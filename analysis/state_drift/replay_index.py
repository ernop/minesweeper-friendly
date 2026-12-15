"""Does an index of several replay signals from a session's first games
predict the rest of the session's move tempo better than the first games'
move tempo alone? reference/internal-state-2026-12-13.md (section 3) found
the first game's move tempo tracks the rest of the session (r 0.54) and that
the five core replay signals share one main axis (section 5).

Every per-move signal comes from models fitted on other play days. Fitting
index weights on training sessions whose signals came from models that saw
the held-out days would leak those days into the weights, so the per-move
models are cross-fitted inside each outer fold (nested cross-fitting):
- Outer folds are internal_state's 5 contiguous play-day folds. Sessions
  never span a play day (each session is held out and resampled with its
  one play day); the script raises if one does.
- For outer fold k, a game on fold k gets signals from models fitted on the
  other 4 folds (the same fits internal_state uses); a game on another fold
  j gets signals from models fitted on the 3 folds outside {j, k}. No
  signal used for outer fold k comes from a model that saw fold k.
- Signals: move tempo (timing-model log residual without the previous
  gap), tempo spread, move surprise, detour share, no-op share
  (internal_state.CORE_REPLAY_FEATURES, each game needing all five). Each
  is centered per board size by the training games' mean.
- Per session with at least n + 3 such games: the features are the means
  of the first n games' centered signals; the target is the mean centered
  move tempo of the rest.
- On the training sessions, ordinary least squares with an intercept fits
  a tempo-only model (first games' move tempo) and an index model (all five
  signals); both predict the held-out sessions.

Fixed before any result was read: the above; the score is the held-out sum
of squared errors over all 5 outer folds; the change is index minus
tempo-only as % of tempo-only, with a 95% interval from 2000 play-day
resamples of the held-out sessions (weights are not refitted). Primary
test, n = 1 (the earliest read, the most sessions): the index predicts the
rest better if the interval lies entirely below 0, worse if entirely above.
n = 2, 3, 5 and the correlations are secondary.

Usage (from analysis/mentation_eval):
  .venv/bin/python ../state_drift/replay_index.py data data/replay-index.json
"""
from __future__ import annotations

import argparse
import itertools
import json
import pathlib
import sys

import numpy as np

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import internal_state as ist  # noqa: E402

dr, ev = ist.dr, ist.ev
SEED = 20261221
FEATURES = ist.CORE_REPLAY_FEATURES
TARGET = "move tempo"
PRIMARY_PREFIX = 1
PREFIXES = ist.PREFIX_GAME_COUNTS
MIN_REST = ist.MIN_REST_SESSION


def exclusion_sets(n_folds: int) -> list[frozenset[int]]:
    """Every fold alone and every pair of folds: the play days each nested fit leaves out."""
    return [frozenset({k}) for k in range(n_folds)] + [frozenset(p) for p in itertools.combinations(range(n_folds), 2)]


def signal_set(game_fold: int, outer: int) -> frozenset[int]:
    """The exclusion set whose fit gives a game on ``game_fold`` its signals for outer fold ``outer``."""
    return frozenset({game_fold, outer})


def nested_signals(rows: ev.Rows, day_of_game: dict[int, str], day_fold: dict[str, int]
                   ) -> dict[frozenset[int], dict[int, dict[str, float]]]:
    """Per exclusion set E: per game on a fold in E, its model signals from
    next-move and timing models fitted on the play days outside E."""
    fold = np.array([day_fold[day_of_game[int(g)]] if int(g) in day_of_game else -1 for g in rows.game],
                    dtype=np.int32)
    return fold_signals(rows, fold, exclusion_sets(ist.CROSS_FOLDS))


def fold_signals(rows: ev.Rows, fold: np.ndarray, exclusions: list[frozenset[int]]
                 ) -> dict[frozenset[int], dict[int, dict[str, float]]]:
    """Per exclusion set E: per game whose rows are on a fold in E, its model
    signals from next-move and timing models fitted only on rows on folds
    outside E. ``fold`` gives each row its game's fold, -1 for rows used
    for nothing."""
    has_fold = fold >= 0
    x, _, _, row_of = ev.logit_features(rows)
    _, tx_move = ist.timing_features_without_prev_gap(rows)
    valid_gap = has_fold & np.isfinite(rows.gap) & (rows.gap >= ev.MIN_GAP_MS) & (rows.gap <= ev.MAX_GAP_MS)
    log_gap = np.where(valid_gap, np.log(np.where(valid_gap, rows.gap, 1.0)), np.nan)
    detour = ist.detour_flags(rows)
    out: dict[frozenset[int], dict[int, dict[str, float]]] = {}
    for excl in exclusions:
        held = has_fold & np.isin(fold, sorted(excl))
        train = has_fold & ~held
        if not train.any():
            raise ValueError(f"{rows.key} folds {sorted(excl)}: nothing left to fit on")
        surprise = np.full(len(rows.k), np.nan, dtype=np.float64)
        sel = np.flatnonzero(held & (rows.target >= 0))
        if len(sel):
            _, surprise[sel] = ist.logit_top1_surprise(rows, x, row_of, train, sel)
        tempo = np.full(len(rows.k), np.nan, dtype=np.float64)
        scored = valid_gap & held
        if scored.any():
            tempo[scored] = ist.ridge_residuals(tx_move, log_gap, valid_gap & train, scored)
        keep = {int(g) for g in np.unique(rows.game[held])}
        out[excl] = ist.game_signals(rows.game, {"move tempo": tempo, "move surprise": surprise,
                                                 "detour share": detour}, keep)
    return out


def game_table(history: dict, sessions: dict, day_of: dict[tuple[str, int], str],
               day_fold: dict[str, int]) -> list[dict]:
    games = []
    for key in ist.KEYS:
        for r in history[key]:
            ended = int(r["endedAt"])
            if (key, ended) not in day_of:
                continue
            games.append({"key": key, "endedAt": ended, "day": day_of[(key, ended)],
                          "fold": day_fold[day_of[(key, ended)]], "session": int(sessions[(key, ended)]["session"]),
                          "record": ist.record_signals(r)})
    games.sort(key=lambda g: (g["endedAt"], g["key"]))
    # A session is held out, and resampled in the bootstrap, as part of one
    # play day, so it must not span two.
    days_of: dict[int, set[str]] = {}
    for g in games:
        days_of.setdefault(g["session"], set()).add(g["day"])
    spanning = [s for s, d in days_of.items() if len(d) > 1]
    if spanning:
        raise ValueError(f"{len(spanning)} sessions span play days; a session must stay in one play day")
    return games


def outer_samples(games: list[dict], signals: dict[str, dict[frozenset[int], dict[int, dict[str, float]]]],
                  outer: int, n_prefix: int) -> dict[str, dict[str, np.ndarray]]:
    """Training and held-out sessions of outer fold ``outer``: prefix feature
    means (columns in FEATURES order), rest-of-session target means, and the
    session's play day."""
    carrying = []
    for g in games:
        y = signals[g["key"]][signal_set(g["fold"], outer)].get(g["endedAt"], {}) | g["record"]
        if all(f in y for f in FEATURES):
            carrying.append((g, np.array([y[f] for f in FEATURES])))
    center: dict[str, np.ndarray] = {}
    for key in ist.KEYS:
        tr = [v for g, v in carrying if g["key"] == key and g["fold"] != outer]
        if not tr:
            raise ValueError(f"outer fold {outer}: no {key} training game carries all of {FEATURES}")
        center[key] = np.mean(tr, axis=0)
    by_session: dict[int, list[tuple[dict, np.ndarray]]] = {}
    for g, v in carrying:
        by_session.setdefault(g["session"], []).append((g, v - center[g["key"]]))
    t = FEATURES.index(TARGET)
    parts = {"train": {"x": [], "y": [], "day": []}, "test": {"x": [], "y": [], "day": []}}
    for items in by_session.values():
        if len(items) < n_prefix + MIN_REST:
            continue
        part = parts["test" if items[0][0]["fold"] == outer else "train"]
        part["x"].append(np.mean([v for _, v in items[:n_prefix]], axis=0))
        part["y"].append(float(np.mean([v[t] for _, v in items[n_prefix:]])))
        part["day"].append(items[0][0]["day"])
    return {name: {"x": np.array(p["x"]).reshape(-1, len(FEATURES)), "y": np.array(p["y"]),
                   "day": np.array(p["day"], dtype=object)} for name, p in parts.items()}


def ols_predict(x_train: np.ndarray, y_train: np.ndarray, x_test: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Held-out predictions and coefficients (intercept first) of least squares with an intercept."""
    a = np.column_stack([np.ones(len(x_train)), x_train])
    if len(a) <= a.shape[1]:
        raise ValueError(f"{len(a)} training sessions for {a.shape[1]} coefficients")
    beta, *_ = np.linalg.lstsq(a, y_train, rcond=None)
    return np.column_stack([np.ones(len(x_test)), x_test]) @ beta, beta


def sse_change(days: np.ndarray, y: np.ndarray, base: np.ndarray, new: np.ndarray, rng: np.random.Generator) -> dict:
    """``new``'s sum of squared errors minus ``base``'s, as % of ``base``'s,
    with a 95% interval from play-day resamples."""
    uniq, inv = np.unique(days, return_inverse=True)
    sb = np.bincount(inv, weights=(y - base) ** 2, minlength=len(uniq))
    sn = np.bincount(inv, weights=(y - new) ** 2, minlength=len(uniq))
    draws = rng.integers(0, len(uniq), size=(ist.BOOTSTRAP, len(uniq)))
    boot = 100.0 * (sn[draws].sum(axis=1) - sb[draws].sum(axis=1)) / sb[draws].sum(axis=1)
    lo, hi = np.percentile(boot, [2.5, 97.5])
    return {"change": float(100.0 * (sn.sum() - sb.sum()) / sb.sum()), "ci95": [float(lo), float(hi)]}


def evaluate(games: list[dict], signals: dict, n_prefix: int, rng: np.random.Generator) -> dict:
    t = FEATURES.index(TARGET)
    y, days, p_mean, p_tempo, p_index, coefs = [], [], [], [], [], []
    for outer in range(ist.CROSS_FOLDS):
        s = outer_samples(games, signals, outer, n_prefix)
        tr, te = s["train"], s["test"]
        if len(te["y"]) == 0:
            raise ValueError(f"n={n_prefix} outer fold {outer}: no held-out session")
        p_mean.append(np.full(len(te["y"]), float(np.mean(tr["y"]))))
        pt, _ = ols_predict(tr["x"][:, [t]], tr["y"], te["x"][:, [t]])
        pi, beta = ols_predict(tr["x"], tr["y"], te["x"])
        p_tempo.append(pt)
        p_index.append(pi)
        coefs.append(dict(zip(("intercept",) + FEATURES, map(float, beta))) | {"trainSessions": len(tr["y"])})
        y.append(te["y"])
        days.append(te["day"])
    y, days = np.concatenate(y), np.concatenate(days)
    p_mean, p_tempo, p_index = np.concatenate(p_mean), np.concatenate(p_tempo), np.concatenate(p_index)
    dlist = list(days)
    return {
        "sessions": int(len(y)), "playDays": int(len(set(dlist))),
        "sse": {"trainingMean": float(np.sum((y - p_mean) ** 2)), "tempoOnly": float(np.sum((y - p_tempo) ** 2)),
                "index": float(np.sum((y - p_index) ** 2))},
        "indexVsTempoOnly": sse_change(days, y, p_tempo, p_index, rng),
        "tempoOnlyVsTrainingMean": sse_change(days, y, p_mean, p_tempo, rng),
        "corrTempoOnly": ist.cluster_corr_ci(dlist, p_tempo, y, rng),
        "corrIndex": ist.cluster_corr_ci(dlist, p_index, y, rng),
        "coefficientsByOuterFold": coefs,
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
    games = game_table(history, sessions, day_of, day_fold)
    rows_by_key = ev.load(args.data_dir)
    signals = {}
    for key in ist.KEYS:
        k_day = {ended: d for (k, ended), d in day_of.items() if k == key}
        signals[key] = nested_signals(rows_by_key[key], k_day, day_fold)
        del rows_by_key[key]
    rng = np.random.default_rng(SEED)
    report = {"definitions": {"features": list(FEATURES), "target": TARGET, "primaryPrefixGames": PRIMARY_PREFIX,
                              "minRestGames": MIN_REST, "outerFolds": ist.CROSS_FOLDS, "foldUnit": "playDay",
                              "bootstrap": ist.BOOTSTRAP, "bootstrapUnit": "playDay", "seed": SEED,
                              "minScoredMoves": ist.MIN_SCORED_MOVES},
              "playDays": len(day_fold),
              "byPrefix": {str(n): evaluate(games, signals, n, rng) for n in PREFIXES}}
    args.out_json.write_text(json.dumps(report, indent=1) + "\n")
    for n in PREFIXES:
        r = report["byPrefix"][str(n)]
        c, m = r["indexVsTempoOnly"], r["tempoOnlyVsTrainingMean"]
        print(f"n={n}: {r['sessions']} sessions over {r['playDays']} days; index vs tempo-only "
              f"{c['change']:+.1f}% [{c['ci95'][0]:+.1f}, {c['ci95'][1]:+.1f}]; tempo-only vs mean "
              f"{m['change']:+.1f}% [{m['ci95'][0]:+.1f}, {m['ci95'][1]:+.1f}]; r tempo-only "
              f"{r['corrTempoOnly']['r']:.2f}, index {r['corrIndex']['r']:.2f}")


if __name__ == "__main__":
    main()
