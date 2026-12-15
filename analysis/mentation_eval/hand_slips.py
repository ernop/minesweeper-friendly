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
every possible C, is taken as a decision. The share ``r`` of correct clicks
of the same button, approached from the same side and distance (where the
previous move was), that land in that click's far region is the chance a
decision lands there. Over a class, decisions number ``n_far / sum(r)``, and
the *raw* slip share is ``1 - n_far / sum(r)``. Slips that reach the far
half count as decisions, so it errs low there.

**Placebo and calibration.** Correct clicks beside other candidates of their
button, with those as the neighbors, are scored the same way. They land
toward the square the player plays next: their raw share sits above zero
when the next move is on an adjacent candidate and near zero when it is
elsewhere. Decisions are assumed to do the same, so the *calibrated* share
scales each click's ``r`` by its placebo stratum's ratio of far landings to
``sum(r)``, the stratum being the button and whether the next move is on an
adjacent candidate (a click that ends its game, as every opened mine does,
takes its button's whole placebo). A slip from one candidate onto another
counts as a correct click there, so the calibrated share errs low too.
Intervals resample games (1,000 times; class and placebo games together;
offsets of correct clicks stay fixed).

**Checks beside the share,** each against the placebo of the same button:
reveals pressed on an adjacent candidate and released on G (the pointer left
C while the button was down; no landing model needed); whether the very next
move is on an adjacent candidate; after a wrong flag, whether the next move
takes it off; the pointer's speed at the press (cells/s over the 100 ms
before it); and the shares by speed and press-to-press gap thirds (placebo
in the same range), by board size, and over the first and last third of
games.

