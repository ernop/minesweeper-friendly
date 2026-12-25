"""Held-out evaluation of next-move and press-to-press timing prediction.

Reads ``steps.jsonl.gz`` (build-steps.js) and, per board size, splits games
chronologically: the latest ``TEST_FRACTION`` of games by ``endedAt`` are the
held-out test set, everything earlier trains. Nothing from a test game is
seen while fitting.

Next-move models (score every candidate move the visible clues prove, rank):

- ``nearest``: closest candidate to the previous move (Chebyshev), ties by
  youngest deducible-since age, then chord > flag > reveal.
- ``logit``: conditional logit (softmax over the row's candidates) on
  interpretable feature groups: distance from the previous move, distance
  relative to the nearest option, deducible-since age, action transition,
  return to recent work (distance to moves k-2 .. k-9), direction of travel
  (continuing or reversing the last hop), work density around the candidate,
  recent cursor dwell around it before the previous move (a gaze proxy),
  proof level and payoff, direction and edge. The features are next-move.js's
  (the app's replay readout), read from build-features.js output, so the app
  and these models share one definition. Its weights are the "why";
  ``logitAblation`` refits without each group to show what each one carries,
  and ``logitReasons`` names the group that decides each held-out pick
  (explain.py prints the same split move by move).
- ``cursorLead``: live-intent variant. At ``press - L`` ms (L in
  build-steps.js CURSOR_LEADS_MS) the ``logit`` features plus the cursor's
  position and heading so far. Scored only on rows where that moment falls
  after the previous move took effect, and compared with ``logit`` on the
  same rows. Each lead is fit separately, so the model is conditioned on the
  press coming L ms later: it measures how early the cursor gives the target
  away, not a forecast of when the press comes.

A move outside the candidate set (guess, unflag, wrong flag) is a miss for
every model; ``coverage`` reports how often the actual move was a candidate.

Timing models (log press-to-press gap, ms):

- ``median``: training median per board size.
- ``prefix``: ridge regression on what is known before the move (previous
  action, information just opened, previous gap, candidates available).
- ``given_move``: ``prefix`` features plus the actual move's transition,
  distance, age, and technique tier: explains why a known move took its time.

Usage: .venv/bin/python evaluate.py DATA_DIR OUT_JSON
  (after node build-steps.js DATA_DIR && node build-features.js DATA_DIR)
"""

from __future__ import annotations

