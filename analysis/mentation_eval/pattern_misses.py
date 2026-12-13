"""Why stuck-position patterns are missed: opening routines vs open-board overshoots.

Reads ``steps.jsonl.gz`` (build-steps.js) and ``history.json`` through
``evaluate.load`` and ``patterns.episodes`` so episode counts match
``patterns.py`` exactly. Splits the 1,350 missed stuck episodes two ways:

1. **Before vs after the first zero opening.** ``beforeZeroOpening`` marks
   episodes whose deciding move came before any move of the game (a reveal or a
   chord) had opened an empty square (``openedZeros`` from build-steps.js).
   Recomputes per-family alone find rates (with 95% game-bootstrap intervals)
   and lists the most repeated pre-opening move sequences (dominated by the
   top-left corner sequence ``(0,0)->(0,1)->(0,2)->(1,2)->(2,0)``).
2. **Approach to adjacent guesses.** Compares edge guesses (``pressedSafe``
   drags and ``pressedThere`` releases within ``SLIP_EDGE`` of a pattern-proven
   safe neighbor ``S``) against two references: a position-matched baseline of
   pattern finds pressed and released on the found square with the release in
   the same ``SLIP_EDGE`` band beside another pattern-proven safe square, and an
   adjacency-only control of non-edge ``near`` guesses Chebyshev-adjacent (d=1)
   to a pattern-proven safe square (released outside the band, so not matched
   on position). Measures:
   - exact slab intersection of the straight segment from ``cursor(press-100ms)``
     to ``pressXY`` with the closest/edge-facing adjacent safe square ``S``
     (straight chord between those two samples, not the curved path);
   - approach cosine of ``pressXY - cursor(press-100ms)`` onto the unit vector
     from guessed square ``G`` toward ``S``: negative (< -0.3) moves from ``S``
     into ``G`` (overshoot direction), positive (> +0.3) moves from ``G``'s far
     side toward ``S`` (stopping-short direction), restricted to finite chords
     longer than ``MIN_APPROACH_CELLS``;
   - whether ``G`` lies beyond ``S`` from the previous move (``dot(G-S, S-prev) > 0``);
   - on survived guesses (a next row exists in the same game), how often the
     very next move plays any pattern-proven safe square from that position, or
     that exact adjacent safe square ``S``, and the median gap to ``S``.

Usage: .venv/bin/python pattern_misses.py DATA_DIR OUT_JSON
"""

from __future__ import annotations

import argparse
from collections import Counter
import json
import pathlib

import numpy as np

import evaluate as ev
import patterns as pat

SEED = 20261213
SAFE_CELLS = {
    "9x9/10@standard": 9 * 9 - 10,
    "16x16/40@standard": 16 * 16 - 40,
    "30x16/99@standard": 30 * 16 - 99,
}
MIN_APPROACH_CELLS = 0.05
COS_THRESHOLD = 0.3
TOP_SEQUENCES = 12
# The top-left opening whose fifth click, (2,0), is the most repeated guess.
CORNER_SEQUENCE = ((0, 0), (0, 1), (0, 2), (1, 2), (2, 0))


def segment_hits_box(x0: float, y0: float, x1: float, y1: float, bx0: float, by0: float, bx1: float, by1: float) -> bool:
    """Exact Liang-Barsky intersection of closed segment (x0,y0)->(x1,y1) with axis-aligned box."""
    dx, dy = x1 - x0, y1 - y0
    t0, t1 = 0.0, 1.0
    for p, q in ((-dx, x0 - bx0), (dx, bx1 - x0), (-dy, y0 - by0), (dy, by1 - y0)):
        if p == 0.0:
            if q < 0.0:
                return False
        else:
            t = q / p
            if p < 0.0:
                if t > t1:
                    return False
                if t > t0:
                    t0 = t
            else:
                if t < t0:
                    return False
                if t < t1:
                    t1 = t
    return t0 <= t1


