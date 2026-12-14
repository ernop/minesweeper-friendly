"""Internal-state drift: how speed, chunk size, detours, move predictability,
and error modes vary with the play day, the time of day, the point in a
session, and the previous game's result.

Inputs in DATA_DIR (see NOTES.md): history.json, play-spans.json, and
steps.jsonl.gz (analysis/mentation_eval), solve-boards.jsonl (analysis/solve_time),
style-wins.jsonl (build-style.js).

Games: every Standard Beginner/Intermediate/Expert game whose record carries
its local UTC offset (2026-09-26 on). Per-game outcomes:
- wins with a trace: flow-time residual of the solve-time board model,
  share of the time in stalls, mean chunk length, detour rate;
- games with a trace: next-move top-1 rate and think-time residual (log
  press gap minus the timing model's prediction for that move);
- games with a decided stuck episode (analysis/mentation_eval/patterns.py:
  no counting reveal or ready chord, but a harder pattern proves a safe
  square): the share of those episodes in which the player found a pattern;
- all games: loss, misclicks per 100 board-changing clicks, no-op share.
Model residuals are cross-fitted: each of CROSS_FOLDS time-ordered blocks is
predicted by a model fit on the other blocks, so no game is scored by a model
that saw it.

Analyses:
- ``effects``: one least-squares fit per outcome on board size, a linear time
  trend, the local time-of-day band, minutes into the session, the session's
  total length, and the previous game's result; 95% intervals by resampling
  play days.
- ``carryover``: correlation of each game's outcome with the mean of the
  earlier games on the same play day, against the mean of the previous play
  day (only games finished before the game started are used, so both are
  known before the game).
- ``heldOutState``: whether facts known when a game starts improve
  rolling-origin solve-time prediction over the board model: the clock and
  session (time-of-day band, minutes and games into the session, previous
  result), or how the same day's earlier wins ran.
- ``patternDays``: whether stuck-episode find rates differ between play days
  more than chance, pooling each day's episodes (per-game shares rest on a
  few episodes, which hides a day state from ``carryover``): the spread of
  day rates around each size's rate, against games shuffled between days of
  the same size (PERMUTATIONS draws).
- ``withinGame``: next-move top-1, think time, and no-op clicks before a
  move by how far into the game it is, and in the moves before the final
  move, each game against itself.
- player state tags go to a separate file (STATE_TAGS_OUT) that stays in the
  data folder.
"""
from __future__ import annotations

import gzip
import json
import pathlib
import sys
from datetime import date, datetime, timedelta, timezone

import numpy as np

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "solve_time"))
sys.path.insert(0, str(HERE.parent / "mentation_eval"))
import evaluate as ev  # noqa: E402
import patterns as pt  # noqa: E402
import solve_time as st  # noqa: E402

KEYS = st.KEYS
SESSION_BREAK_MS = 15 * 60_000
# No game starts between 04:00 and 06:00 local, so a play day runs from 04:00
# to 04:00 and late-night play belongs to the evening before it.
DAY_START_HOUR = 4
HOUR_BANDS = (("04-10", 4, 10), ("10-14", 10, 14), ("14-18", 14, 18), ("18-22", 18, 22), ("22-04", 22, 28))
MINUTE_BANDS = (("0-5", 0, 5), ("5-30", 5, 30), ("30-60", 30, 60), ("60-120", 60, 120), ("120+", 120, np.inf))
SESSION_BANDS = (("under 30 min", 0, 30), ("30-120 min", 30, 120), ("120+ min", 120, np.inf))
PREVIOUS = ("previous won", "previous lost", "first of session")
FACTOR_LEVELS = {"hourBand": tuple(b[0] for b in HOUR_BANDS), "minuteBand": tuple(b[0] for b in MINUTE_BANDS),
                 "sessionBand": tuple(b[0] for b in SESSION_BANDS), "previous": PREVIOUS}
TREND_DAYS = 30
SAFE_SQUARES = {k: int(k.split("x")[0]) * int(k.split("x")[1].split("/")[0]) - int(k.split("/")[1].split("@")[0])
               for k in KEYS}
# How far into the game a move is: the share of safe squares already open.
PROGRESS_BANDS = (("first third", 0.0, 1 / 3), ("middle third", 1 / 3, 2 / 3), ("last third", 2 / 3, 1.0))
LEAD_IN_MOVES = 5
MOVE_MEASURES = (("next-move top-1", False), ("think time", True), ("no-op before", False))
CROSS_FOLDS = 5
MIN_SCORED_MOVES = 10
MIN_EARLIER_TODAY = 3
MIN_TAG_GAMES = 100
BOOTSTRAP = 2000
BOOTSTRAP_SEED = 20261210
STATE_TAGS_OUT = "drift-state-tags.json"
PERMUTATIONS = 2000

