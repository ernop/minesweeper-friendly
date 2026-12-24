"""Checks next-move-hybrid.js's jump-gate and landing columns against the
Python harness that confirmed the hybrid model, on the rows bench-hybrid.js
fitted: for every candidate of those games, the 22 gate columns
(optional_jumps.build_context_features through build_jump_gate_matrix) and
the 31 landing columns (jump_landing.build_jump_landing_features), as
float32, and which candidates are jumps. Prints, per column, how many values
differ and the largest difference; raises if any column differs by more
than TOLERANCE, any value is not finite, or any jump flag differs. Writes
the per-column counts to OUT_JSON.

Usage, from analysis/mentation_eval:

    .venv/bin/python next_move_hybrid_check.py DATA_DIR BENCH_DIR OUT_JSON
"""
from __future__ import annotations

import json
import pathlib
import sys

import numpy as np

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import evaluate as ev  # noqa: E402
import jump_landing as jl  # noqa: E402
import optional_jumps as oj  # noqa: E402

# float32 values from log1p, log, hypot and division in two languages: one
# float32 step at the largest magnitude here (|log(15)| < 3).
TOLERANCE = 1e-6
NAMES = oj.ALL_CONTEXT_FEATURES + jl.ALL_LANDING_FEATURES


def check_size(rows: ev.Rows, bench_dir: pathlib.Path) -> dict:
    prefix = rows.key.replace("/", "_").replace("@", "_")
    bench = json.loads((bench_dir / f"{prefix}.bench.json").read_text())
    if bench["key"] != rows.key:
        raise ValueError(f"{prefix}.bench.json is for {bench['key']}")
    used = np.array(bench["usedGameEndedAt"], dtype=np.int64)
    sel = np.flatnonzero(np.isin(rows.game, used))
    if len(np.unique(rows.game[sel])) != len(used) or len(sel) != bench["positions"]:
        raise ValueError(f"{rows.key}: the bench's games are not these rows")
    cand = np.concatenate([np.arange(rows.offsets[r], rows.offsets[r + 1]) for r in sel])
    if len(cand) != bench["candidates"]:
        raise ValueError(f"{rows.key}: {len(cand)} candidates here, {bench['candidates']} in the bench")

    row_of = np.repeat(np.arange(len(rows.k)), np.diff(rows.offsets))
    prev_ctx, local_far_ctx, _, _, is_jump = oj.build_context_features(rows)
    gate = oj.build_jump_gate_matrix(np.hstack([prev_ctx, local_far_ctx]), row_of, is_jump)
    lf = jl.build_jump_landing_features(rows)
    want = np.hstack([gate, lf["payoff_x"], lf["frontier_x"], lf["trajectory_x"]])[cand]
    got = np.fromfile(bench_dir / f"{prefix}.hybrid-cols.f32", dtype=np.float32).reshape(len(cand), len(NAMES))
    jumps = np.fromfile(bench_dir / f"{prefix}.is-jump.u8", dtype=np.uint8).astype(bool)
    jump_diff = int((jumps != is_jump[cand]).sum())
    for name, values in (("next-move-hybrid.js", got), ("the harness", want)):
        bad = int((~np.isfinite(values)).sum())
        if bad:
            raise ValueError(f"{rows.key}: {bad} non-finite values from {name}")
    diff = np.abs(got.astype(np.float64) - want.astype(np.float64))
    columns = {name: {"differ": int((diff[:, j] > 0).sum()), "maxDiff": float(diff[:, j].max())}
               for j, name in enumerate(NAMES)}
    return {"candidates": int(len(cand)), "jumpCandidates": int(is_jump[cand].sum()), "jumpFlagsDiffer": jump_diff,
            "valuesDiffer": int((diff > 0).sum()), "maxDiff": float(diff.max()), "columns": columns}


def main(data_dir: pathlib.Path, bench_dir: pathlib.Path, out_json: pathlib.Path) -> None:
    if out_json.exists():
        raise FileExistsError(f"{out_json} exists")
    rows_by_key = ev.load(data_dir)
    failed = []
    report = {"tolerance": TOLERANCE, "sizes": {}}
    for key in oj.KEYS:
        r = check_size(rows_by_key[key], bench_dir)
        report["sizes"][key] = r
        worst = sorted(((c["maxDiff"], n, c["differ"]) for n, c in r["columns"].items() if c["differ"]), reverse=True)[:4]
        print(f"{key}: {r['candidates']} candidates ({r['jumpCandidates']} jumps), jump flags differ {r['jumpFlagsDiffer']}, "
              f"values differ {r['valuesDiffer']}, largest {r['maxDiff']:.3g}; worst columns {worst}")
        if r["jumpFlagsDiffer"] or r["maxDiff"] > TOLERANCE:
            failed.append(key)
    oj.publish(out_json, json.dumps(report, indent=1) + "\n")
    if failed:
        raise SystemExit(f"next-move-hybrid.js differs from the harness on {failed}")
    print("next_move_hybrid_check: every column within", TOLERANCE)


if __name__ == "__main__":
    if len(sys.argv) != 4:
        raise SystemExit(__doc__)
    main(pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2]), pathlib.Path(sys.argv[3]))
