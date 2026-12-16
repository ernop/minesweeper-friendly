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
              standard_traces_delta: int = 0, history_edit=None, spans: list[dict] | None = None,
              matched_delta: int = 0, drop_row_after_meta: bool = False) -> None:
    history: dict[str, list[dict]] = {}
    for g in games:
        history.setdefault(g["mode"], []).append({"endedAt": g["endedAt"], "timeMs": g["timeMs"], "outcome": g["outcome"]})
    if history_edit is not None:
        history_edit(history)
    (tmp / "history.json").write_text(json.dumps(history))
    (tmp / "play-spans.json").write_text(json.dumps(spans or []))
    traces = [{"mode": g["mode"], "endedAt": g["endedAt"], "events": []} for g in games if g["traced"]]
    traces += extra_traces or []
    traces.append({"mode": "9x9/10@mine-marking", "endedAt": T0 - HOUR, "events": []})
    with gzip.open(tmp / "traces.jsonl.gz", "wt", encoding="utf-8") as fh:
        for t in traces:
            fh.write(json.dumps(t) + "\n")
    rows = [g["row"] for g in games if g["row"] is not None]
    rows_path = tmp / "corner-clue.jsonl.gz"

    def write_rows(rs: list[dict]) -> None:
        with gzip.open(rows_path, "wt", encoding="utf-8") as fh:
            for r in rs:
                fh.write(json.dumps(r) + "\n")
    write_rows(rows)
    meta = {
        "standardTraces": sum(1 for t in traces if t["mode"] in cc.WIDTHS) + standard_traces_delta,
        "matched": len(rows) + matched_delta,
        "outputSha256": hashlib.sha256(rows_path.read_bytes()).hexdigest(),
        "statusCounts": {**STATUSES, "matched": len(rows), **(status_extra or {})},
        "tracesSha256": sha_override or hashlib.sha256((tmp / "traces.jsonl.gz").read_bytes()).hexdigest(),
    }
    (tmp / "corner-clue-meta.json").write_text(json.dumps(meta))
    if drop_row_after_meta:
        write_rows(rows[:-1])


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
    # The final sitting's follow-up may be cut off by the export, so it is excluded.
    final_start = T0 + (sittings - 1) * HOUR
    for o in oracle:
        o["finalSitting"] = o["gameId"][1] >= final_start
    return games, oracle


def mean_diff(oracle: list[dict], value, keep=lambda o: True) -> float:
    m = [value(o) for o in oracle if o["mine"] and keep(o)]
    s = [value(o) for o in oracle if not o["mine"] and keep(o)]
    return float(np.mean(m)) - float(np.mean(s))


def test_end_to_end_matches_oracle() -> None:
    games, all_oracle = synthetic_study(seed=7, sittings=60)
    oracle = [o for o in all_oracle if not o["finalSitting"]]
    final = [o for o in all_oracle if o["finalSitting"]]
    assert final
    with tempfile.TemporaryDirectory() as td:
        tmp = pathlib.Path(td)
        write_dir(tmp, games)
        data = ot.load_study_data(tmp)
        built = ot.build_index_records(data, exclude_untraced_sittings=False)
        res = ot.analyze(data)

    by_id = {r["gameId"]: r for r in built["records"]}
    assert set(by_id) == {o["gameId"] for o in oracle}
    for o in oracle:
        r = by_id[o["gameId"]]
        assert r["isMine"] == o["mine"] and (r["next"] is not None) == o["returned"]
        if o["returned"]:
            assert r["next"]["isC1Reveal"] == o["repeat"] and r["next"]["gapMs"] == o["gap"]
            assert r["next"]["interveningTargetCornerGames"] == o["intervening"]
    assert built["excluded"] == {
        "untraced": {"mine": 0, "survived": 0},
        "finalSitting": {"mine": sum(1 for o in final if o["mine"]), "survived": sum(1 for o in final if not o["mine"])},
    }
    assert res["dataset"]["excludedFinalSitting"] == built["excluded"]["finalSitting"]
    assert res["dataset"]["indexGamesWithUntracedSameSizeBeforeNext"] == {"mine": 0, "survived": 0}

    p = res["primary"]
    repeated = lambda o: o["returned"] and o["repeat"]
    assert math.isclose(p["returnedAndRepeatedC1"]["estimate"], mean_diff(oracle, repeated))
    assert math.isclose(p["returnedNotC1"]["estimate"], mean_diff(oracle, lambda o: o["returned"] and not o["repeat"]))
    assert math.isclose(p["missingReturn"]["estimate"], mean_diff(oracle, lambda o: not o["returned"]))
    # The three outcomes partition every index game, so their contrasts sum to zero.
    assert math.isclose(p["returnedAndRepeatedC1"]["estimate"] + p["returnedNotC1"]["estimate"]
                        + p["missingReturn"]["estimate"], 0.0, abs_tol=1e-12)
    among = p["amongReturns"]
    assert math.isclose(among["repeatC1"]["estimate"],
                        mean_diff(oracle, lambda o: o["repeat"], keep=lambda o: o["returned"]))
    assert math.isclose(among["logPressGap"]["estimate"],
                        mean_diff(oracle, lambda o: math.log(o["gap"]), keep=lambda o: o["returned"]))
    for key in ("returnedAndRepeatedC1", "returnedNotC1"):
        lo, hi = p[key]["ciFamily"]
        lo95, hi95 = p[key]["ci95"]
        assert lo <= lo95 <= hi95 <= hi
        assert math.isclose(p[key]["familyIntervalLevel"], 1 - 0.05 / 2)
    # Only the two return outcomes form the family.
    for entry in (p["missingReturn"], p["returnedWithValidPressGap"], among["repeatC1"], among["logPressGap"]):
        assert entry["ciFamily"] is None
    assert math.isclose(res["design"]["familyIntervalLevel"], 1 - 0.05 / 2)

    # Robustness and subsets are nominal-only.
    assert res["robustness"]["withinSizePairSitting"]["returnedAndRepeatedC1"]["ciFamily"] is None
    assert res["robustness"]["noNoop"]["returnedNotC1"]["ciFamily"] is None
    assert res["secondary"]["byPairSubset"]["1/1"]["returnedAndRepeatedC1"]["ciFamily"] is None
    assert sum(1 for r in built["records"] if r["isFirstInSitting"]) == len({r["sitting"] for r in built["records"]})

    overall = res["summary"]["overall"]
    assert overall["mine"]["n"] == sum(1 for o in oracle if o["mine"])
    assert overall["mine"]["returned"] == sum(1 for o in oracle if o["mine"] and o["returned"])
    assert overall["survived"]["repeatC1"]["count"] == sum(1 for o in oracle if not o["mine"] and o["repeat"])
    assert "anySittingExact" not in res["secondary"] and "sameSittingAnyTargetPair" not in res["secondary"]


