"""What stalls come from, and does the position or the board predict them?
reference/solve-time-prediction-2026-12-10.md found that press-to-press gaps
over 3 s (stalls) are 7% of Expert solve time but 75% of its log-variance,
so the board predicts Expert flow time (R^2 0.19) but not solve time (0.02),
and left open whether stalls follow the board's hard positions.

Exploratory: every game is in the 2026-12-11 extract, already used by the
solve-time and state-drift studies; games reserved for the frozen live
confirmations (ending on or after 2026-12-14 08:00 UTC) are not in it.

Games: traced Intermediate and Expert Standard games, won or lost, whose
history record has a UTC offset (so a play day, drift.play_day) and whose
trace build-stalls.js replayed (status 'replayed'); the others are counted
by reason.

- **Stall:** a press-to-press gap (any ldown or rdown to the next, as
  solve_time.py) longer than CUT_MS: 3 s primary, 2 s and 5 s secondary.
  A game's stall time is the sum of its stalls' parts after the clock
  started (when the first reveal took effect), so it never holds time
  before the game; solve_time.py's stall time counts whole gaps.
- **A stall's position:** the effective move whose interval (from the
  previous move taking effect to this one) holds the largest part of the
  stall: the position on the board for most of it. A move held down for
  seconds before its release belongs to the move it decided, not to the
  position it opened. Stalls whose largest part came before the clock
  started or after the last move are counted, unassigned.
- **A move row's position features,** all known when the position appears:
  the proven candidates on offer (next-move.js: every proven-safe covered
  square, proven mine not flagged, and ready chord, each with its proof
  level: counting, overlap, all numbers, mine total), the move number, the
  share of safe squares left, the squares the previous move opened, and
  whether the previous move was a guess (a reveal no proof offered).

Categories of a stall (exclusive, the first that applies):
1. interrupted: the page was unfocused or hidden for at least AWAY_MS of it;
2. off board: while focused, the cursor was off the grid for at least
   AWAY_MS of it;
3. no proven move: nothing proven on offer (any move is a guess);
4. whole-board proof only: the easiest proof is all numbers or mine total;
5. overlap proof only: the easiest proof uses two clues at once;
6. area switch: a counting move on offer, and the move played landed at
   least JUMP_SQUARES squares (king moves) from the previous move;
7. local, counting on offer: a counting move on offer, the move played
   within JUMP_SQUARES - 1 squares.
The same rules over a move's whole interval give every move row a category,
so each category also has a stall rate (rows holding a stall / rows).

Two primary tests, fixed before any result was read, each with a 97.5%
interval (Bonferroni over the two) from BOOTSTRAP play-day resamples:
- **P1, the position predicts stall occurrence:** per board size, games in
  finish order in solve_time's 5 blocks; blocks 3-5 are each predicted by
  fits on all earlier blocks (solve_time.split_sets 'rollingOrigin', its
  chronology check included). An L2 logistic regression (penalty L2 on
  standardized inputs, intercept unpenalized) predicts whether a move row
  holds a stall (3 s cut). Base: log move number and share of safe squares
  left. Position: base plus no-proven-move, whole-board-only, and
  overlap-only indicators, log(1 + counting candidates), log(1 + all
  candidates), log(1 + king-move distance from the previous move to the
  nearest counting candidate, 0 when none), previous move a guess, and
  log(1 + squares the previous move opened). Score: held-out log-loss per
  move pooled over both sizes; the change is position minus base in nats
  per move. The position predicts stalls if the interval lies below 0.
- **P2, the board predicts Expert game stall time:** Expert wins with board
  features (solve-boards.jsonl), in finish order in the same rolling-origin
  blocks. Target: log(1 + stall seconds). solve_time.fit_model (ridge,
  strength by forward-chaining CV inside the training wins) on its board
  groups (workload, openings, work geometry, number mix, pattern mix)
  against the training mean. Score: held-out sum of squared errors; the
  change is board minus mean as % of mean. The board predicts game stall
  time if the interval lies below 0.

Secondary and descriptive (95% intervals, no multiplicity control): each
category's share of stalls and of stall time, and its stall rate; among
stalls with a counting move on offer, the share where the move played was a
counting candidate; P1 per size and at 2 s and 5 s; P2 for Intermediate and
at 2 s and 5 s; and a two-part solve-time prediction per size (board ridge
on log flow time, plus the training wins' mean stall time) against
solve_time's board ridge on log solve time, as % change in held-out squared
error of log solve time.

Reproduction check: every win's whole-gap stall time from build-stalls.js
equals solve_time's (solve-boards.jsonl longPressGapsMs over 3 s); the
script raises otherwise. Reported too: the wins whose stalls began before
the clock started, and that time.

Usage (from analysis/mentation_eval):
  node ../solve_time/build-stalls.js data
  .venv/bin/python ../solve_time/stalls.py data data/stalls.json
"""
from __future__ import annotations

