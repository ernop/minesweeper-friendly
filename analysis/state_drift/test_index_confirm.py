"""Tests for index_confirm.py on hand-built records, sessions, and rows.

Usage (from analysis/mentation_eval): .venv/bin/python ../state_drift/test_index_confirm.py
"""
from __future__ import annotations

import hashlib
import json
import pathlib
import subprocess
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import numpy as np

import index_confirm as ic
import replay_index as ri

MIN = 60_000
PST = timezone(timedelta(hours=-8))
KEY = ic.KEYS[1]


def at(year: int, month: int, day: int, hour: int, minute: int = 0) -> int:
    """UTC ms of a PST (UTC-8) wall-clock time."""
    return int(datetime(year, month, day, hour, minute, tzinfo=PST).timestamp() * 1000)


def record(start: int, minutes: int = 5) -> dict:
    return {"endedAt": start + minutes * MIN, "timeMs": minutes * MIN, "outcome": "win", "utcOffsetMin": -480,
            "boardChangingClicks": 50, "noOpClicks": 2}


def session(start: int, games: int) -> list[dict]:
    """Games of 5 minutes, 1 minute apart."""
    return [record(start + i * 6 * MIN) for i in range(games)]


def test_check_frozen() -> None:
    code = {rel: f"bytes of {rel}".encode() for rel in ic.PINNED}
    lines = [f"- `{rel}` `{hashlib.sha256(raw).hexdigest()}`" for rel, raw in code.items()]
    spec = "## Frozen code\n\n" + "\n".join(lines) + "\n"
    assert ic.check_frozen(spec, code) == {rel: hashlib.sha256(raw).hexdigest() for rel, raw in code.items()}
    try:
        ic.check_frozen("\n".join(lines[1:]), code)
        raise AssertionError("a missing pin must raise")
    except ValueError as e:
        assert "pins" in str(e)
    changed = dict(code) | {ic.PINNED[0]: b"edited"}
    try:
        ic.check_frozen(spec, changed)
        raise AssertionError("changed code must raise")
    except ValueError as e:
        assert ic.PINNED[0] in str(e)


def test_pins_hold_the_import_closure() -> None:
    """With only the pinned files present and the checkout off sys.path, the script's scoring code imports."""
    repo = ic.REPO
    with tempfile.TemporaryDirectory() as tmp:
        root = pathlib.Path(tmp)
        for rel in ic.PINNED:
            (root / rel).parent.mkdir(parents=True, exist_ok=True)
            (root / rel).write_bytes((repo / rel).read_bytes())
        probe = (f"import sys; sys.path.insert(0, {str(root / 'analysis' / 'state_drift')!r}); import index_confirm; "
                 "import pathlib; assert all(pathlib.Path(mod.__file__).resolve().is_relative_to("
                 f"{str(root.resolve())!r}) for name, mod in sys.modules.items() if name in "
                 f"{sorted(pathlib.Path(r).stem for r in ic.PINNED if r.endswith('.py'))!r})")
        done = subprocess.run([sys.executable, "-c", probe], capture_output=True, text=True, cwd=tmp)
        assert done.returncode == 0, done.stderr[-2000:]


def test_eligible_games() -> None:
    game = np.repeat([1, 2, 3, 4, 5], 10)
    target = np.zeros(50, dtype=np.int64)
    n_cands = np.full(50, 3)
    gap = np.full(50, 500.0)
    detour = np.zeros(50)
    target[10] = -1             # game 2: a move not among the candidates
    n_cands[20] = 1             # game 3: a move with one candidate has no surprise
    gap[30] = 20_000.0          # game 4: a gap past the timing bound
    detour[40] = np.nan         # game 5: a move without a pointer annotation
    assert ic.eligible_games(game, target, n_cands, gap, detour) == {1}
    gap[30] = np.nan
    assert ic.eligible_games(game, target, n_cands, gap, detour) == {1}
    gap[30] = ic.ev.MIN_GAP_MS
    assert ic.eligible_games(game, target, n_cands, gap, detour) == {1, 4}


