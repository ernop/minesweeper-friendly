"""Unit tests for outcome_teach.py on hand-built synthetic games and sittings.

Never reads real player data.
Usage (from analysis/mentation_eval): .venv/bin/python test_outcome_teach.py
"""

from __future__ import annotations

import gzip
import hashlib
import json
import math
import pathlib
import random
import tempfile

import numpy as np

import corner_clue as cc
import outcome_teach as ot
import test_corner_clue as tcc

MODE = "9x9/10@standard"
MODE_I = "16x16/40@standard"
HOUR = 3_600_000
T0 = 1_790_000_000_000
STATUSES = {"matched": 0, "other-prefix": 0, "loss-on-prefix": 0, "other-digits": 0}


def corner_game(mode: str, pair: str, target: str, mine: bool, gap_ms: int, start: int) -> dict:
    """A traced game reaching the corner prefix; mine means move 5 (C1) hit a mine."""
    time_ms = 3_000 if mine else 40_000
    row = tcc.make_row(mode, start + time_ms, pair, target, gap_ms=gap_ms, pre_gap_ms=250)
    row["move5Survived"] = not mine
    row["outcome"] = "loss" if mine else "win"
    return {"mode": mode, "endedAt": start + time_ms, "timeMs": time_ms, "outcome": row["outcome"],
            "traced": True, "row": row}


def plain_game(mode: str, start: int, traced: bool, time_ms: int = 20_000) -> dict:
    return {"mode": mode, "endedAt": start + time_ms, "timeMs": time_ms, "outcome": "win", "traced": traced, "row": None}


def write_dir(tmp: pathlib.Path, games: list[dict], *, status_extra: dict | None = None,
              extra_traces: list[dict] | None = None, sha_override: str | None = None,
              standard_traces_delta: int = 0, history_edit=None) -> None:
    history: dict[str, list[dict]] = {}
    for g in games:
        history.setdefault(g["mode"], []).append({"endedAt": g["endedAt"], "timeMs": g["timeMs"], "outcome": g["outcome"]})
    if history_edit is not None:
        history_edit(history)
    (tmp / "history.json").write_text(json.dumps(history))
    (tmp / "play-spans.json").write_text("[]")
    traces = [{"mode": g["mode"], "endedAt": g["endedAt"], "events": []} for g in games if g["traced"]]
    traces += extra_traces or []
    traces.append({"mode": "9x9/10@mine-marking", "endedAt": T0 - HOUR, "events": []})
    with gzip.open(tmp / "traces.jsonl.gz", "wt", encoding="utf-8") as fh:
        for t in traces:
            fh.write(json.dumps(t) + "\n")
    rows = [g["row"] for g in games if g["row"] is not None]
    with gzip.open(tmp / "corner-clue.jsonl.gz", "wt", encoding="utf-8") as fh:
        for r in rows:
            fh.write(json.dumps(r) + "\n")
    meta = {
        "standardTraces": sum(1 for t in traces if t["mode"] in cc.WIDTHS) + standard_traces_delta,
        "matched": len(rows),
        "statusCounts": {**STATUSES, "matched": len(rows), **(status_extra or {})},
        "tracesSha256": sha_override or hashlib.sha256((tmp / "traces.jsonl.gz").read_bytes()).hexdigest(),
    }
    (tmp / "corner-clue-meta.json").write_text(json.dumps(meta))


def test_next_opportunity_counts_only_games_started_during() -> None:
    g = lambda gid, start, end: {"gameId": gid, "startedAt": start, "endedAt": end}
    idx = g("i", 1000, 2000)
    early = g("early", 500, 1500)  # still running when idx started: not a candidate, not counted
    during = g("during", 1200, 2600)  # started while idx ran: skipped and counted
    cands = [early, idx, during, g("after", 2000, 3000), g("later", 4000, 5000)]
    nxt, started_during = ot._find_next_opportunity(idx, cands)
    assert nxt["gameId"] == "after" and started_during == 1
    assert ot._find_next_opportunity(idx, [early, idx, during]) == (None, 1)
    assert ot._find_next_opportunity(idx, [early, idx]) == (None, 0)


