"""Held-out test of state terms for the next-move and timing models,
suggested by reference/state-drift-2026-12-10.md.

Rows: moves of traced Standard games whose record stores its local UTC
offset (time-of-day terms need it). Split: evaluate.split_games (latest
TEST_FRACTION of games held out).

Next-move logit (a per-move fact cancels inside the softmax, so it enters as
interactions with the distance and deducible-since features):
- ``progress``: x first-third and x last-third of the game (safe squares open);
- ``late day``: x a start between 14:00 and 22:00 local.

Timing model (log press gap given the move), per-move columns:
- ``progress``: first-third and last-third indicators;
- ``clock``: time-of-day band, first 5 minutes of the session, log(1+minutes
  into the session);
- ``game so far``: the base model's mean residual over the game's earlier
  moves, shrunk toward 0 (sum / (n + GAME_SHRINK));
- ``session so far``: the same over the session's earlier games on this board
  size (sum / (n + SESSION_SHRINK)).
Residuals feeding the two so-far columns come from the base model fit on the
training games, so both are known before the move.

Paired bootstrap over held-out games gives 95% intervals for each change.

Usage: .venv/bin/python state_terms.py DATA_DIR OUT_JSON
"""
from __future__ import annotations

import json
import pathlib
import sys

import numpy as np

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "state_drift"))
import drift  # noqa: E402
import evaluate as ev  # noqa: E402

FIRST_THIRD, LAST_THIRD = 1 / 3, 2 / 3
LATE_DAY_BANDS = ("14-18", "18-22")
INTERACTED_GROUPS = ("distance from previous move", "distance relative to nearest option", "deducible-since age")
GAME_SHRINK = 5
SESSION_SHRINK = 20
WARM_UP_MINUTES = 5
BOOTSTRAP = 1000
BOOTSTRAP_SEED = 20261210


def row_state(rows: ev.Rows, records: dict[int, dict], sessions: dict) -> dict[str, np.ndarray]:
    """Per-move state facts; has_tz is False where the game's record lacks its UTC offset."""
    games = np.unique(rows.game)
    facts = {}
    for g in games:
        r = records[int(g)]
        if "utcOffsetMin" not in r:
            continue
        start = drift.local_start(r)
        hour = start.hour if start.hour >= drift.DAY_START_HOUR else start.hour + 24
        s = sessions[(rows.key, int(g))]
        facts[int(g)] = (drift.band(hour, drift.HOUR_BANDS), s["minutesIn"], s["session"], r["endedAt"] - r["timeMs"])
    has_tz = np.array([int(g) in facts for g in rows.game])
    pick = lambda i, default: np.array([facts[int(g)][i] if int(g) in facts else default for g in rows.game])  # noqa: E731
    return {"has_tz": has_tz, "progress": 1 - rows.rem_safe / drift.SAFE_SQUARES[rows.key],
            "hourBand": pick(0, ""), "minutesIn": pick(1, np.nan), "session": pick(2, -1), "start": pick(3, -1)}


def game_so_far(resid: np.ndarray, game: np.ndarray, shrink: int) -> np.ndarray:
    """Shrunk mean of finite ``resid`` over the same game's earlier moves (rows in play order)."""
    out = np.zeros(len(resid))
    total = count = 0.0
    for i in range(len(resid)):
        if i == 0 or game[i] != game[i - 1]:
            total = count = 0.0
        out[i] = total / (count + shrink)
        if np.isfinite(resid[i]):
            total += resid[i]
            count += 1
    return out


def session_so_far(resid: np.ndarray, session: np.ndarray, game: np.ndarray, start: np.ndarray,
                   shrink: int) -> np.ndarray:
    """Shrunk mean of finite ``resid`` over the session's games that finished
    before this game started (rows in finish order; a game's id is its end
    time). A game overlapping this one (another tab) is left out."""
    out = np.zeros(len(resid))
    done: list[tuple[int, float, float]] = []  # (endedAt, total, count) of the session's earlier games
    total = count = game_total = game_count = 0.0
    for i in range(len(resid)):
        new_session = i == 0 or session[i] != session[i - 1]
        if new_session:
            done = []
            game_total = game_count = 0.0
        elif game[i] != game[i - 1]:
            done.append((int(game[i - 1]), game_total, game_count))
            game_total = game_count = 0.0
        if new_session or game[i] != game[i - 1]:
            total = sum(t for e, t, _ in done if e <= start[i])
            count = sum(c for e, _, c in done if e <= start[i])
        out[i] = total / (count + shrink)
        if np.isfinite(resid[i]):
            game_total += resid[i]
            game_count += 1
    return out


def paired(diff_by_game: dict[int, list[float]], rng: np.random.Generator) -> list[float]:
    games = list(diff_by_game)
    sums = np.array([np.sum(diff_by_game[g]) for g in games])
    counts = np.array([len(diff_by_game[g]) for g in games])
    draws = np.empty(BOOTSTRAP)
    for i in range(BOOTSTRAP):
        pick = rng.integers(0, len(games), len(games))
        draws[i] = sums[pick].sum() / counts[pick].sum()
    return [float(v) for v in np.quantile(draws, [0.025, 0.975])]


