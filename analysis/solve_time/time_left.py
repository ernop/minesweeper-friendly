"""Live time-left prediction during a won Standard game, on held-out wins.

Reads ``solve-progress.jsonl`` (build-progress.js), ``solve-boards.jsonl``
(build-boards.js), and ``history.json``. Per board size the latest
``TEST_FRACTION`` of traced wins by ``endedAt`` are held out, as in
solve_time.py.

Checkpoints (build-progress.js): for each progress share f in 0.05, 0.10,
..., 0.95, the first moment the completed 3BV (3BV minus remaining 3BV)
reaches f of the board's 3BV, after the first reveal and before the win. At that moment the app knows the
elapsed time E, the remaining 3BV R, the completed 3BV D, the board, and
the player's earlier games. The target is the time left (the win's time
minus E).

Models:

- ``pace``: E * R / D, the pace so far carried to the end.
- ``form``: R times exp(the median of log ms per 3BV over the previous
  ``FORM_WINDOW`` wins on that board size, solve_time.recent_form); with an
  even window that is the geometric mean of the two middle rates.
- ``pace fit``, ``pace+form``, ``pace+form+board``: ridge regressions of log
  time left (read back as a median) on feature groups:
  - pace: log R, log E, log(E/D), progress, progress * log(E/D);
  - form: recent-form pace (the median of log ms per 3BV over the last
    ``FORM_WINDOW`` wins finished before the game started; earlier held-out
    wins count for later ones, as they would live), progress * form,
    log(1 + those wins);
  - board: every solve_time.board_features feature;
  - remaining: the covered part at the checkpoint (build-progress.js), read
    from the full layout as the game engine could (the player cannot): from
    a logic solve started there, log(1 + forced guesses), log(1 + covered
    safe cells first proven above the counting level), and log(1 + rounds);
    the RMS distance of covered safe cells from their centroid over the
    board diagonal; log of their 8-connected clusters.
  ``pace+form+board+remaining`` was specified before its first held-out
  run, but only in the gitignored STATUS.md and on held-out games already
  used for the other models, so its result is exploratory until confirmed
  on later games. It is compared with ``pace+form+board``.
  The ridge strength is chosen by forward-chaining cross-validation over
  training games.

Error bars: paired 95% bootstrap intervals over held-out games for each
model's MAE minus the ``pace`` MAE, and for each fitted model with form or
board features minus the model without that group (``NESTED``). The ``80% range`` uses the best model's
out-of-fold training residual quantiles at the same checkpoint; its held-out
coverage is reported.

Usage: python time_left.py DATA_DIR OUT_JSON
"""

from __future__ import annotations

import argparse
import json
import pathlib
from dataclasses import dataclass

import numpy as np

import solve_time as st

REPORT_AT = (0.1, 0.25, 0.5, 0.75, 0.9)
GROUPS = {"pace fit": ("pace",), "pace+form": ("pace", "form"), "pace+form+board": ("pace", "form", "board"),
          "pace+form+board+remaining": ("pace", "form", "board", "remaining")}
RANGE_MODEL = "pace+form+board"
# Each fitted model against the one with one fewer feature group.
NESTED = {"pace+form": "pace fit", "pace+form+board": "pace+form", "pace+form+board+remaining": "pace+form+board"}


def checkpoint_rows(game: dict) -> list[tuple[float, float, int, int, float]]:
    """(progress share f, elapsed ms, remaining 3BV, completed 3BV, time left ms) per reached checkpoint."""
    return [(c["f"], c["elapsedMs"], c["remaining3BV"], game["bv3"] - c["remaining3BV"], game["finalMs"] - c["elapsedMs"])
            for c in game["checkpoints"]]


def remaining_features(game: dict, diagonal: float) -> list[list[float]]:
    return [[np.log1p(c["guesses"]), np.log1p(c["hardSafe"]), np.log1p(c["rounds"]), c["spreadCells"] / diagonal,
             np.log(c["clusters"])] for c in game["checkpoints"]]


