"""Held-out evaluation of next-move and press-to-press timing prediction.

Reads ``steps.jsonl.gz`` (build-steps.js) and, per board size, splits games
chronologically: the latest ``TEST_FRACTION`` of games by ``endedAt`` are the
held-out test set, everything earlier trains. Nothing from a test game is
seen while fitting.

Next-move models (score every candidate move the visible clues prove, rank):

- ``nearest``: closest candidate to the previous move (Chebyshev), ties by
  youngest deducible-since age, then chord > flag > reveal.
- ``logit``: conditional logit (softmax over the row's candidates) on
  interpretable features: distance band x action, action transition,
  deducible-since age band x action, proof level, chord size, flag-completes-
  a-number, direction from the previous move. Its weights are the "why".

A move outside the candidate set (guess, unflag, wrong flag) is a miss for
every model; ``coverage`` reports how often the actual move was a candidate.

Timing models (log press-to-press gap, ms):

- ``median``: training median per board size.
- ``prefix``: ridge regression on what is known before the move (previous
  action, information just opened, previous gap, candidates available).
- ``given_move``: ``prefix`` features plus the actual move's transition,
  distance, age, and technique tier: explains why a known move took its time.

Usage: .venv/bin/python evaluate.py DATA_DIR OUT_JSON
"""

from __future__ import annotations

import argparse
import gzip
import json
import pathlib
from dataclasses import dataclass

import numpy as np
from scipy.optimize import minimize

TEST_FRACTION = 0.2
TOP_K = (1, 3)
MIN_GAP_MS = 35  # mind-map.js MIND_MAP_MIN_GAP_MS
MAX_GAP_MS = 15000  # mind-map.js MIND_MAP_MAX_GAP_MS
LOGIT_L2 = 1e-3
RIDGE_L2 = 1.0
KINDS = ("reveal", "flag", "chord", "unflag")
LEVELS = ("counting", "overlap", "allNumbers", "mineTotal")
DIST_BANDS = ((0, 0), (1, 1), (2, 2), (3, 4), (5, 7), (8, 10_000))
AGE_BANDS = ((0, 0), (1, 1), (2, 3), (4, 9), (10, 10_000))
TIERS = ("counting", "overlap", "coupled", "guess", "unflag")
# mind-map.js regimes (reference/mentation-model-2026-11-26.md section 2), plus
# "unproven" for moves no visible clue proves.
REGIMES = ("fresh", "queued", "deferred", "jump", "detour", "post-noop", "unproven")
WIDTHS = {"9x9/10@standard": 9, "16x16/40@standard": 16, "30x16/99@standard": 30}
HEIGHTS = {"9x9/10@standard": 9, "16x16/40@standard": 16, "30x16/99@standard": 16}


def band_of(values: np.ndarray, bands: tuple[tuple[int, int], ...]) -> np.ndarray:
    out = np.full(values.shape, -1, dtype=np.int8)
    for b, (lo, hi) in enumerate(bands):
        out[(values >= lo) & (values <= hi)] = b
    if (out < 0).any():
        raise ValueError("value outside every band")
    return out


def band_label(bands: tuple[tuple[int, int], ...], b: int) -> str:
    lo, hi = bands[b]
    return str(lo) if lo == hi else (f"{lo}+" if hi >= 10_000 else f"{lo}-{hi}")


@dataclass
class Rows:
    key: str
    game: np.ndarray  # endedAt per row
    k: np.ndarray
    prev_index: np.ndarray
    prev_kind: np.ndarray
    index: np.ndarray
    kind: np.ndarray
    gap: np.ndarray  # float, nan when no press time
    noops: np.ndarray
    tier: np.ndarray  # index into TIERS, -1 for chord
    tech: list[str | None]
    target: np.ndarray
    prev_opened: np.ndarray
    prev_gap: np.ndarray
    rem_safe: np.ndarray
    regime: np.ndarray  # index into REGIMES
    offsets: np.ndarray  # candidate slice per row
    c_index: np.ndarray
    c_kind: np.ndarray
    c_age: np.ndarray
    c_level: np.ndarray
    c_extra: np.ndarray


