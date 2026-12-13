"""Why stuck-position patterns are missed: opening routines vs open-board overshoots.

Reads ``steps.jsonl.gz`` (build-steps.js) and ``history.json`` through
``evaluate.load`` and ``patterns.episodes`` so episode counts match
``patterns.py`` exactly. Splits the 1,350 missed stuck episodes two ways:

1. **Before vs after the first zero opening.** A single reveal opens more than
   one square if and only if it opens a zero flood; ``beforeZeroOpening`` marks
   episodes whose deciding move came while the first reveal opened 1 square and
   no prior reveal in the game had opened > 1 square (no zero opening yet).
   Recomputes per-family alone find rates (with 95% game-bootstrap intervals)
   and lists the most repeated pre-opening move sequences (dominated by the
   top-left corner sequence ``(0,0)->(0,1)->(0,2)->(1,2)->(2,0)``).
2. **Overshoot vs stopping short on adjacent guesses.** Compares edge guesses
   (``pressedSafe`` drags and ``pressedThere`` releases within ``SLIP_EDGE`` of
   a pattern-proven safe neighbor) against a geometrically matched control:
   non-edge ``near`` guesses that are also Chebyshev-adjacent (d=1) to a
   pattern-proven safe square. Measures:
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

    for key in sorted(ev.WIDTHS):
        rows = data[key]
        width = ev.WIDTHS[key]
        safe_total = SAFE_CELLS[key]
        games = {int(g) for g in np.unique(rows.game)}
        lost = {r["endedAt"] for r in history[key] if r["outcome"] == "loss"} & games
        eps, _ = pat.episodes(rows, lost, pat.release_spread(rows, width))

        n_rows = len(rows.k)
        first_of_game = np.r_[True, rows.game[1:] != rows.game[:-1]]
        # A single reveal opens > 1 square iff it opened a zero flood.
        game_start_for_row = np.zeros(n_rows, dtype=np.int64)
        before_zero = np.zeros(n_rows, dtype=bool)
        starts = np.flatnonzero(first_of_game)
        ends = np.r_[starts[1:], n_rows]
        for s_idx, e_idx in zip(starts, ends):
            if int(rows.k[s_idx]) != 1:
                raise ValueError(f"{key} game {rows.game[s_idx]}: first step row has k={rows.k[s_idx]}, expected 1")
            opened_on_first = safe_total - int(rows.rem_safe[s_idx])
            had_zero = opened_on_first > 1
            for j in range(int(s_idx), int(e_idx)):
                game_start_for_row[j] = s_idx
                if j > s_idx and int(rows.prev_kind[j]) == pat.KIND_REVEAL and int(rows.prev_opened[j]) > 1:
                    had_zero = True
                before_zero[j] = not had_zero

        for e in eps:
            r = e["row"]
            bz = bool(before_zero[r])
            e["beforeZeroOpening"] = bz
            e["key"] = key
            e["kEnd"] = int(rows.k[r])
            all_eps.append(e)

            if e["result"] != pat.GUESSED or int(rows.kind[r]) != pat.KIND_REVEAL:
                continue

            gx, gy = int(rows.index[r] % width), int(rows.index[r] // width)
            gstart = int(game_start_for_row[r])
            if bz and r - gstart <= 8:
                seq = [(int(rows.prev_index[gstart] % width), int(rows.prev_index[gstart] // width))]
                for j in range(gstart, r + 1):
                    seq.append((int(rows.index[j] % width), int(rows.index[j] // width)))
                pre_open_seqs[tuple(seq)] += 1

            a, b = int(rows.offsets[r]), int(rows.offsets[r + 1])
            pat_mask = rows.c_level[a:b] > pat.LEVEL_COUNTING
            safe_cells = [int(c) for c in rows.c_index[a:b][pat_mask & (rows.c_kind[a:b] == pat.KIND_REVEAL)]]
            adj_safe = [c for c in safe_cells if max(abs(c % width - gx), abs(c // width - gy)) == 1]

            survived = (r + 1 < n_rows) and (int(rows.game[r + 1]) == int(rows.game[r]))
            next_idx = int(rows.index[r + 1]) if survived else -1
            next_gap = None if (not survived or np.isnan(rows.gap[r + 1])) else float(rows.gap[r + 1])

            if int(rows.k[r]) == 4 and (gx, gy) == (2, 0):
                k4_20_recs.append({
                    "game": e["game"],
                    "lost": e["lost"],
                    "where": e["where"],
                    "press": e["press"],
                    "beforeZeroOpening": bz,
                    "families": e["families"],
                    "gapMs": None if np.isnan(rows.gap[r]) else float(rows.gap[r]),
                    "survived": survived,
                    "nextIs21": survived and (next_idx % width == 2 and next_idx // width == 1),
                    "nextIsAnySafe": survived and (next_idx in safe_cells),
                    "nextGapMs": next_gap,
                })

            if not adj_safe:
                continue

            rx, ry = float(rows.action_xy[r, 0]), float(rows.action_xy[r, 1])
            px, py = float(rows.press_xy[r, 0]), float(rows.press_xy[r, 1])
            cx, cy = float(rows.cursor[r, 0, 0]), float(rows.cursor[r, 0, 1])
            prev_x, prev_y = int(rows.prev_index[r] % width), int(rows.prev_index[r] // width)

            # For edge guesses, restrict to the safe neighbor(s) whose SLIP_EDGE strip contains release;
            # otherwise pick the adjacent safe square closest to the release.
            fx, fy = rx - gx, ry - gy
            edge_nbrs = []
            for c in adj_safe:
                dx, dy = (c % width) - gx, (c // width) - gy
                ok_x = fx >= 1 - pat.SLIP_EDGE if dx == 1 else (fx <= pat.SLIP_EDGE if dx == -1 else True)
                ok_y = fy >= 1 - pat.SLIP_EDGE if dy == 1 else (fy <= pat.SLIP_EDGE if dy == -1 else True)
                if ok_x and ok_y:
                    edge_nbrs.append(c)
            pool = edge_nbrs if (e["where"] == "edge" and edge_nbrs) else adj_safe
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
                    un = float(np.hypot(ux, uy))
                    pre_cos = float((vx * ux + vy * uy) / (vn * un))

            beyond = bool(((gx - sx) * (sx - prev_x) + (gy - sy) * (sy - prev_y)) > 0)
            kin_recs.append({
                "game": e["game"],
                "key": key,
                "beforeZeroOpening": bz,
                "where": e["where"],
                "press": e["press"],
                "lost": e["lost"],
                "gapMs": None if np.isnan(rows.gap[r]) else float(rows.gap[r]),
                "hasChord": has_chord,
                "crossesSafe": crosses,
                "preCos": pre_cos,
                "beyondSafe": beyond,
                "survived": survived,
                "nextIsAnySafe": survived and (next_idx in safe_cells),
                "nextIsTargetSafe": survived and (next_idx == target_safe),
                "nextGapMs": next_gap,
            })

    k4_surv = [r for r in k4_20_recs if r["survived"]]
    k4_next_gaps = [r["nextGapMs"] for r in k4_surv if r["nextIs21"] and r["nextGapMs"] is not None]
    k4_gaps = [r["gapMs"] for r in k4_20_recs if r["gapMs"] is not None]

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
