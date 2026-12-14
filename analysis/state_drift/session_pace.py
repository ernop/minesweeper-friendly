"""Held-out test of a session-level pace term for three predictions: solve
time and time left (analysis/solve_time) and each move's press gap (the
timing model of analysis/mentation_eval). reference/internal-state-2026-12-13.md
found move tempo tracks the session, other board sizes included, more than
the play day; this asks whether that helps predict.

Pace of a Standard win: log(ms per 3BV) minus its size's recent form at its
start (solve_time.recent_form: the median over the last FORM_WINDOW wins of
that size finished by then), so faster than recent form is negative and the
sizes compare. It needs no fitted model, so no fit can carry a later game
into an earlier one, and it is known once the win ends.

A game's pace term is the shrunk mean, sum / (n + PACE_SHRINK), of the pace
of the Standard wins that finished by the game's start, over one of four
pools:
- session, same size or all sizes: the game's session (drift.session_table:
  play with no idle break over 15 minutes, any mode);
- day, same size or all sizes: the game's play day (drift.play_day).
Only games with a recorded UTC offset have a play day, so every comparison
uses only those games, in training and held out.

Each term is added alone to the model it extends: solve time's board+form
(solve_time.split_sets, holdout and rolling origin), time left's
pace+form+board+remaining (time_left's split of the latest wins), and the
timing model's features given the move (evaluate.split_games). Fixed before
any held-out result was read: the comparison is held-out MAE of each term
against the model without it, and of "session, all sizes" against each other
pool, with 95% intervals from bootstraps of held-out play days (a day's
held-out rows resampled together, since a session's terms share errors).

Usage (from analysis/mentation_eval):
  .venv/bin/python ../state_drift/session_pace.py data data/session-pace.json   # ~25 s, 4.5 GB
"""
from __future__ import annotations

import argparse
import json
import pathlib
import sys
from collections import defaultdict

import numpy as np

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "solve_time"))
sys.path.insert(0, str(HERE.parent / "mentation_eval"))
sys.path.insert(0, str(HERE))
import drift  # noqa: E402
import evaluate as ev  # noqa: E402
import solve_time as st  # noqa: E402
import time_left as tl  # noqa: E402

PACE_SHRINK = 5
TERMS = ("session, same size", "session, all sizes", "day, same size", "day, all sizes")
PRIMARY = "session, all sizes"
PAIRS = tuple((t, "base") for t in TERMS) + tuple((PRIMARY, t) for t in TERMS if t != PRIMARY)
TIME_LEFT_MODEL = "pace+form+board+remaining"
BOOTSTRAP = 2000
SEED = 20261215


def win_paces(history: dict) -> list[tuple[str, int, float]]:
    """(key, endedAt, pace) of every Standard win with FORM_WINDOW earlier
    wins of its size finished by its start."""
    out = []
    for key in st.KEYS:
        wins = sorted((r for r in history[key] if r["outcome"] == "win"), key=lambda r: r["endedAt"])
        bad = [r["endedAt"] for r in wins if not (r["timeMs"] > 0 and r["bv3"] > 0)]
        if bad:
            raise ValueError(f"{key}: {len(bad)} wins without a positive time and 3BV (first {bad[0]})")
        ended = np.array([r["endedAt"] for r in wins])
        started = ended - np.array([r["timeMs"] for r in wins])
        paced = np.flatnonzero(np.searchsorted(ended, started, side="right") >= st.FORM_WINDOW)
        form, _ = st.recent_form(started[paced], wins)
        for i, f in zip(paced, form):
            out.append((key, int(ended[i]), float(np.log(wins[i]["timeMs"] / wins[i]["bv3"]) - f)))
    return out


def pace_terms(history: dict, sessions: dict) -> tuple[dict[tuple[str, int], np.ndarray], dict[tuple[str, int], np.ndarray]]:
    """TERMS per (key, endedAt) of every Standard game with a recorded UTC
    offset, from the paces of the wins finished by its start, and the number
    of wins in each pool."""
    record = {(key, r["endedAt"]): r for key in st.KEYS for r in history[key]}
    by_session: dict[float, list[tuple[str, int, float]]] = defaultdict(list)
    by_day: dict[str, list[tuple[str, int, float]]] = defaultdict(list)
    for key, ended, pace in win_paces(history):
        by_session[sessions[(key, ended)]["session"]].append((key, ended, pace))
        r = record[(key, ended)]
        if "utcOffsetMin" in r:
            by_day[drift.play_day(r)].append((key, ended, pace))

    # A win ends after it starts (win_paces checks), so no game is in its own pools.
    def paces_in(pool: list[tuple[str, int, float]], key: str, start: int, same_size: bool) -> list[float]:
        return [p for k, e, p in pool if e <= start and (k == key or not same_size)]

    terms, sizes = {}, {}
    for (key, ended), r in record.items():
        if "utcOffsetMin" not in r:
            continue
        start = ended - r["timeMs"]
        session, day = by_session[sessions[(key, ended)]["session"]], by_day[drift.play_day(r)]
        pools = [paces_in(pool, key, start, same) for pool, same in ((session, True), (session, False), (day, True), (day, False))]
        terms[(key, ended)] = np.array([sum(p) / (len(p) + PACE_SHRINK) for p in pools])
        sizes[(key, ended)] = np.array([len(p) for p in pools])
    return terms, sizes


