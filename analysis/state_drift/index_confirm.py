"""The confirming test frozen in reference/live-index-2026-12-15.md: for
sessions that started at or after CUTOFF_MS, does a shrunken index of the
five core signals of a session's first game predict the rest of the
session's move surprise, detour share, and no-op share better than each
measure's own first-game value?

- Signals, eligible games, sessions, prefix, and targets are
  index_targets.py's with one first game: a game is eligible when it
  carries all five core signals (internal_state.CORE_REPLAY_FEATURES); a
  session's first game is its first eligible game by finish time; its rest
  is its other eligible games, at least MIN_REST of them.
- Inputs end before T: sessions are built from history records that
  ended before T and play spans whose recorded end is before T (unfinished
  spans are left out); only games that ended before T are used.
- Confirming sessions: sessions (built as above) that started at or after
  CUTOFF_MS and hold at least 1 + MIN_REST eligible games. A session's
  finish day is the play day, at the fixed ENDPOINT_UTC_OFFSET_MIN, of its
  (1 + MIN_REST)-th eligible game's finish, when it first qualifies.
- Endpoint: the first finish day D, among days that ended before the
  extract was taken, by whose end (T) there are at least SESSIONS_NEEDED
  confirming sessions over at least FINISH_DAYS_NEEDED finish days, each
  day's count built from the inputs that ended before that day's end.
  Until then the script reports only those two counts and stops.
- Closed extract and matching rows: two_stage_confirm.py's checks,
  unchanged, plus the history and play-span bytes read here must be the
  files the extract wrote. All are checked before eligibility is counted,
  except that the extract was taken after T, which needs T: an extract
  not read in one transaction or with records still pending is refused
  first, so it never reports a count.
- Training sessions and games: S0 is the earliest start of any confirming
  session. Training games are the traced Standard games with a recorded
  UTC offset whose session started before S0; sessions never overlap, so
  each ended before S0. Training sessions are their sessions with at least
  1 + MIN_REST eligible games.
- Signals: the training games' play days form TRAINING_FOLDS contiguous
  folds; a training game gets its signals from next-move and timing models
  fitted on the training games of the other folds, and a confirming game
  from models fitted on all training games (replay_index.fold_signals).
  Centering per size and scaling use the training games
  (index_targets.outer_samples, with the confirming games as its held-out
  fold).
- Predictors, fitted once on the training sessions: own (least squares on
  the target's own first-game value) and ridge (the five scaled first-game
  signals, unpenalized intercept, penalty PENALTY). Training-mean
  predictions are descriptive.
- Test: the mean over TARGETS of ridge's sum of squared errors minus own's,
  as % of own's, over the confirming sessions, with a two-sided 95%
  interval from BOOTSTRAP resamples of their play days (the play day of a
  session's first eligible game at its recorded offset), seed SEED.
  Confirmed only if the interval lies entirely below 0. Per-target changes
  use the same resamples and are descriptive.
- Once only: the code must match the spec's "Frozen code" list, and the run
  uses a private copy of those checked bytes; the output file is published
  atomically and never overwritten. The committed snapshot is that file
  without "manifest".

Usage (from analysis/mentation_eval of the main checkout, with this file
from a detached worktree W of the commit that froze the spec, as the spec's
"Running it once" lists):
.venv/bin/python W/analysis/state_drift/index_confirm.py data data/index-confirm.json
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
SPEC = REPO / "reference" / "live-index-2026-12-15.md"
# Every file that decides the result: this script and the Python it imports,
# and the extract, steps, and features code with the app files build-steps.js loads.
PINNED = (
    "analysis/state_drift/index_confirm.py",
    "analysis/state_drift/index_targets.py",
    "analysis/state_drift/replay_index.py",
    "analysis/state_drift/internal_state.py",
    "analysis/state_drift/drift.py",
    "analysis/solve_time/solve_time.py",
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
    with tempfile.TemporaryDirectory(prefix="index-confirm-") as tmp:
        root = pathlib.Path(tmp).resolve()
        for rel, raw in code.items():
            (root / rel).parent.mkdir(parents=True, exist_ok=True)
            (root / rel).write_bytes(raw)
        sys.path.insert(0, str(root / "analysis" / "state_drift"))
        snapshot = importlib.import_module("index_confirm")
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
sys.path.insert(0, str(HERE.parent / "mentation_eval"))
import index_targets as it  # noqa: E402
import internal_state as ist  # noqa: E402
import optional_jumps as oj  # noqa: E402
import replay_index as ri  # noqa: E402
import two_stage_confirm as tsc  # noqa: E402

dr, ev = ist.dr, ist.ev
KEYS = ist.KEYS
CUTOFF_MS = int(datetime(2026, 12, 18, 8, tzinfo=timezone.utc).timestamp() * 1000)
SESSIONS_NEEDED = 100
FINISH_DAYS_NEEDED = 30
# Finish days and the end time use PST whatever offset a game recorded, so no later game can move them.
ENDPOINT_UTC_OFFSET_MIN = -480
TARGETS = ("move surprise", "detour share", "no-op share")
PENALTY = 100.0
PREFIX = 1
MIN_REST = it.MIN_REST
TRAINING_FOLDS = 4
# The confirming games are index_targets.outer_samples's held-out fold, numbered after the training folds.
CONFIRMING_FOLD = TRAINING_FOLDS
BOOTSTRAP = 2000
SEED = 20261231
LEVEL = 0.95


def finish_day(ended_ms: int) -> str:
    return dr.play_day_at(ended_ms, ENDPOINT_UTC_OFFSET_MIN)


def end_time(day: str) -> int:
    """T: the end of ``day`` at the fixed endpoint offset."""
    return dr.play_day_end_ms(day, ENDPOINT_UTC_OFFSET_MIN)


def inputs_before(history: dict, spans: list[dict], t_ms: int) -> tuple[dict, list[dict]]:
    """History records that ended before ``t_ms``, and play spans whose recorded end is before it."""
    return ({mode: [r for r in recs if r["endedAt"] < t_ms] for mode, recs in history.items()},
            [sp for sp in spans if sp["endedAt"] is not None and sp["endedAt"] < t_ms])


def eligible_games(game: np.ndarray, target: np.ndarray, n_cands: np.ndarray, gap: np.ndarray,
                   detour_ms: np.ndarray) -> set[int]:
    """Games (endedAt) whose rows give move surprise, move tempo, and detour
    share at least MIN_SCORED_MOVES finite moves each: moves played from
    two or more candidates, press gaps inside the timing bounds, and moves
    with a pointer annotation. Counted from the rows, before any model."""
    surprise = (target >= 0) & (n_cands >= 2)
    tempo = np.isfinite(gap) & (gap >= ev.MIN_GAP_MS) & (gap <= ev.MAX_GAP_MS)
    detour = np.isfinite(detour_ms)
    games, inv = np.unique(game, return_inverse=True)
    counts = [np.bincount(inv, weights=m, minlength=len(games)) for m in (surprise, tempo, detour)]
    ok = np.all([c >= ist.MIN_SCORED_MOVES for c in counts], axis=0)
    return {int(g) for g in games[ok]}


def eligible_set(rows_by_key: dict[str, ev.Rows], records: dict[tuple[str, int], dict]) -> set[tuple[str, int]]:
    """(key, endedAt) of every eligible game: rows enough for the three model
    signals, a record with a recorded UTC offset, and some clicks (so a
    no-op share). Reads the record's click counts, not its signals."""
    out = set()
    for key, rows in rows_by_key.items():
        for g in eligible_games(rows.game, rows.target, np.diff(rows.offsets), rows.gap, rows.detour_ms):
            r = records[(key, g)]
            if "utcOffsetMin" in r and r["boardChangingClicks"] + r["noOpClicks"] > 0:
                out.add((key, g))
    return out


