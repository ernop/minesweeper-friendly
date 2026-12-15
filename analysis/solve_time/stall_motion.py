"""What the cursor does during stalls with an easy move on offer, and
whether candidate age (deducible-since) explains stalls and the move
played after them. Follows reference/stalls-2026-12-15.md, which found
that most stalls come while a counting move is on offer, mostly before an
area switch, and left open what the player does during them.

Exploratory: the games are the stall study's (the 2026-12-11 extract, all
used by earlier studies), so a result here is a lead, not a confirmation.
Games reserved for the frozen live confirmations are not in the extract.

Games, stalls, positions, and categories are stalls.py's, unchanged
(stall-moves.jsonl.gz from build-stalls.js). build-stall-paths.js adds,
per move row, each candidate's deducible-since age (moves since the square
was first proven; 0 when the previous move proved it) and, per gap over
2 s, the cursor path in board-cell units.

- **Easy stall:** a stall (a press-to-press gap over the cut, 3 s primary,
  2 s and 5 s secondary) whose category is "area switch" or "local,
  counting on offer": focused and on the board, with a counting move on
  offer, and the move played 3 or more squares from the previous move
  (area switch) or within 2 (local).
- **Search window:** from the stall's start to APPROACH_MS before its end,
  leaving out most of the final aimed movement to the square pressed (an
  aimed movement can start earlier; the approach cut is varied below).
- **Motion over the window:**
  - path: the cursor's travel, in cells;
  - excursion: the farthest the cursor went from the straight segment
    joining its position at the stall's start to the centre of the square
    of the move played. Direct travel toward that square adds nothing, so
    an area switch gets no credit for its longer trip. The measure leans
    the other way too: movement along a long segment adds nothing, while
    the same movement beside a short one does, so it can understate search
    before area switches, never overstate it.
  - radius (secondary): the farthest the cursor went from its start,
    which leans toward area switches.
- **Motion types:** motionless (path under STILL_CELLS); a sweep
  (excursion over SWEEP_CELLS); localized otherwise.
- **Board movement:** a path point added because the board moved under a
  still cursor (scroll or resize) is not hand movement. Stalls whose window
  holds one are left out of every motion measure and counted.
- **Left behind:** a counting candidate of age LEFT_BEHIND_AGE or more.

Primary tests, fixed before any run on these games; each interval is
two-sided at PRIMARY_LEVEL (Bonferroni over three) from BOOTSTRAP play-day
resamples, seed SEED, both sizes pooled:
- **P1 (search before area switches):** among easy stalls without board
  movement, the share that are sweeps before an area switch minus the
  share before a local move. Searching for where to go next predicts a
  positive difference; it is established if the interval lies above 0.
  Because the excursion can understate search before area switches, an
  interval below 0 is reported as not established, not as less search.
- **P2 (age and stall occurrence):** among move rows with a counting move
  on offer, the held-out log-loss of whether the move holds a stall, with
  AGE_FEATURES added to stalls.py's position model, minus the position
  model alone (the stall study's L2 logistic and rolling-origin folds per
  size). The position model drops the three proof-level indicators, which
  are 0 by construction once a counting move is on offer. Age adds if the
  interval lies below 0.
- **P3 (left-behind choice after stalls):** among moves in easy positions
  whose played move was a counting candidate, the share played on a
  left-behind candidate after a stall minus the share with no stall. A
  move counts when a counting move was on offer, its interval was focused
  and on the board (unfocused and off-board time each under 1 s), and every
  stall assigned to it is an easy stall; a move with any other stall is
  left out. Returning to left-behind work after stalls predicts a positive
  difference; established if the interval lies above 0, reversed if below.

Secondary or descriptive (95% intervals, no multiplicity control): each
primary per size and at 2 s and 5 s; P1 at sweep thresholds 2 and 5
cells, at approach cuts of 500 and 2000 ms, and with the radius in place
of the excursion; motion-type shares per size and category; per motion type the
share ending on a counting move and the median stall length; the stall
rate by the youngest counting candidate's age band (next-move.js bands);
the left-behind share after each motion type; and the next-move model's
held-out log-loss without its deducible-since age group (evaluate.py
features, its latest-games split), per move with at least two candidates.

Reproduction check: the easy stalls at 3 s per size must number the stall
study's (analysis/solve_time/stalls-2026-12-15.json, area switch plus
local); every game's paths file line must match its stall-moves line.

Usage (from analysis/mentation_eval, after build-stalls.js and
build-stall-paths.js):
  .venv/bin/python ../solve_time/stall_motion.py data data/stall-motion.json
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
import stalls as sl  # noqa: E402
import solve_time as st  # noqa: E402

KEYS = sl.KEYS
CUTS_MS = sl.CUTS_MS
PATH_FLOOR_MS = 2000  # build-stall-paths.js PATH_FLOOR_MS: paths exist for gaps longer than this
APPROACH_MS = 1000
APPROACH_SENSITIVITY_MS = (500, 2000)
STILL_CELLS = 1.0
SWEEP_CELLS = 3.0
SWEEP_SENSITIVITY = (2.0, 5.0)
METRICS = ("excursion", "radius")
EASY = ("area switch", "local, counting on offer")
AREA_SWITCH = EASY[0]
MOTIONS = ("motionless", "localized", "sweep")
LEFT_BEHIND_AGE = 4
# next-move.js NEXT_MOVE_AGE_BANDS.
AGE_BANDS = ((0, 0), (1, 1), (2, 3), (4, 9), (10, 10_000))
AGE_FEATURES = ("counting candidate proven by the previous move", "log(1+youngest counting age)",
                "log(1+oldest counting age)")
AGE_GROUP = "deducible-since age"
# stalls.py position features that are 0 by construction once a counting move is on offer.
CONSTANT_WITH_COUNTING = ("no proven move", "whole-board proof only", "overlap proof only")
P2_POSITION = [i for i, f in enumerate(sl.POSITION_FEATURES) if f not in CONSTANT_WITH_COUNTING]
BOOTSTRAP = sl.BOOTSTRAP
SEED = 20261216
PRIMARY_LEVEL = 1 - 0.05 / 3
SECONDARY_LEVEL = 0.95
STALL_SNAPSHOT = HERE / "stalls-2026-12-15.json"


def target_xy(index: int, width: int) -> tuple[float, float]:
    """Centre of a square in board-cell units."""
    return index % width + 0.5, index // width + 0.5


def segment_distance(points: np.ndarray, a: np.ndarray, b: np.ndarray) -> np.ndarray:
    """Distance from each point (rows of ``points``) to the segment from ``a`` to ``b``."""
    ab = b - a
    denom = float(ab @ ab)
    t = np.zeros(len(points)) if denom == 0 else np.clip((points - a) @ ab / denom, 0.0, 1.0)
    return np.linalg.norm(points - (a + t[:, None] * ab), axis=1)


def window_motion(points: list[list[float]], start: float, end: float, target: tuple[float, float],
                  approach_ms: int = APPROACH_MS) -> dict:
    """Path length, excursion, and radius (cells) over the search window
    [start, end - approach_ms), and whether the board moved under the cursor in it."""
    if end - start <= approach_ms:
        raise ValueError(f"a {end - start} ms stall has no search window")
    if points[0][0] != start:
        raise ValueError(f"the path starts at {points[0][0]}, not at the stall's start {start}")
    window = [p for p in points if p[0] < end - approach_ms]
    xy = np.array([p[1:3] for p in window], dtype=np.float64)
    path = float(np.linalg.norm(np.diff(xy, axis=0), axis=1).sum())
    return {"path": path, "excursion": float(segment_distance(xy, xy[0], np.array(target)).max()),
            "radius": float(np.linalg.norm(xy - xy[0], axis=1).max()),
            "layoutChanged": any(p[3] == 1 for p in window)}


def motion_type(m: dict, sweep_cells: float = SWEEP_CELLS, metric: str = "excursion") -> str:
    """Motionless, sweep, or localized; raises for a window with board movement."""
    if m["layoutChanged"]:
        raise ValueError("a window with board movement has no motion type")
    if m["path"] < STILL_CELLS:
        return "motionless"
    return "sweep" if m[metric] > sweep_cells else "localized"


def counting_ages(row: list, ages: list[int]) -> list[int]:
    """Ages of the row's counting candidates."""
    lev = row[sl.R_CANDS][1::2]
    return [a for a, lv in zip(ages, lev) if lv == sl.COUNTING]


