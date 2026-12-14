"""The confirming test frozen in reference/live-two-stage-2026-12-14.md: on
traced Standard games that ended at or after CUTOFF_MS, does the hybrid
two-stage next-move model lower the log-loss of the move played?

- Candidate games: traced Standard games (Beginner, Intermediate, Expert;
  won or lost) that ended at or after CUTOFF_MS and whose trace the
  extract's own inventory (extract.json) lists.
- Endpoint: the first finish day D (drift.play_day_at at the fixed
  ENDPOINT_UTC_OFFSET_MIN) by whose end there are at least GAMES_NEEDED
  candidate games over at least FINISH_DAYS_NEEDED finish days; T is the
  end of D at that offset, so no later game moves it. The confirming games
  are the candidate games that ended before T and that build-steps.js
  replayed; candidates it could not replay are counted by status.
- Closed extract and matching rows: the extract was taken after T in one
  read transaction and skipped nothing as pending; the history bytes the
  rows' start times were parsed from and the traces bytes build-steps.js
  read are the files it wrote (extract.json's SHA-256s); steps-games.json
  (build-steps.js) records that it ran the frozen code (hashes of the bytes
  it ran, from a private snapshot), lists exactly the extract's traced
  Standard games, and carries the SHA-256 of the steps bytes it wrote; the
  rows were parsed from those bytes and hold exactly its replayed games
  with their row counts. All this is checked before any feature is read;
  evaluate.logit_features then refuses features not built from those steps
  bytes by the frozen feature code, and any array file whose bytes differ
  from the SHA-256 features.json recorded.
- Training games: traced Standard games that ended before the earliest
  start of any confirming game (all sizes alike). Nothing from a game that
  ended at or after T is used.
- Models, per board size, fitted once on the training games' scorable
  moves and never refitted: ``base`` (next-move.js's 103 features),
  ``+gate + landing`` (base, the 22 jump-gate and the 31 landing
  features), and ``hybrid``: the jump probability of ``+gate + landing``
  with which local move from a model fitted only on stays with at least
  two local candidates (base features) and which jump candidate from a
  model fitted only on jumps with at least two jump candidates (base and
  landing features), as two_stage_jumps.py's ``hybridFullGate``.
- Score: log-loss of the move played (nats per move) over every scorable
  move of the confirming games, pooled over sizes. Scored games are the
  confirming games with at least one scorable move. Two contrasts, hybrid
  minus ``+gate + landing`` and hybrid minus ``base``, each with a
  two-sided 97.5% interval (Bonferroni over the two) from BOOTSTRAP paired
  resamples of scored games keyed by (size, endedAt), seed SEED, the same
  resamples for both. A contrast is confirmed only if its interval lies
  entirely below 0.
- Once only: the code must match the SHA-256 list in the spec's "Frozen
  code" section, and the run uses a private copy of those checked bytes
  (run_from_snapshot), never the files as they are later; the one output
  file (result, revision, and the scored and
  training games' finish times under "manifest") is published atomically
  and never overwritten. The committed snapshot is that file without
  "manifest".

Usage (from analysis/mentation_eval of the main checkout, with this file
from a detached worktree W of the commit that froze the spec, as the spec's
"Running it once" lists):
.venv/bin/python W/analysis/mentation_eval/two_stage_confirm.py data data/two-stage-confirm.json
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
SPEC = REPO / "reference" / "live-two-stage-2026-12-14.md"
# Every file that decides the result: this script and the Python it imports,
# and the extract, steps, and features code with the app files build-steps.js loads.
PINNED = (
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
    "analysis/state_drift/drift.py",
    "analysis/solve_time/solve_time.py",
    "next-move.js",
    "mind-map.js",
    "training-core.js",
    "coach.js",
    "guardian-angel.js",
    "solver.js",
    "rng.js",
)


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
    off sys.path, and every pinned module loaded must come from the copy."""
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
    with tempfile.TemporaryDirectory(prefix="two-stage-confirm-") as tmp:
        root = pathlib.Path(tmp).resolve()
        for rel, raw in code.items():
            (root / rel).parent.mkdir(parents=True, exist_ok=True)
            (root / rel).write_bytes(raw)
        sys.path.insert(0, str(root / "analysis" / "mentation_eval"))
        snapshot = importlib.import_module("two_stage_confirm")
        modules = {pathlib.Path(rel).stem: root / rel for rel in PINNED if rel.endswith(".py")}
        elsewhere = sorted(name for name, path in modules.items() if name in sys.modules
                           and pathlib.Path(sys.modules[name].__file__).resolve() != path)
        if elsewhere:
            raise RuntimeError(f"pinned modules loaded from outside the checked snapshot: {elsewhere}")
        snapshot.main(args.data_dir, args.out_json, frozen, revision)


