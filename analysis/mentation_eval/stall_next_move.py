"""Live next-move prediction partway into a long interval. Follows
reference/stall-motion-2026-12-15.md, which found that a counting move
played after a stall goes to left-behind work far more often, and that the
cursor keeps moving through stalls. The next-move model predicts each move
as of the previous move (its cursor dwell features stop there). A live
predictor that has seen no press for T seconds knows two more things: that
the move is stalled, and where the cursor has been since. This asks whether
each improves the prediction of the move.

Exploratory: the games are the 2026-12-11 extract, used by the earlier
next-move and stall studies; its held-out split is evaluate.py's (the
latest fifth of each size's games), already scored there.

- **Moves:** Intermediate and Expert Standard next-move rows (evaluate.py)
  whose played move is one of at least two candidates, with no button press
  (left or right) for more than T after the previous move took effect, the
  page unfocused for under AWAY_MS (1 s) of [prev, prev + T), and the cursor
  off the board for under AWAY_MS of it (each measured on its own, so up to
  just under 2 s of the two together). All of this is known at prev + T except that
  the played move is a candidate, which is known only afterwards. Every
  next-move evaluation scores only such moves; a live predictor would also
  face the others. Games recorded without a page state cannot show whether
  the page was focused, so build-stalls.js skips them; their moves are left
  out of the stalled-move models and the control, and counted (the base
  next-move fit, on all training rows, still includes them).
- **Prediction time:** prev + T; T = 2 s primary, 3 s secondary (the
  3 s held-out set is about a third the size).
- **What each model knows** (build-stall-cursor.js gives the cursor):
  - M0, as of the previous move: the next-move model's score (all of
    evaluate.py's logit features, fit on the size's training games), with
    one weight refit on stalled training moves so it is calibrated to them.
  - M1, the stall itself: M0 plus, per candidate, its deducible-since age
    band, its distance band from the previous move (next-move.js bands, the
    first of each as reference), whether it is a counting move, and whether
    it is a flag or a chord, each weight refit on stalled training moves.
    These are known at the previous move; only their weights change.
  - M2, the cursor during the stall: M1 plus, per candidate, log(1 +
    seconds the cursor spent over its 3x3 block in [prev, prev + T - 1 s))
    and in the last second, and the cursor's distance band from it at
    prev + T.
- **Fitting:** per size, so every model is fit on games that ended before
  that size's held-out games began (checked): the base score from
  evaluate.fit_logit on all training rows; M0's weight and M1's and M2's
  weights by conditional logit (evaluate.segment_softmax_loss, its L2) on
  that size's stalled training moves.
- **Intervals:** only where the held-out moves span at least MIN_DAYS play
  days; with fewer, the value is reported with its day count and no
  interval or verdict.

Primary tests, fixed before any run on these moves; each interval is
two-sided at PRIMARY_LEVEL (Bonferroni over two) from BOOTSTRAP play-day
resamples of held-out moves, seed SEED, sizes pooled, T = 2 s:
- **Q1 (reweighting on stalled moves):** held-out log-loss of the move
  played, M1 minus M0. Established if the interval lies below 0. It shows
  that reweighting these features on stalled moves helps predict stalled
  moves. The secondary control below probes whether the gain is
  particular to stalls rather than any refit of these features; it
  matches the number of moves, not their play days or candidates, so it
  cannot settle that.
- **Q2 (the cursor during the stall):** held-out log-loss, M2 minus M1.
  Established if the interval lies below 0.

The press can come just after prev + T, when the cursor may already be on
its way to the square, so Q2 mixes reading intent with seeing the aim.
Secondary (95%, no multiplicity control): Q2 by horizon (time from
prev + T to the press: under 0.5 s, 0.5 to 1.5 s, 1.5 s or more), which
shows how the gain changes with time to the press but cannot separate
intent from aim, since aiming can begin at any time; the control for Q1,
M1's features refit on an equal number of the size's training moves
without a stall (next press within 2 s, drawn with seed CONTROL_SEED) and
scored on the same held-out stalled moves; each contrast per size and at
3 s; held-out top-1 of each model; M0's log-loss before its refit and the
uniform-choice log-loss; the counts of moves left out by reason; and M2's
weights per size.

Usage (from analysis/mentation_eval, after build-steps.js, build-features.js,
and build-stall-cursor.js):
  .venv/bin/python stall_next_move.py data data/stall-next-move.json
"""
from __future__ import annotations

