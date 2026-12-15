"""Tests for stall_confirm.py and stall_confirm_count.py on hand-built games.

Usage (from analysis/mentation_eval): .venv/bin/python test_stall_confirm.py
"""
from __future__ import annotations

import gzip
import hashlib
import pathlib
import re
import subprocess
import sys
import tempfile
from datetime import datetime, timezone

import numpy as np

import stall_confirm as sc
import stall_next_move as sn
import test_stall_next_move as tsn
import two_stage_confirm as tsc
import two_stage_count as tc

INT, EXP = sn.KEYS
BEG = "9x9/10@standard"


def utc_ms(*args: int) -> int:
    return int(datetime(*args, tzinfo=timezone.utc).timestamp() * 1000)


def raises(fn, *args, match: str = "") -> None:
    try:
        fn(*args)
    except (ValueError, KeyError, RuntimeError, FileExistsError) as e:
        assert match in str(e), e
        return
    raise AssertionError(f"expected an error with {match!r}")


def test_constants() -> None:
    assert sc.CUTOFF_MS == utc_ms(2026, 12, 17, 8) and sc.KEYS == (INT, EXP) and sc.T_MS == 2000
    assert sc.CONTRASTS == (("M2", "M0"), ("M2", "M1")) and sc.DESCRIPTIVE == ("M1", "M0")
    assert sc.INTERVAL_LEVEL == 1 - 0.05 / 2 and sc.BOOTSTRAP == sn.sl.BOOTSTRAP == 2000
    assert sc.SEED not in (sn.SEED, sn.CONTROL_SEED, tsc.SEED) and sc.MIN_SCORED_DAYS == 10
    # Every file the two-stage checks rest on is pinned here too, and nothing twice.
    assert set(tsc.PINNED) <= set(sc.PINNED) and len(set(sc.PINNED)) == len(sc.PINNED)
    assert sc.STALL_CURSOR_CODE in sc.PINNED and sc.SPEC.name == "live-stall-next-move-2026-12-15.md"


def test_candidates() -> None:
    cut = sc.CUTOFF_MS
    traced = {(INT, cut + 5), (EXP, cut), (BEG, cut + 1), (INT, cut - 1), (EXP, cut + 2)}
    assert sc.candidates(traced) == [(EXP, cut), (EXP, cut + 2), (INT, cut + 5)]


def test_count_candidate_days() -> None:
    cut = sc.CUTOFF_MS
    traces = [{"mode": BEG, "endedAt": cut + 1},  # not Intermediate or Expert
              {"mode": INT, "endedAt": utc_ms(2026, 12, 18, 12, 30)},
              {"mode": EXP, "endedAt": cut - 1},  # before the cutoff
              {"mode": EXP, "endedAt": cut},
              {"mode": INT, "endedAt": cut + 11, "evaluationPending": True}]
    assert tc.candidate_days(traces, sc.KEYS, cut) == (["2026-12-18", "2026-12-16"], 1)


def cut_entry(unfocused: int = 0, off: int = 0, n: int = 2) -> dict:
    return {2000: [unfocused, off, 0.5, 0.5, [[0, 0]] * n]}


def test_stalled() -> None:
    # Games end 100 (training), 200 (neither), 300 and 400 (confirming); the
    # game ending 200 is the no-page-state game.
    rows = tsn.fake_rows([[1, 2], [3, 4], [5, 6], [7, 8], [9, 10], [11, 12], [13]],
                         [0, 1, 0, -1, 1, 0, 0], [100, 100, 200, 300, 300, 400, 400], [1, 2, 1, 1, 2, 1, 2],
                         [0, 1, 0, 0, 3, 0, 11])
    rows.start = np.array([50, 50, 150, 250, 250, 350, 350])
    train = rows.game < 250
    test = rows.game >= 300
    cursor = {0: [2500, cut_entry()], 1: [2600, cut_entry(unfocused=1000)], 3: [3000, cut_entry()],
              4: [2100, cut_entry()], 5: [2200, cut_entry(off=999)], 6: [2300, cut_entry(n=1)]}
    base = np.arange(13, dtype=np.float64)
    train_d, test_d, left = sc.stalled(rows, base, cursor, np.array([200]), train, test)
    assert train_d["rows"].tolist() == [0] and test_d["rows"].tolist() == [4, 5]
    assert left == {"not scorable": 2, "unfocused 1 s or more": 1, "off board 1 s or more": 0,
                    "no page state": {"games": 1, "trainingMoves": 1, "confirmingMoves": 0}}
    assert test_d["x"][:, 0].tolist() == [8, 9, 10, 11]
    # No confirming stalled move: no confirming design; no training stalled move: an error.
    quiet_test = {i: c for i, c in cursor.items() if i not in (4, 5)}
    assert sc.stalled(rows, base, quiet_test, np.array([200]), train, test)[1] is None
    raises(sc.stalled, rows, base, {i: c for i, c in cursor.items() if i != 0}, np.array([200]), train, test,
           match="no training stalled move")
    rows.start = np.array([50, 50, 150, 99, 99, 350, 350])
    raises(sc.stalled, rows, base, cursor, np.array([200]), train, test, match="ended after a held-out game began")