import argparse
import dataclasses
import gzip
import hashlib
import io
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
DIST_BANDS = ((0, 0), (1, 1), (2, 2), (3, 4), (5, 7), (8, 10_000))
AGE_BANDS = ((0, 0), (1, 1), (2, 3), (4, 9), (10, 10_000))
TIERS = ("counting", "overlap", "coupled", "guess", "unflag")
# Moves this many cells (Chebyshev) from the previous one are jumps (mind-map.js regime).
JUMP_DIST = 3
# Moves k-2 .. k-(TRAIL_LEN+1) are a row's recent work (next-move.js NEXT_MOVE_TRAIL_LEN).
TRAIL_LEN = 8
CURSOR_LEADS_MS = (100, 200, 400)  # build-steps.js CURSOR_LEADS_MS
MOVING_CELLS = 0.1  # cursor travel per HEADING_MS (50 ms) that counts as moving: 2 cells/s, mind-map.js hover speed
# Per candidate in steps.jsonl.gz: index, kind, age, level, extra, then cursor
# dwell ms over its 3x3 block in each of next-move.js's three prefix windows.
CAND_FIELDS = 8
NO_TRAIL_DIST = 10_000  # no such move yet: falls in the farthest band
FEATURES_DIR = "next-move-features"  # build-features.js output in the data dir
REPO = pathlib.Path(__file__).resolve().parents[2]
# build-features.js FEATURE_SOURCES: the code that decides the matrix.
FEATURE_SOURCES = ("next-move.js", "analysis/mentation_eval/build-features.js", "analysis/mentation_eval/build-steps.js")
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
    start: np.ndarray  # the game's start per row: endedAt - timeMs of its history.json record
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
    action_xy: np.ndarray  # (rows, 2) where the move's deciding button event happened, cell units
    press_xy: np.ndarray  # (rows, 2) where an open's or chord's left press happened, cell units; nan for a flag or no matched press
    prev_opened: np.ndarray
    prev_opened_zeros: np.ndarray  # empty squares the previous move opened (for move 1, the first reveal)
    detour_ms: np.ndarray  # pointer detour before the move (mind-map); nan when the interval has no pointer annotation
    prev_gap: np.ndarray
    rem_safe: np.ndarray
    regime: np.ndarray  # index into REGIMES
    trail: np.ndarray  # (rows, TRAIL_LEN) cells of moves k-2, k-3, ...; -1 before the game's first reveal
    cursor: np.ndarray  # (rows, leads, 4) cursor x, y at press-L and 50 ms earlier, cell units; nan when unavailable
    offsets: np.ndarray  # candidate slice per row
    c_index: np.ndarray
    c_kind: np.ndarray
    c_age: np.ndarray
    c_level: np.ndarray  # index into next-move.js NEXT_MOVE_LEVELS
    c_extra: np.ndarray  # next-move.js candidate extra: squares a chord opens, numbers a flag completes, chord-reachable open
    c_tech: np.ndarray  # index into tech_names: the mind-map technique class of the move playing the candidate
    tech_names: tuple[str, ...]
    data_dir: pathlib.Path  # holds the steps.jsonl.gz these rows came from and its feature matrix
    steps_sha256: str  # of the steps.jsonl.gz bytes these rows were parsed from
    history_sha256: str  # of the history.json bytes their start times were parsed from
    feature_sources: dict[str, str]  # SHA-256 of each FEATURE_SOURCES file as load read it: the code their features must come from
    row_first: int  # this Rows' first row's position number in the feature matrix (0 unless a subset)