import argparse
import gzip
import json
import pathlib
import sys

import numpy as np
from scipy.optimize import minimize

import evaluate as ev

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "solve_time"))
sys.path.insert(0, str(HERE.parent / "state_drift"))
import drift as dr  # noqa: E402
import stalls as sl  # noqa: E402

KEYS = ("16x16/40@standard", "30x16/99@standard")
PREDICT_MS = (2000, 3000)  # build-stall-cursor.js PREDICT_MS
PRIMARY_MS = PREDICT_MS[0]
AWAY_MS = sl.AWAY_MS
# next-move.js NEXT_MOVE_DIST_BANDS and NEXT_MOVE_AGE_BANDS.
DIST_BANDS = ((0, 0), (1, 1), (2, 2), (3, 4), (5, 7), (8, 10_000))
AGE_BANDS = ((0, 0), (1, 1), (2, 3), (4, 9), (10, 10_000))
COUNTING = 0  # next-move.js NEXT_MOVE_LEVEL.counting
FLAG, CHORD = ev.KINDS.index("flag"), ev.KINDS.index("chord")
HORIZON_BANDS_MS = ((0.0, 500.0), (500.0, 1500.0), (1500.0, np.inf))
MODELS = ("M0", "M1", "M2")
MIN_DAYS = 10
NO_PAGE_STATE = "no initialPageState"  # build-stalls.js NO_PAGE_STATE
CONTROL_SEED = 20261219
SCORE_CHUNK = 500_000
BOOTSTRAP = sl.BOOTSTRAP
SEED = 20261218
PRIMARY_LEVEL = 1 - 0.05 / 2
SECONDARY_LEVEL = 0.95

STALL_NAMES = ([f"deducible for {lo}-{hi} moves" for lo, hi in AGE_BANDS[1:]]
               + [f"{lo}-{hi} cells from the previous move" for lo, hi in DIST_BANDS[1:]]
               + ["counting move", "flag", "chord"])
CURSOR_NAMES = (["log(1+cursor seconds around it before the last second)", "log(1+cursor seconds around it in the last second)"]
                + [f"cursor {lo}-{hi} cells from it now" for lo, hi in DIST_BANDS[1:]])


def band_onehot(values: np.ndarray, bands: tuple[tuple[int, int], ...]) -> np.ndarray:
    """One column per band after the first (the reference); raises for a value in no band."""
    idx = np.full(len(values), -1)
    for b, (lo, hi) in enumerate(bands):
        idx[(values >= lo) & (values <= hi)] = b
    if (idx < 0).any():
        raise ValueError(f"values outside every band: {np.unique(values[idx < 0])[:5]}")
    return (idx[:, None] == np.arange(1, len(bands))[None, :]).astype(np.float64)


