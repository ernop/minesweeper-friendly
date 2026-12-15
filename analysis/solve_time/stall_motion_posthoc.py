"""Follow-up to stall_motion.py, written after its single run to read two
of its results; every number here is descriptive (95% play-day intervals,
seed SEED, no multiplicity control), not a test fixed in advance.

- **P3 within each category.** Stalls fall mostly before area switches,
  and an area switch goes 3 or more squares from the previous move, where
  older work lies, so P3's pooled difference can come from the move's
  category alone. Here P3's rows are split by the move's category (area
  switch or local, from the move itself) and the difference is taken
  within each.
- **P3 with a young candidate on offer.** Stalls come most often when
  every counting candidate is old (stall_motion.py's stall rate by
  youngest age), and then the move played is old by necessity. Here P3 is
  taken only over moves that had a young counting candidate (age under
  LEFT_BEHIND_AGE) on offer, so a left-behind choice was a choice. It is
  taken pooled over sizes (per category and over both), and per size only
  over both categories: stalled moves with a young candidate on offer fall
  on few play days (6 of 60 for Intermediate area switches), too few for
  play-day resampling within a size and category.
- **How often an easy-position move ends on a counting move,** after a
  stall and with no stall, per category: the same rows as P3 without
  requiring the played move to be a counting candidate.
- **Cursor path over the search window,** per category: quartiles of the
  path length and the share under 1, 3, and 10 cells, which shows why
  almost no stall is motionless.

The rows are rebuilt with stall_motion.py's own rules, and the pooled P3
must equal the run's (counts and value) before anything is written.

Usage (from analysis/mentation_eval, after stall_motion.py):
  .venv/bin/python ../solve_time/stall_motion_posthoc.py data data/stall-motion.json data/stall-motion-posthoc.json
"""
from __future__ import annotations

import argparse
import json
import pathlib
import sys

import numpy as np

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent / "state_drift"))
import stall_motion as sm  # noqa: E402
import stalls as sl  # noqa: E402

SEED = 20261217
LEVEL = 0.95
PATH_MARKS_CELLS = (1.0, 3.0, 10.0)
P3_NAME = "P3 left-behind share, after an easy stall minus no stall"


def easy_moves(games: list[dict], cut_ms: int) -> dict[str, np.ndarray]:
    """Every move in an easy position (stall_motion.choice_rows's rule,
    without requiring a counting move played): play day, size, the move's
    category, whether a stall preceded it, whether it played a counting
    candidate, whether that candidate was left behind (False when no
    counting candidate was played), and whether a young counting candidate
    was on offer."""
    out = {"day": [], "key": [], "category": [], "stalled": [], "playedCounting": [], "leftBehind": [],
           "youngOnOffer": []}
    for g in games:
        width = sl.DIMS[g["key"]][0]
        stalls_of = {}
        for gap in g["gaps"]:
            if gap[sl.G_END] - gap[sl.G_START] > cut_ms and gap[sl.G_ROW_K] >= 1:
                stalls_of.setdefault(gap[sl.G_ROW_K], []).append(gap)
        for j, r in enumerate(g["rows"]):
            pos = sl.position(r, width)
            cat = sl.category(r[sl.R_UNFOCUSED], r[sl.R_OFF_BOARD], pos)
            if pos["easiest"] != sl.COUNTING or cat not in sm.EASY:
                continue
            held = stalls_of.get(r[sl.R_K], [])
            if any(sl.category(gap[sl.G_UNFOCUSED], gap[sl.G_OFF_BOARD], pos) not in sm.EASY for gap in held):
                continue
            age = sm.played_age(r, g["ages"][j])
            if pos["playedCounting"] != (age is not None):
                raise ValueError(f"{g['key']} {g['endedAt']}: a counting move without an age")
            out["day"].append(g["day"])
            out["key"].append(g["key"])
            out["category"].append(cat)
            out["stalled"].append(bool(held))
            out["playedCounting"].append(age is not None)
            out["leftBehind"].append(age is not None and age >= sm.LEFT_BEHIND_AGE)
            out["youngOnOffer"].append(min(sm.counting_ages(r, g["ages"][j])) < sm.LEFT_BEHIND_AGE)
    return {k: np.array(v, dtype=object if k in ("day", "key", "category") else bool) for k, v in out.items()}