def design(rows: list[tuple], board_x: np.ndarray, form: np.ndarray, prior: np.ndarray,
           game_of: np.ndarray, remaining_x: np.ndarray) -> dict[str, np.ndarray]:
    f, elapsed, remaining, done, _ = (np.array(c, dtype=float) for c in zip(*rows))
    progress = done / (done + remaining)
    pace = np.log(elapsed / done)
    g = game_of
    return {
        "pace": np.column_stack([np.log(remaining), np.log(elapsed), pace, progress, progress * pace]),
        "form": np.column_stack([form[g], progress * form[g], prior[g]]),
        "board": board_x[g],
        "remaining": remaining_x,
    }


def fit_grouped(x: np.ndarray, y: np.ndarray, game: np.ndarray) -> dict:
    """Ridge with alpha by forward-chaining CV over games (game indices are in time order)."""
    games = np.unique(game)
    edges = np.linspace(0, len(games), st.CV_FOLDS + 1).astype(int)
    best = None
    for alpha in st.ALPHAS:
        res, sq = np.full(len(y), np.nan), []
        for k in range(1, st.CV_FOLDS):
            tr = game < games[edges[k]]
            va = (game >= games[edges[k]]) & (game < games[edges[k + 1] - 1] + 1)
            xs_tr, xs_va = st.standardize(x[tr], x[va])
            b0, beta = st.fit_ridge(xs_tr, y[tr], alpha)
            res[va] = y[va] - (b0 + xs_va @ beta)
            sq.append(res[va] ** 2)
        score = float(np.mean(np.concatenate(sq)))
        if best is None or score < best[0]:
            best = (score, alpha, res)
    _, alpha, oof = best
    xs, _ = st.standardize(x, x)
    b0, beta = st.fit_ridge(xs, y, alpha)
    return {"alpha": alpha, "intercept": b0, "beta": beta, "oof": oof}


def predict(model: dict, x_train: np.ndarray, x: np.ndarray) -> np.ndarray:
    _, xs = st.standardize(x_train, x)
    return model["intercept"] + xs @ model["beta"]


@dataclass
class Checkpoints:
    """One board size's wins in finish order and their checkpoint rows."""
    games: list[dict]
    started: np.ndarray  # per game
    ended: np.ndarray  # per game
    form: np.ndarray  # per game: st.recent_form at its start
    game_of: np.ndarray  # per row: index into games
    f: np.ndarray  # per row: the checkpoint's share of the board
    elapsed: np.ndarray
    remaining: np.ndarray
    done: np.ndarray
    left: np.ndarray  # per row: ms from the checkpoint to the win
    groups: dict[str, np.ndarray]  # design()'s column groups per row


def key_checkpoints(games: list[dict], boards: dict[int, dict], history_wins: list[dict]) -> Checkpoints:
    games = sorted(games, key=lambda g: g["endedAt"])
    ended = np.array([g["endedAt"] for g in games])
    started = ended - np.array([boards[g["endedAt"]]["timeMs"] for g in games])
    form, prior = st.recent_form(started, history_wins)
    board_x = np.array([[v for _, _, v in st.board_features(boards[g["endedAt"]])] for g in games])
    width, height = map(int, games[0]["key"].split("/")[0].split("x"))
    diagonal = float(np.hypot(width - 1, height - 1))
    rows, game_of, remaining_x = [], [], []
    for i, g in enumerate(games):
        for r in checkpoint_rows(g):
            rows.append(r)
            game_of.append(i)
        remaining_x += remaining_features(g, diagonal)
    remaining_x = np.array(remaining_x)
    game_of = np.array(game_of)
    f = np.array([r[0] for r in rows])
    elapsed, remaining, done, left = (np.array([r[k] for r in rows], dtype=float) for k in (1, 2, 3, 4))
    groups = design(rows, board_x, form, prior, game_of, remaining_x)
    return Checkpoints(games, started, ended, form, game_of, f, elapsed, remaining, done, left, groups)