def load(data_dir: pathlib.Path) -> dict[str, Rows]:
    by_key: dict[str, list[dict]] = {}
    raw = (data_dir / "steps.jsonl.gz").read_bytes()
    steps_sha256 = hashlib.sha256(raw).hexdigest()
    with gzip.open(io.BytesIO(raw), "rt") as f:
        for line in f:
            r = json.loads(line)
            by_key.setdefault(r["key"], []).append(r)
    history_bytes = (data_dir / "history.json").read_bytes()
    history_sha256 = hashlib.sha256(history_bytes).hexdigest()
    history = json.loads(history_bytes)
    feature_sources = {f: hashlib.sha256((REPO / f).read_bytes()).hexdigest() for f in FEATURE_SOURCES}
    out = {}
    for key, rows in by_key.items():
        rows.sort(key=lambda r: (r["endedAt"], r["k"]))
        n = len(rows)
        game = np.array([r["endedAt"] for r in rows], dtype=np.int64)
        start_of = {r["endedAt"]: r["endedAt"] - r["timeMs"] for r in history[key]}
        missing = sorted(set(game.tolist()) - set(start_of))
        if missing:
            raise ValueError(f"{key}: {len(missing)} traced games have no history.json record (first {missing[0]})")
        opened = np.array([r["opened"] for r in rows], dtype=np.int32)
        gap = np.array([np.nan if r["gapMs"] is None else r["gapMs"] for r in rows], dtype=np.float64)
        same_game_prev = np.r_[False, game[1:] == game[:-1]]
        # The first scored move follows the first reveal, whose opened count is
        # not a row; mark it -1 (its own band) rather than inventing a value.
        prev_opened = np.where(same_game_prev, np.r_[0, opened[:-1]], -1)
        prev_gap = np.where(same_game_prev, np.r_[np.nan, gap[:-1]], np.nan)
        prev_index = np.array([r["prevIndex"] for r in rows], dtype=np.int32)
        # Rows of one game are contiguous and consecutive in k, so row r-j's
        # previous move is move k-1-j of the same game when both share endedAt.
        trail = np.full((n, TRAIL_LEN), -1, dtype=np.int32)
        for j in range(1, TRAIL_LEN + 1):
            same = game[j:] == game[:-j]
            trail[j:, j - 1] = np.where(same, prev_index[:-j], -1)
        offsets = np.zeros(n + 1, dtype=np.int64)
        offsets[1:] = np.cumsum([len(r["cands"]) for r in rows])
        cands = np.array([c for r in rows for c in r["cands"]], dtype=np.int32)
        if cands.ndim != 2 or cands.shape[1] != CAND_FIELDS:
            raise ValueError(f"candidates have shape {cands.shape}, want (n, {CAND_FIELDS}): rebuild steps.jsonl.gz with build-steps.js")
        if any(len(r["candTech"]) != len(r["cands"]) for r in rows):
            raise ValueError("a row's candTech does not match its candidates: rebuild steps.jsonl.gz with build-steps.js")
        tech_names = tuple(sorted({t for r in rows for t in r["candTech"]}))
        tech_code = {t: i for i, t in enumerate(tech_names)}
        c_tech = np.array([tech_code[t] for r in rows for t in r["candTech"]], dtype=np.int16)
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
            elif dist >= JUMP_DIST:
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
        cursor = np.array([[c if c is not None else [np.nan] * 4 for c in r["cursorLead"]] for r in rows],
                          dtype=np.float64)
        if cursor.shape != (n, len(CURSOR_LEADS_MS), 4):
            raise ValueError(f"cursorLead shape {cursor.shape}: rebuild steps.jsonl.gz with build-steps.js")
        out[key] = Rows(
            key=key, game=game, start=np.array([start_of[g] for g in game.tolist()], dtype=np.int64),
            k=np.array([r["k"] for r in rows]),
            prev_index=prev_index, prev_kind=np.array([r["prevKind"] for r in rows]),
            index=np.array([r["index"] for r in rows]), kind=np.array([r["kind"] for r in rows]),
            gap=gap, noops=np.array([r["noopsBefore"] for r in rows]), tier=tier,
            tech=[r["techId"] for r in rows], target=np.array([r["target"] for r in rows]),
            action_xy=np.array([r["actionXY"] for r in rows], dtype=np.float64).reshape(n, 2),
            press_xy=np.array([r["pressXY"] if r["pressXY"] is not None else [np.nan, np.nan] for r in rows],
                              dtype=np.float64).reshape(n, 2),
            prev_opened=prev_opened, prev_opened_zeros=np.array([r["prevOpenedZeros"] for r in rows], dtype=np.int32),
            detour_ms=np.array([np.nan if r["pointer"] is None else r["pointer"]["detourMs"] for r in rows],
                               dtype=np.float64),
            prev_gap=prev_gap, rem_safe=np.array([r["remSafe"] for r in rows]), regime=regime,
            trail=trail, cursor=cursor,
            offsets=offsets, c_index=cands[:, 0], c_kind=cands[:, 1], c_age=cands[:, 2],
            c_level=cands[:, 3], c_extra=cands[:, 4], c_tech=c_tech, tech_names=tech_names,
            data_dir=data_dir, steps_sha256=steps_sha256, history_sha256=history_sha256,
            feature_sources=feature_sources, row_first=0,
        )
    return out


ROW_FIELDS_PER_CANDIDATE = ("c_index", "c_kind", "c_age", "c_level", "c_extra", "c_tech")
ROW_FIELDS_SHARED = ("key", "data_dir", "steps_sha256", "history_sha256", "feature_sources", "tech_names")