OUTCOMES = (
    # name, unit, log scale (effects reported as percent)
    ("flow speed", "% slower", True),
    ("stall share", "pct points", False),
    ("chunk length", "moves", False),
    ("detour rate", "pct points", False),
    ("next-move top-1", "pct points", False),
    ("think time", "% slower", True),
    ("loss", "pct points", False),
    ("misclicks", "per 100 clicks", False),
    ("no-op share", "pct points", False),
    ("pattern found", "pct points", False),
)
PERCENT_POINTS = {"stall share", "detour rate", "next-move top-1", "loss", "no-op share", "pattern found"}


def band(value: float, bands) -> str:
    for label, lo, hi in bands:
        if lo <= value < hi:
            return label
    raise ValueError(f"{value} is outside every band {bands}")


def local_start(record: dict) -> datetime:
    start_ms = record["endedAt"] - record["timeMs"]
    return datetime.fromtimestamp(start_ms / 1000, timezone(timedelta(minutes=record["utcOffsetMin"])))


def play_day(record: dict) -> str:
    """The local date of the game's start, with the day turning at DAY_START_HOUR."""
    return (local_start(record) - timedelta(hours=DAY_START_HOUR)).date().isoformat()


def finish_play_day(record: dict) -> str:
    """The local date of the game's finish, with the day turning at DAY_START_HOUR."""
    end = datetime.fromtimestamp(record["endedAt"] / 1000, timezone(timedelta(minutes=record["utcOffsetMin"])))
    return (end - timedelta(hours=DAY_START_HOUR)).date().isoformat()


def play_day_end_ms(day: str, utc_offset_min: int) -> int:
    """When play day ``day`` ends: DAY_START_HOUR local on the next calendar day, as UTC ms."""
    d = date.fromisoformat(day) + timedelta(days=1)
    tz = timezone(timedelta(minutes=utc_offset_min))
    return int(datetime(d.year, d.month, d.day, DAY_START_HOUR, tzinfo=tz).timestamp() * 1000)


def session_table(history: dict, spans: list[dict]) -> dict[tuple[str, int], dict]:
    """Session facts per (mode, endedAt) finished game.

    A session is a run of play intervals with at most SESSION_BREAK_MS idle
    between them: every finished game of any mode, and every board put into
    play (play spans, abandoned ones included; recorded since 2026-10-12).
    ``index`` orders the session's finished games by finish time. With two
    tabs, games can overlap, so the facts known when a game starts count only
    games that finished by then: ``finishedBefore`` and ``previous`` (the
    result of the last of them)."""
    intervals = [(r["endedAt"] - r["timeMs"], r["endedAt"], (mode, r["endedAt"], r["outcome"]))
                 for mode, recs in history.items() for r in recs]
    intervals += [(sp["startedAt"], sp["lastSeenAt"] if sp["endedAt"] is None else sp["endedAt"], None)
                  for sp in spans]
    intervals.sort(key=lambda iv: (iv[0], iv[1]))
    out, members = {}, []

    def close(group):
        start = group[0][0]
        length_min = (max(iv[1] for iv in group) - start) / 60000
        games = sorted((iv for iv in group if iv[2] is not None), key=lambda iv: (iv[1], iv[2][0]))
        for i, (game_start, _, (mode, ended, _)) in enumerate(games):
            # Games sort by finish, so those finished by this start are a prefix.
            done = 0
            while done < i and games[done][1] <= game_start:
                done += 1
            out[(mode, ended)] = {
                "session": start, "index": i, "finishedBefore": done, "minutesIn": (game_start - start) / 60000,
                "sessionMinutes": length_min, "previous": PREVIOUS[2] if done == 0 else
                (PREVIOUS[1] if games[done - 1][2][2] == "loss" else PREVIOUS[0])}

    last_end = None
    for iv in intervals:
        if last_end is not None and iv[0] - last_end > SESSION_BREAK_MS:
            close(members)
            members = []
        members.append(iv)
        last_end = iv[1] if last_end is None else max(last_end, iv[1])
    close(members)
    return out


def session_days(history: dict, sessions: dict) -> dict[tuple[str, int], str]:
    """Per (mode, endedAt) finished game: the play day of its session's first
    finished game, for sessions whose first game has a recorded UTC offset."""
    first = {s["session"]: game for game, s in sessions.items() if s["index"] == 0}
    record = {(mode, r["endedAt"]): r for mode, recs in history.items() for r in recs}
    day = {sid: play_day(record[g]) for sid, g in first.items() if "utcOffsetMin" in record[g]}
    return {game: day[s["session"]] for game, s in sessions.items() if s["session"] in day}


