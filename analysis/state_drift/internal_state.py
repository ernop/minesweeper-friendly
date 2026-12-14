"""Internal-state structure, timescales, readability, and in-game aftershocks.

Builds on ``drift.py`` (which found day-level carryover in think time,
next-move top-1, flow speed, detour rate, and chunk length) to test four
questions about what a game-identical replay can tell about the player's
state, using only behavioral trace data (no self-reported state tags):

1. ``timescales``: separates immediate previous game in the same session
   (lag 1), earlier games in the same session (lag 2+, disjoint from lag 1),
   earlier sessions on the same play day (separated by >15 min idle break),
   and the previous play day, plus within-session lag decay (lags 1..20).
   Same-session windows and lag decay are also split by whether the earlier
   game is on the target's board size (a robustness check: it does not
   exclude model error the per-size models share, and the session's setting
   carries across sizes).
2. ``structure``: same-game and day-mean correlation matrices, PCA on core
   replay signals, and cross-measure carryover (earlier today's measure X
   predicting this game's measure Y, which has no mechanical same-game
   coupling).
3. ``readability``: within-game move autocorrelation (each game demeaned,
   minus the exact expectation of the same statistic when the game's moves are
   shuffled, so the excess measures within-game waves), prefix-to-remainder
   split reliability inside one game (with a 1-move buffer gap), and how well
   the first K games' move tempo and surprise correlate with the rest of the
   session or play day.
4. ``afterEvents``: within-game difference-in-differences after events (long
   stall >3 s, survived guess, detour, no-op click): the change from move
   ``t-o`` to ``t+o`` (offsets 1, 2, 3..5) at event moves minus the same change
   at non-event moves of the game. Mirrored windows keep the comparison
   unbiased when the event is selected on the measured value itself (a stall
   is a long gap) in stationary, time-reversible play; dynamics that differ
   forward and backward, changing trends, or missing values on one side can
   still show as effects (excluding the final 5 moves of losses, plus
   wins-only sensitivity). Think time is left out: it is fitted on the
   previous gap, which a stall itself lengthens.

Every interval resamples whole play days. The study is exploratory: it has no
primary contrast and no multiplicity control, so each 95% interval holds for
its own contrast only.

Cross-fitting splits whole play days into ``CROSS_FOLDS`` contiguous blocks so
no game from the same play day ever appears in its own training fold. The
"preceding play day" is the play day just before (any game), and a game whose
preceding play day has too few games carrying the outcome gets no value there
(counted, never replaced by an older day).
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
# The board-size split draws from its own stream so adding it left every
# other interval unchanged.
SIZE_SPLIT_SEED = 20261214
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
EVENT_OFFSETS = (("1", (1,)), ("2", (2,)), ("3-5", (3, 4, 5)))
LOSS_TAIL_EXCLUDE = dr.LEAD_IN_MOVES
PREV_GAP_FEATURES = ("log previous gap", "no previous gap")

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


def cluster_mean_ci(clusters: list[str], values: np.ndarray, rng: np.random.Generator, scale_fn,
                    n_boot: int = BOOTSTRAP) -> dict:
    """Mean of per-game values with a 95% interval resampling whole clusters (play days)."""
    if len(values) == 0:
        return {"n": 0, "clusters": 0, "estimate": None, "ci95": None}
    uniq, inv = np.unique(np.asarray(clusters), return_inverse=True)
    m = len(uniq)
    cnt = np.bincount(inv, minlength=m).astype(np.float64)
    tot = np.bincount(inv, weights=values, minlength=m)
    weights = rng.multinomial(m, np.full(m, 1.0 / m), size=n_boot).astype(np.float64)
    draws = (weights @ tot) / (weights @ cnt)
    lo, hi = np.quantile(draws, [0.025, 0.975])
    return {"n": int(len(values)), "clusters": int(m), "estimate": float(scale_fn(float(values.mean()))),
            "ci95": [float(scale_fn(float(lo))), float(scale_fn(float(hi)))]}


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


def preceding_day_means(games: list[dict], centered: dict[int, float]) -> tuple[dict[str, float], int]:
    """Each play day's preceding play day mean of an outcome, and how many games lost that value.

    A day gets a value only when the play day just before it (any game) holds
    at least MIN_EARLIER_TODAY games with the outcome; the count is of games
    with the outcome on days whose preceding play day held fewer.
    """
    days = sorted({g["day"] for g in games})
    by_day: dict[str, list[float]] = {}
    for idx, val in centered.items():
        by_day.setdefault(games[idx]["day"], []).append(val)
    means = {d: float(np.mean(by_day[prev])) for prev, d in zip(days, days[1:])
             if len(by_day.get(prev, ())) >= MIN_EARLIER_TODAY}
    first = days[0]
    too_few = sum(1 for idx in centered if games[idx]["day"] != first and games[idx]["day"] not in means)
    return means, too_few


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
    if not np.all(np.isfinite(y)):
        bad = int(ended[np.flatnonzero(~np.isfinite(y))[0]])
        raise ValueError(f"game {bad}: stall time leaves no flow time to take the log of")
    for k in range(CROSS_FOLDS):
        tr, te = folds != k, folds == k
        if not te.any():
            continue
        if not tr.any():
            raise ValueError(f"day fold {k}: games to score but none to fit on")
        model = st.fit_model(x[tr], y[tr])
        _, xs_te = st.standardize(x[tr], x[te])
        resid[te] = y[te] - (model["intercept"] + xs_te @ model["beta"])
    if not np.all(np.isfinite(resid)):
        raise ValueError("a win was left without a cross-fitted flow-time residual")
    return {int(e): float(r) for e, r in zip(ended, resid)}


def timing_features_without_prev_gap(rows: ev.Rows) -> tuple[np.ndarray, np.ndarray]:
    """Return (tx_full, tx_move_only) where tx_move_only drops PREV_GAP_FEATURES."""
    tx_full, names = ev.timing_features(rows, True)
    drop = [i for i, n in enumerate(names) if n in PREV_GAP_FEATURES]
    if len(drop) != len(PREV_GAP_FEATURES):
        found = [names[i] for i in drop]
        raise ValueError(f"expected {PREV_GAP_FEATURES} in timing_features, found {found}")
    keep = [i for i in range(len(names)) if i not in drop]
    return tx_full, tx_full[:, keep]


def next_row_values(game: np.ndarray, values: np.ndarray) -> np.ndarray:
    """Each row's next row's value within its game, nan at a game's last row.
    A game's rows are its consecutive moves, so this gives a move's own
    opened count from the next row's ``prev_opened`` (Rows keep only the
    previous move's) and the proven moves the position after it offers from
    the next row's candidate count."""
    same_game_next = np.r_[game[1:] == game[:-1], False]
    return np.where(same_game_next, np.r_[values[1:], 0], np.nan)