def load(data_dir: pathlib.Path) -> dict[str, Rows]:
    by_key: dict[str, list[dict]] = {}
    with gzip.open(data_dir / "steps.jsonl.gz", "rt") as f:
        for line in f:
            r = json.loads(line)
            by_key.setdefault(r["key"], []).append(r)
    out = {}
    for key, rows in by_key.items():
        rows.sort(key=lambda r: (r["endedAt"], r["k"]))
        n = len(rows)
        game = np.array([r["endedAt"] for r in rows], dtype=np.int64)
        opened = np.array([r["opened"] for r in rows], dtype=np.int32)
        gap = np.array([np.nan if r["gapMs"] is None else r["gapMs"] for r in rows], dtype=np.float64)
        same_game_prev = np.r_[False, game[1:] == game[:-1]]
        # The first scored move follows the first reveal, whose opened count is
        # not a row; mark it -1 (its own band) rather than inventing a value.
        prev_opened = np.where(same_game_prev, np.r_[0, opened[:-1]], -1)
        prev_gap = np.where(same_game_prev, np.r_[np.nan, gap[:-1]], np.nan)
        offsets = np.zeros(n + 1, dtype=np.int64)
        offsets[1:] = np.cumsum([len(r["cands"]) for r in rows])
        cands = np.array([c for r in rows for c in r["cands"]], dtype=np.int32).reshape(-1, 5)
        tier = np.array([TIERS.index(r["tier"]) if r["tier"] in TIERS else (4 if r["kind"] == 3 else -1)
                         for r in rows], dtype=np.int8)
        width = WIDTHS[key]
        regime = np.empty(n, dtype=np.int8)
        for i, r in enumerate(rows):
            dist = max(abs(r["index"] % width - r["prevIndex"] % width), abs(r["index"] // width - r["prevIndex"] // width))
            age = r["cands"][r["target"]][2] if r["target"] >= 0 else -1
            if r["noopsBefore"] > 0:
                name = "post-noop"
            elif r["pointer"] is not None and r["pointer"]["detourMs"] > 0:
                name = "detour"
            elif dist >= 3:
                name = "jump"
            elif age < 0:
                name = "unproven"
            elif age == 0:
                name = "fresh"
            elif age <= 3:
                name = "queued"
            else:
                name = "deferred"
            regime[i] = REGIMES.index(name)
        out[key] = Rows(
            key=key, game=game, k=np.array([r["k"] for r in rows]),
            prev_index=np.array([r["prevIndex"] for r in rows]), prev_kind=np.array([r["prevKind"] for r in rows]),
            index=np.array([r["index"] for r in rows]), kind=np.array([r["kind"] for r in rows]),
            gap=gap, noops=np.array([r["noopsBefore"] for r in rows]), tier=tier,
            tech=[r["techId"] for r in rows], target=np.array([r["target"] for r in rows]),
            prev_opened=prev_opened, prev_gap=prev_gap, rem_safe=np.array([r["remSafe"] for r in rows]), regime=regime,
            offsets=offsets, c_index=cands[:, 0], c_kind=cands[:, 1], c_age=cands[:, 2],
            c_level=cands[:, 3], c_extra=cands[:, 4],
        )
    return out


def split_games(rows: Rows) -> np.ndarray:
    """Boolean per row: True for held-out test rows (latest games)."""
    games = np.unique(rows.game)
    cutoff = games[int(np.floor(len(games) * (1 - TEST_FRACTION)))]
    return rows.game >= cutoff


# ---------------------------------------------------------------- next move

def candidate_geometry(rows: Rows) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    width = WIDTHS[rows.key]
    height = HEIGHTS[rows.key]
    row_of = np.repeat(np.arange(len(rows.k)), np.diff(rows.offsets))
    prev = rows.prev_index[row_of]
    dx = rows.c_index % width - prev % width
    dy = rows.c_index // width - prev // width
    dist = np.maximum(np.abs(dx), np.abs(dy))
    cx, cy = rows.c_index % width, rows.c_index // width
    edge = (cx == 0) | (cy == 0) | (cx == width - 1) | (cy == height - 1)
    return row_of, dx, dy, dist, edge


def logit_features(rows: Rows) -> tuple[np.ndarray, list[str], np.ndarray]:
    row_of, dx, dy, dist, edge = candidate_geometry(rows)
    dist_band = band_of(dist, DIST_BANDS)
    age_band = band_of(rows.c_age, AGE_BANDS)
    prev_kind = rows.prev_kind[row_of]
    cols: list[np.ndarray] = []
    names: list[str] = []
    for kind in range(3):
        is_kind = rows.c_kind == kind
        for b in range(len(DIST_BANDS)):
            cols.append(is_kind & (dist_band == b))
            names.append(f"{KINDS[kind]} at distance {band_label(DIST_BANDS, b)}")
        for b in range(len(AGE_BANDS)):
            cols.append(is_kind & (age_band == b))
            names.append(f"{KINDS[kind]} deducible for {band_label(AGE_BANDS, b)} moves")
        for p in range(4):
            cols.append(is_kind & (prev_kind == p))
            names.append(f"{KINDS[p]} -> {KINDS[kind]}")
    for lv in range(1, 4):
        cols.append(rows.c_level == lv)
        names.append(f"proof level {LEVELS[lv]}")
    cols.append(np.where(rows.c_kind == 2, np.log1p(rows.c_extra), 0.0))
    names.append("chord opens log(1+cells)")
    cols.append((rows.c_kind == 1) & (rows.c_extra > 0))
    names.append("flag completes a number")
    cols.append((rows.c_kind == 0) & (rows.c_extra > 0))
    names.append("reveal also reachable by a ready chord")
    for name, mask in (("right of previous", dx > 0), ("left of previous", dx < 0),
                       ("below previous", dy > 0), ("above previous", dy < 0)):
        cols.append(mask)
        names.append(name)
    cols.append(edge)
    names.append("on board edge")
    cols.append(np.log1p(np.hypot(dx, dy)))
    names.append("log(1+euclidean distance)")
    x = np.stack([c.astype(np.float32) for c in cols], axis=1)
    return x, names, row_of


def segment_softmax_loss(w: np.ndarray, x: np.ndarray, row_of: np.ndarray, offsets: np.ndarray,
                         target_pos: np.ndarray, n_rows: int) -> tuple[float, np.ndarray]:
    s = x @ w
    seg_max = np.maximum.reduceat(s, offsets[:-1])
    e = np.exp(s - seg_max[row_of])
    z = np.add.reduceat(e, offsets[:-1])
    p = e / z[row_of]
    loss = -(s[target_pos] - seg_max - np.log(z)).sum() / n_rows + LOGIT_L2 * (w @ w)
    grad = -(x[target_pos].sum(axis=0) - (p[:, None] * x).sum(axis=0)) / n_rows + 2 * LOGIT_L2 * w
    return float(loss), grad


def fit_logit(rows: Rows, x: np.ndarray, row_of: np.ndarray, train_rows: np.ndarray) -> np.ndarray:
    """Fit on training rows whose actual move is a candidate."""
    keep_rows = np.flatnonzero(train_rows & (rows.target >= 0))
    starts, ends = rows.offsets[keep_rows], rows.offsets[keep_rows + 1]
    take = np.concatenate([np.arange(a, b) for a, b in zip(starts, ends)])
    sub_x = x[take].astype(np.float64)
    lens = ends - starts
    sub_offsets = np.r_[0, np.cumsum(lens)]
    sub_row_of = np.repeat(np.arange(len(keep_rows)), lens)
    target_pos = sub_offsets[:-1] + rows.target[keep_rows]
    w0 = np.zeros(x.shape[1])
    res = minimize(segment_softmax_loss, w0, jac=True, method="L-BFGS-B",
                   args=(sub_x, sub_row_of, sub_offsets, target_pos, len(keep_rows)))
    if not res.success:
        raise RuntimeError(f"logit fit failed: {res.message}")
    return res.x


def rank_of_target(scores: np.ndarray, rows: Rows, sel: np.ndarray) -> np.ndarray:
    """Rank (1 = top) of the actual move per selected row; 0 when not a candidate."""
    ranks = np.zeros(len(sel), dtype=np.int64)
    for out_i, r in enumerate(sel):
        t = rows.target[r]
        if t < 0:
            continue
        seg = scores[rows.offsets[r]:rows.offsets[r + 1]]
        # Ties count against the model: rank = 1 + candidates scoring >= target, minus itself.
        ranks[out_i] = int((seg >= seg[t]).sum())
    return ranks


def nearest_scores(rows: Rows) -> np.ndarray:
    _, _, _, dist, _ = candidate_geometry(rows)
    kind_pref = np.choose(rows.c_kind, [0, 1, 2])  # chord > flag > reveal
    return -(dist * 1e6 + np.minimum(rows.c_age, 999) * 10 - kind_pref).astype(np.float64)


def predicted_kind(scores: np.ndarray, rows: Rows, sel: np.ndarray) -> np.ndarray:
    out = np.full(len(sel), -1)
    for i, r in enumerate(sel):
        a, b = rows.offsets[r], rows.offsets[r + 1]
        if b > a:
            out[i] = rows.c_kind[a + int(np.argmax(scores[a:b]))]
    return out


def move_metrics(ranks: np.ndarray, pred_kind: np.ndarray, actual_kind: np.ndarray) -> dict:
    n = len(ranks)
    return {
        "n": n,
        **{f"top{k}": float(((ranks >= 1) & (ranks <= k)).mean()) for k in TOP_K},
        "actionTypeAccuracy": float((pred_kind == actual_kind).mean()),
        "meanReciprocalRank": float(np.where(ranks > 0, 1.0 / np.maximum(ranks, 1), 0.0).mean()),
    }


# ---------------------------------------------------------------- timing

def timing_features(rows: Rows, given_move: bool) -> tuple[np.ndarray, list[str]]:
    cols: list[np.ndarray] = [np.ones(len(rows.k))]
    names = ["intercept"]
    for p in range(4):
        cols.append(rows.prev_kind == p)
        names.append(f"previous {KINDS[p]}")
    po = rows.prev_opened
    for name, mask in (("previous move: first after opening", po < 0), ("previous opened 2-5 cells", (po >= 2) & (po <= 5)),
                       ("previous opened 6+ cells", po >= 6)):
        cols.append(mask)
        names.append(name)
    has_prev_gap = np.isfinite(rows.prev_gap) & (rows.prev_gap >= MIN_GAP_MS)
    cols.append(np.where(has_prev_gap, np.log(np.clip(np.nan_to_num(rows.prev_gap, nan=1.0), MIN_GAP_MS, MAX_GAP_MS)), 0.0))
    names.append("log previous gap")
    cols.append(~has_prev_gap)
    names.append("no previous gap")
    ncand = np.diff(rows.offsets)
    cols.append(np.log1p(ncand))
    names.append("log(1+proven candidates)")
    cols.append(ncand == 0)
    names.append("no proven move available")
    cols.append(rows.noops > 0)
    names.append("no-op click before this move")
    cols.append(rows.rem_safe <= 5)
    names.append("5 or fewer safe cells left")
    if given_move:
        width = WIDTHS[rows.key]
        dist = np.maximum(np.abs(rows.index % width - rows.prev_index % width),
                          np.abs(rows.index // width - rows.prev_index // width))
        dist_band = band_of(dist, DIST_BANDS)
        for k in range(4):
            for p in range(4):
                if k == 0 and p == 0:
                    continue
                cols.append((rows.kind == k) & (rows.prev_kind == p))
                names.append(f"move {KINDS[p]} -> {KINDS[k]}")
        for b in range(1, len(DIST_BANDS)):
            cols.append(dist_band == b)
            names.append(f"move distance {band_label(DIST_BANDS, b)}")
        age = np.full(len(rows.k), -1)
        has = rows.target >= 0
        age[has] = rows.c_age[rows.offsets[:-1][has] + rows.target[has]]
        for b in range(1, len(AGE_BANDS)):
            lo, hi = AGE_BANDS[b]
            cols.append((age >= lo) & (age <= hi))
            names.append(f"move deducible for {band_label(AGE_BANDS, b)} moves")
        for t in range(1, len(TIERS)):
            cols.append(rows.tier == t)
            names.append(f"move tier {TIERS[t]}")
    return np.stack([c.astype(np.float64) for c in cols], axis=1), names


def fit_ridge(x: np.ndarray, y: np.ndarray) -> np.ndarray:
    reg = RIDGE_L2 * np.eye(x.shape[1])
    reg[0, 0] = 0.0
    return np.linalg.solve(x.T @ x + reg, x.T @ y)


def timing_metrics(pred_ms: np.ndarray, actual_ms: np.ndarray) -> dict:
    err = pred_ms - actual_ms
    return {
        "n": int(len(actual_ms)),
        "maeMs": float(np.abs(err).mean()),
        "medianAbsErrorMs": float(np.median(np.abs(err))),
        "medianAbsLog2Ratio": float(np.median(np.abs(np.log2(pred_ms / actual_ms)))),
    }


# ---------------------------------------------------------------- driver

def evaluate_key(rows: Rows) -> dict:
    test = split_games(rows)
    train = ~test
    test_rows = np.flatnonzero(test)
    result: dict = {
        "games": {"train": int(len(np.unique(rows.game[train]))), "test": int(len(np.unique(rows.game[test])))},
        "rows": {"train": int(train.sum()), "test": int(test.sum())},
        "coverage": float((rows.target[test] >= 0).mean()),
        "noCandidateRows": float((np.diff(rows.offsets)[test] == 0).mean()),
    }
    x, names, row_of = logit_features(rows)
    w = fit_logit(rows, x, row_of, train)
    scores = {"nearest": nearest_scores(rows), "logit": (x.astype(np.float64) @ w)}
    result["nextMove"] = {}
    for name, sc in scores.items():
        ranks = rank_of_target(sc, rows, test_rows)
        pk = predicted_kind(sc, rows, test_rows)
        m = move_metrics(ranks, pk, rows.kind[test_rows])
        def breakdown(labels: np.ndarray, names: tuple[str, ...]) -> dict:
            out = {}
            for i, label in enumerate(names):
                sel = labels == i
                if sel.any():
                    out[label] = {"n": int(sel.sum()), "top1": float((ranks[sel] == 1).mean()),
                                  "top3": float(((ranks[sel] >= 1) & (ranks[sel] <= 3)).mean())}
            return out
        m["byActualKind"] = breakdown(rows.kind[test_rows], KINDS)
        m["byActualTier"] = breakdown(rows.tier[test_rows], TIERS)
        m["byRegime"] = breakdown(rows.regime[test_rows], REGIMES)
        result["nextMove"][name] = m
    result["logitWeights"] = sorted(({"feature": n, "weight": float(v)} for n, v in zip(names, w)),
                                    key=lambda d: -abs(d["weight"]))

    valid = np.isfinite(rows.gap) & (rows.gap >= MIN_GAP_MS) & (rows.gap <= MAX_GAP_MS)
    result["timing"] = {"excludedGapRows": float((~valid[test]).mean())}
    tr, te = train & valid, test & valid
    med = float(np.median(rows.gap[tr]))
    result["timing"]["median"] = {**timing_metrics(np.full(te.sum(), med), rows.gap[te]), "trainMedianMs": med}
    for name, given in (("prefix", False), ("given_move", True)):
        tx, tnames = timing_features(rows, given)
        beta = fit_ridge(tx[tr], np.log(rows.gap[tr]))
        pred = np.exp(tx[te] @ beta)
        by_regime = {}
        for i, label in enumerate(REGIMES):
            sel = rows.regime[te] == i
            if sel.any():
                by_regime[label] = {**timing_metrics(pred[sel], rows.gap[te][sel]),
                                    "actualMedianMs": float(np.median(rows.gap[te][sel])),
                                    "predictedMedianMs": float(np.median(pred[sel]))}
        result["timing"][name] = {**timing_metrics(pred, rows.gap[te]), "byRegime": by_regime,
                                  "coefficientsLogMs": {n: float(b) for n, b in zip(tnames, beta)}}
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("data_dir", type=pathlib.Path)
    parser.add_argument("out_json", type=pathlib.Path)
    args = parser.parse_args()
    by_key = load(args.data_dir)
    report = {"testFraction": TEST_FRACTION, "split": "chronological by game endedAt, per board size",
              "boards": {key: evaluate_key(by_key[key]) for key in sorted(by_key)}}
    args.out_json.parent.mkdir(parents=True, exist_ok=True)
    args.out_json.write_text(json.dumps(report, indent=1) + "\n")
    for key, r in report["boards"].items():
        nm, tm = r["nextMove"], r["timing"]
        print(f"{key}: test games {r['games']['test']} rows {r['rows']['test']} coverage {r['coverage']:.3f}")
        for name, m in nm.items():
            print(f"  move {name:8s} top1 {m['top1']:.3f} top3 {m['top3']:.3f} type {m['actionTypeAccuracy']:.3f} mrr {m['meanReciprocalRank']:.3f}")
        for name in ("median", "prefix", "given_move"):
            m = tm[name]
            print(f"  time {name:10s} MAE {m['maeMs']:.0f} ms  medAE {m['medianAbsErrorMs']:.0f} ms  med|log2| {m['medianAbsLog2Ratio']:.3f}")


if __name__ == "__main__":
    main()
