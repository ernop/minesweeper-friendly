"""Tests for two_stage_confirm.py on hand-built inventories, rows, and synthetic fits.

Usage: .venv/bin/python test_two_stage_confirm.py
"""
from __future__ import annotations

import hashlib
import pathlib
import re
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from types import SimpleNamespace

import numpy as np

import evaluate as ev
import jump_landing as jl
import optional_jumps as oj
import test_two_stage_jumps as tt
import two_stage_confirm as c
import two_stage_jumps as ts

BEG, INT, EXP = "9x9/10@standard", "16x16/40@standard", "30x16/99@standard"


def utc_ms(*args: int) -> int:
    return int(datetime(*args, tzinfo=timezone.utc).timestamp() * 1000)


def raises(fn, *args, match: str = "") -> None:
    try:
        fn(*args)
    except (ValueError, FileExistsError) as error:
        assert match in str(error), str(error)
        return
    raise AssertionError(f"{fn.__name__} did not raise")


def test_constants_and_days() -> None:
    assert c.CUTOFF_MS == utc_ms(2026, 12, 16, 8)
    assert c.KEYS == (BEG, INT, EXP)
    assert c.INTERVAL_LEVEL == 0.975
    # The finish day turns at 04:00 PST, whatever offset a game recorded.
    assert c.finish_day(utc_ms(2026, 12, 16, 11, 59)) == "2026-12-15"
    assert c.finish_day(utc_ms(2026, 12, 16, 12, 0)) == "2026-12-16"
    assert c.end_time("2026-12-16") == utc_ms(2026, 12, 17, 12)


def test_endpoint() -> None:
    days = ["2026-12-16"] * 150 + ["2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20", "2026-12-21"] + ["2026-12-22"] * 45
    assert c.endpoint(days, 200, 7) == "2026-12-22"
    assert c.endpoint(days + ["2026-12-23"] * 50, 200, 7) == "2026-12-22"
    raises(c.endpoint, days[:-1], 200, 7, match="the frozen spec needs 200 over 7")
    raises(c.endpoint, ["2026-12-16"] * 500, 200, 7, match="over 1 finish days")


def test_candidates_from_inventory() -> None:
    extract = {"traces": [[BEG, c.CUTOFF_MS - 1, "win"], [INT, c.CUTOFF_MS, "loss"], [EXP, c.CUTOFF_MS + 5, "win"],
                          ["9x9/10@lucky", c.CUTOFF_MS + 9, "win"], [BEG, c.CUTOFF_MS + 2, "win"]]}
    traced = c.traced_standard(extract)
    assert traced == {(BEG, c.CUTOFF_MS - 1), (INT, c.CUTOFF_MS), (EXP, c.CUTOFF_MS + 5), (BEG, c.CUTOFF_MS + 2)}
    assert c.candidates(traced) == [(INT, c.CUTOFF_MS), (BEG, c.CUTOFF_MS + 2), (EXP, c.CUTOFF_MS + 5)]


def test_check_closed() -> None:
    good = {"oneReadTransaction": True, "extractedAtMs": 1001, "skippedPending": {"records": 0, "traces": 0}}
    c.check_closed(good, 1000)
    raises(c.check_closed, good | {"oneReadTransaction": False}, 1000, match="one transaction")
    raises(c.check_closed, good | {"extractedAtMs": 1000}, 1000, match="not after the endpoint's end")
    raises(c.check_closed, good | {"skippedPending": {"records": 1, "traces": 0}}, 1000, match="as pending")