def contiguous_folds(order_keys: np.ndarray) -> np.ndarray:
    """Fold per item: CROSS_FOLDS equal time-ordered blocks of the unique keys."""
    uniq = np.unique(order_keys)
    fold_of = (np.arange(len(uniq)) * CROSS_FOLDS) // len(uniq)
    return fold_of[np.searchsorted(uniq, order_keys)]


def board_residuals(boards: list[dict]) -> dict[int, dict]:
    """Cross-fitted log flow-time residual of the board model, plus stall share, per win."""
    boards = sorted(boards, key=lambda b: b["endedAt"])
    ended = np.array([b["endedAt"] for b in boards])
    solve_ms = np.array([b["timeMs"] for b in boards], dtype=np.float64)
    stall_ms = np.array([sum(g for g in b["longPressGapsMs"] if g > st.STALL_GAP_MS) for b in boards], dtype=np.float64)
    feats = [st.board_features(b) for b in boards]
    x = np.array([[v for _, _, v in f] for f in feats], dtype=np.float64)
    y = np.log(solve_ms - stall_ms)
    fold = contiguous_folds(ended)
    resid = np.empty(len(y))
    for k in range(CROSS_FOLDS):
        tr, te = fold != k, fold == k
        model = st.fit_model(x[tr], y[tr])
        _, xs_te = st.standardize(x[tr], x[te])
        resid[te] = y[te] - (model["intercept"] + xs_te @ model["beta"])
    return {int(e): {"flow speed": float(r), "stall share": float(s / t)}
            for e, r, s, t in zip(ended, resid, stall_ms, solve_ms)}


def move_residuals(rows: ev.Rows) -> tuple[dict[int, dict], dict[str, np.ndarray]]:
    """Cross-fitted next-move top-1 rate and mean think-time log residual per
    game, and the per-move values (nan where a move is not scored)."""
    fold = contiguous_folds(rows.game)
    x, _, _, row_of = ev.logit_features(rows)
    hit = np.full(len(rows.k), np.nan)
    for k in range(CROSS_FOLDS):
        w = ev.fit_logit(rows, x, row_of, fold != k)
        sel = np.flatnonzero((fold == k) & (rows.target >= 0))
        a, b = rows.offsets[sel], rows.offsets[sel + 1]
        take = np.concatenate([np.arange(i, j) for i, j in zip(a, b)])
        scores = np.zeros(len(rows.c_index))
        scores[take] = x[take].astype(np.float64) @ w
        hit[sel] = ev.rank_of_target(scores, rows, sel) == 1
    del x
    valid = np.isfinite(rows.gap) & (rows.gap >= ev.MIN_GAP_MS) & (rows.gap <= ev.MAX_GAP_MS)
    tx, _ = ev.timing_features(rows, True)
    think = np.full(len(rows.k), np.nan)
    for k in range(CROSS_FOLDS):
        tr, te = valid & (fold != k), valid & (fold == k)
        beta = ev.fit_ridge(tx[tr], np.log(rows.gap[tr]))
        think[te] = np.log(rows.gap[te]) - tx[te] @ beta
    out = {}
    for g in np.unique(rows.game):
        sel = rows.game == g
        h, t = hit[sel], think[sel]
        entry = {}
        if np.isfinite(h).sum() >= MIN_SCORED_MOVES:
            entry["next-move top-1"] = float(np.nanmean(h))
        if np.isfinite(t).sum() >= MIN_SCORED_MOVES:
            entry["think time"] = float(np.nanmean(t))
        out[int(g)] = entry
    safe_total = SAFE_SQUARES[rows.key]
    per_move = {"game": rows.game, "progress": 1 - rows.rem_safe / safe_total,
                "next-move top-1": hit, "think time": think, "no-op before": (rows.noops > 0).astype(float)}
    return out, per_move


