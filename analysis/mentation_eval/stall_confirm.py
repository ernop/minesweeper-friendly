"""Confirmation of the stall-fit next-move readout on games played after
its freeze (reference/live-stall-next-move-2026-12-15.md, which this
docstring summarizes; the spec governs).

reference/stall-next-move-2026-12-15.md found, on held-out games already
used, that 2 s into an interval with no press a model fit on stalled moves
with the cursor during the stall (M2) predicts the move played far better
than the next-move model as of the previous move (M0), and that the cursor
adds to a refit without it (M1). This tests both on new games.

- **Games:** traced Intermediate and Expert Standard games, won or lost,
  that ended at or after CUTOFF_MS; the endpoint is the first finish day
  (PST, turning at 04:00) by whose end there are GAMES_NEEDED of them over
  FINISH_DAYS_NEEDED finish days, and T is that day's end. Confirming
  games are those that ended before T and were replayed into move rows.
  Training games are every traced Standard game that ended before the
  earliest start of any confirming game. two_stage_confirm.py's checks
  bind the closed extract, steps, and features to each other and to the
  frozen code.
- **Stalled moves:** stall_next_move.py's eligible moves at T_MS: no press
  for more than 2 s after the previous move took effect, the page unfocused
  for under 1 s of those 2 s and the cursor off the board for under 1 s of
  them (each measured on its own), the move played one of at least two
  candidates. The cursor data is built here by the
  frozen build-stall-cursor.js from the extract's own traces bytes.
- **Models:** per size, the next-move model fit on the training games'
  scorable moves (evaluate.fit_logit); then stall_next_move.py's M0, M1,
  and M2 fit on the training games' stalled moves, never refitted.
- **Test:** the log-loss of the move played over every stalled move of the
  confirming games, both sizes pooled. Two contrasts, M2 minus M0 and M2
  minus M1, each with a two-sided 97.5% interval (Bonferroni over the
  two) from BOOTSTRAP resamples of finish days, seed SEED, drawn for M2
  minus M0 first. A contrast is confirmed only if its interval lies
  entirely below 0. If the stalled moves fall on fewer than
  MIN_SCORED_DAYS finish days, no interval is drawn and both contrasts
  are inconclusive.
- **Descriptive only:** M1 minus M0 (95%), each model's log-loss and
  top-1, M0's log-loss before its refit, uniform choice, per size, by time
  to the press, moves left out by reason, and M2's weights.
- Once only, from a private copy of the pinned bytes (run_from_snapshot),
  publishing one output file atomically; the committed snapshot is that
  file without "manifest".

Usage (from analysis/mentation_eval of the main checkout, with this file
from a detached worktree W of the commit that froze the spec, as the spec's
"Running it once" lists):
.venv/bin/python W/analysis/mentation_eval/stall_confirm.py data data/stall-confirm.json
"""
from __future__ import annotations

import argparse
import hashlib
import importlib
import json
import pathlib
import re
import subprocess
import sys
import tempfile
from datetime import datetime, timezone

HERE = pathlib.Path(__file__).resolve().parent
REPO = HERE.parent.parent
SPEC = REPO / "reference" / "live-stall-next-move-2026-12-15.md"
# Every file that decides the result: this script and the Python it imports,
# and the extract, steps, features, and stall-cursor code with every file
# they load.
PINNED = (
    "analysis/mentation_eval/stall_confirm.py",
    "analysis/mentation_eval/stall_next_move.py",
    "analysis/mentation_eval/two_stage_confirm.py",
    "analysis/mentation_eval/two_stage_jumps.py",
    "analysis/mentation_eval/jump_landing.py",
    "analysis/mentation_eval/optional_jumps.py",
    "analysis/mentation_eval/jump_area.py",
    "analysis/mentation_eval/loss_cue.py",
    "analysis/mentation_eval/state_terms.py",
    "analysis/mentation_eval/patterns.py",
    "analysis/mentation_eval/evaluate.py",
    "analysis/mentation_eval/extract_idb.py",
    "analysis/mentation_eval/build-steps.js",
    "analysis/mentation_eval/build-features.js",
    "analysis/mentation_eval/build-stall-cursor.js",
    "analysis/solve_time/build-stalls.js",
    "analysis/solve_time/build-stall-paths.js",
    "analysis/solve_time/build-boards.js",
    "analysis/solve_time/stalls.py",
    "analysis/solve_time/solve_time.py",
    "analysis/state_drift/drift.py",
    "reference/board-metric-calculators.js",
    "reference/board-structure-metrics.js",
    "next-move.js",
    "mind-map.js",
    "training-core.js",
    "coach.js",
    "guardian-angel.js",
    "solver.js",
    "rng.js",
    "zini.js",
    "board-shape.js",
)
SNAPSHOT_PREFIX = "stall-confirm-"


