"""Internal-state structure, timescales, readability, and in-game aftershocks.

Builds on ``drift.py`` (which found day-level carryover in think time,
next-move top-1, flow speed, detour rate, and chunk length) to test four
questions about what a game-identical replay can tell about the player's
state, using only behavioral trace data (no self-reported state tags):

1. ``timescales``: separates immediate previous game in the same session
   (lag 1), earlier games in the same session (lag 2+, disjoint from lag 1),
   earlier sessions on the same play day (separated by >15 min idle break),
   and the previous play day, plus within-session lag decay (lags 1..20).
2. ``structure``: same-game and day-mean correlation matrices, PCA on core
   replay signals, and cross-measure carryover (earlier today's measure X
   predicting this game's measure Y, which has no mechanical same-game
   coupling).
3. ``readability``: within-game move autocorrelation (raw lags 1..20 so
   ``r(1) - r(10)`` isolates within-game waves without finite-sample demeaning
   bias), prefix-to-remainder split reliability inside one game (with a 1-move
   buffer gap), and how well the first K games predict the rest of a session
   or play day (single-feature move tempo vs out-of-fold multi-feature replay
   index).
4. ``afterEvents``: within-game difference-in-differences after onset events
   (long stall >3 s, survived guess, detour, no-op click) on moves +1, +2,
   and +3..5 relative to matched clean-pre non-event controls in the same game
   (excluding the final 5 moves of losses, plus wins-only sensitivity).

Cross-fitting splits whole play days into ``CROSS_FOLDS`` contiguous blocks so
no game from the same play day ever appears in its own training fold.
``move tempo`` uses ``evaluate.timing_features(rows, True)`` without
``log previous gap`` and ``no previous gap`` so move-to-move and day-level
slowness is not partly regressed out by the preceding move's gap.

Usage: .venv/bin/python internal_state.py DATA_DIR OUT_JSON
"""

from __future__ import annotations

import argparse
import json
import pathlib
import sys
from datetime import timedelta

import numpy as np

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "solve_time"))
sys.path.insert(0, str(HERE.parent / "mentation_eval"))
sys.path.insert(0, str(HERE))
import drift as dr  # noqa: E402
import evaluate as ev  # noqa: E402
import solve_time as st  # noqa: E402

KEYS = st.KEYS
CROSS_FOLDS = 5
BOOTSTRAP = 2000
SEED = 20261213
MIN_SCORED_MOVES = 10
MIN_EARLIER_SESSION = 3
MIN_EARLIER_SESSION_LAG2 = 2
MIN_EARLIER_DAY_SESSION = 3
MIN_EARLIER_TODAY = 3
MIN_DAY_GAMES_PCA = 5
SPLIT_PREFIXES = (5, 10, 15, 25)
SPLIT_BUFFER = 1
SPLIT_MIN_REMAINDER = 10
MOVE_LAGS = (1, 2, 3, 5, 10, 20)
MOVE_AUTOCORR_MIN_LEN = 25
MOVE_AUTOCORR_LONG_LEN = 40
SESSION_LAG_BANDS = (("1", 1, 1), ("2", 2, 2), ("3", 3, 3), ("4-5", 4, 5), ("6-10", 6, 10), ("11-20", 11, 20))
PREFIX_GAME_COUNTS = (1, 2, 3, 5)
MIN_REST_SESSION = 3
MIN_REST_DAY = 5
STALL_TRIGGER_MS = st.STALL_GAP_MS
EVENT_PRE_WINDOW = 5
EVENT_POST_OFFSETS = (("1", (1,)), ("2", (2,)), ("3-5", (3, 4, 5)))
LOSS_TAIL_EXCLUDE = dr.LEAD_IN_MOVES
PREV_GAP_FEATURES = ("log previous gap", "no previous gap")
RIDGE_ALPHAS = (0.1, 1.0, 3.0, 10.0, 30.0, 100.0)

TIMESCALE_OUTCOMES = (
    "move tempo",
    "think time",
    "tempo spread",
    "move surprise",
    "next-move top-1",
    "detour share",
    "flow speed",
    "chunk length",
    "no-op share",
    "loss",
)

CORE_REPLAY_FEATURES = (
    "move tempo",
    "tempo spread",
    "move surprise",
    "detour share",
    "no-op share",
)

CROSS_OUTCOMES = (
    "move tempo",
    "tempo spread",
    "move surprise",
    "next-move top-1",
    "detour share",
    "flow speed",
    "chunk length",
    "loss",
)


