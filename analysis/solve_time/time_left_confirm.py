"""The confirming test frozen in reference/live-time-left-confirm-2026-12-24.md:
on traced Standard wins that ended at or after confirmation_count.CUTOFF_MS,
does adding the covered-board features (time_left's "remaining" group) to
pace+form+board lower the MAE of the time left?

- Candidate wins, per size: Standard wins that ended at or after the cutoff
  and whose trace the extract's own inventory (extract.json) lists.
- Endpoint: the first finish day D (drift.play_day_at at the fixed
  ENDPOINT_UTC_OFFSET_MIN) by whose end there are at least
  EXPERT_WINS_NEEDED candidate Expert wins; T is the end of D, so no later
  win moves it. Each size's confirming wins are its candidate wins that
  ended before T.
- Inputs end before T: recent form uses only records that ended before T
  (and, in time_left, before each game's start). The extract must be
  closed: taken after T, in one read transaction, nothing skipped as
  pending, by the pinned extractor, its files matching the SHA-256 it
  recorded. The script then builds solve-boards.jsonl and
  solve-progress.jsonl itself with the pinned builders, and each must hold
  every traced Standard win of the inventory once. All this is checked
  before any checkpoint is computed.
- Training wins, per size: wins of that size that ended before the
  earliest start of any of its confirming wins.
- Models: pace+form+board and pace+form+board+remaining on log time left
  at time_left.key_checkpoints, each fitted once with time_left.fit_grouped
  on the training wins and never refitted on confirming wins.
- Score, per size: MAE over every checkpoint of the confirming wins; the
  change is with-remaining minus without, with a paired 95% interval from
  2,000 resamples of confirming wins (seed SEED), as the study's intervals
  were. Tested on TESTED (Intermediate and Expert, where the study's
  interval lay below 0): each is confirmed only if its interval's upper end
  is below 0. Beginner and the per-checkpoint changes are reported, not
  tested; so is an interval from resampling finish days.
- Once only: the code (this script, what it imports, the extractor, and
  every module the builders load) must match the SHA-256 list in the
  spec's "Frozen code" section before and after the run; the one output
  file (result, revision, and the scored
  wins' finish times under "manifest") is published atomically and never
  overwritten. The committed snapshot is that file without "manifest".

Usage (from analysis/mentation_eval):
  .venv/bin/python ../solve_time/time_left_confirm.py data data/time-left-confirm.json
"""
from __future__ import annotations

import argparse
import hashlib
import json
import pathlib
import re
import subprocess
import sys
from datetime import datetime, timezone

import numpy as np

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent / "state_drift"))
import confirmation_count as cc  # noqa: E402
import session_pace_confirm as spc  # noqa: E402
import solve_time as st  # noqa: E402
import time_left as tl  # noqa: E402

REPO = HERE.parent.parent
SPEC = REPO / "reference" / "live-time-left-confirm-2026-12-24.md"
PINNED = ("analysis/solve_time/time_left_confirm.py", "analysis/solve_time/time_left.py",
          "analysis/solve_time/solve_time.py", "analysis/solve_time/confirmation_count.py",
          "analysis/state_drift/session_pace_confirm.py", "analysis/state_drift/session_pace.py",
          "analysis/state_drift/drift.py", "analysis/mentation_eval/extract_idb.py",
          # The builders of the derived files and every module they load.
          "analysis/solve_time/build-progress.js", "analysis/solve_time/build-boards.js",
          "analysis/mentation_eval/build-steps.js", "endgame.js", "next-move.js", "guardian-angel.js",
          "training-core.js", "coach.js", "mind-map.js", "solver.js", "rng.js", "board-shape.js", "zini.js",
          "reference/board-metric-calculators.js", "reference/board-structure-metrics.js")
EXTRACTOR = "analysis/mentation_eval/extract_idb.py"
EXTRACT_FILES = ("history.json", "traces.jsonl.gz", "play-spans.json")
BUILDERS = ("analysis/solve_time/build-boards.js", "analysis/solve_time/build-progress.js")
BASE, WITH = "pace+form+board", "pace+form+board+remaining"
TESTED = (cc.INTERMEDIATE, cc.EXPERT)
SEED = 20261224


def traced_wins(extract: dict) -> set[tuple[str, int]]:
    """(mode, endedAt) of the extract's traced Standard wins."""
    return {(mode, ended) for mode, ended, outcome in extract["traces"] if mode in st.KEYS and outcome == "win"}


def check_derived(name: str, rows: list[dict], traced: set[tuple[str, int]]) -> None:
    """Raises unless a derived file holds every traced Standard win of the extract once, and no other."""
    ids = [(row["key"], row["endedAt"]) for row in rows if row["key"] in st.KEYS]
    have = set(ids)
    if len(ids) != len(have):
        raise ValueError(f"{name} holds {len(ids) - len(have)} duplicate rows")
    if have != traced:
        raise ValueError(f"{name} holds {len(have - traced)} wins the extract does not trace and lacks "
                         f"{len(traced - have)} it does: rebuild it from this extract")