def evaluate_key(games: list[dict], boards: dict[int, dict], history_wins: list[dict],
                 rng: np.random.Generator) -> dict:
    c = key_checkpoints(games, boards, history_wins)
    games, started, ended, form, game_of, f = c.games, c.started, c.ended, c.form, c.game_of, c.f
    elapsed, remaining, done, left, groups = c.elapsed, c.remaining, c.done, c.left, c.groups
    y = np.log(left)

    n_test = int(round(len(games) * st.TEST_FRACTION))
    test_game = game_of >= len(games) - n_test
    train = ~test_game
    # fit_grouped's folds are st.forward_folds over the games with rows in the
    # fit (a win can have no checkpoint rows), so check exactly those games.
    st.check_chronological(started, ended, [(np.unique(game_of[train]), np.unique(game_of[test_game]))],
                           f"{games[0]['key']} time left")

    preds = {"pace": elapsed[test_game] * remaining[test_game] / done[test_game],
             "form": remaining[test_game] * np.exp(form[game_of[test_game]])}
    fitted = {}
    for name, gs in GROUPS.items():
        x = np.column_stack([groups[g] for g in gs])
        model = fit_grouped(x[train], y[train], game_of[train])
        preds[name] = np.exp(predict(model, x[train], x[test_game]))
        fitted[name] = model

    actual = left[test_game]
    tg = game_of[test_game]
    tf = f[test_game]
    test_games = np.unique(tg)
    draws = rng.integers(0, len(test_games), size=(st.BOOTSTRAP, len(test_games)))
    # Per held-out game: summed absolute error and checkpoint count, so a
    # resample of games gives the pooled MAE exactly.
    def per_game(err: np.ndarray, mask: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        pos = np.searchsorted(test_games, tg[mask])
        return (np.bincount(pos, weights=err[mask], minlength=len(test_games)),
                np.bincount(pos, minlength=len(test_games)).astype(float))

    out = {"wins": len(games), "testWins": int(n_test), "checkpointRows": {"train": int(train.sum()), "test": int(test_game.sum())},
           "alpha": {k: m["alpha"] for k, m in fitted.items()}, "models": {}}
    scopes = {"all": np.ones(len(actual), bool), **{f"{p:.2f}": np.isclose(tf, p) for p in REPORT_AT}}
    errors = {name: np.abs(pred - actual) for name, pred in preds.items()}

    def versus(err: np.ndarray, ref: np.ndarray, mask: np.ndarray) -> tuple[float, list[float]]:
        s_err, s_n = per_game(err, mask)
        r_err, _ = per_game(ref, mask)
        boot = (s_err[draws].sum(1) - r_err[draws].sum(1)) / s_n[draws].sum(1)
        return float(err[mask].mean() - ref[mask].mean()), [float(np.percentile(boot, 2.5)), float(np.percentile(boot, 97.5))]

    for name, err in errors.items():
        rel = err / actual
        m = {}
        for scope, mask in scopes.items():
            s_err, s_n = per_game(err, mask)
            boot_m = s_err[draws].sum(1) / s_n[draws].sum(1)
            m[scope] = {"checkpoints": int(mask.sum()), "maeMs": float(err[mask].mean()),
                        "medianRelativeError": float(np.median(rel[mask])),
                        "maeCi95": [float(np.percentile(boot_m, 2.5)), float(np.percentile(boot_m, 97.5))]}
            m[scope]["maeMinusPaceMs"], m[scope]["maeMinusPaceCi95"] = versus(err, errors["pace"], mask)
            if name in NESTED:
                m[scope]["versus"] = NESTED[name]
                m[scope]["maeMinusNestedMs"], m[scope]["maeMinusNestedCi95"] = versus(err, errors[NESTED[name]], mask)
        out["models"][name] = m

    # Residual spread differs by progress (late, one stall is most of the
    # time left), so each checkpoint gets its own out-of-fold quantiles.
    oof, f_train = fitted[RANGE_MODEL]["oof"], f[train]
    lo, hi = np.empty(len(actual)), np.empty(len(actual))
    width = {}
    for p in np.unique(f):
        q_lo, q_hi = np.quantile(oof[np.isfinite(oof) & np.isclose(f_train, p)], st.INTERVAL)
        at = np.isclose(tf, p)
        lo[at], hi[at] = q_lo, q_hi
        width[f"{p:.2f}"] = float(np.exp(q_hi - q_lo))
    log_pred = np.log(preds[RANGE_MODEL])
    inside = (np.log(actual) >= log_pred + lo) & (np.log(actual) <= log_pred + hi)
    # The alternative it replaces: one residual spread for every checkpoint.
    p_lo, p_hi = np.quantile(oof[np.isfinite(oof)], st.INTERVAL)
    inside_pooled = (np.log(actual) >= log_pred + p_lo) & (np.log(actual) <= log_pred + p_hi)
    out["range80"] = {"model": RANGE_MODEL, "heldOutCoverage": float(inside.mean()),
                      "byCheckpoint": {k: float(inside[v].mean()) for k, v in scopes.items() if k != "all"},
                      "widthRatioByCheckpoint": {k: width[k] for k in scopes if k != "all"},
                      "pooledSpread": {"heldOutCoverage": float(inside_pooled.mean()),
                                       "byCheckpoint": {k: float(inside_pooled[v].mean()) for k, v in scopes.items() if k != "all"}}}
    # A checkpoint is the first position at or past its share, so the
    # position's actual completed share can be well past it after an opening.
    progress = done / (done + remaining)
    out["actualProgressAtCheckpoint"] = {f"{p:.2f}": {"median": float(np.median(progress[np.isclose(f, p)])),
                                                      "p90": float(np.percentile(progress[np.isclose(f, p)], 90))}
                                         for p in REPORT_AT}
    out["actualTimeLeftMedianMs"] = {k: float(np.median(actual[v])) for k, v in scopes.items()}
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("data_dir", type=pathlib.Path)
    parser.add_argument("out_json", type=pathlib.Path)
    args = parser.parse_args()
    progress = [json.loads(line) for line in (args.data_dir / "solve-progress.jsonl").read_text().splitlines()]
    boards = {b["endedAt"]: b for b in map(json.loads, (args.data_dir / "solve-boards.jsonl").read_text().splitlines())}
    history = json.loads((args.data_dir / "history.json").read_text())
    rng = np.random.default_rng(st.BOOTSTRAP_SEED)
    checkpoints = sorted({c["f"] for g in progress for c in g["checkpoints"]})
    report = {"testFraction": st.TEST_FRACTION, "checkpoints": checkpoints, "formWindow": st.FORM_WINDOW, "boards": {}}
    for key in st.KEYS:
        wins = [r for r in history[key] if r["outcome"] == "win"]
        report["boards"][key] = r = evaluate_key([g for g in progress if g["key"] == key], boards, wins, rng)
        print(f"{key}: {r['wins']} wins, {r['testWins']} held out; median time left {r['actualTimeLeftMedianMs']}")
        for name, m in r["models"].items():
            line = "  ".join(f"{s}: {v['maeMs'] / 1000:5.2f}s ({v['maeMinusPaceMs'] / 1000:+.2f} "
                             f"[{v['maeMinusPaceCi95'][0] / 1000:+.2f},{v['maeMinusPaceCi95'][1] / 1000:+.2f}]) rel {v['medianRelativeError']:.2f}"
                             for s, v in m.items())
            print(f"  {name:25s} {line}")
            if name in NESTED:
                print(f"    vs {NESTED[name]}: " + "  ".join(
                    f"{s}: {v['maeMinusNestedMs'] / 1000:+.2f} [{v['maeMinusNestedCi95'][0] / 1000:+.2f},{v['maeMinusNestedCi95'][1] / 1000:+.2f}]"
                    for s, v in m.items()))
        rg = r["range80"]
        print(f"  pooled-spread range: coverage {rg['pooledSpread']['heldOutCoverage']:.2f}"
              f" {({k: round(v, 2) for k, v in rg['pooledSpread']['byCheckpoint'].items()})}")
        print(f"  actual progress at checkpoint {({k: (round(v['median'], 3), round(v['p90'], 3)) for k, v in r['actualProgressAtCheckpoint'].items()})}")
        print(f"  80% range ({rg['model']}): coverage {rg['heldOutCoverage']:.2f}"
              f" {({k: round(v, 2) for k, v in rg['byCheckpoint'].items()})}, hi/lo"
              f" {({k: round(v, 2) for k, v in rg['widthRatioByCheckpoint'].items()})}")
    args.out_json.write_text(json.dumps(report, indent=1) + "\n")


if __name__ == "__main__":
    main()