def load_cursor(data_dir: pathlib.Path, rows: ev.Rows) -> tuple[dict[int, list], np.ndarray]:
    """build-stall-cursor.js's quiet entries for ``rows``, keyed by row
    position, and the games it skipped for lacking a page state; raises
    unless every other game's line matches its rows."""
    by_game: dict[int, dict] = {}
    with gzip.open(data_dir / "stall-cursor.jsonl.gz", "rt") as f:
        for line in f:
            g = json.loads(line)
            if g["key"] == rows.key:
                by_game[int(g["endedAt"])] = g
    pos = {(int(gm), int(k)): i for i, (gm, k) in enumerate(zip(rows.game, rows.k))}
    games, counts = np.unique(rows.game, return_counts=True)
    out, no_page_state = {}, []
    for gm, n in zip(games, counts):
        g = by_game.pop(int(gm))
        if g["status"] == NO_PAGE_STATE and g["rows"] == 0 and not g["quiet"]:
            no_page_state.append(int(gm))
            continue
        if g["status"] != "replayed" or g["rows"] != n:
            raise ValueError(f"{rows.key} {int(gm)}: stall-cursor has {g['rows']} rows ({g['status']}), steps {n}")
        for k, quiet_ms, cands, cuts in g["quiet"]:
            i = pos[(int(gm), int(k))]
            if not np.array_equal(rows.c_index[rows.offsets[i]:rows.offsets[i + 1]], cands):
                raise ValueError(f"{rows.key} {int(gm)} move {k}: candidates differ from the steps row")
            out[i] = [quiet_ms, {c[0]: c[1:] for c in cuts}]
    if any(g["status"] == "replayed" and g["rows"] > 0 for g in by_game.values()):
        raise ValueError(f"{rows.key}: stall-cursor has replayed games with rows that steps lacks")
    return out, np.array(no_page_state, dtype=np.int64)


def eligible(rows: ev.Rows, cursor: dict[int, list], t_ms: int) -> tuple[np.ndarray, dict[str, int]]:
    """Row positions eligible at prediction time ``t_ms``, and counts left out by reason."""
    n_cand = np.diff(rows.offsets)
    keep, left = [], {"not scorable": 0, "unfocused 1 s or more": 0, "off board 1 s or more": 0}
    for i in sorted(cursor):
        cut = cursor[i][1].get(t_ms)
        if cut is None:
            continue
        unfocused_ms, off_board_ms = cut[0], cut[1]
        if rows.target[i] < 0 or n_cand[i] < 2:
            left["not scorable"] += 1
        elif unfocused_ms >= AWAY_MS:
            left["unfocused 1 s or more"] += 1
        elif off_board_ms >= AWAY_MS:
            left["off board 1 s or more"] += 1
        else:
            keep.append(i)
    return np.array(keep, dtype=np.int64), left


def stall_design(rows: ev.Rows, base: np.ndarray, sel: np.ndarray) -> dict:
    """Candidate-level columns [base score, STALL_NAMES] for rows ``sel``,
    known at the previous move, with their slices."""
    _, _, _, dist, _ = ev.candidate_geometry(rows)
    starts, ends = rows.offsets[sel], rows.offsets[sel + 1]
    take = np.concatenate([np.arange(a, b) for a, b in zip(starts, ends)])
    stall = np.hstack([band_onehot(rows.c_age[take], AGE_BANDS), band_onehot(dist[take], DIST_BANDS),
                       (rows.c_level[take] == COUNTING)[:, None], (rows.c_kind[take] == FLAG)[:, None],
                       (rows.c_kind[take] == CHORD)[:, None]]).astype(np.float64)
    return {"x": np.hstack([base[take][:, None], stall]), "offsets": np.r_[0, np.cumsum(ends - starts)],
            "target": rows.target[sel], "rows": sel}