def check_extract_files(extract: dict, data_dir: pathlib.Path, extractor_sha: str) -> None:
    """Raises unless the pinned extractor wrote the extract and each of its
    files still has the SHA-256 recorded as it was written."""
    if extract["code"] != {EXTRACTOR: extractor_sha}:
        raise ValueError(f"the extract was written by {extract['code']}, not the pinned {EXTRACTOR}")
    for name in EXTRACT_FILES:
        if hashlib.sha256((data_dir / name).read_bytes()).hexdigest() != extract["files"][name]:
            raise ValueError(f"{name} differs from the extract that wrote it: extract again")


def split(started: np.ndarray, ended: np.ndarray, cutoff_ms: int, key: str) -> tuple[np.ndarray, np.ndarray]:
    """Per game: training wins (ended before the earliest confirming start,
    so none overlaps a confirming win) and confirming wins (ended at or
    after the cutoff)."""
    confirming = ended >= cutoff_ms
    if not confirming.any():
        raise ValueError(f"{key}: no confirming win")
    return ended < started[confirming].min(), confirming


def is_confirmed(change: dict) -> bool:
    return bool(change["ci95"][1] < 0)


def paired_change(base: np.ndarray, with_: np.ndarray, unit: np.ndarray, draws: np.ndarray) -> dict:
    """With minus base MAE over rows, and its 95% interval over resamples
    ``draws`` (indices into np.unique(unit)) of the units rows belong to."""
    units, pos = np.unique(unit, return_inverse=True)
    n = np.bincount(pos, minlength=len(units)).astype(float)
    diff = np.bincount(pos, weights=with_ - base, minlength=len(units))
    boot = diff[draws].sum(1) / n[draws].sum(1)
    return {"maeChangeMs": float((with_ - base).mean()),
            "ci95": [float(np.percentile(boot, 2.5)), float(np.percentile(boot, 97.5))]}


def confirm(c: tl.Checkpoints, day: np.ndarray, cutoff_ms: int, key: str, rng: np.random.Generator) -> dict:
    """``day`` is the finish day per game of ``c``."""
    training, confirming = split(c.started, c.ended, cutoff_ms, key)
    tr, te = training[c.game_of], confirming[c.game_of]
    # fit_grouped's inner folds split the training games that have
    # checkpoint rows (a win can have none), so check exactly those games.
    st.check_chronological(c.started, c.ended, [(np.unique(c.game_of[tr]), np.unique(c.game_of[te]))],
                           f"{key} time left confirmation")
    y = np.log(c.left)
    errors, alpha = {}, {}
    for name in (BASE, WITH):
        x = np.column_stack([c.groups[g] for g in tl.GROUPS[name]])
        model = tl.fit_grouped(x[tr], y[tr], c.game_of[tr])
        errors[name] = np.abs(np.exp(tl.predict(model, x[tr], x[te])) - c.left[te])
        alpha[name] = model["alpha"]
    game, f = c.game_of[te], c.f[te]
    games = np.unique(game)
    game_draws = rng.integers(0, len(games), size=(st.BOOTSTRAP, len(games)))
    scopes = {"all": np.ones(len(game), bool), **{f"{p:.2f}": np.isclose(f, p) for p in tl.REPORT_AT}}
    by_scope = {}
    for scope, mask in scopes.items():
        scope_games = np.unique(game[mask])
        draws = game_draws if scope == "all" else rng.integers(0, len(scope_games), size=(st.BOOTSTRAP, len(scope_games)))
        by_scope[scope] = {"checkpoints": int(mask.sum()),
                           "maeMs": {name: float(errors[name][mask].mean()) for name in (BASE, WITH)}} \
            | paired_change(errors[BASE][mask], errors[WITH][mask], game[mask], draws)
    row_day = day[game]
    n_days = len(np.unique(row_day))
    day_change = paired_change(errors[BASE], errors[WITH], row_day,
                               rng.integers(0, n_days, size=(st.BOOTSTRAP, n_days)))
    change = by_scope["all"]
    result = {"trainingWins": int(training.sum()), "confirmingWins": int(confirming.sum()),
              "confirmingCheckpoints": int(te.sum()), "confirmingFinishDays": n_days, "alpha": alpha,
              "maeMs": change["maeMs"], "change": {"maeChangeMs": change["maeChangeMs"], "ci95": change["ci95"]},
              "changeShareOfBase": change["maeChangeMs"] / change["maeMs"][BASE],
              "byCheckpoint": {k: v for k, v in by_scope.items() if k != "all"},
              "finishDayResampledCi95": day_change["ci95"], "tested": key in TESTED}
    if result["tested"]:
        result["confirmed"] = is_confirmed(result["change"])
    return result | {"trainingEndedAt": [int(e) for e in c.ended[training]],
                     "confirmingEndedAt": [int(e) for e in c.ended[confirming]]}


def file_sha256(rel: str) -> str:
    return hashlib.sha256((REPO / rel).read_bytes()).hexdigest()