def played_age(row: list, ages: list[int]) -> int | None:
    """Age of the played move when it was a counting candidate, else None."""
    if row[sl.R_TARGET] < 0:
        return None
    idx, lev = row[sl.R_CANDS][0::2], row[sl.R_CANDS][1::2]
    hits = [a for i, lv, a in zip(idx, lev, ages) if i == row[sl.R_INDEX] and lv == sl.COUNTING]
    return hits[0] if hits else None


def age_features(rows: list[list], ages: list[list[int]]) -> np.ndarray:
    """Per row, AGE_FEATURES over its counting candidates (zeros without one)."""
    out = []
    for r, a in zip(rows, ages):
        c = counting_ages(r, a)
        out.append([bool(c) and min(c) == 0, np.log1p(min(c)) if c else 0.0, np.log1p(max(c)) if c else 0.0])
    return np.array(out, dtype=np.float64).reshape(-1, len(AGE_FEATURES))


def load(data_dir: pathlib.Path, history: dict) -> tuple[list[dict], dict]:
    """stalls.load_games's games, each joined with its ages and paths;
    raises unless every line matches."""
    games, left_out = sl.load_games(data_dir, history)
    extra = {}
    with gzip.open(data_dir / "stall-paths.jsonl.gz", "rt") as f:
        for line in f:
            p = json.loads(line)
            extra[(p["key"], p["endedAt"])] = p
    for g in games:
        p = extra.pop((g["key"], g["endedAt"]))
        if p["status"] != g["status"] or p["rows"] != len(g["rows"]) or len(p["ages"]) != len(g["rows"]):
            raise ValueError(f"{g['key']} {g['endedAt']}: stall-paths line does not match stall-moves")
        if any(len(a) * 2 != len(r[sl.R_CANDS]) for a, r in zip(p["ages"], g["rows"])):
            raise ValueError(f"{g['key']} {g['endedAt']}: ages do not match the candidates")
        paths = {k: pts for k, pts in p["paths"]}
        want = {k for k, gap in enumerate(g["gaps"]) if gap[sl.G_END] - gap[sl.G_START] > PATH_FLOOR_MS}
        if set(paths) != want:
            raise ValueError(f"{g['key']} {g['endedAt']}: paths for gaps {sorted(set(paths) ^ want)} differ")
        g["ages"], g["paths"] = p["ages"], paths
    if len(extra) != sum(left_out.values()):
        raise ValueError(f"{len(extra)} stall-paths lines left over for {sum(left_out.values())} games left out")
    return games, left_out