def design(rows: ev.Rows, base: np.ndarray, sel: np.ndarray, cursor: dict[int, list], t_ms: int) -> dict:
    """stall_design's columns followed by CURSOR_NAMES at prediction time ``t_ms``."""
    width = ev.WIDTHS[rows.key]
    d = stall_design(rows, base, sel)
    dwell, cur_dist = [], []
    for i in sel:
        _, _, x, y, ms = cursor[i][1][t_ms]
        dwell.append(np.log1p(np.asarray(ms, dtype=np.float64) / 1000.0))
        c = rows.c_index[rows.offsets[i]:rows.offsets[i + 1]]
        cur_dist.append(np.maximum(np.abs(c % width - np.floor(x)), np.abs(c // width - np.floor(y))))
    cur = np.hstack([np.vstack(dwell), band_onehot(np.concatenate(cur_dist), DIST_BANDS)])
    d["x"] = np.hstack([d["x"], cur])
    if d["x"].shape[1] != 1 + len(STALL_NAMES) + len(CURSOR_NAMES):
        raise RuntimeError("design columns do not match their names")
    return d


def check_chronology(rows: ev.Rows, train_sel: np.ndarray, test_sel: np.ndarray, what: str) -> None:
    """Raises unless every training game ended before every held-out game began."""
    if len(train_sel) and len(test_sel) and rows.game[train_sel].max() >= rows.start[test_sel].min():
        raise ValueError(f"{rows.key} {what}: a training game ended after a held-out game began")


def model_columns(name: str) -> np.ndarray:
    n_stall, n_cur = len(STALL_NAMES), len(CURSOR_NAMES)
    return {"M0": np.arange(1), "M1": np.arange(1 + n_stall), "M2": np.arange(1 + n_stall + n_cur)}[name]


def fit(d: dict, cols: np.ndarray) -> np.ndarray:
    x = d["x"][:, cols]
    offsets = d["offsets"]
    row_of = np.repeat(np.arange(len(offsets) - 1), np.diff(offsets))
    target_pos = offsets[:-1] + d["target"]
    res = minimize(ev.segment_softmax_loss, np.zeros(x.shape[1]), jac=True, method="L-BFGS-B",
                   args=(x, row_of, offsets, target_pos, x[target_pos].sum(axis=0)))
    if not res.success:
        raise RuntimeError(f"stall logit fit failed: {res.message}")
    return res.x


def score(d: dict, cols: np.ndarray, w: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Per row: log-loss of the move played (nats) and top-1 hit."""
    s = d["x"][:, cols] @ w
    loss, hit = [], []
    for r in range(len(d["offsets"]) - 1):
        seg = s[d["offsets"][r]:d["offsets"][r + 1]]
        m = seg.max()
        loss.append(m + np.log(np.exp(seg - m).sum()) - seg[d["target"][r]])
        hit.append(float(np.argmax(seg) == d["target"][r]))
    return np.array(loss), np.array(hit)


def contrast(days: np.ndarray, diff: np.ndarray, rng: np.random.Generator, level: float) -> dict:
    """Mean of ``diff`` with its play-day interval, or with no interval over fewer than MIN_DAYS days."""
    n_days = len(np.unique(days))
    out = {"value": float(diff.mean()), "moves": int(len(diff)), "days": n_days}
    if n_days < MIN_DAYS:
        return out
    return sl.ratio_ci(days, diff, np.ones(len(diff)), rng, level) | out


def evaluate_cut(per_key: dict, t_ms: int, rng: np.random.Generator) -> dict:
    """Per size, fit M0-M2 (and Q1's control) on its stalled training moves
    and score its held-out stalled moves; contrasts pooled over sizes."""
    out = {"weights": {}, "byKey": {}}
    pooled = {m: [] for m in MODELS} | {"hit": {m: [] for m in MODELS}, "days": [], "horizon": [], "raw": [], "uniform": [],
                                         "control": []}
    for key, k in per_key.items():
        weights = {m: fit(k["train"][t_ms], model_columns(m)) for m in MODELS}
        out["weights"][key] = {"M2": dict(zip(["next-move score", *STALL_NAMES, *CURSOR_NAMES], map(float, weights["M2"])))}
        w_control = fit(k["control"][t_ms], model_columns("M1"))
        d = k["test"][t_ms]
        res = {m: score(d, model_columns(m), weights[m]) for m in MODELS}
        control = score(d, model_columns("M1"), w_control)[0]
        raw = score(d, model_columns("M0"), np.ones(1))[0]
        uniform = np.log(np.diff(d["offsets"]).astype(np.float64))
        days = np.array([k["day"][int(k["rows"].game[i])] for i in d["rows"]], dtype=object)
        horizon = np.array([k["cursor"][i][0] - t_ms for i in d["rows"]], dtype=np.float64)
        out["byKey"][key] = {
            "moves": int(len(days)), "trainMoves": int(len(k["train"][t_ms]["target"])),
            "logLoss": {m: float(res[m][0].mean()) for m in MODELS} | {"M0 before refit": float(raw.mean()),
                                                                     "uniform": float(uniform.mean())},
            "top1": {m: float(100.0 * res[m][1].mean()) for m in MODELS},
            "Q1": contrast(days, res["M1"][0] - res["M0"][0], rng, SECONDARY_LEVEL),
            "Q2": contrast(days, res["M2"][0] - res["M1"][0], rng, SECONDARY_LEVEL),
            "Q1 control": {"M1 refit on moves without a stall - M0": contrast(days, control - res["M0"][0], rng, SECONDARY_LEVEL),
                           "M1 - M1 refit on moves without a stall": contrast(days, res["M1"][0] - control, rng, SECONDARY_LEVEL)}}
        for m in MODELS:
            pooled[m].append(res[m][0])
            pooled["hit"][m].append(res[m][1])
        pooled["days"].append(days)
        pooled["horizon"].append(horizon)
        pooled["raw"].append(raw)
        pooled["uniform"].append(uniform)
        pooled["control"].append(control)
    days = np.concatenate(pooled["days"])
    loss = {m: np.concatenate(pooled[m]) for m in MODELS}
    hit = {m: np.concatenate(pooled["hit"][m]) for m in MODELS}
    horizon = np.concatenate(pooled["horizon"])
    level = PRIMARY_LEVEL if t_ms == PRIMARY_MS else SECONDARY_LEVEL
    out["pooled"] = {
        "moves": int(len(days)),
        "logLoss": {m: float(loss[m].mean()) for m in MODELS} | {
            "M0 before refit": float(np.concatenate(pooled["raw"]).mean()),
            "uniform": float(np.concatenate(pooled["uniform"]).mean())},
        "top1": {m: float(100.0 * hit[m].mean()) for m in MODELS},
        "Q1": contrast(days, loss["M1"] - loss["M0"], rng, level),
        "Q2": contrast(days, loss["M2"] - loss["M1"], rng, level),
        "top1Change": {"M1 - M0": contrast(days, 100.0 * (hit["M1"] - hit["M0"]), rng, SECONDARY_LEVEL),
                       "M2 - M1": contrast(days, 100.0 * (hit["M2"] - hit["M1"]), rng, SECONDARY_LEVEL)},
        "Q1 control": {
            "M1 refit on moves without a stall - M0": contrast(days, np.concatenate(pooled["control"]) - loss["M0"], rng,
                                                               SECONDARY_LEVEL),
            "M1 - M1 refit on moves without a stall": contrast(days, loss["M1"] - np.concatenate(pooled["control"]), rng,
                                                               SECONDARY_LEVEL)}}
    out["byHorizon"] = []
    for lo, hi in HORIZON_BANDS_MS:
        b = (horizon >= lo) & (horizon < hi)
        row = {"horizonMs": [lo, None if np.isinf(hi) else hi], "moves": int(b.sum()),
               "top1": {m: float(100.0 * hit[m][b].mean()) for m in MODELS} if b.any() else {},
               "logLoss": {m: float(loss[m][b].mean()) for m in MODELS} if b.any() else {}}
        if b.any():
            row["Q2"] = contrast(days[b], loss["M2"][b] - loss["M1"][b], rng, SECONDARY_LEVEL)
        out["byHorizon"].append(row)
    return out


def prepare(data_dir: pathlib.Path, history: dict) -> tuple[dict, dict]:
    """Per size: base scores, eligible training and held-out designs per cut, play days."""
    records = {(key, int(r["endedAt"])): r for key in KEYS for r in history[key]}
    rows_by_key = ev.load(data_dir)
    per_key, left_out = {}, {}
    for key in KEYS:
        rows = rows_by_key.pop(key)
        x, _, _, row_of = ev.logit_features(rows)
        test = ev.split_games(rows)
        w = ev.fit_logit(rows, x, row_of, ~test)
        # Chunked so the float32 matrix is never copied whole to float64.
        base = np.concatenate([x[a:a + SCORE_CHUNK].astype(np.float64) @ w for a in range(0, len(x), SCORE_CHUNK)])
        del x
        cursor, no_page_state = load_cursor(data_dir, rows)
        entry = {"rows": rows, "cursor": cursor, "train": {}, "test": {}, "control": {}, "day": {}}
        skipped = np.isin(rows.game, no_page_state)
        left_out[key] = {"no page state": {"games": int(len(no_page_state)), "moves": int(skipped.sum()),
                                           "heldOutGames": int(len(np.unique(rows.game[skipped & test])))}}
        # Q1's control: scorable training moves whose next press came within the shortest cut.
        scorable = (rows.target >= 0) & (np.diff(rows.offsets) >= 2)
        unstalled = np.flatnonzero(scorable & ~test & ~skipped & ~np.isin(np.arange(len(rows.k)), list(cursor)))
        control_rng = np.random.default_rng([CONTROL_SEED, KEYS.index(key)])
        for t_ms in PREDICT_MS:
            sel, left = eligible(rows, cursor, t_ms)
            left_out[key][str(t_ms)] = left
            is_test = test[sel]
            check_chronology(rows, sel[~is_test], sel[is_test], f"{t_ms} ms")
            entry["train"][t_ms] = design(rows, base, sel[~is_test], cursor, t_ms)
            entry["test"][t_ms] = design(rows, base, sel[is_test], cursor, t_ms)
            control = np.sort(control_rng.choice(unstalled, size=int((~is_test).sum()), replace=False))
            check_chronology(rows, control, sel[is_test], f"{t_ms} ms control")
            entry["control"][t_ms] = stall_design(rows, base, control)
            for gm in np.unique(rows.game[sel[is_test]]):
                rec = records[(key, int(gm))]
                if "utcOffsetMin" not in rec:
                    raise ValueError(f"{key} {int(gm)}: a held-out game has no UTC offset")
                entry["day"][int(gm)] = dr.play_day(rec)
        per_key[key] = entry
    return per_key, left_out


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("data_dir", type=pathlib.Path)
    parser.add_argument("out_json", type=pathlib.Path)
    args = parser.parse_args()
    history = json.loads((args.data_dir / "history.json").read_text())
    per_key, left_out = prepare(args.data_dir, history)
    rng = np.random.default_rng(SEED)
    report = {"definitions": {"predictMs": list(PREDICT_MS), "primaryMs": PRIMARY_MS, "awayMs": AWAY_MS,
                              "stallFeatures": STALL_NAMES, "cursorFeatures": CURSOR_NAMES, "bootstrap": BOOTSTRAP,
                              "seed": SEED, "controlSeed": CONTROL_SEED, "primaryLevel": PRIMARY_LEVEL, "minDays": MIN_DAYS},
              "leftOut": left_out,
              "byCut": {str(t): evaluate_cut(per_key, t, rng) for t in PREDICT_MS}}
    args.out_json.write_text(json.dumps(report, indent=1) + "\n")
    p = report["byCut"][str(PRIMARY_MS)]["pooled"]
    for q in ("Q1", "Q2"):
        c = p[q]
        interval = f"[{c['ci'][0]:+.4f}, {c['ci'][1]:+.4f}] ({c['level']:.3f})" if "ci" in c else "no interval"
        print(f"{q}: {c['value']:+.4f} nats/move {interval}, {c['moves']} moves over {c['days']} play days")


if __name__ == "__main__":
    main()