def check_frozen(spec_text: str, code: dict[str, bytes]) -> dict[str, str]:
    """The SHA-256 of each pinned file as the spec's "Frozen code" list
    gives it; raises unless the list names exactly PINNED and the bytes
    read for each file (code) match."""
    listed = dict(re.findall(r"^- `([^`]+)` `([0-9a-f]{64})`$", spec_text, flags=re.M))
    if set(listed) != set(PINNED):
        raise ValueError(f"{SPEC.name} pins {sorted(listed)}, not {sorted(PINNED)}")
    changed = [rel for rel, digest in listed.items() if hashlib.sha256(code[rel]).hexdigest() != digest]
    if changed:
        raise ValueError(f"pinned code differs from {SPEC.name}: {changed}; run from a worktree of the freeze commit")
    return listed


def run_from_snapshot() -> None:
    """Runs the confirmation (main) from a private copy of the pinned files
    written from the very bytes checked against the spec's pins, so no file
    changed on disk afterwards, and no module read before the check, takes
    part. Run as a script, this file imports none of the scoring code; its
    copy in the snapshot does, with the checkout's pinned code directories
    off sys.path, and every pinned module loaded must come from the copy.
    build-stall-cursor.js also runs from the copy."""
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("data_dir", type=pathlib.Path)
    parser.add_argument("out_json", type=pathlib.Path)
    args = parser.parse_args()
    code = {rel: (REPO / rel).read_bytes() for rel in PINNED}
    frozen = check_frozen(SPEC.read_text(), code)
    revision = subprocess.run(["git", "-C", str(REPO), "rev-parse", "HEAD"], capture_output=True, text=True,
                              check=True).stdout.strip()
    code_dirs = {(REPO / rel).parent for rel in PINNED}
    sys.path[:] = [entry for entry in sys.path if pathlib.Path(entry).resolve() not in code_dirs]
    with tempfile.TemporaryDirectory(prefix=SNAPSHOT_PREFIX) as tmp:
        root = pathlib.Path(tmp).resolve()
        for rel, raw in code.items():
            (root / rel).parent.mkdir(parents=True, exist_ok=True)
            (root / rel).write_bytes(raw)
        sys.path.insert(0, str(root / "analysis" / "mentation_eval"))
        snapshot = importlib.import_module("stall_confirm")
        modules = {pathlib.Path(rel).stem: root / rel for rel in PINNED if rel.endswith(".py")}
        elsewhere = sorted(name for name, path in modules.items() if name in sys.modules
                           and pathlib.Path(sys.modules[name].__file__).resolve() != path)
        if elsewhere:
            raise RuntimeError(f"pinned modules loaded from outside the checked snapshot: {elsewhere}")
        snapshot.main(args.data_dir.resolve(), args.out_json.resolve(), frozen, revision, root)


# Run as a script, nothing below runs here: the snapshot's copy runs it.
if __name__ == "__main__":
    run_from_snapshot()
    raise SystemExit(0)

import numpy as np  # noqa: E402

sys.path.insert(0, str(HERE))
import evaluate as ev  # noqa: E402
import optional_jumps as oj  # noqa: E402
import stall_next_move as sn  # noqa: E402
import two_stage_confirm as tsc  # noqa: E402