import argparse
import gzip
import json
import pathlib
import sys

import numpy as np

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent / "state_drift"))
import drift as dr  # noqa: E402
import solve_time as st  # noqa: E402

KEYS = ("16x16/40@standard", "30x16/99@standard")
EXPERT = "30x16/99@standard"
DIMS = {"16x16/40@standard": (16, 16, 40), "30x16/99@standard": (30, 16, 99)}
PRIMARY_CUT_MS = st.STALL_GAP_MS
CUTS_MS = (PRIMARY_CUT_MS, 2000, 5000)
AWAY_MS = 1000
JUMP_SQUARES = 3
COUNTING, OVERLAP = 0, 1
REVEAL = 0
CATEGORIES = ("interrupted", "off board", "no proven move", "whole-board proof only", "overlap proof only",
              "area switch", "local, counting on offer")
L2 = 1.0
BOOTSTRAP = 2000
SEED = 20261215
PRIMARY_LEVEL = 1 - 0.05 / 2
SECONDARY_LEVEL = 0.95
BASE_FEATURES = ("log move number", "share of safe squares left")
POSITION_FEATURES = BASE_FEATURES + ("no proven move", "whole-board proof only", "overlap proof only",
                                     "log(1+counting candidates)", "log(1+candidates)",
                                     "log(1+distance to nearest counting candidate)", "previous move a guess",
                                     "log(1+squares the previous move opened)")
# build-stalls.js row and gap columns.
R_K, R_PREV_T, R_T, R_KIND, R_TARGET, R_INDEX, R_PREV_INDEX, R_PREV_KIND, R_REM_SAFE, R_PREV_OPENED, \
    R_UNFOCUSED, R_OFF_BOARD, R_CANDS = range(13)
G_START, G_END, G_ROW_K, G_UNFOCUSED, G_OFF_BOARD, G_PRE_GAME = range(6)