def easy_stalls(games: list[dict], cut_ms: int, approach_ms: int = APPROACH_MS) -> list[dict]:
    """Every easy stall over ``cut_ms``: size, play day, category, motion, length, and the move after it."""
    out = []
    for g in games:
        width = sl.DIMS[g["key"]][0]
        by_k = {r[sl.R_K]: j for j, r in enumerate(g["rows"])}
        for k, gap in enumerate(g["gaps"]):
            ms = gap[sl.G_END] - gap[sl.G_START]
            if ms <= cut_ms or gap[sl.G_ROW_K] < 1:
                continue
            j = by_k[gap[sl.G_ROW_K]]
            row = g["rows"][j]
            pos = sl.position(row, width)
            cat = sl.category(gap[sl.G_UNFOCUSED], gap[sl.G_OFF_BOARD], pos)
            if cat not in EASY:
                continue
            m = window_motion(g["paths"][k], gap[sl.G_START], gap[sl.G_END], target_xy(row[sl.R_INDEX], width),
                              approach_ms)
            out.append({"key": g["key"], "day": g["day"], "category": cat, "ms": ms, "motion": m,
                        "playedCounting": pos["playedCounting"], "playedAge": played_age(row, g["ages"][j])})
    return out


def share_difference(days: np.ndarray, group: np.ndarray, hit: np.ndarray, rng: np.random.Generator,
                     level: float) -> dict:
    """Share of ``hit`` within ``group`` minus within the rest, in points,
    with an interval from play-day resamples."""
    uniq, inv = np.unique(days, return_inverse=True)
    sums = np.stack([np.bincount(inv, weights=w, minlength=len(uniq)) for w in
                     (hit & group, group, hit & ~group, ~group)]).astype(np.float64)
    draws = rng.integers(0, len(uniq), size=(BOOTSTRAP, len(uniq)))
    boot = sums[:, draws].sum(axis=2)
    if not np.all(boot[1] > 0) or not np.all(boot[3] > 0):
        raise ValueError("a resample has no row in one group; the difference is undefined")
    diff = 100.0 * (boot[0] / boot[1] - boot[2] / boot[3])
    tail = 100 * (1 - level) / 2
    lo, hi = np.percentile(diff, [tail, 100 - tail])
    total = sums.sum(axis=1)
    return {"value": float(100.0 * (total[0] / total[1] - total[2] / total[3])), "ci": [float(lo), float(hi)],
            "level": level, "inGroup": int(total[1]), "rest": int(total[3]),
            "shareInGroup": float(100.0 * total[0] / total[1]), "shareInRest": float(100.0 * total[2] / total[3])}


