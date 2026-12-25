"""Exploratory: on Expert, does a larger next-move readout window predict the
move played better, with today's model and with the hybrid two-stage model?

At the readout's window (newest whole games up to NEXT_MOVE_POSITION_CAP
positions, the logit on their older NEXT_MOVE_LOGIT_SHARE) Expert fits worse
than on all its history (reference/two-stage-window-2026-12-24.md), with a
window fixed before the confirming games. Here the window slides, as the
app's does: the confirmation's Expert games, in start order, are scored in
blocks of BLOCK_GAMES, each with models fitted on the window of games that
ended before the block's first game started (earlier confirming games
included). Each block is scored with windows of CAP_MULTIPLES times the
app's cap, split two ways for the logit:

- ``app``: the older NEXT_MOVE_LOGIT_SHARE of the window's games, as the app
  splits any window. A larger window then moves the logit's games back in
  time, since its newest fifth goes to the outside model.
- ``fixed outside`` (larger caps only): every game of the window older than
  the newest fifth of the app's own window by game count (the boundary of
  the app's logit split; the app's outside model uses those of the newest
  fifth that started at or after the logit's last game ended), so a larger cap
  adds only older games to the logit.

The app's window slides with each replayed game, so a game here sees a
window up to BLOCK_GAMES - 1 games older than the app would.

Every feature is computed within a game, so each block reads only the rows
of its largest window and its own games (evaluate.row_range); the smaller
windows nest inside it.

Usage, from analysis/mentation_eval, on a data directory whose steps and
features were built by this checkout (as for two_stage_window.py):

    .venv/bin/python two_stage_expert_windows.py DIR CONFIRM_JSON OUT_JSON

Each block's scores are kept per split in OUT_JSON's stem + ".blocks/" as
they finish, so an interrupted run resumes; a kept block from other inputs
raises.
"""
from __future__ import annotations

import hashlib
import json
import pathlib
import sys
import time

import numpy as np

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import evaluate as ev  # noqa: E402
import jump_landing as jl  # noqa: E402
import optional_jumps as oj  # noqa: E402
import two_stage_confirm as tc  # noqa: E402
import two_stage_window as tw  # noqa: E402

KEY = "30x16/99@standard"
BLOCK_GAMES = 16
CAP_MULTIPLES = (1, 2, 4)
SCORED = (tc.BASE, tc.HYBRID)
BOOTSTRAP = 2000
SEED = 20261226
LEVEL = 0.95


def blocks(order: list[int], size: int) -> list[list[int]]:
    """Consecutive runs of ``size`` games of ``order`` (the last may be shorter)."""
    if size < 1:
        raise ValueError(f"block size {size}")
    return [order[i:i + size] for i in range(0, len(order), size)]


def block_range(rows: ev.Rows, oldest_game: int, block: list[int]) -> tuple[int, int]:
    """The rows from ``oldest_game``'s first through the last row of any of
    ``block``'s games (rows are in finish order, blocks in start order)."""
    first = np.flatnonzero(rows.game == oldest_game)
    in_block = np.flatnonzero(np.isin(rows.game, block))
    if len(first) == 0 or len(np.unique(rows.game[in_block])) != len(block):
        raise ValueError("a block's oldest window game and each of its games must have rows")
    return int(first[0]), int(in_block[-1]) + 1


def paired_contrast(game_of: np.ndarray, picks: np.ndarray, new: dict, old: dict, level: float) -> dict:
    """Change in mean log-loss (new minus old) over aligned moves, with its
    ``level`` interval from resampling games (``picks``), and the change in
    top-1."""
    moves = np.bincount(game_of, minlength=picks.shape[1]).astype(np.float64)
    diff = new["nll"] - old["nll"]
    sums = np.bincount(game_of, weights=diff, minlength=picks.shape[1])
    draws = sums[picks].sum(axis=1) / moves[picks].sum(axis=1)
    tail = (1 - level) / 2
    lo, hi = np.quantile(draws, [tail, 1 - tail])
    return {"nllChange": float(diff.mean()), "interval": [float(lo), float(hi)], "level": level,
            "top1Change": float(new["top1"].mean() - old["top1"].mean()), "intervalBelowZero": bool(hi < 0)}


