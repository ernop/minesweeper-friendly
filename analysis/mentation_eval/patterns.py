"""Which Minesweeper patterns the player knows, and how well.

Reads ``steps.jsonl.gz`` (build-steps.js, with every candidate's mind-map
technique class) through ``evaluate.load`` and measures each pattern three
ways:

1. **Finding it when it is the only way forward.** A *stuck* position offers
   no counting reveal and no ready chord, but the visible clues prove at least
   one safe square by a harder pattern (overlap, multi-clue, or the mine
   count). Proven mines still unflagged are no way forward: counting runs to
   closure, so they prove no further safe square by counting. A position
   whose harder patterns prove only mines (no safe square anywhere) is no
   test of finding a pattern, since even a player who sees it must guess to
   go on; those are counted apart (``mineOnly``). An *episode* starts at a
   stuck position and runs through moves that change nothing about it
   (placing a flag counting proves, a flag no clue proves, removing a flag)
   until the player either plays a pattern-proven square, opening it or
   flagging it (``found``), or opens a square no clue proves (``guessed``; a
   chord resting on a flag no clue proves counts too). Episode time is press
   to press, from the move that left the board stuck to the deciding press.
   Each pattern is scored on episodes where it is the only pattern on offer
   (``alone``), and on all episodes offering it (``offered``: played it,
   played another pattern, or guessed). A guess is sorted by where it went:
   ``slip`` when its deciding button event (the release that opened it) lay
   within ``SLIP_EDGE`` cells of the border it shares with a pattern-proven
   safe neighbor (the hand missed the square the eyes chose; ``slipChance``
   is the share a press spread evenly over the square would put there),
   ``near`` when otherwise within ``NEAR_CELLS`` (Chebyshev) of a
   pattern-proven square (the pattern's own area, read wrong), else
   ``elsewhere`` (the pattern not seen, or given up on). A guess is also
   marked ``onOwnFlag`` when, within the game's last ``FLAG_LOOKBACK``
   moves, the player placed a flag no clue proved within ``NEAR_CELLS`` of
   it: the square may have looked safe by counting with that flag.
2. **What guessing instead cost:** guessed episodes whose guess lost the game.
3. **Its time cost in every move:** the ``given_move`` timing ridge of
   evaluate.py with the move's technique class in place of its tier
   (multiplicative time factor against a counting reveal with no flag),
   fitted on all games with game-cluster bootstrap intervals; and, held out,
   whether naming the technique predicts press-to-press time better than the
   tier on the latest 20% of games.

Learning: the stuck-episode measures over chronological thirds of the
player's games (by end time, all sizes together), and per pattern the change
in find rate from the first third to the last with a game bootstrap
interval (the thirds hold different games, so each is resampled on its own).

Usage: .venv/bin/python patterns.py DATA_DIR OUT_JSON
  (after node build-steps.js DATA_DIR && node build-features.js DATA_DIR)
"""

from __future__ import annotations

import argparse
import datetime
import json
import pathlib

import numpy as np

import evaluate as ev

BOOTSTRAP = 1000
RIDGE_BOOTSTRAP = 200
SEED = 20261212
THIRDS = 3
LEVEL_COUNTING = 0  # next-move.js NEXT_MOVE_LEVEL.counting
KIND_REVEAL, KIND_FLAG, KIND_CHORD, KIND_UNFLAG = 0, 1, 2, 3  # next-move.js NEXT_MOVE_KIND
TIME_BASELINE_TECH = "reveal-counting-noflag"
# mind-map.js technique classes of the patterns above counting, grouped by
# the shape a player learns (flag and reveal forms of one shape together).
PATTERN_FAMILY = {
    "reveal-1-1-wall": "1-1", "reveal-1-1-interior": "1-1",
    "flag-1-2-wall": "1-2", "reveal-1-2-wall": "1-2", "flag-1-2-interior": "1-2", "reveal-1-2-interior": "1-2",
    "flag-edge-1-2-1": "1-2-1 edge", "reveal-edge-1-2-1": "1-2-1 edge",
    "flag-edge-1-2-2-1": "1-2-2-1 edge",
    "overlap-chain-flag": "overlap chain", "overlap-chain-reveal": "overlap chain",
    "corner-1-3-1": "1-3-1 corner",
    "all-numbers": "multi-clue",
    "mine-total": "mine count",
}
FAMILIES = ("1-1", "1-2", "1-2-1 edge", "1-2-2-1 edge", "overlap chain", "1-3-1 corner", "multi-clue", "mine count")
FOUND, GUESSED, LEFT = "found", "guessed", "left"
NEAR_CELLS = 2
SLIP_EDGE = 0.25
# The layout mapping of a button event and the browser's own hit test differ
# by up to a pixel at square borders (0.26% of recorded clicks), and actionXY
# is rounded to 0.01 cells: a deciding event this close outside the square it
# opened lies on that square's border.
BORDER_TOLERANCE = 0.05
FLAG_LOOKBACK = 10
# Points per cell side for the even-spread slip chance.
SLIP_GRID = 100


