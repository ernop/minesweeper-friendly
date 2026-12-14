"""How far the time-left confirmation is from its data (reference/live-time-left-2026-12-10.md):
it scores Standard wins that ended at or after CUTOFF_MS, once at least
EXPERT_WINS_NEEDED of them are Expert wins.

Reads only the records store and the trace keys of the game's IndexedDB,
read-only in place, so a check takes about a second instead of a full
extract_idb.py run. Writes nothing.

Usage (from analysis/mentation_eval): .venv/bin/python ../solve_time/confirmation_count.py <IDB_SQLITE>
"""
from __future__ import annotations

import collections
import pathlib
import sqlite3
import sys
from collections.abc import Iterable
from datetime import datetime, timezone

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "mentation_eval"))
import extract_idb as x  # noqa: E402
from dfindexeddb.indexeddb.firefox import gecko  # noqa: E402

CUTOFF_MS = int(datetime(2026, 12, 11, 8, tzinfo=timezone.utc).timestamp() * 1000)
EXPERT = "30x16/99@standard"
EXPERT_WINS_NEEDED = 60


def tally(records: Iterable[tuple[str, int, dict]], traced: set[int]) -> collections.Counter:
    """(mode, outcome, 'traced' | 'untraced' | 'pending') counts of Standard
    games that ended at or after CUTOFF_MS."""
    out: collections.Counter = collections.Counter()
    for mode, ended, r in records:
        if mode.endswith("@standard") and ended >= CUTOFF_MS:
            state = "pending" if r.get("evaluationPending") is True else "traced" if ended in traced else "untraced"
            out[(mode, r["outcome"], state)] += 1
    return out


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit("usage: confirmation_count.py IDB_SQLITE")
    idb = pathlib.Path(sys.argv[1]).resolve()
    conn = sqlite3.connect(f"{idb.as_uri()}?mode=ro", uri=True)
    (name,) = conn.execute("SELECT name FROM database").fetchone()
    if name != x.DB_NAME:
        raise ValueError(f"{idb} holds database {name!r}, not {x.DB_NAME!r}")
    traced = {gecko.IDBKey.FromBytes(k).value for k, _, _ in x.store_rows(conn, x.TRACE_STORE)}

    def records():
        for key, data, file_ids in x.store_rows(conn, x.RECORD_STORE):
            mode, ended = gecko.IDBKey.FromBytes(key).value[:2]
            if mode.endswith("@standard") and ended >= CUTOFF_MS:
                yield mode, ended, x.to_json(x.decode_value(idb, data, file_ids))
    counts = tally(records(), traced)
    for k in sorted(counts):
        print(*k, counts[k])
    wins = sum(n for (mode, outcome, state), n in counts.items() if mode == EXPERT and outcome == "win" and state != "pending")
    print(f"Expert wins since {datetime.fromtimestamp(CUTOFF_MS / 1000, timezone.utc).isoformat()}: {wins} of {EXPERT_WINS_NEEDED}")


if __name__ == "__main__":
    main()