def test_eligible_set_needs_an_offset_and_clicks() -> None:
    game = np.repeat([10, 20, 30], 10)
    rows = SimpleNamespace(game=game, target=np.zeros(30, dtype=np.int64), offsets=np.arange(0, 31) * 2,
                           gap=np.full(30, 500.0), detour_ms=np.zeros(30))
    no_offset = {k: v for k, v in record(0).items() if k != "utcOffsetMin"}
    records = {(KEY, 10): record(0), (KEY, 20): no_offset, (KEY, 30): record(0) | {"boardChangingClicks": 0,
                                                                                 "noOpClicks": 0}}
    assert ic.eligible_set({KEY: rows}, records) == {(KEY, 10)}


def test_incomplete_extract_is_refused_before_anything_is_counted() -> None:
    """main refuses a pending or split extract before it reads any other file."""
    base = {"oneReadTransaction": True, "skippedPending": {"records": 0, "traces": 0}, "extractedAtMs": 0}
    for extract, message in ((base | {"skippedPending": {"records": 2, "traces": 0}}, "as pending"),
                             (base | {"oneReadTransaction": False}, "one transaction")):
        with tempfile.TemporaryDirectory() as tmp:
            d = pathlib.Path(tmp)
            (d / "extract.json").write_text(json.dumps(extract))
            try:
                ic.main(d, d / "out.json", {}, "rev")
                raise AssertionError("an incomplete extract must be refused")
            except ValueError as e:
                assert message in str(e), e
            assert sorted(p.name for p in d.iterdir()) == ["extract.json"]
    ic.check_complete(base)


def test_inputs_before() -> None:
    t = 1_000_000
    history = {KEY: [{"endedAt": t - 1}, {"endedAt": t}], "other": [{"endedAt": t + 5}]}
    spans = [{"startedAt": 0, "endedAt": t - 1, "lastSeenAt": t - 1}, {"startedAt": 0, "endedAt": t, "lastSeenAt": t},
             {"startedAt": 0, "endedAt": None, "lastSeenAt": t - 10}]
    h, s = ic.inputs_before(history, spans, t)
    assert h == {KEY: [{"endedAt": t - 1}], "other": []}
    assert s == [spans[0]]


def build() -> tuple[dict, list[dict], set[tuple[str, int]], dict[str, list[dict]]]:
    """Four sessions around the cutoff (00:00 PST on 2026-12-18)."""
    s = {"before cutoff": session(at(2026, 12, 17, 23), 4),
         "B": session(at(2026, 12, 18, 2), 4),
         "C": session(at(2026, 12, 18, 10), 4),
         "D": session(at(2026, 12, 18, 20), 4)}
    history = {KEY: [r for games in s.values() for r in games]}
    eligible = {(KEY, r["endedAt"]) for games in s.values() for r in games}
    eligible.discard((KEY, s["C"][2]["endedAt"]))  # C keeps only 3 eligible games
    return history, [], eligible, s


def test_confirming_sessions() -> None:
    history, spans, eligible, s = build()
    late = ic.end_time("2026-12-20")
    sessions, table = ic.confirming_sessions(history, spans, eligible, late)
    assert set(sessions) == {s["B"][0]["endedAt"] - 5 * MIN, s["D"][0]["endedAt"] - 5 * MIN}
    assert sessions[s["B"][0]["endedAt"] - 5 * MIN] == [(KEY, r["endedAt"]) for r in s["B"]]
    assert table[(KEY, s["C"][0]["endedAt"])]["session"] == s["C"][0]["endedAt"] - 5 * MIN
    # D's fourth game ends at t: inputs end before t, so D holds three games and does not qualify.
    sessions, _ = ic.confirming_sessions(history, spans, eligible, s["D"][3]["endedAt"])
    assert set(sessions) == {s["B"][0]["endedAt"] - 5 * MIN}