# Run as a script, nothing below runs here: the snapshot's copy runs it.
if __name__ == "__main__":
    run_from_snapshot()
    raise SystemExit(0)

import numpy as np  # noqa: E402

sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent / "state_drift"))
import drift  # noqa: E402
import evaluate as ev  # noqa: E402
import jump_landing as jl  # noqa: E402
import optional_jumps as oj  # noqa: E402
import two_stage_jumps as ts  # noqa: E402

KEYS = tuple(ts.KEYS)
# The file extract.json records as the code that took the extract.
EXTRACT_CODE = "analysis/mentation_eval/extract_idb.py"
# The files build-steps.js records in steps-games.json as the code that built the rows.
STEPS_CODE = ("analysis/mentation_eval/build-steps.js", "next-move.js", "guardian-angel.js", "training-core.js",
              "coach.js", "mind-map.js", "solver.js", "rng.js")
CUTOFF_MS = int(datetime(2026, 12, 16, 8, tzinfo=timezone.utc).timestamp() * 1000)
GAMES_NEEDED = 200
FINISH_DAYS_NEEDED = 7
# Finish days and the end time use PST whatever offset a game recorded, so no later game can move them.
ENDPOINT_UTC_OFFSET_MIN = -480
BOOTSTRAP = 2000
SEED = 20261228
HYBRID, FULL, BASE = "hybrid", "+gate + landing", "base"
MODELS = (BASE, FULL, HYBRID)
CONTRASTS = ((HYBRID, FULL), (HYBRID, BASE))
INTERVAL_LEVEL = 1 - 0.05 / len(CONTRASTS)


def endpoint(game_days: list[str], games_needed: int, days_needed: int) -> str:
    """The first finish day by whose end ``game_days`` (one per candidate
    game) hold ``games_needed`` games over ``days_needed`` days; raises if
    none does."""
    days, counts = np.unique(np.array(game_days, dtype=object), return_counts=True)
    reached = np.flatnonzero((np.cumsum(counts) >= games_needed) & (np.arange(1, len(days) + 1) >= days_needed))
    if len(reached) == 0:
        raise ValueError(f"{len(game_days)} candidate games over {len(days)} finish days; "
                         f"the frozen spec needs {games_needed} over {days_needed}")
    return str(days[reached[0]])


def finish_day(ended_ms: int) -> str:
    return drift.play_day_at(ended_ms, ENDPOINT_UTC_OFFSET_MIN)


def end_time(end_day: str) -> int:
    """T: the end of ``end_day`` at the fixed endpoint offset."""
    return drift.play_day_end_ms(end_day, ENDPOINT_UTC_OFFSET_MIN)


def traced_standard(extract: dict) -> set[tuple[str, int]]:
    """(key, endedAt) of every traced Standard game in the extract's inventory."""
    return {(mode, ended) for mode, ended, _ in extract["traces"] if mode in KEYS}


def candidates(traced: set[tuple[str, int]]) -> list[tuple[str, int]]:
    """The traced Standard games that ended at or after CUTOFF_MS, by finish time."""
    return sorted((g for g in traced if g[1] >= CUTOFF_MS), key=lambda g: (g[1], g[0]))


def check_closed(extract: dict, t_ms: int) -> None:
    """Raises unless the extract was taken after ``t_ms`` in one read
    transaction and skipped nothing as pending."""
    if not extract["oneReadTransaction"]:
        raise ValueError("the extract was not read in one transaction: extract again")
    if extract["extractedAtMs"] <= t_ms:
        raise ValueError(f"the extract was taken at {extract['extractedAtMs']}, not after the endpoint's end {t_ms}: "
                         "extract again later")
    if any(extract["skippedPending"].values()):
        raise ValueError(f"the extract skipped {extract['skippedPending']} as pending: open the game page so they "
                         "finish evaluating, then extract again")