KEYS = sn.KEYS
STALL_CURSOR_CODE = "analysis/mentation_eval/build-stall-cursor.js"
CUTOFF_MS = int(datetime(2026, 12, 17, 8, tzinfo=timezone.utc).timestamp() * 1000)
GAMES_NEEDED = 800
FINISH_DAYS_NEEDED = 20
T_MS = sn.PRIMARY_MS
BOOTSTRAP = 2000
SEED = 20261220
CONTRASTS = (("M2", "M0"), ("M2", "M1"))
DESCRIPTIVE = ("M1", "M0")
INTERVAL_LEVEL = 1 - 0.05 / len(CONTRASTS)
DESCRIPTIVE_LEVEL = 0.95
# stall_next_move.MIN_DAYS: no interval over fewer scored finish days.
MIN_SCORED_DAYS = sn.MIN_DAYS
CONFIRMED, NOT_CONFIRMED, INCONCLUSIVE = "confirmed", "not confirmed", "inconclusive"


def candidates(traced: set[tuple[str, int]]) -> list[tuple[str, int]]:
    """The traced Intermediate and Expert Standard games that ended at or
    after CUTOFF_MS, by finish time."""
    return sorted((g for g in traced if g[0] in KEYS and g[1] >= CUTOFF_MS), key=lambda g: (g[1], g[0]))


def build_cursor(data_dir: pathlib.Path, extract: dict, root: pathlib.Path, work: pathlib.Path) -> None:
    """Runs the snapshot's build-stall-cursor.js on a private copy of the
    traces bytes, after checking them against the extract's hash, so the
    cursor data comes from those bytes and the frozen code; raises if the
    builder fails."""
    raw = (data_dir / "traces.jsonl.gz").read_bytes()
    if hashlib.sha256(raw).hexdigest() != extract["files"]["traces.jsonl.gz"]:
        raise ValueError("traces.jsonl.gz is not the file the extract wrote: extract again")
    (work / "traces.jsonl.gz").write_bytes(raw)
    subprocess.run(["node", str(root / STALL_CURSOR_CODE), str(work)], check=True)


def stalled(rows: ev.Rows, base: np.ndarray, cursor: dict[int, list], no_page_state: np.ndarray,
            train: np.ndarray, test: np.ndarray) -> tuple[dict, dict | None, dict]:
    """Training and confirming designs (stall_next_move.design at T_MS; the
    confirming one None when the size has no confirming stalled move) and
    the stalled moves left out, by reason and set. Raises if the size has
    no training stalled move, since its models cannot be fit."""
    sel, left = sn.eligible(rows, cursor, T_MS)
    train_sel, test_sel = sel[train[sel]], sel[test[sel]]
    if len(train_sel) == 0:
        raise ValueError(f"{rows.key}: no training stalled move, so its models cannot be fit")
    sn.check_chronology(rows, train_sel, test_sel, "confirmation")
    skipped = np.isin(rows.game, no_page_state)
    left = left | {"no page state": {"games": int(len(no_page_state)), "trainingMoves": int((skipped & train).sum()),
                                     "confirmingMoves": int((skipped & test).sum())}}
    test_d = sn.design(rows, base, test_sel, cursor, T_MS) if len(test_sel) else None
    return sn.design(rows, base, train_sel, cursor, T_MS), test_d, left


def score_size(train_d: dict, test_d: dict) -> dict:
    """Fit M0-M2 on the training design and score the confirming one: per
    model the log-loss and top-1 of each move, with M0's unrefit and the
    uniform-choice log-loss, and M2's weights."""
    weights = {m: sn.fit(train_d, sn.model_columns(m)) for m in sn.MODELS}
    out = {m: dict(zip(("nll", "top1"), sn.score(test_d, sn.model_columns(m), weights[m]))) for m in sn.MODELS}
    out["M0 before refit"] = {"nll": sn.score(test_d, sn.model_columns("M0"), np.ones(1))[0]}
    out["uniform"] = {"nll": np.log(np.diff(test_d["offsets"]).astype(np.float64))}
    out["weights"] = dict(zip(["next-move score", *sn.STALL_NAMES, *sn.CURSOR_NAMES], map(float, weights["M2"])))
    return out