def test_steps_games_and_rows() -> None:
    traced = {(BEG, 10), (BEG, 20), (EXP, 30), (EXP, 40)}
    listed = [{"key": BEG, "endedAt": 10, "status": "replayed", "rows": 2},
              {"key": BEG, "endedAt": 20, "status": "replayed", "rows": 0},
              {"key": EXP, "endedAt": 30, "status": "layout-mismatch", "rows": 0},
              {"key": EXP, "endedAt": 40, "status": "replayed", "rows": 3}]
    steps_games = {"stepsSha256": "abc", "games": listed}
    games = c.check_steps_games(steps_games, traced)
    assert set(games) == traced
    raises(c.check_steps_games, steps_games, traced | {(INT, 50)}, match="lacks 1")
    raises(c.check_steps_games, steps_games, traced - {(BEG, 10)}, match="1 games the extract does not trace")
    raises(c.check_steps_games, {"stepsSha256": "abc", "games": listed + listed[:1]}, traced, match="twice")

    rows = {BEG: SimpleNamespace(game=np.array([10, 10]), steps_sha256="abc"),
            EXP: SimpleNamespace(game=np.array([40, 40, 40]), steps_sha256="abc")}
    c.check_rows(rows, steps_games, games)
    raises(c.check_rows, rows | {BEG: SimpleNamespace(game=np.array([10, 10]), steps_sha256="other")},
           steps_games, games, match="not the file steps-games.json was written with")
    raises(c.check_rows, rows | {EXP: SimpleNamespace(game=np.array([40, 40]), steps_sha256="abc")},
           steps_games, games, match="row counts")
    raises(c.check_rows, rows | {EXP: SimpleNamespace(game=np.array([30, 40, 40, 40]), steps_sha256="abc")},
           steps_games, games, match="1 games")


def test_masks() -> None:
    # Beginner games end at 100, 200, 300 (started 50 earlier); Expert at 250, 400.
    beg = SimpleNamespace(key=BEG, game=np.array([100, 100, 200, 300, 300]), start=np.array([50, 50, 150, 250, 250]))
    exp = SimpleNamespace(key=EXP, game=np.array([250, 400, 400]), start=np.array([180, 350, 350]))
    split = c.masks({BEG: beg, EXP: exp}, {(BEG, 300), (EXP, 400)})
    # The earliest confirming start is 250: games that ended before it train, the confirming games score.
    assert split[BEG][0].tolist() == [True, True, True, False, False]
    assert split[BEG][1].tolist() == [False, False, False, True, True]
    assert split[EXP][0].tolist() == [False, False, False]  # ended at 250, not before the earliest start
    assert split[EXP][1].tolist() == [False, True, True]
    raises(c.masks, {BEG: beg, EXP: exp}, {(BEG, 300), (EXP, 999)}, match="1 confirming games have no rows")


def test_contrasts() -> None:
    def part(games, base, full, hybrid):
        return {"games": np.array(games),
                **{n: {"nll": np.array(v, dtype=float), "top1": np.array([x < 1 for x in v])}
                   for n, v in ((c.BASE, base), (c.FULL, full), (c.HYBRID, hybrid))}}
    parts = {BEG: part([1, 1, 2], [1.4, 1.2, 1.6], [1.2, 1.1, 1.3], [1.1, 1.0, 1.2]),
             EXP: part([3, 4, 4, 5], [1.5, 0.9, 1.1, 1.3], [1.3, 0.8, 1.0, 1.2], [1.2, 0.7, 0.9, 1.1])}
    out = c.contrasts(parts, np.random.default_rng(7), 400, 0.975)
    assert out["scoredGames"] == 5 and out["moves"] == 7
    assert np.isclose(out["nll"][c.HYBRID], np.mean([1.1, 1.0, 1.2, 1.2, 0.7, 0.9, 1.1]))
    vs_full = out["contrasts"]["hybrid minus +gate + landing"]
    assert np.isclose(vs_full["nllChange"], -0.1) and vs_full["level"] == 0.975
    # Every move is 0.1 better, so every resample is too.
    assert np.allclose(vs_full["interval"], [-0.1, -0.1]) and vs_full["confirmed"]
    vs_base = out["contrasts"]["hybrid minus base"]
    assert vs_base["interval"][0] <= vs_base["nllChange"] <= vs_base["interval"][1] and vs_base["confirmed"]
    # A contrast whose interval reaches 0 is not confirmed; the 97.5% interval is wider than the 95% one.
    mixed = {BEG: part([1, 2, 3, 4], [1, 1, 1, 1], [1, 1, 1, 1], [0.5, 1.4, 0.8, 1.2])}
    wide = c.contrasts(mixed, np.random.default_rng(3), 2000, 0.975)["contrasts"]["hybrid minus +gate + landing"]
    narrow = c.contrasts(mixed, np.random.default_rng(3), 2000, 0.95)["contrasts"]["hybrid minus +gate + landing"]
    assert not wide["confirmed"] and wide["interval"][0] <= narrow["interval"][0] and narrow["interval"][1] <= wide["interval"][1]
    # The confirmation's level is two-sided 97.5% (Bonferroni over the two
    # contrasts): tails of 1.25% each, taken here from the same resamples of
    # the games. These eight one-move games confirm at 95% but not at 97.5%,
    # so a 95% interval labeled 97.5% fails.
    assert c.INTERVAL_LEVEL == 0.975
    d = np.array([0.18, -0.37, -0.69, 0.07, -0.42, -0.2, -0.41, 0.14])
    close = {BEG: part(list(range(1, 9)), [1.0] * 8, [1.0] * 8, (1 + d).tolist())}
    draws = d[np.random.default_rng(3).integers(0, 8, size=(2000, 8))].mean(axis=1)
    for level, tails, confirmed in ((0.975, [0.0125, 0.9875], False), (0.95, [0.025, 0.975], True)):
        got = c.contrasts(close, np.random.default_rng(3), 2000, level)["contrasts"]["hybrid minus +gate + landing"]
        assert np.allclose(got["interval"], np.quantile(draws, tails)) and got["confirmed"] is confirmed, (level, got)
    raises(c.contrasts, {}, np.random.default_rng(1), 10, 0.975, match="no scored game")