def row_range(rows: Rows, first: int, stop: int) -> Rows:
    """Rows ``first`` to ``stop - 1`` with their candidates, reading their
    slice of the feature matrix. A range of whole games scores exactly as
    inside the full set: every feature is computed within a game."""
    if not 0 <= first < stop <= len(rows.k):
        raise ValueError(f"row range {first}..{stop} is not inside {len(rows.k)} rows")
    if first > 0 and rows.game[first - 1] == rows.game[first] or stop < len(rows.k) and rows.game[stop] == rows.game[stop - 1]:
        raise ValueError(f"row range {first}..{stop} splits a game")
    a, b = int(rows.offsets[first]), int(rows.offsets[stop])
    fields = {}
    for f in dataclasses.fields(rows):
        value = getattr(rows, f.name)
        if f.name in ROW_FIELDS_SHARED:
            fields[f.name] = value
        elif f.name == "row_first":
            fields[f.name] = value + first
        elif f.name == "offsets":
            fields[f.name] = value[first:stop + 1] - a
        elif f.name in ROW_FIELDS_PER_CANDIDATE:
            fields[f.name] = value[a:b]
        else:
            fields[f.name] = value[first:stop]
    return Rows(**fields)


def check_no_overlap(rows: Rows, fit: np.ndarray, held_out: np.ndarray, what: str) -> None:
    """Raise if a game in ``fit`` ended after a game in ``held_out`` started
    (a board left open in another tab): splits are by end time, so the fit
    used on that game would have seen a result not known when it began."""
    if fit.any() and held_out.any() and rows.game[fit].max() > rows.start[held_out].min():
        raise ValueError(f"{rows.key} {what}: a fitted game ended at {int(rows.game[fit].max())} after a held-out "
                         f"game started at {int(rows.start[held_out].min())}; purge overlapping games from the fit")


def split_games(rows: Rows) -> np.ndarray:
    """Boolean per row: True for held-out test rows (latest games); checked
    with check_no_overlap."""
    games = np.unique(rows.game)
    cutoff = games[int(np.floor(len(games) * (1 - TEST_FRACTION)))]
    test = rows.game >= cutoff
    check_no_overlap(rows, ~test, test, "test split")
    return test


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


def logit_features(rows: Rows) -> tuple[np.ndarray, list[str], list[str], np.ndarray]:
    """Candidate features as next-move.js builds them (build-features.js
    output), their names, the feature group of each, and row_of. Raises
    unless the matrix was built from the same steps bytes by the feature
    code these rows name (as load read it, not as it is now), each array
    file is the one features.json was written with, and its positions and
    candidates are exactly these rows'."""
    out_dir = rows.data_dir / FEATURES_DIR
    rebuild = f"rerun node build-features.js {rows.data_dir}"
    meta = json.loads((out_dir / "features.json").read_text())
    if meta["stepsSha256"] != rows.steps_sha256:
        raise ValueError(f"{out_dir} was built from other steps.jsonl.gz bytes than these rows: {rebuild}")
    want = rows.feature_sources
    if meta["sources"] != want:
        changed = sorted(f for f in set(meta["sources"]) | set(want) if meta["sources"].get(f) != want.get(f))
        raise ValueError(f"{out_dir} was built by other feature code ({', '.join(changed)}): {rebuild}")
    size = meta["sizes"][rows.key]
    prefix = out_dir / size["file"]

    def column(suffix: str, dtype: type, length: int) -> np.ndarray:
        # Hashes the bytes it returns, so arrays of another or an interrupted build are refused.
        raw = pathlib.Path(f"{prefix}.{suffix}").read_bytes()
        if hashlib.sha256(raw).hexdigest() != size["sha256"][suffix]:
            raise ValueError(f"{prefix}.{suffix} is not the file features.json was written with: {rebuild}")
        values = np.frombuffer(raw, dtype=dtype)
        if len(values) != length:
            raise ValueError(f"{prefix}.{suffix} holds {len(values)} values, not {length}: {rebuild}")
        return values

    p, n = rows.row_first, len(rows.k)
    pos = column("pos.i32", np.int32, size["positions"] + 1)
    if p + n > size["positions"]:
        raise ValueError(f"{prefix}: rows {p}..{p + n} lie past its {size['positions']} positions: {rebuild}")
    a, b = int(pos[p]), int(pos[p + n])
    lined_up = (np.array_equal(pos[p:p + n + 1] - a, rows.offsets)
                and np.array_equal(column("game.f64", np.float64, size["positions"])[p:p + n], rows.game)
                and np.array_equal(column("move.i32", np.int32, size["positions"])[p:p + n], rows.k)
                and np.array_equal(column("cell.i32", np.int32, size["candidates"])[a:b], rows.c_index)
                and np.array_equal(column("kind.i8", np.int8, size["candidates"])[a:b], rows.c_kind))
    if not lined_up:
        raise ValueError(f"{prefix}: positions or candidates do not line up with these rows: {rebuild}")
    indptr = np.array(column("indptr.i32", np.int32, size["candidates"] + 1)[a:b + 1], dtype=np.int64)
    col = column("col.i32", np.int32, size["nonzeros"])[indptr[0]:indptr[-1]]
    val = column("val.f32", np.float32, size["nonzeros"])[indptr[0]:indptr[-1]]
    x = np.zeros((b - a, len(meta["names"])), dtype=np.float32)
    x[np.repeat(np.arange(b - a), np.diff(indptr)), col] = val
    row_of = np.repeat(np.arange(n), np.diff(rows.offsets))
    return x, meta["names"], meta["groups"], row_of