def timing_terms(rows: ev.Rows, state: dict, test: np.ndarray, rng: np.random.Generator) -> dict:
    valid = np.isfinite(rows.gap) & (rows.gap >= ev.MIN_GAP_MS) & (rows.gap <= ev.MAX_GAP_MS)
    tr, te = valid & ~test & state["has_tz"], valid & test & state["has_tz"]
    y = np.where(valid, np.log(np.where(valid, rows.gap, 1.0)), np.nan)
    tx, _ = ev.timing_features(rows, True)
    base_beta = ev.fit_ridge(tx[tr], y[tr])
    resid = np.where(valid & state["has_tz"], y - tx @ base_beta, np.nan)
    hour_levels = [b[0] for b in drift.HOUR_BANDS if b[0] != "04-10"]
    extra = {
        "progress": np.stack([state["progress"] < FIRST_THIRD, state["progress"] >= LAST_THIRD], axis=1),
        "clock": np.stack([state["hourBand"] == h for h in hour_levels]
                          + [state["minutesIn"] < WARM_UP_MINUTES, np.log1p(np.nan_to_num(state["minutesIn"]))], axis=1),
        "game so far": game_so_far(resid, rows.game, GAME_SHRINK)[:, None],
        "session so far": session_so_far(resid, state["session"], rows.game, state["start"], SESSION_SHRINK)[:, None],
    }
    variants = {"base": []} | {f"+{n}": [n] for n in extra} | {"all": list(extra)}
    out, preds = {}, {}
    for name, parts in variants.items():
        x = np.hstack([tx] + [extra[p].astype(np.float64) for p in parts])
        beta = ev.fit_ridge(x[tr], y[tr])
        preds[name] = np.exp(x[te] @ beta)
    actual = rows.gap[te]
    games = rows.game[te]
    for name, pred in preds.items():
        m = ev.timing_metrics(pred, actual)
        m["r2LogGap"] = float(1 - np.sum((np.log(actual) - np.log(pred)) ** 2) / np.sum((np.log(actual) - np.log(actual).mean()) ** 2))
        if name != "base":
            diff = np.abs(pred - actual) - np.abs(preds["base"] - actual)
            by_game: dict[int, list[float]] = {}
            for g, d in zip(games, diff):
                by_game.setdefault(int(g), []).append(float(d))
            m["maeChangeMs"] = float(diff.mean())
            m["maeChangeMsCi95"] = paired(by_game, rng)
        out[name] = m
    return out


def logit_terms(rows: ev.Rows, state: dict, test: np.ndarray, rng: np.random.Generator) -> dict:
    x, _, groups, row_of = ev.logit_features(rows)
    sel = np.isin(np.array(groups), INTERACTED_GROUPS)
    xs = x[:, sel]
    prog = state["progress"][row_of]
    masks = {"progress": [prog < FIRST_THIRD, prog >= LAST_THIRD],
             "late day": [np.isin(state["hourBand"], LATE_DAY_BANDS)[row_of]]}
    variants = {"base": [], "+progress": ["progress"], "+late day": ["late day"], "all": ["progress", "late day"]}
    train = ~test & state["has_tz"]
    test_rows = np.flatnonzero(test & state["has_tz"] & (rows.target >= 0))
    hits, out = {}, {}
    for name, parts in variants.items():
        xv = np.hstack([x] + [xs * m[:, None] for p in parts for m in masks[p]]) if parts else x
        w = ev.fit_logit(rows, xv, row_of, train)
        scores = xv.astype(np.float64) @ w
        del xv
        ranks = ev.rank_of_target(scores, rows, test_rows)
        hits[name] = ranks == 1
        out[name] = {"heldOutMoves": int(len(test_rows)), "top1": float((ranks == 1).mean()),
                     "top3": float(((ranks >= 1) & (ranks <= 3)).mean())}
    games = rows.game[test_rows]
    for name in variants:
        if name == "base":
            continue
        diff = hits[name].astype(float) - hits["base"].astype(float)
        by_game: dict[int, list[float]] = {}
        for g, d in zip(games, diff):
            by_game.setdefault(int(g), []).append(float(d))
        out[name]["top1Change"] = float(diff.mean())
        out[name]["top1ChangeCi95"] = paired(by_game, rng)
    return out


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit("usage: state_terms.py DATA_DIR OUT_JSON")
    data_dir, out_path = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
    rng = np.random.default_rng(BOOTSTRAP_SEED)
    history = json.loads((data_dir / "history.json").read_text())
    sessions = drift.session_table(history, json.loads((data_dir / "play-spans.json").read_text()))
    rows_by_key = ev.load(data_dir)
    report = {}
    for key in drift.KEYS:
        rows = rows_by_key.pop(key)
        records = {r["endedAt"]: r for r in history[key]}
        state = row_state(rows, records, sessions)
        test = ev.split_games(rows)
        report[key] = {"timing": timing_terms(rows, state, test, rng), "nextMove": logit_terms(rows, state, test, rng)}
        for part, res in report[key].items():
            for name, m in res.items():
                change = (f"  change {m['maeChangeMs']:+.1f} ms {np.round(m['maeChangeMsCi95'], 1)}" if "maeChangeMs" in m
                          else f"  change {100 * m['top1Change']:+.2f} pts {np.round(100 * np.array(m['top1ChangeCi95']), 2)}"
                          if "top1Change" in m else "")
                main_metric = (f"MAE {m['maeMs']:.0f} ms R2log {m['r2LogGap']:.3f}" if part == "timing"
                               else f"top1 {100 * m['top1']:.2f} top3 {100 * m['top3']:.2f}")
                print(f"{key} {part:8s} {name:16s} {main_metric}{change}", flush=True)
        del rows
    out_path.write_text(json.dumps(report, indent=1))


if __name__ == "__main__":
    main()
