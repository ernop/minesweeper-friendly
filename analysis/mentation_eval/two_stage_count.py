"""How far the frozen two-stage next-move confirmation
(reference/live-two-stage-2026-12-14.md) is from its data: the number of
traced Standard games (any size, won or lost) that ended at or after
two_stage_confirm.CUTOFF_MS, and their finish days, against GAMES_NEEDED
over FINISH_DAYS_NEEDED. Prints only these counts.

It counts the traces store as extract_idb.py's inventory does (every trace
not still awaiting evaluation), because two_stage_confirm.py sets the
endpoint from that inventory; it only says when to extract. Reads only the
post-cutoff traces of the game's IndexedDB, read-only in place. Writes
nothing.

Usage (from analysis/mentation_eval): .venv/bin/python two_stage_count.py <IDB_SQLITE>
"""
from __future__ import annotations

import pathlib
import sqlite3
import sys
from datetime import datetime, timezone

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import extract_idb as x  # noqa: E402
import two_stage_confirm as tsc  # noqa: E402
from dfindexeddb.indexeddb.firefox import gecko  # noqa: E402


def candidate_days(traces: list[dict]) -> tuple[list[str], int]:
    """The finish day of each traced Standard game at or after the cutoff that
    the extract would list, and how many such traces still await evaluation."""
    later = [t for t in traces if t["mode"] in tsc.KEYS and t["endedAt"] >= tsc.CUTOFF_MS]
    pending = sum(t.get("evaluationPending") is True for t in later)
    return [tsc.finish_day(t["endedAt"]) for t in later if t.get("evaluationPending") is not True], pending


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit("usage: two_stage_count.py IDB_SQLITE")
    idb = pathlib.Path(sys.argv[1]).resolve()
    conn = sqlite3.connect(f"{idb.as_uri()}?mode=ro", uri=True)
    try:
        (name,) = conn.execute("SELECT name FROM database").fetchone()
        if name != x.DB_NAME:
            raise ValueError(f"{idb} holds database {name!r}, not {x.DB_NAME!r}")
        traces = []
        for key, data, file_ids in x.store_rows(conn, x.TRACE_STORE):
            ended = x.to_json(gecko.IDBKey.FromBytes(key).value)
            if type(ended) is not int:
                raise ValueError(f"unexpected trace key {ended!r}")
            if ended >= tsc.CUTOFF_MS:
                trace = x.to_json(x.decode_value(idb, data, file_ids))
                if trace["endedAt"] != ended:
                    raise ValueError(f"trace key {ended} disagrees with trace.endedAt {trace['endedAt']!r}")
                traces.append(trace)
        days, pending = candidate_days(traces)
    finally:
        conn.close()
    since = datetime.fromtimestamp(tsc.CUTOFF_MS / 1000, timezone.utc).isoformat()
    print(f"Traced Standard games since {since}: {len(days)} of {tsc.GAMES_NEEDED}, "
          f"over {len(set(days))} of {tsc.FINISH_DAYS_NEEDED} finish days ({pending} more await evaluation)")


if __name__ == "__main__":
    main()