def day_changes(errors: dict[str, np.ndarray], day: np.ndarray, rng: np.random.Generator,
                pairs: tuple[tuple[str, str], ...]) -> dict:
    """Held-out MAE of a minus b for each pair (a, b), with a 95% interval
    from resampling play days (one set of draws for all pairs)."""
    days, idx = np.unique(day, return_inverse=True)
    count = np.bincount(idx, minlength=len(days)).astype(float)
    sums = {k: np.bincount(idx, weights=e, minlength=len(days)) for k, e in errors.items()}
    draws = rng.integers(0, len(days), size=(BOOTSTRAP, len(days)))
    out = {}
    for a, b in pairs:
        boot = (sums[a][draws].sum(1) - sums[b][draws].sum(1)) / count[draws].sum(1)
        out[f"{a} minus {b}"] = {"maeChangeMs": float((errors[a] - errors[b]).mean()),
                                 "ci95": [float(np.percentile(boot, 2.5)), float(np.percentile(boot, 97.5))]}
    return out


def summary(errors: dict[str, np.ndarray], day: np.ndarray, rng: np.random.Generator) -> dict:
    return {"heldOutRows": int(len(day)), "heldOutDays": int(len(np.unique(day))),
            "maeMs": {k: float(e.mean()) for k, e in errors.items()}, "changes": day_changes(errors, day, rng, PAIRS)}


def solve_time_part(boards_all: list[dict], history: dict, terms: dict, day_of: dict, rng: np.random.Generator) -> dict:
    out = {}
    for key in st.KEYS:
        wins = [r for r in history[key] if r["outcome"] == "win"]
        boards, x, _, groups = st.key_design([b for b in boards_all if b["key"] == key and (key, b["endedAt"]) in terms], wins)
        ended = np.array([b["endedAt"] for b in boards])
        solve_ms = np.array([b["timeMs"] for b in boards], dtype=np.float64)
        base = x[:, np.isin(groups, st.MODELS["board+form"])]
        t = np.array([terms[(key, b["endedAt"])] for b in boards])
        designs = {"base": base} | {name: np.hstack([base, t[:, [j]]]) for j, name in enumerate(TERMS)}
        y = np.log(solve_ms)
        day = np.array([day_of[(key, b["endedAt"])] for b in boards])
        res = {"wins": len(boards)}
        for split, folds in st.split_sets(len(boards)).items():
            st.check_chronological(ended - solve_ms.astype(np.int64), ended, folds, f"{key} {split} session pace")
            test = np.concatenate([te for _, te in folds])
            errors, coef = {}, {}
            for name, xx in designs.items():
                pred = []
                for tr, te in folds:
                    model = st.fit_model(xx[tr], y[tr])
                    _, xs = st.standardize(xx[tr], xx[te])
                    pred.append(model["intercept"] + xs @ model["beta"])
                errors[name] = np.abs(np.exp(np.concatenate(pred)) - solve_ms[test])
                if name != "base":
                    coef[name] = float(model["beta"][-1])
            res[split] = summary(errors, day[test], rng) | {"lastFoldStandardizedCoefficient": coef}
        out[key] = res
    return out


def time_left_part(progress: list[dict], boards: dict[int, dict], history: dict, terms: dict, day_of: dict,
                   rng: np.random.Generator) -> dict:
    out = {}
    for key in st.KEYS:
        wins = [r for r in history[key] if r["outcome"] == "win"]
        c = tl.key_checkpoints([g for g in progress if g["key"] == key and (key, g["endedAt"]) in terms], boards, wins)
        n_test = int(round(len(c.games) * st.TEST_FRACTION))
        test = c.game_of >= len(c.games) - n_test
        train = ~test
        st.check_chronological(c.started, c.ended, [(np.unique(c.game_of[train]), np.unique(c.game_of[test]))],
                               f"{key} time left session pace")
        base = np.column_stack([c.groups[g] for g in tl.GROUPS[TIME_LEFT_MODEL]])
        t = np.array([terms[(key, g["endedAt"])] for g in c.games])[c.game_of]
        y = np.log(c.left)
        errors, coef = {}, {}
        for name, xx in ({"base": base} | {n: np.hstack([base, t[:, [j]]]) for j, n in enumerate(TERMS)}).items():
            model = tl.fit_grouped(xx[train], y[train], c.game_of[train])
            errors[name] = np.abs(np.exp(tl.predict(model, xx[train], xx[test])) - c.left[test])
            if name != "base":
                coef[name] = float(model["beta"][-1])
        day = np.array([day_of[(key, g["endedAt"])] for g in c.games])[c.game_of[test]]
        out[key] = {"wins": len(c.games), "heldOutWins": n_test} | summary(errors, day, rng) | {"standardizedCoefficient": coef}
    return out


