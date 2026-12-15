"""Hand slips vs decisions: how many error clicks landed one square off.

Reads ``steps.jsonl.gz`` (build-steps.js) and ``history.json`` through
``evaluate.load``. An error click is a move the position's proofs
contradict or that passed a proven move beside it:

- ``open-proven-mine``: a reveal of a proven mine;
- ``guess-beside-safe``: a reveal of an unproven square beside a
  proven-safe square or a ready chord;
- ``flag-proven-safe``: a flag on a proven-safe square;
- ``flag-beside-mine``: a flag on an unproven square beside a proven mine
  not yet flagged.

Each click either chose its square G (a decision, or for a reveal of a
mine possibly the wrong button) or aimed at a neighbor C, a move of the
same button that the proofs allowed, and landed on G (a pointer slip). Where
the click landed decides it: a reveal at its release, a flag at its right
press (the events that decide the square).

**Estimator.** A slip from C lands in the half of G that faces C, the quarter
at the shared corner for a diagonal C: reaching G's far half takes an aim
error over one square, about five times the player's spread on correct
clicks. So a click landing in G's *far region*, more than half a square from
every candidate, is a decision. Its *geometry* is its button, its approach
(the side and distance of the previous move's square), and the directions
of its candidates; ``r`` is the share of correct clicks of that button and
approach that land in that geometry's far region, the chance a decision
lands there. Each far landing stands for ``1 / r`` decisions of its own
geometry, so decisions number ``sum(far / r)`` and the rest of the clicks
are slips: the plain share of clicks, whatever the slip chance of each
geometry. A geometry with almost no far region (candidates on opposite
sides, ``r < R_MIN``) cannot tell the two apart; its clicks are counted
apart as unidentified. A click with no adjacent candidate cannot be a slip
from one and counts as a decision. Slips that reach the far half count as
decisions, so shares err low there (*raw* share).

**Placebo and calibration.** Correct clicks beside other candidates of their
button, with those as the neighbors, are scored the same way. They lean
toward the square the player plays next, so the *calibrated* share assumes
decisions lean the same way: per cell (button, candidate directions, and
whether the next move is on an adjacent candidate), ``q`` is the placebo's
far landings over the sum of their ``r``, and decisions number
``sum(far / (r q))``. That is exact when the lean is the same for every
approach within a cell; ``approach_check`` measures how far splitting the
cell by approach moves each group's estimate, on the clicks whose split
cells hold enough placebo clicks. Calibration needs a next move, so clicks
that ended the game are counted apart, as are clicks whose cell holds fewer
than MIN_PLACEBO placebo clicks; the raw share of the same clicks is
reported beside it. A slip from one candidate onto another is a correct
click, so the placebo may hold slips.

**The replay's aim-slip label** (``game/replay-model.js``, Hypothesis A)
fires when the click lands at least ``REPLAY_EDGE`` from the square's
center, on either axis, toward a candidate, and, for an unproven square,
when some proven-safe square is left to reveal (its ``isErrorLike``). A
decision of a geometry fires it with chance ``f`` (from correct clicks,
scaled per cell by the placebo's ratio ``k`` as ``r`` by ``q``), so
decisions firing number ``sum(far * open / (r q) * f k)``; precision is
``1 - decisions firing / fired`` and recall ``slips firing / slips`` (only
where the share's interval lies above 0); estimates outside [0, 1] are
flagged, not cut.

**Checks beside the share,** each against the placebo of the same button:
reveals pressed on an adjacent candidate and released on G (the pointer left
C while the button was down; no landing model needed); whether the very next
move is on an adjacent candidate; after a wrong flag, whether the next move
takes it off; the pointer's speed at the press (squares/s over the 100 ms
before it); and the shares by speed and press-to-press gap thirds, by board
size, and over the first and last third of games (with the change between
them), each calibrated against the placebo of the same subgroup.

Intervals resample games 1,000 times; a drawn game brings its error,
placebo, and correct clicks together, so the reference chances vary with
the draws too.

Usage: .venv/bin/python hand_slips.py DATA_DIR OUT_JSON
"""

from __future__ import annotations

import argparse
import functools
import json
import pathlib
from typing import Callable

import numpy as np
import scipy.sparse as sp