def game_table(data_dir: pathlib.Path) -> list[dict]:
    history = json.loads((data_dir / "history.json").read_text())
    sessions = session_table(history, json.loads((data_dir / "play-spans.json").read_text()))
    boards: dict[str, list[dict]] = {k: [] for k in KEYS}
    for line in (data_dir / "solve-boards.jsonl").read_text().splitlines():
        b = json.loads(line)
        boards[b["key"]].append(b)
    style = {}
    for line in (data_dir / "style-wins.jsonl").read_text().splitlines():
        s = json.loads(line)
        style[(s["key"], s["endedAt"])] = s
    per_win = {k: board_residuals(boards[k]) for k in KEYS}
    rows_by_key = ev.load(data_dir)
    per_move, moves, found_share = {}, {}, {}
    for k in KEYS:
        rows = rows_by_key[k]
        per_move[k], moves[k] = move_residuals(rows)
        lost = {r["endedAt"] for r in history[k] if r["outcome"] == "loss"}
        eps, _ = pt.episodes(rows, lost, pt.release_spread(rows, ev.WIDTHS[k]))
        tally: dict[int, list[int]] = {}
        for e in eps:
            if e["result"] != pt.LEFT:
                tally.setdefault(e["game"], []).append(e["result"] == pt.FOUND)
        found_share[k] = {game: (int(np.sum(v)), len(v)) for game, v in tally.items()}
        del rows_by_key[k]
    games = []
    for key in KEYS:
        for r in history[key]:
            if "utcOffsetMin" not in r:
                continue
            start = local_start(r)
            day_hour = start.hour if start.hour >= DAY_START_HOUR else start.hour + 24
            s = sessions[(key, r["endedAt"])]
            clicks = r["boardChangingClicks"] + r["noOpClicks"]
            g = {
                "key": key, "endedAt": r["endedAt"], "startedAt": r["endedAt"] - r["timeMs"], "states": r["states"],
                "day": play_day(r),
                "hourBand": band(day_hour, HOUR_BANDS), "session": s["session"], "finishedBefore": s["finishedBefore"],
                "minutesIn": s["minutesIn"], "minuteBand": band(s["minutesIn"], MINUTE_BANDS),
                "sessionBand": band(s["sessionMinutes"], SESSION_BANDS), "previous": s["previous"],
                "y": {"loss": float(r["outcome"] == "loss")},
            }
            if r["boardChangingClicks"] > 0:
                g["y"]["misclicks"] = 100 * r["misclicks"] / r["boardChangingClicks"]
            if clicks > 0:
                g["y"]["no-op share"] = r["noOpClicks"] / clicks
            if r["outcome"] == "win" and r["endedAt"] in per_win[key]:
                g["y"].update(per_win[key][r["endedAt"]])
                sw = style[(key, r["endedAt"])]
                if sw["chunkCount"] > 0:
                    g["y"]["chunk length"] = sw["chunkMoves"] / sw["chunkCount"]
                if sw["moves"] > 0:
                    g["y"]["detour rate"] = sw["detourMoves"] / sw["moves"]
            if r["endedAt"] in per_move[key]:
                g["y"].update(per_move[key][r["endedAt"]])
            if r["endedAt"] in found_share[key]:
                g["patternEpisodes"] = found_share[key][r["endedAt"]]
                g["y"]["pattern found"] = g["patternEpisodes"][0] / g["patternEpisodes"][1]
            games.append(g)
    games.sort(key=lambda g: g["endedAt"])
    outcome_of = {(k, r["endedAt"]): r["outcome"] for k in KEYS for r in history[k]}
    return games, moves, outcome_of


def design(games: list[dict], extra: list[tuple[str, np.ndarray]] = ()) -> tuple[np.ndarray, list[str], dict]:
    """Columns: intercept, size, trend, then one dummy per non-reference level of
    each factor. The reference level is the factor's most common level."""
    first_day = datetime.fromisoformat(min(g["day"] for g in games))
    cols = [np.ones(len(games))]
    names = ["intercept"]
    for k in KEYS[1:]:
        cols.append(np.array([g["key"] == k for g in games], dtype=float))
        names.append(f"size {k}")
    cols.append(np.array([(datetime.fromisoformat(g["day"]) - first_day).days / TREND_DAYS for g in games]))
    names.append(f"trend per {TREND_DAYS} days")
    references = {}
    for factor, levels in FACTOR_LEVELS.items():
        values = [g[factor] for g in games]
        undeclared = set(values) - set(levels)
        if undeclared:
            raise ValueError(f"{factor} values {sorted(undeclared)} are not in FACTOR_LEVELS")
        ref = max(levels, key=values.count)
        references[factor] = ref
        for level in levels:
            if level != ref:
                cols.append(np.array([v == level for v in values], dtype=float))
                names.append(f"{factor}={level}")
    for name, col in extra:
        cols.append(col)
        names.append(name)
    return np.stack(cols, axis=1), names, references


def report_scale(outcome: str, log_scale: bool, b: np.ndarray) -> np.ndarray:
    if log_scale:
        return 100 * (np.exp(b) - 1)
    return 100 * b if outcome in PERCENT_POINTS else b