def interval(days: np.ndarray, diff: np.ndarray, rng: np.random.Generator, level: float) -> dict:
    """Mean change per move with its finish-day interval (stalls.ratio_ci),
    without an interval over fewer than MIN_SCORED_DAYS days, and without a
    mean over no move."""
    out = {"moves": int(len(diff)), "days": int(len(np.unique(days)))}
    if len(diff):
        out["value"] = float(diff.mean())
    if out["days"] < MIN_SCORED_DAYS:
        return out
    return sn.sl.ratio_ci(days, diff, np.ones(len(diff)), rng, level) | out


def decision(c: dict) -> str:
    if "ci" not in c:
        return INCONCLUSIVE
    return CONFIRMED if c["ci"][1] < 0 else NOT_CONFIRMED


def contrasts(parts: dict[str, dict], rng: np.random.Generator) -> dict:
    """The two tested contrasts and the descriptive ones, pooled over the
    sizes in ``parts`` (those with a confirming stalled move; none leaves
    every contrast inconclusive)."""
    days = np.concatenate([np.array([], dtype=object), *(p["days"] for p in parts.values())])
    nll = {m: np.concatenate([np.zeros(0), *(p[m]["nll"] for p in parts.values())])
           for m in (*sn.MODELS, "M0 before refit", "uniform")}
    top1 = {m: np.concatenate([np.zeros(0), *(p[m]["top1"] for p in parts.values())]) for m in sn.MODELS}
    horizon = np.concatenate([np.zeros(0), *(p["horizonMs"] for p in parts.values())])
    out = {"moves": int(len(days)), "days": int(len(np.unique(days))),
           "nll": {m: float(v.mean()) for m, v in nll.items()} if len(days) else {},
           "top1": {m: float(100.0 * v.mean()) for m, v in top1.items()} if len(days) else {}, "contrasts": {}}
    for a, b in CONTRASTS:
        c = interval(days, nll[a] - nll[b], rng, INTERVAL_LEVEL)
        out["contrasts"][f"{a} - {b}"] = c | {"decision": decision(c)}
    a, b = DESCRIPTIVE
    out["descriptive"] = {f"{a} - {b}": interval(days, nll[a] - nll[b], rng, DESCRIPTIVE_LEVEL)}
    out["byHorizon"] = []
    for lo, hi in sn.HORIZON_BANDS_MS:
        sel = (horizon >= lo) & (horizon < hi)
        out["byHorizon"].append({"horizonMs": [lo, None if np.isinf(hi) else hi], "moves": int(sel.sum()),
                                 "days": int(len(np.unique(days[sel]))),
                                 "nll": {m: float(nll[m][sel].mean()) for m in sn.MODELS} if sel.any() else {},
                                 "top1": {m: float(100.0 * top1[m][sel].mean()) for m in sn.MODELS} if sel.any() else {}})
    return out