def test_score_size_matches_the_exploratory_hybrid() -> None:
    """On the exploratory test's synthetic games and split, the confirmation's
    three models give the per-move log-loss of two_stage_jumps.py's base,
    +gate + landing, and hybridFullGate exactly."""
    rows, base_x, row_of = synthetic_rows()
    original = ev.logit_features
    try:
        ev.logit_features = lambda _rows: (base_x, ["chord", "fresh", "level", "noise"], ["g"] * 4, row_of)
        part, _, _ = ts.evaluate_size(rows)
    finally:
        ev.logit_features = original
    test = ev.split_games(rows)
    prev_ctx, local_far_ctx, has_local, has_far, is_jump_ctx = oj.build_context_features(rows)
    gate_x = oj.build_jump_gate_matrix(np.hstack([prev_ctx, local_far_ctx]), row_of, is_jump_ctx)
    lf = jl.build_jump_landing_features(rows)
    mine = c.score_size(rows, base_x, gate_x, (lf["payoff_x"], lf["frontier_x"], lf["trajectory_x"]), row_of,
                        lf["is_jump_cand"], has_local, has_far, ~test, test)
    assert np.array_equal(mine["games"], part["games"])
    for name, theirs in ((c.BASE, "base"), (c.FULL, "+gate + landing"), (c.HYBRID, "hybridFullGate")):
        assert np.allclose(mine[name]["nll"], part["choice"][theirs]["nll"], rtol=0, atol=1e-12), name
        assert np.array_equal(mine[name]["top1"], part["choice"][theirs]["top1"]), name