def check_steps_games(steps_games: dict, traced: set[tuple[str, int]]) -> dict[tuple[str, int], dict]:
    """steps-games.json by (key, endedAt); raises unless it lists exactly the
    extract's traced Standard games, once each."""
    games = {(g["key"], g["endedAt"]): g for g in steps_games["games"]}
    if len(games) != len(steps_games["games"]):
        raise ValueError("steps-games.json lists a game twice: rebuild it with build-steps.js")
    if set(games) != traced:
        raise ValueError(f"steps-games.json lists {len(set(games) - traced)} games the extract does not trace and "
                         f"lacks {len(traced - set(games))} it does: rebuild it from this extract with build-steps.js")
    return games


def check_bound(extract: dict, steps_games: dict, rows_by_key: dict[str, ev.Rows], frozen: dict[str, str]) -> None:
    """Raises unless the extract was written by the frozen extractor (the
    hash of the bytes it ran), the history bytes the rows' start times were
    parsed from and the traces bytes build-steps.js read are the files this
    extract wrote, the feature code the rows name (as ev.load read it, which
    logit_features then holds the matrix to) and the code build-steps.js
    ran are the frozen code (each hash is of the bytes used, not of the
    files as they are now)."""
    if extract["code"] != {EXTRACT_CODE: frozen[EXTRACT_CODE]}:
        raise ValueError("the extract was taken by code other than the frozen extractor: extract again from the worktree")
    for key, rows in rows_by_key.items():
        if rows.history_sha256 != extract["files"]["history.json"]:
            raise ValueError(f"{key}: history.json is not the file the extract wrote: extract again")
    if steps_games["tracesSha256"] != extract["files"]["traces.jsonl.gz"]:
        raise ValueError("steps-games.json was built from other traces: rerun build-steps.js on this extract")
    features = {rel: frozen[rel] for rel in ev.FEATURE_SOURCES}
    for key, rows in rows_by_key.items():
        if rows.feature_sources != features:
            raise ValueError(f"{key}: the rows name feature code other than the frozen code")
    want = {rel: frozen[rel] for rel in STEPS_CODE}
    if steps_games["code"] != want:
        changed = sorted(set(want) ^ set(steps_games["code"]) | {r for r in want if steps_games["code"].get(r) != want[r]})
        raise ValueError(f"the rows were built by code other than the frozen code ({changed}): "
                         "rerun build-steps.js from the worktree")


def check_rows(rows_by_key: dict[str, ev.Rows], steps_games: dict, games: dict[tuple[str, int], dict]) -> None:
    """Raises unless the rows come from the steps bytes steps-games.json was
    written with and hold exactly its replayed games' rows."""
    for key, rows in rows_by_key.items():
        if rows.steps_sha256 != steps_games["stepsSha256"]:
            raise ValueError("steps.jsonl.gz is not the file steps-games.json was written with: rerun build-steps.js")
        if key not in KEYS:
            raise ValueError(f"steps.jsonl.gz holds rows of {key}, not a Standard size")
    have = {(key, int(g)): int(n) for key, rows in rows_by_key.items()
            for g, n in zip(*np.unique(rows.game, return_counts=True))}
    want = {g: entry["rows"] for g, entry in games.items() if entry["status"] == "replayed" and entry["rows"] > 0}
    if have != want:
        raise ValueError(f"steps.jsonl.gz rows differ from steps-games.json for {len(set(have) ^ set(want))} games "
                         "or in row counts: rebuild both with build-steps.js")


def masks(rows_by_key: dict[str, ev.Rows], confirming: set[tuple[str, int]]) -> dict[str, tuple[np.ndarray, np.ndarray]]:
    """Per size: training rows (games that ended before the earliest start of
    any confirming game) and confirming rows."""
    starts = [int(rows.start[np.flatnonzero(rows.game == g)[0]]) for key, rows in rows_by_key.items()
              for g in np.unique(rows.game) if (key, int(g)) in confirming]
    if len(starts) != len(confirming):
        raise ValueError(f"{len(confirming) - len(starts)} confirming games have no rows")
    first_start = min(starts)
    out = {}
    for key, rows in rows_by_key.items():
        test = np.array([(key, int(g)) in confirming for g in rows.game.tolist()], dtype=bool)
        train = rows.game < first_start
        ev.check_no_overlap(rows, train, test, "two-stage confirmation")
        out[key] = (train, test)
    return out