def episodes(rows: ev.Rows, lost_games: set[int]) -> tuple[list[dict], int]:
    """Stuck episodes of one board size, in game order; lost_games holds the endedAt of every lost game."""
    n = len(rows.k)
    row_of = np.repeat(np.arange(n), np.diff(rows.offsets))
    counting_reveal = np.bincount(row_of, weights=(rows.c_kind == KIND_REVEAL) & (rows.c_level == LEVEL_COUNTING), minlength=n) > 0
    chord = np.bincount(row_of, weights=rows.c_kind == KIND_CHORD, minlength=n) > 0
    pattern_safe = np.bincount(row_of, weights=(rows.c_kind == KIND_REVEAL) & (rows.c_level > LEVEL_COUNTING), minlength=n) > 0
    pattern_mine = np.bincount(row_of, weights=(rows.c_kind == KIND_FLAG) & (rows.c_level > LEVEL_COUNTING), minlength=n) > 0
    stuck = pattern_safe & ~counting_reveal & ~chord
    mine_only = pattern_mine & ~pattern_safe & ~counting_reveal & ~chord
    width = ev.WIDTHS[rows.key]
    last_of_game = np.r_[rows.game[1:] != rows.game[:-1], True]
    tech_family = np.array([PATTERN_FAMILY.get(t, "") for t in rows.tech_names])

    def decision(r: int) -> tuple[str | None, int]:
        """(found / guessed / None for a move that leaves the position as it is, technique code)."""
        t = rows.target[r]
        if t >= 0:
            c = rows.offsets[r] + t
            return (FOUND, int(rows.c_tech[c])) if rows.c_level[c] > LEVEL_COUNTING else (None, -1)
        if rows.kind[r] in (KIND_REVEAL, KIND_CHORD):
            return GUESSED, -1
        return None, -1

    out = []
    # Positions whose harder patterns prove only mines, once per run of such moves.
    mine_only_runs = int(np.sum(mine_only & ~np.r_[False, mine_only[:-1] & ~last_of_game[:-1]]))
    r = 0
    while r < n:
        if not stuck[r]:
            r += 1
            continue
        start = r
        a, b = rows.offsets[r], rows.offsets[r + 1]
        offered = rows.c_tech[a:b][rows.c_level[a:b] > LEVEL_COUNTING]
        techs = sorted({int(t) for t in offered})
        unknown = [rows.tech_names[t] for t in techs if tech_family[t] == ""]
        if unknown:
            raise ValueError(f"{rows.key} game {rows.game[r]} move {rows.k[r]}: pattern-level candidates classed {unknown}")
        time_ms = 0.0
        result, tech = None, -1
        while True:
            time_ms += rows.gap[r]
            result, tech = decision(r)
            if result is not None or last_of_game[r] or not stuck[r + 1]:
                break
            r += 1
        where, slip_chance = (guess_place(rows, r, width) if result == GUESSED else (None, None))
        on_own_flag = None
        if result == GUESSED:
            back = np.arange(max(0, r - FLAG_LOOKBACK), r)
            back = back[(rows.game[back] == rows.game[r]) & (rows.kind[back] == KIND_FLAG) & (rows.target[back] < 0)]
            gx, gy = rows.index[r] % width, rows.index[r] // width
            on_own_flag = bool(np.any(np.maximum(np.abs(rows.index[back] % width - gx),
                                                 np.abs(rows.index[back] // width - gy)) <= NEAR_CELLS))
        out.append({
            "game": int(rows.game[start]), "k": int(rows.k[start]), "where": where, "slipChance": slip_chance,
            "onOwnFlag": on_own_flag,
            "offered": [rows.tech_names[t] for t in techs],
            "families": sorted({tech_family[t] for t in techs}),
            "result": LEFT if result is None else result,
            "tech": rows.tech_names[tech] if tech >= 0 else None,
            "family": tech_family[tech] if tech >= 0 else None,
            "timeMs": None if np.isnan(time_ms) else time_ms,
            "moves": r - start + 1,
            "lostOnIt": bool(result == GUESSED and last_of_game[r] and int(rows.game[r]) in lost_games),
        })
        r += 1
    return out, mine_only_runs


def guess_place(rows: ev.Rows, r: int, width: int) -> tuple[str, float]:
    """Where a guess went (slip / near / elsewhere) and the slip chance of an evenly spread press."""
    a, b = rows.offsets[r], rows.offsets[r + 1]
    pattern = rows.c_level[a:b] > LEVEL_COUNTING
    cells = rows.c_index[a:b][pattern]
    gx, gy = rows.index[r] % width, rows.index[r] // width
    dx, dy = cells % width - gx, cells // width - gy
    safe = rows.c_kind[a:b][pattern] == KIND_REVEAL
    neighbors = [(int(x), int(y)) for x, y, ok in zip(dx, dy, safe) if ok and max(abs(x), abs(y)) == 1]
    # The facing region of each neighbor: the strip (or corner) of the guessed
    # square within SLIP_EDGE of the border it shares with that neighbor.
    def facing(fx: np.ndarray, fy: np.ndarray) -> np.ndarray:
        hit = np.zeros(np.broadcast(fx, fy).shape, dtype=bool)
        for nx, ny in neighbors:
            ok_x = fx >= 1 - SLIP_EDGE if nx == 1 else (fx <= SLIP_EDGE if nx == -1 else np.ones_like(hit))
            ok_y = fy >= 1 - SLIP_EDGE if ny == 1 else (fy <= SLIP_EDGE if ny == -1 else np.ones_like(hit))
            hit |= ok_x & ok_y
        return hit
    grid = (np.arange(SLIP_GRID) + 0.5) / SLIP_GRID
    chance = float(facing(grid[:, None], grid[None, :]).mean())
    fx, fy = rows.action_xy[r, 0] - gx, rows.action_xy[r, 1] - gy
    if not (-BORDER_TOLERANCE <= fx <= 1 + BORDER_TOLERANCE and -BORDER_TOLERANCE <= fy <= 1 + BORDER_TOLERANCE):
        raise ValueError(f"{rows.key} game {rows.game[r]} move {rows.k[r]}: button event at {rows.action_xy[r]} outside square ({gx}, {gy})")
    fx, fy = min(max(fx, 0.0), 1.0), min(max(fy, 0.0), 1.0)
    if neighbors and bool(facing(np.array(fx), np.array(fy))):
        return "slip", chance
    dist = np.maximum(np.abs(dx), np.abs(dy))
    return ("near" if dist.min() <= NEAR_CELLS else "elsewhere"), chance


def game_bootstrap(groups: np.ndarray, num: np.ndarray, den: np.ndarray, rng: np.random.Generator) -> tuple[float, float]:
    """95% interval of sum(num)/sum(den), resampling games."""
    uniq, inv = np.unique(groups, return_inverse=True)
    gnum = np.bincount(inv, weights=num, minlength=len(uniq))
    gden = np.bincount(inv, weights=den, minlength=len(uniq))
    w = rng.poisson(1.0, size=(BOOTSTRAP, len(uniq)))
    ratio = (w @ gnum) / np.maximum(w @ gden, 1e-12)
    return float(np.quantile(ratio, 0.025)), float(np.quantile(ratio, 0.975))


def median_interval(groups: np.ndarray, values: np.ndarray, rng: np.random.Generator) -> tuple[float, float]:
    uniq, inv = np.unique(groups, return_inverse=True)
    meds = []
    for _ in range(BOOTSTRAP):
        w = rng.poisson(1.0, size=len(uniq))[inv]
        meds.append(np.median(np.repeat(values, w)) if w.sum() else np.nan)
    return float(np.nanquantile(meds, 0.025)), float(np.nanquantile(meds, 0.975))


def summarize(eps: list[dict], select, rng: np.random.Generator) -> dict:
    """Find and guess rates, time to find and to guess, and lost games over the selected episodes."""
    chosen = [e for e in eps if select(e)]
    decided = [e for e in chosen if e["result"] != LEFT]
    if not decided:
        return {"episodes": len(chosen), "decided": 0}
    games = np.array([e["game"] for e in decided])
    found = np.array([e["result"] == FOUND for e in decided], dtype=float)
    out = {
        "episodes": len(chosen), "decided": len(decided), "games": int(len(np.unique(games))),
        "found": int(found.sum()), "foundRate": float(found.mean()),
        "foundRate95": game_bootstrap(games, found, np.ones_like(found), rng),
        "lostOnGuess": int(sum(e["lostOnIt"] for e in decided)),
    }
    for place in ("slip", "near", "elsewhere"):
        out["guessed_" + place] = int(sum(e["where"] == place for e in decided))
        out["lostOn_" + place] = int(sum(e["lostOnIt"] and e["where"] == place for e in decided))
        out["onOwnFlag_" + place] = int(sum(e["where"] == place and e["onOwnFlag"] for e in decided))
    guesses = [e for e in decided if e["result"] == GUESSED]
    if guesses:
        # Slips an evenly spread press would produce, for comparison with the slips seen.
        out["slipsIfEvenlySpread"] = float(sum(e["slipChance"] for e in guesses))
    for name, result in (("find", FOUND), ("guess", GUESSED)):
        timed = [e for e in decided if e["result"] == result and e["timeMs"] is not None]
        if len(timed) >= 5:
            t = np.array([e["timeMs"] for e in timed])
            g = np.array([e["game"] for e in timed])
            out[name + "TimeMs"] = {"n": len(timed), "median": float(np.median(t)),
                                    "median95": median_interval(g, t, rng),
                                    "p25": float(np.percentile(t, 25)), "p75": float(np.percentile(t, 75))}
    return out


def pattern_tables(eps: list[dict], rng: np.random.Generator) -> dict:
    out = {"allStuck": summarize(eps, lambda e: True, rng), "alone": {}, "offered": {}, "techniqueAlone": {}}
    for fam in FAMILIES:
        out["alone"][fam] = summarize(eps, lambda e, f=fam: e["families"] == [f], rng)
        offered = [e for e in eps if fam in e["families"] and e["result"] != LEFT]
        if offered:
            out["offered"][fam] = {
                "decided": len(offered),
                # Of the episodes offering the pattern, how often the player played it,
                # another pattern, or guessed.
                "playedIt": float(np.mean([e["family"] == fam for e in offered])),
                "playedAnother": float(np.mean([e["result"] == FOUND and e["family"] != fam for e in offered])),
                "guessed": float(np.mean([e["result"] == GUESSED for e in offered])),
            }
    techs = sorted({t for e in eps for t in e["offered"]})
    for tech in techs:
        out["techniqueAlone"][tech] = summarize(eps, lambda e, t=tech: e["offered"] == [t], rng)
    return out


def tech_timing(rows: ev.Rows, techs: tuple[str, ...]) -> tuple[np.ndarray, list[str]]:
    """evaluate.timing_features(given_move=True) with the move's technique class in place of its tier."""
    x, names = ev.timing_features(rows, given_move=True)
    keep = [i for i, nm in enumerate(names) if not nm.startswith("move tier ")]
    cols = [x[:, keep]]
    names = [names[i] for i in keep]
    move_tech = np.array([t if t is not None else "" for t in rows.tech])
    for tech in techs:
        cols.append((move_tech == tech).astype(float)[:, None])
        names.append(f"move technique {tech}")
    cols.append((rows.kind == KIND_UNFLAG).astype(float)[:, None])
    names.append("move unflag")
    return np.hstack(cols), names


def timing_study(rows: ev.Rows, rng: np.random.Generator) -> dict:
    ok = np.isfinite(rows.gap) & (rows.gap >= ev.MIN_GAP_MS) & (rows.gap <= ev.MAX_GAP_MS)
    y = np.log(np.where(ok, rows.gap, 1.0))
    move_tech = [t for t in rows.tech if t is not None]
    techs = tuple(sorted(t for t in set(move_tech) if t != TIME_BASELINE_TECH))
    x_tech, names = tech_timing(rows, techs)
    x_tier, _ = ev.timing_features(rows, given_move=True)
    test = ev.split_games(rows)
    train = ~test & ok
    held = test & ok
    heldout = {}
    for label, x in (("tier", x_tier), ("technique", x_tech)):
        w = ev.fit_ridge(x[train], y[train])
        heldout[label] = ev.timing_metrics(np.exp(x[held] @ w), rows.gap[held])
    # Paired game bootstrap of the held-out absolute log error difference.
    w_tier = ev.fit_ridge(x_tier[train], y[train])
    w_tech = ev.fit_ridge(x_tech[train], y[train])
    diff = np.abs(x_tech[held] @ w_tech - y[held]) - np.abs(x_tier[held] @ w_tier - y[held])
    heldout["meanAbsLogErrorChange"] = float(diff.mean())
    heldout["meanAbsLogErrorChange95"] = game_bootstrap(rows.game[held], diff, np.ones_like(diff), rng)

    # Time factor per technique on all games, game-cluster bootstrap.
    xa, ya, ga = x_tech[ok], y[ok], rows.game[ok]
    uniq, inv = np.unique(ga, return_inverse=True)
    w_all = ev.fit_ridge(xa, ya)
    cols = [names.index(f"move technique {t}") for t in techs]
    boots = []
    for _ in range(RIDGE_BOOTSTRAP):
        wt = rng.poisson(1.0, size=len(uniq))[inv].astype(float)
        reg = ev.RIDGE_L2 * np.eye(xa.shape[1])
        reg[0, 0] = 0.0
        xw = xa * wt[:, None]
        boots.append(np.linalg.solve(xw.T @ xa + reg, xw.T @ ya)[cols])
    boots = np.array(boots)
    counts = {t: int(sum(1 for m, o in zip(rows.tech, ok) if o and m == t)) for t in techs}
    factors = {}
    for j, tech in enumerate(techs):
        factors[tech] = {"moves": counts[tech], "timeFactor": float(np.exp(w_all[cols[j]])),
                         "timeFactor95": (float(np.exp(np.quantile(boots[:, j], 0.025))),
                                          float(np.exp(np.quantile(boots[:, j], 0.975))))}
    return {"heldOut": heldout, "baseline": TIME_BASELINE_TECH, "factors": factors}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("data_dir", type=pathlib.Path)
    parser.add_argument("out_json", type=pathlib.Path)
    args = parser.parse_args()
    rng = np.random.default_rng(SEED)
    data = ev.load(args.data_dir)
    history = json.loads((args.data_dir / "history.json").read_text())
    report: dict = {"sizes": {}, "pooled": {}, "byThird": {}, "learning": {}}
    pooled: list[dict] = []
    for key in sorted(ev.WIDTHS):
        rows = data[key]
        lost = {r["endedAt"] for r in history[key] if r["outcome"] == "loss"}
        eps, mine_only = episodes(rows, lost)
        for e in eps:
            e["key"] = key
        pooled.extend(eps)
        report["sizes"][key] = {"games": int(len(np.unique(rows.game))), "moves": int(len(rows.k)),
                                "lostGames": int(len(lost & set(int(g) for g in np.unique(rows.game)))),
                                "mineOnly": mine_only,
                                "patterns": pattern_tables(eps, rng), "timing": timing_study(rows, rng)}
        print(key, "episodes", len(eps), flush=True)
    report["pooled"] = pattern_tables(pooled, rng)
    ends = np.array(sorted({e["game"] for e in pooled}))
    cuts = [ends[int(len(ends) * i / THIRDS)] for i in range(1, THIRDS)]
    parts = []
    day = lambda ms: datetime.datetime.fromtimestamp(ms / 1000, datetime.UTC).date().isoformat()
    for i in range(THIRDS):
        lo = -np.inf if i == 0 else cuts[i - 1]
        hi = np.inf if i == THIRDS - 1 else cuts[i]
        part = [e for e in pooled if lo <= e["game"] < hi]
        parts.append(part)
        report["byThird"][str(i + 1)] = {"from": day(min(e["game"] for e in part)), "to": day(max(e["game"] for e in part)),
                                         "patterns": pattern_tables(part, rng)}
    for fam in ("all",) + FAMILIES:
        pick = (lambda e: True) if fam == "all" else (lambda e, f=fam: e["families"] == [f])
        first = [e for e in parts[0] if pick(e) and e["result"] != LEFT]
        last = [e for e in parts[-1] if pick(e) and e["result"] != LEFT]
        if len(first) < 20 or len(last) < 20:
            continue
        rates = []
        for eps in (first, last):
            games = np.array([e["game"] for e in eps])
            uniq, inv = np.unique(games, return_inverse=True)
            found = np.bincount(inv, weights=[e["result"] == FOUND for e in eps], minlength=len(uniq))
            total = np.bincount(inv, minlength=len(uniq)).astype(float)
            w = rng.poisson(1.0, size=(BOOTSTRAP, len(uniq)))
            rates.append((w @ found) / np.maximum(w @ total, 1e-12))
        diff = rates[1] - rates[0]
        report["learning"][fam] = {"firstThird": len(first), "lastThird": len(last),
                                   "change": float(np.mean([e["result"] == FOUND for e in last]) - np.mean([e["result"] == FOUND for e in first])),
                                   "change95": (float(np.quantile(diff, 0.025)), float(np.quantile(diff, 0.975)))}
    args.out_json.write_text(json.dumps(report, indent=1))


if __name__ == "__main__":
    main()