def parts_from(rng: np.random.Generator) -> tuple[dict, dict]:
    """Synthetic training and confirming designs per size, with their
    stall_next_move.evaluate_cut inputs for the same data."""
    designs, per_key = {}, {}
    for key in sn.KEYS:
        train, test, control = tsn.synthetic(rng, 500), tsn.synthetic(rng, 240), tsn.synthetic(rng, 500)
        control["x"] = control["x"][:, :1 + len(sn.STALL_NAMES)]
        test["rows"] = np.arange(240)
        designs[key] = (train, test)
        per_key[key] = {"train": {2000: train}, "test": {2000: test}, "control": {2000: control},
                        "rows": tsn.SimpleNamespace(game=np.arange(240)), "day": {g: f"d{g % 15}" for g in range(240)},
                        "cursor": {i: [2000.0 + 10.0 * i, {}] for i in range(240)}}
    return designs, per_key


def test_score_size_and_contrasts() -> None:
    designs, per_key = parts_from(np.random.default_rng(3))
    parts = {}
    for key, (train, test) in designs.items():
        parts[key] = sc.score_size(train, test)
        parts[key]["days"] = np.array([f"d{g % 15}" for g in range(240)], dtype=object)
        parts[key]["horizonMs"] = 10.0 * np.arange(240)
    out = sc.contrasts(parts, np.random.default_rng(4))
    # Fitting and scoring match the exploratory study's on the same designs.
    ref = sn.evaluate_cut(per_key, 2000, np.random.default_rng(4))["pooled"]
    for m in sn.MODELS:
        assert np.isclose(out["nll"][m], ref["logLoss"][m]) and np.isclose(out["top1"][m], ref["top1"][m])
    assert np.isclose(out["nll"]["M0 before refit"], ref["logLoss"]["M0 before refit"])
    assert np.isclose(out["nll"]["uniform"], ref["logLoss"]["uniform"])
    assert out["moves"] == 480 and out["days"] == 15
    c = out["contrasts"]
    assert list(c) == ["M2 - M0", "M2 - M1"] and all(v["level"] == sc.INTERVAL_LEVEL for v in c.values())
    assert c["M2 - M1"]["decision"] == sc.CONFIRMED and c["M2 - M1"]["ci"][1] < 0
    assert np.isclose(c["M2 - M1"]["value"], ref["Q2"]["value"])
    assert out["descriptive"]["M1 - M0"]["level"] == sc.DESCRIPTIVE_LEVEL
    assert [b["moves"] for b in out["byHorizon"]] == [100, 200, 180]
    # An interval reaching 0 is not confirmed.
    for p in parts.values():
        p["M2"]["nll"] = p["M0"]["nll"].copy()
    assert sc.contrasts(parts, np.random.default_rng(4))["contrasts"]["M2 - M0"]["decision"] == sc.NOT_CONFIRMED
    # Moves on fewer than MIN_SCORED_DAYS finish days: no interval, neither contrast decided.
    for p in parts.values():
        p["days"] = np.array([f"d{g % (sc.MIN_SCORED_DAYS - 1)}" for g in range(240)], dtype=object)
    few = sc.contrasts(parts, np.random.default_rng(4))
    assert few["days"] == sc.MIN_SCORED_DAYS - 1
    assert all(c["decision"] == sc.INCONCLUSIVE and "ci" not in c for c in few["contrasts"].values())
    assert "ci" not in few["descriptive"]["M1 - M0"]
    # One size alone is pooled as it is; no size with a stalled move leaves every contrast inconclusive.
    one = sc.contrasts({INT: parts[INT]}, np.random.default_rng(4))
    assert one["moves"] == 240 and np.isclose(one["nll"]["M2"], parts[INT]["M2"]["nll"].mean())
    none = sc.contrasts({}, np.random.default_rng(4))
    assert none["moves"] == 0 and none["days"] == 0 and none["nll"] == {} and none["top1"] == {}
    assert all(c == {"moves": 0, "days": 0, "decision": sc.INCONCLUSIVE} for c in none["contrasts"].values())
    assert none["descriptive"]["M1 - M0"] == {"moves": 0, "days": 0}
    assert [b["moves"] for b in none["byHorizon"]] == [0, 0, 0]


def test_power_simulation() -> None:
    import stall_confirm_power as pw
    rng = np.random.default_rng(5)
    games = np.full(30, 40)
    moves = np.r_[np.full(15, 5), np.zeros(15, dtype=np.int64)]
    # Every stalled move gains 0.5 nats: once 10 drawn days hold stalls, the interval is [-0.5, -0.5].
    sure = pw.simulate(games, moves, -0.5 * moves, 800, 20, rng)
    assert sure["confirmed"] + sure["inconclusive"] == 1.0 and sure["confirmed"] > 0.5, sure
    # Only one day ever has stalls: always inconclusive, with one scored day or more drawn copies of it.
    one = np.r_[5, np.zeros(29, dtype=np.int64)]
    rare = pw.simulate(games, one, -0.5 * one, 800, 20, rng)
    assert rare["inconclusive"] == 1.0 and rare["confirmed"] == 0.0, rare
    raises(pw.simulate, np.zeros(30, dtype=np.int64), moves, moves * 0.0, 800, 20, rng, match="do not reach")