def effects(games: list[dict], rng: np.random.Generator, tag_columns: list[tuple[str, np.ndarray]] = ()) -> dict:
    out = {}
    for outcome, unit, log_scale in OUTCOMES:
        idx = np.array([i for i, g in enumerate(games) if outcome in g["y"]])
        sub = [games[i] for i in idx]
        x, names, references = design(sub, [(n, c[idx]) for n, c in tag_columns])
        y = np.array([g["y"][outcome] for g in sub])
        keep = x[:, 1:].std(axis=0) > 0
        keep = np.r_[True, keep]
        x, names = x[:, keep], [n for n, k in zip(names, keep) if k]
        beta = np.linalg.lstsq(x, y, rcond=None)[0]
        days = np.array([g["day"] for g in sub])
        uniq = np.unique(days)
        members = [np.flatnonzero(days == d) for d in uniq]
        draws = np.empty((BOOTSTRAP, len(beta)))
        for i in range(BOOTSTRAP):
            pick = np.concatenate([members[j] for j in rng.integers(0, len(uniq), len(uniq))])
            draws[i] = np.linalg.lstsq(x[pick], y[pick], rcond=None)[0]
        lo, hi = np.quantile(draws, [0.025, 0.975], axis=0)
        counts = {}
        for factor in references:
            # Declared order, not a set's: string hashing reorders a set per run.
            for level in FACTOR_LEVELS[factor]:
                n = sum(g[factor] == level for g in sub)
                if n > 0:
                    counts[f"{factor}={level}"] = n
        out[outcome] = {
            "unit": unit, "games": len(sub), "days": len(uniq),
            "mean": float(report_scale(outcome, False, np.array(y.mean()))) if not log_scale else None,
            "references": references, "levelGames": counts,
            "effects": {n: {"estimate": float(report_scale(outcome, log_scale, beta[j])),
                            "ci95": [float(report_scale(outcome, log_scale, lo[j])),
                                     float(report_scale(outcome, log_scale, hi[j]))]}
                        for j, n in enumerate(names) if n != "intercept" and not n.startswith("size ")},
        }
    return out


def pattern_days(games: list[dict], rng: np.random.Generator) -> dict:
    """Spread of play days' stuck-episode find rates beyond chance: the
    episode-weighted variance of each day-and-size rate around that size's
    rate, against the same with games shuffled between days within a size."""
    sub = [g for g in games if "patternEpisodes" in g]
    key = np.array([g["key"] for g in sub])
    day = np.array([g["day"] for g in sub])
    found = np.array([g["patternEpisodes"][0] for g in sub], dtype=float)
    decided = np.array([g["patternEpisodes"][1] for g in sub], dtype=float)
    cells = {k: np.unique(day[key == k], return_inverse=True)[1] for k in KEYS}

    def spread(day_index: dict[str, np.ndarray]) -> float:
        num = den = 0.0
        for k in KEYS:
            m = key == k
            rate = found[m].sum() / decided[m].sum()
            f = np.bincount(day_index[k], weights=found[m])
            d = np.bincount(day_index[k], weights=decided[m])
            num += float(np.sum(d * (f / d - rate) ** 2))
            den += float(d.sum())
        return num / den

    observed = spread(cells)
    null = np.array([spread({k: rng.permutation(cells[k]) for k in KEYS}) for _ in range(PERMUTATIONS)])
    excess = observed - float(null.mean())
    return {"games": len(sub), "days": len(np.unique(day)), "episodes": int(decided.sum()),
            "observedVariance": observed, "nullVarianceMean": float(null.mean()),
            "nullVariance95": [float(q) for q in np.quantile(null, [0.025, 0.975])],
            "p": float((1 + np.sum(null >= observed)) / (1 + PERMUTATIONS)),
            # Square root of the observed minus the mean shuffled spread, in percentage points (0 when
            # not above it): a summary of the excess, not an estimate of a day state's standard deviation.
            "excessSpreadPctPoints": 100 * float(np.sqrt(max(excess, 0.0)))}


def carryover_pairs(days: np.ndarray, ended: np.ndarray, started: np.ndarray,
                    y: np.ndarray) -> list[tuple[str, float, float, float]]:
    """(day, y, mean of the same day's games finished before this game
    started, mean of the previous play day's games finished before it
    started) for games in finish order where each mean has at least
    MIN_EARLIER_TODAY games. The previous play day is the latest earlier
    day holding at least MIN_EARLIER_TODAY games. A game still open when
    this one started (another tab, or a board left open overnight) is left
    out of both means."""
    by_day: dict[str, list[tuple[int, float]]] = {}
    for d, e, v in zip(days, ended, y):
        by_day.setdefault(str(d), []).append((int(e), float(v)))
    # Days come from start times, so a board left open overnight finishes
    # among the next day's games: track days by label, not by run.
    prev_of: dict[str, str | None] = {}
    last = None
    for d in sorted(by_day):
        prev_of[d] = last
        if len(by_day[d]) >= MIN_EARLIER_TODAY:
            last = d
    pairs = []
    seen: dict[str, list[tuple[int, float]]] = {}
    for d, e, s, v in zip(days, ended, started, y):
        d = str(d)
        known = [u for f, u in seen.get(d, []) if f <= s]
        prev_day = prev_of[d]
        known_prev = [u for f, u in by_day[prev_day] if f <= s] if prev_day is not None else []
        if len(known) >= MIN_EARLIER_TODAY and len(known_prev) >= MIN_EARLIER_TODAY:
            pairs.append((d, float(v), float(np.mean(known)), float(np.mean(known_prev))))
        seen.setdefault(d, []).append((int(e), float(v)))
    return pairs