def score_size(rows: ev.Rows, base_x: np.ndarray, gate_x: np.ndarray, landing_x: tuple[np.ndarray, ...],
               row_of: np.ndarray, is_jump_cand: np.ndarray, has_local: np.ndarray, has_far: np.ndarray,
               train: np.ndarray, test: np.ndarray) -> dict:
    """Fit the three models on ``train`` rows and score every scorable ``test``
    row: per model, the log-loss and whether the move played ranked first.
    ``has_local`` and ``has_far`` say per row whether it offers a local and a
    jump candidate."""
    test_rows = np.flatnonzero(test & (rows.target >= 0))
    width = ev.WIDTHS[rows.key]
    dist = np.maximum(np.abs(rows.index % width - rows.prev_index % width),
                      np.abs(rows.index // width - rows.prev_index // width))
    actual_jump = dist[test_rows] >= ev.JUMP_DIST
    full_x = np.hstack((base_x, gate_x) + landing_x)
    scores = {BASE: base_x.astype(np.float64) @ ev.fit_logit(rows, base_x, row_of, train),
              FULL: full_x.astype(np.float64) @ ev.fit_logit(rows, full_x, row_of, train)}
    del full_x
    jump_x = np.hstack((base_x,) + landing_x)
    local_scores = np.full(len(is_jump_cand), np.nan)
    local_scores[~is_jump_cand] = (base_x[~is_jump_cand].astype(np.float64)
                                   @ ts.fit_local_only_logit(rows, base_x, is_jump_cand, train))
    jump_scores = np.full(len(is_jump_cand), np.nan)
    jump_scores[is_jump_cand] = (jump_x[is_jump_cand].astype(np.float64)
                                 @ jl.fit_jump_only_logit(rows, jump_x, is_jump_cand, train))
    del jump_x
    both = test_rows[has_local[test_rows] & has_far[test_rows]]
    gate_log_p, gate_log_1mp = ts.extract_joint_gate_log_probs(scores[FULL], rows, is_jump_cand, both)
    scores[HYBRID] = ts.combine_two_stage_log_probs(rows, is_jump_cand, local_scores, jump_scores,
                                                    gate_log_p, gate_log_1mp, test_rows)
    out = {"games": rows.game[test_rows]}
    for name in MODELS:
        m = ts.score_full_and_decomp(scores[name], rows, is_jump_cand, test_rows, actual_jump)
        out[name] = {"nll": m["nll"], "top1": m["top1"]}
    return out


def contrasts(parts: dict[str, dict], rng: np.random.Generator, bootstrap: int, level: float) -> dict:
    """Pooled log-loss and top-1 per model, and for each contrast the change
    in log-loss with its ``level`` interval from paired resamples of games
    (the same resamples for every contrast)."""
    games = sorted({(key, int(g)) for key, part in parts.items() for g in part["games"]})
    if not games:
        raise ValueError("no scored game")
    index = {g: i for i, g in enumerate(games)}
    game_of = np.concatenate([[index[(key, int(g))] for g in part["games"]] for key, part in parts.items()])
    moves = np.bincount(game_of, minlength=len(games)).astype(np.float64)
    picks = rng.integers(0, len(games), size=(bootstrap, len(games)))
    pooled = {name: {k: np.concatenate([part[name][k] for part in parts.values()]).astype(np.float64)
                     for k in ("nll", "top1")} for name in MODELS}
    tail = (1 - level) / 2
    out = {"scoredGames": len(games), "moves": int(moves.sum()),
           "nll": {name: float(pooled[name]["nll"].mean()) for name in MODELS},
           "top1": {name: float(pooled[name]["top1"].mean()) for name in MODELS}, "contrasts": {}}
    for new, old in CONTRASTS:
        diff = pooled[new]["nll"] - pooled[old]["nll"]
        sums = np.bincount(game_of, weights=diff, minlength=len(games))
        draws = sums[picks].sum(axis=1) / moves[picks].sum(axis=1)
        lo, hi = np.quantile(draws, [tail, 1 - tail])
        out["contrasts"][f"{new} minus {old}"] = {
            "nllChange": float(diff.mean()), "interval": [float(lo), float(hi)], "level": level,
            "top1Change": float(pooled[new]["top1"].mean() - pooled[old]["top1"].mean()),
            "confirmed": bool(hi < 0)}
    return out


def main(data_dir: pathlib.Path, out_json: pathlib.Path, frozen: dict[str, str], revision: str) -> None:
    """The confirmation on data_dir, published to out_json; frozen is the
    spec's pins (already checked) and revision the checkout's commit."""
    if out_json.exists():
        raise FileExistsError(f"{out_json} exists: the confirmation runs once")
    extract = json.loads((data_dir / "extract.json").read_text())

    # Only candidate games' finish times are read before the endpoint is set and the extract checked.
    traced = traced_standard(extract)
    cands = candidates(traced)
    end = endpoint([finish_day(e) for _, e in cands], GAMES_NEEDED, FINISH_DAYS_NEEDED)
    t_ms = end_time(end)
    check_closed(extract, t_ms)
    steps_games = json.loads((data_dir / "steps-games.json").read_text())
    games = check_steps_games(steps_games, traced)
    cohort = [g for g in cands if g[1] < t_ms]
    not_replayed: dict[str, int] = {}
    for g in cohort:
        if games[g]["status"] != "replayed":
            not_replayed[games[g]["status"]] = not_replayed.get(games[g]["status"], 0) + 1
    confirming = {g for g in cohort if games[g]["status"] == "replayed" and games[g]["rows"] > 0}
    no_rows = sum(games[g]["status"] == "replayed" and games[g]["rows"] == 0 for g in cohort)

    rows_by_key = ev.load(data_dir)
    check_bound(extract, steps_games, rows_by_key, frozen)
    check_rows(rows_by_key, steps_games, games)
    split = masks(rows_by_key, confirming)
    parts, per_size = {}, {}
    for key in KEYS:
        if key not in rows_by_key:
            continue
        rows = rows_by_key[key]
        train, test = split[key]
        if not (test & (rows.target >= 0)).any():
            continue
        base_x, _, _, row_of = ev.logit_features(rows)
        prev_ctx, local_far_ctx, has_local, has_far, is_jump_ctx = oj.build_context_features(rows)
        gate_x = oj.build_jump_gate_matrix(np.hstack([prev_ctx, local_far_ctx]), row_of, is_jump_ctx)
        lf = jl.build_jump_landing_features(rows)
        if not np.array_equal(lf["is_jump_cand"], is_jump_ctx):
            raise RuntimeError(f"{key}: jump candidate mask differs between optional_jumps and jump_landing")
        parts[key] = score_size(rows, base_x, gate_x, (lf["payoff_x"], lf["frontier_x"], lf["trajectory_x"]),
                                row_of, lf["is_jump_cand"], has_local, has_far, train, test)
        per_size[key] = {"trainingGames": int(len(np.unique(rows.game[train]))),
                         "trainingScorableMoves": int((train & (rows.target >= 0)).sum()),
                         "scoredGames": int(len(np.unique(parts[key]["games"]))),
                         "scoredMoves": int(len(parts[key]["games"])),
                         "nll": {name: float(parts[key][name]["nll"].mean()) for name in MODELS},
                         "top1": {name: float(parts[key][name]["top1"].mean()) for name in MODELS}}
    result = contrasts(parts, np.random.default_rng(SEED), BOOTSTRAP, INTERVAL_LEVEL)

    manifest = {"confirming": sorted([k, e] for k, e in confirming),
                "training": sorted([k, int(g)] for k, rows in rows_by_key.items()
                                   for g in np.unique(rows.game[split[k][0]]))}
    report = {"spec": "reference/live-two-stage-2026-12-14.md", "frozenCode": frozen, "revision": revision,
              "cutoff": datetime.fromtimestamp(CUTOFF_MS / 1000, timezone.utc).isoformat(),
              "gamesNeeded": GAMES_NEEDED, "finishDaysNeeded": FINISH_DAYS_NEEDED, "endpointFinishDay": end,
              "endTime": datetime.fromtimestamp(t_ms / 1000, timezone.utc).isoformat(),
              "candidateGamesBeforeT": len(cohort), "candidateFinishDays": len({finish_day(e) for _, e in cohort}),
              "notReplayed": not_replayed, "replayedWithoutRows": no_rows, "confirmingGames": len(confirming),
              "bootstrap": BOOTSTRAP, "seed": SEED, "perSize": per_size} | result
    oj.publish(out_json, json.dumps(report | {"manifest": manifest}, indent=1) + "\n")
    for name, c in report["contrasts"].items():
        print(f"{name}: {c['nllChange']:+.4f} nats/move [{c['interval'][0]:+.4f}, {c['interval'][1]:+.4f}] "
              f"({c['level']:.1%}); confirmed: {c['confirmed']}")
    print(f"{report['confirmingGames']} confirming games, {report['scoredGames']} scored, {report['moves']} scorable "
          f"moves, through {end}")
