"""Exploratory: does the hybrid two-stage model's gain hold when every model
is fitted only on the window the app's next-move readout fits on?

The confirmation (reference/two-stage-confirm-result-2026-12-24.md) fitted
each model once on every training game. The readout (next-move.js) fits on
the newest whole games up to NEXT_MOVE_POSITION_CAP positions and fits its
conditional logit on the older NEXT_MOVE_LOGIT_SHARE of those games. This
scores the confirmation's own confirming games twice per size, with the
models fitted on all training games and on that window of the newest
training games, from rows built by the checkout's code. The window is fixed
before the confirming games; the app's slides with each replayed game, so
later confirming games here see an older window than the app would.

Usage, from analysis/mentation_eval, on a data directory whose steps and
features were built by this checkout (node build-steps.js DIR, node
build-features.js DIR) from the extract the confirmation used:

    .venv/bin/python two_stage_window.py DIR CONFIRM_JSON OUT_JSON

CONFIRM_JSON is the confirmation's private output, whose manifest names the
confirming games.
"""
from __future__ import annotations

import json
import pathlib
import re
import sys

import numpy as np

HERE = pathlib.Path(__file__).resolve().parent
REPO = HERE.parent.parent
sys.path.insert(0, str(HERE))
import evaluate as ev  # noqa: E402
import jump_landing as jl  # noqa: E402
import optional_jumps as oj  # noqa: E402
import two_stage_confirm as tc  # noqa: E402

BOOTSTRAP = 2000
SEED = 20261224
LEVEL = 0.95
FITS = ("all training games", "readout window")


def readout_window_rule() -> tuple[int, float]:
    """next-move.js's window cap and logit share, read from the file the app runs."""
    text = (REPO / "next-move.js").read_text()
    cap = re.search(r"^const NEXT_MOVE_POSITION_CAP = (\d+);$", text, flags=re.M)
    share = re.search(r"^const NEXT_MOVE_LOGIT_SHARE = ([0-9.]+);$", text, flags=re.M)
    if cap is None or share is None:
        raise ValueError("next-move.js no longer defines NEXT_MOVE_POSITION_CAP and NEXT_MOVE_LOGIT_SHARE as numbers")
    return int(cap.group(1)), float(share.group(1))


def window_mask(game: np.ndarray, train: np.ndarray, cap: int, share: float) -> np.ndarray:
    """The rows the readout's logit would fit on, from the training games
    alone: the newest whole games whose rows total at most ``cap``
    (nextMoveRecentWindow), then the older ``share`` of them by count
    (nextMoveFitSplit). ``game`` is each row's game (its finish time)."""
    games, counts = np.unique(game[train], return_counts=True)
    kept = 0
    total = 0
    for c in counts[::-1]:
        if total + c > cap:
            break
        total += c
        kept += 1
    window = games[len(games) - kept:]
    logit = window[:int(np.floor(len(window) * share))]
    return train & np.isin(game, logit)


def summarize(parts: dict[str, dict]) -> dict:
    """Pooled log-loss, top-1, and both contrasts with a 95% interval from
    paired resamples of the scored games; no contrast is a test here."""
    out = tc.contrasts(parts, np.random.default_rng(SEED), BOOTSTRAP, LEVEL)
    for c in out["contrasts"].values():
        c["intervalBelowZero"] = c.pop("confirmed")
    return out


def main(data_dir: pathlib.Path, confirm_json: pathlib.Path, out_json: pathlib.Path) -> None:
    if out_json.exists():
        raise FileExistsError(f"{out_json} exists")
    cap, share = readout_window_rule()
    confirmation = json.loads(confirm_json.read_text())
    confirming = {(key, int(e)) for key, e in confirmation["manifest"]["confirming"]}
    rows_by_key = ev.load(data_dir)
    split = tc.masks(rows_by_key, confirming)
    parts: dict[str, dict[str, dict]] = {fit: {} for fit in FITS}
    per_size: dict[str, dict] = {}
    for key in tc.KEYS:
        rows = rows_by_key[key]
        train, test = split[key]
        window = window_mask(rows.game, train, cap, share)
        base_x, _, _, row_of = ev.logit_features(rows)
        prev_ctx, local_far_ctx, has_local, has_far, is_jump_ctx = oj.build_context_features(rows)
        gate_x = oj.build_jump_gate_matrix(np.hstack([prev_ctx, local_far_ctx]), row_of, is_jump_ctx)
        lf = jl.build_jump_landing_features(rows)
        if not np.array_equal(lf["is_jump_cand"], is_jump_ctx):
            raise RuntimeError(f"{key}: jump candidate mask differs between optional_jumps and jump_landing")
        landing_x = (lf["payoff_x"], lf["frontier_x"], lf["trajectory_x"])
        width = ev.WIDTHS[key]
        dist = np.maximum(np.abs(rows.index % width - rows.prev_index % width),
                          np.abs(rows.index // width - rows.prev_index // width))
        per_size[key] = {}
        for fit, fit_rows in zip(FITS, (train, window)):
            scorable = fit_rows & (rows.target >= 0)
            parts[fit][key] = tc.score_size(rows, base_x, gate_x, landing_x, row_of, lf["is_jump_cand"],
                                            has_local, has_far, fit_rows, test)
            per_size[key][fit] = {
                "fitGames": int(len(np.unique(rows.game[fit_rows]))),
                "fitScorableMoves": int(scorable.sum()),
                "fitJumps": int((scorable & (dist >= ev.JUMP_DIST)).sum()),
            } | summarize({key: parts[fit][key]})
        print(f"{key}: " + "; ".join(
            f"{fit} ({per_size[key][fit]['fitScorableMoves']} moves): hybrid minus base "
            f"{per_size[key][fit]['contrasts']['hybrid minus base']['nllChange']:+.4f}" for fit in FITS), flush=True)
    report = {
        "question": "the hybrid two-stage model's gain when fitted on the readout's window",
        "confirmation": "reference/two-stage-confirm-result-2026-12-24.md",
        "windowPositions": cap, "logitShare": share, "bootstrap": BOOTSTRAP, "seed": SEED, "level": LEVEL,
        "stepsSha256": rows_by_key[tc.KEYS[0]].steps_sha256,
        "featureSources": rows_by_key[tc.KEYS[0]].feature_sources,
        "perSize": per_size,
        "pooled": {fit: summarize(parts[fit]) for fit in FITS},
    }
    oj.publish(out_json, json.dumps(report, indent=1) + "\n")
    for fit in FITS:
        for name, c in report["pooled"][fit]["contrasts"].items():
            print(f"{fit}: {name} {c['nllChange']:+.4f} [{c['interval'][0]:+.4f}, {c['interval'][1]:+.4f}] "
                  f"top-1 {c['top1Change']:+.4f}")


if __name__ == "__main__":
    if len(sys.argv) != 4:
        raise SystemExit(__doc__)
    main(pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2]), pathlib.Path(sys.argv[3]))