def synthetic_rows():
    """The 15 synthetic games of test_two_stage_jumps's end-to-end test."""
    rev, flg, chd = ev.KINDS.index("reveal"), ev.KINDS.index("flag"), ev.KINDS.index("chord")
    cell = tt.cell9
    rng = np.random.default_rng(20261227)
    records = []
    for g in range(1, 16):
        end_t, start_t = g * 1000, g * 1000 - 400
        records.append({"game": end_t, "start": start_t, "k": 1, "prev": cell(1, 1), "index": cell(2, 1), "target": 0,
                        "prev_opened": 3, "prev_opened_zeros": 1,
                        "cands": [(cell(2, 1), chd, 0, 0, 3), (cell(1, 2), rev, 4, 1, 0)]})
        records.append({"game": end_t, "start": start_t, "k": 2, "prev": cell(2, 1), "trail0": cell(1, 1),
                        "index": cell(7, 1), "target": 0, "prev_opened": 1, "prev_opened_zeros": 0, "prev_gap": 240.0,
                        "cands": [(cell(7, 1), chd, 0, 0, 4), (cell(8, 8), rev, 6, 1, 0)]})
        records.append({"game": end_t, "start": start_t, "k": 3, "prev": cell(7, 1), "trail0": cell(2, 1),
                        "index": cell(6, 1), "target": 0, "prev_opened": 2, "prev_opened_zeros": 0, "prev_gap": 180.0,
                        "cands": [(cell(6, 1), chd, 0, 0, 2), (cell(7, 2), rev, 3, 0, 0), (cell(1, 7), rev, 5, 1, 0),
                                  (cell(0, 8), rev, 8, 1, 0)]})
        records.append({"game": end_t, "start": start_t, "k": 4, "prev": cell(6, 1), "trail0": cell(7, 1),
                        "index": cell(1, 7), "target": 1, "prev_opened": 0, "prev_opened_zeros": 0, "prev_gap": 700.0,
                        "prev_kind": 1,
                        "cands": [(cell(5, 1), flg, 5, 1, 0), (cell(1, 7), chd, 0, 0, 4), (cell(0, 8), rev, 7, 1, 0)]})
        m5_target = 2 if g % 2 == 0 else 0
        m5_cands = [(cell(2, 7), rev, 1, 0, 0), (cell(1, 6), flg, 4, 0, 0), (cell(6, 7), chd, 0, 0, 3),
                    (cell(8, 2), rev, 6, 1, 0)]
        records.append({"game": end_t, "start": start_t, "k": 5, "prev": cell(1, 7), "trail0": cell(6, 1),
                        "index": m5_cands[m5_target][0], "target": m5_target, "prev_opened": 1, "prev_opened_zeros": 0,
                        "prev_gap": 420.0, "cands": m5_cands})
    rows = tt.make_rows(BEG, records)
    row_of = np.repeat(np.arange(len(records)), np.diff(rows.offsets))
    base_x = np.column_stack([(rows.c_kind == chd).astype(np.float32), (rows.c_age == 0).astype(np.float32),
                              (rows.c_level > 0).astype(np.float32),
                              rng.normal(scale=0.1, size=len(rows.c_index)).astype(np.float32)])
    return rows, base_x, row_of


def test_count_candidate_days() -> None:
    import two_stage_count as tc
    cut = c.CUTOFF_MS
    later = utc_ms(2026, 12, 17, 12, 30)
    traces = [{"mode": BEG, "endedAt": cut, "outcome": "win"},
              {"mode": INT, "endedAt": later, "outcome": "loss"},
              {"mode": EXP, "endedAt": cut - 1, "outcome": "win"},  # before the cutoff
              {"mode": "9x9/10@lucky", "endedAt": cut + 3, "outcome": "win"},  # not Standard
              {"mode": INT, "endedAt": cut + 11, "outcome": "win", "evaluationPending": True}]
    assert tc.candidate_days(traces, c.KEYS, c.CUTOFF_MS) == (["2026-12-15", "2026-12-17"], 1)


def test_check_bound() -> None:
    files = {"history.json": "1" * 64, "traces.jsonl.gz": "2" * 64}
    frozen = {rel: f"{i:064x}" for i, rel in enumerate(c.PINNED)}
    assert set(c.STEPS_CODE) <= set(c.PINNED)
    assert c.EXTRACT_CODE in c.PINNED
    extract = {"files": files, "code": {c.EXTRACT_CODE: frozen[c.EXTRACT_CODE]}}
    steps_games = {"tracesSha256": files["traces.jsonl.gz"], "code": {rel: frozen[rel] for rel in c.STEPS_CODE}}

    # Only the hashes of the history bytes the rows were parsed from and of
    # the feature code they name are read.
    features = {rel: frozen[rel] for rel in ev.FEATURE_SOURCES}

    def parsed(history: str = files["history.json"], sources: dict[str, str] = features) -> SimpleNamespace:
        return SimpleNamespace(history_sha256=history, feature_sources=sources)

    rows = {"9x9/10@standard": parsed(), "30x16/99@standard": parsed()}
    c.check_bound(extract, steps_games, rows, frozen)
    raises(c.check_bound, extract, steps_games, rows | {"30x16/99@standard": parsed("0" * 64)}, frozen,
           match="30x16/99@standard: history.json is not the file the extract wrote")
    raises(c.check_bound, extract, steps_games,
           rows | {"9x9/10@standard": parsed(sources=features | {"next-move.js": "0" * 64})}, frozen,
           match="9x9/10@standard: the rows name feature code other than the frozen code")
    raises(c.check_bound, extract | {"code": {c.EXTRACT_CODE: "0" * 64}}, steps_games, rows, frozen,
           match="taken by code other than the frozen extractor")
    raises(c.check_bound, extract, steps_games | {"tracesSha256": "0" * 64}, rows, frozen,
           match="built from other traces")
    stale = dict(steps_games["code"], **{"next-move.js": "0" * 64})
    raises(c.check_bound, extract, steps_games | {"code": stale}, rows, frozen, match="'next-move.js'")
    short = {k: v for k, v in steps_games["code"].items() if k != "coach.js"}
    raises(c.check_bound, extract, steps_games | {"code": short}, rows, frozen, match="'coach.js'")


