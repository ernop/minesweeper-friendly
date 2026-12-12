"""Which Minesweeper patterns the player knows, and how well.

Reads ``steps.jsonl.gz`` (build-steps.js, with every candidate's mind-map
technique class and every move's deciding button event) through
``evaluate.load`` and measures each pattern three ways:

1. **Finding it when it is the only way forward.** A *stuck* position offers
   no counting reveal and no ready chord, but the visible clues prove at least
   one safe square by a harder pattern (overlap, multi-clue, or the mine
   count). Proven mines still unflagged are no way forward: counting runs to
   closure, so they prove no further safe square by counting. A position
   whose harder patterns prove only mines (no safe square anywhere) is no
   test of finding a pattern, since even a player who sees it must guess to
   go on; those are counted apart (``mineOnly``). A position with a ready
   chord resting on a flag no clue proves is not stuck either (the chord is
   on offer), so episodes never start there.

   An *episode* starts at a stuck position and runs through moves that open
   nothing (placing a flag counting proves, a flag no clue proves, removing a
   flag) while the board still offers a pattern-proven safe square and no
   counting reveal. It ends when the player:
   - plays a pattern-proven square, opening it or flagging it (``found``);
   - opens a square no clue proves (``guessed``);
   - chords on a number that became ready during the episode (flags placed
     before it can make that chord safe): ``found`` when every square the
     chord opens is proven safe (its count of opened squares equals its
     proven-safe neighbors among the candidates), with the class of the
     hardest-proven of them; else ``guessed``, a chord resting on a flag no
     clue proves;
   - opens a square the clues prove is a mine (``openedMine``).
   An episode that ends without one of these (the next position is not
   stuck: the player flagged a proven-safe square) is ``left`` and scored
   nowhere. The patterns *offered* are those on offer at any position of
   the episode. Episode time is press to press, from the move that left the
   board stuck to the deciding press. Each pattern is scored on episodes
   where it is the only pattern on offer (``alone``), and on all episodes
   offering it (``offered``: played it, played another pattern, or did not
   find one).

   Guesses that opened a square are sorted by where their deciding button
   event (the release) lay: ``edge`` when within ``SLIP_EDGE`` cells of the
   border the square shares with a pattern-proven safe neighbor, ``near``
   when otherwise within ``NEAR_CELLS`` (Chebyshev) of a pattern-proven
   square, else ``elsewhere``. ``edgeExpected`` is how many edge releases
   the player's own release spread would give: for each guess, the share of
   the player's releases on proven-safe opens of that size, placed within
   their square, that fall in that guess's edge region. More edge releases
   than expected fit aim slips; this is a geometric observation, not a
   count of slips. A guess is also marked ``onOwnFlag`` when, within the
   game's last ``FLAG_LOOKBACK`` moves, the player placed a flag no clue
   proved within ``NEAR_CELLS`` of it. Each guessed open is also sorted by
   where its left press began (``press``): on the square it opened
   (``pressedThere``), on a proven-safe square and released on the guess
   (``pressedSafe``: the pointer left that square while the button was down;
   an unintended slip or a change of mind, which the trace cannot tell
   apart), on another square (``pressedOther``), or with no matched press
   (``noPress``). A press counts as on the opened square unless it lies more
   than ``BORDER_TOLERANCE`` outside it. ``dragRate`` is background, not a
   matched baseline: how often any proven-safe open was released on another
   square than pressed. ``pressDisplacement``: the straight-line distance
   between the pointer ``CURSOR_LEADS_MS[0]`` ms before the press and at
   the press (net displacement, not path length or speed at the press;
   presses with none are left out), for each kind of guessed open, as a
   factor on a pattern find's opening press with the same press-to-press
   time and distance from the previous move (a least-squares fit of log
   displacement on quadratic terms of log gap and log distance, board size,
   and the guess kinds; game-bootstrap intervals).
2. **What not finding it cost:** episodes whose deciding move lost the game.
3. **Its time cost in every move:** the ``given_move`` timing ridge of
   evaluate.py with the move's technique class and action (open, flag,
   chord) in place of its tier. Each class's factor compares it with the
   counting move of the same action in the same situation (counting open
   with no flag, flag of an exhausted 1-3, multi-square chord), whose
   indicators are left out, so the action's transition terms are shared and
   the factor is a complete contrast. Fitted on all games with game-cluster
   bootstrap intervals; and, held out, whether naming the class predicts
   press-to-press time better than the tier on the latest 20% of games.

Learning: the stuck-episode measures over chronological thirds of all the
player's traced games (by end time, all sizes together), and per pattern the
change in find rate from the first third to the last with a game bootstrap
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
# The counting move of each action every class is timed against.
TIME_BASELINES = {KIND_REVEAL: "reveal-counting-noflag", KIND_FLAG: "flag-exh-1-3", KIND_CHORD: "chord-multi"}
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
FOUND, GUESSED, OPENED_MINE, LEFT = "found", "guessed", "openedMine", "left"
PLACES = ("edge", "near", "elsewhere", "chord")
PRESSES = ("pressedSafe", "pressedThere", "pressedOther", "noPress")
NEAR_CELLS = 2
SLIP_EDGE = 0.25
# The layout mapping of a button event and the browser's own hit test differ
# by up to a pixel at square borders (0.26% of recorded clicks), and actionXY
# is rounded to 0.01 cells: a deciding event this close outside the square it
# opened lies on that square's border.
BORDER_TOLERANCE = 0.05
FLAG_LOOKBACK = 10


def within_square(rows: ev.Rows, r: np.ndarray, width: int) -> tuple[np.ndarray, np.ndarray]:
    """Where rows r's deciding button events lay inside their squares, 0..1 per axis."""
    fx = rows.action_xy[r, 0] - rows.index[r] % width
    fy = rows.action_xy[r, 1] - rows.index[r] // width
    bad = outside_square(fx, fy)
    if bad.any():
        first = r[np.flatnonzero(bad)[0]]
        raise ValueError(f"{rows.key} game {rows.game[first]} move {rows.k[first]}: button event at "
                         f"{rows.action_xy[first]} outside square {rows.index[first]}")
    return np.clip(fx, 0.0, 1.0), np.clip(fy, 0.0, 1.0)