def test_build_cursor() -> None:
    """The builder runs from the snapshot root on a private copy of the
    checked traces bytes; other traces are refused before it runs."""
    with tempfile.TemporaryDirectory() as tmp:
        tmp = pathlib.Path(tmp)
        data, work, root = tmp / "data", tmp / "work", tmp / "root"
        for d in (data, work, root / "analysis" / "mentation_eval"):
            d.mkdir(parents=True)
        raw = gzip.compress(b'{"mode": "x"}\n')
        (data / "traces.jsonl.gz").write_bytes(raw)
        # A stand-in builder that records the directory it was given and the bytes it found there.
        (root / sc.STALL_CURSOR_CODE).write_text(
            "const fs = require('fs'); const p = require('path');\n"
            "const dir = process.argv[2];\n"
            "fs.writeFileSync(p.join(dir, 'seen.txt'), dir + ' ' + fs.readFileSync(p.join(dir, 'traces.jsonl.gz')).length);\n")
        extract = {"files": {"traces.jsonl.gz": hashlib.sha256(raw).hexdigest()}}
        sc.build_cursor(data, extract, root, work)
        assert (work / "seen.txt").read_text() == f"{work} {len(raw)}"
        raises(sc.build_cursor, data, {"files": {"traces.jsonl.gz": "0" * 64}}, root, work,
               match="not the file the extract wrote")
        (root / sc.STALL_CURSOR_CODE).write_text("process.exit(3);\n")
        try:
            sc.build_cursor(data, extract, root, work)
        except subprocess.CalledProcessError as e:
            assert e.returncode == 3
        else:
            raise AssertionError("a failing builder must raise")


def test_check_frozen() -> None:
    code = {rel: (sc.REPO / rel).read_bytes() for rel in sc.PINNED}
    lines = [f"- `{rel}` `{hashlib.sha256(raw).hexdigest()}`" for rel, raw in code.items()]
    assert sc.check_frozen("\n".join(lines) + "\n", code) == {rel: hashlib.sha256(raw).hexdigest()
                                                              for rel, raw in code.items()}
    raises(sc.check_frozen, "\n".join(lines[1:]) + "\n", code, match="pins")
    raises(sc.check_frozen, "\n".join(lines) + "\n", code | {sc.PINNED[-1]: b"changed"}, match="pinned code differs")


def test_run_from_snapshot() -> None:
    """The script run on a copy of the repository: the pins are checked on
    the bytes read, and main runs from the snapshot of those bytes, not from
    the checkout (a changed pinned file is refused before anything runs)."""
    with tempfile.TemporaryDirectory() as tmp:
        repo = pathlib.Path(tmp) / "repo"
        code = {rel: (sc.REPO / rel).read_bytes() for rel in sc.PINNED}
        for rel, raw in code.items():
            (repo / rel).parent.mkdir(parents=True, exist_ok=True)
            (repo / rel).write_bytes(raw)
        spec = repo / sc.SPEC.relative_to(sc.REPO)
        spec.parent.mkdir(parents=True, exist_ok=True)
        spec.write_text("".join(f"- `{rel}` `{hashlib.sha256(raw).hexdigest()}`\n" for rel, raw in code.items()))
        git = ["git", "-C", str(repo), "-c", "user.name=test", "-c", "user.email=test@example.invalid"]
        subprocess.run(git + ["init", "-q"], check=True)
        subprocess.run(git + ["add", "-A"], check=True)
        subprocess.run(git + ["commit", "-qm", "freeze"], check=True)
        out = pathlib.Path(tmp) / "out.json"
        out.write_text("{}")
        script = repo / "analysis" / "mentation_eval" / "stall_confirm.py"
        run = subprocess.run([sys.executable, str(script), tmp, str(out)], capture_output=True, text=True)
        assert run.returncode != 0 and "exists: the confirmation runs once" in run.stderr, run.stderr
        frames = re.findall(r'File "([^"]+)", line \d+, in main', run.stderr)
        assert frames and all(sc.SNAPSHOT_PREFIX in f and not f.startswith(str(repo)) for f in frames), run.stderr
        script.write_bytes(code[sc.PINNED[0]] + b"\n")
        run = subprocess.run([sys.executable, str(script), tmp, str(out)], capture_output=True, text=True)
        assert run.returncode != 0 and "pinned code differs" in run.stderr, run.stderr


def main() -> None:
    test_constants()
    test_candidates()
    test_count_candidate_days()
    test_stalled()
    test_score_size_and_contrasts()
    test_power_simulation()
    test_build_cursor()
    test_check_frozen()
    test_run_from_snapshot()
    print("test_stall_confirm: ok")


if __name__ == "__main__":
    main()