def king_distance(a: int, b: int, width: int) -> int:
    return max(abs(a % width - b % width), abs(a // width - b // width))


def position(row: list, width: int) -> dict:
    """A move row's candidate summary: easiest level (-1 when nothing is
    proven), counting and total candidate counts, the distance from the
    previous move to the nearest counting candidate (0 when none), and
    whether the move played was a counting candidate and a jump."""
    flat = row[R_CANDS]
    idx, lev = flat[0::2], flat[1::2]
    counting = [i for i, lv in zip(idx, lev) if lv == COUNTING]
    played = [lv for i, lv in zip(idx, lev) if i == row[R_INDEX]]
    return {"easiest": min(lev) if lev else -1, "counting": len(counting), "all": len(idx),
            "nearestCounting": min((king_distance(row[R_PREV_INDEX], i, width) for i in counting), default=0),
            "playedCounting": row[R_TARGET] >= 0 and COUNTING in played,
            "jump": king_distance(row[R_PREV_INDEX], row[R_INDEX], width) >= JUMP_SQUARES}


def category(unfocused_ms: float, off_board_ms: float, pos: dict) -> str:
    if unfocused_ms >= AWAY_MS:
        return "interrupted"
    if off_board_ms >= AWAY_MS:
        return "off board"
    if pos["easiest"] == -1:
        return "no proven move"
    if pos["easiest"] > OVERLAP:
        return "whole-board proof only"
    if pos["easiest"] == OVERLAP:
        return "overlap proof only"
    return "area switch" if pos["jump"] else "local, counting on offer"


def row_features(rows: list[list], key: str) -> np.ndarray:
    """Per move row, POSITION_FEATURES in order."""
    width, height, mines = DIMS[key]
    safe = width * height - mines
    out = []
    for j, r in enumerate(rows):
        pos = position(r, width)
        prev_guess = j > 0 and rows[j - 1][R_TARGET] == -1 and rows[j - 1][R_KIND] == REVEAL
        out.append([np.log(r[R_K]), r[R_REM_SAFE] / safe, pos["easiest"] == -1, pos["easiest"] > OVERLAP,
                    pos["easiest"] == OVERLAP, np.log1p(pos["counting"]), np.log1p(pos["all"]),
                    np.log1p(pos["nearestCounting"]), prev_guess, np.log1p(r[R_PREV_OPENED])])
    return np.array(out, dtype=np.float64).reshape(-1, len(POSITION_FEATURES))


def stall_rows(rows: list[list], gaps: list[list], cut_ms: int) -> np.ndarray:
    """Per move row, whether a stall is assigned to it (its interval holds the stall's largest part)."""
    held = {g[G_ROW_K] for g in gaps if g[G_END] - g[G_START] > cut_ms and g[G_ROW_K] >= 1}
    return np.array([r[R_K] in held for r in rows], dtype=bool)


def stall_ms(gaps: list[list], cut_ms: int) -> float:
    """The game's stall time: its stalls' parts after the clock started."""
    return float(sum(g[G_END] - g[G_START] - g[G_PRE_GAME] for g in gaps if g[G_END] - g[G_START] > cut_ms))


def whole_stall_ms(gaps: list[list], cut_ms: int) -> float:
    """solve_time.py's stall time: whole gaps, including any time before the clock started."""
    return float(sum(g[G_END] - g[G_START] for g in gaps if g[G_END] - g[G_START] > cut_ms))


def fit_logistic(x: np.ndarray, y: np.ndarray, l2: float) -> np.ndarray:
    """Coefficients (intercept first) of L2-penalized logistic regression, by Newton steps."""
    a = np.column_stack([np.ones(len(x)), x])
    pen = np.r_[0.0, np.full(x.shape[1], l2)]
    w = np.zeros(a.shape[1])
    for _ in range(100):
        p = 1.0 / (1.0 + np.exp(-(a @ w)))
        grad = a.T @ (p - y) + pen * w
        hess = (a.T * (p * (1.0 - p))) @ a + np.diag(pen)
        step = np.linalg.solve(hess, grad)
        w -= step
        if np.max(np.abs(step)) < 1e-10:
            return w
    raise ValueError("logistic fit did not converge in 100 Newton steps")


def log_loss(w: np.ndarray, x: np.ndarray, y: np.ndarray) -> np.ndarray:
    z = w[0] + x @ w[1:]
    return np.logaddexp(0.0, z) - y * z


def standardized(train: np.ndarray, other: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    mean, sd = train.mean(axis=0), train.std(axis=0)
    if not np.all(sd > 0):
        raise ValueError(f"a training input has no spread: {sd}")
    return (train - mean) / sd, (other - mean) / sd


def ratio_ci(days: np.ndarray, num: np.ndarray, den: np.ndarray, rng: np.random.Generator, level: float,
             scale: float = 1.0) -> dict:
    """scale * sum(num) / sum(den), with an interval from play-day resamples."""
    uniq, inv = np.unique(days, return_inverse=True)
    n_day = np.bincount(inv, weights=num, minlength=len(uniq))
    d_day = np.bincount(inv, weights=den, minlength=len(uniq))
    draws = rng.integers(0, len(uniq), size=(BOOTSTRAP, len(uniq)))
    d_boot = d_day[draws].sum(axis=1)
    if not np.all(d_boot != 0):
        raise ValueError("a resample has a zero denominator; the ratio is undefined")
    boot = scale * n_day[draws].sum(axis=1) / d_boot
    tail = 100 * (1 - level) / 2
    lo, hi = np.percentile(boot, [tail, 100 - tail])
    return {"value": float(scale * num.sum() / den.sum()), "ci": [float(lo), float(hi)], "level": level}


def load_games(data_dir: pathlib.Path, history: dict) -> tuple[list[dict], dict]:
    """Replayed games with a play day, in finish order per size, and counts of those left out by reason."""
    records = {(key, int(r["endedAt"])): r for key in KEYS for r in history[key]}
    games, left_out = [], {}
    with gzip.open(data_dir / "stall-moves.jsonl.gz", "rt") as f:
        for line in f:
            g = json.loads(line)
            rec = records.get((g["key"], g["endedAt"]))
            reason = ("no history record" if rec is None else "no UTC offset" if "utcOffsetMin" not in rec
                      else None if g["status"] == "replayed" else g["status"])
            if reason is not None:
                left_out[f"{g['key']}: {reason}"] = left_out.get(f"{g['key']}: {reason}", 0) + 1
                continue
            games.append(g | {"day": dr.play_day(rec), "started": g["endedAt"] - int(rec["timeMs"])})
    games.sort(key=lambda g: (g["key"], g["endedAt"]))
    return games, left_out


def attribution(games: list[dict], cut_ms: int, rng: np.random.Generator) -> dict:
    """Each category's share of stalls and stall time, its stall rate over
    move rows, and the unassigned stalls."""
    s_cat, s_ms, s_day, s_counting_played = [], [], [], []
    r_cat, r_stall, r_day = [], [], []
    unassigned = {"mostly before the clock started": [0, 0.0], "mostly after the last move": [0, 0.0]}
    for g in games:
        width = DIMS[g["key"]][0]
        by_k = {r[R_K]: r for r in g["rows"]}
        held = stall_rows(g["rows"], g["gaps"], cut_ms)
        for r, s in zip(g["rows"], held):
            r_cat.append(category(r[R_UNFOCUSED], r[R_OFF_BOARD], position(r, width)))
            r_stall.append(s)
            r_day.append(g["day"])
        for gap in g["gaps"]:
            ms = gap[G_END] - gap[G_START]
            if ms <= cut_ms:
                continue
            if gap[G_ROW_K] < 1:
                u = unassigned["mostly before the clock started" if gap[G_ROW_K] == 0 else "mostly after the last move"]
                u[0] += 1
                u[1] += ms
                continue
            pos = position(by_k[gap[G_ROW_K]], width)
            s_cat.append(category(gap[G_UNFOCUSED], gap[G_OFF_BOARD], pos))
            s_ms.append(ms)
            s_day.append(g["day"])
            s_counting_played.append(pos["playedCounting"] if pos["easiest"] == COUNTING else None)
    s_cat, s_ms, s_day = np.array(s_cat), np.array(s_ms, dtype=np.float64), np.array(s_day, dtype=object)
    r_cat, r_stall, r_day = np.array(r_cat), np.array(r_stall, dtype=np.float64), np.array(r_day, dtype=object)
    ones = np.ones(len(s_cat))
    out = {"stalls": int(len(s_cat)), "stallSeconds": float(s_ms.sum() / 1000), "moveRows": int(len(r_cat)),
           "overallStallRate": ratio_ci(r_day, r_stall, np.ones(len(r_stall)), rng, SECONDARY_LEVEL),
           "unassigned": {k: {"stalls": v[0], "seconds": v[1] / 1000} for k, v in unassigned.items()},
           "byCategory": {}}
    for c in CATEGORIES:
        in_s, in_r = (s_cat == c).astype(np.float64), r_cat == c
        out["byCategory"][c] = {
            "stalls": int(in_s.sum()), "moveRows": int(in_r.sum()),
            "shareOfStalls": ratio_ci(s_day, in_s, ones, rng, SECONDARY_LEVEL),
            "shareOfStallTime": ratio_ci(s_day, in_s * s_ms, s_ms, rng, SECONDARY_LEVEL),
            "stallRate": (ratio_ci(r_day[in_r], r_stall[in_r], np.ones(int(in_r.sum())), rng, SECONDARY_LEVEL)
                          if in_r.any() else None)}
    played = np.array([p is not None for p in s_counting_played], dtype=bool)
    out["countingOnOfferStalls"] = int(played.sum())
    out["countingOnOfferPlayedCounting"] = (ratio_ci(
        s_day[played], np.array([p for p in s_counting_played if p is not None], dtype=np.float64),
        np.ones(int(played.sum())), rng, SECONDARY_LEVEL) if played.any() else None)
    return out


def occurrence(games: list[dict], keys: tuple[str, ...], cut_ms: int, rng: np.random.Generator, level: float) -> dict:
    """P1: held-out log-loss of stall occurrence, position minus base."""
    base_cols = [POSITION_FEATURES.index(f) for f in BASE_FEATURES]
    diff, days, per_key = [], [], {}
    for key in keys:
        kg = [g for g in games if g["key"] == key]
        feats = [row_features(g["rows"], key) for g in kg]
        ys = [stall_rows(g["rows"], g["gaps"], cut_ms).astype(np.float64) for g in kg]
        folds = st.split_sets(len(kg))["rollingOrigin"]
        st.check_chronological(np.array([g["started"] for g in kg]), np.array([g["endedAt"] for g in kg]), folds,
                               f"{key} stall occurrence")
        ll = {"base": [], "position": []}
        for tr, te in folds:
            x_tr, x_te = np.vstack([feats[i] for i in tr]), np.vstack([feats[i] for i in te])
            y_tr, y_te = np.concatenate([ys[i] for i in tr]), np.concatenate([ys[i] for i in te])
            for name, cols in (("base", base_cols), ("position", list(range(len(POSITION_FEATURES))))):
                xs_tr, xs_te = standardized(x_tr[:, cols], x_te[:, cols])
                ll[name].append(log_loss(fit_logistic(xs_tr, y_tr, L2), xs_te, y_te))
            days.append(np.concatenate([np.full(len(feats[i]), kg[i]["day"], dtype=object) for i in te]))
        base, pos = np.concatenate(ll["base"]), np.concatenate(ll["position"])
        diff.append(pos - base)
        held_y = np.concatenate([ys[i] for _, te in folds for i in te])
        per_key[key] = {"heldOutMoves": int(len(base)), "heldOutStallRate": float(held_y.mean()),
                        "logLossBase": float(base.mean()), "logLossPosition": float(pos.mean())}
    diff, days = np.concatenate(diff), np.concatenate(days)
    return {"change": ratio_ci(days, diff, np.ones(len(diff)), rng, level), "byKey": per_key}


def check_stall_match(boards: list[dict], joined: list[dict]) -> None:
    """Raise unless each win's whole-gap stall time from build-stalls.js equals solve_time's."""
    for b, g in zip(boards, joined, strict=True):
        if whole_stall_ms(g["gaps"], PRIMARY_CUT_MS) != sum(v for v in b["longPressGapsMs"] if v > PRIMARY_CUT_MS):
            raise ValueError(f"{b['key']} win {b['endedAt']}: stall time differs from solve-boards.jsonl")


def board_design(boards: list[dict], games: list[dict], history: dict, key: str) -> tuple[list[dict], np.ndarray, np.ndarray]:
    """One size's wins that have board features and a replayed game with a
    play day, in finish order: the joined games, the board columns of
    solve_time.key_design, and the wins' solve times."""
    by_end = {g["endedAt"]: g for g in games if g["key"] == key and g["outcome"] == "win"}
    kept = [b for b in boards if b["key"] == key and b["endedAt"] in by_end]
    wins = [r for r in history[key] if r["outcome"] == "win"]
    kept, x, _, groups = st.key_design(kept, wins)
    joined = [by_end[b["endedAt"]] for b in kept]
    check_stall_match(kept, joined)
    cols = np.isin(np.array(groups), st.BOARD_GROUPS)
    return joined, x[:, cols], np.array([b["timeMs"] for b in kept], dtype=np.float64)


def ridge_predictions(x: np.ndarray, y: np.ndarray, folds: list) -> np.ndarray:
    preds = []
    for tr, te in folds:
        model = st.fit_model(x[tr], y[tr])
        _, xs_te = st.standardize(x[tr], x[te])
        preds.append(model["intercept"] + xs_te @ model["beta"])
    return np.concatenate(preds)


def game_stall(joined: list[dict], x: np.ndarray, cut_ms: int, rng: np.random.Generator, level: float) -> dict:
    """P2: held-out squared error of log(1 + stall seconds), board minus the training mean, as %."""
    y = np.log1p(np.array([stall_ms(g["gaps"], cut_ms) for g in joined]) / 1000)
    folds = st.split_sets(len(joined))["rollingOrigin"]
    st.check_chronological(np.array([g["started"] for g in joined]), np.array([g["endedAt"] for g in joined]),
                           folds, "game stall time")
    test = np.concatenate([te for _, te in folds])
    mean = np.concatenate([np.full(len(te), y[tr].mean()) for tr, te in folds])
    board = ridge_predictions(x, y, folds)
    days = np.array([joined[i]["day"] for i in test], dtype=object)
    se_mean, se_board = (y[test] - mean) ** 2, (y[test] - board) ** 2
    return {"heldOutWins": int(len(test)), "winsWithAStall": float((y[test] > 0).mean()),
            "change": ratio_ci(days, se_board - se_mean, se_mean, rng, level, scale=100.0)}


def two_part(joined: list[dict], x: np.ndarray, solve: np.ndarray, rng: np.random.Generator) -> dict:
    """Board ridge on log flow time plus the training mean stall time,
    against the board ridge on log solve time: % change in held-out squared
    error of log solve time."""
    stalls = np.array([stall_ms(g["gaps"], PRIMARY_CUT_MS) for g in joined])
    folds = st.split_sets(len(joined))["rollingOrigin"]
    test = np.concatenate([te for _, te in folds])
    if not np.all(solve > stalls):
        raise ValueError("a win's stall time is not below its solve time")
    direct = ridge_predictions(x, np.log(solve), folds)
    flow = ridge_predictions(x, np.log(solve - stalls), folds)
    mean_stall = np.concatenate([np.full(len(te), stalls[tr].mean()) for tr, te in folds])
    combined = np.log(np.exp(flow) + mean_stall)
    actual = np.log(solve[test])
    days = np.array([joined[i]["day"] for i in test], dtype=object)
    se_direct, se_two = (actual - direct) ** 2, (actual - combined) ** 2
    return {"heldOutWins": int(len(test)), "r2LogDirect": st.r2(direct, actual), "r2LogTwoPart": st.r2(combined, actual),
            "change": ratio_ci(days, se_two - se_direct, se_direct, rng, SECONDARY_LEVEL, scale=100.0)}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("data_dir", type=pathlib.Path)
    parser.add_argument("out_json", type=pathlib.Path)
    args = parser.parse_args()
    history = json.loads((args.data_dir / "history.json").read_text())
    games, left_out = load_games(args.data_dir, history)
    boards = [json.loads(line) for line in (args.data_dir / "solve-boards.jsonl").read_text().splitlines()]
    rng = np.random.default_rng(SEED)
    designs = {key: board_design(boards, games, history, key) for key in KEYS}
    report = {
        "definitions": {"cutsMs": list(CUTS_MS), "primaryCutMs": PRIMARY_CUT_MS, "awayMs": AWAY_MS,
                        "jumpSquares": JUMP_SQUARES, "categories": list(CATEGORIES), "l2": L2,
                        "positionFeatures": list(POSITION_FEATURES), "baseFeatures": list(BASE_FEATURES),
                        "boardGroups": list(st.BOARD_GROUPS), "bootstrap": BOOTSTRAP, "bootstrapUnit": "playDay",
                        "seed": SEED, "primaryLevel": PRIMARY_LEVEL, "secondaryLevel": SECONDARY_LEVEL},
        "games": {key: {"games": sum(g["key"] == key for g in games),
                        "wins": sum(g["key"] == key and g["outcome"] == "win" for g in games),
                        "winsWithBoards": len(designs[key][0]),
                        "winsWithStallTimeBeforeTheClock": sum(
                            whole_stall_ms(g["gaps"], PRIMARY_CUT_MS) > stall_ms(g["gaps"], PRIMARY_CUT_MS)
                            for g in designs[key][0]),
                        "stallSecondsBeforeTheClock": sum(
                            whole_stall_ms(g["gaps"], PRIMARY_CUT_MS) - stall_ms(g["gaps"], PRIMARY_CUT_MS)
                            for g in designs[key][0]) / 1000} for key in KEYS},
        "leftOut": left_out,
        "primary": {
            "P1 position predicts stall occurrence": occurrence(games, KEYS, PRIMARY_CUT_MS, rng, PRIMARY_LEVEL),
            "P2 board predicts Expert game stall time": game_stall(designs[EXPERT][0], designs[EXPERT][1],
                                                                   PRIMARY_CUT_MS, rng, PRIMARY_LEVEL)},
        "attribution": {str(cut): {key: attribution([g for g in games if g["key"] == key], cut, rng) for key in KEYS}
                        for cut in CUTS_MS},
        "occurrence": {str(cut): {key: occurrence(games, (key,), cut, rng, SECONDARY_LEVEL) for key in KEYS}
                       for cut in CUTS_MS},
        "gameStall": {str(cut): {key: game_stall(designs[key][0], designs[key][1], cut, rng, SECONDARY_LEVEL)
                                 for key in KEYS} for cut in CUTS_MS},
        "twoPartSolveTime": {key: two_part(*designs[key], rng) for key in KEYS},
    }
    args.out_json.write_text(json.dumps(report, indent=1) + "\n")
    for name, r in report["primary"].items():
        c = r["change"]
        print(f"{name}: {c['value']:+.4f} [{c['ci'][0]:+.4f}, {c['ci'][1]:+.4f}] ({c['level']:.3f})")
    for key in KEYS:
        a = report["attribution"][str(PRIMARY_CUT_MS)][key]
        print(f"{key}: {a['stalls']} stalls, {a['stallSeconds']:.0f} s; unassigned {a['unassigned']}")
        for c, v in a["byCategory"].items():
            print(f"   {c:<26} stalls {v['shareOfStalls']['value']:.2f}  time {v['shareOfStallTime']['value']:.2f}"
                  f"  rate {'-' if v['stallRate'] is None else format(v['stallRate']['value'], '.4f')}")


if __name__ == "__main__":
    main()