def carryover(games: list[dict], rng: np.random.Generator) -> dict:
    """Correlation of a game's size-centred outcome with the mean of the same
    play day's games finished before it started and with the previous play
    day's mean."""
    out = {}
    for outcome, _, _ in OUTCOMES:
        sub = [g for g in games if outcome in g["y"]]
        y = np.array([g["y"][outcome] for g in sub])
        key = np.array([g["key"] for g in sub])
        for k in KEYS:
            y[key == k] -= y[key == k].mean()
        pairs = carryover_pairs(np.array([g["day"] for g in sub]), np.array([g["endedAt"] for g in sub]),
                                np.array([g["startedAt"] for g in sub]), y)
        p_day = np.array([p[0] for p in pairs])
        arr = np.array([p[1:] for p in pairs])
        uniq_p = np.unique(p_day)
        members = [np.flatnonzero(p_day == d) for d in uniq_p]

        def both(a: np.ndarray) -> tuple[float, float]:
            return float(np.corrcoef(a[:, 0], a[:, 1])[0, 1]), float(np.corrcoef(a[:, 0], a[:, 2])[0, 1])

        today, yesterday = both(arr)
        draws = np.empty((BOOTSTRAP, 3))
        for i in range(BOOTSTRAP):
            pick = np.concatenate([members[j] for j in rng.integers(0, len(uniq_p), len(uniq_p))])
            t, p = both(arr[pick])
            draws[i] = (t, p, t - p)
        lo, hi = np.quantile(draws, [0.025, 0.975], axis=0)
        out[outcome] = {"games": len(pairs), "days": len(uniq_p),
                        "earlierToday": {"r": today, "ci95": [float(lo[0]), float(hi[0])]},
                        "previousDay": {"r": yesterday, "ci95": [float(lo[1]), float(hi[1])]},
                        "difference": {"r": today - yesterday, "ci95": [float(lo[2]), float(hi[2])]}}
    return out


def today_form(boards: list[dict], days: list[str], flow_log: np.ndarray) -> np.ndarray:
    """Per win (boards in finish order): [mean log flow ms per 3BV of the same
    day's wins finished before this win started, minus that of the
    FORM_WINDOW wins before the day's first win, 1 if there is such a
    deviation]; [0, 0] with no such same-day win or no earlier win. Wins
    finished by a start form a prefix of the finish order, so an overlapping
    win (another tab) is left out; a win of another day finishing inside
    that range (a board left open overnight) is left out too."""
    per_bv = flow_log - np.log([b["bv3"] for b in boards])
    ended = np.array([b["endedAt"] for b in boards], dtype=np.int64)
    if np.any(np.diff(ended) < 0):
        raise ValueError("today_form needs boards in finish order")
    known = np.searchsorted(ended, [b["endedAt"] - b["timeMs"] for b in boards], side="right")
    out = np.zeros((len(boards), 2))
    day_first = {}
    for i, d in enumerate(days):
        first = day_first.setdefault(d, i)
        today = [j for j in range(first, known[i]) if days[j] == d]
        if today and first > 0:
            base = per_bv[max(0, first - st.FORM_WINDOW):first]
            out[i] = (per_bv[today].mean() - base.mean(), 1.0)
    return out