def sweep_difference(stalls: list[dict], rng: np.random.Generator, level: float, sweep_cells: float = SWEEP_CELLS,
                     metric: str = "excursion") -> dict:
    """P1: among stalls without board movement, sweep share before area
    switches minus before local moves."""
    kept = [s for s in stalls if not s["motion"]["layoutChanged"]]
    days = np.array([s["day"] for s in kept], dtype=object)
    group = np.array([s["category"] == AREA_SWITCH for s in kept], dtype=bool)
    hit = np.array([motion_type(s["motion"], sweep_cells, metric) == "sweep" for s in kept], dtype=bool)
    return share_difference(days, group, hit, rng, level) | {"boardMovedStalls": len(stalls) - len(kept)}


def age_occurrence(games: list[dict], keys: tuple[str, ...], cut_ms: int, rng: np.random.Generator,
                   level: float) -> dict:
    """P2: on rows with a counting move on offer, held-out log-loss of stall
    occurrence, position plus age features minus position."""
    diff, days, per_key = [], [], {}
    n_pos = len(sl.POSITION_FEATURES)
    with_age = P2_POSITION + list(range(n_pos, n_pos + len(AGE_FEATURES)))
    for key in keys:
        kg = [g for g in games if g["key"] == key]
        width = sl.DIMS[key][0]
        feats, ys, keep = [], [], []
        for g in kg:
            feats.append(np.hstack([sl.row_features(g["rows"], key), age_features(g["rows"], g["ages"])]))
            ys.append(sl.stall_rows(g["rows"], g["gaps"], cut_ms).astype(np.float64))
            keep.append(np.array([sl.position(r, width)["easiest"] == sl.COUNTING for r in g["rows"]], dtype=bool))
        folds = st.split_sets(len(kg))["rollingOrigin"]
        st.check_chronological(np.array([g["started"] for g in kg]), np.array([g["endedAt"] for g in kg]), folds,
                               f"{key} stall occurrence with age")
        ll = {"position": [], "position+age": []}
        for tr, te in folds:
            x_tr = np.vstack([feats[i][keep[i]] for i in tr])
            x_te = np.vstack([feats[i][keep[i]] for i in te])
            y_tr = np.concatenate([ys[i][keep[i]] for i in tr])
            y_te = np.concatenate([ys[i][keep[i]] for i in te])
            for name, cols in (("position", P2_POSITION), ("position+age", with_age)):
                xs_tr, xs_te = sl.standardized(x_tr[:, cols], x_te[:, cols])
                ll[name].append(sl.log_loss(sl.fit_logistic(xs_tr, y_tr, sl.L2), xs_te, y_te))
            days.append(np.concatenate([np.full(int(keep[i].sum()), kg[i]["day"], dtype=object) for i in te]))
        pos, both = np.concatenate(ll["position"]), np.concatenate(ll["position+age"])
        diff.append(both - pos)
        per_key[key] = {"heldOutMoves": int(len(pos)), "logLossPosition": float(pos.mean()),
                        "logLossPositionAge": float(both.mean())}
    diff, days = np.concatenate(diff), np.concatenate(days)
    return {"change": sl.ratio_ci(days, diff, np.ones(len(diff)), rng, level), "byKey": per_key}