def synthetic_study(seed: int, sittings: int) -> tuple[list[dict], list[dict]]:
    """Sittings of 9x9 corner games; returns (games, oracle records for 1/1 C1 index games)."""
    rnd = random.Random(seed)
    games: list[dict] = []
    oracle: list[dict] = []
    for s in range(sittings):
        t = T0 + s * HOUR
        seq: list[dict] = []
        for k in range(rnd.randint(2, 5)):
            c1 = rnd.random() < 0.7
            mine = c1 and rnd.random() < 0.35
            game = corner_game(MODE, "1/1", "c1" if c1 else "c2", mine, rnd.randint(200, 900), t)
            seq.append(game)
            t = game["endedAt"] + 5_000
            if s % 4 == 0 and k == 0:
                # A 1/2 corner game between two 1/1 games: another position, so never their next opportunity.
                other = corner_game(MODE, "1/2", "c2", False, 400, t)
                games.append(other)
                t = other["endedAt"] + 5_000
                seq[-1]["interveningAfter"] = 1
            games.append(game)
        for i, game in enumerate(seq):
            if not game["row"]["isC1Reveal"]:
                continue
            nxt = seq[i + 1] if i + 1 < len(seq) else None
            oracle.append({
                "gameId": (MODE, game["endedAt"]),
                "mine": not game["row"]["move5Survived"],
                "returned": nxt is not None,
                "repeat": None if nxt is None else nxt["row"]["isC1Reveal"],
                "gap": None if nxt is None else nxt["row"]["gapMs"],
                "intervening": game.get("interveningAfter", 0) if nxt is not None else None,
            })
    games.sort(key=lambda g: g["endedAt"] - g["timeMs"])
    return games, oracle


def mean_diff(oracle: list[dict], value, keep=lambda o: True) -> float:
    m = [value(o) for o in oracle if o["mine"] and keep(o)]
    s = [value(o) for o in oracle if not o["mine"] and keep(o)]
    return float(np.mean(m)) - float(np.mean(s))


def test_end_to_end_matches_oracle() -> None:
    games, oracle = synthetic_study(seed=7, sittings=60)
    with tempfile.TemporaryDirectory() as td:
        tmp = pathlib.Path(td)
        write_dir(tmp, games)
        data = ot.load_study_data(tmp)
        built = ot.build_index_records(data)
        res = ot.analyze(data)

    by_id = {r["gameId"]: r for r in built["records"]}
    assert set(by_id) == {o["gameId"] for o in oracle}
    for o in oracle:
        r = by_id[o["gameId"]]
        assert r["isMine"] == o["mine"] and (r["next"] is not None) == o["returned"]
        if o["returned"]:
            assert r["next"]["isC1Reveal"] == o["repeat"] and r["next"]["gapMs"] == o["gap"]
            assert r["next"]["interveningTargetCornerGames"] == o["intervening"]
    assert built["excludedUntraced"] == {"mine": 0, "survived": 0}

    p = res["primary"]
    assert math.isclose(p["missingReturn"]["estimate"], mean_diff(oracle, lambda o: not o["returned"]))
    assert math.isclose(p["repeatC1"]["estimate"],
                        mean_diff(oracle, lambda o: o["repeat"], keep=lambda o: o["returned"]))
    assert math.isclose(p["logPressGap"]["estimate"],
                        mean_diff(oracle, lambda o: math.log(o["gap"]), keep=lambda o: o["returned"]))
    composite = res["secondary"]["outcomes"]["returnedAndRepeatedC1"]
    assert math.isclose(composite["estimate"], mean_diff(oracle, lambda o: o["returned"] and o["repeat"]))
    for entry in p.values():
        lo, hi = entry["ciFamily"]
        lo95, hi95 = entry["ci95"]
        assert lo <= lo95 <= hi95 <= hi
        assert math.isclose(entry["familyIntervalLevel"], 1 - 0.05 / 3)
    assert math.isclose(res["design"]["familyIntervalLevel"], 1 - 0.05 / 3)

    # Robustness and subsets are nominal-only.
    assert res["robustness"]["withinSizePairSitting"]["repeatC1"]["ciFamily"] is None
    assert res["secondary"]["byPairSubset"]["1/1"]["repeatC1"]["ciFamily"] is None
    assert sum(1 for r in built["records"] if r["isFirstInSitting"]) == len({r["sitting"] for r in built["records"]})

    overall = res["summary"]["overall"]
    assert overall["mine"]["n"] == sum(1 for o in oracle if o["mine"])
    assert overall["mine"]["returned"] == sum(1 for o in oracle if o["mine"] and o["returned"])
    assert overall["survived"]["repeatC1"]["count"] == sum(1 for o in oracle if not o["mine"] and o["repeat"])
    assert "anySittingExact" not in res["secondary"] and "sameSittingAnyTargetPair" not in res["secondary"]