def test_check_frozen() -> None:
    code = {rel: (c.REPO / rel).read_bytes() for rel in c.PINNED}
    lines = [f"- `{rel}` `{hashlib.sha256(raw).hexdigest()}`" for rel, raw in code.items()]
    assert c.check_frozen("\n".join(lines) + "\n", code) == {rel: hashlib.sha256(raw).hexdigest()
                                                             for rel, raw in code.items()}
    raises(c.check_frozen, "\n".join(lines[1:]) + "\n", code, match="pins")
    raises(c.check_frozen, "\n".join(lines) + "\n", code | {c.PINNED[-1]: b"changed"}, match="pinned code differs")


def test_run_from_snapshot() -> None:
    """The script run on a copy of the repository: the pins are checked on
    the bytes read, and main runs from the snapshot of those bytes, not from
    the checkout (a changed pinned file is refused before anything runs)."""
    with tempfile.TemporaryDirectory() as tmp:
        repo = pathlib.Path(tmp) / "repo"
        code = {rel: (c.REPO / rel).read_bytes() for rel in c.PINNED}
        for rel, raw in code.items():
            (repo / rel).parent.mkdir(parents=True, exist_ok=True)
            (repo / rel).write_bytes(raw)
        spec = repo / c.SPEC.relative_to(c.REPO)
        spec.parent.mkdir(parents=True)
        spec.write_text("".join(f"- `{rel}` `{hashlib.sha256(raw).hexdigest()}`\n" for rel, raw in code.items()))
        git = ["git", "-C", str(repo), "-c", "user.name=test", "-c", "user.email=test@example.invalid"]
        subprocess.run(git + ["init", "-q"], check=True)
        subprocess.run(git + ["add", "-A"], check=True)
        subprocess.run(git + ["commit", "-qm", "freeze"], check=True)
        out = pathlib.Path(tmp) / "out.json"
        out.write_text("{}")
        script = repo / "analysis" / "mentation_eval" / "two_stage_confirm.py"
        run = subprocess.run([sys.executable, str(script), tmp, str(out)], capture_output=True, text=True)
        assert run.returncode != 0 and "exists: the confirmation runs once" in run.stderr, run.stderr
        frames = re.findall(r'File "([^"]+)", line \d+, in main', run.stderr)
        assert frames and all("two-stage-confirm-" in f and not f.startswith(str(repo)) for f in frames), run.stderr
        script.write_bytes(code[c.PINNED[0]] + b"\n")
        run = subprocess.run([sys.executable, str(script), tmp, str(out)], capture_output=True, text=True)
        assert run.returncode != 0 and "pinned code differs" in run.stderr, run.stderr


def test_extract_runs_from_snapshot() -> None:
    """Run as a script, the extractor's main runs from its private copy (the
    bytes whose hash extract.json records), not from the file on disk."""
    with tempfile.TemporaryDirectory() as tmp:
        script = c.REPO / c.EXTRACT_CODE
        missing = pathlib.Path(tmp) / "absent.sqlite"
        run = subprocess.run([sys.executable, str(script), str(missing), str(pathlib.Path(tmp) / "out")],
                             capture_output=True, text=True)
        assert run.returncode != 0 and "unable to open database file" in run.stderr, run.stderr
        frames = re.findall(r'File "([^"]+)", line \d+, in main', run.stderr)
        assert frames and all("extract-idb-" in f for f in frames), run.stderr


def main() -> None:
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print(f"ok  {name}")
    print("test_two_stage_confirm: all passed")


if __name__ == "__main__":
    main()