import evaluate as ev

SEED = 20261215
BOOTSTRAP = 1000
KIND_REVEAL = 0
KIND_FLAG = 1
KIND_CHORD = 2
KIND_UNFLAG = 3
LEAD_100 = 0  # evaluate.CURSOR_LEADS_MS index of the 100 ms lead
LEAD_S = 0.1
CLASSES = ("open-proven-mine", "guess-beside-safe", "flag-proven-safe", "flag-beside-mine")
# The button each class's clicks used, and so the reference offsets and the
# candidates a slip could have aimed at.
CLASS_BUTTON = {"open-proven-mine": KIND_REVEAL, "guess-beside-safe": KIND_REVEAL,
                "flag-proven-safe": KIND_FLAG, "flag-beside-mine": KIND_FLAG}
# Classes of proven-wrong moves: the replay judges them whatever else the
# board offers.
PROVEN_WRONG = ("open-proven-mine", "flag-proven-safe")
DIRECTIONS = tuple((dx, dy) for dy in (-1, 0, 1) for dx in (-1, 0, 1) if (dx, dy) != (0, 0))
THIRDS = 3
# Fewest correct clicks an approach stratum may hold to serve as a reference.
MIN_REFERENCE = 200
# Fewest identified placebo clicks a calibration cell may hold.
MIN_PLACEBO = 100
# Fewest identified clicks a share is reported for: below it the percentile
# interval of the resamples is not a reliable 95% interval.
MIN_IDENTIFIED = 50
# The replay's aim-slip label (game/replay-model.js, Hypothesis A) fires when
# the click lands at least this far from the square's center, on either
# axis, toward an adjacent candidate of the click's button.
REPLAY_EDGE = 0.22
# Below this chance of a decision landing in the far region (candidates on
# opposite sides leave almost none), a geometry cannot tell slips from
# decisions.
R_MIN = 0.1
# Per axis, where in the square a landing falls, as (side, step): the side
# of the center decides the far region, the step toward an edge within
# REPLAY_EDGE the replay label.
AXIS_BANDS = ((-1, -1), (-1, 0), (0, 0), (1, 0), (1, 1))
CELLS = len(AXIS_BANDS) ** 2


def approach_of(index: int, prev_index: int, width: int) -> tuple[int, int, int]:
    """Where the pointer came from: the side of the square the previous
    move's square lies on (signs of the column and row steps) and how far
    (0, 1, 2-3, or 4+ squares, Chebyshev)."""
    dx = index % width - prev_index % width
    dy = index // width - prev_index // width
    d = max(abs(dx), abs(dy))
    return (int(np.sign(dx)), int(np.sign(dy)), 0 if d == 0 else 1 if d == 1 else 2 if d <= 3 else 3)


def axis_band(values: np.ndarray) -> np.ndarray:
    return np.select([values <= -REPLAY_EDGE, values < 0, values == 0, values < REPLAY_EDGE], [0, 1, 2, 3], 4)


def landing_cell(offsets: np.ndarray) -> np.ndarray:
    """Each centered in-square offset's cell: its band on x, then on y."""
    return axis_band(offsets[:, 0]) * len(AXIS_BANDS) + axis_band(offsets[:, 1])


def cell_bands() -> list[tuple[tuple[int, int], tuple[int, int]]]:
    return [(bx, by) for bx in AXIS_BANDS for by in AXIS_BANDS]


@functools.cache
def far_cells(directions: frozenset[tuple[int, int]]) -> np.ndarray:
    """Which cells lie more than half a square from every neighbor in
    ``directions``: a cell is near a side neighbor on the half facing it, near
    a diagonal one in the quarter at their shared corner."""
    return np.array([not any((dx == 0 or sx * dx > 0) and (dy == 0 or sy * dy > 0) for dx, dy in directions)
                     for (sx, _), (sy, _) in cell_bands()])


@functools.cache
def label_cells(directions: frozenset[tuple[int, int]]) -> np.ndarray:
    """Cells where the replay's aim-slip label fires: the step toward the
    edges within REPLAY_EDGE names a candidate."""
    return np.array([(step_x, step_y) in directions for (_, step_x), (_, step_y) in cell_bands()])