def test_untraced_same_size_game_excludes_its_sitting() -> None:
    games, oracle = synthetic_study(seed=7, sittings=60)
    first_sitting = [o for o in oracle if o["gameId"][1] < T0 + HOUR]
    second_sitting = [o for o in oracle if T0 + HOUR <= o["gameId"][1] < T0 + 2 * HOUR]
    assert first_sitting and second_sitting
    # An untraced 9x9 game at the end of sitting 0 could have been a next opportunity;
    # an untraced 16x16 game in sitting 1 could not.
    last_end_0 = max(g["endedAt"] for g in games if g["endedAt"] < T0 + HOUR)
    last_end_1 = max(g["endedAt"] for g in games if g["endedAt"] < T0 + 2 * HOUR)
    games = games + [plain_game(MODE, last_end_0 + 5_000, traced=False),
                     plain_game(MODE_I, last_end_1 + 5_000, traced=False)]
    with tempfile.TemporaryDirectory() as td:
        tmp = pathlib.Path(td)
        write_dir(tmp, games)
        data = ot.load_study_data(tmp)
        built = ot.build_index_records(data)
    assert data["untracedCornerModeGames"] == 2
    assert built["excludedUntraced"] == {
        "mine": sum(1 for o in first_sitting if o["mine"]),
        "survived": sum(1 for o in first_sitting if not o["mine"]),
    }
    kept = {r["gameId"] for r in built["records"]}
    assert not kept & {o["gameId"] for o in first_sitting}
    assert {o["gameId"] for o in second_sitting} <= kept


def test_game_started_during_index_is_skipped() -> None:
    idx = corner_game(MODE, "1/1", "c1", False, 300, T0)  # runs T0 .. T0 + 40 s
    during = corner_game(MODE, "1/1", "c2", False, 300, T0 + 10_000)  # second tab
    after = corner_game(MODE, "1/1", "c2", False, 300, idx["endedAt"] + 5_000)
    with tempfile.TemporaryDirectory() as td:
        tmp = pathlib.Path(td)
        write_dir(tmp, [idx, during, after])
        built = ot.build_index_records(ot.load_study_data(tmp))
    (rec,) = built["records"]
    assert rec["next"]["gameId"] == (MODE, after["endedAt"])
    assert built["startedDuringIndexSkipped"] == 1


def expect_failure(games: list[dict], exc_type, message: str, **kwargs) -> None:
    with tempfile.TemporaryDirectory() as td:
        tmp = pathlib.Path(td)
        write_dir(tmp, games, **kwargs)
        try:
            ot.load_study_data(tmp)
        except exc_type as exc:
            assert message in str(exc), str(exc)
            return
    raise AssertionError(f"expected {exc_type.__name__}: {message}")


def test_loader_failures() -> None:
    games = [corner_game(MODE, "1/1", "c1", True, 300, T0), corner_game(MODE, "1/1", "c2", False, 300, T0 + 10_000)]
    expect_failure(games, ValueError, "SHA-256", sha_override="0" * 64)
    expect_failure(games, ValueError, "could not classify", status_extra={"diverged": 1})
    expect_failure(games, ValueError, "!= meta standardTraces", standard_traces_delta=1)
    expect_failure(games, KeyError, "traced games missing from history.json",
                   extra_traces=[{"mode": MODE, "endedAt": T0 + 99 * HOUR, "events": []}])

    def flip_outcome(history: dict) -> None:
        history[MODE][0]["outcome"] = "win"
    expect_failure(games, ValueError, "corner-clue outcome", history_edit=flip_outcome)

    def zero_time(history: dict) -> None:
        history[MODE][1]["timeMs"] = 0
    expect_failure(games, ValueError, "timeMs=0", history_edit=zero_time)


def main() -> None:
    test_next_opportunity_counts_only_games_started_during()
    test_end_to_end_matches_oracle()
    test_untraced_same_size_game_excludes_its_sitting()
    test_game_started_during_index_is_skipped()
    test_loader_failures()
    print("test_outcome_teach: ok")


if __name__ == "__main__":
    main()