def test_untraced_same_size_game_is_counted_and_excluded_only_in_robustness() -> None:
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
        primary = ot.build_index_records(data, exclude_untraced_sittings=False)
        robust = ot.build_index_records(data, exclude_untraced_sittings=True)
        res = ot.analyze(data)
    assert data["untracedCornerModeGames"] == 2

    # Primary: every index game stays; the untraced 9x9 game could only hide a
    # next opportunity for sitting-0 index games that had no observed one.
    by_id = {r["gameId"]: r for r in primary["records"]}
    assert {o["gameId"] for o in oracle if not o["finalSitting"]} == set(by_id)
    for o in oracle:
        if o["finalSitting"]:
            continue
        hidden = 1 if (o in first_sitting and not o["returned"]) else 0
        assert by_id[o["gameId"]]["untracedSameSizeBeforeNext"] == hidden
    hidden_first = [o for o in first_sitting if not o["returned"]]
    assert hidden_first
    assert res["dataset"]["indexGamesWithUntracedSameSizeBeforeNext"] == {
        "mine": sum(1 for o in hidden_first if o["mine"]),
        "survived": sum(1 for o in hidden_first if not o["mine"]),
    }

    # Robustness view: sitting 0 removed, sitting 1 (untraced game of another size) kept.
    expected_excluded = {
        "mine": sum(1 for o in first_sitting if o["mine"]),
        "survived": sum(1 for o in first_sitting if not o["mine"]),
    }
    assert robust["excluded"]["untraced"] == expected_excluded
    assert primary["excluded"]["untraced"] == {"mine": 0, "survived": 0}
    assert res["dataset"]["excludedUntracedSittingsInRobustnessView"] == expected_excluded
    kept = {r["gameId"] for r in robust["records"]}
    assert not kept & {o["gameId"] for o in first_sitting}
    assert {o["gameId"] for o in second_sitting} <= kept


def test_all_sittings_untraced_leaves_primary_and_empties_robustness_view() -> None:
    games, oracle = synthetic_study(seed=7, sittings=60)
    for sitting in range(60):
        ends = [g["endedAt"] for g in games if T0 + sitting * HOUR <= g["endedAt"] < T0 + (sitting + 1) * HOUR]
        games.append(plain_game(MODE, max(ends) + 5_000, traced=False))
    kept = [o for o in oracle if not o["finalSitting"]]
    with tempfile.TemporaryDirectory() as td:
        tmp = pathlib.Path(td)
        write_dir(tmp, games)
        res = ot.analyze(ot.load_study_data(tmp))
    assert res["dataset"]["c1IndexGames"] == len(kept)
    assert res["primary"]["returnedAndRepeatedC1"]["ciFamily"] is not None
    assert res["dataset"]["excludedUntracedSittingsInRobustnessView"] == {
        "mine": sum(1 for o in kept if o["mine"]), "survived": sum(1 for o in kept if not o["mine"]),
    }
    view = res["robustness"]["excludeUntracedSittings"]["returnedAndRepeatedC1"]
    assert view["estimate"] is None and view["nA"] == 0 and view["nB"] == 0