def outside_square(fx: np.ndarray, fy: np.ndarray) -> np.ndarray:
    """Offsets (0..1 inside a square) that lie beyond the square and its border tolerance."""
    return (fx < -BORDER_TOLERANCE) | (fx > 1 + BORDER_TOLERANCE) | (fy < -BORDER_TOLERANCE) | (fy > 1 + BORDER_TOLERANCE)


def drag_counts(rows: ev.Rows, width: int) -> dict:
    """How many of the player's proven-safe opens with a matched press were released on another square."""
    opens = np.flatnonzero((rows.kind == KIND_REVEAL) & (rows.target >= 0) & np.isfinite(rows.press_xy[:, 0]))
    fx = rows.press_xy[opens, 0] - rows.index[opens] % width
    fy = rows.press_xy[opens, 1] - rows.index[opens] // width
    return {"opens": int(len(opens)), "dragged": int(outside_square(fx, fy).sum())}


def release_spread(rows: ev.Rows, width: int) -> tuple[np.ndarray, np.ndarray]:
    """The player's releases on proven-safe opens of this size, placed within their squares."""
    opens = np.flatnonzero((rows.kind == KIND_REVEAL) & (rows.target >= 0))
    return within_square(rows, opens, width)


def episodes(rows: ev.Rows, lost_games: set[int], spread: tuple[np.ndarray, np.ndarray]) -> tuple[list[dict], int]:
    """Stuck episodes of one board size, in game order, and the count of mine-only runs."""
    n = len(rows.k)
    width, height = ev.WIDTHS[rows.key], ev.HEIGHTS[rows.key]
    row_of = np.repeat(np.arange(n), np.diff(rows.offsets))
    counting_reveal = np.bincount(row_of, weights=(rows.c_kind == KIND_REVEAL) & (rows.c_level == LEVEL_COUNTING), minlength=n) > 0
    chord = np.bincount(row_of, weights=rows.c_kind == KIND_CHORD, minlength=n) > 0
    pattern_safe = np.bincount(row_of, weights=(rows.c_kind == KIND_REVEAL) & (rows.c_level > LEVEL_COUNTING), minlength=n) > 0
    pattern_mine = np.bincount(row_of, weights=(rows.c_kind == KIND_FLAG) & (rows.c_level > LEVEL_COUNTING), minlength=n) > 0
    starts = pattern_safe & ~counting_reveal & ~chord
    # Within an episode nothing opens; a chord that becomes ready does not end it (see the docstring).
    goes_on = pattern_safe & ~counting_reveal
    mine_only = pattern_mine & ~pattern_safe & ~counting_reveal & ~chord
    last_of_game = np.r_[rows.game[1:] != rows.game[:-1], True]
    tech_family = np.array([PATTERN_FAMILY.get(t, "") for t in rows.tech_names])

    def decision(r: int) -> tuple[str | None, int]:
        """(result, or None for a move that opens nothing; technique code of a find)."""
        t = rows.target[r]
        if rows.kind[r] == KIND_CHORD:
            a, b = rows.offsets[r], rows.offsets[r + 1]
            nx, ny = rows.index[r] % width, rows.index[r] // width
            cx, cy = rows.c_index[a:b] % width, rows.c_index[a:b] // width
            opened = (rows.c_kind[a:b] == KIND_REVEAL) & (np.maximum(np.abs(cx - nx), np.abs(cy - ny)) == 1)
            # A chord move is always a candidate (the number was chord-ready); its extra is the squares it opens.
            if t < 0:
                raise ValueError(f"{rows.key} game {rows.game[r]} move {rows.k[r]}: a chord that is no candidate")
            if int(opened.sum()) < rows.c_extra[a + t]:
                return GUESSED, -1
            hardest = a + np.flatnonzero(opened)[np.argmax(rows.c_level[a:b][opened])]
            return FOUND, int(rows.c_tech[hardest])
        if t >= 0:
            c = rows.offsets[r] + t
            return (FOUND, int(rows.c_tech[c])) if rows.c_level[c] > LEVEL_COUNTING else (None, -1)
        if rows.kind[r] == KIND_REVEAL:
            a, b = rows.offsets[r], rows.offsets[r + 1]
            mines = rows.c_index[a:b][rows.c_kind[a:b] == KIND_FLAG]
            return (OPENED_MINE if rows.index[r] in mines else GUESSED), -1
        return None, -1

    def offered_at(r: int) -> set[int]:
        a, b = rows.offsets[r], rows.offsets[r + 1]
        return {int(t) for t in rows.c_tech[a:b][rows.c_level[a:b] > LEVEL_COUNTING]}

    def place(r: int) -> tuple[str, float]:
        """Where a guess went and the share of the player's own releases that would fall in its edge region."""
        if rows.kind[r] == KIND_CHORD:
            return "chord", 0.0
        a, b = rows.offsets[r], rows.offsets[r + 1]
        pattern = rows.c_level[a:b] > LEVEL_COUNTING
        cells = rows.c_index[a:b][pattern]
        safe = rows.c_kind[a:b][pattern] == KIND_REVEAL
        gx, gy = rows.index[r] % width, rows.index[r] // width
        dx, dy = cells % width - gx, cells // width - gy
        neighbors = [(int(x), int(y)) for x, y, ok in zip(dx, dy, safe) if ok and max(abs(x), abs(y)) == 1]

        def edge(fx: np.ndarray, fy: np.ndarray) -> np.ndarray:
            hit = np.zeros(np.shape(fx), dtype=bool)
            for nx, ny in neighbors:
                ok_x = fx >= 1 - SLIP_EDGE if nx == 1 else (fx <= SLIP_EDGE if nx == -1 else True)
                ok_y = fy >= 1 - SLIP_EDGE if ny == 1 else (fy <= SLIP_EDGE if ny == -1 else True)
                hit |= ok_x & ok_y
            return hit

        expected = float(edge(*spread).mean())
        fx, fy = within_square(rows, np.array([r]), width)
        if bool(edge(fx, fy)[0]):
            return "edge", expected
        return ("near" if np.maximum(np.abs(dx), np.abs(dy)).min() <= NEAR_CELLS else "elsewhere"), expected

    def pressed(r: int) -> tuple[str, bool]:
        """Where a guessed open's left press began, and whether that press lay within the border tolerance of a square border."""
        px, py = rows.press_xy[r]
        if np.isnan(px):
            return "noPress", False
        gx, gy = rows.index[r] % width, rows.index[r] // width
        if not outside_square(np.array([px - gx]), np.array([py - gy]))[0]:
            return "pressedThere", False
        on_border = bool(min(abs(px - round(px)), abs(py - round(py))) <= BORDER_TOLERANCE)
        if not (0 <= px < width and 0 <= py < height):
            return "pressedOther", on_border
        cell = int(py) * width + int(px)
        a, b = rows.offsets[r], rows.offsets[r + 1]
        safe = rows.c_index[a:b][rows.c_kind[a:b] == KIND_REVEAL]
        return ("pressedSafe" if cell in safe else "pressedOther"), on_border

    out = []
    mine_only_runs = int(np.sum(mine_only & ~np.r_[False, mine_only[:-1] & ~last_of_game[:-1]]))
    r = 0
    while r < n:
        if not starts[r]:
            r += 1
            continue
        start = r
        techs = offered_at(r)
        time_ms = 0.0
        while True:
            time_ms += rows.gap[r]
            result, tech = decision(r)
            if result is not None or last_of_game[r] or not goes_on[r + 1]:
                break
            r += 1
            techs |= offered_at(r)
        unknown = [rows.tech_names[t] for t in techs if tech_family[t] == ""]
        if unknown:
            raise ValueError(f"{rows.key} game {rows.game[start]} move {rows.k[start]}: pattern-level candidates classed {unknown}")
        where, edge_expected, on_own_flag, press, press_on_border = None, None, None, None, None
        if result == GUESSED:
            where, edge_expected = place(r)
            if where != "chord":
                press, press_on_border = pressed(r)
            back = np.arange(max(0, r - FLAG_LOOKBACK), r)
            back = back[(rows.game[back] == rows.game[r]) & (rows.kind[back] == KIND_FLAG) & (rows.target[back] < 0)]
            gx, gy = rows.index[r] % width, rows.index[r] // width
            on_own_flag = bool(np.any(np.maximum(np.abs(rows.index[back] % width - gx),
                                                 np.abs(rows.index[back] // width - gy)) <= NEAR_CELLS))
        out.append({
            "game": int(rows.game[start]), "k": int(rows.k[start]), "row": r,
            "offered": sorted(rows.tech_names[t] for t in techs),
            "families": sorted({tech_family[t] for t in techs}),
            "result": LEFT if result is None else result,
            "tech": rows.tech_names[tech] if tech >= 0 else None,
            "family": tech_family[tech] if tech >= 0 else None,
            "where": where, "edgeExpected": edge_expected, "onOwnFlag": on_own_flag,
            "press": press, "pressOnBorder": press_on_border,
            "timeMs": None if np.isnan(time_ms) else time_ms,
            "moves": r - start + 1,
            "lost": bool(result in (GUESSED, OPENED_MINE) and last_of_game[r] and int(rows.game[r]) in lost_games),
        })
        r += 1
    return out, mine_only_runs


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


def median_of(times: list[float | None]) -> float | None:
    timed = [t for t in times if t is not None]
    return float(np.median(timed)) if timed else None


def press_share95(guesses: list[dict], rng: np.random.Generator) -> tuple[float, float] | None:
    pressed = [e for e in guesses if e["press"] != "noPress"]
    if not pressed:
        return None
    hit = np.array([e["press"] == "pressedSafe" for e in pressed], dtype=float)
    return game_bootstrap(np.array([e["game"] for e in pressed]), hit, np.ones_like(hit), rng)


def summarize(eps: list[dict], select, rng: np.random.Generator) -> dict:
    """Find rate, what happened instead, time to find and to guess, and lost games over the selected episodes."""
    chosen = [e for e in eps if select(e)]
    decided = [e for e in chosen if e["result"] != LEFT]
    if not decided:
        return {"episodes": len(chosen), "decided": 0}
    games = np.array([e["game"] for e in decided])
    found = np.array([e["result"] == FOUND for e in decided], dtype=float)
    guesses = [e for e in decided if e["result"] == GUESSED]
    out = {
        "episodes": len(chosen), "decided": len(decided), "games": int(len(np.unique(games))),
        "found": int(found.sum()), "foundRate": float(found.mean()),
        "foundRate95": game_bootstrap(games, found, np.ones_like(found), rng),
        "guessed": len(guesses), "openedMine": int(sum(e["result"] == OPENED_MINE for e in decided)),
        "lostOnGuess": int(sum(e["lost"] for e in guesses)),
        "lostOnOpenedMine": int(sum(e["lost"] for e in decided if e["result"] == OPENED_MINE)),
        "guessPlaces": {p: {"guesses": int(sum(e["where"] == p for e in guesses)),
                            "lost": int(sum(e["lost"] for e in guesses if e["where"] == p)),
                            "onOwnFlag": int(sum(e["onOwnFlag"] for e in guesses if e["where"] == p)),
                            "medianTimeMs": median_of([e["timeMs"] for e in guesses if e["where"] == p])}
                        for p in PLACES},
        "edgeExpected": float(sum(e["edgeExpected"] for e in guesses)),
        # Per place: how each guessed open's left press began; pressedSafe95 is its game-bootstrap share.
        "guessPresses": {p: {**{c: int(sum(e["where"] == p and e["press"] == c for e in guesses)) for c in PRESSES},
                             "draggedOnBorder": int(sum(e["where"] == p and bool(e["pressOnBorder"]) for e in guesses)),
                             "pressedSafeLost": int(sum(e["where"] == p and e["press"] == "pressedSafe" and e["lost"] for e in guesses)),
                             # Its own generator: the other intervals do not move with this one.
                             "pressedSafe95": press_share95([e for e in guesses if e["where"] == p], np.random.default_rng(SEED))}
                         for p in PLACES if p != "chord"},
    }
    for name, result in (("find", FOUND), ("guess", GUESSED)):
        timed = [e for e in decided if e["result"] == result and e["timeMs"] is not None]
        if len(timed) >= 5:
            t = np.array([e["timeMs"] for e in timed])
            g = np.array([e["game"] for e in timed])
            out[name + "TimeMs"] = {"n": len(timed), "median": float(np.median(t)),
                                    "median95": median_interval(g, t, rng),
                                    "p25": float(np.percentile(t, 25)), "p75": float(np.percentile(t, 75))}
    return out


DISPLACEMENT_GROUPS = ("edge, pressed there", "near, pressed there", "elsewhere, pressed there", "pressed a safe square")


def press_displacement_rows(rows: ev.Rows, eps: list[dict]) -> list[tuple]:
    """(log net displacement before the press, log gap, log(1 + move distance), board key, group, game) per opening find or guess."""
    width = ev.WIDTHS[rows.key]
    out = []
    for e in eps:
        r = e["row"]
        if rows.kind[r] != KIND_REVEAL:
            continue
        if e["result"] == FOUND:
            group = 0
        elif e["result"] == GUESSED and e["press"] == "pressedThere":
            group = 1 + ("edge", "near", "elsewhere").index(e["where"])
        elif e["result"] == GUESSED and e["press"] == "pressedSafe":
            group = 4
        else:
            continue
        moved = float(np.hypot(*(rows.press_xy[r] - rows.cursor[r, 0, :2])))
        # No cursor lead (the press came within the lead of the previous move), no gap, or no net displacement: no log.
        if not (np.isfinite(moved) and moved > 0 and np.isfinite(rows.gap[r])):
            continue
        dist = max(abs(rows.index[r] % width - rows.prev_index[r] % width), abs(rows.index[r] // width - rows.prev_index[r] // width))
        out.append((np.log(moved), np.log(rows.gap[r]), np.log1p(dist), rows.key, group, e["game"]))
    return out


def press_displacement(samples: list[tuple]) -> dict:
    y = np.array([s[0] for s in samples])
    lg, ld = np.array([s[1] for s in samples]), np.array([s[2] for s in samples])
    keys, group, games = [s[3] for s in samples], np.array([s[4] for s in samples]), np.array([s[5] for s in samples])
    cols = [np.ones(len(y)), lg, lg ** 2, ld, ld ** 2, lg * ld]
    cols += [np.array([k == key for k in keys], dtype=float) for key in sorted(ev.WIDTHS)[1:]]
    cols += [(group == g).astype(float) for g in range(1, len(DISPLACEMENT_GROUPS) + 1)]
    design = np.column_stack(cols)
    first = design.shape[1] - len(DISPLACEMENT_GROUPS)
    beta = np.linalg.lstsq(design, y, rcond=None)[0]
    uniq, inv = np.unique(games, return_inverse=True)
    rng = np.random.default_rng(SEED)
    boots = []
    for _ in range(RIDGE_BOOTSTRAP):
        w = np.sqrt(rng.poisson(1.0, len(uniq))[inv].astype(float))
        boots.append(np.linalg.lstsq(design * w[:, None], y * w, rcond=None)[0][first:])
    boots = np.array(boots)
    return {"finds": int(np.sum(group == 0)), "leadMs": ev.CURSOR_LEADS_MS[0], "groups": {
        name: {"n": int(np.sum(group == g + 1)), "factor": float(np.exp(beta[first + g])),
               "factor95": tuple(float(np.exp(q)) for q in np.quantile(boots[:, g], [0.025, 0.975]))}
        for g, name in enumerate(DISPLACEMENT_GROUPS)}}


def pattern_tables(eps: list[dict], rng: np.random.Generator) -> dict:
    out = {"allStuck": summarize(eps, lambda e: True, rng), "alone": {}, "offered": {}, "techniqueAlone": {}}
    for fam in FAMILIES:
        out["alone"][fam] = summarize(eps, lambda e, f=fam: e["families"] == [f], rng)
        offered = [e for e in eps if fam in e["families"] and e["result"] != LEFT]
        if offered:
            out["offered"][fam] = {
                "decided": len(offered),
                "playedIt": float(np.mean([e["family"] == fam for e in offered])),
                "playedAnother": float(np.mean([e["result"] == FOUND and e["family"] != fam for e in offered])),
                "notFound": float(np.mean([e["result"] != FOUND for e in offered])),
            }
    for tech in sorted({t for e in eps for t in e["offered"]}):
        out["techniqueAlone"][tech] = summarize(eps, lambda e, t=tech: e["offered"] == [t], rng)
    return out


def class_timing(rows: ev.Rows) -> tuple[np.ndarray, list[str], list[str]]:
    """evaluate.timing_features(given_move=True) with each (technique class, action) pair in place of the
    tier, leaving out each action's counting baseline; also the pairs' labels."""
    x, names = ev.timing_features(rows, given_move=True)
    keep = [i for i, nm in enumerate(names) if not nm.startswith("move tier ")]
    cols = [x[:, keep]]
    names = [names[i] for i in keep]
    move_pair = np.array([f"{t}|{ev.KINDS[k]}" if t is not None else "" for t, k in zip(rows.tech, rows.kind)])
    baselines = {f"{t}|{ev.KINDS[k]}" for k, t in TIME_BASELINES.items()}
    pairs = sorted(p for p in set(move_pair) if p and p not in baselines)
    for pair in pairs:
        cols.append((move_pair == pair).astype(float)[:, None])
        names.append(f"move class {pair}")
    if not np.all((move_pair != "") | (rows.kind == KIND_UNFLAG)):
        raise ValueError(f"{rows.key}: a move other than an unflag has no technique class")
    return np.hstack(cols), names, pairs


def timing_study(rows: ev.Rows, rng: np.random.Generator) -> dict:
    ok = np.isfinite(rows.gap) & (rows.gap >= ev.MIN_GAP_MS) & (rows.gap <= ev.MAX_GAP_MS)
    y = np.log(np.where(ok, rows.gap, 1.0))
    x_class, names, pairs = class_timing(rows)
    x_tier, _ = ev.timing_features(rows, given_move=True)
    test = ev.split_games(rows)
    train = ~test & ok
    held = test & ok
    heldout = {}
    w_tier = ev.fit_ridge(x_tier[train], y[train])
    w_class = ev.fit_ridge(x_class[train], y[train])
    heldout["tier"] = ev.timing_metrics(np.exp(x_tier[held] @ w_tier), rows.gap[held])
    heldout["technique"] = ev.timing_metrics(np.exp(x_class[held] @ w_class), rows.gap[held])
    # Paired game bootstrap of the held-out absolute log error difference.
    diff = np.abs(x_class[held] @ w_class - y[held]) - np.abs(x_tier[held] @ w_tier - y[held])
    heldout["meanAbsLogErrorChange"] = float(diff.mean())
    heldout["meanAbsLogErrorChange95"] = game_bootstrap(rows.game[held], diff, np.ones_like(diff), rng)

    # Factor per (class, action) against that action's counting baseline, on all games.
    xa, ya, ga = x_class[ok], y[ok], rows.game[ok]
    uniq, inv = np.unique(ga, return_inverse=True)
    w_all = ev.fit_ridge(xa, ya)
    cols = [names.index(f"move class {p}") for p in pairs]
    reg = ev.RIDGE_L2 * np.eye(xa.shape[1])
    reg[0, 0] = 0.0
    boots = []
    for _ in range(RIDGE_BOOTSTRAP):
        wt = rng.poisson(1.0, size=len(uniq))[inv].astype(float)
        xw = xa * wt[:, None]
        boots.append(np.linalg.solve(xw.T @ xa + reg, xw.T @ ya)[cols])
    boots = np.array(boots)
    move_pair = [f"{t}|{ev.KINDS[k]}" if t is not None else "" for t, k in zip(rows.tech, rows.kind)]
    counts: dict[str, int] = {}
    for p, o in zip(move_pair, ok):
        if o:
            counts[p] = counts.get(p, 0) + 1
    factors = {}
    for j, pair in enumerate(pairs):
        factors[pair] = {"moves": counts.get(pair, 0), "timeFactor": float(np.exp(w_all[cols[j]])),
                         "timeFactor95": (float(np.exp(np.quantile(boots[:, j], 0.025))),
                                          float(np.exp(np.quantile(boots[:, j], 0.975))))}
    return {"heldOut": heldout, "baselines": {ev.KINDS[k]: t for k, t in TIME_BASELINES.items()}, "factors": factors}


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
    all_games: set[int] = set()
    drag_total = {"opens": 0, "dragged": 0}
    displacement_samples: list[tuple] = []
    for key in sorted(ev.WIDTHS):
        rows = data[key]
        games = {int(g) for g in np.unique(rows.game)}
        all_games |= games
        lost = {r["endedAt"] for r in history[key] if r["outcome"] == "loss"} & games
        eps, mine_only = episodes(rows, lost, release_spread(rows, ev.WIDTHS[key]))
        pooled.extend(eps)
        displacement_samples += press_displacement_rows(rows, eps)
        move_tech = np.array([t or "" for t in rows.tech])
        timed = np.isfinite(rows.gap)
        drags = drag_counts(rows, ev.WIDTHS[key])
        for f in drags:
            drag_total[f] += drags[f]
        report["sizes"][key] = {"games": len(games), "moves": int(len(rows.k)), "lostGames": len(lost),
                                "dragRate": {**drags, "rate": drags["dragged"] / drags["opens"]},
                                # Press-to-press medians of the counting moves the find times are read against.
                                "referenceMedianGapMs": {t: float(np.median(rows.gap[timed & (move_tech == t)]))
                                                         for t in ("reveal-counting-noflag", "chord-multi")},
                                "mineOnly": mine_only, "left": int(sum(e["result"] == LEFT for e in eps)),
                                "patterns": pattern_tables(eps, rng),
                                # Its own generator: the timing intervals do not move when episode code changes.
                                "timing": timing_study(rows, np.random.default_rng(SEED))}
        print(key, "episodes", len(eps), flush=True)
    report["pooled"] = pattern_tables(pooled, rng)
    report["pooled"]["dragRate"] = {**drag_total, "rate": drag_total["dragged"] / drag_total["opens"]}
    report["pooled"]["pressDisplacement"] = press_displacement(displacement_samples)
    # Thirds of all traced games, not only of games with a stuck episode.
    ends = np.array(sorted(all_games))
    cuts = [ends[int(len(ends) * i / THIRDS)] for i in range(1, THIRDS)]
    bounds = [-np.inf] + cuts + [np.inf]
    day = lambda ms: datetime.datetime.fromtimestamp(ms / 1000, datetime.UTC).date().isoformat()
    parts = []
    for i in range(THIRDS):
        in_third = ends[(ends >= bounds[i]) & (ends < bounds[i + 1])]
        part = [e for e in pooled if bounds[i] <= e["game"] < bounds[i + 1]]
        parts.append(part)
        report["byThird"][str(i + 1)] = {"from": day(in_third[0]), "to": day(in_third[-1]), "games": len(in_third),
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
