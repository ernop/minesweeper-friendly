"""How far the two frozen confirmations are from their data:
- time left (reference/live-time-left-2026-12-10.md) scores traced Standard
  wins that ended at or after CUTOFF_MS, once at least EXPERT_WINS_NEEDED of
  them are Expert wins;
- session pace (reference/live-session-pace-2026-12-14.md) scores traced
  Intermediate wins with a recorded UTC offset that ended at or after
  SESSION_PACE_CUTOFF_MS, once there are INTERMEDIATE_WINS_NEEDED over
  INTERMEDIATE_PLAY_DAYS_NEEDED play days. Before then it prints only these
  counts.

Reads the records and play-span stores (for session play days, as the
confirmation computes them) and only post-cutoff traces of the game's
IndexedDB, read-only in place, so a check takes seconds instead of a full
extract_idb.py run. Writes nothing.

Usage (from analysis/mentation_eval): .venv/bin/python ../solve_time/confirmation_count.py <IDB_SQLITE>
"""
from __future__ import annotations

import collections
import pathlib
import sqlite3
import sys
from collections.abc import Iterable, Mapping
from datetime import datetime, timezone

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent / "mentation_eval"))
sys.path.insert(0, str(HERE.parent / "state_drift"))
import drift  # noqa: E402
import extract_idb as x  # noqa: E402
import solve_time as st  # noqa: E402
from dfindexeddb.indexeddb.firefox import gecko  # noqa: E402

CUTOFF_MS = int(datetime(2026, 12, 11, 8, tzinfo=timezone.utc).timestamp() * 1000)
MODES = frozenset(st.KEYS)
EXPERT = "30x16/99@standard"
EXPERT_WINS_NEEDED = 60
SESSION_PACE_CUTOFF_MS = int(datetime(2026, 12, 14, 8, tzinfo=timezone.utc).timestamp() * 1000)
INTERMEDIATE = "16x16/40@standard"
INTERMEDIATE_WINS_NEEDED = 165
INTERMEDIATE_PLAY_DAYS_NEEDED = 12


def tally(records: Iterable[tuple[str, int, dict]], traces: Mapping[int, dict]) -> collections.Counter:
    """(mode, outcome, 'traced' | 'untraced' | 'pending') counts of ranked
    Standard games that ended at or after CUTOFF_MS."""
    out: collections.Counter = collections.Counter()
    for mode, ended, r in records:
        if mode not in MODES or ended < CUTOFF_MS:
            continue
        trace = traces.get(ended)
        if trace is not None:
            if trace.get("endedAt") != ended:
                raise ValueError(f"trace key {ended} disagrees with trace.endedAt {trace.get('endedAt')!r}")
            if trace.get("mode") != mode:
                trace = None
            elif trace.get("outcome") != r["outcome"]:
                raise ValueError(
                    f"trace {ended} ({mode}) outcome {trace.get('outcome')!r} != record outcome {r['outcome']!r}"
                )
        if r.get("evaluationPending") is True or (trace is not None and trace.get("evaluationPending") is True):
            state = "pending"
        elif trace is not None:
            state = "traced"
        else:
            state = "untraced"
        out[(mode, r["outcome"], state)] += 1
    return out


def expert_wins(counts: collections.Counter) -> int:
    """Evaluated, traced Expert wins that build-progress.js and time_left.py can score."""
    return counts[(EXPERT, "win", "traced")]


def session_pace_wins(records: Iterable[tuple[str, int, dict]], traces: Mapping[int, dict]) -> list[int]:
    """Finish times of the evaluated, traced Intermediate wins with a
    recorded UTC offset that ended at or after SESSION_PACE_CUTOFF_MS: the
    session-pace confirmation's candidate wins."""
    return [e for m, e, r in records if e >= SESSION_PACE_CUTOFF_MS and "utcOffsetMin" in r
            and tally([(m, e, r)], traces)[(INTERMEDIATE, "win", "traced")]]


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit("usage: confirmation_count.py IDB_SQLITE")
    idb = pathlib.Path(sys.argv[1]).resolve()
    conn = sqlite3.connect(f"{idb.as_uri()}?mode=ro", uri=True)
    try:
        (name,) = conn.execute("SELECT name FROM database").fetchone()
        if name != x.DB_NAME:
            raise ValueError(f"{idb} holds database {name!r}, not {x.DB_NAME!r}")

        traces: dict[int, dict] = {}
        for key, data, file_ids in x.store_rows(conn, x.TRACE_STORE):
            ended = x.to_json(gecko.IDBKey.FromBytes(key).value)
            if type(ended) is not int:
                raise ValueError(f"unexpected trace key {ended!r}")
            if ended >= CUTOFF_MS:
                traces[ended] = x.to_json(x.decode_value(idb, data, file_ids))

        # Every record and play span, pending records skipped as the extract
        # skips them, so session play days match the confirmation's.
        history: dict[str, list[dict]] = {}
        later = []
        for key, data, file_ids in x.store_rows(conn, x.RECORD_STORE):
            mode, ended_raw = gecko.IDBKey.FromBytes(key).value[:2]
            ended = x.to_json(ended_raw)
            if type(ended) is not int:
                raise ValueError(f"unexpected record timestamp {ended!r} for {mode}")
            r = x.to_json(x.decode_value(idb, data, file_ids))
            if mode in MODES and ended >= CUTOFF_MS:
                later.append((mode, ended, r))
            if r.get("evaluationPending") is not True:
                history.setdefault(mode, []).append(r)
        spans = [x.to_json(x.decode_value(idb, data, file_ids)) for _, data, file_ids in x.store_rows(conn, x.PLAY_SPAN_STORE)]
        counts = tally(later, traces)
        day_of = drift.session_days(history, drift.session_table(history, spans))
        pace_days = [day_of[(INTERMEDIATE, e)] for e in session_pace_wins(later, traces)]
    finally:
        conn.close()
    wins = expert_wins(counts)
    print(f"Traced Expert wins since {datetime.fromtimestamp(CUTOFF_MS / 1000, timezone.utc).isoformat()}: {wins} of {EXPERT_WINS_NEEDED}")
    since = datetime.fromtimestamp(SESSION_PACE_CUTOFF_MS / 1000, timezone.utc).isoformat()
    print(f"Traced Intermediate wins since {since}: {len(pace_days)} of {INTERMEDIATE_WINS_NEEDED}, "
          f"over {len(set(pace_days))} of {INTERMEDIATE_PLAY_DAYS_NEEDED} play days")


if __name__ == "__main__":
    main()