def test_untraced_game_between_index_and_next_is_counted() -> None:
    idx = corner_game(MODE, "1/1", "c1", False, 300, T0)
    hidden = plain_game(MODE, idx["endedAt"] + 5_000, traced=False)
    other_size = plain_game(MODE_I, hidden["endedAt"] + 5_000, traced=False)
    after = corner_game(MODE, "1/1", "c2", False, 300, other_size["endedAt"] + 5_000)
    beyond = plain_game(MODE, after["endedAt"] + 5_000, traced=False)  # after the next opportunity
    later_sitting = plain_game(MODE_I, T0 + 5 * HOUR, traced=True)
    with tempfile.TemporaryDirectory() as td:
        tmp = pathlib.Path(td)
        write_dir(tmp, [idx, hidden, other_size, after, beyond, later_sitting])
        built = ot.build_index_records(ot.load_study_data(tmp), exclude_untraced_sittings=False)
    (rec,) = built["records"]
    assert rec["next"]["gameId"] == (MODE, after["endedAt"])
    assert rec["untracedSameSizeBeforeNext"] == 1


def test_game_started_during_index_is_skipped() -> None:
    idx = corner_game(MODE, "1/1", "c1", False, 300, T0)  # runs T0 .. T0 + 40 s
    during = corner_game(MODE, "1/1", "c2", False, 300, T0 + 10_000)  # second tab
    after = corner_game(MODE, "1/1", "c2", False, 300, idx["endedAt"] + 5_000)
    later_sitting = plain_game(MODE_I, T0 + 5 * HOUR, traced=True)  # so the index sitting is not the final one
    with tempfile.TemporaryDirectory() as td:
        tmp = pathlib.Path(td)
        write_dir(tmp, [idx, during, after, later_sitting])
        built = ot.build_index_records(ot.load_study_data(tmp), exclude_untraced_sittings=False)
    (rec,) = built["records"]
    assert rec["next"]["gameId"] == (MODE, after["endedAt"])
    assert built["startedDuringIndexSkipped"] == 1


def test_abandoned_board_counts() -> None:
    games = [corner_game(MODE, "1/1", "c1", True, 300, T0), plain_game(MODE_I, T0 + 5 * HOUR, traced=True)]
    span = lambda start, **kw: {"startedAt": start, "lastSeenAt": start + 5_000, "endedAt": start + 5_000,
                                "width": 9, "height": 9, "mines": 10, "playMode": "standard", **kw}
    spans = [
        span(T0 + 60_000, ending="finished", safeRevealed=71),
        span(T0 + 70_000, ending="restarted", safeRevealed=7),
        span(T0 + 80_000, ending="restarted", safeRevealed=2),
        span(T0 + 90_000, ending=None),
        # Survived C1, then the page died before the next heartbeat saved the count.
        span(T0 + 95_000, ending=None, safeRevealed=2),
        span(T0 + 97_000, ending="restarted"),  # before safeRevealed was recorded
        span(T0 + 100_000),  # saved before endings were recorded
        span(T0 + 110_000, ending="restarted", generator="pregen"),  # another score key
        {**span(T0 + 120_000, ending="restarted"), "width": 16, "height": 16, "mines": 40},
        span(T0 - 2 * HOUR, ending="restarted"),  # before the first traced game
    ]
    with tempfile.TemporaryDirectory() as td:
        tmp = pathlib.Path(td)
        write_dir(tmp, games, spans=spans)
        counts = ot.load_study_data(tmp)["abandonedBoards"]
    assert counts[MODE] == {"finished": 1, "restarted": 3, "restartedSafeRevealedAtLeast5": 1,
                            "restartedSafeRevealedUnder5": 1, "restartedSafeRevealedNotRecorded": 1,
                            "noEnding": 2, "endingNotRecorded": 1, "possibleMissingSurvivors": 4}
    assert counts[MODE_I]["restarted"] == 1 and counts[MODE_I]["possibleMissingSurvivors"] == 1
    assert counts["30x16/99@standard"]["restarted"] == 0
    expect_failure(games, ValueError, "unexpected Standard play-span ending",
                   spans=[span(T0 + 60_000, ending="trial-ended")])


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

    # A stale or cut corner-clue file must not silently move a next opportunity.
    expect_failure(games, ValueError, "outputSha256", drop_row_after_meta=True)
    expect_failure(games, ValueError, "!= meta matched", matched_delta=1)
    untraced_row = {**corner_game(MODE, "1/1", "c2", False, 300, T0 + 20 * HOUR), "traced": False}
    expect_failure(games + [untraced_row], ValueError, "are not traced games")


def main() -> None:
    test_next_opportunity_counts_only_games_started_during()
    test_end_to_end_matches_oracle()
    test_untraced_same_size_game_is_counted_and_excluded_only_in_robustness()
    test_untraced_game_between_index_and_next_is_counted()
    test_all_sittings_untraced_leaves_primary_and_empties_robustness_view()
    test_game_started_during_index_is_skipped()
    test_abandoned_board_counts()
    test_loader_failures()
    print("test_outcome_teach: ok")


if __name__ == "__main__":
    main()
