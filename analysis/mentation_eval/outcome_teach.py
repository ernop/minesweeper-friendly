"""Exploratory association study on repeated top-left corner C1 clicks (design fixed before running).

Answers the observational half of BACKLOG "What did the last outcome teach?":
for the exact same visible board position (``A1=1, A2=1`` with ``A3/B3`` in
``{1/1, 1/2, 2/2, 2/3}``, zero flags, zero zeros) and the exact same risky
open-field move-5 click (``C1``), compares what happens at the next
opportunity (no return, ``C1`` again, or another move 5) after ``C1`` hit a
mine (``move5Survived == False``) versus survived (``move5Survived == True``).

What the data can and cannot show:
- ``build-corner-clue.js`` replays every traced Standard game through
  ``TrainingCore.replay`` and verifies the solver proof for all four target
  pairs (``1/1``, ``1/2``, ``2/2``, ``2/3``).
- ``C1`` touches no revealed square, so it is an open-field guess that never
  qualifies for Guardian Angel (``docs/product/guardian-angel.md``). At the
  click, within board size and the four digits, whether ``C1`` holds a mine
  is set by the uniform hidden layout.
- The recorded games are selected after that click (finished, traced games;
  see below), so the contrasts are associations among those games, not causal
  effects of the outcome.

Interpretation limit (stated before any real run):
- In live Standard play, hitting a mine on ``C1`` ends the game immediately
  (typically ~1-2 s), whereas surviving ``C1`` continues the game (often tens of
  seconds to a win or later loss) before the next board begins. Thus this
  observational contrast measures the bundled effect of hitting a mine on ``C1``
  (seeing the mine + immediate game end + shorter elapsed duration) versus
  surviving ``C1``; isolating the effect of *seeing* the outcome alone requires
  the separate randomized-feedback practice experiment in BACKLOG.
- Only finished games are recorded. A mine on ``C1`` always finishes the game;
  a survivor that is then restarted or closed leaves no record, so the
  survived arm can miss exposures. Conclusions hold for finished games; the
  output bounds the missing exposures by counting Standard boards of the
  corner sizes that were restarted with five or more safe squares open (or
  no count recorded) or have no ending (closed in play, or still in play at
  export), plus boards from before endings were recorded.

Next opportunities and missing returns:
- The next opportunity is the earliest later game in the same research sitting
  that reaches the same position (same size, the same route through ``B3`` and
  the same ``A3/B3`` pair); research sittings come from
  ``analysis/state_drift/drift.py`` (``> 15 min`` idle break across all
  finished games and all boards put into play).
- Games are ordered by ``(startedAt, endedAt, key)`` with
  ``startedAt = endedAt - timeMs`` from ``history.json`` (the game clock, so
  the first reveal, not the moment the board appeared). A next opportunity
  must start at or after the index game ended; a game started while the index
  game ran (a second tab) is skipped and counted.
- The export's final sitting may have continued after the export, so its
  index games are excluded and counted per arm.
- Only traced games show their route, so the outcome is the next *observed*
  opportunity among traced games: an untraced game of the same size could
  have been the true next opportunity (in the 2026-12-11 export, 789 untraced
  Standard games fall inside the traced period; 646 of them share 17 sittings
  with traced games, in blocks). The output counts, per arm, index games with
  an untraced game of their size after them and before their next observed
  opportunity (or the sitting's end). Excluding sittings that hold such a
  game would select on whether play continued, which a mine can change, so
  that exclusion is a robustness view only (``excludeUntracedSittings``).

Primary contrasts (fixed before any run on real traces): the next
opportunity has three outcomes for every index game — no return, a return
whose move 5 opens ``C1`` again, a return whose move 5 is anything else. The
family is the two return outcomes, each defined for every index game and so
free of selection by returning (``mine - survived``, CMH harmonic-weighted
across ``(size, pair)``, sitting-cluster bootstrap with
``corner_clue.stratified_contrast`` support and zero-width gates; each gets a
97.5% (alpha ``0.05 / 2``) interval targeting 95% simultaneous coverage plus a
nominal 95% interval):
1. ``returnedAndRepeatedC1`` — a next opportunity in the sitting whose move 5
   opens ``C1``.
2. ``returnedNotC1`` — a next opportunity whose move 5 is anything else.

The two contrasts describe how the whole next-opportunity outcome differs
between arms. Pooled across strata, their signs cannot separate a change in
what the player clicks from return rates that change differently by stratum
(a stratum that mostly repeats ``C1`` returning less and one that mostly
avoids it returning more gives the same signs as a change of choice). No
return is ``1 - (1) - (2)`` and is reported with its own nominal interval. Repeating ``C1`` and the move-5
press gap *among returns* are descriptive (nominal intervals): even with
equal return rates a mine can change which moments return, and the gap also
requires a gap in ``[35, 15000] ms``. Timing has no version defined for
every index game, so the share of index games with a return and a valid
press gap is reported beside it.
Bounds that trim the arm returning more often (Lee bounds) are not used: they
assume a mine moves every moment's return the same way, and here it can go
either way (a mine ends the game sooner, leaving more of the sitting, but may
also end the sitting).

Outside the primary family (nominal 95% CIs only):
- Pre-treatment balance checks (``index.preGapMs``, ``index.gapMs``,
  ``index.minutesIn``, ``index.finishedBefore``) on all index games and on
  returned index games.
- Sitting-continuation diagnostics from ``history.json``: whether any later
  finished game, or a later finished game of the same size, starts in the
  sitting, and whether the next finished game keeps the size.
- Among returns (descriptive): ``C2..C4`` and proven-safe move-5 openings,
  ``log1p(next.revealToPressMs)``.
- Subsets: ``1/1`` alone, ``A3=1`` (``1/1`` + ``1/2``), ``A3=2``
  (``2/2`` + ``2/3``).
- Robustness: ``excludeUntracedSittings`` (index games in sittings holding
  an untraced game of their size removed), ``firstPerSitting`` (the earliest
  index game per sitting: one observation per sitting, no chains),
  ``withinSizePairSitting``
  (``within_sitting=True``), ``noNoop`` (index games with no no-op click
  before move 5, a pre-treatment filter), and ``noInterveningTarget`` (among
  returns, no other corner game of the same size between index and next).

Returns in later sittings are not analyzed: each index game's next same
position in a later sitting links the two sittings, the links chain most
sittings together, and no sitting clustering then keeps dependent
observations apart. A different next pair is a different position, outside
the question.

Usage (from analysis/mentation_eval):
  .venv/bin/python outcome_teach.py DATA_DIR OUT_JSON [--max-ended-at MS]
"""