def within_game(moves: dict[str, dict[str, np.ndarray]], outcome_of: dict, rng: np.random.Generator) -> dict:
    """Per-move measures inside each game, each game its own control.

    ``progress``: the mean in each third of the game (by safe squares open)
    minus the same game's middle-third mean. ``leadIn``: the LEAD_IN_MOVES
    moves before the game's final move minus the game's earlier moves. Both
    are averaged over games, wins and losses apart; 95% intervals resample
    games."""
    def summarize(diffs: np.ndarray, log_scale: bool) -> dict:
        draws = np.array([diffs[rng.integers(0, len(diffs), len(diffs))].mean() for _ in range(BOOTSTRAP)])
        scale = (lambda v: 100 * (np.exp(v) - 1)) if log_scale else (lambda v: 100 * v)
        lo, hi = np.quantile(draws, [0.025, 0.975])
        return {"games": len(diffs), "estimate": float(scale(diffs.mean())), "ci95": [float(scale(lo)), float(scale(hi))]}

    out = {"progress": {}, "leadIn": {}}
    for measure, log_scale in MOVE_MEASURES:
        band_diffs = {(o, b[0]): [] for o in ("win", "loss") for b in PROGRESS_BANDS if b[0] != "middle third"}
        lead_diffs = {"win": [], "loss": []}
        for key in KEYS:
            m = moves[key]
            values, progress, game = m[measure], m["progress"], m["game"]
            bounds = np.flatnonzero(np.r_[True, game[1:] != game[:-1], True])
            for a, b in zip(bounds[:-1], bounds[1:]):
                outcome = outcome_of[(key, int(game[a]))]
                v, prog = values[a:b], progress[a:b]
                ok = np.isfinite(v)
                means = {}
                for label, lo, hi in PROGRESS_BANDS:
                    sel = ok & (prog >= lo) & ((prog < hi) if hi < 1 else (prog <= hi))
                    if sel.sum() >= MIN_SCORED_MOVES // 2:
                        means[label] = v[sel].mean()
                if "middle third" in means:
                    for label in means:
                        if label != "middle third":
                            band_diffs[(outcome, label)].append(means[label] - means["middle third"])
                lead = np.zeros(b - a, dtype=bool)
                lead[-1 - LEAD_IN_MOVES:-1] = True
                if (ok & lead).sum() >= LEAD_IN_MOVES - 1 and (ok & ~lead).sum() >= MIN_SCORED_MOVES:
                    earlier = ok & ~lead
                    earlier[-1] = False
                    lead_diffs[outcome].append(v[ok & lead].mean() - v[earlier].mean())
        out["progress"][measure] = {f"{o} {label} minus middle": summarize(np.array(d), log_scale)
                                    for (o, label), d in band_diffs.items()}
        out["leadIn"][measure] = {o: summarize(np.array(d), log_scale) for o, d in lead_diffs.items()}
    return out