def check_complete(extract: dict) -> None:
    """Raises unless the extract was read in one transaction and skipped
    nothing as pending (two_stage_confirm.check_closed's checks that need no T)."""
    if not extract["oneReadTransaction"]:
        raise ValueError("the extract was not read in one transaction: extract again")
    if any(extract["skippedPending"].values()):
        raise ValueError(f"the extract skipped {extract['skippedPending']} as pending: open the game page so they "
                         "finish evaluating, then extract again")


def confirming_sessions(history: dict, spans: list[dict], eligible: set[tuple[str, int]], t_ms: int
                        ) -> tuple[dict[int, list[tuple[str, int]]], dict[tuple[str, int], dict]]:
    """Sessions built from the inputs that ended before ``t_ms`` that started
    at or after CUTOFF_MS with at least PREFIX + MIN_REST eligible games:
    session start -> its eligible games by finish time; and the session
    table."""
    table = dr.session_table(*inputs_before(history, spans, t_ms))
    by: dict[int, list[tuple[int, str]]] = {}
    for (key, ended), s in table.items():
        if (key, ended) in eligible and s["session"] >= CUTOFF_MS:
            by.setdefault(s["session"], []).append((ended, key))
    sessions = {sid: [(k, e) for e, k in sorted(g)] for sid, g in by.items() if len(g) >= PREFIX + MIN_REST}
    return sessions, table