def timing_part(rows_by_key: dict[str, ev.Rows], terms: dict, day_of: dict, rng: np.random.Generator) -> dict:
    out = {}
    for key in st.KEYS:
        rows = rows_by_key.pop(key)
        test = ev.split_games(rows)
        games = np.unique(rows.game)
        per_game = np.array([(key, int(g)) in terms for g in games])
        has = per_game[np.searchsorted(games, rows.game)]
        valid = np.isfinite(rows.gap) & (rows.gap >= ev.MIN_GAP_MS) & (rows.gap <= ev.MAX_GAP_MS) & has
        tr, te = valid & ~test, valid & test
        y = np.log(np.where(valid, rows.gap, 1.0))
        tx, _ = ev.timing_features(rows, True)
        t = np.array([terms[(key, int(g))] for g in rows.game[valid]])
        errors, coef = {}, {}
        for name in ("base",) + TERMS:
            xx = tx[valid] if name == "base" else np.hstack([tx[valid], t[:, [TERMS.index(name)]]])
            beta = ev.fit_ridge(xx[tr[valid]], y[valid][tr[valid]])
            errors[name] = np.abs(np.exp(xx[te[valid]] @ beta) - rows.gap[te])
            if name != "base":
                coef[name] = float(beta[-1])
        day = np.array([day_of[(key, int(g))] for g in rows.game[te]])
        out[key] = {"games": {"train": int(len(np.unique(rows.game[tr]))), "heldOut": int(len(np.unique(rows.game[te])))}} \
            | summary(errors, day, rng) | {"coefficientPerUnitPace": coef}
        del rows
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("data_dir", type=pathlib.Path)
    parser.add_argument("out_json", type=pathlib.Path)
    args = parser.parse_args()
    history = json.loads((args.data_dir / "history.json").read_text())
    sessions = drift.session_table(history, json.loads((args.data_dir / "play-spans.json").read_text()))
    terms, pool_sizes = pace_terms(history, sessions)
    day_of = {(key, r["endedAt"]): drift.play_day(r) for key in st.KEYS for r in history[key] if "utcOffsetMin" in r}
    rng = np.random.default_rng(SEED)
    boards = [json.loads(line) for line in (args.data_dir / "solve-boards.jsonl").read_text().splitlines()]
    progress = [json.loads(line) for line in (args.data_dir / "solve-progress.jsonl").read_text().splitlines()]
    report = {"definitions": {"paceShrink": PACE_SHRINK, "formWindow": st.FORM_WINDOW,
                              "sessionBreakMinutes": drift.SESSION_BREAK_MS / 60000, "dayStartHour": drift.DAY_START_HOUR,
                              "timeLeftModel": TIME_LEFT_MODEL, "bootstrap": BOOTSTRAP, "seed": SEED},
              "gamesWithTerms": len(terms), "pacedWins": len(win_paces(history)),
              "nonEmptyPoolShare": {key: dict(zip(TERMS, np.mean([n > 0 for (k, _), n in pool_sizes.items() if k == key],
                                                                 axis=0).round(4).tolist())) for key in st.KEYS}}
    report["solveTime"] = solve_time_part(boards, history, terms, day_of, rng)
    report["timeLeft"] = time_left_part(progress, {b["endedAt"]: b for b in boards}, history, terms, day_of, rng)
    report["timing"] = timing_part(ev.load(args.data_dir), terms, day_of, rng)
    args.out_json.write_text(json.dumps(report, indent=1) + "\n")

    def show(label: str, res: dict) -> None:
        print(f"  {label}: {res['heldOutRows']} held-out rows over {res['heldOutDays']} days; base MAE {res['maeMs']['base']:.0f} ms")
        for name, ch in res["changes"].items():
            print(f"    {name:40s} {ch['maeChangeMs']:+8.1f} ms [{ch['ci95'][0]:+.1f}, {ch['ci95'][1]:+.1f}]")
    for key in st.KEYS:
        print(key)
        for split in ("holdout", "rollingOrigin"):
            show(f"solve time {split}", report["solveTime"][key][split])
        show("time left", report["timeLeft"][key])
        show("press gap", report["timing"][key])


if __name__ == "__main__":
    main()