def check_against_run(m: dict[str, np.ndarray], run: dict) -> None:
    """Raises unless the counting-move rows give the run's pooled P3."""
    p3 = run["primary"][P3_NAME]
    c = m["playedCounting"]
    stalled, rest = int((m["stalled"] & c).sum()), int((~m["stalled"] & c).sum())
    value = 100.0 * (m["leftBehind"][m["stalled"] & c].mean() - m["leftBehind"][~m["stalled"] & c].mean())
    if (stalled, rest) != (p3["inGroup"], p3["rest"]) or not np.isclose(value, p3["value"], rtol=0, atol=1e-9):
        raise ValueError(f"rebuilt P3 rows {stalled}/{rest} ({value}) differ from the run's "
                         f"{p3['inGroup']}/{p3['rest']} ({p3['value']})")


def by_category(m: dict[str, np.ndarray], rng: np.random.Generator, young_for: tuple[str, ...]) -> dict:
    """Per category and over both: P3's difference, the stalled share
    choosing a counting move, the young-on-offer share, and (for the
    categories in ``young_for``) P3 over moves with a young candidate on offer."""
    out = {}
    for cat in sm.EASY + ("both",):
        in_c = np.ones(len(m["day"]), dtype=bool) if cat == "both" else m["category"] == cat
        c = in_c & m["playedCounting"]
        young = c & m["youngOnOffer"]
        out[cat] = {
            "leftBehindAfterStallMinusNoStall": sm.share_difference(m["day"][c], m["stalled"][c], m["leftBehind"][c],
                                                                    rng, LEVEL),
            "youngOnOfferAfterStallMinusNoStall": sm.share_difference(m["day"][c], m["stalled"][c],
                                                                      m["youngOnOffer"][c], rng, LEVEL),
            "countingMoveAfterStallMinusNoStall": sm.share_difference(m["day"][in_c], m["stalled"][in_c],
                                                                      m["playedCounting"][in_c], rng, LEVEL)}
        if cat in young_for:
            out[cat]["leftBehindWithYoungOnOffer"] = sm.share_difference(
                m["day"][young], m["stalled"][young], m["leftBehind"][young], rng, LEVEL)
    return out


def path_summary(stalls: list[dict]) -> dict:
    out = {}
    for cat in sm.EASY:
        path = np.array([s["motion"]["path"] for s in stalls
                         if s["category"] == cat and not s["motion"]["layoutChanged"]], dtype=np.float64)
        out[cat] = {"stalls": int(len(path)),
                    "pathCellsQuartiles": [float(q) for q in np.percentile(path, [25, 50, 75])],
                    "shareUnder": {f"{mark:g}": float(100.0 * (path < mark).mean()) for mark in PATH_MARKS_CELLS}}
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("data_dir", type=pathlib.Path)
    parser.add_argument("run_json", type=pathlib.Path)
    parser.add_argument("out_json", type=pathlib.Path)
    args = parser.parse_args()
    run = json.loads(args.run_json.read_text())
    history = json.loads((args.data_dir / "history.json").read_text())
    games, _ = sm.load(args.data_dir, history)
    rng = np.random.default_rng(SEED)
    m = easy_moves(games, sl.PRIMARY_CUT_MS)
    check_against_run(m, run)
    stalls = sm.easy_stalls(games, sl.PRIMARY_CUT_MS)
    report = {"seed": SEED, "level": LEVEL, "pooled": by_category(m, rng, sm.EASY + ("both",)), "bySize": {},
              "path": {}}
    for key in sl.KEYS:
        mk = {k: v[m["key"] == key] for k, v in m.items()}
        report["bySize"][key] = by_category(mk, rng, ("both",))
        report["path"][key] = path_summary([s for s in stalls if s["key"] == key])
    args.out_json.write_text(json.dumps(report, indent=1) + "\n")
    for cat, r in report["pooled"].items():
        for name in ("leftBehindAfterStallMinusNoStall", "leftBehindWithYoungOnOffer", "countingMoveAfterStallMinusNoStall"):
            d = r[name]
            print(f"{cat} {name}: {d['shareInGroup']:.1f}% after a stall ({d['inGroup']}), "
                  f"{d['shareInRest']:.1f}% without; {d['value']:+.1f} [{d['ci'][0]:+.1f}, {d['ci'][1]:+.1f}]")


if __name__ == "__main__":
    main()