def new_candidates(rows: ev.Rows) -> np.ndarray:
    """Candidates first proven (or first ready to chord) at each row's
    position, so proven by the move before it: age 0, as the timing model's
    new-candidate feature counts them."""
    row_of = np.repeat(np.arange(len(rows.k)), np.diff(rows.offsets))
    return np.bincount(row_of, weights=rows.c_age == 0, minlength=len(rows.k))


def logit_top1_surprise(rows: ev.Rows, x: np.ndarray, row_of: np.ndarray, train: np.ndarray,
                        score_sel: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Top-1 hit (1.0 or 0.0) and surprise (nats; nan with fewer than 2
    candidates) at rows ``score_sel``, whose actual moves are candidates,
    from a next-move logit fit on rows ``train``."""
    w = ev.fit_logit(rows, x, row_of, train)
    a, b = rows.offsets[score_sel], rows.offsets[score_sel + 1]
    take = np.concatenate([np.arange(i, j) for i, j in zip(a, b)])
    scores = np.zeros(len(rows.c_index), dtype=np.float64)
    scores[take] = x[take].astype(np.float64) @ w
    top1 = (ev.rank_of_target(scores, rows, score_sel) == 1).astype(np.float64)
    surprise = np.full(len(score_sel), np.nan, dtype=np.float64)
    for out_i, r in enumerate(score_sel):
        lo, hi = int(rows.offsets[r]), int(rows.offsets[r + 1])
        if hi - lo >= 2:
            sc = scores[lo:hi]
            m = float(np.max(sc))
            lse = m + float(np.log(np.sum(np.exp(sc - m))))
            surprise[out_i] = lse - float(sc[int(rows.target[r])])
    return top1, surprise


def ridge_residuals(tx: np.ndarray, log_gap: np.ndarray, train: np.ndarray, score: np.ndarray) -> np.ndarray:
    """Log press-gap residuals at rows ``score`` from a timing ridge fit on rows ``train``."""
    beta = ev.fit_ridge(tx[train], log_gap[train])
    return log_gap[score] - tx[score] @ beta


def detour_flags(rows: ev.Rows) -> np.ndarray:
    """1.0 where the pointer detoured before the move, 0.0 where it went
    straight, nan where the move has no pointer annotation."""
    return np.where(np.isfinite(rows.detour_ms), (rows.detour_ms > 0).astype(np.float64), np.nan)


def record_signals(record: dict) -> dict[str, float]:
    """A game's signals from its record alone: loss, and no-op share when it
    has any clicks."""
    clicks = record["boardChangingClicks"] + record["noOpClicks"]
    y = {"loss": float(record["outcome"] == "loss")}
    if clicks > 0:
        y["no-op share"] = float(record["noOpClicks"] / clicks)
    return y


def game_signals(game: np.ndarray, per_move: dict[str, np.ndarray], keep_games) -> dict[int, dict[str, float]]:
    """Per game in ``keep_games``: each per-move signal's mean over its finite
    moves, given at least MIN_SCORED_MOVES of them; with move tempo also its
    interquartile range as tempo spread."""
    out: dict[int, dict[str, float]] = {}
    bounds = np.flatnonzero(np.r_[True, game[1:] != game[:-1], True])
    for lo, hi in zip(bounds[:-1], bounds[1:]):
        g = int(game[lo])
        if g not in keep_games:
            continue
        entry: dict[str, float] = {}
        for name, values in per_move.items():
            fin = values[lo:hi][np.isfinite(values[lo:hi])]
            if len(fin) < MIN_SCORED_MOVES:
                continue
            entry[name] = float(np.mean(fin))
            if name == "move tempo":
                q25, q75 = np.quantile(fin, [0.25, 0.75])
                entry["tempo spread"] = float(q75 - q25)
        out[g] = entry
    return out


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
        if len(te_sel) == 0:
            continue
        if not tr.any():
            raise ValueError(f"{rows.key} day fold {k}: moves to score but none to fit on")
        top1[te_sel], surprise[te_sel] = logit_top1_surprise(rows, x, row_of, tr, te_sel)
    del x

    valid_gap = has_day & np.isfinite(rows.gap) & (rows.gap >= ev.MIN_GAP_MS) & (rows.gap <= ev.MAX_GAP_MS)
    tx_full, tx_move = timing_features_without_prev_gap(rows)
    think = np.full(n, np.nan, dtype=np.float64)
    tempo = np.full(n, np.nan, dtype=np.float64)
    log_gap = np.where(valid_gap, np.log(np.where(valid_gap, rows.gap, 1.0)), np.nan)
    for k in range(CROSS_FOLDS):
        tr = valid_gap & (fold != k)
        te = valid_gap & (fold == k)
        if not te.any():
            continue
        if not tr.any():
            raise ValueError(f"{rows.key} day fold {k}: gaps to score but none to fit on")
        think[te] = ridge_residuals(tx_full, log_gap, tr, te)
        tempo[te] = ridge_residuals(tx_move, log_gap, tr, te)

    # Event and share indicators are nan where the trace cannot tell: a move
    # with no pointer annotation has no known detour, a move with no press
    # time has no known gap. The detour comes from the pointer itself, not the
    # exclusive regime, where a no-op before the move would hide it.
    detour = detour_flags(rows)
    noop = (rows.noops > 0).astype(np.float64)
    stall = np.where(np.isfinite(rows.gap), (rows.gap > STALL_TRIGGER_MS).astype(np.float64), np.nan)
    guess_tier = ev.TIERS.index("guess")
    unproven_guess = ((rows.target < 0) & (rows.tier == guess_tier)).astype(np.float64)

    per_game = game_signals(rows.game, {"move tempo": tempo, "think time": think, "next-move top-1": top1,
                                        "move surprise": surprise, "detour share": detour}, day_of_game)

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
        # For matched_events.py.
        "opened": next_row_values(rows.game, rows.prev_opened),
        "next_cands": next_row_values(rows.game, np.diff(rows.offsets)),
        "next_new_cands": next_row_values(rows.game, new_candidates(rows)),
        "kind": rows.kind,
        "counting_reveal": ((rows.kind == ev.KINDS.index("reveal")) & (rows.tier == ev.TIERS.index("counting"))).astype(np.float64),
        "progress": 1 - rows.rem_safe / dr.SAFE_SQUARES[rows.key],
    }
    return per_game, per_move


def build_game_table(data_dir: pathlib.Path) -> tuple[list[dict], dict[str, dict[str, np.ndarray]],
                                                     dict[tuple[str, int], str], dict[tuple[str, int], str], dict[str, int]]:
    history = json.loads((data_dir / "history.json").read_text())
    sessions = dr.session_table(history, json.loads((data_dir / "play-spans.json").read_text()))

    day_of: dict[tuple[str, int], str] = {}
    outcome_of: dict[tuple[str, int], str] = {}
    for key in KEYS:
        for r in history[key]:
            outcome_of[(key, int(r["endedAt"]))] = r["outcome"]
            if "utcOffsetMin" not in r:
                continue
            day_of[(key, int(r["endedAt"]))] = dr.play_day(r)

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
            y = record_signals(r)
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
    return games, moves, outcome_of, day_of, day_fold


def compute_timescales(games: list[dict], rng: np.random.Generator, size_rng: np.random.Generator) -> dict:
    """Compare lag-1 same-session, lag-2+ same-session, earlier session same day, and previous play day."""
    out: dict[str, dict] = {}
    for outcome in TIMESCALE_OUTCOMES:
        centered = size_center(games, outcome)
        prev_day_mean, prev_day_too_few = preceding_day_means(games, centered)

        lag1_d, lag1_x, lag1_y = [], [], []
        lag2_d, lag2_x, lag2_y = [], [], []
        sess_all_d, sess_all_x, sess_all_y = [], [], []
        other_sess_d, other_sess_x, other_sess_y = [], [], []
        prev_d, prev_x, prev_y = [], [], []
        matched_d, matched_y, matched_sess, matched_break, matched_prev = [], [], [], [], []
        size_win: dict[str, tuple[list, list, list]] = {"same": ([], [], []), "other": ([], [], [])}
        sized_d, sized_y, sized_same, sized_other, back_same, back_other = [], [], [], [], [], []

        # Track strictly earlier finished games per session and per (day, session).
        sess_seen: dict[int, list[tuple[int, float, str]]] = {}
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
            older_sess = [v for pi, v, _ in prev_in_sess if sidx - pi >= 2]
            if len(older_sess) >= MIN_EARLIER_SESSION_LAG2:
                lag2_d.append(d)
                lag2_x.append(float(np.mean(older_sess)))
                lag2_y.append(val)

            sess_mean = None
            if len(prev_in_sess) >= MIN_EARLIER_SESSION:
                sess_mean = float(np.mean([v for _, v, _ in prev_in_sess]))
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

            # The same session split by board size: a robustness check that
            # does not exclude model error the per-size models share.
            split = {"same": [(pi, v) for pi, v, k in prev_in_sess if k == g["key"]],
                     "other": [(pi, v) for pi, v, k in prev_in_sess if k != g["key"]]}
            for rel, items in split.items():
                if len(items) >= MIN_EARLIER_SESSION:
                    size_win[rel][0].append(d)
                    size_win[rel][1].append(float(np.mean([v for _, v in items])))
                    size_win[rel][2].append(val)
            if all(len(items) >= MIN_EARLIER_SESSION for items in split.values()):
                sized_d.append(d)
                sized_y.append(val)
                sized_same.append(float(np.mean([v for _, v in split["same"]])))
                sized_other.append(float(np.mean([v for _, v in split["other"]])))
                back_same.append(float(np.mean([sidx - pi for pi, _ in split["same"]])))
                back_other.append(float(np.mean([sidx - pi for pi, _ in split["other"]])))

            sess_seen.setdefault(sid, []).append((sidx, val, g["key"]))
            day_sessions_seen.setdefault(d, {}).setdefault(sid, []).append(val)

        entry = {
            "lag1SameSession": cluster_corr_ci(lag1_d, np.array(lag1_x), np.array(lag1_y), rng),
            "earlierSameSessionLag2Plus": cluster_corr_ci(lag2_d, np.array(lag2_x), np.array(lag2_y), rng),
            "earlierSameSessionAll": cluster_corr_ci(sess_all_d, np.array(sess_all_x), np.array(sess_all_y), rng),
            "earlierSessionSameDay": cluster_corr_ci(other_sess_d, np.array(other_sess_x), np.array(other_sess_y), rng),
            "precedingPlayDay": cluster_corr_ci(prev_d, np.array(prev_x), np.array(prev_y), rng),
            "precedingDayTooFewGames": prev_day_too_few,
            "matchedSessionVsBreak": cluster_diff_corr_ci(
                matched_d, np.array(matched_y), np.array(matched_sess), np.array(matched_break), rng
            ),
            "matchedBreakVsPrevDay": cluster_diff_corr_ci(
                matched_d, np.array(matched_y), np.array(matched_break), np.array(matched_prev), rng
            ),
            "earlierSameSessionSameSize": cluster_corr_ci(
                size_win["same"][0], np.array(size_win["same"][1]), np.array(size_win["same"][2]), size_rng
            ),
            "earlierSameSessionOtherSize": cluster_corr_ci(
                size_win["other"][0], np.array(size_win["other"][1]), np.array(size_win["other"][2]), size_rng
            ),
            "matchedSameVsOtherSize": cluster_diff_corr_ci(
                sized_d, np.array(sized_y), np.array(sized_same), np.array(sized_other), size_rng
            ),
            "matchedSizeMeanGamesBack": {
                "sameSize": float(np.mean(back_same)) if back_same else None,
                "otherSize": float(np.mean(back_other)) if back_other else None,
            },
        }

        # Within-session lag decay across SESSION_LAG_BANDS.
        lag_decay: dict[str, dict] = {}
        lag_by_size: dict[str, dict[str, dict]] = {"sameSize": {}, "otherSize": {}}
        sess_groups: dict[int, list[tuple[str, int, float, str]]] = {}
        for idx, val in centered.items():
            g = games[idx]
            sess_groups.setdefault(g["session"], []).append((g["day"], g["sessionIndex"], val, g["key"]))
        # size_center groups by board size; the lag walk needs session order.
        for items in sess_groups.values():
            items.sort(key=lambda it: it[1])
        for label, lo, hi in SESSION_LAG_BANDS:
            pairs: dict[str, tuple[list, list, list]] = {"all": ([], [], []), "sameSize": ([], [], []),
                                                         "otherSize": ([], [], [])}
            for items in sess_groups.values():
                for j in range(len(items)):
                    dj, sj, vj, kj = items[j]
                    for i in range(j - 1, -1, -1):
                        gap = sj - items[i][1]
                        if gap > hi:
                            break
                        if lo <= gap <= hi:
                            rel = "sameSize" if items[i][3] == kj else "otherSize"
                            for name in ("all", rel):
                                pairs[name][0].append(dj)
                                pairs[name][1].append(items[i][2])
                                pairs[name][2].append(vj)
            lag_decay[label] = cluster_corr_ci(pairs["all"][0], np.array(pairs["all"][1]), np.array(pairs["all"][2]), rng)
            for rel in ("sameSize", "otherSize"):
                lag_by_size[rel][label] = cluster_corr_ci(pairs[rel][0], np.array(pairs[rel][1]),
                                                          np.array(pairs[rel][2]), size_rng)
        entry["sessionLagDecay"] = lag_decay
        entry["sessionLagDecayBySize"] = lag_by_size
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

    # Cross-measure carryover: earlier today(X) -> this game(Y) vs preceding play day(X) -> this game(Y).
    prev_day_x = {x_name: preceding_day_means(games, centered[x_name])[0] for x_name in CROSS_OUTCOMES}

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


def game_lag_sums(seg: np.ndarray, lag: int) -> tuple[float, float, float, float, float]:
    """One game's lagged-product sum, its exact shuffle expectation, sum of squares, and value count.

    The game is demeaned over its finite values. Shuffling those values among
    their positions makes every lagged pair a random ordered pair of distinct
    values, whose product averages -S / (n (n - 1)) when the values sum to zero
    (S = sum of squares), so the expectation is that times the pair count.
    """
    fin = np.isfinite(seg)
    n = int(fin.sum())
    c = seg - float(np.mean(seg[fin]))
    sq = float(np.sum(c[fin] ** 2))
    pairs = fin[:-lag] & fin[lag:]
    num = float(np.sum(c[:-lag][pairs] * c[lag:][pairs]))
    null = -float(pairs.sum()) * sq / (n * (n - 1))
    return num, null, float(pairs.sum()), sq, float(n)


def move_autocorrelation(moves: dict[str, dict[str, np.ndarray]], outcome_of: dict[tuple[str, int], str],
                         day_of: dict[tuple[str, int], str], rng: np.random.Generator) -> dict:
    """Within-game lag autocorrelation above its exact within-game shuffle expectation.

    Per lag: (sum over games of lagged products minus their shuffle
    expectation, per pair) divided by (sum of squares, per value), each game
    demeaned on its own, so between-game differences and the demeaning bias
    drop out; an interval resamples whole play days.
    """
    measures = ("move_tempo", "think_time", "surprise")
    out: dict[str, dict] = {}
    for scope, wins_only, min_len in (
        ("allGamesMin25", False, MOVE_AUTOCORR_MIN_LEN),
        ("winsOnlyMin40", True, MOVE_AUTOCORR_LONG_LEN),
    ):
        scope_res: dict[str, dict] = {}
        for m_name in measures:
            per_lag: dict[int, list[tuple[str, float, float, float, float, float]]] = {lag: [] for lag in MOVE_LAGS}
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
                    if end - lo < min_len:
                        continue
                    seg = vals[lo:end]
                    if int(np.isfinite(seg).sum()) < 3:
                        continue
                    for lag in MOVE_LAGS:
                        sums = game_lag_sums(seg, lag)
                        # A game counts at a lag only with a lagged pair and some spread there.
                        if sums[2] > 0 and sums[3] > 0:
                            per_lag[lag].append((day_of[(key, g_id)], *sums))
            res_lags = {}
            for lag in MOVE_LAGS:
                rows_ = per_lag[lag]
                if not rows_:
                    raise ValueError(f"{scope} {m_name} lag {lag}: no game has a lagged pair with spread")
                days = np.array([r[0] for r in rows_])
                num, null, pairs, sq, cnt = (np.array([r[i] for r in rows_]) for i in range(1, 6))
                uniq, inv = np.unique(days, return_inverse=True)
                k = len(uniq)
                sums = [np.bincount(inv, weights=v, minlength=k) for v in (num - null, num, pairs, sq, cnt)]
                weights = rng.multinomial(k, np.full(k, 1.0 / k), size=BOOTSTRAP).astype(np.float64)
                w_ex, _, w_pairs, w_sq, w_cnt = (weights @ v for v in sums)
                draws = (w_ex / w_pairs) / (w_sq / w_cnt)
                if not np.all(np.isfinite(draws)):
                    raise ValueError(f"{scope} {m_name} lag {lag}: a resample has no lagged pair or no spread")
                scale = sq.sum() / cnt.sum()
                res_lags[str(lag)] = {
                    "games": int(len(rows_)),
                    "days": int(k),
                    "observed": float(num.sum() / pairs.sum() / scale),
                    "shuffleExpectation": float(null.sum() / pairs.sum() / scale),
                    "excess": float((num - null).sum() / pairs.sum() / scale),
                    "excess95": [float(v) for v in np.quantile(draws, [0.025, 0.975])],
                }
            scope_res[m_name] = res_lags
        out[scope] = scope_res
    return out


def within_game_split(moves: dict[str, dict[str, np.ndarray]], outcome_of: dict[tuple[str, int], str],
                      day_of: dict[tuple[str, int], str], rng: np.random.Generator) -> dict:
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
                        if end <= lo:
                            continue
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
                        g_ids.append(day_of[(key, g_id)])
                        x_vals.append(float(np.mean(seg[pre_sel])))
                        y_vals.append(float(np.mean(seg[rem_sel])))
                m_res[label] = cluster_corr_ci(g_ids, np.array(x_vals), np.array(y_vals), rng)
            scope_res[m_name] = m_res
        out[scope] = scope_res
    return out


def prefix_games_to_rest(games: list[dict], rng: np.random.Generator) -> dict:
    """How well the first K games with move tempo and surprise track the rest of the session or play day."""
    centered = {f: size_center(games, f) for f in ("move tempo", "move surprise")}
    traced = [i for i in range(len(games)) if i in centered["move tempo"] and i in centered["move surprise"]]

    def eval_group(group_key: str, min_rest: int) -> dict:
        buckets: dict[int | str, list[int]] = {}
        for i in traced:
            buckets.setdefault(games[i][group_key], []).append(i)
        res = {}
        for k_prefix in PREFIX_GAME_COUNTS:
            days, x_tempo, x_surp, y_tempo, y_surp = [], [], [], [], []
            for idxs in buckets.values():
                if len(idxs) < k_prefix + min_rest:
                    continue
                pre, rest = idxs[:k_prefix], idxs[k_prefix:]
                days.append(games[idxs[0]]["day"])
                x_tempo.append(float(np.mean([centered["move tempo"][i] for i in pre])))
                x_surp.append(float(np.mean([centered["move surprise"][i] for i in pre])))
                y_tempo.append(float(np.mean([centered["move tempo"][i] for i in rest])))
                y_surp.append(float(np.mean([centered["move surprise"][i] for i in rest])))
            res[str(k_prefix)] = {
                "groups": len(days),
                "days": len(set(days)),
                "moveTempoSelf": cluster_corr_ci(days, np.array(x_tempo), np.array(y_tempo), rng),
                "moveSurpriseSelf": cluster_corr_ci(days, np.array(x_surp), np.array(y_surp), rng),
            }
        return res

    return {
        "session": eval_group("session", MIN_REST_SESSION),
        "playDay": eval_group("day", MIN_REST_DAY),
    }


def mirrored_changes(values: np.ndarray, offs: tuple[int, ...], max_off: int) -> np.ndarray:
    """Per move ``t`` with ``max_off`` moves on both sides: the mean of the
    finite ``values[t + o]`` minus the mean of the finite ``values[t - o]``
    over ``offs``; nan elsewhere and where either side has no finite value."""
    n = len(values)
    out = np.full(n, np.nan)
    if n <= 2 * max_off:
        return out
    t = np.arange(max_off, n - max_off)[:, None]
    offs_arr = np.array(offs)
    post, pre = values[t + offs_arr], values[t - offs_arr]
    post_n, pre_n = np.isfinite(post).sum(1), np.isfinite(pre).sum(1)
    ok = (post_n > 0) & (pre_n > 0)
    post_mean = np.where(np.isfinite(post), post, 0.0).sum(1)[ok] / post_n[ok]
    pre_mean = np.where(np.isfinite(pre), pre, 0.0).sum(1)[ok] / pre_n[ok]
    out[max_off + np.flatnonzero(ok)] = post_mean - pre_mean
    return out


def event_did_for_segment(event: np.ndarray, values: np.ndarray,
                          offsets: tuple[tuple[str, tuple[int, ...]], ...] = EVENT_OFFSETS) -> dict[str, float] | None:
    """Within-game difference-in-differences with mirrored windows.

    ``event`` is 1 at event moves, 0 at other moves, nan where the trace
    cannot tell (excluded). Each move's change is ``mirrored_changes`` with
    room for the largest offset. Returns, per label, the mean change at event
    moves minus the mean change at non-event moves, when the game has both;
    otherwise None. No neighbor is conditioned on, so a stationary
    time-reversible series gives zero in expectation even when events are
    selected on ``values[t]``.
    """
    max_off = max(o for _, offs in offsets for o in offs)
    if len(values) <= 2 * max_off:
        return None
    out: dict[str, float] = {}
    for label, offs in offsets:
        d = mirrored_changes(values, offs, max_off)
        ok = np.isfinite(event) & np.isfinite(d)
        onset, ctrl = d[ok & (event == 1.0)], d[ok & (event != 1.0)]
        if len(onset) and len(ctrl):
            out[label] = float(np.mean(onset) - np.mean(ctrl))
    return out or None


def compute_after_events(moves: dict[str, dict[str, np.ndarray]], outcome_of: dict[tuple[str, int], str],
                         day_of: dict[tuple[str, int], str], rng: np.random.Generator) -> dict:
    """Within-game aftershocks after stalls, survived guesses, detours, and no-op clicks."""
    events = ("stall", "survived_guess", "detour", "noop")
    # Think time is residualized on the previous gap: with serially correlated
    # gaps, a stall at t (a long gap) lowers think time at t+1 against t-1 with
    # no change in the player, so it is not an aftershock measure.
    outcomes = (
        ("move_tempo", "% slower", True),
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
                per_offset: dict[str, tuple[list[str], list[float]]] = {label: ([], []) for label, _ in EVENT_OFFSETS}
                for key in KEYS:
                    m = moves[key]
                    game = m["game"]
                    has_day = m["has_day"]
                    ev_arr = m[ev_name]
                    val_arr = m[out_name]
                    bounds = np.flatnonzero(np.r_[True, game[1:] != game[:-1], True])
                    for lo, hi in zip(bounds[:-1], bounds[1:]):
                        if not has_day[lo]:
                            continue
                        g_id = int(game[lo])
                        outcome = outcome_of[(key, g_id)]
                        if wins_only and outcome != "win":
                            continue
                        end = hi - LOSS_TAIL_EXCLUDE if outcome == "loss" else hi
                        if end <= lo:
                            continue
                        res = event_did_for_segment(ev_arr[lo:end], val_arr[lo:end])
                        if res is None:
                            continue
                        for label, d_val in res.items():
                            per_offset[label][0].append(day_of[(key, g_id)])
                            per_offset[label][1].append(d_val)
                if log_scale:
                    scale_fn = lambda v: 100.0 * (np.exp(v) - 1.0)
                elif unit == "pct points":
                    scale_fn = lambda v: 100.0 * v
                else:
                    scale_fn = lambda v: v
                ev_res[out_name] = {
                    "unit": unit,
                    "offsets": {label: cluster_mean_ci(days, np.array(vals, dtype=np.float64), rng, scale_fn)
                                for label, (days, vals) in per_offset.items()},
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
    games, moves, outcome_of, day_of, day_fold = build_game_table(args.data_dir)
    report = {
        "definitions": {
            "status": "exploratory: no primary contrast and no multiplicity control; each 95% interval "
                      "holds for its own contrast only",
            "crossFolds": CROSS_FOLDS,
            "foldUnit": "playDay",
            "bootstrap": BOOTSTRAP,
            "bootstrapUnit": "playDay",
            "minScoredMoves": MIN_SCORED_MOVES,
            "minEarlierSession": MIN_EARLIER_SESSION,
            "minEarlierSessionLag2Plus": MIN_EARLIER_SESSION_LAG2,
            "minEarlierDaySession": MIN_EARLIER_DAY_SESSION,
            "minEarlierToday": MIN_EARLIER_TODAY,
            "stallTriggerMs": STALL_TRIGGER_MS,
            "splitBufferMoves": SPLIT_BUFFER,
            "eventOffsets": {label: list(offs) for label, offs in EVENT_OFFSETS},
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
        "timescales": compute_timescales(games, rng, np.random.default_rng(SIZE_SPLIT_SEED)),
        "structure": compute_structure(games, rng),
        "readability": {
            "moveAutocorr": move_autocorrelation(moves, outcome_of, day_of, rng),
            "withinGameSplit": within_game_split(moves, outcome_of, day_of, rng),
            "prefixToRest": prefix_games_to_rest(games, rng),
        },
        "afterEvents": compute_after_events(moves, outcome_of, day_of, rng),
    }
    args.out_json.write_text(json.dumps(report, indent=1) + "\n")
    print(json.dumps(report["data"]))


if __name__ == "__main__":
    main()