def choice_rows(games: list[dict], cut_ms: int) -> dict[str, np.ndarray]:
    """Moves in easy positions (counting move on offer, interval focused and
    on the board, every assigned stall easy) whose played move was a
    counting candidate: play day, size, whether a stall preceded it (and
    the motion of its longest one), and whether the played candidate was
    left behind."""
    out = {"day": [], "key": [], "stalled": [], "motion": [], "leftBehind": []}
    for g in games:
        width = sl.DIMS[g["key"]][0]
        stalls_of = {}
        for k, gap in enumerate(g["gaps"]):
            if gap[sl.G_END] - gap[sl.G_START] > cut_ms and gap[sl.G_ROW_K] >= 1:
                stalls_of.setdefault(gap[sl.G_ROW_K], []).append((k, gap))
        for j, r in enumerate(g["rows"]):
            pos = sl.position(r, width)
            if pos["easiest"] != sl.COUNTING or sl.category(r[sl.R_UNFOCUSED], r[sl.R_OFF_BOARD], pos) not in EASY:
                continue
            age = played_age(r, g["ages"][j])
            if age is None:
                continue
            held = stalls_of.get(r[sl.R_K], [])
            if any(sl.category(gap[sl.G_UNFOCUSED], gap[sl.G_OFF_BOARD], pos) not in EASY for _, gap in held):
                continue
            if held:
                # The move's longest stall gives its motion.
                k, gap = max(held, key=lambda kg_: kg_[1][sl.G_END] - kg_[1][sl.G_START])
                m = window_motion(g["paths"][k], gap[sl.G_START], gap[sl.G_END], target_xy(r[sl.R_INDEX], width))
                motion = "board moved" if m["layoutChanged"] else motion_type(m)
            else:
                motion = "no stall"
            out["day"].append(g["day"])
            out["key"].append(g["key"])
            out["stalled"].append(bool(held))
            out["motion"].append(motion)
            out["leftBehind"].append(age >= LEFT_BEHIND_AGE)
    return {k: np.array(v, dtype=object if k in ("day", "key", "motion") else bool) for k, v in out.items()}


def left_behind_difference(c: dict[str, np.ndarray], rng: np.random.Generator, level: float) -> dict:
    """P3: left-behind share after an easy stall minus after no stall."""
    return share_difference(c["day"], c["stalled"], c["leftBehind"], rng, level)


def age_band(age: int) -> int:
    for b, (lo, hi) in enumerate(AGE_BANDS):
        if lo <= age <= hi:
            return b
    raise ValueError(f"age {age} is in no band")


def rate_by_youngest_age(games: list[dict], key: str, cut_ms: int, rng: np.random.Generator) -> list[dict]:
    """Stall rate of rows with a counting move on offer, by the youngest counting candidate's age band."""
    band, stalled, days = [], [], []
    for g in (g for g in games if g["key"] == key):
        held = sl.stall_rows(g["rows"], g["gaps"], cut_ms)
        for r, a, s in zip(g["rows"], g["ages"], held):
            c = counting_ages(r, a)
            if c:
                band.append(age_band(min(c)))
                stalled.append(s)
                days.append(g["day"])
    band, stalled, days = np.array(band), np.array(stalled, dtype=np.float64), np.array(days, dtype=object)
    return [{"ages": list(AGE_BANDS[b]), "moveRows": int((band == b).sum()),
             "stallRate": sl.ratio_ci(days[band == b], stalled[band == b], np.ones(int((band == b).sum())), rng,
                                      SECONDARY_LEVEL, 100.0)} for b in range(len(AGE_BANDS)) if (band == b).any()]