def logit_games(ended: np.ndarray, counts: np.ndarray, cap: int, app_cap: int, share: float, split: str) -> np.ndarray:
    """The logit's games of a ``cap`` window. ``app``: its older ``share``
    of games, as the app splits any window. ``fixed outside``: every game of
    it older than the newest games of the app's own window that its split
    leaves out of the logit (a game-count boundary), so a larger cap adds
    only older games."""
    if split == "app":
        return tw.window_logit_games(ended, counts, cap, share)
    if split == "fixed outside":
        app_window = tw.recent_window(ended, counts, app_cap)
        outside = np.setdiff1d(app_window, tw.window_logit_games(ended, counts, app_cap, share))
        window = tw.recent_window(ended, counts, cap)
        return window[window < outside.min()]
    raise ValueError(f"split {split!r}")


def score_block(rows: ev.Rows, steps_games: dict, block: list[int], start: int, arms: dict[str, dict],
                app_cap: int, share: float, confirming: list[int]) -> dict:
    """Both models' per-move scores on ``block``'s games for each arm
    (label: {cap, split}), and each window's size."""
    ended, counts = tw.training_inventory(steps_games, KEY, start)
    windows = {}
    for label, arm in arms.items():
        window = tw.recent_window(ended, counts, arm["cap"])
        windows[label] = (window, counts[np.isin(ended, window)],
                          logit_games(ended, counts, arm["cap"], app_cap, share, arm["split"]))
    oldest = min(int(g) for window, n, _ in windows.values() for g, k in zip(window, n) if k > 0)
    sub = ev.row_range(rows, *block_range(rows, oldest, block))
    base_x, _, _, row_of = ev.logit_features(sub)
    prev_ctx, local_far_ctx, has_local, has_far, is_jump_ctx = oj.build_context_features(sub)
    gate_x = oj.build_jump_gate_matrix(np.hstack([prev_ctx, local_far_ctx]), row_of, is_jump_ctx)
    del prev_ctx, local_far_ctx
    lf = jl.build_jump_landing_features(sub)
    if not np.array_equal(lf["is_jump_cand"], is_jump_ctx):
        raise RuntimeError("jump candidate mask differs between optional_jumps and jump_landing")
    landing_x = (lf["payoff_x"], lf["frontier_x"], lf["trajectory_x"])
    test = np.isin(sub.game, block)
    if int(test.sum()) != int(np.isin(rows.game, block).sum()):
        raise RuntimeError("the block's row range misses some of its games' rows")
    out = {"games": None, "caps": {}}
    for label in arms:
        window, counts_in, logit = windows[label]
        fit_rows = np.isin(sub.game, logit)
        ev.check_no_overlap(sub, fit_rows, test, f"Expert window {label}")
        part = tc.score_size(sub, base_x, gate_x, landing_x, row_of, lf["is_jump_cand"], has_local, has_far,
                             fit_rows, test)
        if out["games"] is None:
            out["games"] = part["games"]
        elif not np.array_equal(out["games"], part["games"]):
            raise RuntimeError("arms scored different moves")
        out["caps"][label] = {
            "windowGames": len(window), "windowPositions": int(counts_in.sum()), "logitGames": len(logit),
            "logitFirstEndedAt": int(logit.min()), "logitLastEndedAt": int(logit.max()),
            "logitConfirmingGames": int(np.isin(logit, confirming).sum()),
            "fitScorableMoves": int((fit_rows & (sub.target >= 0)).sum()),
            **{name: {m: part[name][m].tolist() for m in ("nll", "top1")} for name in SCORED}}
    out["games"] = out["games"].tolist()
    return out


