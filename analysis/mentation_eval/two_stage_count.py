"""How far the frozen two-stage next-move confirmation
(reference/live-two-stage-2026-12-14.md) is from its data: the number of
traced Standard games (any size, won or lost) that ended at or after
two_stage_confirm.CUTOFF_MS, and their finish days, against GAMES_NEEDED
over FINISH_DAYS_NEEDED. Prints only these counts.

It only says when to extract: two_stage_confirm.py sets the endpoint from
the extract's own trace inventory. Reads the records store and only
post-cutoff traces of the game's IndexedDB, read-only in place
(confirmation_count.py's reading and tally, which this file does not
change). Writes nothing.

Usage (from analysis/mentation_eval): .venv/bin/python two_stage_count.py <IDB_SQLITE>
"""
from __future__ import annotations

import pathlib
import sqlite3
import sys
from datetime import datetime, timezone

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent / "solve_time"))
import confirmation_count as cc  # noqa: E402
import extract_idb as x  # noqa: E402
import two_stage_confirm as tsc  # noqa: E402
from dfindexeddb.indexeddb.firefox import gecko  # noqa: E402


def candidate_days(records: list[tuple[str, int, dict]], traces: dict[int, dict]) -> list[str]:
    """The finish day of each evaluated, traced Standard game that ended at or after the cutoff
    (tally's own cutoff, 2026-12-11, is earlier, so it drops none of them)."""
    return [tsc.finish_day(e) for m, e, r in records
            if e >= tsc.CUTOFF_MS and m in tsc.KEYS and cc.tally([(m, e, r)], traces)[(m, r["outcome"], "traced")]]


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit("usage: two_stage_count.py IDB_SQLITE")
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
            if ended >= tsc.CUTOFF_MS:
                traces[ended] = x.to_json(x.decode_value(idb, data, file_ids))
        later = []
        for key, data, file_ids in x.store_rows(conn, x.RECORD_STORE):
            mode, ended_raw = gecko.IDBKey.FromBytes(key).value[:2]
            if mode not in tsc.KEYS:
                continue
            ended = x.to_json(ended_raw)
            if type(ended) is not int:
                raise ValueError(f"unexpected record timestamp {ended!r} for {mode}")
            if ended >= tsc.CUTOFF_MS:
                later.append((mode, ended, x.to_json(x.decode_value(idb, data, file_ids))))
        days = candidate_days(later, traces)
    finally:
        conn.close()
    since = datetime.fromtimestamp(tsc.CUTOFF_MS / 1000, timezone.utc).isoformat()
    print(f"Traced Standard games since {since}: {len(days)} of {tsc.GAMES_NEEDED}, "
          f"over {len(set(days))} of {tsc.FINISH_DAYS_NEEDED} finish days")


if __name__ == "__main__":
    main()