def motion_summary(stalls: list[dict], rng: np.random.Generator) -> dict:
    """Among stalls without board movement: motion-type shares by category,
    and per type the share ending on a counting move and the median length."""
    moved = sum(s["motion"]["layoutChanged"] for s in stalls)
    stalls = [s for s in stalls if not s["motion"]["layoutChanged"]]
    days = np.array([s["day"] for s in stalls], dtype=object)
    cats = np.array([s["category"] for s in stalls])
    types = np.array([motion_type(s["motion"]) for s in stalls])
    out = {"stalls": len(stalls), "boardMovedStalls": moved, "byCategory": {}, "byMotion": {}}
    for c in EASY:
        in_c = cats == c
        out["byCategory"][c] = {"stalls": int(in_c.sum()), "share": {
            t: sl.ratio_ci(days[in_c], (types[in_c] == t).astype(np.float64), np.ones(int(in_c.sum())), rng,
                           SECONDARY_LEVEL, 100.0) for t in MOTIONS}} if in_c.any() else {"stalls": 0}
    for t in MOTIONS:
        in_t = types == t
        if not in_t.any():
            out["byMotion"][t] = {"stalls": 0}
            continue
        counting = np.array([s["playedCounting"] for s, k in zip(stalls, in_t) if k], dtype=np.float64)
        out["byMotion"][t] = {
            "stalls": int(in_t.sum()),
            "shareOfStalls": sl.ratio_ci(days, in_t.astype(np.float64), np.ones(len(stalls)), rng, SECONDARY_LEVEL, 100.0),
            "endedOnCountingMove": sl.ratio_ci(days[in_t], counting, np.ones(int(in_t.sum())), rng, SECONDARY_LEVEL, 100.0),
            "medianSeconds": float(np.median([s["ms"] for s, k in zip(stalls, in_t) if k]) / 1000)}
    return out


def check_reproduction(stalls_by_key: dict[str, list[dict]]) -> None:
    """Raises unless the easy stalls at the primary cut number the stall study's."""
    snap = json.loads(STALL_SNAPSHOT.read_text())["attribution"][str(sl.PRIMARY_CUT_MS)]
    for key, s in stalls_by_key.items():
        want = sum(snap[key]["byCategory"][c]["stalls"] for c in EASY)
        if len(s) != want:
            raise ValueError(f"{key}: {len(s)} easy stalls here, {want} in {STALL_SNAPSHOT.name}")