def directions_to(index: int, others: list[int], width: int) -> frozenset[tuple[int, int]]:
    x, y = index % width, index // width
    out = set()
    for o in others:
        d = (o % width - x, o // width - y)
        if d in DIRECTIONS:
            out.add(d)
    return frozenset(out)


def next_on_neighbor(rows: ev.Rows, i: int, n: int, kind: int, index: int, aims: set[int],
                     width: int) -> bool | None:
    """Whether the next move of the game uses the same button on a candidate
    adjacent to this click's square; None for a game's last move."""
    if i + 1 >= n or rows.game[i + 1] != rows.game[i]:
        return None
    ni = int(rows.index[i + 1])
    step = (ni % width - index % width, ni // width - index // width)
    return int(rows.kind[i + 1]) == kind and ni in aims and step in DIRECTIONS


def pressed_on_of(rows: ev.Rows, i: int, kind: int, index: int, aims: set[int], width: int) -> str | None:
    """For a reveal pressed on another square than it released on: whether
    that square was an adjacent candidate; None for any other click."""
    if kind != KIND_REVEAL or np.isnan(rows.press_xy[i, 0]):
        return None
    px, py = np.floor(rows.press_xy[i]).astype(int)
    pressed_index = int(py * width + px)
    if pressed_index == index:
        return None
    step = (pressed_index % width - index % width, pressed_index // width - index // width)
    return "candidate" if pressed_index in aims and step in DIRECTIONS else "other"


def collect(data: dict[str, ev.Rows]) -> dict:
    """Error clicks and placebo clicks with their landing cell, geometry, and
    context; every correct click as (button, approach, game, cell); and the
    spread of correct clicks' offsets per button."""
    clicks = []
    reference = []
    offsets: dict[int, list[np.ndarray]] = {KIND_REVEAL: [], KIND_FLAG: []}
    for key, rows in data.items():
        width = ev.WIDTHS[key]
        n = len(rows.k)
        # From the move's own square: the recorded layout can put a landing a
        # fraction of a pixel past its edge (as the replay label measures it).
        centre = np.c_[rows.index % width + 0.5, rows.index // width + 0.5]
        offset = rows.action_xy - centre
        cells = landing_cell(offset)
        press = np.where(rows.kind[:, None] == KIND_FLAG, rows.action_xy, rows.press_xy)
        speed = np.hypot(*(press - rows.cursor[:, LEAD_100, :2]).T) / LEAD_S
        for i in range(n):
            s, e = rows.offsets[i], rows.offsets[i + 1]
            c_index = rows.c_index[s:e]
            c_kind = rows.c_kind[s:e]
            kind = int(rows.kind[i])
            index = int(rows.index[i])
            game = int(rows.game[i])
            approach = approach_of(index, int(rows.prev_index[i]), width)
            safe = set(c_index[c_kind == KIND_REVEAL].tolist())
            mines = set(c_index[c_kind == KIND_FLAG].tolist())
            left = safe | set(c_index[c_kind == KIND_CHORD].tolist())
            common = dict(button=kind, key=key, game=game, cell=int(cells[i]), approach=approach,
                          speed=float(speed[i]), gap=float(rows.gap[i]))
            if int(rows.target[i]) >= 0:
                if kind in (KIND_REVEAL, KIND_FLAG):
                    reference.append((kind, approach, game, int(cells[i])))
                    offsets[kind].append(offset[i])
                    aims = (left if kind == KIND_REVEAL else mines) - {index}
                    neighbors = directions_to(index, sorted(aims), width)
                    if neighbors:
                        clicks.append(dict(common, cls="placebo-" + ("reveal" if kind == KIND_REVEAL else "flag"),
                                           directions=neighbors, open=True,
                                           pressed_on=pressed_on_of(rows, i, kind, index, aims, width),
                                           next_neighbor=next_on_neighbor(rows, i, n, kind, index, aims, width),
                                           next_unflag=None))
                continue
            if kind == KIND_REVEAL:
                cls = "open-proven-mine" if index in mines else ("guess-beside-safe" if directions_to(index, sorted(left), width) else None)
                aims = left
            elif kind == KIND_FLAG:
                cls = "flag-proven-safe" if index in safe else (
                    "flag-beside-mine" if index not in mines and directions_to(index, sorted(mines), width) else None)
                aims = mines
            else:
                cls = None
            if cls is None:
                continue
            next_neighbor = next_on_neighbor(rows, i, n, kind, index, aims, width)
            next_unflag = None
            if kind == KIND_FLAG and next_neighbor is not None:
                next_unflag = int(rows.kind[i + 1]) == KIND_UNFLAG and int(rows.index[i + 1]) == index
            clicks.append(dict(common, cls=cls, directions=directions_to(index, sorted(aims), width),
                               open=cls in PROVEN_WRONG or len(safe) > 0,
                               pressed_on=pressed_on_of(rows, i, kind, index, aims, width),
                               next_neighbor=next_neighbor, next_unflag=next_unflag))
    return {"clicks": clicks, "reference": reference,
            "spread": {name: [round(float(v), 4) for v in np.std(offsets[k], axis=0)]
                       for name, k in (("reveal", KIND_REVEAL), ("flag", KIND_FLAG))}}


def annotate(clicks: list[dict]) -> None:
    """Sets each click's ``far`` (landed in its far region) and ``fires`` (the
    replay's aim-slip label fires for it)."""
    for c in clicks:
        c["far"] = bool(far_cells(c["directions"])[c["cell"]])
        c["fires"] = bool(label_cells(c["directions"])[c["cell"]]) and c["open"]


def geometry(c: dict) -> tuple:
    return (c["button"], c["approach"], c["directions"])


def calibration_cell(c: dict) -> tuple:
    """The placebo clicks a click is calibrated against: the same button,
    candidate directions, and kind of next move (an adjacent candidate, or
    elsewhere), so the lean toward the next move may differ by geometry."""
    return (c["button"], c["next_neighbor"], c["directions"])


def approach_cell(c: dict) -> tuple:
    """A calibration cell split further by approach, for ``approach_check``."""
    return calibration_cell(c) + (c["approach"],)


class Draws:
    """The resamplings every estimate shares: row 0 weighs each game once (the
    data as observed), rows 1 to BOOTSTRAP are resamplings of the games."""

    def __init__(self, games: list[int], rng: np.random.Generator):
        self.position = {g: i for i, g in enumerate(games)}
        n = len(games)
        self.weights = np.vstack([np.ones(n), rng.multinomial(n, np.full(n, 1 / n), size=BOOTSTRAP)]).astype(float)
        self.by_game = np.ascontiguousarray(self.weights.T)

    def grouped(self, clicks: list[dict], key: Callable[[dict], object], value: Callable[[dict], float]) -> dict:
        """Per key, the clicks' summed value under every row."""
        keys = sorted({key(c) for c in clicks}, key=repr)
        column = {k: j for j, k in enumerate(keys)}
        matrix = sp.csr_matrix(([float(value(c)) for c in clicks],
                                ([self.position[c["game"]] for c in clicks], [column[key(c)] for c in clicks])),
                               shape=(len(self.position), len(keys)))
        sums = np.asarray(matrix.T @ self.by_game)
        return {k: sums[j] for k, j in column.items()}

    def total(self, clicks: list[dict], value: Callable[[dict], float] = lambda c: 1.0) -> np.ndarray:
        if not clicks:
            return np.zeros(len(self.weights))
        return self.grouped(clicks, lambda c: 0, value)[0]


class Reference:
    """Where correct clicks land, per button and approach, under every row of
    the draws."""

    def __init__(self, reference: list[tuple], draws: Draws):
        strata = sorted({(b, a) for b, a, _, _ in reference})
        self.index = {s: i for i, s in enumerate(strata)}
        matrix = sp.csr_matrix((np.ones(len(reference)),
                                ([draws.position[g] for _, _, g, _ in reference],
                                 [self.index[(b, a)] * CELLS + cell for b, a, _, cell in reference])),
                               shape=(len(draws.position), len(strata) * CELLS))
        self.counts = np.asarray(matrix.T @ draws.by_game).T.reshape(len(draws.weights), len(strata), CELLS)
        self.cache: dict[tuple, tuple[np.ndarray, np.ndarray]] = {}

    def clicks(self, button: int, approach: tuple) -> int:
        stratum = self.index.get((button, approach))
        return 0 if stratum is None else int(self.counts[0, stratum].sum())

    def chances(self, geometry_key: tuple) -> tuple[np.ndarray, np.ndarray]:
        """A geometry's ``r`` and ``f`` under every row: the shares of correct
        clicks of its button and approach that land in its far region and that
        fire the replay label."""
        if geometry_key not in self.cache:
            button, approach, directions = geometry_key
            if self.clicks(button, approach) < MIN_REFERENCE:
                raise ValueError(f"approach {approach} has {self.clicks(button, approach)} reference clicks"
                                 f" for button {button}, fewer than {MIN_REFERENCE}")
            counts = self.counts[:, self.index[(button, approach)]]
            total = counts.sum(axis=1)
            self.cache[geometry_key] = (counts @ far_cells(directions) / total, counts @ label_cells(directions) / total)
        return self.cache[geometry_key]


def interval(values: np.ndarray) -> list[float]:
    if not np.isfinite(values).all():
        raise ValueError("a resample leaves the estimate undefined")
    lo, hi = np.percentile(values, [2.5, 97.5])
    return [round(float(lo), 4), round(float(hi), 4)]


def point(values: np.ndarray) -> float:
    return round(float(values[0]), 4)


def placebo_ratios(placebo: list[dict], cells: list[tuple], reference: Reference, draws: Draws,
                   field: str, chance: int, cell_of: Callable[[dict], tuple]) -> dict[tuple, np.ndarray]:
    """Per calibration cell, the placebo's landings in the far region (``far``,
    with ``r``) or label firings (``fires``, with ``f``) over their summed
    chances: how decisions there differ from the correct clicks behind ``r``
    and ``f``."""
    by_cell: dict[tuple, list[dict]] = {}
    for c in placebo:
        by_cell.setdefault(cell_of(c), []).append(c)
    out = {}
    for cell in cells:
        members = by_cell[cell]
        counts = draws.grouped(members, geometry, lambda c: 1.0)
        out[cell] = draws.total(members, lambda c: c[field]) / sum(
            n * reference.chances(g)[chance] for g, n in counts.items())
    return out


def calibratable(identified: list[dict], placebo: list[dict], reference: Reference,
                 cell_of: Callable[[dict], tuple] = calibration_cell) -> tuple[list[dict], list[dict]]:
    """The identified clicks that can be calibrated (a next move to lean
    toward, and at least MIN_PLACEBO identified placebo clicks with a next
    move in their cell), and those placebo clicks."""
    placebo = [c for c in placebo if c["next_neighbor"] is not None and reference.chances(geometry(c))[0][0] >= R_MIN]
    held: dict[tuple, int] = {}
    for c in placebo:
        held[cell_of(c)] = held.get(cell_of(c), 0) + 1
    kept = [c for c in identified if c["next_neighbor"] is not None and held.get(cell_of(c), 0) >= MIN_PLACEBO]
    return kept, placebo


def fit(group: list[dict], placebo: list[dict] | None, reference: Reference, draws: Draws,
        calibrate: bool = True, cell_of: Callable[[dict], tuple] = calibration_cell) -> dict:
    """Counts and, over the rows of the draws, the identified clicks, their
    estimated slips, the clicks with no candidate, and what the replay label
    fired on: raw over every click without ``placebo``; with it, over the
    clicks that can be calibrated (``calibratable``; the others are counted
    apart), calibrated unless ``calibrate`` is false."""
    counts = {"clicks": len(group), "games": len({c["game"] for c in group})}
    without = [c for c in group if not c["directions"]]
    beside = [c for c in group if c["directions"]]
    identified = [c for c in beside if reference.chances(geometry(c))[0][0] >= R_MIN]
    counts["unidentified"] = len(beside) - len(identified)
    counts["replayLabelFiresUnidentified"] = sum(c["fires"] for c in beside) - sum(c["fires"] for c in identified)
    ones = np.ones(len(draws.weights))
    q = k = None
    if placebo is not None:
        # A click that ended its game has no next move to lean toward.
        counts["gameEnded"] = sum(c["next_neighbor"] is None for c in identified + without)
        without = [c for c in without if c["next_neighbor"] is not None]
        kept, placebo = calibratable(identified, placebo, reference, cell_of)
        counts["uncalibrated"] = len(identified) - len(kept) - sum(c["next_neighbor"] is None for c in identified)
        identified = kept
        if calibrate:
            cells = sorted({cell_of(c) for c in identified}, key=repr)
            q = placebo_ratios(placebo, cells, reference, draws, "far", 0, cell_of)
            k = placebo_ratios(placebo, cells, reference, draws, "fires", 1, cell_of)
    if q is None:
        q = k = {cell_of(c): ones for c in identified}
    counts["noCandidate"] = len(without)
    counts["identified"] = len(identified)
    counts["replayLabelFires"] = sum(c["fires"] for c in identified)
    out = {"counts": counts, "clicks": draws.total(identified), "noCandidate": draws.total(without)}

    def where(c: dict) -> tuple:
        return (geometry(c), cell_of(c))

    far = draws.grouped(identified, where, lambda c: c["far"])
    out["slips"] = out["clicks"] - sum((n / (reference.chances(g)[0] * q[cell]) for (g, cell), n in far.items()),
                                       np.zeros(len(draws.weights)))
    far_open = draws.grouped(identified, where, lambda c: c["far"] and c["open"])
    out["decisionsFiring"] = sum((n * reference.chances(g)[1] * k[cell] / (reference.chances(g)[0] * q[cell])
                                  for (g, cell), n in far_open.items()), np.zeros(len(draws.weights)))
    out["fired"] = draws.total(identified, lambda c: c["fires"])
    return out


def proportion(name: str, values: np.ndarray) -> dict:
    """A quantity that lies in [0, 1] as estimated (point and 95% interval,
    not cut), flagged when the point or an end of the interval falls
    outside that range: the estimator does not fit there."""
    value, ci = point(values), interval(values[1:])
    return {name: value, name + "95": ci, name + "OutsideUnitRange": not (0 <= value <= 1 and 0 <= ci[0] and ci[1] <= 1)}


def shares(got: dict, label: bool) -> dict:
    """From a ``fit``: the slip shares among the identified clicks and among
    those plus the clicks with no candidate (from MIN_IDENTIFIED identified
    clicks up), and with ``label`` how right the replay's aim-slip label is
    where it fires (precision) and, where slips are clearly present, how many
    of them it catches (recall), as ``proportion`` gives them."""
    out = dict(got["counts"])
    if out["identified"] < MIN_IDENTIFIED:
        return out
    share = got["slips"] / got["clicks"]
    of_class = got["slips"] / (got["clicks"] + got["noCandidate"])
    out.update({"slipShare": point(share), "slipShare95": interval(share[1:]),
                "slipShareOfClass": point(of_class), "slipShareOfClass95": interval(of_class[1:])})
    if label and out["replayLabelFires"] > 0:
        precision = 1 - got["decisionsFiring"] / got["fired"]
        out.update(proportion("replayLabelPrecision", precision))
        if out["slipShare95"][0] > 0:
            recall = (got["fired"] - got["decisionsFiring"]) / got["slips"]
            out.update(proportion("replayLabelRecall", recall))
    return out


def estimate(group: list[dict], placebo: list[dict] | None, reference: Reference, draws: Draws,
             label: bool = False) -> dict:
    """``shares`` of a group, raw without ``placebo``; with it, calibrated,
    and the raw estimate of the same clicks beside it."""
    out = shares(fit(group, placebo, reference, draws), label)
    if placebo is not None:
        out["sameClicksRaw"] = shares(fit(group, placebo, reference, draws, calibrate=False), label)
    return out


def approach_check(group: list[dict], placebo: list[dict], reference: Reference, draws: Draws) -> dict:
    """On the clicks whose cell split by approach holds at least MIN_PLACEBO
    placebo clicks, the calibrated share with the lean taken per approach
    minus the share with it pooled over approaches as the estimate does:
    how far a lean that differs by approach moves this group's estimate."""
    identified = [c for c in group if c["directions"] and reference.chances(geometry(c))[0][0] >= R_MIN]
    kept, _ = calibratable(identified, placebo, reference, approach_cell)
    out = {"identified": len(kept)}
    if len(kept) < MIN_IDENTIFIED:
        return out
    pooled, split = (fit(kept, placebo, reference, draws, cell_of=cell) for cell in (calibration_cell, approach_cell))
    a, b = pooled["slips"] / pooled["clicks"], split["slips"] / split["clicks"]
    return out | {"slipShare": point(a), "slipShareByApproach": point(b),
                  "difference": point(b - a), "difference95": interval((b - a)[1:])}


def change(first: list[dict], last: list[dict], placebos: tuple[list[dict], list[dict]] | None,
           reference: Reference, draws: Draws) -> dict:
    """The slip share of ``last`` minus that of ``first`` over the same draws,
    each calibrated against its own placebo when ``placebos`` is given."""
    a, b = (fit(g, None if placebos is None else p, reference, draws) for g, p in zip((first, last), placebos or (None, None)))
    out = {"firstIdentified": a["counts"]["identified"], "lastIdentified": b["counts"]["identified"]}
    if min(out.values()) < MIN_IDENTIFIED:
        return out
    diff = b["slips"] / b["clicks"] - a["slips"] / a["clicks"]
    return out | {"change": point(diff), "change95": interval(diff[1:])}


def both(group: list[dict], placebo: list[dict], reference: Reference, draws: Draws, label: bool = False) -> dict:
    return {"raw": estimate(group, None, reference, draws, label),
            "calibrated": estimate(group, placebo, reference, draws, label)}


def excess_rate(group: list[dict], placebo: list[dict], hit: Callable[[dict], bool],
                eligible: Callable[[dict], bool], draws: Draws) -> dict:
    """A rate over a class's eligible clicks, the same rate over the
    placebo's, and the class's excess."""
    group = [c for c in group if eligible(c)]
    placebo = [c for c in placebo if eligible(c)]
    rate = draws.total(group, hit) / draws.total(group)
    base = draws.total(placebo, hit) / draws.total(placebo)
    return {"clicks": len(group), "rate": point(rate), "rate95": interval(rate[1:]),
            "placeboRate": point(base), "excess": point(rate - base), "excess95": interval((rate - base)[1:])}


def describe(group: list[dict], placebo: list[dict], reference: Reference, draws: Draws) -> dict:
    out = both(group, placebo, reference, draws, label=True)
    out["medianSpeedSquaresPerS"] = round(float(np.nanmedian([c["speed"] for c in group])), 2)
    out["medianGapMs"] = round(float(np.nanmedian([c["gap"] for c in group])), 1)
    out["placeboMedianSpeedSquaresPerS"] = round(float(np.nanmedian([c["speed"] for c in placebo])), 2)
    # Opening a mine ends the game, so that class has no next moves.
    if any(c["next_neighbor"] is not None for c in group):
        out["nextMoveOnNeighbor"] = excess_rate(group, placebo, lambda c: c["next_neighbor"],
                                                lambda c: c["next_neighbor"] is not None, draws)
    if group[0]["button"] == KIND_REVEAL:
        out["pressedOnNeighbor"] = excess_rate(group, placebo, lambda c: c["pressed_on"] == "candidate",
                                               lambda c: True, draws)
    else:
        took_off = [c["next_unflag"] for c in group if c["next_unflag"] is not None]
        out["nextMoveTakesFlagOff"] = round(float(np.mean(took_off)), 4)
    return out


def by_thirds(group: list[dict], placebo: list[dict], field: str, reference: Reference, draws: Draws) -> list[dict]:
    """The class's shares over thirds of one field, each calibrated against
    the placebo clicks in the same range (cells too thin there leave their
    clicks uncalibrated)."""
    values = np.array([c[field] for c in group])
    cuts = np.quantile(values[np.isfinite(values)], [1 / 3, 2 / 3])
    out = []
    for t in range(THIRDS):
        lo = -np.inf if t == 0 else cuts[t - 1]
        hi = np.inf if t == THIRDS - 1 else cuts[t]
        inside = [c for c in group if lo <= c[field] < hi]
        inside_placebo = [c for c in placebo if lo <= c[field] < hi]
        out.append({"from": None if t == 0 else round(float(lo), 2), "to": None if t == THIRDS - 1 else round(float(hi), 2),
                    **both(inside, inside_placebo, reference, draws)})
    return out


def analyze(data_dir: pathlib.Path) -> dict:
    data = ev.load(data_dir)
    got = collect(data)
    clicks = got["clicks"]
    annotate(clicks)
    all_games = sorted({int(g) for rows in data.values() for g in np.unique(rows.game)})
    draws = Draws(all_games, np.random.default_rng(SEED))
    reference = Reference(got["reference"], draws)
    third = {g: min(THIRDS - 1, i * THIRDS // len(all_games)) for i, g in enumerate(all_games)}
    first = next(iter(data.values()))
    placebo = {KIND_REVEAL: [c for c in clicks if c["cls"] == "placebo-reveal"],
               KIND_FLAG: [c for c in clicks if c["cls"] == "placebo-flag"]}
    result = {
        "source": {"stepsSha256": first.steps_sha256, "historySha256": first.history_sha256,
                   "games": len(all_games), "keys": sorted(data)},
        "referenceClicks": {name: sum(1 for b, _, _, _ in got["reference"] if b == k)
                            for name, k in (("reveal", KIND_REVEAL), ("flag", KIND_FLAG))},
        "referenceSpread": got["spread"],
        "smallestApproachStratum": {name: min(reference.clicks(b, a) for b, a in reference.index if b == k)
                                    for name, k in (("reveal", KIND_REVEAL), ("flag", KIND_FLAG))},
        "placebo": {},
        "classes": {},
    }
    for name, k in (("placebo-reveal", KIND_REVEAL), ("placebo-flag", KIND_FLAG)):
        clicks_k = placebo[k]
        result["placebo"][name] = {
            **estimate(clicks_k, None, reference, draws),
            "byNextMove": {"neighbor": estimate([c for c in clicks_k if c["next_neighbor"] is True], None, reference, draws),
                           "elsewhere": estimate([c for c in clicks_k if c["next_neighbor"] is False], None, reference, draws),
                           "gameEnded": sum(c["next_neighbor"] is None for c in clicks_k)}}
    for cls in CLASSES:
        group = [c for c in clicks if c["cls"] == cls]
        base = placebo[CLASS_BUTTON[cls]]
        entry = describe(group, base, reference, draws)
        entry["approachCheck"] = approach_check(group, base, reference, draws)
        # Each subgroup is calibrated against the placebo of the same subgroup.
        entry["bySize"] = {key: both([c for c in group if c["key"] == key], [c for c in base if c["key"] == key],
                                     reference, draws)
                           for key in sorted(data)}
        entry["bySpeedThird"] = by_thirds(group, base, "speed", reference, draws)
        entry["byGapThird"] = by_thirds(group, base, "gap", reference, draws)
        first_games, last_games = ([c for c in group if third[c["game"]] == t] for t in (0, THIRDS - 1))
        first_placebo, last_placebo = ([c for c in base if third[c["game"]] == t] for t in (0, THIRDS - 1))
        entry["firstThirdOfGames"] = both(first_games, first_placebo, reference, draws)
        entry["lastThirdOfGames"] = both(last_games, last_placebo, reference, draws)
        entry["lastMinusFirstThird"] = {
            "raw": change(first_games, last_games, None, reference, draws),
            "calibrated": change(first_games, last_games, (first_placebo, last_placebo), reference, draws)}
        result["classes"][cls] = entry
    errors = [c for c in clicks if c["cls"] in CLASSES]
    result["allErrors"] = both(errors, placebo[KIND_REVEAL] + placebo[KIND_FLAG], reference, draws)
    result["allErrors"]["approachCheck"] = approach_check(errors, placebo[KIND_REVEAL] + placebo[KIND_FLAG], reference, draws)
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("data_dir", type=pathlib.Path)
    parser.add_argument("out_json", type=pathlib.Path)
    args = parser.parse_args()
    result = analyze(args.data_dir)
    args.out_json.write_text(json.dumps(result, indent=1) + "\n")
    print(json.dumps({cls: {kind: {k: result["classes"][cls][kind].get(k) for k in ("slipShare", "slipShare95")}
                            for kind in ("raw", "calibrated")} for cls in CLASSES}))


if __name__ == "__main__":
    main()