def held_out_state(data_dir: pathlib.Path, games: list[dict], rng: np.random.Generator) -> dict:
    """Rolling-origin solve-time prediction: the board model against the board
    model plus facts known when the game starts. ``board+state``: time-of-day
    band, minutes and games into the session, previous result. ``board+today``:
    how the same day's earlier wins ran against the wins before that day."""
    by_end = {(g["key"], g["endedAt"]): g for g in games}
    out = {}
    boards_all = [json.loads(line) for line in (data_dir / "solve-boards.jsonl").read_text().splitlines()]
    for key in KEYS:
        boards = sorted((b for b in boards_all if b["key"] == key and (key, b["endedAt"]) in by_end),
                        key=lambda b: b["endedAt"])
        sub = [by_end[(key, b["endedAt"])] for b in boards]
        x_board = np.array([[v for _, _, v in st.board_features(b)] for b in boards])
        x_state, state_names, _ = design(sub)
        # The session's total length is known only after it ends, and the
        # practice trend is not a state.
        keep = [i for i, n in enumerate(state_names)
                if n.startswith(("hourBand=", "minuteBand=", "previous="))]
        x_state = np.hstack([x_state[:, keep], np.log1p(np.array([[g["minutesIn"], g["finishedBefore"]] for g in sub]))])
        solve_ms = np.array([b["timeMs"] for b in boards], dtype=np.float64)
        stall_ms = np.array([sum(v for v in b["longPressGapsMs"] if v > st.STALL_GAP_MS) for b in boards])
        flow_log = np.log(solve_ms - stall_ms)
        x_today = today_form(boards, [g["day"] for g in sub], flow_log)
        res = {}
        ended = np.array([b["endedAt"] for b in boards])
        st.check_chronological(ended - np.array([b["timeMs"] for b in boards]), ended,
                               st.split_sets(len(boards))["rollingOrigin"], f"{key} held-out state")
        for target, y in (("solveTime", np.log(solve_ms)), ("flowTime", flow_log)):
            folds = st.split_sets(len(y))["rollingOrigin"]
            test = np.concatenate([te for _, te in folds])
            preds = {}
            for name, x in (("board", x_board), ("board+state", np.hstack([x_board, x_state])),
                            ("board+today", np.hstack([x_board, x_today]))):
                p = []
                for tr, te in folds:
                    model = st.fit_model(x[tr], y[tr])
                    _, xs_te = st.standardize(x[tr], x[te])
                    p.append(model["intercept"] + xs_te @ model["beta"])
                preds[name] = np.concatenate(p)
            actual = np.exp(y[test])
            err = {n: np.abs(np.exp(p) - actual) for n, p in preds.items()}
            sq = {n: (y[test] - p) ** 2 for n, p in preds.items()}
            total = np.var(y[test]) * len(test)
            versus = {}
            for name in ("board+state", "board+today"):
                diff_mae, diff_r2 = np.empty(BOOTSTRAP), np.empty(BOOTSTRAP)
                for i in range(BOOTSTRAP):
                    pick = rng.integers(0, len(test), len(test))
                    diff_mae[i] = err[name][pick].mean() - err["board"][pick].mean()
                    diff_r2[i] = (sq["board"][pick].sum() - sq[name][pick].sum()) / (np.var(y[test][pick]) * len(pick))
                versus[name] = {
                    "maeMs": float(err[name].mean() - err["board"].mean()),
                    "maeMsCi95": [float(v) for v in np.quantile(diff_mae, [0.025, 0.975])],
                    "r2Log": float((sq["board"].sum() - sq[name].sum()) / total),
                    "r2LogCi95": [float(v) for v in np.quantile(diff_r2, [0.025, 0.975])]}
            res[target] = {"heldOutWins": len(test), "winsWithTodayForm": int(x_today[test, 1].sum()),
                           "models": {n: st.metrics(p, actual, rng) for n, p in preds.items()},
                           "versusBoard": versus}
        out[key] = res
    return out


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit("usage: drift.py DATA_DIR OUT_JSON")
    data_dir, out_path = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
    rng = np.random.default_rng(BOOTSTRAP_SEED)
    games, moves, outcome_of = game_table(data_dir)
    sessions = {g["session"] for g in games}
    report = {
        "definitions": {"sessionBreakMinutes": SESSION_BREAK_MS / 60000, "dayStartHour": DAY_START_HOUR,
                        "stallGapMs": st.STALL_GAP_MS, "crossFolds": CROSS_FOLDS, "bootstrap": BOOTSTRAP,
                        "minEarlierToday": MIN_EARLIER_TODAY},
        "data": {"games": len(games), "playDays": len({g["day"] for g in games}), "sessions": len(sessions),
                 "first": min(g["day"] for g in games), "last": max(g["day"] for g in games),
                 "outcomeGames": {o: sum(o in g["y"] for g in games) for o, _, _ in OUTCOMES}},
        "effects": effects(games, rng),
        "carryover": carryover(games, rng),
        "patternDays": pattern_days(games, np.random.default_rng(BOOTSTRAP_SEED)),
        "heldOutState": held_out_state(data_dir, games, rng),
        "withinGame": within_game(moves, outcome_of, rng),
    }
    out_path.write_text(json.dumps(report, indent=1))

    tags = sorted({t for g in games for t in g["states"]})
    tag_columns = [(f"tag={t}", np.array([t in g["states"] for g in games], dtype=float)) for t in tags
                   if sum(t in g["states"] for g in games) >= MIN_TAG_GAMES]
    tag_report = {"tagGames": {t: sum(t in g["states"] for g in games) for t in tags},
                  "effects": {o: {n: e for n, e in r["effects"].items() if n.startswith("tag=")}
                              for o, r in effects(games, rng, tag_columns).items()}}
    (data_dir / STATE_TAGS_OUT).write_text(json.dumps(tag_report, indent=1))

    print(json.dumps(report["data"]))
    for outcome, r in report["effects"].items():
        print(f"{outcome} ({r['unit']}, {r['games']} games, refs {r['references']})")
        for n, e in r["effects"].items():
            flag = "*" if e["ci95"][0] > 0 or e["ci95"][1] < 0 else " "
            print(f"  {flag} {n:34s} {e['estimate']:+7.2f} [{e['ci95'][0]:+7.2f}, {e['ci95'][1]:+7.2f}]")
    for outcome, r in report["carryover"].items():
        print(f"carryover {outcome:16s} today {r['earlierToday']['r']:+.3f} {r['earlierToday']['ci95']}"
              f"  prevDay {r['previousDay']['r']:+.3f}  diff {r['difference']['r']:+.3f} {r['difference']['ci95']}")
    for part, measures in report["withinGame"].items():
        for measure, r in measures.items():
            for name, e in r.items():
                print(f"within {part} {measure:16s} {name:32s} {e['estimate']:+7.2f} [{e['ci95'][0]:+7.2f}, {e['ci95'][1]:+7.2f}] ({e['games']} games)")
    for key, r in report["heldOutState"].items():
        for target, t in r.items():
            for name, d in t["versusBoard"].items():
                print(f"heldOut {key} {target} {name}: MAE {d['maeMs']:+.0f} ms [{d['maeMsCi95'][0]:+.0f}, {d['maeMsCi95'][1]:+.0f}]"
                      f"  R2log {d['r2Log']:+.3f} [{d['r2LogCi95'][0]:+.3f}, {d['r2LogCi95'][1]:+.3f}]")


if __name__ == "__main__":
    main()