def next_move_age_ablation(data_dir: pathlib.Path, history: dict, rng: np.random.Generator) -> dict:
    """Held-out log-loss of the move played (moves with two or more
    candidates), next-move model without its deducible-since age group minus
    the full model, on evaluate.py's latest-games split."""
    import internal_state as ist  # deferred: loads the next-move rows' stack only for this check
    ev, dr = ist.ev, ist.dr
    records = {(key, int(r["endedAt"])): r for key in KEYS for r in history[key]}
    rows_by_key = ev.load(data_dir)
    diff, days, per_key = [], [], {}
    for key in KEYS:
        rows = rows_by_key.pop(key)
        x, _, groups, row_of = ev.logit_features(rows)
        keep = np.array([gr != AGE_GROUP for gr in groups], dtype=bool)
        if keep.all():
            raise ValueError(f"{key}: no '{AGE_GROUP}' feature")
        test = ev.split_games(rows)
        sel = np.flatnonzero(test & (rows.target >= 0))
        _, full = ist.logit_top1_surprise(rows, x, row_of, ~test, sel)
        _, reduced = ist.logit_top1_surprise(rows, x[:, keep], row_of, ~test, sel)
        ok = np.isfinite(full)
        if not np.array_equal(ok, np.isfinite(reduced)):
            raise RuntimeError(f"{key}: the two models score different moves")
        game_day = {}
        for gm in np.unique(rows.game[sel]):
            rec = records[(key, int(gm))]
            if "utcOffsetMin" not in rec:
                raise ValueError(f"{key} {int(gm)}: a held-out game has no UTC offset")
            game_day[int(gm)] = dr.play_day(rec)
        diff.append((reduced - full)[ok])
        days.append(np.array([game_day[int(gm)] for gm in rows.game[sel][ok]], dtype=object))
        per_key[key] = {"heldOutMoves": int(ok.sum()), "logLossFull": float(full[ok].mean()),
                        "logLossWithoutAge": float(reduced[ok].mean()), "ageColumns": int((~keep).sum())}
        del rows, x
    diff, days = np.concatenate(diff), np.concatenate(days)
    return {"change": sl.ratio_ci(days, diff, np.ones(len(diff)), rng, SECONDARY_LEVEL), "byKey": per_key}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("data_dir", type=pathlib.Path)
    parser.add_argument("out_json", type=pathlib.Path)
    args = parser.parse_args()
    history = json.loads((args.data_dir / "history.json").read_text())
    games, left_out = load(args.data_dir, history)
    rng = np.random.default_rng(SEED)
    by_cut = {cut: easy_stalls(games, cut) for cut in CUTS_MS}
    primary = by_cut[sl.PRIMARY_CUT_MS]
    check_reproduction({key: [s for s in primary if s["key"] == key] for key in KEYS})
    choice = {cut: choice_rows(games, cut) for cut in CUTS_MS}
    c3 = choice[sl.PRIMARY_CUT_MS]
    report = {
        "definitions": {"approachMs": APPROACH_MS, "stillCells": STILL_CELLS, "sweepCells": SWEEP_CELLS,
                        "approachSensitivityMs": list(APPROACH_SENSITIVITY_MS), "metrics": list(METRICS),
                        "leftBehindAge": LEFT_BEHIND_AGE, "ageFeatures": list(AGE_FEATURES), "easy": list(EASY),
                        "bootstrap": BOOTSTRAP, "seed": SEED, "primaryLevel": PRIMARY_LEVEL},
        "leftOut": left_out,
        "primary": {
            "P1 sweep share, area switch minus local": sweep_difference(primary, rng, PRIMARY_LEVEL),
            "P2 age features and stall occurrence": age_occurrence(games, KEYS, sl.PRIMARY_CUT_MS, rng, PRIMARY_LEVEL),
            "P3 left-behind share, after an easy stall minus no stall": left_behind_difference(c3, rng, PRIMARY_LEVEL),
        },
        "bySize": {}, "byCut": {}, "p1Sensitivity": {},
    }
    for key in KEYS:
        ks = [s for s in primary if s["key"] == key]
        kc = {k: v[c3["key"] == key] for k, v in c3.items()}
        report["bySize"][key] = {
            "motion": motion_summary(ks, rng),
            "P1": sweep_difference(ks, rng, SECONDARY_LEVEL),
            "P2": age_occurrence(games, (key,), sl.PRIMARY_CUT_MS, rng, SECONDARY_LEVEL),
            "P3": left_behind_difference(kc, rng, SECONDARY_LEVEL),
            "leftBehindAfter": {m: sl.ratio_ci(kc["day"][kc["motion"] == m], kc["leftBehind"][kc["motion"] == m]
                                               .astype(np.float64), np.ones(int((kc["motion"] == m).sum())), rng,
                                               SECONDARY_LEVEL, 100.0)
                                for m in MOTIONS + ("board moved", "no stall") if (kc["motion"] == m).any()},
            "stallRateByYoungestCountingAge": rate_by_youngest_age(games, key, sl.PRIMARY_CUT_MS, rng)}
    for cut in CUTS_MS:
        if cut == sl.PRIMARY_CUT_MS:
            continue
        report["byCut"][str(cut)] = {
            "motion": motion_summary(by_cut[cut], rng),
            "P1": sweep_difference(by_cut[cut], rng, SECONDARY_LEVEL),
            "P2": age_occurrence(games, KEYS, cut, rng, SECONDARY_LEVEL),
            "P3": left_behind_difference(choice[cut], rng, SECONDARY_LEVEL)}
    for cells in SWEEP_SENSITIVITY:
        report["p1Sensitivity"][f"sweep over {cells:g} cells"] = sweep_difference(primary, rng, SECONDARY_LEVEL, cells)
    for approach in APPROACH_SENSITIVITY_MS:
        report["p1Sensitivity"][f"approach {approach} ms"] = sweep_difference(
            easy_stalls(games, sl.PRIMARY_CUT_MS, approach), rng, SECONDARY_LEVEL)
    report["p1Sensitivity"]["radius in place of excursion"] = sweep_difference(primary, rng, SECONDARY_LEVEL,
                                                                             SWEEP_CELLS, "radius")
    report["nextMoveWithoutAge"] = next_move_age_ablation(args.data_dir, history, rng)
    args.out_json.write_text(json.dumps(report, indent=1) + "\n")
    for name, r in report["primary"].items():
        c = r["change"] if "change" in r else r
        print(f"{name}: {c['value']:+.4f} [{c['ci'][0]:+.4f}, {c['ci'][1]:+.4f}] ({c['level']:.4f})")
    a = report["nextMoveWithoutAge"]["change"]
    print(f"next-move model without age: {a['value']:+.4f} nats/move [{a['ci'][0]:+.4f}, {a['ci'][1]:+.4f}]")


if __name__ == "__main__":
    main()