Usage: .venv/bin/python hand_slips.py DATA_DIR OUT_JSON
"""

from __future__ import annotations

import argparse
import json
import pathlib

import numpy as np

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
DIRECTIONS = tuple((dx, dy) for dy in (-1, 0, 1) for dx in (-1, 0, 1) if (dx, dy) != (0, 0))
THIRDS = 3
# Fewest correct clicks an approach stratum may hold to serve as a reference.
MIN_REFERENCE = 200
# The replay's aim-slip label (game/replay-model.js, Hypothesis A) fires when
# the click lands at least this far from the square's center, on either
# axis, toward an adjacent candidate of the click's button.
REPLAY_EDGE = 0.22


def approach_of(index: int, prev_index: int, width: int) -> tuple[int, int, int]:
    """Where the pointer came from: the side of the square the previous
    move's square lies on (signs of the column and row steps) and how far
    (0, 1, 2-3, or 4+ squares, Chebyshev)."""
    dx = index % width - prev_index % width
    dy = index // width - prev_index // width
    d = max(abs(dx), abs(dy))
    return (int(np.sign(dx)), int(np.sign(dy)), 0 if d == 0 else 1 if d == 1 else 2 if d <= 3 else 3)


def near_mask(offsets: np.ndarray, directions: frozenset[tuple[int, int]]) -> np.ndarray:
    """Which offsets (in-square, centered: [-0.5, 0.5)^2) lie within half a
    square of a neighbor in one of ``directions``: the half facing a side
    neighbor, the quarter at the corner of a diagonal one."""
    near = np.zeros(len(offsets), dtype=bool)
    for dx, dy in directions:
        hit = np.ones(len(offsets), dtype=bool)
        if dx != 0:
            hit &= offsets[:, 0] * dx > 0
        if dy != 0:
            hit &= offsets[:, 1] * dy > 0
        near |= hit
    return near


def replay_label_fires(offsets: np.ndarray, directions: frozenset[tuple[int, int]]) -> np.ndarray:
    """Whether the replay's aim-slip label fires for each offset: the step
    toward the edges it is within REPLAY_EDGE of names a candidate."""
    step = np.where(np.abs(offsets) >= REPLAY_EDGE, np.sign(offsets), 0).astype(int)
    fires = np.zeros(len(offsets), dtype=bool)
    for dx, dy in directions:
        fires |= (step[:, 0] == dx) & (step[:, 1] == dy)
    return fires


def slip_share(n_far: np.ndarray, r: np.ndarray) -> float:
    """1 - decisions / clicks, decisions = landings in the far region over the
    chance a decision lands there."""
    return float(1 - n_far.sum() / r.sum())


def bootstrap_share(games: np.ndarray, n_far: np.ndarray, r: np.ndarray,
                    rng: np.random.Generator) -> tuple[float, float]:
    ids, inverse = np.unique(games, return_inverse=True)
    far_by_game = np.bincount(inverse, weights=n_far, minlength=len(ids))
    r_by_game = np.bincount(inverse, weights=r, minlength=len(ids))
    draws = rng.integers(0, len(ids), size=(BOOTSTRAP, len(ids)))
    shares = 1 - far_by_game[draws].sum(axis=1) / r_by_game[draws].sum(axis=1)
    lo, hi = np.percentile(shares, [2.5, 97.5])
    return float(lo), float(hi)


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
    """Error clicks and placebo clicks with their landing offsets, neighbor
    directions, and context; and every correct click's offset by button and
    approach."""
    clicks = []
    reference: dict[int, dict[tuple, list]] = {KIND_REVEAL: {}, KIND_FLAG: {}}
    for key, rows in data.items():
        width = ev.WIDTHS[key]
        n = len(rows.k)
        landing = rows.action_xy
        offset = landing - np.floor(landing) - 0.5
        press = np.where(rows.kind[:, None] == KIND_FLAG, rows.action_xy, rows.press_xy)
        speed = np.hypot(*(press - rows.cursor[:, LEAD_100, :2]).T) / LEAD_S
        for i in range(n):
            s, e = rows.offsets[i], rows.offsets[i + 1]
            c_index = rows.c_index[s:e]
            c_kind = rows.c_kind[s:e]
            kind = int(rows.kind[i])
            index = int(rows.index[i])
            target = int(rows.target[i])
            approach = approach_of(index, int(rows.prev_index[i]), width)
            safe = set(c_index[c_kind == KIND_REVEAL].tolist())
            mines = set(c_index[c_kind == KIND_FLAG].tolist())
            left = safe | set(c_index[c_kind == KIND_CHORD].tolist())
            if target >= 0:
                if kind in reference:
                    reference[kind].setdefault(approach, []).append(offset[i])
                    aims = (left if kind == KIND_REVEAL else mines) - {index}
                    neighbors = directions_to(index, sorted(aims), width)
                    if neighbors:
                        clicks.append(dict(cls="placebo-" + ("reveal" if kind == KIND_REVEAL else "flag"), button=kind,
                                           key=key, game=int(rows.game[i]), row=i, offset=offset[i], approach=approach,
                                           directions=neighbors, speed=float(speed[i]), gap=float(rows.gap[i]),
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
            neighbors = directions_to(index, sorted(aims), width)
            pressed_on = pressed_on_of(rows, i, kind, index, aims, width)
            next_neighbor = next_on_neighbor(rows, i, n, kind, index, aims, width)
            next_unflag = None
            if kind == KIND_FLAG and next_neighbor is not None:
                next_unflag = int(rows.kind[i + 1]) == KIND_UNFLAG and int(rows.index[i + 1]) == index
            clicks.append(dict(cls=cls, button=kind, key=key, game=int(rows.game[i]), row=i, offset=offset[i],
                               approach=approach, directions=neighbors, speed=float(speed[i]), gap=float(rows.gap[i]),
                               pressed_on=pressed_on, next_neighbor=next_neighbor, next_unflag=next_unflag))
    return {"clicks": clicks,
            "reference": {k: {a: np.array(v) for a, v in by.items()} for k, by in reference.items()}}


def far_chances(clicks: list[dict], reference: dict[int, dict[tuple, np.ndarray]]) -> None:
    """Sets each click's ``far`` (landed in its far region) and ``r`` (the share
    of correct clicks of its button, approached the same way, that land in
    that region: a pointer arriving from a neighbor's side tends to stop on
    that side); and ``fires`` (the replay's aim-slip label fires) with ``f``,
    the share of those correct clicks it would fire for."""
    cache: dict[tuple, tuple[float, float]] = {}
    for c in clicks:
        k = (c["button"], c["approach"], c["directions"])
        if k not in cache:
            ref = reference[c["button"]].get(c["approach"])
            if ref is None or len(ref) < MIN_REFERENCE:
                raise ValueError(f"approach {c['approach']} has {0 if ref is None else len(ref)} reference clicks"
                                 f" for button {c['button']}, fewer than {MIN_REFERENCE}")
            cache[k] = (float(1 - near_mask(ref, c["directions"]).mean()),
                        float(replay_label_fires(ref, c["directions"]).mean()))
        c["r"], c["f"] = cache[k]
        c["far"] = not bool(near_mask(c["offset"][None, :], c["directions"])[0])
        c["fires"] = bool(replay_label_fires(c["offset"][None, :], c["directions"])[0])


def calibration_stratum(c: dict) -> tuple:
    """The placebo clicks a click is calibrated against: the same button and
    the same next move (an adjacent candidate, or elsewhere). A click that
    ended its game has no next move and takes its button's whole placebo."""
    return (c["button"], "any" if c["next_neighbor"] is None else c["next_neighbor"])


def in_stratum(c: dict, stratum: tuple) -> bool:
    button, following = stratum
    return c["button"] == button and (following == "any" or c["next_neighbor"] == following)


def game_draws(n_games: int, rng: np.random.Generator) -> np.ndarray:
    """BOOTSTRAP resamplings of n_games games, as copies drawn per game."""
    return rng.multinomial(n_games, np.full(n_games, 1 / n_games), size=BOOTSTRAP).astype(float)


def interval(values: np.ndarray) -> list[float]:
    lo, hi = np.percentile(values, [2.5, 97.5])
    return [round(float(lo), 4), round(float(hi), 4)]


def raw_summary(group: list[dict], rng: np.random.Generator) -> dict:
    """The slip share against every correct click of the button: 1 -
    (landings in the far region) / (sum of each click's chance r to land
    there as a decision). It is the r-weighted mean of the clicks' slip
    chances, so clicks with little far region weigh little."""
    out = {"clicks": len(group), "games": len({c["game"] for c in group})}
    if not group:
        return out
    far = np.array([c["far"] for c in group], dtype=float)
    r = np.array([c["r"] for c in group])
    out["landedFar"] = int(far.sum())
    out["farChanceSum"] = round(float(r.sum()), 2)
    out["slipShare"] = round(slip_share(far, r), 4)
    out["slipShare95"] = [round(v, 4) for v in bootstrap_share(np.array([c["game"] for c in group]), far, r, rng)]
    return out


def calibrated_share(group: list[dict], placebo: list[dict], rng: np.random.Generator, label: bool = False) -> dict:
    """The slip share with each click's r scaled by how often its placebo
    stratum lands in the far region against its own r. Correct clicks beside
    candidates land toward the square played next, and decisions are assumed
    to do the same; a slip onto a correct square counts as a decision in the
    placebo, so this share errs low. Class and placebo games are resampled
    together.

    With ``label``, how right the replay's aim-slip label is on the class: decisions
    fire it at their f scaled the same way by the placebo, so of the clicks
    it fires for, ``1 - (1 - share) * sum(f scaled) / fired`` are slips
    (precision), and of the slips, ``(fired - decisions firing) / (share *
    clicks)`` get it (recall), taking slips and decisions alike in where
    their squares sit."""
    strata = sorted({calibration_stratum(c) for c in group}, key=repr)
    games = sorted({c["game"] for c in group} | {c["game"] for c in placebo})
    position = {g: i for i, g in enumerate(games)}

    fields = ("far", "r", "fires", "f")

    def table(clicks: list[dict], member) -> np.ndarray:
        out = np.zeros((len(fields), len(games), len(strata)))
        for c in clicks:
            for j, stratum in enumerate(strata):
                if member(c, stratum):
                    for i, field in enumerate(fields):
                        out[i, position[c["game"]], j] += c[field]
        return out

    clicks_in = table(group, lambda c, stratum: calibration_stratum(c) == stratum)
    placebo_in = table(placebo, in_stratum)
    if (placebo_in[1].sum(axis=0) == 0).any() or (placebo_in[3].sum(axis=0) == 0).any():
        raise ValueError(f"a calibration stratum has no placebo clicks: {strata}")

    clicks_per_game = np.bincount([position[c["game"]] for c in group], minlength=len(games)).astype(float)

    def share_of(weights: np.ndarray) -> np.ndarray:
        far, r = weights @ clicks_in[0], weights @ clicks_in[1]
        return 1 - far.sum(axis=-1) / (r * ((weights @ placebo_in[0]) / (weights @ placebo_in[1]))).sum(axis=-1)

    def label_of(weights: np.ndarray, share: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        fired = (weights @ clicks_in[2]).sum(axis=-1)
        scaled = (weights @ clicks_in[3]) * ((weights @ placebo_in[2]) / (weights @ placebo_in[3]))
        decisions_firing = (1 - share) * scaled.sum(axis=-1)
        return 1 - decisions_firing / fired, (fired - decisions_firing) / (share * (weights @ clicks_per_game))

    draws = game_draws(len(games), rng)
    share, drawn = share_of(np.ones(len(games))), share_of(draws)
    names = [f"{'reveal' if b == KIND_REVEAL else 'flag'}/next-{following}" for b, following in strata]
    out = {"calibratedSlipShare": round(float(share), 4), "calibratedSlipShare95": interval(drawn),
           "placeboFarRatio": dict(zip(names, np.round(placebo_in[0].sum(axis=0) / placebo_in[1].sum(axis=0), 4).tolist())),
           "replayLabelFires": int(sum(c["fires"] for c in group))}
    # Precision and recall of the label are defined only where slips are
    # clearly present: with no slips, every firing is a decision.
    if label and out["calibratedSlipShare95"][0] > 0 and out["replayLabelFires"] > 0:
        precision, recall = label_of(np.ones(len(games)), share)
        drawn_precision, drawn_recall = label_of(draws, drawn)
        if not (np.isfinite(drawn_precision).all() and np.isfinite(drawn_recall).all()):
            raise ValueError(f"a resample of {len(group)} clicks leaves the label undefined")
        out.update({"replayLabelPrecision": round(float(precision), 4), "replayLabelPrecision95": interval(drawn_precision),
                    "replayLabelRecall": round(float(recall), 4), "replayLabelRecall95": interval(drawn_recall)})
    return out


def summarize(group: list[dict], placebo: list[dict], rng: np.random.Generator, label: bool = False) -> dict:
    """Both shares; with ``label``, also how right the replay's aim-slip label
    is (whole classes only: a small group's resamples can leave it undefined)."""
    out = raw_summary(group, rng)
    if group:
        out.update(calibrated_share(group, placebo, rng, label))
    return out


def excess_rate(group: list[dict], placebo: list[dict], hit, eligible, rng: np.random.Generator) -> dict:
    """A rate over a class's eligible clicks, the same rate over the placebo's,
    and the class's excess, with class and placebo games resampled together."""
    group = [c for c in group if eligible(c)]
    placebo = [c for c in placebo if eligible(c)]
    games = sorted({c["game"] for c in group} | {c["game"] for c in placebo})
    position = {g: i for i, g in enumerate(games)}
    counts = np.zeros((len(games), 4))
    for column, clicks in ((0, group), (2, placebo)):
        for c in clicks:
            counts[position[c["game"]], column] += float(hit(c))
            counts[position[c["game"]], column + 1] += 1
    drawn = game_draws(len(games), rng) @ counts
    rate = counts[:, 0].sum() / counts[:, 1].sum()
    base = counts[:, 2].sum() / counts[:, 3].sum()
    return {"clicks": len(group), "rate": round(float(rate), 4), "rate95": interval(drawn[:, 0] / drawn[:, 1]),
            "placeboRate": round(float(base), 4), "excess": round(float(rate - base), 4),
            "excess95": interval(drawn[:, 0] / drawn[:, 1] - drawn[:, 2] / drawn[:, 3])}


def describe(group: list[dict], placebo: list[dict], rng: np.random.Generator) -> dict:
    out = summarize(group, placebo, rng, label=True)
    speed = np.array([c["speed"] for c in group])
    gap = np.array([c["gap"] for c in group])
    out["medianSpeedCellsPerS"] = round(float(np.nanmedian(speed)), 2)
    out["medianGapMs"] = round(float(np.nanmedian(gap)), 1)
    out["placeboMedianSpeedCellsPerS"] = round(float(np.nanmedian([c["speed"] for c in placebo])), 2)
    # Opening a mine ends the game, so that class has no next moves.
    if any(c["next_neighbor"] is not None for c in group):
        out["nextMoveOnNeighbor"] = excess_rate(group, placebo, lambda c: c["next_neighbor"],
                                                lambda c: c["next_neighbor"] is not None, rng)
    if group[0]["button"] == KIND_REVEAL:
        out["pressedOnNeighbor"] = excess_rate(group, placebo, lambda c: c["pressed_on"] == "candidate",
                                               lambda c: True, rng)
    else:
        took_off = [c["next_unflag"] for c in group if c["next_unflag"] is not None]
        out["nextMoveTakesFlagOff"] = round(float(np.mean(took_off)), 4)
    return out


def by_thirds(group: list[dict], placebo: list[dict], field: str, rng: np.random.Generator) -> list[dict]:
    """The class's shares over thirds of one field, each calibrated against
    the placebo clicks in the same range."""
    values = np.array([c[field] for c in group])
    cuts = np.quantile(values[np.isfinite(values)], [1 / 3, 2 / 3])
    out = []
    for t in range(THIRDS):
        lo = -np.inf if t == 0 else cuts[t - 1]
        hi = np.inf if t == THIRDS - 1 else cuts[t]
        inside = [c for c in group if lo <= c[field] < hi]
        inside_placebo = [c for c in placebo if lo <= c[field] < hi]
        out.append({"from": None if t == 0 else round(float(lo), 2), "to": None if t == THIRDS - 1 else round(float(hi), 2),
                    **summarize(inside, inside_placebo, rng)})
    return out


def placebo_summary(placebo: list[dict], rng: np.random.Generator) -> dict:
    out = raw_summary(placebo, rng)
    out["byNextMove"] = {"neighbor": raw_summary([c for c in placebo if c["next_neighbor"] is True], rng),
                         "elsewhere": raw_summary([c for c in placebo if c["next_neighbor"] is False], rng),
                         "gameEnded": len([c for c in placebo if c["next_neighbor"] is None])}
    return out


def analyze(data_dir: pathlib.Path) -> dict:
    data = ev.load(data_dir)
    rng = np.random.default_rng(SEED)
    got = collect(data)
    clicks, reference = got["clicks"], got["reference"]
    far_chances(clicks, reference)
    all_games = sorted({int(g) for rows in data.values() for g in np.unique(rows.game)})
    third = {g: min(THIRDS - 1, i * THIRDS // len(all_games)) for i, g in enumerate(all_games)}
    first = next(iter(data.values()))
    placebo = {KIND_REVEAL: [c for c in clicks if c["cls"] == "placebo-reveal"],
               KIND_FLAG: [c for c in clicks if c["cls"] == "placebo-flag"]}
    result = {
        "source": {"stepsSha256": first.steps_sha256, "historySha256": first.history_sha256,
                   "games": len(all_games), "keys": sorted(data)},
        "referenceClicks": {name: int(sum(len(v) for v in reference[k].values()))
                            for name, k in (("reveal", KIND_REVEAL), ("flag", KIND_FLAG))},
        "smallestApproachStratum": {name: int(min(len(v) for v in reference[k].values()))
                                    for name, k in (("reveal", KIND_REVEAL), ("flag", KIND_FLAG))},
        "referenceSpread": {name: [round(float(v), 4) for v in np.concatenate(list(reference[k].values())).std(axis=0)]
                            for name, k in (("reveal", KIND_REVEAL), ("flag", KIND_FLAG))},
        "placebo": {name: placebo_summary(placebo[k], rng)
                    for name, k in (("placebo-reveal", KIND_REVEAL), ("placebo-flag", KIND_FLAG))},
        "classes": {},
    }
    for cls in CLASSES:
        group = [c for c in clicks if c["cls"] == cls]
        base = placebo[CLASS_BUTTON[cls]]
        entry = describe(group, base, rng)
        entry["bySize"] = {key: summarize([c for c in group if c["key"] == key], [c for c in base if c["key"] == key], rng)
                           for key in sorted(data)}
        entry["bySpeedThird"] = by_thirds(group, base, "speed", rng)
        entry["byGapThird"] = by_thirds(group, base, "gap", rng)
        for name, t in (("firstThirdOfGames", 0), ("lastThirdOfGames", THIRDS - 1)):
            entry[name] = summarize([c for c in group if third[c["game"]] == t],
                                    [c for c in base if third[c["game"]] == t], rng)
        result["classes"][cls] = entry
    # The label's accuracy assumes one slip share over the group, so it is
    # given per class, not over the pooled errors.
    result["allErrors"] = summarize([c for c in clicks if c["cls"] in CLASSES], placebo[KIND_REVEAL] + placebo[KIND_FLAG], rng)
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("data_dir", type=pathlib.Path)
    parser.add_argument("out_json", type=pathlib.Path)
    args = parser.parse_args()
    result = analyze(args.data_dir)
    args.out_json.write_text(json.dumps(result, indent=1) + "\n")
    print(json.dumps({cls: {k: result["classes"][cls].get(k) for k in
                            ("clicks", "slipShare", "slipShare95", "calibratedSlipShare", "calibratedSlipShare95")}
                      for cls in CLASSES}))


if __name__ == "__main__":
    main()