def contiguous_day_folds(days: list[str], n_folds: int = CROSS_FOLDS) -> dict[str, int]:
    """Assign sorted unique play days into n_folds contiguous chronological blocks."""
    uniq = sorted(set(days))
    if len(uniq) < n_folds:
        raise ValueError(f"need at least {n_folds} unique days for {n_folds} folds, got {len(uniq)}")
    return {d: (i * n_folds) // len(uniq) for i, d in enumerate(uniq)}


def safe_corr(a: np.ndarray, b: np.ndarray) -> float:
    if len(a) < 3:
        return float("nan")
    sa, sb = float(np.std(a)), float(np.std(b))
    if sa == 0.0 or sb == 0.0:
        return float("nan")
    return float(np.corrcoef(a, b)[0, 1])


def _cluster_sums(cl: np.ndarray, x: np.ndarray, y: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Per-cluster sufficient statistics for exact Pearson r under cluster resampling."""
    uniq, inv = np.unique(cl, return_inverse=True)
    m = len(uniq)
    n_c = np.bincount(inv, minlength=m).astype(np.float64)
    sx = np.bincount(inv, weights=x, minlength=m)
    sy = np.bincount(inv, weights=y, minlength=m)
    sxx = np.bincount(inv, weights=x * x, minlength=m)
    syy = np.bincount(inv, weights=y * y, minlength=m)
    sxy = np.bincount(inv, weights=x * y, minlength=m)
    return uniq, n_c, sx, sy, sxx, syy, sxy


def _corr_from_sums(n: np.ndarray, sx: np.ndarray, sy: np.ndarray,
                    sxx: np.ndarray, syy: np.ndarray, sxy: np.ndarray) -> np.ndarray:
    vx = np.maximum(n * sxx - sx * sx, 0.0)
    vy = np.maximum(n * syy - sy * sy, 0.0)
    den = np.sqrt(vx * vy)
    out = np.full_like(den, np.nan, dtype=np.float64)
    ok = (n >= 3.0) & (den > 0.0)
    out[ok] = (n[ok] * sxy[ok] - sx[ok] * sy[ok]) / den[ok]
    return out


def cluster_corr_ci(clusters: list[str] | list[int], x: np.ndarray, y: np.ndarray,
                    rng: np.random.Generator, n_boot: int = BOOTSTRAP) -> dict:
    """Pearson r with 95% cluster-bootstrap interval (play days or games)."""
    n = len(x)
    if n < 3:
        return {"n": int(n), "clusters": 0, "r": None, "ci95": None}
    r = safe_corr(x, y)
    uniq, n_c, sx, sy, sxx, syy, sxy = _cluster_sums(np.asarray(clusters), x, y)
    m = len(uniq)
    weights = rng.multinomial(m, np.full(m, 1.0 / m), size=n_boot).astype(np.float64)
    draws = _corr_from_sums(weights @ n_c, weights @ sx, weights @ sy,
                            weights @ sxx, weights @ syy, weights @ sxy)
    finite = draws[np.isfinite(draws)]
    ci = [float(v) for v in np.quantile(finite, [0.025, 0.975])] if len(finite) > 0 else None
    return {"n": int(n), "clusters": int(m), "r": float(r) if np.isfinite(r) else None, "ci95": ci}


def cluster_diff_corr_ci(clusters: list[str], target: np.ndarray, ref_a: np.ndarray, ref_b: np.ndarray,
                         rng: np.random.Generator, n_boot: int = BOOTSTRAP) -> dict:
    """Paired cluster-bootstrap for r(target, ref_a), r(target, ref_b), and their difference."""
    n = len(target)
    if n < 3:
        return {"n": int(n), "clusters": 0, "a": None, "b": None, "diff": None}
    ra, rb = safe_corr(target, ref_a), safe_corr(target, ref_b)
    cl = np.asarray(clusters)
    uniq, n_c, st_, sa, stt, saa, sta = _cluster_sums(cl, target, ref_a)
    _, _, _, sb, _, sbb, stb = _cluster_sums(cl, target, ref_b)
    m = len(uniq)
    weights = rng.multinomial(m, np.full(m, 1.0 / m), size=n_boot).astype(np.float64)
    wn = weights @ n_c
    wt, wtt = weights @ st_, weights @ stt
    da = _corr_from_sums(wn, wt, weights @ sa, wtt, weights @ saa, weights @ sta)
    db = _corr_from_sums(wn, wt, weights @ sb, wtt, weights @ sbb, weights @ stb)
    dd = da - db
    out = {"n": int(n), "clusters": int(m)}
    for arr, name, est in ((da, "a", ra), (db, "b", rb), (dd, "diff", ra - rb)):
        fin = arr[np.isfinite(arr)]
        out[name] = {
            "r": float(est) if np.isfinite(est) else None,
            "ci95": [float(v) for v in np.quantile(fin, [0.025, 0.975])] if len(fin) > 0 else None,
        }
    return out


def mean_ci(values: np.ndarray, rng: np.random.Generator, scale_fn=None, n_boot: int = BOOTSTRAP) -> dict:
    """Mean across independent units (games) with 95% bootstrap CI."""
    fin = values[np.isfinite(values)]
    if len(fin) == 0:
        return {"n": 0, "estimate": None, "ci95": None}
    fn = (lambda v: v) if scale_fn is None else scale_fn
    draws = np.array([fin[rng.integers(0, len(fin), len(fin))].mean() for _ in range(n_boot)], dtype=np.float64)
    lo, hi = np.quantile(draws, [0.025, 0.975])
    return {"n": int(len(fin)), "estimate": float(fn(float(fin.mean()))),
            "ci95": [float(fn(float(lo))), float(fn(float(hi)))]}


def size_center(games: list[dict], outcome: str) -> dict[int, float]:
    """Return index -> size-centered value for every game carrying outcome."""
    by_key: dict[str, list[tuple[int, float]]] = {}
    for idx, g in enumerate(games):
        if outcome in g["y"]:
            by_key.setdefault(g["key"], []).append((idx, float(g["y"][outcome])))
    out: dict[int, float] = {}
    for items in by_key.values():
        mean = float(np.mean([v for _, v in items]))
        for idx, v in items:
            out[idx] = v - mean
    return out


def board_residuals_by_day_fold(boards: list[dict], day_of_game: dict[int, str],
                                day_fold: dict[str, int]) -> dict[int, float]:
    """Cross-fitted log flow-time residual using whole play-day folds."""
    eligible = sorted((b for b in boards if b["endedAt"] in day_of_game), key=lambda b: b["endedAt"])
    ended = np.array([b["endedAt"] for b in eligible], dtype=np.int64)
    folds = np.array([day_fold[day_of_game[int(e)]] for e in ended], dtype=np.int32)
    solve_ms = np.array([b["timeMs"] for b in eligible], dtype=np.float64)
    stall_ms = np.array([sum(g for g in b["longPressGapsMs"] if g > st.STALL_GAP_MS) for b in eligible],
                        dtype=np.float64)
    feats = [st.board_features(b) for b in eligible]
    x = np.array([[v for _, _, v in f] for f in feats], dtype=np.float64)
    y = np.log(solve_ms - stall_ms)
    resid = np.full(len(y), np.nan, dtype=np.float64)
    for k in range(CROSS_FOLDS):
        tr, te = folds != k, folds == k
        if not tr.any() or not te.any():
            continue
        model = st.fit_model(x[tr], y[tr])
        _, xs_te = st.standardize(x[tr], x[te])
        resid[te] = y[te] - (model["intercept"] + xs_te @ model["beta"])
    return {int(e): float(r) for e, r in zip(ended, resid) if np.isfinite(r)}


def timing_features_without_prev_gap(rows: ev.Rows) -> tuple[np.ndarray, np.ndarray]:
    """Return (tx_full, tx_move_only) where tx_move_only drops PREV_GAP_FEATURES."""
    tx_full, names = ev.timing_features(rows, True)
    drop = [i for i, n in enumerate(names) if n in PREV_GAP_FEATURES]
    if len(drop) != len(PREV_GAP_FEATURES):
        found = [names[i] for i in drop]
        raise ValueError(f"expected {PREV_GAP_FEATURES} in timing_features, found {found}")
    keep = [i for i in range(len(names)) if i not in drop]
    return tx_full, tx_full[:, keep]


def move_models_by_day_fold(rows: ev.Rows, day_of_game: dict[int, str],
                            day_fold: dict[str, int]) -> tuple[dict[int, dict], dict[str, np.ndarray]]:
    """Cross-fitted per-move and per-game signals using whole play-day folds."""
    n = len(rows.k)
    fold = np.array([day_fold[day_of_game[int(g)]] if int(g) in day_of_game else -1 for g in rows.game],
                    dtype=np.int32)
    has_day = fold >= 0

    x, _, _, row_of = ev.logit_features(rows)
    top1 = np.full(n, np.nan, dtype=np.float64)
    surprise = np.full(n, np.nan, dtype=np.float64)
    for k in range(CROSS_FOLDS):
        tr = has_day & (fold != k)
        te_sel = np.flatnonzero(has_day & (fold == k) & (rows.target >= 0))
        if not tr.any() or len(te_sel) == 0:
            continue
        w = ev.fit_logit(rows, x, row_of, tr)
        a, b = rows.offsets[te_sel], rows.offsets[te_sel + 1]
        take = np.concatenate([np.arange(i, j) for i, j in zip(a, b)])
        scores = np.zeros(len(rows.c_index), dtype=np.float64)
        scores[take] = x[take].astype(np.float64) @ w
        top1[te_sel] = (ev.rank_of_target(scores, rows, te_sel) == 1).astype(np.float64)
        for r in te_sel:
            lo, hi = int(rows.offsets[r]), int(rows.offsets[r + 1])
            if hi - lo >= 2:
                sc = scores[lo:hi]
                m = float(np.max(sc))
                lse = m + float(np.log(np.sum(np.exp(sc - m))))
                surprise[r] = lse - float(sc[int(rows.target[r])])
    del x

    valid_gap = has_day & np.isfinite(rows.gap) & (rows.gap >= ev.MIN_GAP_MS) & (rows.gap <= ev.MAX_GAP_MS)
    tx_full, tx_move = timing_features_without_prev_gap(rows)
    think = np.full(n, np.nan, dtype=np.float64)
    tempo = np.full(n, np.nan, dtype=np.float64)
    log_gap = np.where(valid_gap, np.log(np.where(valid_gap, rows.gap, 1.0)), np.nan)
    for k in range(CROSS_FOLDS):
        tr = valid_gap & (fold != k)
        te = valid_gap & (fold == k)
        if not tr.any() or not te.any():
            continue
        beta_full = ev.fit_ridge(tx_full[tr], log_gap[tr])
        think[te] = log_gap[te] - tx_full[te] @ beta_full
        beta_move = ev.fit_ridge(tx_move[tr], log_gap[tr])
        tempo[te] = log_gap[te] - tx_move[te] @ beta_move

    detour = (rows.regime == ev.REGIMES.index("detour")).astype(np.float64)
    noop = (rows.noops > 0).astype(np.float64)
    stall = (np.isfinite(rows.gap) & (rows.gap > STALL_TRIGGER_MS)).astype(bool)
    guess_tier = ev.TIERS.index("guess")
    unproven_guess = (rows.target < 0) & (rows.tier == guess_tier)

    per_game: dict[int, dict] = {}
    bounds = np.flatnonzero(np.r_[True, rows.game[1:] != rows.game[:-1], True])
    for lo, hi in zip(bounds[:-1], bounds[1:]):
        g = int(rows.game[lo])
        if g not in day_of_game:
            continue
        entry: dict[str, float] = {}
        t_vals = tempo[lo:hi]
        th_vals = think[lo:hi]
        h_vals = top1[lo:hi]
        s_vals = surprise[lo:hi]
        fin_t = t_vals[np.isfinite(t_vals)]
        fin_th = th_vals[np.isfinite(th_vals)]
        fin_h = h_vals[np.isfinite(h_vals)]
        fin_s = s_vals[np.isfinite(s_vals)]
        if len(fin_t) >= MIN_SCORED_MOVES:
            entry["move tempo"] = float(np.mean(fin_t))
            q25, q75 = np.quantile(fin_t, [0.25, 0.75])
            entry["tempo spread"] = float(q75 - q25)
        if len(fin_th) >= MIN_SCORED_MOVES:
            entry["think time"] = float(np.mean(fin_th))
        if len(fin_h) >= MIN_SCORED_MOVES:
            entry["next-move top-1"] = float(np.mean(fin_h))
        if len(fin_s) >= MIN_SCORED_MOVES:
            entry["move surprise"] = float(np.mean(fin_s))
        if hi - lo >= MIN_SCORED_MOVES:
            entry["detour share"] = float(np.mean(detour[lo:hi]))
        per_game[g] = entry

    per_move = {
        "game": rows.game,
        "has_day": has_day,
        "move_tempo": tempo,
        "think_time": think,
        "top1": top1,
        "surprise": surprise,
        "detour": detour,
        "noop": noop,
        "stall": stall,
        "survived_guess": unproven_guess,
    }
    return per_game, per_move


def build_game_table(data_dir: pathlib.Path) -> tuple[list[dict], dict[str, dict[str, np.ndarray]], dict[tuple[str, int], str], dict[str, int]]:
    history = json.loads((data_dir / "history.json").read_text())
    sessions = dr.session_table(history, json.loads((data_dir / "play-spans.json").read_text()))

    day_of: dict[tuple[str, int], str] = {}
    outcome_of: dict[tuple[str, int], str] = {}
    for key in KEYS:
        for r in history[key]:
            outcome_of[(key, int(r["endedAt"]))] = r["outcome"]
            if "utcOffsetMin" not in r:
                continue
            start = dr.local_start(r)
            day_of[(key, int(r["endedAt"]))] = (start - timedelta(hours=dr.DAY_START_HOUR)).date().isoformat()

    day_fold = contiguous_day_folds(list(day_of.values()))

    boards: dict[str, list[dict]] = {k: [] for k in KEYS}
    for line in (data_dir / "solve-boards.jsonl").read_text().splitlines():
        b = json.loads(line)
        boards[b["key"]].append(b)
    style = {}
    for line in (data_dir / "style-wins.jsonl").read_text().splitlines():
        s = json.loads(line)
        style[(s["key"], int(s["endedAt"]))] = s

    per_win = {}
    for k in KEYS:
        k_day = {ended: d for (key, ended), d in day_of.items() if key == k}
        per_win[k] = board_residuals_by_day_fold(boards[k], k_day, day_fold)

    rows_by_key = ev.load(data_dir)
    per_move_game, moves = {}, {}
    for k in KEYS:
        k_day = {ended: d for (key, ended), d in day_of.items() if key == k}
        per_move_game[k], moves[k] = move_models_by_day_fold(rows_by_key[k], k_day, day_fold)
        del rows_by_key[k]

    games: list[dict] = []
    for key in KEYS:
        for r in history[key]:
            ended = int(r["endedAt"])
            if (key, ended) not in day_of:
                continue
            s = sessions[(key, ended)]
            clicks = r["boardChangingClicks"] + r["noOpClicks"]
            y: dict[str, float] = {"loss": float(r["outcome"] == "loss")}
            if clicks > 0:
                y["no-op share"] = float(r["noOpClicks"] / clicks)
            if r["outcome"] == "win" and ended in per_win[key]:
                y["flow speed"] = per_win[key][ended]
                sw = style[(key, ended)]
                if sw["chunkCount"] > 0:
                    y["chunk length"] = float(sw["chunkMoves"] / sw["chunkCount"])
            if ended in per_move_game[key]:
                y.update(per_move_game[key][ended])
            games.append({
                "key": key,
                "endedAt": ended,
                "outcome": r["outcome"],
                "day": day_of[(key, ended)],
                "dayFold": day_fold[day_of[(key, ended)]],
                "session": int(s["session"]),
                "sessionIndex": int(s["index"]),
                "y": y,
            })
    games.sort(key=lambda g: (g["endedAt"], g["key"]))
    return games, moves, outcome_of, day_fold


def compute_timescales(games: list[dict], rng: np.random.Generator) -> dict:
    """Compare lag-1 same-session, lag-2+ same-session, earlier session same day, and previous play day."""
    out: dict[str, dict] = {}
    for outcome in TIMESCALE_OUTCOMES:
        centered = size_center(games, outcome)
        by_day_all: dict[str, list[float]] = {}
        for idx, val in centered.items():
            by_day_all.setdefault(games[idx]["day"], []).append(val)
        day_order = list(dict.fromkeys(g["day"] for g in games))
        prev_day_mean: dict[str, float] = {}
        last_good_day = None
        for d in day_order:
            if last_good_day is not None:
                prev_day_mean[d] = float(np.mean(by_day_all[last_good_day]))
            if len(by_day_all.get(d, ())) >= MIN_EARLIER_TODAY:
                last_good_day = d

        lag1_d, lag1_x, lag1_y = [], [], []
        lag2_d, lag2_x, lag2_y = [], [], []
        sess_all_d, sess_all_x, sess_all_y = [], [], []
        other_sess_d, other_sess_x, other_sess_y = [], [], []
        prev_d, prev_x, prev_y = [], [], []
        matched_d, matched_y, matched_sess, matched_break, matched_prev = [], [], [], [], []

        # Track strictly earlier finished games per session and per (day, session).
        sess_seen: dict[int, list[tuple[int, float]]] = {}
        day_sessions_seen: dict[str, dict[int, list[float]]] = {}

        for idx, g in enumerate(games):
            if idx not in centered:
                continue
            val = centered[idx]
            d = g["day"]
            sid = g["session"]
            sidx = g["sessionIndex"]
            prev_in_sess = sess_seen.get(sid, [])

            # Lag 1: literally the immediately preceding finished game in the session.
            if prev_in_sess and sidx - prev_in_sess[-1][0] == 1:
                lag1_d.append(d)
                lag1_x.append(prev_in_sess[-1][1])
                lag1_y.append(val)

            # Lag 2+ in same session (disjoint from lag 1): games with sessionIndex <= sidx - 2.
            older_sess = [v for pi, v in prev_in_sess if sidx - pi >= 2]
            if len(older_sess) >= MIN_EARLIER_SESSION_LAG2:
                lag2_d.append(d)
                lag2_x.append(float(np.mean(older_sess)))
                lag2_y.append(val)

            sess_mean = None
            if len(prev_in_sess) >= MIN_EARLIER_SESSION:
                sess_mean = float(np.mean([v for _, v in prev_in_sess]))
                sess_all_d.append(d)
                sess_all_x.append(sess_mean)
                sess_all_y.append(val)

            # Earlier sessions on the same play day (strictly earlier session start & endedAt).
            earlier_sess_vals = [
                v for other_sid, vals in day_sessions_seen.get(d, {}).items()
                if other_sid < sid
                for v in vals
            ]
            break_mean = None
            if len(earlier_sess_vals) >= MIN_EARLIER_DAY_SESSION:
                break_mean = float(np.mean(earlier_sess_vals))
                other_sess_d.append(d)
                other_sess_x.append(break_mean)
                other_sess_y.append(val)

            p_mean = prev_day_mean.get(d)
            if p_mean is not None:
                prev_d.append(d)
                prev_x.append(p_mean)
                prev_y.append(val)

            if sess_mean is not None and break_mean is not None and p_mean is not None:
                matched_d.append(d)
                matched_y.append(val)
                matched_sess.append(sess_mean)
                matched_break.append(break_mean)
                matched_prev.append(p_mean)

            sess_seen.setdefault(sid, []).append((sidx, val))
            day_sessions_seen.setdefault(d, {}).setdefault(sid, []).append(val)

        entry = {
            "lag1SameSession": cluster_corr_ci(lag1_d, np.array(lag1_x), np.array(lag1_y), rng),
            "earlierSameSessionLag2Plus": cluster_corr_ci(lag2_d, np.array(lag2_x), np.array(lag2_y), rng),
            "earlierSameSessionAll": cluster_corr_ci(sess_all_d, np.array(sess_all_x), np.array(sess_all_y), rng),
            "earlierSessionSameDay": cluster_corr_ci(other_sess_d, np.array(other_sess_x), np.array(other_sess_y), rng),
            "previousPlayDay": cluster_corr_ci(prev_d, np.array(prev_x), np.array(prev_y), rng),
            "matchedSessionVsBreak": cluster_diff_corr_ci(
                matched_d, np.array(matched_y), np.array(matched_sess), np.array(matched_break), rng
            ),
            "matchedBreakVsPrevDay": cluster_diff_corr_ci(
                matched_d, np.array(matched_y), np.array(matched_break), np.array(matched_prev), rng
            ),
        }

        # Within-session lag decay across SESSION_LAG_BANDS.
        lag_decay: dict[str, dict] = {}
        sess_groups: dict[int, list[tuple[str, int, float]]] = {}
        for idx, val in centered.items():
            g = games[idx]
            sess_groups.setdefault(g["session"], []).append((g["day"], g["sessionIndex"], val))
        for label, lo, hi in SESSION_LAG_BANDS:
            ld, lx, ly = [], [], []
            for items in sess_groups.values():
                for j in range(len(items)):
                    dj, sj, vj = items[j]
                    for i in range(j - 1, -1, -1):
                        gap = sj - items[i][1]
                        if gap > hi:
                            break
                        if lo <= gap <= hi:
                            ld.append(dj)
                            lx.append(items[i][2])
                            ly.append(vj)
            lag_decay[label] = cluster_corr_ci(ld, np.array(lx), np.array(ly), rng)
        entry["sessionLagDecay"] = lag_decay
        out[outcome] = entry
    return out


def pca_summary(mat: np.ndarray, names: tuple[str, ...]) -> dict:
    """Standardized PCA variance share and first two component loadings."""
    means = mat.mean(axis=0)
    stds = mat.std(axis=0)
    if np.any(stds == 0.0):
        raise ValueError("zero-variance column in PCA input")
    z = (mat - means) / stds
    cov = np.cov(z, rowvar=False)
    eigvals, eigvecs = np.linalg.eigh(cov)
    order = np.argsort(eigvals)[::-1]
    eigvals = eigvals[order]
    eigvecs = eigvecs[:, order]
    # Orient PC1 so move tempo (index 0) loads positively for stable readability.
    if eigvecs[0, 0] < 0:
        eigvecs[:, 0] = -eigvecs[:, 0]
    shares = eigvals / np.sum(eigvals)
    return {
        "n": int(len(mat)),
        "varianceShare": [float(v) for v in shares],
        "pc1Loadings": {name: float(eigvecs[i, 0]) for i, name in enumerate(names)},
        "pc2Loadings": {name: float(eigvecs[i, 1]) for i, name in enumerate(names)},
    }


def compute_structure(games: list[dict], rng: np.random.Generator) -> dict:
    """Same-game & day-mean correlations, PCA, and cross-measure carryover."""
    centered = {o: size_center(games, o) for o in TIMESCALE_OUTCOMES}

    same_game_corr: dict[str, dict[str, dict]] = {}
    for a in CROSS_OUTCOMES:
        same_game_corr[a] = {}
        for b in CROSS_OUTCOMES:
            shared = sorted(set(centered[a]).intersection(centered[b]))
            xa = np.array([centered[a][i] for i in shared], dtype=np.float64)
            xb = np.array([centered[b][i] for i in shared], dtype=np.float64)
            same_game_corr[a][b] = {"n": len(shared), "r": float(safe_corr(xa, xb)) if len(shared) >= 3 else None}

    # Day means across days with >= MIN_DAY_GAMES_PCA games having all core replay features.
    complete_core = [i for i in range(len(games)) if all(i in centered[f] for f in CORE_REPLAY_FEATURES)]
    game_mat = np.array([[centered[f][i] for f in CORE_REPLAY_FEATURES] for i in complete_core], dtype=np.float64)
    day_buckets: dict[str, list[int]] = {}
    for i in complete_core:
        day_buckets.setdefault(games[i]["day"], []).append(i)
    qual_days = sorted(d for d, idxs in day_buckets.items() if len(idxs) >= MIN_DAY_GAMES_PCA)
    day_mat = np.array(
        [[float(np.mean([centered[f][i] for i in day_buckets[d]])) for f in CORE_REPLAY_FEATURES] for d in qual_days],
        dtype=np.float64,
    )
    day_mean_corr: dict[str, dict[str, dict]] = {}
    for i, a in enumerate(CORE_REPLAY_FEATURES):
        day_mean_corr[a] = {}
        for j, b in enumerate(CORE_REPLAY_FEATURES):
            if i == j:
                day_mean_corr[a][b] = {"days": len(qual_days), "r": 1.0, "ci95": [1.0, 1.0]}
            else:
                res = cluster_corr_ci(qual_days, day_mat[:, i], day_mat[:, j], rng)
                day_mean_corr[a][b] = {"days": res["clusters"], "r": res["r"], "ci95": res["ci95"]}

    # Cross-measure carryover: earlier today(X) -> this game(Y) vs previous day(X) -> this game(Y).
    day_order = list(dict.fromkeys(g["day"] for g in games))
    prev_day_x: dict[str, dict[str, float]] = {}
    for x_name in CROSS_OUTCOMES:
        by_day: dict[str, list[float]] = {}
        for idx, val in centered[x_name].items():
            by_day.setdefault(games[idx]["day"], []).append(val)
        pmap: dict[str, float] = {}
        last_good = None
        for d in day_order:
            if last_good is not None:
                pmap[d] = float(np.mean(by_day[last_good]))
            if len(by_day.get(d, ())) >= MIN_EARLIER_TODAY:
                last_good = d
        prev_day_x[x_name] = pmap

    # Precompute earlier-today running mean of X before each game index.
    earlier_today_x: dict[str, dict[int, float]] = {}
    for x_name in CROSS_OUTCOMES:
        emap: dict[int, float] = {}
        cur_day = None
        seen: list[float] = []
        for idx, g in enumerate(games):
            if g["day"] != cur_day:
                cur_day = g["day"]
                seen = []
            if len(seen) >= MIN_EARLIER_TODAY:
                emap[idx] = float(np.mean(seen))
            if idx in centered[x_name]:
                seen.append(centered[x_name][idx])
        earlier_today_x[x_name] = emap

    cross_carryover: dict[str, dict[str, dict]] = {}
    for x_name in CROSS_OUTCOMES:
        cross_carryover[x_name] = {}
        for y_name in CROSS_OUTCOMES:
            ds, ys, tx, px = [], [], [], []
            for idx, y_val in centered[y_name].items():
                d = games[idx]["day"]
                if idx in earlier_today_x[x_name] and d in prev_day_x[x_name]:
                    ds.append(d)
                    ys.append(y_val)
                    tx.append(earlier_today_x[x_name][idx])
                    px.append(prev_day_x[x_name][d])
            cross_carryover[x_name][y_name] = cluster_diff_corr_ci(
                ds, np.array(ys), np.array(tx), np.array(px), rng
            )

    return {
        "sameGameCorr": same_game_corr,
        "dayMeanCorr": day_mean_corr,
        "gamePca": pca_summary(game_mat, CORE_REPLAY_FEATURES),
        "dayMeanPca": pca_summary(day_mat, CORE_REPLAY_FEATURES),
        "crossCarryover": cross_carryover,
    }


def move_autocorrelation(moves: dict[str, dict[str, np.ndarray]], outcome_of: dict[tuple[str, int], str],
                         rng: np.random.Generator) -> dict:
    """Raw move-to-move autocorrelation at MOVE_LAGS and lag-1 minus lag-10 excess."""
    measures = ("move_tempo", "think_time", "surprise")
    out: dict[str, dict] = {}
    for scope, wins_only, min_len in (
        ("allGamesMin25", False, MOVE_AUTOCORR_MIN_LEN),
        ("winsOnlyMin40", True, MOVE_AUTOCORR_LONG_LEN),
    ):
        scope_res: dict[str, dict] = {}
        for m_name in measures:
            lag_pairs: dict[int, tuple[list[int], list[float], list[float]]] = {
                lag: ([], [], []) for lag in MOVE_LAGS
            }
            for key in KEYS:
                m = moves[key]
                game = m["game"]
                has_day = m["has_day"]
                vals = m[m_name]
                bounds = np.flatnonzero(np.r_[True, game[1:] != game[:-1], True])
                for lo, hi in zip(bounds[:-1], bounds[1:]):
                    if not has_day[lo]:
                        continue
                    g_id = int(game[lo])
                    g_key = f"{key}:{g_id}"
                    outcome = outcome_of[(key, g_id)]
                    if wins_only and outcome != "win":
                        continue
                    end = hi - LOSS_TAIL_EXCLUDE if outcome == "loss" else hi
                    if end - lo < min_len:
                        continue
                    seg = vals[lo:end]
                    for lag in MOVE_LAGS:
                        if len(seg) <= lag:
                            continue
                        a, b = seg[:-lag], seg[lag:]
                        ok = np.isfinite(a) & np.isfinite(b)
                        if not ok.any():
                            continue
                        g_list, x_list, y_list = lag_pairs[lag]
                        cnt = int(ok.sum())
                        g_list.extend([g_key] * cnt)
                        x_list.extend(a[ok].tolist())
                        y_list.extend(b[ok].tolist())

            res_lags = {}
            for lag in MOVE_LAGS:
                gl, xl, yl = lag_pairs[lag]
                res_lags[str(lag)] = cluster_corr_ci(gl, np.array(xl), np.array(yl), rng)

            # Paired game-bootstrap of r(lag 1) - r(lag 10) via cluster sufficient statistics.
            g1, x1, y1 = lag_pairs[1]
            g10, x10, y10 = lag_pairs[10]
            g1_arr, x1_arr, y1_arr = np.asarray(g1), np.asarray(x1), np.asarray(y1)
            g10_arr, x10_arr, y10_arr = np.asarray(g10), np.asarray(x10), np.asarray(y10)
            shared_games = np.intersect1d(np.unique(g1_arr), np.unique(g10_arr))
            if len(shared_games) < 3:
                scope_res[m_name] = {
                    "lags": res_lags,
                    "lag1MinusLag10": {"games": int(len(shared_games)), "diff": None, "ci95": None},
                }
                continue
            keep1 = np.isin(g1_arr, shared_games)
            keep10 = np.isin(g10_arr, shared_games)
            r1 = safe_corr(x1_arr[keep1], y1_arr[keep1])
            r10 = safe_corr(x10_arr[keep10], y10_arr[keep10])
            u1, n1, sx1, sy1, sxx1, syy1, sxy1 = _cluster_sums(g1_arr[keep1], x1_arr[keep1], y1_arr[keep1])
            u10, n10, sx10, sy10, sxx10, syy10, sxy10 = _cluster_sums(g10_arr[keep10], x10_arr[keep10], y10_arr[keep10])
            if not np.array_equal(u1, u10):
                raise RuntimeError("shared game cluster alignment mismatch")
            m = len(shared_games)
            weights = rng.multinomial(m, np.full(m, 1.0 / m), size=BOOTSTRAP).astype(np.float64)
            d1 = _corr_from_sums(weights @ n1, weights @ sx1, weights @ sy1,
                                 weights @ sxx1, weights @ syy1, weights @ sxy1)
            d10 = _corr_from_sums(weights @ n10, weights @ sx10, weights @ sy10,
                                  weights @ sxx10, weights @ syy10, weights @ sxy10)
            draws = d1 - d10
            fin = draws[np.isfinite(draws)]
            scope_res[m_name] = {
                "lags": res_lags,
                "lag1MinusLag10": {
                    "games": int(len(shared_games)),
                    "diff": float(r1 - r10) if np.isfinite(r1) and np.isfinite(r10) else None,
                    "ci95": [float(v) for v in np.quantile(fin, [0.025, 0.975])] if len(fin) > 0 else None,
                },
            }
        out[scope] = scope_res
    return out


def within_game_split(moves: dict[str, dict[str, np.ndarray]], outcome_of: dict[tuple[str, int], str],
                      rng: np.random.Generator) -> dict:
    """Prefix-to-remainder correlation inside one game (with SPLIT_BUFFER gap)."""
    measures = ("move_tempo", "think_time", "surprise", "top1", "detour")
    out: dict[str, dict] = {}
    for scope, wins_only in (("allGames", False), ("winsOnly", True)):
        scope_res: dict[str, dict] = {}
        for m_name in measures:
            m_res: dict[str, dict] = {}
            specs = [(f"first{p}", p) for p in SPLIT_PREFIXES] + [("firstHalf", None)]
            for label, prefix_n in specs:
                g_ids, x_vals, y_vals = [], [], []
                for key in KEYS:
                    m = moves[key]
                    game = m["game"]
                    has_day = m["has_day"]
                    vals = m[m_name]
                    bounds = np.flatnonzero(np.r_[True, game[1:] != game[:-1], True])
                    for lo, hi in zip(bounds[:-1], bounds[1:]):
                        if not has_day[lo]:
                            continue
                        g_id = int(game[lo])
                        outcome = outcome_of[(key, g_id)]
                        if wins_only and outcome != "win":
                            continue
                        end = hi - LOSS_TAIL_EXCLUDE if outcome == "loss" else hi
                        seg = vals[lo:end]
                        valid_idx = np.flatnonzero(np.isfinite(seg))
                        if prefix_n is None:
                            half = (len(valid_idx) - SPLIT_BUFFER) // 2
                            if half < SPLIT_MIN_REMAINDER:
                                continue
                            pre_sel = valid_idx[:half]
                            rem_sel = valid_idx[half + SPLIT_BUFFER:]
                        else:
                            if len(valid_idx) < prefix_n + SPLIT_BUFFER + SPLIT_MIN_REMAINDER:
                                continue
                            pre_sel = valid_idx[:prefix_n]
                            rem_sel = valid_idx[prefix_n + SPLIT_BUFFER:]
                        g_ids.append(f"{key}:{g_id}")
                        x_vals.append(float(np.mean(seg[pre_sel])))
                        y_vals.append(float(np.mean(seg[rem_sel])))
                m_res[label] = cluster_corr_ci(g_ids, np.array(x_vals), np.array(y_vals), rng)
            scope_res[m_name] = m_res
        out[scope] = scope_res
    return out


def fit_ridge_cv_by_fold(x: np.ndarray, y: np.ndarray, folds: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Out-of-fold ridge predictions (standardization & alpha chosen strictly inside each fold)."""
    n = len(y)
    preds = np.full(n, np.nan, dtype=np.float64)
    chosen_alphas = np.full(CROSS_FOLDS, np.nan, dtype=np.float64)
    for k in range(CROSS_FOLDS):
        tr = folds != k
        te = folds == k
        if not tr.any() or not te.any():
            continue
        mu = x[tr].mean(axis=0)
        sd = x[tr].std(axis=0)
        sd = np.where(sd == 0.0, 1.0, sd)
        xs_tr = (x[tr] - mu) / sd
        xs_te = (x[te] - mu) / sd
        y_mu = float(y[tr].mean())
        yc_tr = y[tr] - y_mu

        # Inner CV across remaining day folds to pick ridge alpha with zero test leakage.
        inner_folds = np.unique(folds[tr])
        best_alpha = RIDGE_ALPHAS[0]
        best_mse = float("inf")
        eye = np.eye(x.shape[1], dtype=np.float64)
        for alpha in RIDGE_ALPHAS:
            sq = 0.0
            cnt = 0
            for infold in inner_folds:
                itr = folds[tr] != infold
                ite = folds[tr] == infold
                if not itr.any() or not ite.any():
                    continue
                imu = x[tr][itr].mean(axis=0)
                isd = x[tr][itr].std(axis=0)
                isd = np.where(isd == 0.0, 1.0, isd)
                ixtr = (x[tr][itr] - imu) / isd
                ixte = (x[tr][ite] - imu) / isd
                iymu = float(y[tr][itr].mean())
                beta = np.linalg.solve(ixtr.T @ ixtr + alpha * eye, ixtr.T @ (y[tr][itr] - iymu))
                err = y[tr][ite] - (iymu + ixte @ beta)
                sq += float(np.sum(err ** 2))
                cnt += int(len(err))
            mse = sq / max(cnt, 1)
            if mse < best_mse:
                best_mse = mse
                best_alpha = alpha

        chosen_alphas[k] = best_alpha
        beta = np.linalg.solve(xs_tr.T @ xs_tr + best_alpha * eye, xs_tr.T @ yc_tr)
        preds[te] = y_mu + xs_te @ beta
    return preds, chosen_alphas


def prefix_games_to_rest(games: list[dict], rng: np.random.Generator) -> dict:
    """How well the first K traced games predict the rest of the session or play day."""
    centered = {f: size_center(games, f) for f in CORE_REPLAY_FEATURES}
    traced = [i for i in range(len(games)) if all(i in centered[f] for f in CORE_REPLAY_FEATURES)]

    def eval_group(group_key: str, min_rest: int) -> dict:
        buckets: dict[int | str, list[int]] = {}
        for i in traced:
            buckets.setdefault(games[i][group_key], []).append(i)
        res = {}
        for k_prefix in PREFIX_GAME_COUNTS:
            days, folds = [], []
            x_feats, y_tempo, y_surp = [], [], []
            for idxs in buckets.values():
                if len(idxs) < k_prefix + min_rest:
                    continue
                pre = idxs[:k_prefix]
                rest = idxs[k_prefix:]
                days.append(games[idxs[0]]["day"])
                folds.append(games[idxs[0]]["dayFold"])
                x_feats.append([float(np.mean([centered[f][i] for i in pre])) for f in CORE_REPLAY_FEATURES])
                y_tempo.append(float(np.mean([centered["move tempo"][i] for i in rest])))
                y_surp.append(float(np.mean([centered["move surprise"][i] for i in rest])))
            if len(days) < 10:
                res[str(k_prefix)] = {"n": len(days)}
                continue
            x_arr = np.array(x_feats, dtype=np.float64)
            f_arr = np.array(folds, dtype=np.int32)
            yt = np.array(y_tempo, dtype=np.float64)
            ys = np.array(y_surp, dtype=np.float64)
            tempo_pred_oof, _ = fit_ridge_cv_by_fold(x_arr[:, :1], yt, f_arr)
            multi_tempo_oof, _ = fit_ridge_cv_by_fold(x_arr, yt, f_arr)
            surp_pred_oof, _ = fit_ridge_cv_by_fold(x_arr[:, 2:3], ys, f_arr)
            multi_surp_oof, _ = fit_ridge_cv_by_fold(x_arr, ys, f_arr)
            res[str(k_prefix)] = {
                "groups": len(days),
                "days": len(set(days)),
                "moveTempoSelf": cluster_corr_ci(days, x_arr[:, 0], yt, rng),
                "moveSurpriseSelf": cluster_corr_ci(days, x_arr[:, 2], ys, rng),
                "multiVsTempoForRestTempo": cluster_diff_corr_ci(days, yt, multi_tempo_oof, tempo_pred_oof, rng),
                "multiVsSurpriseForRestSurprise": cluster_diff_corr_ci(days, ys, multi_surp_oof, surp_pred_oof, rng),
            }
        return res

    return {
        "session": eval_group("session", MIN_REST_SESSION),
        "playDay": eval_group("day", MIN_REST_DAY),
    }


def event_did_for_segment(event_mask: np.ndarray, values: np.ndarray, pre_window: int = EVENT_PRE_WINDOW,
                          post_offsets: tuple[tuple[str, tuple[int, ...]], ...] = EVENT_POST_OFFSETS) -> dict[str, float] | None:
    """Within-game difference-in-differences for onset events vs clean-pre non-event controls.

    For every position ``t`` with ``t >= pre_window`` and ``t + max_offset < len(values)``
    where ``event_mask[t - pre_window : t]`` has no event:
    - if ``event_mask[t]`` is True, it is an onset event;
    - if ``event_mask[t]`` is False, it is a matched clean-pre control.
    Returns ``mean_onset(post - pre) - mean_control(post - pre)`` per offset
    when the game has at least one onset event and at least one control with
    finite pre and post values; otherwise None for that offset.
    """
    n = len(values)
    max_off = max(o for _, offs in post_offsets for o in offs)
    if n <= pre_window + max_off:
        return None
    out: dict[str, float] = {}
    for label, offs in post_offsets:
        onset_diffs, ctrl_diffs = [], []
        for t in range(pre_window, n - max_off):
            if event_mask[t - pre_window:t].any():
                continue
            pre = values[t - pre_window:t]
            post = values[[t + o for o in offs]]
            pre_fin = pre[np.isfinite(pre)]
            post_fin = post[np.isfinite(post)]
            if len(pre_fin) < 2 or len(post_fin) == 0:
                continue
            diff = float(np.mean(post_fin) - np.mean(pre_fin))
            if event_mask[t]:
                onset_diffs.append(diff)
            else:
                ctrl_diffs.append(diff)
        if onset_diffs and ctrl_diffs:
            out[label] = float(np.mean(onset_diffs) - np.mean(ctrl_diffs))
    return out or None


def compute_after_events(moves: dict[str, dict[str, np.ndarray]], outcome_of: dict[tuple[str, int], str],
                         rng: np.random.Generator) -> dict:
    """Within-game aftershocks after onset stalls, survived guesses, detours, and no-op clicks."""
    events = ("stall", "survived_guess", "detour", "noop")
    outcomes = (
        ("move_tempo", "% slower", True),
        ("think_time", "% slower", True),
        ("surprise", "nats", False),
        ("top1", "pct points", False),
        ("detour", "pct points", False),
        ("noop", "pct points", False),
    )
    out: dict[str, dict] = {}
    for scope, wins_only in (("allGamesExclLossTail", False), ("winsOnly", True)):
        scope_res: dict[str, dict] = {}
        for ev_name in events:
            ev_res: dict[str, dict] = {}
            for out_name, unit, log_scale in outcomes:
                per_offset: dict[str, list[float]] = {label: [] for label, _ in EVENT_POST_OFFSETS}
                for key in KEYS:
                    m = moves[key]
                    game = m["game"]
                    has_day = m["has_day"]
                    ev_arr = m[ev_name].astype(bool)
                    val_arr = m[out_name]
                    bounds = np.flatnonzero(np.r_[True, game[1:] != game[:-1], True])
                    for lo, hi in zip(bounds[:-1], bounds[1:]):
                        if not has_day[lo]:
                            continue
                        outcome = outcome_of[(key, int(game[lo]))]
                        if wins_only and outcome != "win":
                            continue
                        end = hi - LOSS_TAIL_EXCLUDE if outcome == "loss" else hi
                        if end <= lo:
                            continue
                        res = event_did_for_segment(ev_arr[lo:end], val_arr[lo:end])
                        if res is None:
                            continue
                        for label, d_val in res.items():
                            per_offset[label].append(d_val)
                if log_scale:
                    scale_fn = lambda v: 100.0 * (np.exp(v) - 1.0)
                elif unit == "pct points":
                    scale_fn = lambda v: 100.0 * v
                else:
                    scale_fn = lambda v: v
                ev_res[out_name] = {
                    "unit": unit,
                    "offsets": {label: mean_ci(np.array(vals, dtype=np.float64), rng, scale_fn=scale_fn)
                                for label, vals in per_offset.items()},
                }
            scope_res[ev_name] = ev_res
        out[scope] = scope_res
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description="Analyze replay-observable internal state.")
    parser.add_argument("data_dir", type=pathlib.Path)
    parser.add_argument("out_json", type=pathlib.Path)
    args = parser.parse_args()

    rng = np.random.default_rng(SEED)
    games, moves, outcome_of, day_fold = build_game_table(args.data_dir)
    report = {
        "definitions": {
            "crossFolds": CROSS_FOLDS,
            "foldUnit": "playDay",
            "bootstrap": BOOTSTRAP,
            "minScoredMoves": MIN_SCORED_MOVES,
            "minEarlierSession": MIN_EARLIER_SESSION,
            "minEarlierSessionLag2Plus": MIN_EARLIER_SESSION_LAG2,
            "minEarlierDaySession": MIN_EARLIER_DAY_SESSION,
            "minEarlierToday": MIN_EARLIER_TODAY,
            "stallTriggerMs": STALL_TRIGGER_MS,
            "splitBufferMoves": SPLIT_BUFFER,
            "eventPreWindowMoves": EVENT_PRE_WINDOW,
            "lossTailExcludeMoves": LOSS_TAIL_EXCLUDE,
            "moveTempoDroppedFeatures": list(PREV_GAP_FEATURES),
        },
        "data": {
            "games": len(games),
            "playDays": len(day_fold),
            "sessions": len({g["session"] for g in games}),
            "firstDay": min(g["day"] for g in games),
            "lastDay": max(g["day"] for g in games),
            "outcomeGames": {o: sum(o in g["y"] for g in games) for o in TIMESCALE_OUTCOMES},
        },
        "timescales": compute_timescales(games, rng),
        "structure": compute_structure(games, rng),
        "readability": {
            "moveAutocorr": move_autocorrelation(moves, outcome_of, rng),
            "withinGameSplit": within_game_split(moves, outcome_of, rng),
            "prefixToRest": prefix_games_to_rest(games, rng),
        },
        "afterEvents": compute_after_events(moves, outcome_of, rng),
    }
    args.out_json.write_text(json.dumps(report, indent=1) + "\n")
    print(json.dumps(report["data"]))


if __name__ == "__main__":
    main()