def test_qualifying_day_and_endpoint() -> None:
    history, spans, eligible, s = build()
    assert ic.qualifying_day([(KEY, r["endedAt"]) for r in s["B"]]) == "2026-12-17"  # 02:23 PST is before 04:00
    assert ic.qualifying_day([(KEY, r["endedAt"]) for r in s["D"]]) == "2026-12-18"
    saved = ic.SESSIONS_NEEDED, ic.FINISH_DAYS_NEEDED
    try:
        ic.SESSIONS_NEEDED, ic.FINISH_DAYS_NEEDED = 2, 2
        assert ic.endpoint(history, spans, eligible, ic.end_time("2026-12-18") + 1) == "2026-12-18"
        assert ic.endpoint(history, spans, eligible, ic.end_time("2026-12-25")) == "2026-12-18"
        try:
            ic.endpoint(history, spans, eligible, ic.end_time("2026-12-18"))
            raise AssertionError("a day not over before the extract cannot be the endpoint")
        except ValueError as e:
            assert "by the end of 2026-12-17: 1 confirming sessions over 1 finish days" in str(e), e
        try:
            ic.endpoint(history, spans, eligible, ic.end_time("2026-12-17"))
            raise AssertionError("no complete day must raise")
        except ValueError as e:
            assert "no finish day after the cutoff ended" in str(e)
        ic.SESSIONS_NEEDED, ic.FINISH_DAYS_NEEDED = 2, 3
        try:
            ic.endpoint(history, spans, eligible, ic.end_time("2026-12-25") + 1)
            raise AssertionError("too few finish days must raise")
        except ValueError as e:
            assert "2 confirming sessions over 2 finish days" in str(e)
    finally:
        ic.SESSIONS_NEEDED, ic.FINISH_DAYS_NEEDED = saved


def test_training_games_of() -> None:
    records = {(KEY, 100): record(0), (KEY, 200): record(0), (KEY, 300): record(0), (KEY, 400): record(0),
               (KEY, 500): {k: v for k, v in record(0).items() if k != "utcOffsetMin"}, (KEY, 600): record(0),
               (KEY, 900): record(0)}
    table = {g: {"session": 50} for g in records} | {(KEY, 600): {"session": 550}}
    listed = {(KEY, 100): {"status": "replayed", "rows": 30}, (KEY, 200): {"status": "replayed", "rows": 0},
              (KEY, 300): {"status": "no board", "rows": 0}, (KEY, 500): {"status": "replayed", "rows": 30},
              (KEY, 600): {"status": "replayed", "rows": 30}, (KEY, 900): {"status": "replayed", "rows": 30}}
    # 400 is untraced, 500 has no offset, 600's session starts at s0, 900 ended at t.
    assert ic.training_games_of(records, table, listed, 550, 900) == [(KEY, 100)]


def test_no_fit_sees_a_confirming_row() -> None:
    """Every model fit behind a signal uses training rows only; the confirming
    games' fit uses all of them, a training game's fit all but its fold's."""
    fold = np.repeat([0, 1, 2, 3, ic.CONFIRMING_FOLD, -1], 12).astype(np.int32)
    n = len(fold)
    rows = SimpleNamespace(key=KEY, k=np.arange(n), game=np.repeat(np.arange(6), 12) + 1000,
                           gap=np.full(n, 500.0), target=np.zeros(n, dtype=np.int64), detour_ms=np.zeros(n))
    fits: list[tuple[str, np.ndarray]] = []
    saved = (ri.ev.logit_features, ri.ist.timing_features_without_prev_gap, ri.ist.logit_top1_surprise,
             ri.ist.ridge_residuals)
    try:
        ri.ev.logit_features = lambda r: (None, None, None, None)
        ri.ist.timing_features_without_prev_gap = lambda r: (None, None)

        def logit(r, x, row_of, train, sel):
            fits.append(("logit", train.copy()))
            return np.zeros(len(sel)), np.zeros(len(sel))

        def ridge(tx, log_gap, train, score):
            fits.append(("ridge", train.copy()))
            return np.zeros(int(score.sum()))

        ri.ist.logit_top1_surprise, ri.ist.ridge_residuals = logit, ridge
        out = ri.fold_signals(rows, fold, ic.fold_exclusions())
    finally:
        (ri.ev.logit_features, ri.ist.timing_features_without_prev_gap, ri.ist.logit_top1_surprise,
         ri.ist.ridge_residuals) = saved
    training = (fold >= 0) & (fold < ic.CONFIRMING_FOLD)
    assert len(fits) == 2 * len(ic.fold_exclusions())
    for i, excl in enumerate(ic.fold_exclusions()):
        want = training & ~np.isin(fold, sorted(excl))
        for name, train in fits[2 * i:2 * i + 2]:
            assert np.array_equal(train, want), (name, excl)
            assert not train[fold == ic.CONFIRMING_FOLD].any() and not train[fold < 0].any()
    assert ic.fold_exclusions()[0] == frozenset({ic.CONFIRMING_FOLD})
    assert set(out[frozenset({ic.CONFIRMING_FOLD})]) == {1004}
    assert set(out[frozenset({0, ic.CONFIRMING_FOLD})]) == {1000, 1004}
    assert ri.signal_set(ic.CONFIRMING_FOLD, ic.CONFIRMING_FOLD) == ic.fold_exclusions()[0]
    assert {ri.signal_set(j, ic.CONFIRMING_FOLD) for j in range(ic.TRAINING_FOLDS)} == set(ic.fold_exclusions()[1:])