def check_frozen(spec_text: str) -> dict[str, str]:
    """The SHA-256 of each pinned file as the spec's "Frozen code" list
    gives it; raises unless the list names exactly PINNED and every file on
    disk matches."""
    listed = dict(re.findall(r"^- `([^`]+)` `([0-9a-f]{64})`$", spec_text, flags=re.M))
    if set(listed) != set(PINNED):
        raise ValueError(f"{SPEC.name} pins {sorted(listed)}, not {sorted(PINNED)}")
    changed = [rel for rel, digest in listed.items() if file_sha256(rel) != digest]
    if changed:
        raise ValueError(f"pinned code differs from {SPEC.name}: {changed}")
    return listed


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("data_dir", type=pathlib.Path)
    parser.add_argument("out_json", type=pathlib.Path)
    args = parser.parse_args()
    frozen = check_frozen(SPEC.read_text())
    if args.out_json.exists():
        raise FileExistsError(f"{args.out_json} exists: the confirmation runs once")
    extract = json.loads((args.data_dir / "extract.json").read_text())
    check_extract_files(extract, args.data_dir, frozen[EXTRACTOR])
    history = json.loads((args.data_dir / "history.json").read_text())

    # Only candidate wins' finish times are read before the endpoint is set and the extract checked.
    traced = traced_wins(extract)
    candidates = {key: [r for r in history[key] if r["outcome"] == "win" and r["endedAt"] >= cc.CUTOFF_MS
                        and (key, r["endedAt"]) in traced] for key in st.KEYS}
    end = spc.endpoint([spc.finish_day(r["endedAt"]) for r in candidates[cc.EXPERT]], cc.EXPERT_WINS_NEEDED, 1)
    t_ms = spc.end_time(end)
    spc.check_closed(extract, t_ms)
    for builder in BUILDERS:
        subprocess.run(["node", str(REPO / builder), str(args.data_dir)], check=True)
    progress_all = [json.loads(line) for line in (args.data_dir / "solve-progress.jsonl").read_text().splitlines()]
    boards_all = [json.loads(line) for line in (args.data_dir / "solve-boards.jsonl").read_text().splitlines()]
    check_derived("solve-progress.jsonl", progress_all, traced)
    check_derived("solve-boards.jsonl", boards_all, traced)
    boards = {b["endedAt"]: b for b in boards_all}
    if len(boards) != len(boards_all):
        raise ValueError("solve-boards.jsonl holds two boards with one endedAt")

    rng = np.random.default_rng(SEED)
    sizes, manifest = {}, {}
    for key in st.KEYS:
        wins = [r for r in history[key] if r["outcome"] == "win" and r["endedAt"] < t_ms]
        kept = {r["endedAt"] for r in wins}
        progress = [g for g in progress_all if g["key"] == key and g["endedAt"] in kept]
        c = tl.key_checkpoints(progress, boards, wins)
        day = np.array([spc.finish_day(int(e)) for e in c.ended])
        result = confirm(c, day, cc.CUTOFF_MS, key, rng)
        cohort = sum(r["endedAt"] < t_ms for r in candidates[key])
        if result["confirmingWins"] != cohort:
            raise ValueError(f"{key}: {result['confirmingWins']} wins scored, but {cohort} candidate wins ended before T")
        manifest[key] = {"training": result.pop("trainingEndedAt"), "confirming": result.pop("confirmingEndedAt")}
        sizes[key] = result
    if sizes[cc.EXPERT]["confirmingWins"] < cc.EXPERT_WINS_NEEDED:
        raise ValueError(f"{sizes[cc.EXPERT]['confirmingWins']} Expert wins scored; the spec needs {cc.EXPERT_WINS_NEEDED}")

    if check_frozen(SPEC.read_text()) != frozen:
        raise ValueError("the spec's pins changed during the run")
    revision = subprocess.run(["git", "-C", str(REPO), "rev-parse", "HEAD"], capture_output=True, text=True,
                              check=True).stdout.strip()
    report = {"spec": "reference/live-time-left-confirm-2026-12-24.md", "frozenCode": frozen, "revision": revision,
              "cutoff": datetime.fromtimestamp(cc.CUTOFF_MS / 1000, timezone.utc).isoformat(),
              "expertWinsNeeded": cc.EXPERT_WINS_NEEDED, "endpointFinishDay": end,
              "endTime": datetime.fromtimestamp(t_ms / 1000, timezone.utc).isoformat(),
              "models": [BASE, WITH], "bootstrap": st.BOOTSTRAP, "seed": SEED, "sizes": sizes}
    spc.publish(args.out_json, json.dumps(report | {"manifest": manifest}, indent=1) + "\n")
    for key, r in sizes.items():
        ch = r["change"]
        verdict = f"confirmed: {r['confirmed']}" if r["tested"] else "reported, not tested"
        print(f"{key}: {r['confirmingWins']} confirming wins ({r['confirmingCheckpoints']} checkpoints, "
              f"{r['confirmingFinishDays']} finish days, through {end}), {r['trainingWins']} training wins; "
              f"MAE {r['maeMs'][BASE]:.0f} -> {r['maeMs'][WITH]:.0f} ms, change {ch['maeChangeMs']:+.1f} ms "
              f"[{ch['ci95'][0]:+.1f}, {ch['ci95'][1]:+.1f}]; {verdict}")


if __name__ == "__main__":
    main()