def approach_record(rows: ev.Rows, r: int, width: int, adj_safe: list[int], in_band: bool, survived: bool,
                    next_idx: int, safe_cells: list[int]) -> dict | None:
    """Approach geometry of row r's open toward its adjacent pattern-proven safe square S.

    With ``in_band`` S is the closest adjacent safe square whose ``SLIP_EDGE``
    band holds the release (None when no band holds it); otherwise S is the
    adjacent safe square closest to the release.
    """
    gx, gy = int(rows.index[r] % width), int(rows.index[r] // width)
    rx, ry = float(rows.action_xy[r, 0]), float(rows.action_xy[r, 1])
    px, py = float(rows.press_xy[r, 0]), float(rows.press_xy[r, 1])
    cx, cy = float(rows.cursor[r, 0, 0]), float(rows.cursor[r, 0, 1])
    prev_x, prev_y = int(rows.prev_index[r] % width), int(rows.prev_index[r] // width)
    fx, fy = rx - gx, ry - gy
    band = []
    for c in adj_safe:
        dx, dy = (c % width) - gx, (c // width) - gy
        ok_x = fx >= 1 - pat.SLIP_EDGE if dx == 1 else (fx <= pat.SLIP_EDGE if dx == -1 else True)
        ok_y = fy >= 1 - pat.SLIP_EDGE if dy == 1 else (fy <= pat.SLIP_EDGE if dy == -1 else True)
        if ok_x and ok_y:
            band.append(c)
    if in_band and not band:
        return None
    pool = band if in_band else adj_safe
    target_safe = min(
        pool,
        key=lambda c: float(np.hypot(rx - min(max(rx, c % width), c % width + 1),
                                     ry - min(max(ry, c // width), c // width + 1))),
    )
    sx, sy = target_safe % width, target_safe // width
    has_chord = bool(np.isfinite(px) and np.isfinite(py) and np.isfinite(cx) and np.isfinite(cy))
    crosses = segment_hits_box(cx, cy, px, py, sx, sy, sx + 1.0, sy + 1.0) if has_chord else False
    pre_cos = None
    if has_chord:
        vx, vy = px - cx, py - cy
        vn = float(np.hypot(vx, vy))
        if vn > MIN_APPROACH_CELLS:
            ux, uy = float(sx - gx), float(sy - gy)
            pre_cos = float((vx * ux + vy * uy) / (vn * float(np.hypot(ux, uy))))
    return {
        "hasChord": has_chord,
        "crossesSafe": crosses,
        "preCos": pre_cos,
        "beyondSafe": bool(((gx - sx) * (sx - prev_x) + (gy - sy) * (sy - prev_y)) > 0),
        "survived": survived,
        "nextIsAnySafe": survived and next_idx in safe_cells and next_idx != int(rows.index[r]),
        "nextIsTargetSafe": survived and next_idx == target_safe,
    }


def rate_with_ci(games: list[int], hits: list[bool], rng: np.random.Generator) -> dict:
    n = len(hits)
    if n == 0:
        return {"n": 0, "count": 0, "rate": None, "rate95": None}
    g = np.array(games, dtype=np.int64)
    h = np.array(hits, dtype=float)
    lo, hi = pat.game_bootstrap(g, h, np.ones_like(h), rng)
    return {"n": n, "count": int(h.sum()), "rate": float(h.mean()), "rate95": [lo, hi]}


def summarize_phase(eps: list[dict], rng: np.random.Generator) -> dict:
    decided = [e for e in eps if e["result"] != pat.LEFT]
    out: dict = {"all": {}, "alone": {}}

    def block(sub: list[dict]) -> dict:
        if not sub:
            return {"decided": 0}
        games = [e["game"] for e in sub]
        found = [e["result"] == pat.FOUND for e in sub]
        misses = [e for e in sub if e["result"] != pat.FOUND]
        ci = rate_with_ci(games, found, rng)
        return {
            "decided": len(sub),
            "games": len(set(games)),
            "found": ci["count"],
            "foundRate": ci["rate"],
            "foundRate95": ci["rate95"],
            "misses": len(misses),
            "lost": sum(1 for e in misses if e["lost"]),
            "places": {
                **{p: sum(1 for e in misses if e["result"] == pat.GUESSED and e["where"] == p) for p in pat.PLACES},
                "openedMine": sum(1 for e in misses if e["result"] == pat.OPENED_MINE),
            },
        }

    out["all"] = block(decided)
    for fam in pat.FAMILIES:
        sub = [e for e in decided if e["families"] == [fam]]
        if sub:
            out["alone"][fam] = block(sub)
    return out


def summarize_kinematics(recs: list[dict], rng: np.random.Generator) -> dict:
    n = len(recs)
    if n == 0:
        return {"n": 0}
    with_chord = [r for r in recs if r["hasChord"]]
    with_cos = [r for r in recs if r["preCos"] is not None]
    survived = [r for r in recs if r["survived"]]
    next_best_gaps = [r["nextGapMs"] for r in survived if r["nextIsTargetSafe"] and r["nextGapMs"] is not None]
    gaps = [r["gapMs"] for r in recs if r["gapMs"] is not None]
    return {
        "n": n,
        "games": len({r["game"] for r in recs}),
        "lost": sum(1 for r in recs if r["lost"]),
        "medianGapMs": float(np.median(gaps)) if gaps else None,
        "crossesSafe": rate_with_ci([r["game"] for r in with_chord], [r["crossesSafe"] for r in with_chord], rng),
        "overshootDir": rate_with_ci([r["game"] for r in with_cos], [r["preCos"] < -COS_THRESHOLD for r in with_cos], rng),
        "undershootDir": rate_with_ci([r["game"] for r in with_cos], [r["preCos"] > COS_THRESHOLD for r in with_cos], rng),
        "beyondSafeFromPrev": rate_with_ci([r["game"] for r in recs], [r["beyondSafe"] for r in recs], rng),
        "survived": len(survived),
        "nextMoveAnySafe": rate_with_ci([r["game"] for r in survived], [r["nextIsAnySafe"] for r in survived], rng),
        "nextMoveTargetSafe": rate_with_ci([r["game"] for r in survived], [r["nextIsTargetSafe"] for r in survived], rng),
        "medianNextGapToTargetMs": float(np.median(next_best_gaps)) if next_best_gaps else None,
    }


def analyze(data_dir: pathlib.Path) -> dict:
    rng = np.random.default_rng(SEED)
    data = ev.load(data_dir)
    history = json.loads((data_dir / "history.json").read_text())

    all_eps: list[dict] = []
    kin_recs: list[dict] = []
    pre_open_seqs: Counter[tuple[tuple[int, int], ...]] = Counter()
    k4_20_recs: list[dict] = []
    found_recs: list[dict] = []

    for key in sorted(ev.WIDTHS):
        rows = data[key]
        width = ev.WIDTHS[key]
        safe_total = SAFE_CELLS[key]
        games = {int(g) for g in np.unique(rows.game)}
        lost = {r["endedAt"] for r in history[key] if r["outcome"] == "loss"} & games
        eps, _ = pat.episodes(rows, lost, pat.release_spread(rows, width))

        n_rows = len(rows.k)
        first_of_game = np.r_[True, rows.game[1:] != rows.game[:-1]]
        game_start_for_row = np.zeros(n_rows, dtype=np.int64)
        before_zero = np.zeros(n_rows, dtype=bool)
        starts = np.flatnonzero(first_of_game)
        ends = np.r_[starts[1:], n_rows]
        for s_idx, e_idx in zip(starts, ends):
            if int(rows.k[s_idx]) != 1:
                raise ValueError(f"{key} game {rows.game[s_idx]}: first step row has k={rows.k[s_idx]}, expected 1")
            # The first reveal is no row; on an empty board it opens more than
            # its own square exactly when that square is empty.
            had_zero = safe_total - int(rows.rem_safe[s_idx]) > 1
            for j in range(int(s_idx), int(e_idx)):
                game_start_for_row[j] = s_idx
                if j > s_idx and int(rows.opened_zeros[j - 1]) > 0:
                    had_zero = True
                before_zero[j] = not had_zero

        for e in eps:
            r = e["row"]
            bz = bool(before_zero[r])
            e["beforeZeroOpening"] = bz
            e["key"] = key
            e["kEnd"] = int(rows.k[r])
            all_eps.append(e)

            if int(rows.kind[r]) != pat.KIND_REVEAL:
                continue
            a, b = int(rows.offsets[r]), int(rows.offsets[r + 1])
            pat_mask = rows.c_level[a:b] > pat.LEVEL_COUNTING
            safe_cells = [int(c) for c in rows.c_index[a:b][pat_mask & (rows.c_kind[a:b] == pat.KIND_REVEAL)]]
            survived = (r + 1 < n_rows) and (int(rows.game[r + 1]) == int(rows.game[r]))
            next_idx = int(rows.index[r + 1]) if survived else -1
            next_gap = None if (not survived or np.isnan(rows.gap[r + 1])) else float(rows.gap[r + 1])
            gx, gy = int(rows.index[r] % width), int(rows.index[r] // width)

            if e["result"] == pat.FOUND:
                # Position-matched baseline: a find pressed on its own square whose
                # release lies in the band beside another pattern-proven safe square.
                px, py = float(rows.press_xy[r, 0]), float(rows.press_xy[r, 1])
                if not np.isfinite(px) or pat.outside_square(np.array([px - gx]), np.array([py - gy]))[0]:
                    continue
                others = [c for c in safe_cells if c != int(rows.index[r])
                          and max(abs(c % width - gx), abs(c // width - gy)) == 1]
                rec = approach_record(rows, r, width, others, True, survived, next_idx, safe_cells)
                if rec is not None:
                    found_recs.append({**rec, "game": e["game"], "beforeZeroOpening": bz, "lost": False,
                                       "gapMs": None if np.isnan(rows.gap[r]) else float(rows.gap[r]),
                                       "nextGapMs": next_gap})
                continue
            if e["result"] != pat.GUESSED:
                continue

            gstart = int(game_start_for_row[r])
            seq = None
            if bz and r - gstart <= 8:
                seq = [(int(rows.prev_index[gstart] % width), int(rows.prev_index[gstart] // width))]
                for j in range(gstart, r + 1):
                    seq.append((int(rows.index[j] % width), int(rows.index[j] // width)))
                pre_open_seqs[tuple(seq)] += 1
            adj_safe = [c for c in safe_cells if max(abs(c % width - gx), abs(c // width - gy)) == 1]

            if int(rows.k[r]) == 4 and (gx, gy) == (2, 0):
                k4_20_recs.append({
                    "game": e["game"],
                    "lost": e["lost"],
                    "where": e["where"],
                    "press": e["press"],
                    "beforeZeroOpening": bz,
                    "families": e["families"],
                    "exactSequence": seq is not None and tuple(seq) == CORNER_SEQUENCE,
                    "safe21": 1 * width + 2 in safe_cells,
                    "gapMs": None if np.isnan(rows.gap[r]) else float(rows.gap[r]),
                    "survived": survived,
                    "nextIs21": survived and (next_idx % width == 2 and next_idx // width == 1),
                    "nextIsAnySafe": survived and (next_idx in safe_cells),
                    "nextGapMs": next_gap,
                })

            if not adj_safe:
                continue
            rec = approach_record(rows, r, width, adj_safe, e["where"] == "edge", survived, next_idx, safe_cells)
            if rec is None:
                raise ValueError(f"{key} game {e['game']} move {int(rows.k[r])}: edge guess with no safe square "
                                 "whose band holds the release (patterns.place disagrees)")
            kin_recs.append({
                **rec,
                "game": e["game"],
                "key": key,
                "beforeZeroOpening": bz,
                "where": e["where"],
                "press": e["press"],
                "lost": e["lost"],
                "gapMs": None if np.isnan(rows.gap[r]) else float(rows.gap[r]),
                "nextGapMs": next_gap,
            })

    k4_surv = [r for r in k4_20_recs if r["survived"]]
    k4_next_gaps = [r["nextGapMs"] for r in k4_surv if r["nextIs21"] and r["nextGapMs"] is not None]
    k4_gaps = [r["gapMs"] for r in k4_20_recs if r["gapMs"] is not None]

    # Its own generator, so the baseline's intervals leave the others' draws unchanged.
    found_rng = np.random.default_rng(SEED)
    report = {
        "constants": {
            "slipEdge": pat.SLIP_EDGE,
            "leadMs": ev.CURSOR_LEADS_MS[0],
            "minApproachCells": MIN_APPROACH_CELLS,
            "cosThreshold": COS_THRESHOLD,
        },
        "phases": {
            "all": summarize_phase(all_eps, rng),
            "beforeZeroOpening": summarize_phase([e for e in all_eps if e["beforeZeroOpening"]], rng),
            "afterZeroOpening": summarize_phase([e for e in all_eps if not e["beforeZeroOpening"]], rng),
        },
        "topPreOpeningSequences": [
            {"count": cnt, "moves": [[x, y] for x, y in seq]}
            for seq, cnt in pre_open_seqs.most_common(TOP_SEQUENCES)
        ],
        "k4Cell20": {
            "n": len(k4_20_recs),
            "beforeZeroOpening": sum(1 for r in k4_20_recs if r["beforeZeroOpening"]),
            "oneOneAlone": sum(1 for r in k4_20_recs if r["families"] == ["1-1"]),
            "exactSequence": sum(1 for r in k4_20_recs if r["exactSequence"]),
            "exactSequenceLost": sum(1 for r in k4_20_recs if r["exactSequence"] and r["lost"]),
            "safe21": sum(1 for r in k4_20_recs if r["safe21"]),
            "edge": sum(1 for r in k4_20_recs if r["where"] == "edge"),
            "near": sum(1 for r in k4_20_recs if r["where"] == "near"),
            "lost": sum(1 for r in k4_20_recs if r["lost"]),
            "medianGapMs": float(np.median(k4_gaps)) if k4_gaps else None,
            "survived": len(k4_surv),
            "nextIs21": rate_with_ci([r["game"] for r in k4_surv], [r["nextIs21"] for r in k4_surv], rng),
            "nextIsAnySafe": rate_with_ci([r["game"] for r in k4_surv], [r["nextIsAnySafe"] for r in k4_surv], rng),
            "medianNextGapTo21Ms": float(np.median(k4_next_gaps)) if k4_next_gaps else None,
        },
        "adjacentKinematics": {},
    }

    for phase_name, pred in (
        ("all", lambda r: True),
        ("beforeZeroOpening", lambda r: r["beforeZeroOpening"]),
        ("afterZeroOpening", lambda r: not r["beforeZeroOpening"]),
    ):
        sub = [r for r in kin_recs if pred(r)]
        report["adjacentKinematics"][phase_name] = {
            "edgePressedSafe": summarize_kinematics([r for r in sub if r["where"] == "edge" and r["press"] == "pressedSafe"], rng),
            "edgePressedThere": summarize_kinematics([r for r in sub if r["where"] == "edge" and r["press"] == "pressedThere"], rng),
            "nearAdjacentControl": summarize_kinematics([r for r in sub if r["where"] == "near"], rng),
            "foundInBandPressedThere": summarize_kinematics([r for r in found_recs if pred(r)], found_rng),
        }

    return report


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("data_dir", type=pathlib.Path)
    parser.add_argument("out_json", type=pathlib.Path)
    args = parser.parse_args()
    report = analyze(args.data_dir)
    args.out_json.write_text(json.dumps(report, indent=1) + "\n")
    print(f"wrote {args.out_json}")


if __name__ == "__main__":
    main()