from __future__ import annotations

import argparse
from collections import defaultdict
import gzip
import hashlib
import json
import math
import pathlib
import sys
from typing import Any

import numpy as np

HERE = pathlib.Path(__file__).resolve().parent
REPO = HERE.parents[1]
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))
if str(REPO / "analysis" / "state_drift") not in sys.path:
    sys.path.insert(0, str(REPO / "analysis" / "state_drift"))

import corner_clue as cc  # noqa: E402
import drift as dr  # noqa: E402

PRIMARY_TESTS = 2
FAMILY_ALPHA = 0.05 / PRIMARY_TESTS
NOMINAL_ALPHA = 0.05
SEED = 20261217
TARGET_PAIR_SET = frozenset(cc.TARGET_PAIRS)
A3_1_PAIRS = frozenset(("1/1", "1/2"))
A3_2_PAIRS = frozenset(("2/2", "2/3"))
BUILD_STATUSES = frozenset(("matched", "other-prefix", "loss-on-prefix", "other-digits"))
# Move 5 opens a fifth safe square, so a board abandoned with fewer open
# could not have survived a C1 index click.
MIN_SAFE_AFTER_MOVE5 = 5


def _finite_number(value: Any, label: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(float(value)):
        raise ValueError(f"{label} must be a finite number, got {value!r}")
    return float(value)


def _span_end(span: dict[str, Any], idx: int) -> float:
    start = _finite_number(span.get("startedAt"), f"play-spans[{idx}].startedAt")
    raw_end = span.get("lastSeenAt") if span.get("endedAt") is None else span.get("endedAt")
    end = _finite_number(raw_end, f"play-spans[{idx}] end")
    if end < start:
        raise ValueError(f"play-spans[{idx}] ends at {end} before startedAt {start}")
    return end


def traced_game_ids(traces_path: pathlib.Path, expected_sha256: str) -> set[tuple[str, int]]:
    """(mode, endedAt) of every traced game in the corner-clue modes, from the exact traces file the builder read."""
    digest = hashlib.sha256()
    with traces_path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            digest.update(chunk)
    if digest.hexdigest() != expected_sha256:
        raise ValueError(f"{traces_path} SHA-256 {digest.hexdigest()} != corner-clue-meta tracesSha256 {expected_sha256}")
    traced: set[tuple[str, int]] = set()
    with gzip.open(traces_path, "rt", encoding="utf-8") as fh:
        for raw in fh:
            if not raw.strip():
                continue
            trace = json.loads(raw)
            if trace["mode"] in cc.WIDTHS:
                traced.add((trace["mode"], int(trace["endedAt"])))
    return traced


def abandoned_board_counts(spans: list[dict[str, Any]], since_ms: float) -> dict[str, dict[str, int]]:
    """Standard boards of the corner sizes put into play since since_ms, by how they ended.

    A restart saves safeRevealed at the moment it ends, so restarted boards
    with fewer than MIN_SAFE_AFTER_MOVE5 open never reached a C1 index click.
    A board with no ending was closed in play or was still in play at export;
    its safeRevealed is the last heartbeat's, so all of them count.
    'possibleMissingSurvivors' adds those that could hide a surviving C1 click
    among boards with recorded endings (since 2026-10-20); 'endingNotRecorded'
    boards predate endings and mix finished and abandoned boards.
    """
    at_least = f"restartedSafeRevealedAtLeast{MIN_SAFE_AFTER_MOVE5}"
    under = f"restartedSafeRevealedUnder{MIN_SAFE_AFTER_MOVE5}"
    out: dict[str, dict[str, int]] = {}
    for mode in cc.MODES:
        out[mode] = {"finished": 0, "restarted": 0, at_least: 0, under: 0, "restartedSafeRevealedNotRecorded": 0,
                     "noEnding": 0, "endingNotRecorded": 0}
    for sp in spans:
        if sp.get("playMode") != "standard" or "generator" in sp or float(sp["startedAt"]) < since_ms:
            continue
        mode = f"{sp['width']}x{sp['height']}/{sp['mines']}@standard"
        if mode not in out:
            continue
        counts = out[mode]
        if "ending" not in sp:
            counts["endingNotRecorded"] += 1
        elif sp["ending"] == "finished":
            counts["finished"] += 1
        elif sp["ending"] is None:
            counts["noEnding"] += 1
        elif sp["ending"] == "restarted":
            counts["restarted"] += 1
            if "safeRevealed" not in sp:
                counts["restartedSafeRevealedNotRecorded"] += 1
            elif sp["safeRevealed"] >= MIN_SAFE_AFTER_MOVE5:
                counts[at_least] += 1
            else:
                counts[under] += 1
        else:
            raise ValueError(f"unexpected Standard play-span ending {sp['ending']!r}")
    for counts in out.values():
        counts["possibleMissingSurvivors"] = (
            counts[at_least] + counts["restartedSafeRevealedNotRecorded"] + counts["noEnding"]
        )
    return out


def load_study_data(
    data_dir: pathlib.Path, max_ended_at: int | None = None
) -> dict[str, Any]:
    """Load and cross-validate corner-clue rows, history records, play spans, and the traced-game set."""
    rows, meta = cc.load_rows(data_dir, max_ended_at=max_ended_at)
    unknown_statuses = set(meta["statusCounts"]) - BUILD_STATUSES
    if unknown_statuses:
        raise ValueError(f"traced games the builder could not classify: {sorted(unknown_statuses)}")
    history = json.loads((data_dir / "history.json").read_text(encoding="utf-8"))
    spans = json.loads((data_dir / "play-spans.json").read_text(encoding="utf-8"))
    if not isinstance(history, dict):
        raise ValueError("history.json must be a JSON object keyed by mode")
    if not isinstance(spans, list):
        raise ValueError("play-spans.json must be a JSON list")

    hist_by_id: dict[tuple[str, int], dict[str, Any]] = {}
    for mode, recs in history.items():
        if not isinstance(recs, list):
            raise ValueError(f"history.json[{mode!r}] must be a list")
        for idx, rec in enumerate(recs):
            ended_f = _finite_number(rec.get("endedAt"), f"history[{mode}][{idx}].endedAt")
            ended = int(ended_f)
            if ended != ended_f:
                raise ValueError(f"history[{mode}][{idx}].endedAt must be an integer ms timestamp")
            time_ms = _finite_number(rec.get("timeMs"), f"history[{mode}][{idx}].timeMs")
            if time_ms < 0:
                raise ValueError(f"history[{mode}][{idx}] has negative timeMs={time_ms}")
            if max_ended_at is not None and ended > max_ended_at:
                raise ValueError(
                    f"history[{mode}][{idx}] endedAt {ended} exceeds --max-ended-at {max_ended_at}"
                )
            gid = (mode, ended)
            if gid in hist_by_id:
                raise ValueError(f"duplicate game in history.json: {gid}")
            hist_by_id[gid] = {
                "gameId": gid,
                "key": mode,
                "endedAt": ended,
                "timeMs": time_ms,
                "startedAt": float(ended) - time_ms,
                "outcome": rec.get("outcome"),
            }

    for idx, sp in enumerate(spans):
        sp_end = _span_end(sp, idx)
        if max_ended_at is not None and sp_end > max_ended_at:
            raise ValueError(
                f"play-spans[{idx}] end {sp_end} exceeds --max-ended-at {max_ended_at}"
            )

    rows_digest = hashlib.sha256((data_dir / "corner-clue.jsonl.gz").read_bytes()).hexdigest()
    if rows_digest != meta["outputSha256"]:
        raise ValueError(f"corner-clue.jsonl.gz SHA-256 {rows_digest} != corner-clue-meta outputSha256 {meta['outputSha256']}")
    if len(rows) != meta["matched"]:
        raise ValueError(f"{len(rows)} corner-clue rows != meta matched {meta['matched']}")
    traced = traced_game_ids(data_dir / "traces.jsonl.gz", meta["tracesSha256"])
    if len(traced) != meta["standardTraces"]:
        raise ValueError(f"{len(traced)} traced corner-clue-mode games != meta standardTraces {meta['standardTraces']}")
    untraced_rows = {(r["key"], int(r["endedAt"])) for r in rows} - traced
    if untraced_rows:
        raise ValueError(f"{len(untraced_rows)} corner-clue rows are not traced games, e.g. {sorted(untraced_rows)[0]}")
    not_in_history = traced - set(hist_by_id)
    if not_in_history:
        raise KeyError(f"{len(not_in_history)} traced games missing from history.json, e.g. {sorted(not_in_history)[0]}")

    sessions = dr.session_table(history, spans)
    final_sitting = int(sessions[max(hist_by_id, key=lambda gid: (gid[1], gid[0]))]["session"])
    first_traced_start = min(hist_by_id[gid]["startedAt"] for gid in traced)

    history_by_sitting: dict[int, list[dict[str, Any]]] = defaultdict(list)
    untraced_sitting_modes: set[tuple[int, str]] = set()
    untraced_games = 0
    for gid, hrec in hist_by_id.items():
        enriched = dict(hrec)
        enriched["sitting"] = int(sessions[gid]["session"])
        enriched["traced"] = gid in traced
        history_by_sitting[enriched["sitting"]].append(enriched)
        if gid[0] in cc.WIDTHS and gid not in traced:
            untraced_sitting_modes.add((enriched["sitting"], gid[0]))
            untraced_games += 1
    for sid in history_by_sitting:
        history_by_sitting[sid].sort(key=lambda g: (g["startedAt"], g["endedAt"], g["key"]))

    enriched_rows: list[dict[str, Any]] = []
    for r in rows:
        gid = (r["key"], int(r["endedAt"]))
        hrec = hist_by_id[gid]
        sess = sessions[gid]
        if r["outcome"] != hrec["outcome"]:
            raise ValueError(
                f"game {gid}: corner-clue outcome {r['outcome']!r} != history outcome {hrec['outcome']!r}"
            )
        if not r["move5Survived"] and r["outcome"] != "loss":
            raise ValueError(f"game {gid}: move5Survived=False requires outcome='loss', got {r['outcome']!r}")
        # Five recorded moves take time; a zero-length game would start where it ended.
        if hrec["timeMs"] <= 0:
            raise ValueError(f"game {gid}: corner game with timeMs={hrec['timeMs']}")
        row = dict(r)
        row["gameId"] = gid
        row["startedAt"] = hrec["startedAt"]
        row["timeMs"] = hrec["timeMs"]
        row["minutesIn"] = float(sess["minutesIn"])
        row["finishedBefore"] = int(sess["finishedBefore"])
        enriched_rows.append(row)

    enriched_rows.sort(key=lambda r: (r["startedAt"], r["endedAt"], r["key"]))

    return {
        "rows": enriched_rows,
        "meta": meta,
        "historyBySitting": history_by_sitting,
        "untracedSittingModes": untraced_sitting_modes,
        "finalSitting": final_sitting,
        "abandonedBoards": abandoned_board_counts(spans, first_traced_start),
        "historyTotalGames": len(hist_by_id),
        "untracedCornerModeGames": untraced_games,
        "playSpansCount": len(spans),
    }


def _find_next_opportunity(
    idx: dict[str, Any],
    candidates: list[dict[str, Any]],
) -> tuple[dict[str, Any] | None, int]:
    """Earliest candidate starting at or after idx ended, and how many started while idx ran.

    candidates are sorted by (startedAt, endedAt, key). Games that started
    before idx are not candidates at all, so they are neither returned nor
    counted.
    """
    idx_start = float(idx["startedAt"])
    idx_end = float(idx["endedAt"])
    started_during = 0
    for cand in candidates:
        if cand["gameId"] == idx["gameId"]:
            continue
        c_start = float(cand["startedAt"])
        if c_start < idx_start:
            continue
        if c_start < idx_end:
            started_during += 1
            continue
        return cand, started_during
    return None, started_during


def build_index_records(study_data: dict[str, Any], *, exclude_untraced_sittings: bool) -> dict[str, Any]:
    """Build index-to-next-opportunity records for every included target-pair C1 click."""
    target_rows = [r for r in study_data["rows"] if r["pair"] in TARGET_PAIR_SET]

    by_sitting_mode_pair: dict[tuple[int, str, str], list[dict[str, Any]]] = defaultdict(list)
    by_sitting_mode: dict[tuple[int, str], list[dict[str, Any]]] = defaultdict(list)
    for r in target_rows:
        by_sitting_mode_pair[(int(r["sitting"]), r["key"], r["pair"])].append(r)
        by_sitting_mode[(int(r["sitting"]), r["key"])].append(r)

    history_by_sitting = study_data["historyBySitting"]
    untraced = study_data["untracedSittingModes"]

    all_index = [r for r in target_rows if r["isC1Reveal"]]
    if not all_index:
        raise ValueError("no target-pair C1 index games found")
    excluded = {"untraced": {"mine": 0, "survived": 0}, "finalSitting": {"mine": 0, "survived": 0}}
    index_games = []
    for r in all_index:
        arm = "survived" if r["move5Survived"] else "mine"
        if int(r["sitting"]) == study_data["finalSitting"]:
            excluded["finalSitting"][arm] += 1
        elif exclude_untraced_sittings and (int(r["sitting"]), r["key"]) in untraced:
            excluded["untraced"][arm] += 1
        else:
            index_games.append(r)

    first_seen_sittings: set[int] = set()
    records: list[dict[str, Any]] = []
    started_during_total = 0

    for idx in index_games:
        sid = int(idx["sitting"])
        mode = idx["key"]
        pair = idx["pair"]
        idx_id = idx["gameId"]
        idx_start = float(idx["startedAt"])
        idx_end = float(idx["endedAt"])

        is_first_in_sitting = sid not in first_seen_sittings
        first_seen_sittings.add(sid)

        nxt, started_during = _find_next_opportunity(idx, by_sitting_mode_pair[(sid, mode, pair)])
        started_during_total += started_during

        # Sitting continuation from history.json: finished games that started after idx ended.
        sitting_hist = history_by_sitting[sid]
        later_hist = [h for h in sitting_hist if h["gameId"] != idx_id and float(h["startedAt"]) >= idx_end]
        next_hist_any = later_hist[0] if later_hist else None
        has_later_same_mode = any(h["key"] == mode for h in later_hist)
        # Untraced games of this size that could have been the true next opportunity.
        hidden_candidates = sum(
            1 for h in later_hist
            if h["key"] == mode and not h["traced"] and (
                nxt is None or (float(h["startedAt"]), float(h["endedAt"]), h["key"])
                < (float(nxt["startedAt"]), float(nxt["endedAt"]), nxt["key"])
            )
        )

        next_record = None
        if nxt is not None:
            nxt_start = float(nxt["startedAt"])
            between = lambda g: idx_end <= float(g["startedAt"]) and (
                (float(g["startedAt"]), float(g["endedAt"]), g["key"])
                < (nxt_start, float(nxt["endedAt"]), nxt["key"])
            ) and g["gameId"] not in (idx_id, nxt["gameId"])
            next_record = {
                "gameId": nxt["gameId"],
                "isC1Reveal": bool(nxt["isC1Reveal"]),
                "isC234Reveal": bool(nxt["isC234Reveal"]),
                "isProvenSafeReveal": bool(nxt["isProvenSafeReveal"]),
                "gapMs": nxt["gapMs"],
                "revealToPressMs": nxt["revealToPressMs"],
                "gapFromEndMs": nxt_start - idx_end,
                "interveningHistoryGames": sum(1 for h in sitting_hist if between(h)),
                "interveningSameModeGames": sum(1 for h in sitting_hist if h["key"] == mode and between(h)),
                "interveningTargetCornerGames": sum(1 for t in by_sitting_mode[(sid, mode)] if between(t)),
            }

        records.append({
            "gameId": idx_id,
            "key": mode,
            "pair": pair,
            "sitting": sid,
            "isMine": not bool(idx["move5Survived"]),
            "isFirstInSitting": is_first_in_sitting,
            "startedAt": idx_start,
            "endedAt": idx_end,
            "indexPreGapMs": idx["preGapMs"],
            "indexGapMs": idx["gapMs"],
            "indexMinutesIn": idx["minutesIn"],
            "indexFinishedBefore": idx["finishedBefore"],
            "indexCleanNoNoop": idx["noopsInPrefix"] == 0 and idx["noopsBefore5"] == 0,
            "hasNextHistoryGameInSitting": next_hist_any is not None,
            "hasNextSameModeHistoryGameInSitting": has_later_same_mode,
            "nextHistoryGameSameMode": None if next_hist_any is None else (next_hist_any["key"] == mode),
            "untracedSameSizeBeforeNext": hidden_candidates,
            "next": next_record,
        })

    return {
        "records": records,
        "targetRowsCount": len(target_rows),
        "excluded": excluded,
        "startedDuringIndexSkipped": started_during_total,
    }


def _split_arms(records: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    mines = [r for r in records if r["isMine"]]
    survived = [r for r in records if not r["isMine"]]
    return mines, survived


def _median_or_none(vals: list[float]) -> float | None:
    return float(np.median(vals)) if vals else None


def describe_arm(records: list[dict[str, Any]]) -> dict[str, Any]:
    """Exact counts, missing returns, repeat rates, and timing diagnostics for one arm."""
    n = len(records)
    if n == 0:
        return {"n": 0}
    ret = [r for r in records if r["next"] is not None]
    c1 = sum(1 for r in ret if r["next"]["isC1Reveal"])
    c234 = sum(1 for r in ret if r["next"]["isC234Reveal"])
    gaps = [float(r["next"]["gapMs"]) for r in ret if cc.valid_press_gap(r["next"]["gapMs"])]
    next_hist = [r for r in records if r["hasNextHistoryGameInSitting"]]
    kept_mode = sum(1 for r in next_hist if r["nextHistoryGameSameMode"])
    return {
        "n": n,
        "sittings": len({r["sitting"] for r in records}),
        "returned": len(ret),
        "missing": n - len(ret),
        "missingRate": (n - len(ret)) / n,
        "repeatC1": {"count": c1, "rate": c1 / len(ret) if ret else None},
        "c234Reveal": {"count": c234, "rate": c234 / len(ret) if ret else None},
        "validPressGapN": len(gaps),
        "medianPressGapMs": _median_or_none(gaps),
        "medianGapFromEndMs": _median_or_none([float(r["next"]["gapFromEndMs"]) for r in ret]),
        "medianInterveningSameModeGames": _median_or_none(
            [float(r["next"]["interveningSameModeGames"]) for r in ret]
        ),
        "continuation": {
            "hasNextHistoryGame": {"count": len(next_hist), "rate": len(next_hist) / n},
            "hasNextSameModeHistoryGame": {
                "count": sum(1 for r in records if r["hasNextSameModeHistoryGameInSitting"]),
                "rate": sum(1 for r in records if r["hasNextSameModeHistoryGameInSitting"]) / n,
            },
            "nextHistoryGameSameMode": {
                "count": kept_mode,
                "n": len(next_hist),
                "rate": kept_mode / len(next_hist) if next_hist else None,
            },
        },
    }


def _binary(fn):
    return lambda r: 1.0 if fn(r) else 0.0


def _log_gap(r: dict[str, Any]) -> float:
    return math.log(float(r["next"]["gapMs"]))


def _valid_next_gap(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [r for r in records if cc.valid_press_gap(r["next"]["gapMs"])]


def _returned(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [r for r in records if r["next"] is not None]


def _run_balance_suite(
    records: list[dict[str, Any]],
    stratum_fn,
    rng: np.random.Generator,
) -> dict[str, Any]:
    mines, survived = _split_arms(records)
    pre_m = [r for r in mines if cc.valid_press_gap(r["indexPreGapMs"])]
    pre_s = [r for r in survived if cc.valid_press_gap(r["indexPreGapMs"])]
    gap_m = [r for r in mines if cc.valid_press_gap(r["indexGapMs"])]
    gap_s = [r for r in survived if cc.valid_press_gap(r["indexGapMs"])]
    return {
        "indexLogPreGap": cc.add_ratio_fields(cc.stratified_contrast(
            pre_m, pre_s, lambda r: math.log(float(r["indexPreGapMs"])), stratum_fn, rng, False, None, binary=False,
        )),
        "indexLogGap": cc.add_ratio_fields(cc.stratified_contrast(
            gap_m, gap_s, lambda r: math.log(float(r["indexGapMs"])), stratum_fn, rng, False, None, binary=False,
        )),
        "indexMinutesIn": cc.stratified_contrast(
            mines, survived, lambda r: float(r["indexMinutesIn"]), stratum_fn, rng, False, None, binary=False,
        ),
        "indexFinishedBefore": cc.stratified_contrast(
            mines, survived, lambda r: float(r["indexFinishedBefore"]), stratum_fn, rng, False, None, binary=False,
        ),
    }


def _run_outcome_suite(
    records: list[dict[str, Any]],
    stratum_fn,
    rng: np.random.Generator,
    within_sitting: bool = False,
    family_alpha: float | None = None,
) -> dict[str, Any]:
    """The two primary outcomes (family_alpha applies to these only), no return, and the among-returns views."""
    mines, survived = _split_arms(records)
    ret_m, ret_s = _returned(mines), _returned(survived)
    unconditional = lambda fn, alpha: cc.stratified_contrast(
        mines, survived, _binary(fn), stratum_fn, rng, within_sitting, alpha, binary=True,
    )
    return {
        "returnedAndRepeatedC1": unconditional(lambda r: r["next"] is not None and r["next"]["isC1Reveal"], family_alpha),
        "returnedNotC1": unconditional(lambda r: r["next"] is not None and not r["next"]["isC1Reveal"], family_alpha),
        "missingReturn": unconditional(lambda r: r["next"] is None, None),
        "returnedWithValidPressGap": unconditional(
            lambda r: r["next"] is not None and cc.valid_press_gap(r["next"]["gapMs"]), None,
        ),
        "amongReturns": {
            "repeatC1": cc.stratified_contrast(
                ret_m, ret_s, _binary(lambda r: r["next"]["isC1Reveal"]),
                stratum_fn, rng, within_sitting, None, binary=True,
            ),
            "logPressGap": cc.add_ratio_fields(cc.stratified_contrast(
                _valid_next_gap(ret_m), _valid_next_gap(ret_s), _log_gap,
                stratum_fn, rng, within_sitting, None, binary=False,
            )),
        },
    }


def analyze(study_data: dict[str, Any]) -> dict[str, Any]:
    rng = np.random.default_rng(SEED)
    built = build_index_records(study_data, exclude_untraced_sittings=False)
    untraced_view = build_index_records(study_data, exclude_untraced_sittings=True)
    records = built["records"]
    if not records:
        raise ValueError("every target-pair C1 index game is in the export's final sitting")
    mines, survived = _split_arms(records)
    ret_m, ret_s = _returned(mines), _returned(survived)

    size_pair = lambda r: (r["key"], r["pair"])
    size_only = lambda r: (r["key"],)
    size_pair_sitting = lambda r: (r["key"], r["pair"], int(r["sitting"]))

    primary = _run_outcome_suite(records, size_pair, rng, within_sitting=False, family_alpha=FAMILY_ALPHA)

    balance = {
        "allIndexGames": _run_balance_suite(records, size_pair, rng),
        "returnedIndexGames": _run_balance_suite(_returned(records), size_pair, rng),
    }

    proven_m = [r for r in ret_m if r["pair"] in cc.PROVEN_PAIRS]
    proven_s = [r for r in ret_s if r["pair"] in cc.PROVEN_PAIRS]
    rtp_m = [r for r in ret_m if cc.valid_reveal_to_press(r["next"]["revealToPressMs"])]
    rtp_s = [r for r in ret_s if cc.valid_reveal_to_press(r["next"]["revealToPressMs"])]
    among_returns = {
        "c234Reveal": cc.stratified_contrast(
            ret_m, ret_s, _binary(lambda r: r["next"]["isC234Reveal"]), size_pair, rng, False, None, binary=True,
        ),
        "provenSafeReveal": cc.stratified_contrast(
            proven_m, proven_s, _binary(lambda r: r["next"]["isProvenSafeReveal"]),
            size_pair, rng, False, None, binary=True,
        ),
        "log1pRevealToPress": cc.stratified_contrast(
            rtp_m, rtp_s, lambda r: math.log1p(float(r["next"]["revealToPressMs"])),
            size_pair, rng, False, None, binary=False,
        ),
    }

    next_hist_m = [r for r in mines if r["hasNextHistoryGameInSitting"]]
    next_hist_s = [r for r in survived if r["hasNextHistoryGameInSitting"]]
    continuation = {
        "hasNextHistoryGameInSitting": cc.stratified_contrast(
            mines, survived, _binary(lambda r: r["hasNextHistoryGameInSitting"]),
            size_pair, rng, False, None, binary=True,
        ),
        "hasNextSameModeHistoryGameInSitting": cc.stratified_contrast(
            mines, survived, _binary(lambda r: r["hasNextSameModeHistoryGameInSitting"]),
            size_pair, rng, False, None, binary=True,
        ),
        "nextHistoryGameSameMode": cc.stratified_contrast(
            next_hist_m, next_hist_s, _binary(lambda r: r["nextHistoryGameSameMode"]),
            size_pair, rng, False, None, binary=True,
        ),
    }

    by_pair_subset = {
        "1/1": _run_outcome_suite([r for r in records if r["pair"] == "1/1"], size_only, rng),
        "A3=1": _run_outcome_suite([r for r in records if r["pair"] in A3_1_PAIRS], size_pair, rng),
        "A3=2": _run_outcome_suite([r for r in records if r["pair"] in A3_2_PAIRS], size_pair, rng),
    }

    no_interv_m = [r for r in ret_m if r["next"]["interveningTargetCornerGames"] == 0]
    no_interv_s = [r for r in ret_s if r["next"]["interveningTargetCornerGames"] == 0]

    robustness = {
        "excludeUntracedSittings": _run_outcome_suite(untraced_view["records"], size_pair, rng),
        "firstPerSitting": _run_outcome_suite([r for r in records if r["isFirstInSitting"]], size_pair, rng),
        "withinSizePairSitting": _run_outcome_suite(records, size_pair_sitting, rng, within_sitting=True),
        # Filters on the index game only, which precedes the outcome.
        "noNoop": _run_outcome_suite([r for r in records if r["indexCleanNoNoop"]], size_pair, rng),
        "noInterveningTarget": {
            "repeatC1": cc.stratified_contrast(
                no_interv_m, no_interv_s, _binary(lambda r: r["next"]["isC1Reveal"]),
                size_pair, rng, False, None, binary=True,
            ),
            "logPressGap": cc.add_ratio_fields(cc.stratified_contrast(
                _valid_next_gap(no_interv_m), _valid_next_gap(no_interv_s), _log_gap,
                size_pair, rng, False, None, binary=False,
            )),
        },
    }

    summary = {
        "overall": {"mine": describe_arm(mines), "survived": describe_arm(survived)},
        "byModePair": {
            f"{mode} {pair}": {
                "mine": describe_arm([r for r in mines if r["key"] == mode and r["pair"] == pair]),
                "survived": describe_arm([r for r in survived if r["key"] == mode and r["pair"] == pair]),
            }
            for mode in cc.MODES for pair in cc.TARGET_PAIRS
        },
    }

    return {
        "design": {
            "study": "outcome-teach",
            "contrastDirection": "mine - survived",
            "primaryTests": PRIMARY_TESTS,
            "familyIntervalLevel": 1.0 - FAMILY_ALPHA,
            "familyWiseTarget": 1.0 - NOMINAL_ALPHA,
            "nominalLevel": 1.0 - NOMINAL_ALPHA,
            "minGapMs": cc.MIN_GAP_MS,
            "maxGapMs": cc.MAX_GAP_MS,
            "minBootClusters": cc.MIN_BOOT_CLUSTERS,
            "minOutcomeSittings": cc.MIN_OUTCOME_SITTINGS,
            "zeroWidthTolerance": cc.ZERO_WIDTH_TOLERANCE,
            "bootDraws": cc.BOOT_DRAWS,
            "seed": SEED,
        },
        "dataset": {
            "meta": study_data["meta"],
            "historyTotalGames": study_data["historyTotalGames"],
            "untracedCornerModeGames": study_data["untracedCornerModeGames"],
            "playSpansCount": study_data["playSpansCount"],
            "targetRows": built["targetRowsCount"],
            "excludedFinalSitting": built["excluded"]["finalSitting"],
            "excludedUntracedSittingsInRobustnessView": untraced_view["excluded"]["untraced"],
            "abandonedBoards": study_data["abandonedBoards"],
            "c1IndexGames": len(records),
            "mineIndexGames": len(mines),
            "survivedIndexGames": len(survived),
            "startedDuringIndexSkipped": built["startedDuringIndexSkipped"],
            "indexGamesWithUntracedSameSizeBeforeNext": {
                "mine": sum(1 for r in mines if r["untracedSameSizeBeforeNext"] > 0),
                "survived": sum(1 for r in survived if r["untracedSameSizeBeforeNext"] > 0),
            },
        },
        "summary": summary,
        "primary": primary,
        "balance": balance,
        "secondary": {
            "amongReturns": among_returns,
            "continuationDiagnostics": continuation,
            "byPairSubset": by_pair_subset,
        },
        "robustness": robustness,
    }


def main() -> None:
    ap = argparse.ArgumentParser(
        description="Analyze next-opportunity repeat behavior after corner C1 mine vs survival."
    )
    ap.add_argument("data_dir", type=pathlib.Path)
    ap.add_argument("out_json", type=pathlib.Path)
    ap.add_argument(
        "--max-ended-at",
        type=int,
        default=None,
        help="Fail if any corner-clue row, history game, or play span ends after this epoch ms.",
    )
    args = ap.parse_args()

    study_data = load_study_data(args.data_dir, max_ended_at=args.max_ended_at)
    result = analyze(study_data)
    args.out_json.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({
        "c1IndexGames": result["dataset"]["c1IndexGames"],
        "mineIndexGames": result["dataset"]["mineIndexGames"],
        "survivedIndexGames": result["dataset"]["survivedIndexGames"],
        "excludedFinalSitting": result["dataset"]["excludedFinalSitting"],
        "indexGamesWithUntracedSameSizeBeforeNext": result["dataset"]["indexGamesWithUntracedSameSizeBeforeNext"],
        "startedDuringIndexSkipped": result["dataset"]["startedDuringIndexSkipped"],
    }))


if __name__ == "__main__":
    main()