def families(app_cap: int) -> dict[str, dict]:
    """Each family of arms, the file its blocks are kept in, and the inputs
    beyond the data that its kept blocks must match."""
    return {
        "app": {"file": "block-{i:03d}.json", "inputs": {},
                "arms": {str(app_cap * m): {"cap": app_cap * m, "split": "app"} for m in CAP_MULTIPLES}},
        "fixed outside": {"file": "block-{i:03d}-fixed-outside.json", "inputs": {"split": "fixed outside"},
                          "arms": {f"{app_cap * m} fixed outside": {"cap": app_cap * m, "split": "fixed outside"}
                                   for m in CAP_MULTIPLES if m > 1}},
    }


def main(data_dir: pathlib.Path, confirm_json: pathlib.Path, out_json: pathlib.Path) -> None:
    if out_json.exists():
        raise FileExistsError(f"{out_json} exists")
    app_cap, share = tw.readout_window_rule()
    confirmation = json.loads(confirm_json.read_text())
    rows = ev.load(data_dir)[KEY]
    steps_games = json.loads((data_dir / "steps-games.json").read_text())
    if steps_games["stepsSha256"] != rows.steps_sha256:
        raise ValueError(f"{data_dir}/steps-games.json was not written with these rows")
    confirming = sorted({int(e) for k, e in confirmation["manifest"]["confirming"] if k == KEY})
    start_of = {}
    for g in confirming:
        idx = np.flatnonzero(rows.game == g)
        if len(idx) == 0:
            raise ValueError(f"confirming game {g} has no rows")
        start_of[g] = int(rows.start[idx[0]])
    order = sorted(confirming, key=lambda g: start_of[g])
    runs = blocks(order, BLOCK_GAMES)
    cache = out_json.parent / (out_json.stem + ".blocks")
    cache.mkdir(exist_ok=True)
    fams = families(app_cap)
    # Everything a kept block's scores depend on: data, feature code, this
    # harness's Python modules, the window rule and the blocks.
    study_code = {pathlib.Path(m.__file__).name: hashlib.sha256(pathlib.Path(m.__file__).read_bytes()).hexdigest()
                  for m in list(sys.modules.values())
                  if getattr(m, "__file__", None) and pathlib.Path(m.__file__).resolve().parent == HERE}
    steps_games_sha = hashlib.sha256((data_dir / "steps-games.json").read_bytes()).hexdigest()
    for fam in fams.values():
        fam["hash"] = hashlib.sha256(json.dumps({
            "steps": rows.steps_sha256, "history": rows.history_sha256, "stepsGames": steps_games_sha,
            "sources": rows.feature_sources, "studyCode": dict(sorted(study_code.items())), "share": share,
            "blocks": runs, "arms": fam["arms"]}).encode()).hexdigest()
    scored = []
    for i, run in enumerate(runs):
        kept, missing = {}, {}
        for name, fam in fams.items():
            f = cache / fam["file"].format(i=i)
            if f.exists():
                kept[name] = json.loads(f.read_text())
                if kept[name]["inputs"] != fam["hash"]:
                    raise ValueError(f"{f} was scored from other inputs; remove {cache} to rescore")
            else:
                missing[name] = f
        if missing:
            arms = {label: arm for name in missing for label, arm in fams[name]["arms"].items()}
            b = score_block(rows, steps_games, run, start_of[run[0]], arms, app_cap, share, confirming)
            for name, f in missing.items():
                kept[name] = {"inputs": fams[name]["hash"], "games": b["games"],
                              "caps": {label: b["caps"][label] for label in fams[name]["arms"]}}
                oj.publish(f, json.dumps(kept[name]) + "\n")
        if kept["app"]["games"] != kept["fixed outside"]["games"]:
            raise RuntimeError(f"block {i}: the families scored different moves")
        scored.append({"games": kept["app"]["games"], "caps": {**kept["app"]["caps"], **kept["fixed outside"]["caps"]}})
        print(f"block {i + 1}/{len(runs)}: " + "; ".join(
            f"{label}: hybrid {np.mean(c[tc.HYBRID]['nll']):.4f}" for label, c in scored[-1]["caps"].items()), flush=True)

    labels = list(scored[0]["caps"])
    games = np.concatenate([b["games"] for b in scored]).astype(np.int64)
    unique = np.unique(games)
    game_of = np.searchsorted(unique, games)
    picks = np.random.default_rng(SEED).integers(0, len(unique), size=(BOOTSTRAP, len(unique)))
    pooled = {label: {name: {m: np.concatenate([b["caps"][label][name][m] for b in scored]).astype(np.float64)
                             for m in ("nll", "top1")} for name in SCORED} for label in labels}
    per_arm = {}
    for label in labels:
        def spread(field: str) -> dict:
            v = np.array([b["caps"][label][field] for b in scored])
            return {"min": int(v.min()), "median": float(np.median(v)), "max": int(v.max())}
        per_arm[label] = {
            "windowPositions": spread("windowPositions"), "windowGames": spread("windowGames"),
            "logitGames": spread("logitGames"), "fitScorableMoves": spread("fitScorableMoves"),
            "nll": {name: float(pooled[label][name]["nll"].mean()) for name in SCORED},
            "top1": {name: float(pooled[label][name]["top1"].mean()) for name in SCORED},
            "hybrid minus base": paired_contrast(game_of, picks, pooled[label][tc.HYBRID], pooled[label][tc.BASE], LEVEL)}
    app_label = str(app_cap)
    against_app = {f"{label} minus {app_label}": {name: paired_contrast(game_of, picks, pooled[label][name],
                                                                         pooled[app_label][name], LEVEL) for name in SCORED}
                   for label in labels if label != app_label}
    utc8_day = lambda ms: time.strftime("%Y-%m-%d", time.gmtime(ms / 1000 - 8 * 3600))
    per_block = [{
        "games": len(runs[i]), "scoredMoves": len(b["games"]),
        "arms": {label: {"logitDays": [utc8_day(c["logitFirstEndedAt"]), utc8_day(c["logitLastEndedAt"])],
                         "logitConfirmingGames": c["logitConfirmingGames"],
                         "nll": {name: float(np.mean(c[name]["nll"])) for name in SCORED}}
                 for label, c in b["caps"].items()}} for i, b in enumerate(scored)]
    report = {
        "question": "Expert next-move log loss with sliding readout windows of several sizes and two fit splits, today's model and the hybrid",
        "key": KEY, "appCap": app_cap, "logitShare": share, "blockGames": BLOCK_GAMES,
        "arms": {label: arm for fam in fams.values() for label, arm in fam["arms"].items()},
        "blocks": len(runs), "confirmingGames": len(order), "scoredGames": int(len(unique)), "moves": int(len(games)),
        "bootstrap": BOOTSTRAP, "seed": SEED, "level": LEVEL, "stepsSha256": rows.steps_sha256,
        "featureSources": rows.feature_sources, "perArm": per_arm, "againstAppCap": against_app,
        "perBlock": per_block,
    }
    oj.publish(out_json, json.dumps(report, indent=1) + "\n")
    for label in labels:
        c = per_arm[label]
        print(f"{label}: base {c['nll'][tc.BASE]:.4f}, hybrid {c['nll'][tc.HYBRID]:.4f}")
    for name, by_model in against_app.items():
        for model, c in by_model.items():
            print(f"{name} ({model}): {c['nllChange']:+.4f} [{c['interval'][0]:+.4f}, {c['interval'][1]:+.4f}]")


if __name__ == "__main__":
    if len(sys.argv) != 4:
        raise SystemExit(__doc__)
    main(pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2]), pathlib.Path(sys.argv[3]))