def qualifying_day(games: list[tuple[str, int]]) -> str:
    """A confirming session's finish day: when its (PREFIX + MIN_REST)-th eligible game finished."""
    return finish_day(games[PREFIX + MIN_REST - 1][1])


def endpoint(history: dict, spans: list[dict], eligible: set[tuple[str, int]], extracted_at_ms: int) -> str:
    """The first finish day, among days that ended before the extract was
    taken, by whose end there are SESSIONS_NEEDED confirming sessions over
    FINISH_DAYS_NEEDED finish days; raises with only those counts if none."""
    day = finish_day(CUTOFF_MS)
    if end_time(day) >= extracted_at_ms:
        raise ValueError(f"no finish day after the cutoff ended before the extract was taken: extract after "
                         f"{datetime.fromtimestamp(end_time(day) / 1000, timezone.utc).isoformat()}")
    while True:
        sessions, _ = confirming_sessions(history, spans, eligible, end_time(day))
        n, n_days = len(sessions), len({qualifying_day(g) for g in sessions.values()})
        if n >= SESSIONS_NEEDED and n_days >= FINISH_DAYS_NEEDED:
            return day
        following = finish_day(end_time(day))
        if end_time(following) >= extracted_at_ms:
            raise ValueError(f"by the end of {day}: {n} confirming sessions over {n_days} finish days; "
                             f"the frozen spec needs {SESSIONS_NEEDED} over {FINISH_DAYS_NEEDED}")
        day = following


def training_games_of(records: dict[tuple[str, int], dict], table: dict[tuple[str, int], dict],
                      games_listed: dict[tuple[str, int], dict], s0: int, t_ms: int) -> list[tuple[str, int]]:
    """Traced, replayed Standard games with rows and a recorded UTC offset
    whose session (in ``table``, built from the inputs before ``t_ms``)
    started before ``s0``, by (key, endedAt)."""
    return sorted(g for g in records if g[1] < t_ms and table[g]["session"] < s0
                  and "utcOffsetMin" in records[g] and g in games_listed
                  and games_listed[g]["status"] == "replayed" and games_listed[g]["rows"] > 0)


def fold_exclusions() -> list[frozenset[int]]:
    """The exclusion sets whose fits give the signals: the confirming fold
    alone (models on every training fold), and each training fold with it."""
    return [frozenset({CONFIRMING_FOLD})] + [frozenset({j, CONFIRMING_FOLD}) for j in range(TRAINING_FOLDS)]