def segment_softmax_loss(w: np.ndarray, x: np.ndarray, row_of: np.ndarray, offsets: np.ndarray,
                         target_pos: np.ndarray, target_sum: np.ndarray) -> tuple[float, np.ndarray]:
    n_rows = len(target_pos)
    s = x @ w
    seg_max = np.maximum.reduceat(s, offsets[:-1])
    e = np.exp(s - seg_max[row_of])
    z = np.add.reduceat(e, offsets[:-1])
    p = e / z[row_of]
    loss = -(s[target_pos] - seg_max - np.log(z)).sum() / n_rows + LOGIT_L2 * (w @ w)
    grad = -(target_sum - x.T @ p) / n_rows + 2 * LOGIT_L2 * w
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
                   args=(sub_x, sub_row_of, sub_offsets, target_pos, sub_x[target_pos].sum(axis=0)))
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


def breakdown(ranks: np.ndarray, labels: np.ndarray, names: tuple[str, ...]) -> dict:
    out = {}
    for i, label in enumerate(names):
        sel = labels == i
        if sel.any():
            out[label] = {"n": int(sel.sum()), "top1": float((ranks[sel] == 1).mean()),
                          "top3": float(((ranks[sel] >= 1) & (ranks[sel] <= 3)).mean())}
    return out


def cursor_features(rows: Rows, row_of: np.ndarray, lead: int) -> tuple[np.ndarray, list[str]]:
    """Where the cursor is ``lead`` ms before the press relative to each candidate."""
    width = WIDTHS[rows.key]
    cur = rows.cursor[:, CURSOR_LEADS_MS.index(lead)][row_of]
    # Candidate cell centres in the same cell units as the cursor.
    ux = rows.c_index % width + 0.5 - cur[:, 0]
    uy = rows.c_index // width + 0.5 - cur[:, 1]
    vx, vy = cur[:, 0] - cur[:, 2], cur[:, 1] - cur[:, 3]
    speed = np.hypot(vx, vy)
    reach = np.hypot(ux, uy)
    moving = speed >= MOVING_CELLS
    cos = np.where(moving & (reach > 0), (vx * ux + vy * uy) / np.maximum(speed * reach, 1e-9), 0.0)
    cheb = np.maximum(np.abs(ux), np.abs(uy))
    cols = [cheb < 0.5, cheb < 1.5, np.log1p(reach), moving & (cos >= 0.8), moving & (cos <= -0.5),
            np.where(moving & (cos >= 0.8), np.log1p(reach), 0.0)]
    names = ["cursor over it", "cursor within one cell", "log(1+distance from cursor)",
             "cursor heading toward it", "cursor heading away from it", "heading toward it x log(1+distance)"]
    return np.stack([np.asarray(c, dtype=np.float32) for c in cols], axis=1), names


def next_move_report(scores: np.ndarray, rows: Rows, sel: np.ndarray) -> dict:
    ranks = rank_of_target(scores, rows, sel)
    m = move_metrics(ranks, predicted_kind(scores, rows, sel), rows.kind[sel])
    m["byActualKind"] = breakdown(ranks, rows.kind[sel], KINDS)
    m["byActualTier"] = breakdown(ranks, rows.tier[sel], TIERS)
    m["byRegime"] = breakdown(ranks, rows.regime[sel], REGIMES)
    return m


