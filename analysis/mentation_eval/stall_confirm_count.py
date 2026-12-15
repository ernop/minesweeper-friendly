"""How far the frozen stall-fit next-move confirmation
(reference/live-stall-next-move-2026-12-15.md) is from its data: the number
of traced Intermediate and Expert Standard games (won or lost) that ended at
or after stall_confirm.CUTOFF_MS, and their finish days, against
GAMES_NEEDED over FINISH_DAYS_NEEDED. Prints only these counts.

It counts the traces store as extract_idb.py's inventory does (every trace
not still awaiting evaluation), because stall_confirm.py sets the endpoint
from that inventory; it only says when to extract. Reads only the
post-cutoff traces of the game's IndexedDB, read-only in place. Writes
nothing.

Usage (from analysis/mentation_eval): .venv/bin/python stall_confirm_count.py <IDB_SQLITE>
"""
from __future__ import annotations

import pathlib
import sys
from datetime import datetime, timezone

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import stall_confirm as sc  # noqa: E402
import two_stage_count as tc  # noqa: E402


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit("usage: stall_confirm_count.py IDB_SQLITE")
    days, pending = tc.count(pathlib.Path(sys.argv[1]).resolve(), sc.KEYS, sc.CUTOFF_MS)
    since = datetime.fromtimestamp(sc.CUTOFF_MS / 1000, timezone.utc).isoformat()
    print(f"Traced Intermediate and Expert Standard games since {since}: {len(days)} of {sc.GAMES_NEEDED}, "
          f"over {len(set(days))} of {sc.FINISH_DAYS_NEEDED} finish days ({pending} more await evaluation)")


if __name__ == "__main__":
    main()