def main(data_dir: pathlib.Path, out_json: pathlib.Path, frozen: dict[str, str], revision: str,
         root: pathlib.Path) -> None:
    """The confirmation on data_dir, published to out_json; frozen is the
    spec's pins (already checked), revision the checkout's commit, and root
    the snapshot of the pinned bytes."""
    if out_json.exists():
        raise FileExistsError(f"{out_json} exists: the confirmation runs once")
    extract = json.loads((data_dir / "extract.json").read_text())

    # Only candidate games' finish times are read before the endpoint is set and the extract checked.
    traced = tsc.traced_standard(extract)
    cands = candidates(traced)
    end = tsc.endpoint([tsc.finish_day(e) for _, e in cands], GAMES_NEEDED, FINISH_DAYS_NEEDED)
    t_ms = tsc.end_time(end)
    tsc.check_closed(extract, t_ms)
    steps_games = json.loads((data_dir / "steps-games.json").read_text())
    games = tsc.check_steps_games(steps_games, traced)
    cohort = [g for g in cands if g[1] < t_ms]
    not_replayed: dict[str, int] = {}
    for g in cohort:
        if games[g]["status"] != "replayed":
            not_replayed[games[g]["status"]] = not_replayed.get(games[g]["status"], 0) + 1
    confirming = {g for g in cohort if games[g]["status"] == "replayed" and games[g]["rows"] > 0}
    no_rows = sum(games[g]["status"] == "replayed" and games[g]["rows"] == 0 for g in cohort)

    rows_by_key = ev.load(data_dir)
    tsc.check_bound(extract, steps_games, rows_by_key, frozen)
    tsc.check_rows(rows_by_key, steps_games, games)
    split = tsc.masks(rows_by_key, confirming)
    parts, per_size, left_out = {}, {}, {}
    with tempfile.TemporaryDirectory(prefix="stall-confirm-cursor-") as tmp:
        work = pathlib.Path(tmp)
        build_cursor(data_dir, extract, root, work)
        for key in KEYS:
            rows = rows_by_key[key]
            train, test = split[key]
            x, _, _, row_of = ev.logit_features(rows)
            w = ev.fit_logit(rows, x, row_of, train)
            # Chunked so the float32 matrix is never copied whole to float64.
            base = np.concatenate([x[a:a + sn.SCORE_CHUNK].astype(np.float64) @ w
                                   for a in range(0, len(x), sn.SCORE_CHUNK)])
            del x
            cursor, no_page_state = sn.load_cursor(work, rows)
            train_d, test_d, left_out[key] = stalled(rows, base, cursor, no_page_state, train, test)
            per_size[key] = {"trainingGames": int(len(np.unique(rows.game[train]))),
                             "trainingStalledMoves": int(len(train_d["target"])),
                             "confirmingGames": int(len(np.unique(rows.game[test]))),
                             "scoredGames": 0, "scoredMoves": 0, "days": 0}
            if test_d is None:
                continue
            part = score_size(train_d, test_d)
            part["days"] = np.array([tsc.finish_day(int(rows.game[i])) for i in test_d["rows"]], dtype=object)
            part["horizonMs"] = np.array([cursor[i][0] - T_MS for i in test_d["rows"]], dtype=np.float64)
            parts[key] = part
            per_size[key] |= {"scoredGames": int(len(np.unique(rows.game[test_d["rows"]]))),
                             "scoredMoves": int(len(test_d["target"])),
                             "days": int(len(np.unique(part["days"]))),
                             "nll": {m: float(part[m]["nll"].mean()) for m in (*sn.MODELS, "M0 before refit", "uniform")},
                             "top1": {m: float(100.0 * part[m]["top1"].mean()) for m in sn.MODELS},
                             "weightsM2": part["weights"]}
    result = contrasts(parts, np.random.default_rng(SEED))

    manifest = {"confirming": sorted([k, e] for k, e in confirming),
                "training": sorted([k, int(g)] for k in KEYS for g in np.unique(rows_by_key[k].game[split[k][0]]))}
    report = {"spec": "reference/live-stall-next-move-2026-12-15.md", "frozenCode": frozen, "revision": revision,
              "cutoff": datetime.fromtimestamp(CUTOFF_MS / 1000, timezone.utc).isoformat(),
              "gamesNeeded": GAMES_NEEDED, "finishDaysNeeded": FINISH_DAYS_NEEDED, "endpointFinishDay": end,
              "endTime": datetime.fromtimestamp(t_ms / 1000, timezone.utc).isoformat(),
              "candidateGamesBeforeT": len(cohort), "candidateFinishDays": len({tsc.finish_day(e) for _, e in cohort}),
              "notReplayed": not_replayed, "replayedWithoutRows": no_rows, "confirmingGames": len(confirming),
              "predictMs": T_MS, "bootstrap": BOOTSTRAP, "seed": SEED, "leftOut": left_out, "perSize": per_size} | result
    oj.publish(out_json, json.dumps(report | {"manifest": manifest}, indent=1) + "\n")
    for name, c in report["contrasts"].items():
        value = f"{c['value']:+.4f} nats/move" if "value" in c else "no stalled move"
        ci = f" [{c['ci'][0]:+.4f}, {c['ci'][1]:+.4f}] ({c['level']:.1%})" if "ci" in c else " (no interval)"
        print(f"{name}: {value}{ci}; {c['decision']}")
    print(f"{report['confirmingGames']} confirming games, {report['moves']} stalled moves over {report['days']} "
          f"finish days, through {end}")