def regime_top1(scores: np.ndarray, rows: Rows, sel: np.ndarray) -> dict:
    ranks = rank_of_target(scores, rows, sel)
    out = {"top1": float((ranks == 1).mean()), "top3": float(((ranks >= 1) & (ranks <= 3)).mean())}
    for name in ("jump", "detour"):
        in_regime = rows.regime[sel] == REGIMES.index(name)
        out[f"{name}Top1"] = float((ranks[in_regime] == 1).mean())
    return out


def group_contributions(x: np.ndarray, w: np.ndarray, groups: list[str]) -> tuple[np.ndarray, list[str]]:
    """Per candidate, the logit score split into one summand per feature group."""
    names = list(dict.fromkeys(groups))
    group_arr = np.array(groups)
    return np.stack([x[:, group_arr == g] @ w[group_arr == g].astype(np.float32) for g in names], axis=1), names


def deciding_groups(contrib: np.ndarray, group_names: list[str], scores: np.ndarray, rows: Rows,
                    sel: np.ndarray) -> dict:
    """Which feature group decides each pick.

    Right picks (top-1 is the actual move, 2+ candidates): the pick's lead
    over the runner-up, split by group; the group adding the most is the
    deciding reason. Wrong picks (actual move ranked 2+): the pick's lead over
    the actual move; the group adding the most is what led the model astray.
    """
    def summarize(diffs: list[np.ndarray], regimes: list[int]) -> dict:
        d = np.array(diffs)
        top = d.argmax(axis=1)
        reg = np.array(regimes)
        out = {"n": len(d), "share": {g: float((top == i).mean()) for i, g in enumerate(group_names)},
               "meanLead": {g: float(d[:, i].mean()) for i, g in enumerate(group_names)}}
        for name in ("fresh", "jump"):
            in_regime = reg == REGIMES.index(name)
            out[f"{name}Share"] = {g: float((top[in_regime] == i).mean()) for i, g in enumerate(group_names)}
        return out

    right, right_regime, wrong, wrong_regime = [], [], [], []
    for r in sel:
        a, b = rows.offsets[r], rows.offsets[r + 1]
        t = rows.target[r]
        if b - a < 2 or t < 0:
            continue
        order = np.argsort(-scores[a:b], kind="stable")
        if order[0] == t and scores[a + order[1]] < scores[a + t]:
            right.append(contrib[a + t] - contrib[a + order[1]])
            right_regime.append(rows.regime[r])
        elif order[0] != t:
            wrong.append(contrib[a + order[0]] - contrib[a + t])
            wrong_regime.append(rows.regime[r])
    return {"rightPicks": summarize(right, right_regime), "wrongPicks": summarize(wrong, wrong_regime)}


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
    # Is there work next to the hand, or must the eyes search for it?
    row_of, _, _, c_dist, _ = candidate_geometry(rows)
    has_cands = ncand > 0
    nearest = np.full(len(rows.k), NO_TRAIL_DIST)
    nearest[has_cands] = np.minimum.reduceat(c_dist, rows.offsets[:-1][has_cands])
    for name, mask in (("nearest option 2 cells away", nearest == 2), ("nearest option 3-4 cells away", (nearest >= 3) & (nearest <= 4)),
                       ("nearest option 5+ cells away", (nearest >= 5) & has_cands)):
        cols.append(mask)
        names.append(name)
    cols.append(np.log1p(np.bincount(row_of, weights=c_dist <= 2, minlength=len(rows.k))))
    names.append("log(1+options within 2 cells)")
    cols.append(np.log1p(np.bincount(row_of, weights=rows.c_age == 0, minlength=len(rows.k))))
    names.append("log(1+options proven by the previous move)")
    if given_move:
        width = WIDTHS[rows.key]
        dist = np.maximum(np.abs(rows.index % width - rows.prev_index % width),
                          np.abs(rows.index // width - rows.prev_index // width))
        dist_band = band_of(dist, DIST_BANDS)
        skipped = np.where(has_cands, dist - nearest, 0)
        for name, mask in (("move skips options 1-2 cells closer", (skipped >= 1) & (skipped <= 2)),
                           ("move skips options 3+ cells closer", skipped >= 3)):
            cols.append(mask)
            names.append(name)
        k2 = rows.trail[:, 0]
        k2_dist = np.maximum(np.abs(rows.index % width - k2 % width), np.abs(rows.index // width - k2 // width))
        cols.append((k2 >= 0) & (k2_dist <= 1) & (dist >= JUMP_DIST))
        names.append(f"move returns next to move k-2 from {JUMP_DIST}+ cells away")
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
    x, names, groups, row_of = logit_features(rows)
    w = fit_logit(rows, x, row_of, train)
    logit_scores = x.astype(np.float64) @ w
    result["nextMove"] = {name: next_move_report(sc, rows, test_rows)
                          for name, sc in (("nearest", nearest_scores(rows)), ("logit", logit_scores))}
    result["logitWeights"] = sorted(({"feature": n, "group": g, "weight": float(v)} for n, g, v in zip(names, groups, w)),
                                    key=lambda d: -abs(d["weight"]))

    contrib, group_names = group_contributions(x, w, groups)
    result["logitReasons"] = deciding_groups(contrib, group_names, logit_scores, rows, test_rows)
    del contrib

    full = regime_top1(logit_scores, rows, test_rows)
    result["logitAblation"] = {"all groups": full}
    group_arr = np.array(groups)
    for group in dict.fromkeys(groups):
        keep = group_arr != group
        xg = x[:, keep]
        wg = fit_logit(rows, xg, row_of, train)
        r = regime_top1(xg.astype(np.float64) @ wg, rows, test_rows)
        r["top1Drop"] = full["top1"] - r["top1"]
        result["logitAblation"][f"without {group}"] = r
        del xg

    result["cursorLead"] = {}
    for lead in CURSOR_LEADS_MS:
        available = np.isfinite(rows.cursor[:, CURSOR_LEADS_MS.index(lead), 0])
        lead_test = np.flatnonzero(test & available)
        cx, cnames = cursor_features(rows, row_of, lead)
        # Rows without a cursor at this lead are neither fit nor scored; zeroing
        # their nan features only keeps the matrix product finite.
        xl = np.hstack([x, np.nan_to_num(cx)])
        del cx
        wl = fit_logit(rows, xl, row_of, train & available)
        result["cursorLead"][str(lead)] = {
            "testRowsWithCursor": float(available[test].mean()),
            "logit": next_move_report(logit_scores, rows, lead_test),
            "logitWithCursor": next_move_report(xl.astype(np.float64) @ wl, rows, lead_test),
            "cursorWeights": {n: float(v) for n, v in zip(cnames, wl[len(names):])},
        }
        del xl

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
        for name, m in r["logitAblation"].items():
            print(f"  ablate {name:42s} top1 {m['top1']:.3f} jump {m['jumpTop1']:.3f} detour {m['detourTop1']:.3f}")
        for lead, m in r["cursorLead"].items():
            a, c = m["logit"], m["logitWithCursor"]
            print(f"  lead {lead:>3s} ms rows {m['testRowsWithCursor']:.2f}  top1 {a['top1']:.3f} -> {c['top1']:.3f}"
                  f"  jump {a['byRegime']['jump']['top1']:.3f} -> {c['byRegime']['jump']['top1']:.3f}"
                  f"  detour {a['byRegime']['detour']['top1']:.3f} -> {c['byRegime']['detour']['top1']:.3f}")
        for name in ("median", "prefix", "given_move"):
            m = tm[name]
            print(f"  time {name:10s} MAE {m['maeMs']:.0f} ms  medAE {m['medianAbsErrorMs']:.0f} ms  med|log2| {m['medianAbsLog2Ratio']:.3f}")


if __name__ == "__main__":
    main()