def test_changes() -> None:
    own = np.array([[1.0, 2.0], [3.0, 4.0]])
    new = np.array([[1.0, 1.0], [2.0, 2.0]])
    draws = np.array([[0, 1], [0, 0], [1, 1]])
    c = ic.changes(own, new, draws, 0.95)
    assert np.isclose(c["mean"]["change"], (-25.0 - 50.0) / 2)
    assert np.isclose(c["byTarget"][0]["change"], -25.0) and np.isclose(c["byTarget"][1]["change"], -50.0)
    boot = [(-25.0 - 50.0) / 2, (0.0 - 50.0) / 2, (100 * (4 - 6) / 6 - 50.0) / 2]
    assert np.allclose(c["mean"]["interval"], np.percentile(boot, [2.5, 97.5]))
    assert c["mean"]["level"] == 0.95
    try:
        ic.changes(np.array([[0.0], [1.0]]), np.array([[0.0], [1.0]]), np.array([[0, 0]]), 0.95)
        raise AssertionError("a resample without own error must raise")
    except ValueError:
        pass


def test_day_sums() -> None:
    days = np.array(["b", "a", "b"], dtype=object)
    uniq, sums = ic.day_sums(days, np.array([[1.0, 10.0], [2.0, 20.0], [3.0, 30.0]]))
    assert list(uniq) == ["a", "b"] and np.array_equal(sums, [[2.0, 20.0], [4.0, 40.0]])


def test_predictions() -> None:
    rng = np.random.default_rng(3)
    tr = {"x": rng.normal(size=(40, 5)), "ownLoss": np.zeros(40), "y": rng.normal(size=(40, 6))}
    te = {"x": rng.normal(size=(7, 5)), "ownLoss": np.zeros(7), "y": rng.normal(size=(7, 6))}
    p = ic.predictions({"train": tr, "test": te})
    cols = [ic.it.TARGETS.index(t) for t in ic.TARGETS]
    assert cols == [2, 3, 4]
    for j, t in enumerate(cols):
        a = np.column_stack([np.ones(40), tr["x"][:, t]])
        beta = np.linalg.lstsq(a, tr["y"][:, t], rcond=None)[0]
        assert np.allclose(p["own"][:, j], beta[0] + beta[1] * te["x"][:, t])
        xc = tr["x"] - tr["x"].mean(axis=0)
        b = np.linalg.solve(xc.T @ xc + ic.PENALTY * np.eye(5), xc.T @ (tr["y"][:, t] - tr["y"][:, t].mean()))
        assert np.allclose(p["ridge"][:, j], tr["y"][:, t].mean() + (te["x"] - tr["x"].mean(axis=0)) @ b)
        assert np.allclose(p["trainingMean"][:, j], tr["y"][:, t].mean())


def test_constants() -> None:
    assert ic.CUTOFF_MS == int(datetime(2026, 12, 18, 8, tzinfo=timezone.utc).timestamp() * 1000)
    assert ic.finish_day(ic.CUTOFF_MS) == "2026-12-17"
    assert ic.KEYS == ic.tsc.KEYS
    assert ic.MIN_REST == 3 and ic.PREFIX == 1 and ic.TARGETS == ("move surprise", "detour share", "no-op share")


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
    print("test_index_confirm: ok")