def day_sums(days: np.ndarray, sq: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Unique days and, per day, the sum of each column of ``sq``."""
    uniq, inv = np.unique(days, return_inverse=True)
    return uniq, np.stack([np.bincount(inv, weights=sq[:, t], minlength=len(uniq))
                           for t in range(sq.shape[1])], axis=1)


def changes(own_days: np.ndarray, new_days: np.ndarray, draws: np.ndarray, level: float) -> dict:
    """Per target (columns) and averaged over targets: the new sum of squared
    errors minus own's, as % of own's, with ``level`` intervals from the day
    resamples ``draws`` (rows of indices into the per-day sums)."""
    so, sn = own_days[draws].sum(axis=1), new_days[draws].sum(axis=1)
    if not np.all(so > 0):
        raise ValueError("a resample has no own error for some target; its change is undefined")
    boot = 100.0 * (sn - so) / so
    point = 100.0 * (new_days.sum(axis=0) - own_days.sum(axis=0)) / own_days.sum(axis=0)
    tail = 100.0 * (1 - level) / 2

    def summary(p: float, b: np.ndarray) -> dict:
        lo, hi = np.percentile(b, [tail, 100.0 - tail])
        return {"change": float(p), "interval": [float(lo), float(hi)], "level": level}

    return {"mean": summary(float(point.mean()), boot.mean(axis=1)),
            "byTarget": [summary(float(point[t]), boot[:, t]) for t in range(own_days.shape[1])]}


def predictions(s: dict) -> dict[str, np.ndarray]:
    """Held-out predictions of each TARGETS column by the training mean, own, and ridge."""
    tr, te = s["train"], s["test"]
    cols = [it.TARGETS.index(t) for t in TARGETS]
    return {
        "trainingMean": np.column_stack([np.full(len(te["y"]), float(np.mean(tr["y"][:, t]))) for t in cols]),
        "own": np.column_stack([ri.ols_predict(it.own_column(tr, t)[:, None], tr["y"][:, t],
                                               it.own_column(te, t)[:, None])[0] for t in cols]),
        "ridge": np.column_stack([it.ridge_fit_predict(it.ridge_columns(tr, t), tr["y"][:, t],
                                                       it.ridge_columns(te, t), PENALTY) for t in cols]),
    }


def main(data_dir: pathlib.Path, out_json: pathlib.Path, frozen: dict[str, str], revision: str) -> None:
    """The confirmation on data_dir, published to out_json; frozen is the
    spec's pins (already checked) and revision the checkout's commit."""
    if out_json.exists():
        raise FileExistsError(f"{out_json} exists: the confirmation runs once")
    extract = json.loads((data_dir / "extract.json").read_text())
    check_complete(extract)
    raw = {name: (data_dir / name).read_bytes() for name in ("history.json", "play-spans.json")}
    for name, b in raw.items():
        if hashlib.sha256(b).hexdigest() != extract["files"][name]:
            raise ValueError(f"{name} is not the file the extract wrote: extract again")
    history, spans = json.loads(raw["history.json"]), json.loads(raw["play-spans.json"])
    steps_games = json.loads((data_dir / "steps-games.json").read_text())
    games_listed = tsc.check_steps_games(steps_games, tsc.traced_standard(extract))
    rows_by_key = ev.load(data_dir)
    tsc.check_bound(extract, steps_games, rows_by_key, frozen)
    tsc.check_rows(rows_by_key, steps_games, games_listed)
    records = {(key, int(r["endedAt"])): r for key in KEYS for r in history[key]}

    # Only eligibility (counts of usable moves) and session counts are read before the endpoint is set.
    eligible = eligible_set(rows_by_key, records)
    end = endpoint(history, spans, eligible, extract["extractedAtMs"])
    t_ms = end_time(end)
    tsc.check_closed(extract, t_ms)
    confirming, table = confirming_sessions(history, spans, eligible, t_ms)
    s0 = min(confirming)
    confirming_games = {g for games in confirming.values() for g in games}

    training_games = training_games_of(records, table, games_listed, s0, t_ms)
    day_of = {g: dr.play_day(records[g]) for g in training_games + sorted(confirming_games)}
    day_fold = ist.contiguous_day_folds([day_of[g] for g in training_games], TRAINING_FOLDS)
    fold_of = {g: day_fold[day_of[g]] for g in training_games} | {g: CONFIRMING_FOLD for g in confirming_games}

    signals, per_size = {}, {}
    for key in KEYS:
        rows = rows_by_key[key]
        fold = np.array([fold_of.get((key, int(g)), -1) for g in rows.game], dtype=np.int32)
        train, test = (fold >= 0) & (fold < CONFIRMING_FOLD), fold == CONFIRMING_FOLD
        ev.check_no_overlap(rows, train, test, "index confirmation")
        signals[key] = ri.fold_signals(rows, fold, fold_exclusions())
        per_size[key] = {"trainingGames": int(len(np.unique(rows.game[train]))),
                         "confirmingGames": int(len(np.unique(rows.game[test])))}
        del rows_by_key[key]

    games = sorted(({"key": k, "endedAt": e, "day": day_of[(k, e)], "fold": fold_of[(k, e)],
                     "session": table[(k, e)]["session"], "record": ist.record_signals(records[(k, e)])}
                    for k, e in fold_of), key=lambda g: (g["endedAt"], g["key"]))
    carrying = set()
    for g in games:
        y = signals[g["key"]][ri.signal_set(g["fold"], CONFIRMING_FOLD)].get(g["endedAt"], {}) | g["record"]
        if all(f in y for f in it.FEATURES):
            carrying.add((g["key"], g["endedAt"]))
    if carrying != eligible & set(fold_of):
        raise RuntimeError(f"{len(carrying ^ (eligible & set(fold_of)))} games carry signals other than their "
                           "counted eligibility says")

    s = it.outer_samples(games, signals, CONFIRMING_FOLD, PREFIX)
    if len(s["test"]["y"]) != len(confirming):
        raise RuntimeError(f"{len(s['test']['y'])} held-out sessions for {len(confirming)} confirming sessions")
    cols = [it.TARGETS.index(t) for t in TARGETS]
    y = s["test"]["y"][:, cols]
    preds = predictions(s)
    uniq, own_days = day_sums(s["test"]["day"], (y - preds["own"]) ** 2)
    _, ridge_days = day_sums(s["test"]["day"], (y - preds["ridge"]) ** 2)
    _, mean_days = day_sums(s["test"]["day"], (y - preds["trainingMean"]) ** 2)
    draws = np.random.default_rng(SEED).integers(0, len(uniq), size=(BOOTSTRAP, len(uniq)))
    ridge_vs_own = changes(own_days, ridge_days, draws, LEVEL)
    own_vs_mean = changes(mean_days, own_days, draws, LEVEL)

    manifest = {"confirming": sorted([k, e] for k, e in confirming_games),
                "training": sorted([k, e] for k, e in training_games)}
    report = {
        "spec": "reference/live-index-2026-12-15.md", "frozenCode": frozen, "revision": revision,
        "cutoff": datetime.fromtimestamp(CUTOFF_MS / 1000, timezone.utc).isoformat(),
        "sessionsNeeded": SESSIONS_NEEDED, "finishDaysNeeded": FINISH_DAYS_NEEDED, "endpointFinishDay": end,
        "endTime": datetime.fromtimestamp(t_ms / 1000, timezone.utc).isoformat(),
        "confirmingSessions": len(confirming), "finishDays": len({qualifying_day(g) for g in confirming.values()}),
        "playDays": int(len(uniq)), "trainingSessions": int(len(s["train"]["y"])),
        "targets": list(TARGETS), "penalty": PENALTY, "bootstrap": BOOTSTRAP, "seed": SEED, "perSize": per_size,
        "sse": {name: dict(zip(TARGETS, map(float, ((y - p) ** 2).sum(axis=0)))) for name, p in preds.items()},
        "ridgeVsOwn": {"mean": ridge_vs_own["mean"], "byTarget": dict(zip(TARGETS, ridge_vs_own["byTarget"]))},
        "ownVsTrainingMean": {"mean": own_vs_mean["mean"], "byTarget": dict(zip(TARGETS, own_vs_mean["byTarget"]))},
        "confirmed": bool(ridge_vs_own["mean"]["interval"][1] < 0),
    }
    oj.publish(out_json, json.dumps(report | {"manifest": manifest}, indent=1) + "\n")
    m = report["ridgeVsOwn"]["mean"]
    print(f"ridge vs own, mean over {len(TARGETS)} targets: {m['change']:+.1f}% "
          f"[{m['interval'][0]:+.1f}, {m['interval'][1]:+.1f}] ({LEVEL:.0%}); confirmed: {report['confirmed']}")
    print(f"{report['confirmingSessions']} confirming sessions over {report['playDays']} play days, "
          f"{report['trainingSessions']} training sessions, through {end}")
